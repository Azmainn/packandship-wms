import { describe, expect, it } from "vitest";
import {
  checkPackage,
  filledWeightOz,
  isBelowProductsTotal,
  itemsSignatureText,
  PACKAGE_LIMITS,
  PACKAGE_PROBLEM_LABELS,
  PACKAGE_PROBLEMS,
  PACKAGE_WARNINGS,
  packageReadiness,
  productsWeight,
} from "./package";

const box = (
  lengthIn: number,
  widthIn: number,
  heightIn: number,
  weightOz: number | null = 16,
) => ({
  lengthIn,
  widthIn,
  heightIn,
  weightOz,
});
const noSize = { lengthIn: null, widthIn: null, heightIn: null };
const refusals = (values: Parameters<typeof checkPackage>[0]) => {
  const check = checkPackage(values);
  return check.ok ? [] : check.refusals;
};

describe("checkPackage (AC-9)", () => {
  it("has the widest limits of the carriers sold", () => {
    expect(PACKAGE_LIMITS).toEqual({ weightOz: 2400, longestSideIn: 108, lengthPlusGirthIn: 165 });
  });

  it("takes a package up to each limit, and refuses a hundredth over it", () => {
    expect(checkPackage(box(108, 14.25, 14.25, 2400))).toEqual({ ok: true, problems: [] });
    expect(refusals(box(108.01, 1, 1))).toEqual(["side_too_long"]);
    expect(refusals(box(65, 25, 25))).toEqual([]);
    expect(refusals(box(65.01, 25, 25))).toEqual(["girth_too_large"]);
    expect(refusals(box(10, 10, 10, 2400.01))).toEqual(["weight_too_heavy"]);
  });

  it("refuses the spec's three examples: 151 lb, a 109 in side, 60 by 30 by 30", () => {
    expect(refusals(box(10, 10, 10, 151 * 16))).toEqual(["weight_too_heavy"]);
    expect(refusals(box(109, 1, 1))).toEqual(["side_too_long"]);
    expect(refusals(box(60, 30, 30))).toEqual(["girth_too_large"]);
  });

  it("finds the longest side whichever field holds it", () => {
    for (const [l, w, h] of [
      [109, 1, 1],
      [1, 109, 1],
      [1, 1, 109],
    ] as const) {
      expect(refusals(box(l, w, h))).toEqual(["side_too_long"]);
    }
  });

  it("adds decimals exactly", () => {
    // 64.8 + 2 × (25.05 + 25.05) is 165 and a hair in floating point.
    expect(refusals(box(64.8, 25.05, 25.05))).toEqual([]);
  });

  it("refuses zero, less, a third decimal and what is not a number", () => {
    for (const side of [0, -1, NaN]) {
      expect(refusals(box(10, side, 10))).toEqual(["size_not_positive"]);
      expect(refusals(box(10, 10, 10, side))).toEqual(["weight_not_positive"]);
    }
    expect(refusals(box(10.001, 10, 10))).toEqual(["size_decimals"]);
    expect(refusals(box(10, 10, 10, 1.234))).toEqual(["weight_decimals"]);
    expect(refusals(box(Infinity, 1, 1, Infinity))).toEqual([
      "side_too_long",
      "girth_too_large",
      "weight_too_heavy",
    ]);
  });

  it("refuses some sizes without the others", () => {
    expect(refusals({ ...noSize, lengthIn: 10, weightOz: 5 })).toEqual(["size_incomplete"]);
    expect(refusals({ lengthIn: 10, widthIn: 10, heightIn: null, weightOz: null })).toEqual([
      "size_incomplete",
    ]);
  });

  it("names every refusal at once, with the one code", () => {
    expect(checkPackage(box(109, 40, 40, 0))).toEqual({
      ok: false,
      code: "PACKAGE_OUT_OF_RANGE",
      refusals: ["side_too_long", "girth_too_large", "weight_not_positive"],
    });
  });

  it("takes a package with no size or no weight, and says what is missing", () => {
    expect(checkPackage(box(10, 10, 10, null))).toEqual({ ok: true, problems: ["weight_missing"] });
    expect(checkPackage({ ...noSize, weightOz: 5 })).toEqual({
      ok: true,
      problems: ["size_missing"],
    });
    expect(checkPackage({ ...noSize, weightOz: null })).toEqual({
      ok: true,
      problems: ["size_missing", "weight_missing"],
    });
  });
});

