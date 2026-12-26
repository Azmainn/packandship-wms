import { openingStockInputSchema } from "@pns/domain/browser";
import { describe, expect, it } from "vitest";
import { ApiFailure, ApiTimeout } from "./api";
import {
  countOf,
  EMPTY_DRAFT,
  formatCount,
  openingBody,
  type OpeningDraft,
  openingTotals,
  parseQuantity,
  QUANTITY_ERROR,
  quantityError,
  refusedLine,
  setCount,
  stockKeys,
  stockUrl,
  withoutCount,
} from "./stock";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CLIENT = uuid(1);
const product = (n: number) => ({ id: uuid(n), sku: `S-${n}`, name: `P ${n}`, imageUrl: null });
/** A draft typed in this order: `[product number, text]`. */
const typed = (...counts: [number, string][]): OpeningDraft =>
  counts.reduce((draft, [n, text]) => setCount(draft, product(n), text), EMPTY_DRAFT);

describe("stockUrl", () => {
  it("leaves out what is not set, and escapes what is", () => {
    expect(stockUrl(null, { q: "", clientId: null })).toBe("/api/v1/stock?limit=50");
    expect(stockUrl("c=1", { q: "a&b", clientId: CLIENT })).toBe(
      `/api/v1/stock?limit=50&cursor=c%3D1&q=a%26b&clientId=${CLIENT}`,
    );
  });

  it("asks for 100 uncounted products of the client", () => {
    expect(stockUrl(null, { q: "", clientId: CLIENT, uncounted: true })).toBe(
      `/api/v1/stock?limit=100&clientId=${CLIENT}&filter=uncounted`,
    );
  });

  it("a post makes every list old, and no two lists share a key", () => {
    const keys = [
      stockKeys.list({ q: "", clientId: CLIENT }),
      stockKeys.list({ q: "", clientId: null }),
      stockKeys.uncounted(CLIENT, ""),
    ];
    for (const key of keys) expect(key.slice(0, 2)).toEqual(stockKeys.lists);
    expect(new Set(keys.map((k) => JSON.stringify(k))).size).toBe(3);
  });
});

describe("numbers", () => {
  it("have a thousands separator, and one is singular", () => {
    expect(formatCount(1234567)).toBe("1,234,567");
    expect([countOf(1, "product"), countOf(0, "product"), countOf(2000, "unit")]).toEqual([
      "1 product",
      "0 products",
      "2,000 units",
    ]);
  });
});

describe("a typed quantity", () => {
  it("is a whole number from 1 to 1,000,000, or empty", () => {
    expect(["", "  ", "1", " 40 ", "007", "1000000"].map(parseQuantity)).toEqual([
      null,
      null,
      1,
      40,
      7,
      1_000_000,
    ]);
    for (const text of ["0", "-1", "1.5", "1,000", "1e3", "abc", "1000001", "9".repeat(40)]) {
      expect(quantityError(text), text).toBe(QUANTITY_ERROR);
    }
    expect([quantityError(""), quantityError("5")]).toEqual([null, null]);
    expect(QUANTITY_ERROR).toContain("1,000,000");
  });
});

describe("the counts on the page", () => {
  it("keep the order they were first filled in, also when one is changed", () => {
    const draft = typed([5, "1"], [3, "2"], [5, "10"]);
    expect(openingBody(CLIENT, draft)).toEqual({
      clientId: CLIENT,
      lines: [
        { skuId: uuid(5), quantity: 10 },
        { skuId: uuid(3), quantity: 2 },
      ],
    });
  });

  it("an emptied field leaves, and comes back at the end", () => {
    const draft = typed([5, "1"], [3, "2"], [5, " "], [5, "4"]);
    expect([...draft.keys()]).toEqual([uuid(3), uuid(5)]);
    expect([...withoutCount(draft, uuid(3)).keys()]).toEqual([uuid(5)]);
    expect(draft.size).toBe(2);
  });

  it("make a body the API's own schema takes", () => {
    const body = openingBody(CLIENT, typed([5, " 007 "], [3, "1000000"]));
    expect(openingStockInputSchema.parse(body)).toEqual(body);
  });

  it("add up what is right and name what is not", () => {
    expect(openingTotals(EMPTY_DRAFT)).toEqual({
      products: 0,
      units: 0,
      wrong: [],
      tooMany: false,
    });
    expect(openingTotals(typed([5, "1000"], [3, "0"], [4, "2"]))).toEqual({
      products: 3,
      units: 1002,
      wrong: ["S-3"],
      tooMany: false,
    });
  });

  it("200 products fit in a post, 201 do not", () => {
    const many = (n: number) =>
      typed(...Array.from({ length: n }, (_, i): [number, string] => [i, "1"]));
    expect(openingTotals(many(200)).tooMany).toBe(false);
    expect(openingTotals(many(201)).tooMany).toBe(true);
  });
});

describe("refusedLine (AC-22)", () => {
  const sent = openingBody(CLIENT, typed([5, "1"], [3, "2"]));
  const failure = (status: number, details?: unknown) =>
    new ApiFailure(status, "OPENING_ALREADY_POSTED", "Already", details);

  it("finds the product a 409 names by its place", () => {
    expect(refusedLine(failure(409, { index: 1, skuId: "x" }), sent)).toEqual({
      skuId: uuid(3),
      message: "Already",
    });
  });

  it("is null for everything else, which shows in the dialog", () => {
    for (const error of [
      failure(409),
      failure(409, { index: 2 }),
      failure(409, { index: -1 }),
      failure(409, { index: "1" }),
      failure(404, { index: 1 }),
      failure(500, { index: 1 }),
      new ApiTimeout(true),
      new TypeError("network"),
    ]) {
      expect(refusedLine(error, sent)).toBeNull();
    }
  });
});
