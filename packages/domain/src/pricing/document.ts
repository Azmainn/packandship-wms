import { z } from "zod";
import { measureText } from "./decimals";

/**
 * The documents a plan version and a weight rules version hold (spec 0029, "Data model").
 * The strict form is what a published version holds and what the engine reads. The draft
 * form only fixes the shape: a cell may be empty and a value may still be wrong, and
 * `checkPlanForPublish` names every such place.
 */
export const PRICING_LAYERS = ["platform", "three_pl"] as const;
export type PricingLayer = (typeof PRICING_LAYERS)[number];

/** What a 3PL's percent is taken of. Only the platform sets it (AC-17). */
export const PERCENT_BASES = ["platform_price", "carrier_cost"] as const;
export type PercentBase = (typeof PERCENT_BASES)[number];

const PERCENT_BP_MAX = 100_000;
const MARKUP_CENTS_MAX = 100_000;
const GRIDS_MAX = 60;
const COLUMNS_MAX = 20;
const COLUMN_ZONES_MAX = 20;
const BANDS_MAX = 40;

export const serviceCodeSchema = z.string().regex(/^[a-z][a-z0-9_]{1,59}$/);
export const zoneCodeSchema = z.string().regex(/^[A-Z0-9]{1,4}$/);
export const percentBpSchema = z.int().min(0).max(PERCENT_BP_MAX);
export const markupCentsSchema = z.int().min(0).max(MARKUP_CENTS_MAX);

const cell = z.strictObject({ percentBp: percentBpSchema, flatCents: markupCentsSchema });
export type GridCell = z.infer<typeof cell>;

/** A band is its top edge alone, so two bands can't overlap. None is an open ended band. */
const band = z.strictObject({ upToOz: measureText.nullable() });

export const serviceGridSchema = z.strictObject({
  service: serviceCodeSchema,
  minMarkupCents: markupCentsSchema,
  zoneColumns: z
    .array(z.array(zoneCodeSchema).min(1).max(COLUMN_ZONES_MAX))
    .min(1)
    .max(COLUMNS_MAX),
  /** When true, every band row has one more cell, at the end. */
  otherZones: z.boolean(),
  weightBands: z.array(band).min(1).max(BANDS_MAX),
  /** One row per band, one cell per column. */
  cells: z.array(z.array(cell).max(COLUMNS_MAX + 1)).max(BANDS_MAX),
});
export type ServiceGrid = z.infer<typeof serviceGridSchema>;

export const markupPlanSchema = z.strictObject({
  grids: z.array(serviceGridSchema).max(GRIDS_MAX),
});
export type MarkupPlan = z.infer<typeof markupPlanSchema>;

const draftNumber = z.number();
const draftText = z.string().max(60);
export const draftGridSchema = z.strictObject({
  service: draftText,
  minMarkupCents: draftNumber,
  zoneColumns: z.array(z.array(draftText).max(COLUMN_ZONES_MAX)).max(COLUMNS_MAX),
  otherZones: z.boolean(),
  weightBands: z.array(z.strictObject({ upToOz: draftText.nullable() })).max(BANDS_MAX),
  cells: z
    .array(
      z
        .array(z.strictObject({ percentBp: draftNumber, flatCents: draftNumber }).nullable())
        .max(COLUMNS_MAX + 1),
    )
    .max(BANDS_MAX),
});
export type DraftGrid = z.infer<typeof draftGridSchema>;

/** What a saved draft may hold. */
export const markupPlanDraftSchema = z.strictObject({
  grids: z.array(draftGridSchema).max(GRIDS_MAX),
});

export const weightRuleSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({
    kind: z.literal("divisor"),
    divisor: z.int().min(1).max(100_000),
    /** Dimensional weight applies only above this volume; none means always. */
    appliesOverCubicIn: z.int().min(1).max(1_000_000).nullable(),
  }),
]);

/** The platform's divisor list, by service. */
export const weightRulesSchema = z.strictObject({
  services: z.record(serviceCodeSchema, weightRuleSchema),
});
export type WeightRules = z.infer<typeof weightRulesSchema>;
