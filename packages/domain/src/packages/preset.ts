import { z } from "zod";
import { line } from "../clients/text";
import {
  filledWeightOz,
  hasTwoDecimals,
  PACKAGE_LIMITS,
  type PackageLine,
  type PackageRefusal,
  type PackageSize,
  productsWeight,
  sizeRefusals,
} from "./package";

/**
 * Package presets (spec 0031): saved box sizes, one shared list per 3PL and one per client.
 * The API and the web form check the same schemas.
 */
export const PRESET_KINDS = ["box", "mailer", "envelope", "other"] as const;
export type PresetKind = (typeof PRESET_KINDS)[number];

export const PRESET_KIND_LABELS: Record<PresetKind, string> = {
  box: "Box",
  mailer: "Mailer",
  envelope: "Envelope",
  other: "Other",
};

export const PRESET_STATUSES = ["active", "archived"] as const;
type PresetStatus = (typeof PRESET_STATUSES)[number];

export const PRESET_NAME_MAX = 80;
/** The most live presets of one list (AC-3). */
export const PRESETS_MAX = 200;

/** What the rules read of a preset. */
export interface Preset extends PackageSize {
  id: string;
  /** Null: the 3PL's shared list. */
  clientId: string | null;
  status: PresetStatus;
  tareWeightOz: number;
}

/** AC-4, AC-5: an active preset of the shared list or of that client's own list. */
export const isPresetUsable = (
  preset: Pick<Preset, "clientId" | "status">,
  clientId: string,
): boolean =>
  preset.status === "active" && (preset.clientId === null || preset.clientId === clientId);

/** A size typed over a preset keeps the preset only when nothing differs ("Custom size"). */
export const matchesPreset = (size: PackageSize, preset: PackageSize): boolean =>
  size.lengthIn === preset.lengthIn &&
  size.widthIn === preset.widthIn &&
  size.heightIn === preset.heightIn;

/** A live line, with the default preset of its product. */
export interface SuggestionLine extends PackageLine {
  defaultPreset: Preset | null;
}

export interface PackageSuggestion extends PackageSize {
  presetId: string;
  /** Null when the product has no weight: it must be typed. */
  weightOz: number | null;
  weightSource: "products" | null;
}

/**
 * What an order opens with (AC-7): a box only when nothing is saved and the order is one unit
 * of one product whose default preset is active. Nothing is saved until a person saves.
 */
export function suggestPackage(order: {
  saved: boolean;
  lines: readonly SuggestionLine[];
}): PackageSuggestion | null {
  const [only, ...rest] = order.lines;
  if (order.saved || !only || rest.length > 0 || only.quantity !== 1 || only.skuId === null) {
    return null;
  }
  const preset = only.defaultPreset;
  if (preset?.status !== "active") return null;
  const products = productsWeight([only]);
  const weightOz = filledWeightOz(products === null ? null : products / 100, preset.tareWeightOz);
  return {
    presetId: preset.id,
    lengthIn: preset.lengthIn,
    widthIn: preset.widthIn,
    heightIn: preset.heightIn,
    weightOz,
    weightSource: weightOz === null ? null : "products",
  };
}

/** The active default presets of the order's products, listed first as "From the products". */
export function hintPresetIds(lines: readonly Pick<SuggestionLine, "defaultPreset">[]): string[] {
  const ids = lines.flatMap(({ defaultPreset }) =>
    defaultPreset?.status === "active" ? [defaultPreset.id] : [],
  );
  return [...new Set(ids)];
}

const SIDES = ["lengthIn", "widthIn", "heightIn"] as const;

const SIZE_MESSAGES: Partial<Record<PackageRefusal, string>> = {
  side_too_long: `The longest side can be ${PACKAGE_LIMITS.longestSideIn} in at most`,
  girth_too_large: `The longest side plus twice the other two can be ${PACKAGE_LIMITS.lengthPlusGirthIn} in at most`,
};

const twoDecimals = (value: z.ZodNumber) =>
  value.refine(hasTwoDecimals, "Use at most 2 decimal places");

const fields = {
  name: line(PRESET_NAME_MAX),
  kind: z.enum(PRESET_KINDS),
  lengthIn: twoDecimals(z.number().positive()),
  widthIn: twoDecimals(z.number().positive()),
  heightIn: twoDecimals(z.number().positive()),
  // An empty box above the limit could never hold anything.
  tareWeightOz: twoDecimals(z.number().min(0).max(PACKAGE_LIMITS.weightOz)),
};

/** The limits of AC-9, on each of the three sides: together they are too large. */
function checkSize(size: PackageSize, ctx: z.RefinementCtx) {
  for (const refusal of sizeRefusals(size)) {
    const message = SIZE_MESSAGES[refusal];
    if (!message) continue; // its own field says so already
    for (const side of SIDES) ctx.addIssue({ code: "custom", message, path: [side] });
  }
}

/**
 * `POST /api/v1/package-presets` body (AC-3). Strict: an org or a status in the body is
 * refused. `clientId` only names a list; the service accepts it when it is in scope.
 */
export const presetCreateInputSchema = z
  .strictObject({
    /** Null: the 3PL's shared list. */
    clientId: z.uuid().toLowerCase().nullable(),
    ...fields,
    tareWeightOz: fields.tareWeightOz.default(0),
  })
  .superRefine(checkSize);

/**
 * `PATCH /api/v1/package-presets/:id` body: only the fields to change, at least one, and the
 * three sizes together. The list a preset belongs to never changes.
 */
export const presetEditInputSchema = z
  .strictObject(fields)
  .partial()
  .superRefine((edit, ctx) => {
    if (Object.keys(edit).length === 0) {
      ctx.addIssue({ code: "custom", message: "Send at least one field" });
    }
    const { lengthIn, widthIn, heightIn } = edit;
    if (lengthIn !== undefined && widthIn !== undefined && heightIn !== undefined) {
      checkSize({ lengthIn, widthIn, heightIn }, ctx);
      return;
    }
    const missing = SIDES.filter((side) => edit[side] === undefined);
    if (missing.length === SIDES.length) return;
    for (const side of missing) {
      ctx.addIssue({ code: "custom", message: "Give all three sizes", path: [side] });
    }
  });
