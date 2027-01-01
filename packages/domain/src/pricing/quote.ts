import { z } from "zod";
import { canonicalMeasure, measureText } from "./decimals";
import {
  gridList,
  PERCENT_BASES,
  type PricingLayer,
  serviceCode,
  type ServiceGrid,
  weightRulesSchema,
  zoneCode,
} from "./document";
import { findCell, gridProblems } from "./grid";
import { layerMarkup } from "./layer";
import { CARRIER_COST_CENTS_MAX, type PriceSnapshot, ZONE_SOURCES } from "./snapshot";
import { bandWeight } from "./weight";

const planVersion = z.strictObject({
  planId: z.uuid(),
  versionId: z.uuid(),
  versionNo: z.int().min(1),
  grids: gridList,
});
type PlanVersion = z.infer<typeof planVersion>;

/**
 * The platform layer, in one of two forms: the plan versions in effect, or the house 3PL,
 * which pays no platform markup (Ayaz, 1 Jan 2027). The reader says which, so a missing
 * plan can never turn into a zero.
 */
const platformLayer = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("grid"),
    /** Required in every case: it carries the percent base (AC-4). */
    org: planVersion.extend({ percentBase: z.enum(PERCENT_BASES) }).nullable(),
    /** The order's warehouse override. */
    override: planVersion.nullable(),
  }),
  z.strictObject({ kind: z.literal("house_exempt") }),
]);

export const priceQuoteInputSchema = z
  .strictObject({
    service: serviceCode,
    carrierCostCents: z.int().min(1).max(CARRIER_COST_CENTS_MAX),
    zone: zoneCode.nullable(),
    zoneSource: z.enum(ZONE_SOURCES).nullable(),
    weight: z
      .strictObject({
        carrierBillableOz: measureText.nullable(),
        packageOz: measureText,
        lengthIn: measureText.nullable(),
        widthIn: measureText.nullable(),
        heightIn: measureText.nullable(),
      })
      .refine(
        (w) =>
          (w.lengthIn === null) === (w.widthIn === null) &&
          (w.widthIn === null) === (w.heightIn === null),
        "Give all three sizes or none",
      ),
    weightRules: z.strictObject({ versionId: z.uuid(), rules: weightRulesSchema }).nullable(),
    platform: platformLayer,
    threePl: z.strictObject({ client: planVersion.nullable(), default: planVersion.nullable() }),
  })
  .refine((q) => (q.zone === null) === (q.zoneSource === null), {
    message: "A zone and its source come together",
    path: ["zoneSource"],
  });
export type PriceQuoteInput = z.infer<typeof priceQuoteInputSchema>;

export type QuoteBlock =
  | { ok: false; reason: "NO_ZONE" | "NO_WEIGHT_BAND"; layer: PricingLayer }
  | {
      ok: false;
      reason:
        "NO_PLATFORM_RULE" | "NO_3PL_RULE" | "NO_WEIGHT_RULE" | "NO_DIMENSIONS" | "INVALID_RULE";
    };
export type PriceQuote = { ok: true; snapshot: PriceSnapshot } | QuoteBlock;

const block = (reason: Exclude<QuoteBlock, { layer: unknown }>["reason"]): QuoteBlock => ({
  ok: false,
  reason,
});

/** The first version that has a grid for the service. Only that grid is used after this. */
function chooseGrid<Scope extends string>(
  service: string,
  versions: { scope: Scope; version: PlanVersion | null }[],
) {
  for (const { scope, version } of versions) {
    const grids = version?.grids.filter((grid) => grid.service === service) ?? [];
    if (version && grids[0]) return { scope, version, grid: grids[0], only: grids.length === 1 };
  }
  return null;
}