describe("packageReadiness (AC-9, AC-15)", () => {
  const same = { savedFor: "a:1", itemsNow: "a:1" };

  it("is ready only with sizes, a weight and unchanged items", () => {
    expect(packageReadiness(box(1, 1, 1), same)).toEqual({ ready: true, problems: [] });
    expect(packageReadiness(box(1, 1, 1, null), same)).toEqual({
      ready: false,
      problems: ["weight_missing"],
    });
    expect(packageReadiness(box(1, 1, 1), { savedFor: "a:1", itemsNow: "a:2" })).toEqual({
      ready: false,
      problems: ["items_changed"],
    });
    expect(
      packageReadiness({ ...noSize, weightOz: null }, { savedFor: "a:1", itemsNow: "b:1" }),
    ).toEqual({ ready: false, problems: [...PACKAGE_PROBLEMS] });
  });

  it("is never ready with values that could not be saved today", () => {
    expect(packageReadiness(box(109, 1, 1), same)).toEqual({ ready: false, problems: [] });
  });

  it("has the screen's words for each reason", () => {
    expect(PACKAGE_PROBLEM_LABELS).toEqual({
      size_missing: "Needs a size",
      weight_missing: "Needs a weight",
      items_changed: "Check the package",
    });
  });
});

describe("the weight (AC-6, AC-10)", () => {
  const product = (weightOz: number | null, quantity = 1, skuId: string | null = "s") => ({
    skuId,
    quantity,
    weightOz,
  });

  it("adds each product's weight times its quantity, in hundredths of an ounce", () => {
    expect(productsWeight([product(4.5, 3), product(0.1, 7)])).toBe(1420);
    expect(productsWeight([product(0.29, 100)])).toBe(2900);
  });

  it("is unknown with an unmatched line, a product without a weight, or no line", () => {
    expect(productsWeight([product(4), product(4, 1, null)])).toBeNull();
    expect(productsWeight([product(4), product(null)])).toBeNull();
    expect(productsWeight([])).toBeNull();
  });

  it("adds the empty box, exactly, and stays empty when the products' is unknown", () => {
    expect(filledWeightOz(0.1, 0.2)).toBe(0.3);
    expect(filledWeightOz(20.5, 0)).toBe(20.5);
    expect(filledWeightOz(null, 3)).toBeNull();
  });

  it("warns below the products' total only, and never refuses the weight", () => {
    expect(PACKAGE_WARNINGS).toEqual(["below_products_total"]);
    expect(isBelowProductsTotal(19.99, 20)).toBe(true);
    expect(isBelowProductsTotal(20, 20)).toBe(false);
    expect(isBelowProductsTotal(0.01, null)).toBe(false);
    expect(isBelowProductsTotal(null, 20)).toBe(false);
    expect(checkPackage(box(1, 1, 1, 0.01)).ok).toBe(true);
  });
});

describe("itemsSignatureText (AC-15)", () => {
  const of = (lineId: string, skuId: string | null, quantity: number) => ({
    lineId,
    skuId,
    quantity,
  });

  it("sums per product and sorts by id, whatever the lines' order", () => {
    const text = itemsSignatureText([of("1", "b", 1), of("2", "a", 2), of("3", "b", 4)]);
    expect(text).toBe("a:2,b:5");
    expect(itemsSignatureText([of("9", "b", 5), of("8", "a", 2)])).toBe(text);
  });

  it("changes with a product and with a quantity", () => {
    const text = itemsSignatureText([of("1", "a", 1)]);
    expect(itemsSignatureText([of("1", "a", 2)])).not.toBe(text);
    expect(itemsSignatureText([of("1", "b", 1)])).not.toBe(text);
  });

  it("makes an order with an unmatched line equal no other, but itself", () => {
    const order = [of("line-1", null, 1), of("2", "a", 1)];
    expect(itemsSignatureText(order)).toBe("a:1,line-1:1");
    expect(itemsSignatureText([of("line-3", null, 1), of("4", "a", 1)])).not.toBe(
      itemsSignatureText(order),
    );
  });
});
