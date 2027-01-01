import { z } from "zod";
import {
  markupCentsSchema,
  PERCENT_BASES,
  percentBpSchema,
  serviceCodeSchema,
  zoneCodeSchema,
} from "./document";
import { layerAddsUp } from "./layer";
import { WEIGHT_SOURCES } from "./weight";

/**
 * The frozen price of one package (spec 0029, "The snapshot"): every number used and every
 * rule that gave it, so a price can be explained and reversed without reading a plan.
 */
export const CARRIER_COST_CENTS_MAX = 10_000_000;
export const ZONE_SOURCES = ["carrier", "computed"] as const;

const cents = z.int().min(0);
const ounces = z.string().regex(/^\d+\.\d{2}$/);

const matchedRule = {
  planId: z.uuid(),
  versionId: z.uuid(),
  versionNo: z.int().min(1),
  zoneColumn: z.enum(["named", "other"]),
  bandUpToOz: ounces.nullable(),
  percentBp: percentBpSchema,
  flatCents: markupCentsSchema,
  minCents: markupCentsSchema,
  percentPartCents: cents,
  minApplied: z.boolean(),
};

/** The house 3PL pays no platform markup: a recorded zero, with no plan behind it. */
const houseExempt = z.strictObject({
  scope: z.literal("house_exempt"),
  planId: z.null(),
  versionId: z.null(),
  versionNo: z.null(),
  orgVersionId: z.null(),
  zoneColumn: z.null(),
  bandUpToOz: z.null(),
  percentBp: z.literal(0),
  flatCents: z.literal(0),
  minCents: z.literal(0),
  percentPartCents: z.literal(0),
  minApplied: z.literal(false),
});

const platformPart = z.discriminatedUnion("scope", [
  z.strictObject({
    scope: z.enum(["org", "warehouse"]),
    ...matchedRule,
    /** The version the percent base came from: the org plan's, also under an override. */
    orgVersionId: z.uuid(),
  }),
  houseExempt,
]);

const fields = {
  schema: z.literal(1),
  currency: z.literal("USD"),
  service: serviceCodeSchema,
  carrierCostCents: z.int().min(1).max(CARRIER_COST_CENTS_MAX),
  platformMarkupCents: cents,
  platformPriceCents: cents,
  threePlMarkupCents: cents,
  clientPriceCents: cents,
  percentBase: z.enum(PERCENT_BASES),
  platform: platformPart,
  threePl: z.strictObject({ scope: z.enum(["default", "client"]), ...matchedRule }),
  zone: zoneCodeSchema.nullable(),
  zoneSource: z.enum(ZONE_SOURCES).nullable(),
  weight: z.strictObject({
    packageOz: ounces,
    dimensionalOz: ounces.nullable(),
    carrierBillableOz: ounces.nullable(),
    bandOz: ounces,
    source: z.enum(WEIGHT_SOURCES),
    weightRuleVersionId: z.uuid().nullable(),
  }),
};

export const priceSnapshotSchema = z
  .strictObject(fields)
  .refine(
    (s) =>
      s.platformPriceCents === s.carrierCostCents + s.platformMarkupCents &&
      s.clientPriceCents === s.platformPriceCents + s.threePlMarkupCents,
    "The parts must add up to the client price",
  )
  .refine(
    (s) =>
      s.platform.scope !== "house_exempt" ||
      (s.platformMarkupCents === 0 && s.percentBase === "platform_price"),
    "The house 3PL pays no platform markup",
  )
  .refine(
    (s) =>
      layerAddsUp(s.platform, s.platformMarkupCents) &&
      layerAddsUp(s.threePl, s.threePlMarkupCents),
    "A layer's markup must follow from its own parts",
  );
export type PriceSnapshot = z.infer<typeof priceSnapshotSchema>;

/**
 * What each money level may see of a snapshot (AC-11), for `project`. Each view names its
 * fields, so a new field of the snapshot stays hidden until someone adds it here.
 */
export const priceViews = {
  platform: priceSnapshotSchema,
  /** Never the carrier cost, the platform markup or the platform's cell. */
  three_pl: z.object({
    currency: fields.currency,
    platformPriceCents: fields.platformPriceCents,
    threePlMarkupCents: fields.threePlMarkupCents,
    clientPriceCents: fields.clientPriceCents,
    percentBase: fields.percentBase,
    threePl: fields.threePl,
    zone: fields.zone,
    zoneSource: fields.zoneSource,
    weight: fields.weight,
  }),
  client_price: z.object({
    currency: fields.currency,
    clientPriceCents: fields.clientPriceCents,
  }),
};

export interface PriceReversal {
  clientRefundCents: number;
  platformMarkupCents: number;
  threePlOwedCents: number;
  carrierCostCents: number;
}

/**
 * What a void gives back: everything, as frozen at purchase (AC-12). Takes the stored record
 * as it was read, and throws a `ZodError` when it is not a whole price.
 */
export function reversalOf(stored: unknown): PriceReversal {
  const snapshot = priceSnapshotSchema.parse(stored);
  return {
    clientRefundCents: snapshot.clientPriceCents,
    platformMarkupCents: snapshot.platformMarkupCents,
    threePlOwedCents: snapshot.threePlMarkupCents,
    carrierCostCents: snapshot.carrierCostCents,
  };
}
