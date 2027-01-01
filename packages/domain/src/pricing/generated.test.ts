import { expect, it } from "vitest";
import {
  priceQuote,
  type PriceQuote,
  type PriceQuoteInput,
  priceSnapshotSchema,
  reversalOf,
  type ServiceGrid,
  type WeightRules,
} from ".";

/**
 * Thousands of made up quotes, each checked against a second calculation written another way:
 * whole ounce hundredths as numbers, loops instead of lookups, and big integers for percents.
 */
const SERVICE = "test_ground";
const ZONES = ["1", "2", "3", "4", "5", "6"];
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

let state = 2029;
/** 0 to max, the same numbers on every run. */
const next = (max: number) => {
  state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
  return Math.floor((state / 2 ** 32) * (max + 1));
};
const chance = (percent: number) => next(99) < percent;
const text = (hundredths: number) => (hundredths / 100).toFixed(2);

function anyGrid(service: string): ServiceGrid {
  const columns = 1 + next(3);
  const zoneColumns = Array.from({ length: columns }, (_, c) => [ZONES[c]!]);
  if (chance(50)) zoneColumns[next(columns - 1)]!.push(ZONES[4]!);
  const otherZones = chance(50);
  let edge = 0;
  const weightBands: ServiceGrid["weightBands"] = Array.from({ length: 1 + next(4) }, () => ({
    upToOz: text((edge += 1 + next(4_000))),
  }));
  if (chance(40)) weightBands.push({ upToOz: null });
  return {
    service,
    minMarkupCents: chance(40) ? next(500) : 0,
    zoneColumns,
    otherZones,
    weightBands,
    cells: weightBands.map(() =>
      Array.from({ length: columns + (otherZones ? 1 : 0) }, () => ({
        percentBp: next(chance(90) ? 3_000 : 100_000),
        flatCents: next(300),
      })),
    ),
  };
}
/** Absent, without the service, or with it. */
function anyVersion(n: number, present: number) {
  if (!chance(present)) return null;
  const grids = [anyGrid("test_air"), ...(chance(85) ? [anyGrid(SERVICE)] : [])];
  return { planId: id(n), versionId: id(n + 100), versionNo: n, grids };
}
function anyInput(): PriceQuoteInput & { rule: WeightRules["services"][string] | null } {
  const org = anyVersion(1, 95);
  const zone = chance(10) ? null : ZONES[next(5)]!;
  const sizes = chance(85);
  const size = () => (sizes ? text(1 + next(2_000)) : null);
  const rule = chance(10)
    ? null
    : chance(20)
      ? { kind: "none" as const }
      : {
          kind: "divisor" as const,
          divisor: 1 + next(400),
          appliesOverCubicIn: chance(50) ? 1 + next(2_000) : null,
        };
  return {
    service: SERVICE,
    carrierCostCents: 1 + next(chance(90) ? 5_000 : 9_999_999),
    zone,
    zoneSource: zone === null ? null : chance(50) ? "carrier" : "computed",
    weight: {
      carrierBillableOz: chance(40) ? text(1 + next(12_000)) : null,
      packageOz: text(1 + next(12_000)),
      lengthIn: size(),
      widthIn: size(),
      heightIn: size(),
    },
    weightRules: rule && { versionId: id(9), rules: { services: { [SERVICE]: rule } } },
    platform: chance(20)
      ? { kind: "house_exempt" }
      : {
          kind: "grid",
          org: org && { ...org, percentBase: chance(50) ? "platform_price" : "carrier_cost" },
          override: anyVersion(2, 40),
        },
    threePl: { client: anyVersion(4, 50), default: anyVersion(3, 90) },
    rule,
  };
}

const hundredths = (value: string) => Math.round(Number(value) * 100);

function expectedWeight({ weight: w, rule }: ReturnType<typeof anyInput>) {
  if (w.carrierBillableOz) return { source: "carrier", oz: hundredths(w.carrierBillableOz) };
  if (!rule) return { reason: "NO_WEIGHT_RULE" };
  const own = { source: "package", oz: hundredths(w.packageOz) };
  if (rule.kind === "none") return own;
  if (!w.lengthIn || !w.widthIn || !w.heightIn) return { reason: "NO_DIMENSIONS" };
  // At most 2,001 hundredths each: the product stays exact as a number.
  const volume = hundredths(w.lengthIn) * hundredths(w.widthIn) * hundredths(w.heightIn);
  if (rule.appliesOverCubicIn && volume <= rule.appliesOverCubicIn * 1e6) return own;
  const whole = rule.divisor * 1e6;
  let oz = Math.floor((volume * 1_600) / whole);
  while (oz * whole < volume * 1_600) oz++;
  return oz > own.oz ? { source: "dimensional", oz } : own;
}

