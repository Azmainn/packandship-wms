import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as browser from "../browser";
import { project, ROLES } from "../policy";
import {
  bandWeight,
  checkPlanForPublish,
  checkWeightRulesForPublish,
  findCell,
  layerMarkup,
  markupPlanDraftSchema,
  markupPlanSchema,
  priceQuote,
  type PriceQuoteInput,
  type PriceSnapshot,
  priceSnapshotSchema,
  priceViews,
  reversalOf,
  type ServiceGrid,
  type WeightRules,
} from ".";
import * as pricing from ".";

// Every number, service and id here is made up.
const SERVICE = "test_ground";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const grid = (percentBp: number, flatCents = 0, minMarkupCents = 0): ServiceGrid => ({
  service: SERVICE,
  minMarkupCents,
  zoneColumns: [["1", "2"], ["8"]],
  otherZones: false,
  weightBands: [{ upToOz: "8" }, { upToOz: "16" }, { upToOz: "32" }],
  cells: Array.from({ length: 3 }, () => [
    { percentBp, flatCents },
    { percentBp, flatCents },
  ]),
});
const version = (n: number, ...grids: ServiceGrid[]) => ({
  planId: id(n),
  versionId: id(n + 100),
  versionNo: n,
  grids,
});
type GridPlatform = Extract<PriceQuoteInput["platform"], { kind: "grid" }>;
const platform = (
  grids: ServiceGrid[],
  over: Partial<GridPlatform> = {},
  percentBase: PriceSnapshot["percentBase"] = "platform_price",
): GridPlatform => ({
  kind: "grid",
  org: { ...version(1, ...grids), percentBase },
  override: null,
  ...over,
});
const quote = (over: Partial<PriceQuoteInput> = {}): PriceQuoteInput => ({
  service: SERVICE,
  carrierCostCents: 1000,
  zone: "2",
  zoneSource: "carrier",
  weight: {
    carrierBillableOz: "12",
    packageOz: "10.5",
    lengthIn: null,
    widthIn: null,
    heightIn: null,
  },
  weightRules: null,
  platform: platform([grid(1000, 20)]),
  threePl: { client: null, default: version(3, grid(1000, 30)) },
  ...over,
});
const priced = (input: PriceQuoteInput): PriceSnapshot => {
  const result = priceQuote(input);
  if (!result.ok) throw new Error(result.reason);
  return result.snapshot;
};

/** The same numbers on every run. */
function numbers(seed: number) {
  let state = seed;
  return (max: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * (max + 1));
  };
}

describe("one layer (spec 0029 AC-1, AC-3)", () => {
  it.each([
    [510, 0, 75, 0, 75, 585],
    [840, 0, 155, 0, 155, 995],
    [1000, 1200, 50, 0, 170, 1170],
    [1620, 1000, 0, 200, 200, 1820],
  ])(
    "%i cents at %i bp + %i, minimum %i",
    (baseCents, percentBp, flatCents, minCents, m, price) => {
      const { markupCents } = layerMarkup({ baseCents, percentBp, flatCents, minCents });
      expect(markupCents).toBe(m);
      expect(baseCents + markupCents).toBe(price);
    },
  );

  it("rounds half up, and says when the minimum won", () => {
    const at = (baseCents: number, percentBp: number, minCents = 0) =>
      layerMarkup({ baseCents, percentBp, flatCents: 0, minCents });
    expect(at(1050, 500).percentPartCents).toBe(53); // 52.5
    expect(at(1049, 500).percentPartCents).toBe(52); // 52.45
    expect(at(1000, 1000, 100)).toMatchObject({ markupCents: 100, minApplied: false });
    expect(at(1000, 1000, 101)).toMatchObject({ markupCents: 101, minApplied: true });
  });

  it("matches big integer math up to the caps", () => {
    const next = numbers(7);
    for (let i = 0; i < 5_000; i++) {
      // The largest base: the top cost with the top platform markup on it.
      const base = i === 0 ? 110_100_000 : next(110_100_000);
      const bp = i === 0 ? 100_000 : next(100_000);
      expect(
        layerMarkup({ baseCents: base, percentBp: bp, flatCents: 0, minCents: 0 }).markupCents,
      ).toBe(Number((BigInt(base) * BigInt(bp) + 5_000n) / 10_000n));
    }
  });
});

