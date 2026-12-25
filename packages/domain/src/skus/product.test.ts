import { describe, expect, it } from "vitest";
import {
  HANDLING_FLAG_LABELS,
  HANDLING_FLAGS,
  SKU_STATUSES,
  skuCreateInputSchema,
  skuEditInputSchema,
} from "./product";

const CLIENT = "6f1c2a4e-8b3d-4c5e-9f60-7a8b9c0d1e2f";
const base = { clientId: CLIENT, sku: "TEE-BLK-M", name: "Black tee, M" };

const paths = (r: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  (r.error?.issues ?? []).map((i) => i.path.join("."));
const create = (extra: object) => paths(skuCreateInputSchema.safeParse({ ...base, ...extra }));
const edit = (body: unknown) => paths(skuEditInputSchema.safeParse(body));

/** Each field rule of spec 0014, broken once: the same on create and on edit. */
const BROKEN: [field: string, value: unknown, path: string][] = [
  ["sku", "", "sku"],
  ["sku", "   ", "sku"],
  ["sku", "x".repeat(256), "sku"],
  ["sku", "TEE\nM", "sku"],
  ["sku", "TEE\u200bM", "sku"],
  ["sku", "TEE\u2028M", "sku"],
  ["sku", 12, "sku"],
  ["sku", null, "sku"],
  ["name", "", "name"],
  ["name", "x".repeat(201), "name"],
  ["name", "Nul\u0000", "name"],
  ["barcodes", null, "barcodes"],
  ["barcodes", [""], "barcodes.0"],
  ["barcodes", ["ok", "x".repeat(256)], "barcodes.1"],
  ["barcodes", ["a\tb"], "barcodes.0"],
  ["barcodes", ["1", "2", " 1 "], "barcodes.2"],
  ["barcodes", Array.from({ length: 21 }, (_, i) => `b${i}`), "barcodes"],
  ["weightOz", 0, "weightOz"],
  ["weightOz", -1, "weightOz"],
  ["weightOz", 10_000, "weightOz"],
  ["weightOz", 1.005, "weightOz"],
  ["weightOz", "5", "weightOz"],
  ["handlingFlags", ["sharp"], "handlingFlags.0"],
  ["handlingFlags", ["fragile", "fragile"], "handlingFlags.1"],
  ["reorderLevel", -1, "reorderLevel"],
  ["reorderLevel", 1.5, "reorderLevel"],
  ["reorderLevel", 1_000_001, "reorderLevel"],
  ["safetyStock", null, "safetyStock"],
  ["safetyStock", -1, "safetyStock"],
  ["safetyStock", 1_000_001, "safetyStock"],
];

describe("product field rules (spec 0014 AC-2, AC-8)", () => {
  it.each(BROKEN)("refuses %s = %j, on create and on edit", (field, value, path) => {
    expect(new Set(create({ [field]: value }))).toEqual(new Set([path]));
    expect(new Set(edit({ [field]: value }))).toEqual(new Set([path]));
  });

  it("refuses a bad dimension, naming it", () => {
    for (const bad of [0, -2, 1000, 1.234]) {
      const dims = { lengthIn: bad, widthIn: 2, heightIn: 3 };
      expect(create(dims)).toEqual(["lengthIn"]);
      expect(edit(dims)).toEqual(["lengthIn"]);
    }
  });

  it("accepts the limits themselves", () => {
    const limits = {
      sku: "x".repeat(255),
      name: "x".repeat(200),
      barcodes: Array.from({ length: 20 }, (_, i) => `${i}`.padStart(255, "0")),
      weightOz: 9_999.99,
      lengthIn: 999.99,
      widthIn: 0.01,
      heightIn: 0.29,
      reorderLevel: 1_000_000,
      safetyStock: 1_000_000,
    };
    expect(create(limits)).toEqual([]);
    expect(edit(limits)).toEqual([]);
  });
});

describe("skuCreateInputSchema (AC-2)", () => {
  it("needs a client, a code and a name; fills the rest", () => {
    expect(paths(skuCreateInputSchema.safeParse({})).sort()).toEqual(["clientId", "name", "sku"]);
    expect(skuCreateInputSchema.parse({ ...base, sku: "  tee-1 ", name: " Tee " })).toEqual({
      clientId: CLIENT,
      sku: "tee-1",
      name: "Tee",
      barcodes: [],
      weightOz: null,
      lengthIn: null,
      widthIn: null,
      heightIn: null,
      handlingFlags: [],
      reorderLevel: null,
      safetyStock: 0,
    });
  });

  it("refuses a key it does not name", () => {
    for (const key of ["orgId", "status", "imageUrl", "id", "archivedAt"]) {
      expect(skuCreateInputSchema.safeParse({ ...base, [key]: "x" }).success, key).toBe(false);
    }
  });

  it("takes the three dimensions together or not at all, naming what is missing", () => {
    expect(create({ lengthIn: 1 })).toEqual(["widthIn", "heightIn"]);
    expect(create({ lengthIn: 1, widthIn: 2, heightIn: null })).toEqual(["heightIn"]);
    expect(create({ lengthIn: null, widthIn: null, heightIn: null })).toEqual([]);
    expect(create({ lengthIn: 1, widthIn: 2, heightIn: 3 })).toEqual([]);
  });

  it("keeps flags in the list's own order, and barcodes trimmed as sent", () => {
    const r = skuCreateInputSchema.parse({
      ...base,
      handlingFlags: ["hazmat", "fragile"],
      barcodes: [" B ", "b"],
    });
    expect(r.handlingFlags).toEqual(["fragile", "hazmat"]);
    expect(r.barcodes).toEqual(["B", "b"]);
  });
});

describe("skuEditInputSchema (AC-8)", () => {
  it("needs at least one field and adds none of its own", () => {
    expect(skuEditInputSchema.safeParse({}).success).toBe(false);
    expect(skuEditInputSchema.parse({ weightOz: null })).toEqual({ weightOz: null });
  });

  it("never takes the client, the status or the photo", () => {
    for (const key of ["clientId", "status", "imageUrl", "orgId"]) {
      expect(skuEditInputSchema.safeParse({ name: "x", [key]: "x" }).success, key).toBe(false);
    }
  });

  it("takes all three dimension keys or none, all set or all cleared", () => {
    expect(edit({ lengthIn: 1, widthIn: 2 })).toEqual(["heightIn"]);
    expect(edit({ lengthIn: null })).toEqual(["widthIn", "heightIn"]);
    expect(edit({ lengthIn: 1, widthIn: 2, heightIn: null })).toEqual(["heightIn"]);
    expect(edit({ lengthIn: null, widthIn: null, heightIn: null })).toEqual([]);
  });
});

it("the lists are the owner's, in order, each flag with a label", () => {
  expect(SKU_STATUSES).toEqual(["active", "archived"]);
  expect(HANDLING_FLAGS.map((f) => HANDLING_FLAG_LABELS[f])).toEqual([
    "Fragile",
    "Liquid",
    "Hazmat (ground only)",
    "Ships in its own box",
    "Adult signature required",
  ]);
});