function expectedMarkup(grid: ServiceGrid, zone: string | null, oz: number, base: number) {
  let column = grid.otherZones ? grid.zoneColumns.length : -1;
  for (const [c, zones] of grid.zoneColumns.entries()) {
    for (const z of zones) if (z === zone) column = c;
  }
  if (column < 0) return "NO_ZONE";
  for (const [b, { upToOz }] of grid.weightBands.entries()) {
    if (upToOz !== null && oz > hundredths(upToOz)) continue;
    const { percentBp, flatCents } = grid.cells[b]![column]!;
    const twice = (BigInt(base) * BigInt(percentBp) * 2n) / 10_000n;
    const sum = flatCents + Number((twice + 1n) / 2n);
    return sum < grid.minMarkupCents ? grid.minMarkupCents : sum;
  }
  return "NO_WEIGHT_BAND";
}

type Version = { grids: unknown[] } | null;
const gridOf = (...versions: Version[]) =>
  versions
    .flatMap((v) => (v?.grids ?? []) as ServiceGrid[])
    .find((grid) => grid.service === SERVICE);

function expected(input: ReturnType<typeof anyInput>) {
  const weight = expectedWeight(input);
  if (weight.oz === undefined) return { reason: weight.reason };
  const cost = input.carrierCostCents;
  let ours: number | string = 0;
  let onCost = false;
  if (input.platform.kind === "grid") {
    const { org, override } = input.platform;
    const grid = org && gridOf(override, org);
    if (!grid) return { reason: "NO_PLATFORM_RULE" };
    onCost = org.percentBase === "carrier_cost";
    ours = expectedMarkup(grid, input.zone, weight.oz, cost);
  }
  if (typeof ours === "string") return { reason: ours, layer: "platform" };
  const grid = gridOf(input.threePl.client, input.threePl.default);
  if (!grid) return { reason: "NO_3PL_RULE" };
  const theirs = expectedMarkup(grid, input.zone, weight.oz, onCost ? cost : cost + ours);
  if (typeof theirs === "string") return { reason: theirs, layer: "three_pl" };
  return { source: weight.source, oz: text(weight.oz), ours, theirs, price: cost + ours + theirs };
}

const summary = (result: PriceQuote) => {
  if (!result.ok) {
    const { ok: _ok, ...why } = result;
    return why;
  }
  const s = result.snapshot;
  return {
    source: s.weight.source,
    oz: s.weight.bandOz,
    ours: s.platformMarkupCents,
    theirs: s.threePlMarkupCents,
    price: s.clientPriceCents,
  };
};

// About half a second on a laptop, several times that on a busy CI runner.
it("agrees with a second calculation over every kind of input", { timeout: 20_000 }, () => {
  const seen = new Map<string, number>();
  const count = (key: string) => seen.set(key, (seen.get(key) ?? 0) + 1);
  for (let i = 0; i < 4_000; i++) {
    const made = anyInput();
    const { rule: _rule, ...input } = made;
    const result = priceQuote(input);
    // The numbers are the same on every run, so the index finds the quote again.
    expect(summary(result), `quote ${i}`).toEqual(expected(made));
    if (!result.ok) {
      count("layer" in result ? `${result.reason} ${result.layer}` : result.reason);
      continue;
    }
    const s = result.snapshot;
    expect(priceSnapshotSchema.parse(s)).toEqual(s);
    expect(reversalOf(s).clientRefundCents).toBe(s.clientPriceCents);
    for (const key of [
      s.weight.source,
      s.percentBase,
      s.platform.scope,
      s.threePl.scope,
      `column ${s.threePl.zoneColumn}`,
      s.threePl.bandUpToOz === null ? "open band" : "closed band",
      `minimum ${s.threePl.minApplied}`,
    ]) {
      count(key);
    }
  }
  // The generator really reaches every branch, more than a few times.
  for (const key of [
    ...["carrier", "package", "dimensional", "platform_price", "carrier_cost"],
    ...["org", "warehouse", "house_exempt", "default", "client", "column named", "column other"],
    ...["open band", "closed band", "minimum true", "minimum false"],
    ...["NO_WEIGHT_RULE", "NO_DIMENSIONS", "NO_PLATFORM_RULE", "NO_3PL_RULE"],
    ...["NO_ZONE platform", "NO_ZONE three_pl"],
    ...["NO_WEIGHT_BAND platform", "NO_WEIGHT_BAND three_pl"],
  ]) {
    expect(seen.get(key) ?? 0, key).toBeGreaterThan(20);
  }
});
