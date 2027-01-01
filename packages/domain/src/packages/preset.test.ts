import { describe, expect, it } from "vitest";
import {
  hintPresetIds,
  isPresetUsable,
  matchesPreset,
  type Preset,
  PRESET_KIND_LABELS,
  PRESET_KINDS,
  PRESET_STATUSES,
  presetCreateInputSchema,
  presetEditInputSchema,
  PRESETS_MAX,
  suggestPackage,
  type SuggestionLine,
} from "./preset";

const CLIENT = "11111111-1111-4111-8111-11111111111a";
const preset = (over: Partial<Preset> = {}): Preset => ({
  id: "preset-1",
  clientId: null,
  status: "active",
  lengthIn: 10,
  widthIn: 8,
  heightIn: 4,
  tareWeightOz: 3.5,
  ...over,
});
const line = (over: Partial<SuggestionLine> = {}): SuggestionLine => ({
  lineId: "line-1",
  skuId: "sku-1",
  quantity: 1,
  weightOz: 12,
  defaultPreset: preset(),
  ...over,
});

describe("which presets an order or product may use (AC-4, AC-5)", () => {
  it("takes an active one of the shared list or of its own client", () => {
    expect(isPresetUsable(preset(), "a")).toBe(true);
    expect(isPresetUsable(preset({ clientId: "a" }), "a")).toBe(true);
    expect(isPresetUsable(preset({ clientId: "b" }), "a")).toBe(false);
    expect(isPresetUsable(preset({ status: "archived" }), "a")).toBe(false);
    expect(isPresetUsable(preset({ clientId: "a", status: "archived" }), "a")).toBe(false);
  });

  it("keeps the preset only while no side differs from it", () => {
    const size = { lengthIn: 10, widthIn: 8, heightIn: 4 };
    expect(matchesPreset(size, preset())).toBe(true);
    expect(matchesPreset({ ...size, heightIn: 4.01 }, preset())).toBe(false);
    expect(matchesPreset({ lengthIn: 8, widthIn: 10, heightIn: 4 }, preset())).toBe(false);
  });
});

describe("suggestPackage (AC-6, AC-7)", () => {
  it("fills one unit of one product with its default box, and the weight with the empty box", () => {
    expect(suggestPackage({ saved: false, lines: [line()] })).toEqual({
      presetId: "preset-1",
      lengthIn: 10,
      widthIn: 8,
      heightIn: 4,
      weightOz: 15.5,
      weightSource: "products",
    });
  });

  it("leaves the weight to be typed when the product has none", () => {
    expect(suggestPackage({ saved: false, lines: [line({ weightOz: null })] })).toMatchObject({
      presetId: "preset-1",
      weightOz: null,
      weightSource: null,
    });
  });

  it.each([
    ["a saved package", { saved: true, lines: [line()] }],
    ["a quantity of 2", { saved: false, lines: [line({ quantity: 2 })] }],
    ["two lines", { saved: false, lines: [line(), line({ lineId: "line-2" })] }],
    ["no line", { saved: false, lines: [] }],
    ["an unmatched line", { saved: false, lines: [line({ skuId: null })] }],
    ["no default", { saved: false, lines: [line({ defaultPreset: null })] }],
    [
      "an archived default",
      { saved: false, lines: [line({ defaultPreset: preset({ status: "archived" }) })] },
    ],
  ])("opens with no box for %s", (_, order) => {
    expect(suggestPackage(order)).toBeNull();
  });

  it("hints the active defaults of the order's products, each once, in the lines' order", () => {
    expect(
      hintPresetIds([
        line({ quantity: 2, defaultPreset: preset({ id: "b" }) }),
        line({ defaultPreset: preset({ id: "a" }) }),
        line({ defaultPreset: preset({ id: "b" }) }),
        line({ defaultPreset: preset({ id: "c", status: "archived" }) }),
        line({ defaultPreset: null }),
      ]),
    ).toEqual(["b", "a"]);
  });
});

