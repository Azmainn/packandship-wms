import {
  PACKAGE_PROBLEMS,
  PACKAGE_SET_BY,
  PACKAGE_WARNINGS,
  PRESET_KINDS,
  PRESET_STATUSES,
  WEIGHT_SOURCES,
} from "@pns/domain/browser";
import { z } from "zod";
import { ORDER_BULK_MAX } from "./order-actions";

/**
 * Package preset and package shapes (spec 0031, API surface). One shape for every role: no
 * money, no customer details. A field not named here never leaves (see `users.ts`). The
 * bodies of the preset routes are in `packages/domain` (`presetCreateInputSchema`).
 * @public The preset routes answer one preset (the server part of spec 0031).
 */
export const presetSchema = z.object({
  id: z.uuid(),
  /** Null: the 3PL's shared list. */
  clientId: z.uuid().nullable(),
  name: z.string(),
  kind: z.enum(PRESET_KINDS),
  lengthIn: z.number(),
  widthIn: z.number(),
  heightIn: z.number(),
  tareWeightOz: z.number(),
  status: z.enum(PRESET_STATUSES),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});

/** `GET /api/v1/package-presets`: no pages, a list holds at most `PRESETS_MAX` live ones. */
export const presetListSchema = z.object({ items: z.array(presetSchema) });

/** In small letters, so one id is always the same text. */
const id = z.uuid().toLowerCase();
const noOrderTwice = (ids: readonly string[]) => new Set(ids).size === ids.length;
const twoDecimals = z
  .number()
  .refine((v) => Number(v.toFixed(2)) === v, "Use at most 2 decimal places");

/** `POST /api/v1/packages/lookup` body. */
export const packageLookupInputSchema = z.strictObject({
  orderIds: z.array(id).min(1).max(ORDER_BULK_MAX).refine(noOrderTwice, "Names an order twice"),
});

/**
 * One package to save. Too large, too heavy, zero or less is the row's own answer
 * (`PACKAGE_OUT_OF_RANGE`), so one bad row never refuses the others (AC-18).
 */
const packageSaveRowSchema = z
  .strictObject({
    orderId: id,
    /** The revision the person saw; null when they saw no saved package (AC-14). */
    expectedRevision: z.number().int().min(1).nullable(),
    presetId: id.nullable(),
    /** All three or none. None with a preset: the preset's own. */
    lengthIn: twoDecimals.nullable().default(null),
    widthIn: twoDecimals.nullable().default(null),
    heightIn: twoDecimals.nullable().default(null),
    /** `products` is worked out on the server, which never takes its number from here. */
    weight: z
      .discriminatedUnion("source", [
        z.strictObject({ source: z.literal("products") }),
        z.strictObject({ source: z.literal("typed"), oz: twoDecimals }),
      ])
      .nullable(),
    setBy: z.enum(PACKAGE_SET_BY),
  })
  .superRefine((row, ctx) => {
    const sides = ["lengthIn", "widthIn", "heightIn"] as const;
    const missing = sides.filter((side) => row[side] === null);
    if (missing.length === sides.length) return;
    for (const side of missing) {
      ctx.addIssue({ code: "custom", message: "Give all three sizes or none", path: [side] });
    }
  });

/** `PUT /api/v1/packages` body. */
export const packageSaveInputSchema = z.strictObject({
  packages: z
    .array(packageSaveRowSchema)
    .min(1)
    .max(ORDER_BULK_MAX)
    .refine((rows) => noOrderTwice(rows.map(({ orderId }) => orderId)), "Names an order twice"),
});

const packageValues = {
  presetId: z.uuid().nullable(),
  /** The preset's name when it was saved; null for a custom size. */
  presetName: z.string().nullable(),
  lengthIn: z.number().nullable(),
  widthIn: z.number().nullable(),
  heightIn: z.number().nullable(),
  weightOz: z.number().nullable(),
  weightSource: z.enum(WEIGHT_SOURCES).nullable(),
};
const readiness = {
  ready: z.boolean(),
  problems: z.array(z.enum(PACKAGE_PROBLEMS)),
};
const revision = z.number().int().min(1);

/** The `package` of an order's detail; the order has null when nothing is saved. */
export const orderPackageSchema = z.object({ ...packageValues, revision, ...readiness });

/** A package as a save answers it. */
const savedPackageSchema = z.object({
  ...packageValues,
  setBy: z.enum(PACKAGE_SET_BY),
  revision,
  ...readiness,
  warnings: z.array(z.enum(PACKAGE_WARNINGS)),
});

/** One order of a lookup. An order out of scope reads exactly like an unknown id (AC-20). */
const packageLookupRowSchema = z.discriminatedUnion("found", [
  z.object({ orderId: z.uuid(), found: z.literal(false) }),
  z.object({
    orderId: z.uuid(),
    found: z.literal(true),
    /** The order is Ready to ship. */
    editable: z.boolean(),
    /** False: the values are what the app fills in, and nothing is stored yet. */
    saved: z.boolean(),
    ...packageValues,
    /** Null when nothing is saved. */
    setBy: z.enum(PACKAGE_SET_BY).nullable(),
    revision: revision.nullable(),
    /** Null when a line has no product or a product has no weight. */
    productsWeightOz: z.number().nullable(),
    itemsSignature: z.string(),
    ...readiness,
    warnings: z.array(z.enum(PACKAGE_WARNINGS)),
    /** Listed first in the picker, under "From the products". */
    hintPresetIds: z.array(z.uuid()),
  }),
]);

/** `POST /api/v1/packages/lookup`: one row per order, in the order they were sent. */
export const packageLookupResultSchema = z.object({ results: z.array(packageLookupRowSchema) });

/** Why one package was not saved. Nothing of that row was written. */
export const PACKAGE_SAVE_ERRORS = [
  "NOT_FOUND",
  "ORDER_NOT_READY",
  "PACKAGE_CHANGED",
  "PRESET_NOT_USABLE",
  "PACKAGE_OUT_OF_RANGE",
] as const;

/** `PUT /api/v1/packages`: one row per order, in the order they were sent (AC-18). */
export const packageSaveResultSchema = z.object({
  results: z.array(
    z.discriminatedUnion("ok", [
      z.object({ orderId: z.uuid(), ok: z.literal(true), package: savedPackageSchema }),
      z.object({ orderId: z.uuid(), ok: z.literal(false), code: z.enum(PACKAGE_SAVE_ERRORS) }),
    ]),
  ),
});
