import { z } from "zod";

/**
 * Products (spec 0014): the lists of allowed values, the limits, and the create and edit
 * bodies. The API and the web form check the same schemas; the database holds the same
 * rules in its checks (`skus` and `sku_barcodes`).
 */
export const SKU_STATUSES = ["active", "archived"] as const;

/** Stored and shown only: nothing acts on a flag yet. */
export const HANDLING_FLAGS = [
  "fragile",
  "liquid",
  "hazmat",
  "own_box",
  "adult_signature",
] as const;
export type HandlingFlag = (typeof HANDLING_FLAGS)[number];

export const HANDLING_FLAG_LABELS: Record<HandlingFlag, string> = {
  fragile: "Fragile",
  liquid: "Liquid",
  hazmat: "Hazmat (ground only)",
  own_box: "Ships in its own box",
  adult_signature: "Adult signature required",
};

/** The names an edit reports in `sku.updated` (audit row and event): names, never values. */
export const SKU_CHANGED_FIELDS = [
  "sku",
  "name",
  "barcodes",
  "weight_oz",
  "length_in",
  "width_in",
  "height_in",
  "handling_flags",
  "reorder_level",
  "safety_stock",
] as const;
export type SkuChangedField = (typeof SKU_CHANGED_FIELDS)[number];

/** Our own limits, wide enough for the first sales channel's. */
export const SKU_CODE_MAX = 255;
export const SKU_NAME_MAX = 200;
export const SKU_BARCODE_MAX = 255;
export const SKU_BARCODES_MAX = 20;
const WEIGHT_OZ_MAX = 9_999.99;
const DIMENSION_IN_MAX = 999.99;
const STOCK_LEVEL_MAX = 1_000_000;

/** One line of visible text, trimmed (the rule of the client name, `clients/code.ts`). */
const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{C}\p{Zl}\p{Zp}]*$/u, "Use visible characters on one line");

/** More than zero, at most `max`; a third decimal place is refused, never rounded. */
const measure = (max: number) =>
  z
    .number()
    .positive()
    .max(max)
    .refine((v) => Number(v.toFixed(2)) === v, "Use at most 2 decimal places");

/** Refuses a value that appears twice, naming the second one's position. */
function noRepeats(values: readonly string[], ctx: z.RefinementCtx) {
  values.forEach((value, index) => {
    if (values.indexOf(value) !== index) {
      ctx.addIssue({ code: "custom", message: "Listed twice", path: [index] });
    }
  });
}

const stockLevel = z.number().int().min(0).max(STOCK_LEVEL_MAX);

const fields = {
  sku: line(SKU_CODE_MAX),
  name: line(SKU_NAME_MAX),
  barcodes: z.array(line(SKU_BARCODE_MAX)).max(SKU_BARCODES_MAX).superRefine(noRepeats),
  weightOz: measure(WEIGHT_OZ_MAX).nullable(),
  lengthIn: measure(DIMENSION_IN_MAX).nullable(),
  widthIn: measure(DIMENSION_IN_MAX).nullable(),
  heightIn: measure(DIMENSION_IN_MAX).nullable(),
  // Kept in the list's own order, however they were sent.
  handlingFlags: z
    .array(z.enum(HANDLING_FLAGS))
    .superRefine(noRepeats)
    .transform((flags) => HANDLING_FLAGS.filter((f) => flags.includes(f))),
  reorderLevel: stockLevel.nullable(),
  safetyStock: stockLevel,
};

const DIMENSIONS = ["lengthIn", "widthIn", "heightIn"] as const;
type Dimensions = { [K in (typeof DIMENSIONS)[number]]?: number | null | undefined };

/** Some but not all of the three are missing: one issue on each that is. */
function together(
  value: Dimensions,
  ctx: z.RefinementCtx,
  isMissing: (v: number | null | undefined) => boolean,
) {
  const missing = DIMENSIONS.filter((d) => isMissing(value[d]));
  if (missing.length === DIMENSIONS.length) return;
  for (const d of missing) {
    ctx.addIssue({ code: "custom", message: "Give all three dimensions or none", path: [d] });
  }
}

/**
 * `POST /api/v1/skus` body. Strict: an org, a status or a photo in the body is refused.
 * `clientId` only names a client; the service accepts it when it is in the caller's scope.
 */
export const skuCreateInputSchema = z
  .strictObject({
    clientId: z.uuid(),
    sku: fields.sku,
    name: fields.name,
    barcodes: fields.barcodes.default([]),
    weightOz: fields.weightOz.default(null),
    lengthIn: fields.lengthIn.default(null),
    widthIn: fields.widthIn.default(null),
    heightIn: fields.heightIn.default(null),
    handlingFlags: fields.handlingFlags.default([]),
    reorderLevel: fields.reorderLevel.default(null),
    safetyStock: fields.safetyStock.default(0),
  })
  .superRefine((v, ctx) => together(v, ctx, (d) => d === null));
export type SkuCreateInput = z.output<typeof skuCreateInputSchema>;

/**
 * `PATCH /api/v1/skus/:id` body: only the fields to change, at least one. A null clears an
 * optional field; `barcodes` is the full new list. The client never changes.
 */
export const skuEditInputSchema = z
  .strictObject(fields)
  .partial()
  .superRefine((v, ctx) => {
    if (Object.keys(v).length === 0) {
      ctx.addIssue({ code: "custom", message: "Send at least one field" });
    }
    // All three keys or none; and then all three set or all three cleared.
    if (DIMENSIONS.some((d) => v[d] === undefined)) together(v, ctx, (d) => d === undefined);
    else together(v, ctx, (d) => d === null);
  });
export type SkuEditInput = z.output<typeof skuEditInputSchema>;