describe("the preset bodies (AC-3)", () => {
  const base = {
    clientId: null,
    name: "Small carton",
    kind: "box",
    lengthIn: 10,
    widthIn: 8,
    heightIn: 4,
  };
  const paths = (
    schema: typeof presetCreateInputSchema | typeof presetEditInputSchema,
    body: unknown,
  ) => {
    const parsed = schema.safeParse(body);
    return parsed.success ? [] : parsed.error.issues.map((issue) => issue.path.join("."));
  };
  const create = (over: object) => paths(presetCreateInputSchema, { ...base, ...over });
  const edit = (body: object) => paths(presetEditInputSchema, body);

  it("fills an empty weight of 0 and trims the name", () => {
    expect(presetCreateInputSchema.parse({ ...base, name: "  Small carton " })).toEqual({
      ...base,
      tareWeightOz: 0,
    });
    expect(
      presetCreateInputSchema.parse({ ...base, clientId: CLIENT.toUpperCase() }),
    ).toMatchObject({ clientId: CLIENT });
  });

  it("takes a name of 1 to 80 characters on one line", () => {
    expect(create({ name: "x".repeat(80) })).toEqual([]);
    for (const name of ["", "   ", "x".repeat(81), "two\nlines"]) {
      expect(create({ name })).toContain("name");
    }
  });

  it("takes the four kinds only, each with its words", () => {
    expect(PRESET_KINDS).toEqual(["box", "mailer", "envelope", "other"]);
    expect(Object.keys(PRESET_KIND_LABELS)).toEqual([...PRESET_KINDS]);
    expect(PRESET_STATUSES).toEqual(["active", "archived"]);
    expect(PRESETS_MAX).toBe(200);
    for (const kind of PRESET_KINDS) expect(create({ kind })).toEqual([]);
    expect(create({ kind: "flat_rate" })).toEqual(["kind"]);
  });

  it("needs all three sizes, over 0, with at most 2 decimals", () => {
    expect(create({ heightIn: undefined })).toEqual(["heightIn"]);
    expect(create({ heightIn: null })).toEqual(["heightIn"]);
    expect(create({ heightIn: 0 })).toEqual(["heightIn"]);
    expect(create({ heightIn: 4.001 })).toEqual(["heightIn"]);
  });

  it("refuses a size outside the package limits, on all three sides", () => {
    const sides = ["lengthIn", "widthIn", "heightIn"];
    expect(create({ lengthIn: 109, widthIn: 1, heightIn: 1 })).toEqual(sides);
    expect(create({ lengthIn: 60, widthIn: 30, heightIn: 30 })).toEqual(sides);
    expect(create({ lengthIn: 65, widthIn: 25, heightIn: 25 })).toEqual([]);
  });

  it("refuses an empty weight below 0, above the limit or with 3 decimals", () => {
    for (const tareWeightOz of [-1, 2400.01, 1.001]) {
      expect(create({ tareWeightOz })).toEqual(["tareWeightOz"]);
    }
    expect(create({ tareWeightOz: 1.25 })).toEqual([]);
  });

  it("refuses a key it does not name, and the list on an edit", () => {
    for (const key of ["orgId", "status", "id", "archivedAt"]) {
      expect(presetCreateInputSchema.safeParse({ ...base, [key]: "x" }).success, key).toBe(false);
      expect(presetEditInputSchema.safeParse({ name: "x", [key]: "x" }).success, key).toBe(false);
    }
    expect(presetEditInputSchema.safeParse({ name: "x", clientId: null }).success).toBe(false);
  });

  it("edits at least one field, adds none, and takes the three sizes together", () => {
    expect(presetEditInputSchema.safeParse({}).success).toBe(false);
    expect(presetEditInputSchema.parse({ name: "New" })).toEqual({ name: "New" });
    expect(edit({ lengthIn: 10 })).toEqual(["widthIn", "heightIn"]);
    expect(edit({ lengthIn: 10, widthIn: 8, heightIn: 4 })).toEqual([]);
    expect(edit({ lengthIn: 109, widthIn: 1, heightIn: 1 })).toHaveLength(3);
  });
});