describe("two layers (AC-2, AC-3, AC-10)", () => {
  it.each([
    ["A", "platform_price", 1000, grid(1000, 20), grid(1000, 30), [120, 1120, 142, 1262]],
    ["A2", "carrier_cost", 1000, grid(1000, 20), grid(1000, 30), [120, 1120, 130, 1250]],
    ["B", "platform_price", 1005, grid(1250), grid(1000), [126, 1131, 113, 1244]],
    ["B2", "carrier_cost", 1005, grid(1250), grid(1000), [126, 1131, 101, 1232]],
    ["C", "platform_price", 500, grid(500, 0, 50), grid(1000, 0, 100), [50, 550, 100, 650]],
  ] as const)("case %s on %s", (_name, base, carrierCostCents, ours, theirs, expected) => {
    const s = priced(
      quote({
        carrierCostCents,
        platform: platform([ours], {}, base),
        threePl: { client: null, default: version(3, theirs) },
      }),
    );
    expect([
      s.platformMarkupCents,
      s.platformPriceCents,
      s.threePlMarkupCents,
      s.clientPriceCents,
    ]).toEqual(expected);
    expect(s.percentBase).toBe(base);
  });

  it("freezes every field of case A", () => {
    const input = quote();
    const s = priced(input);
    expect(s).toEqual({
      schema: 1,
      currency: "USD",
      service: SERVICE,
      carrierCostCents: 1000,
      platformMarkupCents: 120,
      platformPriceCents: 1120,
      threePlMarkupCents: 142,
      clientPriceCents: 1262,
      percentBase: "platform_price",
      platform: {
        scope: "org",
        planId: id(1),
        versionId: id(101),
        versionNo: 1,
        orgVersionId: id(101),
        zoneColumn: "named",
        bandUpToOz: "16.00",
        percentBp: 1000,
        flatCents: 20,
        minCents: 0,
        percentPartCents: 100,
        minApplied: false,
      },
      threePl: {
        scope: "default",
        planId: id(3),
        versionId: id(103),
        versionNo: 3,
        zoneColumn: "named",
        bandUpToOz: "16.00",
        percentBp: 1000,
        flatCents: 30,
        minCents: 0,
        percentPartCents: 112,
        minApplied: false,
      },
      zone: "2",
      zoneSource: "carrier",
      weight: {
        packageOz: "10.50",
        dimensionalOz: null,
        carrierBillableOz: "12.00",
        bandOz: "12.00",
        source: "carrier",
        weightRuleVersionId: null,
      },
    });
    expect(priced(structuredClone(input))).toEqual(s);
    // It is stored as JSON and read back through its schema.
    expect(priceSnapshotSchema.parse(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });

  it("always adds up, and the same input gives the same snapshot", { timeout: 20_000 }, () => {
    const next = numbers(29);
    for (let i = 0; i < 2_000; i++) {
      const any = () => grid(next(100_000), next(100_000), next(100_000));
      const base = next(1) ? "platform_price" : "carrier_cost";
      const input = quote({
        carrierCostCents: 1 + next(next(1) ? 5_000 : 9_999_999),
        platform: platform([any()], {}, base),
        threePl: { client: null, default: version(3, any()) },
      });
      const s = priced(input);
      expect(s.carrierCostCents + s.platformMarkupCents + s.threePlMarkupCents).toBe(
        s.clientPriceCents,
      );
      expect(priceSnapshotSchema.parse(s)).toEqual(s);
      expect(priced(structuredClone(input))).toEqual(s);
    }
  });

  it("refuses a stored record whose parts do not add up", () => {
    expect(priceSnapshotSchema.safeParse({ ...priced(quote()), clientPriceCents: 1 }).success).toBe(
      false,
    );
  });

  it("reads no clock, no chance and no environment", () => {
    const files = readdirSync(__dirname).filter(
      (f) => f.endsWith(".ts") && !f.endsWith(".test.ts"),
    );
    expect(files).toContain("quote.ts");
    for (const file of files) {
      expect(readFileSync(join(__dirname, file), "utf8"), file).not.toMatch(
        /\bDate\b|Math\.random|\bprocess\b|globalThis|performance\b/,
      );
    }
  });

  it("never reaches the browser", () => {
    const names = new Set(Object.keys(pricing));
    expect(Object.keys(browser).filter((name) => names.has(name))).toEqual([]);
  });
});

describe("the house 3PL (Ayaz, 1 Jan 2027)", () => {
  const house = quote({ platform: { kind: "house_exempt" } });

  it("records a zero platform layer, and prices its own layer as usual", () => {
    const s = priced(house);
    expect(s).toMatchObject({
      carrierCostCents: 1000,
      platformMarkupCents: 0,
      platformPriceCents: 1000,
      threePlMarkupCents: 130,
      clientPriceCents: 1130,
      percentBase: "platform_price",
    });
    expect(s.platform).toEqual({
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
    });
    expect(priceSnapshotSchema.parse(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });

  it("still blocks when its own layer or the weight rule is missing", () => {
    expect(priceQuote({ ...house, threePl: { client: null, default: null } })).toEqual({
      ok: false,
      reason: "NO_3PL_RULE",
    });
    expect(priceQuote({ ...house, zone: "5" })).toEqual({
      ok: false,
      reason: "NO_ZONE",
      layer: "three_pl",
    });
    const weight = { ...house.weight, carrierBillableOz: null };
    expect(priceQuote({ ...house, weight })).toEqual({ ok: false, reason: "NO_WEIGHT_RULE" });
  });

  it("refuses a house record with a platform markup in it", () => {
    const s = { ...priced(house), platformMarkupCents: 10, platformPriceCents: 1010 };
    expect(priceSnapshotSchema.safeParse({ ...s, clientPriceCents: 1140 }).success).toBe(false);
  });
});

describe("which grid (AC-4)", () => {
  const other = { ...grid(0), service: "test_air" };

  it("takes the warehouse override, else the 3PL's plan", () => {
    const over = (...grids: ServiceGrid[]) =>
      priced(quote({ platform: platform([grid(1000)], { override: version(2, ...grids) }) }));
    const own = over(grid(2000));
    expect(own.platformMarkupCents).toBe(200);
    expect(own.platform).toMatchObject({
      scope: "warehouse",
      versionId: id(102),
      orgVersionId: id(101),
    });
    const fallback = over(other);
    expect(fallback.platformMarkupCents).toBe(100);
    expect(fallback.platform).toMatchObject({ scope: "org", versionId: id(101) });
  });

  it("takes the percent base from the org plan under an override", () => {
    const s = priced(
      quote({
        platform: platform([], { override: version(2, grid(1000)) }, "carrier_cost"),
      }),
    );
    expect(s).toMatchObject({ percentBase: "carrier_cost", threePlMarkupCents: 130 });
  });

  it("takes the client's own plan, else the default", () => {
    const own = (...grids: ServiceGrid[]) =>
      priced(quote({ threePl: { client: version(4, ...grids), default: version(3, grid(0)) } }));
    expect(own(grid(0, 77))).toMatchObject({
      threePlMarkupCents: 77,
      threePl: { scope: "client", versionId: id(104) },
    });
    expect(own(other)).toMatchObject({ threePlMarkupCents: 0, threePl: { scope: "default" } });
  });

  it.each([
    ["no platform plan", { platform: platform([], { org: null }) }, "NO_PLATFORM_RULE"],
    [
      "an override without the org plan",
      { platform: platform([], { org: null, override: version(2, grid(0)) }) },
      "NO_PLATFORM_RULE",
    ],
    ["no platform grid for the service", { platform: platform([other]) }, "NO_PLATFORM_RULE"],
    ["no 3PL plan", { threePl: { client: null, default: null } }, "NO_3PL_RULE"],
    [
      "no 3PL grid for the service",
      { threePl: { client: version(4, other), default: version(3) } },
      "NO_3PL_RULE",
    ],
  ])("blocks with %s", (_name, over, reason) => {
    expect(priceQuote(quote(over))).toEqual({ ok: false, reason });
  });

  it("never falls through to another grid once one is chosen", () => {
    const narrow = { ...grid(0), zoneColumns: [["1"], ["8"]] };
    expect(
      priceQuote(quote({ platform: platform([grid(0)], { override: version(2, narrow) }) })),
    ).toEqual({ ok: false, reason: "NO_ZONE", layer: "platform" });
    const light = { ...grid(0), weightBands: [{ upToOz: "1" }, { upToOz: "2" }, { upToOz: "3" }] };
    expect(
      priceQuote(quote({ threePl: { client: version(4, light), default: version(3, grid(0)) } })),
    ).toEqual({ ok: false, reason: "NO_WEIGHT_BAND", layer: "three_pl" });
  });
});

describe("zone and band (AC-5, AC-6)", () => {
  // Each cell's dollars say which one it is: band × 10 + column.
  const marked = (otherZones: boolean, lastEdge: string | null = "32"): ServiceGrid => ({
    ...grid(0),
    otherZones,
    weightBands: [{ upToOz: "8" }, { upToOz: "16.0" }, { upToOz: lastEdge }],
    cells: [0, 1, 2].map((b) =>
      (otherZones ? [0, 1, 2] : [0, 1]).map((c) => ({ percentBp: 0, flatCents: b * 10 + c })),
    ),
  });
  const cell = (...args: Parameters<typeof findCell>) => {
    const found = findCell(...args);
    return found.ok ? [found.cell.flatCents, found.zoneColumn, found.bandUpToOz] : found.reason;
  };

  it("uses the named column, else Other zones, else blocks", () => {
    expect(cell(marked(true), "8", "1")).toEqual([1, "named", "8.00"]);
    expect(cell(marked(true), "5", "1")).toEqual([2, "other", "8.00"]);
    expect(cell(marked(true), null, "1")).toEqual([2, "other", "8.00"]);
    expect(cell(marked(false), "5", "1")).toBe("NO_ZONE");
    expect(cell(marked(false), null, "1")).toBe("NO_ZONE");
  });

  it("includes a band's top edge", () => {
    expect(cell(marked(false), "1", "16.00")).toEqual([10, "named", "16.00"]);
    expect(cell(marked(false), "1", "16.01")).toEqual([20, "named", "32.00"]);
    expect(cell(marked(false), "1", "32")).toEqual([20, "named", "32.00"]);
    expect(cell(marked(false), "1", "32.01")).toBe("NO_WEIGHT_BAND");
    expect(cell(marked(false, null), "1", "99999")).toEqual([20, "named", null]);
  });

  it("names the layer that blocked", () => {
    const wide = { ...grid(0), otherZones: true, cells: marked(true).cells };
    const noZone = { zone: null, zoneSource: null } as const;
    expect(priceQuote(quote(noZone))).toEqual({ ok: false, reason: "NO_ZONE", layer: "platform" });
    expect(priceQuote(quote({ ...noZone, platform: platform([wide]) }))).toEqual({
      ok: false,
      reason: "NO_ZONE",
      layer: "three_pl",
    });
    const heavy = { ...quote().weight, carrierBillableOz: "32.01" };
    expect(priceQuote(quote({ weight: heavy }))).toEqual({
      ok: false,
      reason: "NO_WEIGHT_BAND",
      layer: "platform",
    });
  });
});

describe("band weight (AC-7)", () => {
  const box = (l: string, w: string, h: string, packageOz = "32") => ({
    carrierBillableOz: null,
    packageOz,
    lengthIn: l,
    widthIn: w,
    heightIn: h,
  });
  const rules = (rule: WeightRules["services"][string]) => ({
    versionId: id(9),
    rules: { services: { [SERVICE]: rule } },
  });
  const divisor = (n: number, appliesOverCubicIn: number | null = null) =>
    rules({ kind: "divisor", divisor: n, appliesOverCubicIn });
  const noSizes = { ...box("1", "1", "1"), lengthIn: null, widthIn: null, heightIn: null };

  it("takes the carrier's weight when there is one, with no rule needed", () => {
    expect(
      bandWeight(SERVICE, { ...box("12", "10", "8"), carrierBillableOz: "5.5" }, divisor(200)),
    ).toEqual({
      ok: true,
      bandOz: "5.50",
      source: "carrier",
      dimensionalOz: null,
      weightRuleVersionId: null,
    });
  });

  it.each([
    ["no dimensional weight", noSizes, rules({ kind: "none" }), "32.00", "package", null],
    ["divisor 200", box("12", "10", "8"), divisor(200), "76.80", "dimensional", "76.80"],
    ["divisor 300", box("10", "10", "10"), divisor(300), "53.34", "dimensional", "53.34"],
    ["under the threshold", box("12", "10", "8"), divisor(200, 1728), "32.00", "package", null],
    ["at the threshold", box("12", "12", "12"), divisor(200, 1728), "32.00", "package", null],
    [
      "just above it",
      box("12", "12", "12.01"),
      divisor(200, 1728),
      "138.36",
      "dimensional",
      "138.36",
    ],
    ["a heavy box", box("12", "10", "8", "80"), divisor(200), "80.00", "package", "76.80"],
  ] as const)("%s", (_name, weight, rule, bandOz, source, dimensionalOz) => {
    expect(bandWeight(SERVICE, weight, rule)).toEqual({
      ok: true,
      bandOz,
      source,
      dimensionalOz,
      weightRuleVersionId: id(9),
    });
  });

  it("blocks with no rules, no entry or no sizes", () => {
    const noRule = { ok: false, reason: "NO_WEIGHT_RULE" };
    expect(bandWeight(SERVICE, noSizes, null)).toEqual(noRule);
    expect(bandWeight("test_air", noSizes, divisor(200))).toEqual(noRule);
    expect(bandWeight("constructor", noSizes, divisor(200))).toEqual(noRule);
    for (const rule of [divisor(200), divisor(200, 1728)]) {
      expect(bandWeight(SERVICE, noSizes, rule)).toEqual({ ok: false, reason: "NO_DIMENSIONS" });
    }
  });

  it("keeps a dimensional weight longer than any typed one", () => {
    const huge = bandWeight(SERVICE, box("99999", "99999", "99999"), divisor(1));
    expect(huge).toMatchObject({ ok: true, bandOz: "15999520004799984.00" });
    expect(huge.ok && findCell(grid(0), "1", huge.bandOz)).toEqual({
      ok: false,
      reason: "NO_WEIGHT_BAND",
    });
  });

  it("gives both layers the same weight, and the snapshot keeps it", () => {
    const open = {
      ...grid(0),
      weightBands: [{ upToOz: "32" }, { upToOz: "76.8" }, { upToOz: null }],
    };
    const s = priced(
      quote({
        weight: box("12", "10", "8"),
        weightRules: divisor(200),
        platform: platform([open]),
        threePl: { client: null, default: version(3, open) },
      }),
    );
    expect([s.platform.bandUpToOz, s.threePl.bandUpToOz]).toEqual(["76.80", "76.80"]);
    expect(s.weight).toEqual({
      packageOz: "32.00",
      dimensionalOz: "76.80",
      carrierBillableOz: null,
      bandOz: "76.80",
      source: "dimensional",
      weightRuleVersionId: id(9),
    });
  });
});

describe("never silent, never under cost (AC-8, AC-9)", () => {
  it("prices a published zero cell", () => {
    const s = priced(
      quote({
        platform: platform([grid(0)]),
        threePl: { client: null, default: version(3, grid(0)) },
      }),
    );
    expect([s.platformMarkupCents, s.threePlMarkupCents, s.clientPriceCents]).toEqual([0, 0, 1000]);
  });

  const weight = quote().weight;
  it.each<[string, Partial<PriceQuoteInput>]>([
    ["a minimum above the cap", { platform: platform([grid(0, 0, 100_001)]) }],
    ["a negative percent", { platform: platform([grid(-1)]) }],
    ["a negative flat amount", { platform: platform([grid(0, -1)]) }],
    ["a negative minimum", { threePl: { client: null, default: version(3, grid(0, 0, -1)) } }],
    ["a percent above the cap", { platform: platform([grid(100_001)]) }],
    ["an amount above the cap", { platform: platform([grid(0, 100_001)]) }],
    ["half a cent", { platform: platform([grid(0, 0.5)]) }],
  ])("blocks a rule with %s", (_name, over) => {
    expect(priceQuote(quote(over))).toEqual({ ok: false, reason: "INVALID_RULE" });
  });

  it.each<[string, Partial<PriceQuoteInput>]>([
    ["a cost of 0", { carrierCostCents: 0 }],
    ["a cost in parts of a cent", { carrierCostCents: 10.5 }],
    ["a cost above the cap", { carrierCostCents: 10_000_001 }],
    ["a package weight of 0", { weight: { ...weight, packageOz: "0.00" } }],
    ["a third decimal", { weight: { ...weight, packageOz: "1.005" } }],
    ["two sizes of three", { weight: { ...weight, lengthIn: "1", widthIn: "1" } }],
    ["a zone with no source", { zoneSource: null }],
  ])("refuses %s before any math", (_name, over) => {
    expect(() => priceQuote(quote(over))).toThrowError(/^\[/); // a ZodError lists its issues
  });

  it.each<[string, ServiceGrid[]]>([
    ["two grids for the service", [grid(0), grid(500)]],
    ["a missing cell", [{ ...grid(0), cells: [[], [], []] }]],
    ["a missing row", [{ ...grid(0), cells: [] }]],
    ["a zone in two columns", [{ ...grid(0), zoneColumns: [["2"], ["2"]] }]],
    [
      "bands out of order",
      [{ ...grid(0), weightBands: [{ upToOz: "32" }, { upToOz: "16" }, { upToOz: "8" }] }],
    ],
  ])("blocks a grid that could not have been published: %s", (_name, grids) => {
    const blocked = { ok: false, reason: "INVALID_RULE" };
    expect(priceQuote(quote({ platform: platform(grids) }))).toEqual(blocked);
    expect(priceQuote(quote({ threePl: { client: null, default: version(3, ...grids) } }))).toEqual(
      blocked,
    );
  });

  describe("a broken grid (one bad rule stops its own service only)", () => {
    const broken = { ...grid(-1), service: "test_air" };

    it("does not stop another service, in any plan", () => {
      const good = priced(quote());
      const withBroken = quote({
        platform: platform([grid(1000, 20), broken], { override: version(2, broken) }),
        threePl: { client: version(4, broken), default: version(3, broken, grid(1000, 30)) },
        weightRules: {
          versionId: id(9),
          rules: { services: { test_air: { kind: "guess" }, [SERVICE]: { kind: "none" } } },
        },
      });
      expect(priced(withBroken)).toEqual(good);
      const byPackage = { ...withBroken.weight, carrierBillableOz: null };
      expect(priced({ ...withBroken, weight: byPackage }).clientPriceCents).toBe(1262);
      expect(priceQuote({ ...withBroken, service: "test_air" })).toEqual({
        ok: false,
        reason: "INVALID_RULE",
      });
      expect(priceQuote({ ...withBroken, service: "test_air", weight: byPackage })).toEqual({
        ok: false,
        reason: "INVALID_RULE",
      });
    });

    it.each([null, "x", {}, { ...grid(0), service: "Test Ground" }])(
      "blocks rather than fall through when nobody can read whose grid it is: %j",
      (unreadable) => {
        const own = { ...version(4), grids: [unreadable] };
        expect(
          priceQuote(quote({ threePl: { client: own, default: version(3, grid(0)) } })),
        ).toEqual({ ok: false, reason: "INVALID_RULE" });
      },
    );

    it("blocks on weight rules it can't read, but not when the carrier gave the weight", () => {
      const weightRules = { versionId: id(9), rules: null };
      expect(priced(quote({ weightRules })).clientPriceCents).toBe(1262);
      const byPackage = { ...weight, carrierBillableOz: null };
      expect(priceQuote(quote({ weightRules, weight: byPackage }))).toEqual({
        ok: false,
        reason: "INVALID_RULE",
      });
    });
  });

  it("the functions on their own refuse what they can't read exactly", () => {
    const box = { ...weight, carrierBillableOz: null };
    const none = { versionId: id(9), rules: { services: { [SERVICE]: { kind: "none" } } } };
    for (const bad of ["15.999", "-5", "", "0.00", "abc", "1e3", " 1"]) {
      expect(() => findCell(grid(0), "1", bad), bad).toThrow(RangeError);
      expect(() => bandWeight(SERVICE, { ...box, packageOz: bad }, none), bad).toThrow(RangeError);
      expect(() => bandWeight(SERVICE, { ...box, carrierBillableOz: bad }, none), bad).toThrow(
        RangeError,
      );
    }
    const good = { baseCents: 1000, percentBp: 333, flatCents: 0, minCents: 0 };
    for (const key of ["baseCents", "percentBp", "flatCents", "minCents"] as const) {
      for (const bad of [-1, 0.25, Number.NaN, Infinity, 2 ** 53]) {
        expect(() => layerMarkup({ ...good, [key]: bad }), `${key} ${bad}`).toThrow(RangeError);
      }
    }
    // Each number is safe, their product is not.
    expect(() => layerMarkup({ ...good, baseCents: 2 ** 52 })).toThrow(RangeError);
  });

  it("findCell on its own never makes up a missing cell", () => {
    expect(findCell({ ...grid(0), cells: [] }, "1", "1")).toEqual({
      ok: false,
      reason: "INVALID_RULE",
    });
  });
});

describe("views and void (AC-11, AC-12)", () => {
  const keys = (value: object) => Object.keys(value).sort();

  it("gives each level exactly its fields", () => {
    const s = priced(quote());
    expect(priceViews.platform.parse(s)).toEqual(s);
    expect(keys(priceViews.three_pl.parse(s))).toEqual([
      "clientPriceCents",
      "currency",
      "percentBase",
      "platformPriceCents",
      "threePl",
      "threePlMarkupCents",
      "weight",
      "zone",
      "zoneSource",
    ]);
    expect(priceViews.client_price.parse(s)).toEqual({ currency: "USD", clientPriceCents: 1262 });
  });

  it("gives every role its level of one snapshot, and no role the carrier cost", () => {
    const s = priced(quote());
    for (const role of ROLES) {
      const seen = project(role, s, priceViews);
      expect(seen, role).toEqual(
        role === "admin" || role === "finance"
          ? priceViews.three_pl.parse(s)
          : { currency: "USD", clientPriceCents: 1262 },
      );
      expect(JSON.stringify(seen), role).not.toMatch(
        /carrierCost|platformMarkup|"platform"|orgVersionId/,
      );
    }
  });

  it("refuses to reverse what is not a whole price", () => {
    const s = priced(quote());
    expect(reversalOf(JSON.parse(JSON.stringify(s)))).toEqual(reversalOf(s));
    for (const bad of [
      {},
      null,
      { ...s, clientPriceCents: 1263 },
      // 500 cents more on the 3PL's markup and on the price: the sum is right, the layer is not.
      { ...s, threePlMarkupCents: 642, clientPriceCents: 1762 },
      { ...s, platformMarkupCents: 620, platformPriceCents: 1620, clientPriceCents: 1762 },
      { ...s, threePl: { ...s.threePl, minApplied: true } },
    ]) {
      expect(() => reversalOf(bad)).toThrowError(/^\[/);
    }
  });

  it("gives back everything that was charged", () => {
    expect(reversalOf(priced(quote()))).toEqual({
      clientRefundCents: 1262,
      platformMarkupCents: 120,
      threePlOwedCents: 142,
      carrierCostCents: 1000,
    });
    const c = quote({
      carrierCostCents: 500,
      platform: platform([grid(500, 0, 50)]),
      threePl: { client: null, default: version(3, grid(1000, 0, 100)) },
    });
    expect(reversalOf(priced(c))).toEqual({
      clientRefundCents: 650,
      platformMarkupCents: 50,
      threePlOwedCents: 100,
      carrierCostCents: 500,
    });
  });
});

describe("publish checks (AC-15)", () => {
  const plan = {
    layer: "three_pl",
    platformOrgPlan: false,
    percentBase: null,
    knownServices: [SERVICE, "test_air"],
  } as const;
  const check = (...grids: unknown[]) =>
    checkPlanForPublish({ grids }, plan).map((p) => `${p.code} ${p.path.join(".")}`);
  const bands = (...edges: (string | null)[]) => edges.map((upToOz) => ({ upToOz }));
  const good = grid(1000, 20);

  it("passes a good plan and an empty one", () => {
    expect(check(good, { ...good, service: "test_air" })).toEqual([]);
    expect(check()).toEqual([]);
  });

  it.each<[string, object, string[]]>([
    ["an unknown service", { service: "test_sea" }, ["SERVICE_UNKNOWN grids.0.service"]],
    [
      "a zone in two columns",
      {
        zoneColumns: [
          ["1", "2"],
          ["8", "1"],
        ],
      },
      ["ZONE_IN_TWO_COLUMNS grids.0.zoneColumns.1.1"],
    ],
    [
      "edges that do not rise",
      { weightBands: bands("8", "8.00", "32") },
      ["BANDS_NOT_RISING grids.0.weightBands.1.upToOz"],
    ],
    [
      "an open band that is not last",
      { weightBands: bands("8", null, "32") },
      ["OPEN_BAND_NOT_LAST grids.0.weightBands.1.upToOz"],
    ],
    [
      "an empty cell",
      { cells: [good.cells[0], [null, good.cells[1]![1]], good.cells[2]] },
      ["CELL_MISSING grids.0.cells.1.0"],
    ],
    ["a missing row", { cells: good.cells.slice(1) }, ["CELL_COUNT_MISMATCH grids.0.cells"]],
    [
      "a short row",
      { otherZones: true, cells: [[...good.cells[0]!, good.cells[0]![0]], ...good.cells.slice(1)] },
      ["CELL_COUNT_MISMATCH grids.0.cells.1", "CELL_COUNT_MISMATCH grids.0.cells.2"],
    ],
    ["a negative minimum", { minMarkupCents: -1 }, ["VALUE_OUT_OF_RANGE grids.0.minMarkupCents"]],
    ["half a cent", { minMarkupCents: 0.5 }, ["VALUE_OUT_OF_RANGE grids.0.minMarkupCents"]],
    [
      "a band edge that is no weight",
      { weightBands: bands("0", "16", "32") },
      ["VALUE_OUT_OF_RANGE grids.0.weightBands.0.upToOz"],
    ],
    ["a wrong shape", { otherZones: "yes" }, ["DOCUMENT_INVALID grids.0.otherZones"]],
  ])("names %s", (_name, change, problems) => {
    expect(check({ ...good, ...change })).toEqual(problems);
  });

  it("tells an empty cell from one of the wrong shape", () => {
    expect(check({ ...good, cells: [["x", good.cells[0]![1]], ...good.cells.slice(1)] })).toEqual([
      "DOCUMENT_INVALID grids.0.cells.0.0",
    ]);
  });

  it("names the other grids' problems beside a wrong shape", () => {
    const sea = { ...good, service: "test_sea", otherZones: "yes" };
    expect(check(sea, { ...good, weightBands: bands("8", "8", "32") }, good)).toEqual([
      "DOCUMENT_INVALID grids.0.otherZones",
      "SERVICE_UNKNOWN grids.0.service",
      "BANDS_NOT_RISING grids.1.weightBands.1.upToOz",
      "SERVICE_REPEATED grids.2.service",
    ]);
  });

  it("allows a zone written twice in one column", () => {
    expect(check({ ...good, zoneColumns: [["1", "1"], ["8"]] })).toEqual([]);
  });

  it("names a service that appears twice", () => {
    expect(check(good, good)).toEqual(["SERVICE_REPEATED grids.1.service"]);
  });

  it("returns several problems together", () => {
    const bad = {
      ...good,
      service: "test_sea",
      minMarkupCents: -5,
      zoneColumns: [["1"], ["1"]],
      weightBands: bands("16", "8", null),
      cells: [[null, { percentBp: 100_001, flatCents: 0 }], ...good.cells.slice(1)],
    };
    expect(check(good, bad).sort()).toEqual([
      "BANDS_NOT_RISING grids.1.weightBands.1.upToOz",
      "CELL_MISSING grids.1.cells.0.0",
      "SERVICE_UNKNOWN grids.1.service",
      "VALUE_OUT_OF_RANGE grids.1.cells.0.1.percentBp",
      "VALUE_OUT_OF_RANGE grids.1.minMarkupCents",
      "ZONE_IN_TWO_COLUMNS grids.1.zoneColumns.1.0",
    ]);
  });

  it("wants the percent base on the platform's org plan and nowhere else", () => {
    const codes = (over: Partial<Parameters<typeof checkPlanForPublish>[1]>) =>
      checkPlanForPublish({ grids: [] }, { ...plan, ...over }).map((p) => p.code);
    const org = { layer: "platform", platformOrgPlan: true } as const;
    expect(codes(org)).toEqual(["PERCENT_BASE_REQUIRED"]);
    expect(codes({ ...org, percentBase: "carrier_cost" })).toEqual([]);
    expect(codes({ ...org, percentBase: undefined })).toEqual(["PERCENT_BASE_REQUIRED"]);
    expect(codes({ percentBase: undefined })).toEqual([]);
    const notAllowed = ["PERCENT_BASE_NOT_ALLOWED"];
    expect(codes({ layer: "platform", percentBase: "platform_price" })).toEqual(notAllowed);
    expect(codes({ percentBase: "platform_price" })).toEqual(notAllowed);
  });

  it("lets a draft be incomplete, and a clean check means the strict form holds", () => {
    const draft = { grids: [{ ...good, weightBands: bands("16", "8", "32"), cells: [[null]] }] };
    expect(markupPlanDraftSchema.safeParse(draft).success).toBe(true);
    expect(markupPlanSchema.safeParse(draft).success).toBe(false);
    expect(markupPlanSchema.safeParse({ grids: [good] }).success).toBe(true);
    expect(checkPlanForPublish(null, plan)).toEqual([{ code: "DOCUMENT_INVALID", path: [] }]);
  });

  it("checks the weight rules the same way", () => {
    const rules = (services: object) =>
      checkWeightRulesForPublish({ services }, [SERVICE]).map(
        (p) => `${p.code} ${p.path.join(".")}`,
      );
    expect(
      rules({ [SERVICE]: { kind: "divisor", divisor: 200, appliesOverCubicIn: 1728 } }),
    ).toEqual([]);
    expect(rules({})).toEqual([]);
    expect(
      rules({
        [SERVICE]: { kind: "divisor", divisor: 0, appliesOverCubicIn: 1_000_001 },
        test_sea: { kind: "none" },
      }),
    ).toEqual([
      `VALUE_OUT_OF_RANGE services.${SERVICE}.divisor`,
      `VALUE_OUT_OF_RANGE services.${SERVICE}.appliesOverCubicIn`,
      "SERVICE_UNKNOWN services.test_sea",
    ]);
    expect(rules({ [SERVICE]: { kind: "guess" } })).toEqual([
      `DOCUMENT_INVALID services.${SERVICE}.kind`,
    ]);
  });
});