/** One layer on its base: the matched cell, and the markup it gives. */
function priceLayer<Scope extends string>(
  layer: PricingLayer,
  chosen: { scope: Scope; version: PlanVersion; grid: ServiceGrid; only: boolean },
  baseCents: number,
  zone: string | null,
  bandOz: string,
) {
  const { scope, version, grid } = chosen;
  // A published grid passed these checks. One that did not is refused, never guessed at.
  if (!chosen.only || gridProblems(grid).length > 0) return block("INVALID_RULE");
  const found = findCell(grid, zone, bandOz);
  if (!found.ok) {
    return found.reason === "INVALID_RULE"
      ? block("INVALID_RULE")
      : { ok: false as const, reason: found.reason, layer };
  }
  const { percentBp, flatCents } = found.cell;
  const minCents = grid.minMarkupCents;
  const markup = layerMarkup({ baseCents, percentBp, flatCents, minCents });
  if (markup.markupCents < 0) return block("INVALID_RULE");
  return {
    ok: true as const,
    markupCents: markup.markupCents,
    part: {
      scope,
      planId: version.planId,
      versionId: version.versionId,
      versionNo: version.versionNo,
      zoneColumn: found.zoneColumn,
      bandUpToOz: found.bandUpToOz,
      percentBp,
      flatCents,
      minCents,
      percentPartCents: markup.percentPartCents,
      minApplied: markup.minApplied,
    },
  };
}

type PlatformResult =
  | {
      ok: true;
      markupCents: number;
      percentBase: PriceSnapshot["percentBase"];
      part: PriceSnapshot["platform"];
    }
  | QuoteBlock;

function pricePlatformLayer(input: PriceQuoteInput, bandOz: string): PlatformResult {
  if (input.platform.kind === "house_exempt") {
    return {
      ok: true,
      markupCents: 0,
      percentBase: "platform_price",
      part: {
        scope: "house_exempt",
        planId: null,
        versionId: null,
        versionNo: null,
        orgVersionId: null,
        zoneColumn: null,
        bandUpToOz: null,
        percentBp: 0,
        flatCents: 0,
        minCents: 0,
        percentPartCents: 0,
        minApplied: false,
      },
    };
  }
  const { org, override } = input.platform;
  const chosen = chooseGrid(input.service, [
    { scope: "warehouse" as const, version: override },
    { scope: "org" as const, version: org },
  ]);
  if (!org || !chosen) return block("NO_PLATFORM_RULE");
  const priced = priceLayer("platform", chosen, input.carrierCostCents, input.zone, bandOz);
  if (!priced.ok) return priced;
  return {
    ok: true,
    markupCents: priced.markupCents,
    percentBase: org.percentBase,
    part: { ...priced.part, orgVersionId: org.versionId },
  };
}

/**
 * The price of one package for one service (spec 0029): carrier cost, plus the platform's
 * markup, plus the 3PL's. The first thing missing ends it with a reason and no price.
 *
 * Throws a `ZodError` when the input itself is wrong (a negative percent, a cost of 0, a
 * value above its cap): a caller's fault, found before any math. A reason is for rules
 * that are not there.
 */
export function priceQuote(raw: PriceQuoteInput): PriceQuote {
  const input = priceQuoteInputSchema.parse(raw);

  const weight = bandWeight(input.service, input.weight, input.weightRules);
  if (!weight.ok) return block(weight.reason);

  const platform = pricePlatformLayer(input, weight.bandOz);
  if (!platform.ok) return platform;
  const platformPriceCents = input.carrierCostCents + platform.markupCents;

  const chosen = chooseGrid(input.service, [
    { scope: "client" as const, version: input.threePl.client },
    { scope: "default" as const, version: input.threePl.default },
  ]);
  if (!chosen) return block("NO_3PL_RULE");
  const baseCents =
    platform.percentBase === "carrier_cost" ? input.carrierCostCents : platformPriceCents;
  const threePl = priceLayer("three_pl", chosen, baseCents, input.zone, weight.bandOz);
  if (!threePl.ok) return threePl;

  const { packageOz, carrierBillableOz } = input.weight;
  return {
    ok: true,
    snapshot: {
      schema: 1,
      currency: "USD",
      service: input.service,
      carrierCostCents: input.carrierCostCents,
      platformMarkupCents: platform.markupCents,
      platformPriceCents,
      threePlMarkupCents: threePl.markupCents,
      clientPriceCents: platformPriceCents + threePl.markupCents,
      percentBase: platform.percentBase,
      platform: platform.part,
      threePl: threePl.part,
      zone: input.zone,
      zoneSource: input.zoneSource,
      weight: {
        packageOz: canonicalMeasure(packageOz),
        dimensionalOz: weight.dimensionalOz,
        carrierBillableOz: carrierBillableOz === null ? null : canonicalMeasure(carrierBillableOz),
        bandOz: weight.bandOz,
        source: weight.source,
        weightRuleVersionId: weight.weightRuleVersionId,
      },
    },
  };
}
