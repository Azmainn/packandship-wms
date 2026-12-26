import { openingStockInputSchema } from "@pns/domain/browser";
import { describe, expect, it } from "vitest";
import { ApiFailure, ApiTimeout, messageOf } from "./api";
import {
  countedNow,
  countOf,
  EMPTY_DRAFT,
  formatCount,
  openingBody,
  type OpeningDraft,
  openingTotals,
  overText,
  parseQuantity,
  provesUnsaved,
  QUANTITY_ERROR,
  quantityError,
  refusedLine,
  retryRefusal,
  setCount,
  stockKeys,
  stockUrl,
  withoutCounts,
  wrongText,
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
    expect(stockUrl(null, { q: "", clientId: CLIENT, uncounted: true, limit: 100 })).toBe(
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
    // No comma: the page refuses a typed one.
    expect(QUANTITY_ERROR).toBe("Use a whole number from 1 to 1000000");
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
    expect([...withoutCounts(draft, [uuid(3), uuid(9)]).keys()]).toEqual([uuid(5)]);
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
      over: 0,
    });
    expect(openingTotals(typed([5, "1000"], [3, "0"], [4, "2"]))).toEqual({
      products: 3,
      units: 1002,
      wrong: [product(3)],
      over: 0,
    });
  });

  it("say how many need fixing, also when not all are named", () => {
    const wrong = (n: number) => wrongText(Array.from({ length: n }, (_, i) => product(i + 1)));
    expect([1, 2, 3, 5].map(wrong)).toEqual([
      "Fix the quantity of S-1 first.",
      "Fix 2 quantities first: S-1, S-2.",
      "Fix 3 quantities first: S-1, S-2, S-3.",
      "Fix 5 quantities first: S-1, S-2, S-3 and 2 more.",
    ]);
  });

  it("say what to do with more than one save may hold", () => {
    expect([1, 3].map(overText)).toEqual([
      "You can save 200 products at a time. Clear 1 for now, save, then enter that one.",
      "You can save 200 products at a time. Clear 3 for now, save, then enter those 3.",
    ]);
  });

  it("200 products fit in a post; it says how many are over", () => {
    const many = (n: number) =>
      typed(...Array.from({ length: n }, (_, i): [number, string] => [i, "1"]));
    expect([200, 201, 207].map((n) => openingTotals(many(n)).over)).toEqual([0, 1, 7]);
  });
});

describe("refusedLine (AC-22)", () => {
  const sent = openingBody(CLIENT, typed([5, "1"], [3, "2"]));
  const failure = (status: number, details?: unknown) =>
    new ApiFailure(status, "OPENING_ALREADY_POSTED", "Already", details);

  it("finds the product a 409 names by its place", () => {
    expect(refusedLine(failure(409, { index: 1, skuId: "x" }), sent)).toEqual({
      skuId: uuid(3),
      code: "OPENING_ALREADY_POSTED",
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

describe("countedNow", () => {
  const notFound = () => new ApiFailure(404, "NOT_FOUND", "Product not found");

  it("asks once per product, a few at a time, and keeps their order", async () => {
    const asked: string[] = [];
    let running = 0;
    let most = 0;
    const ids = Array.from({ length: 200 }, (_, i) => uuid(i));
    const counted = await countedNow(ids, async (id) => {
      asked.push(id);
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, id === uuid(0) ? 5 : 0));
      running--;
      return { counted: Number(id.slice(-3)) % 50 === 0 };
    });
    expect(asked.sort()).toEqual([...ids].sort());
    expect(most).toBe(6);
    expect(counted).toEqual([0, 50, 100, 150].map(uuid));
  });

  it("a product that is not found is not called counted, and does not stop the rest", async () => {
    const load = (id: string) =>
      id === uuid(1) ? Promise.reject(notFound()) : Promise.resolve({ counted: true });
    expect(await countedNow([uuid(1), uuid(2)], load)).toEqual([uuid(2)]);
  });

  it("asks no more once the person has left", async () => {
    let asked = 0;
    const load = () => Promise.resolve({ counted: ++asked > 0 });
    const ids = Array.from({ length: 200 }, (_, i) => uuid(i));
    await countedNow(ids, load, () => asked >= 10);
    expect(asked).toBe(10);
    await countedNow(ids, load, () => true);
    expect(asked).toBe(10);
  });

  it("any other failure ends it, and no more are asked", async () => {
    let asked = 0;
    const down = countedNow(
      Array.from({ length: 200 }, (_, i) => uuid(i)),
      () => {
        asked++;
        return Promise.reject(new ApiFailure(500, "INTERNAL_ERROR", "down"));
      },
    );
    await expect(down).rejects.toThrow("down");
    expect(asked).toBeLessThanOrEqual(6);
  });
});

// The server's side of this is in stock.e2e.test.ts: which refusals come before the key.
describe("provesUnsaved", () => {
  const answer = (status: number, code: string, details?: unknown) =>
    provesUnsaved(new ApiFailure(status, code, "x", details));

  it("is true for a refusal given after the key was looked up", () => {
    for (const code of ["CLIENT_ARCHIVED", "CLIENT_SHIPPING_ONLY"]) {
      expect(answer(409, code), code).toBe(true);
    }
    for (const code of ["SKU_ARCHIVED", "OPENING_ALREADY_POSTED"]) {
      expect(answer(409, code, { index: 0 }), code).toBe(true);
    }
    expect(answer(404, "NOT_FOUND", { index: 3 })).toBe(true);
  });

  it("is false for one given before, and for no answer at all", () => {
    for (const [status, code] of [
      [401, "SESSION_EXPIRED"],
      [403, "FORBIDDEN"],
      [404, "NOT_FOUND"], // the client
      [409, "STOCK_REQUEST_KEY_CONFLICT"],
      [409, "SOMETHING_NEW"],
      [413, "PAYLOAD_TOO_LARGE"],
      [422, "VALIDATION_FAILED"],
      [429, "TOO_MANY_REQUESTS"],
      [500, "INTERNAL_ERROR"],
    ] as const) {
      expect(answer(status, code), `${status} ${code}`).toBe(false);
    }
    expect(provesUnsaved(new ApiTimeout(true))).toBe(false);
    expect(provesUnsaved(new TypeError("network"))).toBe(false);
  });
});

describe("retryRefusal", () => {
  it("claims nothing about the first try when the session has ended", () => {
    const shared = "Your session has ended, so nothing was saved.";
    for (const code of ["UNAUTHENTICATED", "SESSION_EXPIRED"]) {
      const text = messageOf(retryRefusal(new ApiFailure(401, code, shared)));
      expect(text).toContain("Your session has ended. Sign in again");
      expect(text).not.toContain("nothing was saved");
    }
  });

  it("leaves every other answer as it is", () => {
    for (const error of [new ApiFailure(429, "TOO_MANY_REQUESTS", "x"), new ApiTimeout(true)]) {
      expect(retryRefusal(error)).toBe(error);
    }
  });
});
