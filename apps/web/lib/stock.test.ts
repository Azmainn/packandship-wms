import {
  openingStockInputSchema,
  STOCK_REASON_CODES,
  STOCK_REASON_DIRECTIONS,
  stockCorrectionInputSchema,
} from "@pns/domain/browser";
import { describe, expect, it } from "vitest";
import { ApiFailure, ApiTimeout, messageOf } from "./api";
import {
  type CorrectionDraft,
  correctionAfterUnsure,
  correctionRefusal,
  countedNow,
  countOf,
  EMPTY_CORRECTION,
  EMPTY_DRAFT,
  formatCount,
  historyUrl,
  leftToast,
  movementLabel,
  onHandLine,
  tooManyError,
  openingBody,
  type OpeningDraft,
  openingTotals,
  overText,
  parseQuantity,
  provesUnsaved,
  QUANTITY_ERROR,
  quantityError,
  readCorrection,
  reservedWarning,
  refusedLine,
  retryRefusal,
  saveFailure,
  setCount,
  signedQuantity,
  stockKeys,
  stockUrl,
  withoutCounts,
  withReason,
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
    for (const code of ["CLIENT_ARCHIVED", "CLIENT_SHIPPING_ONLY", "INSUFFICIENT_STOCK"]) {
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

describe("correctionAfterUnsure", () => {
  const ended = new ApiFailure(401, "SESSION_EXPIRED", "so nothing was saved");

  it("promises no double save only when the same key is sent again", () => {
    expect(messageOf(correctionAfterUnsure(ended, true))).toContain("nothing is saved twice");
    const fresh = messageOf(correctionAfterUnsure(ended, false));
    expect(fresh).toContain("check the history before you save again");
    expect(fresh).not.toMatch(/nothing (was|is) saved/);
    const archived = new ApiFailure(409, "SKU_ARCHIVED", "This product is archived");
    expect(correctionAfterUnsure(archived, false)).toBe(archived);
  });
});

describe("saveFailure", () => {
  it("a timeout, a lost connection and a server fault all say it may be saved", () => {
    for (const error of [
      new ApiTimeout(true),
      new TypeError("Failed to fetch"),
      new ApiFailure(500, "INTERNAL_ERROR", "Something broke"),
    ]) {
      expect(messageOf(saveFailure(error, "correction"))).toBe(
        "No answer came back, so this may or may not have been saved. Try again: the same correction is never saved twice.",
      );
    }
    const refused = new ApiFailure(409, "SKU_ARCHIVED", "This product is archived");
    expect(saveFailure(refused, "stock")).toBe(refused);
  });
});

describe("leftToast", () => {
  const what = { saved: "The correction", look: "Look at the history." };

  it("never tells someone who left to try again", () => {
    expect(leftToast(new ApiTimeout(true, "Try again: x"), true, what)).toBe(
      "The correction may not be saved. Look at the history.",
    );
    const ended = new ApiFailure(401, "SESSION_EXPIRED", "Come back here and send this again.");
    expect(leftToast(ended, false, what)).toBe(
      "The correction was not saved. Your session has ended.",
    );
    const archived = new ApiFailure(409, "CLIENT_ARCHIVED", "This client is archived");
    expect(leftToast(archived, false, what)).toBe(
      "The correction was not saved. This client is archived",
    );
  });
});

describe("the history", () => {
  it("shows the sign, the kind and the reason", () => {
    expect(signedQuantity({ direction: "in", quantity: 1200 })).toBe("+1,200");
    expect(signedQuantity({ direction: "out", quantity: 3 })).toBe("-3");
    expect(movementLabel({ type: "opening", reason: null })).toBe("Opening stock");
    expect(movementLabel({ type: "adjustment", reason: "returned_to_client" })).toBe(
      "Returned to client",
    );
    expect(historyUrl("x", "c=1")).toBe("/api/v1/stock/x/movements?limit=50&cursor=c%3D1");
  });
});

describe("a correction (AC-23)", () => {
  const item = { sku: product(7), onHand: 40 };
  const draft = (over: Partial<CorrectionDraft>): CorrectionDraft => ({
    ...EMPTY_CORRECTION,
    ...over,
  });
  const errorsOf = (over: Partial<CorrectionDraft>, onHand = 40) => {
    const read = readCorrection({ ...item, onHand }, draft(over));
    return read.ok ? null : read.errors;
  };

  it("a reason that goes one way sets the direction; another keeps the choice", () => {
    for (const reason of STOCK_REASON_CODES) {
      const ways = STOCK_REASON_DIRECTIONS[reason];
      const { direction } = withReason(draft({ direction: "add" }), reason);
      expect(direction, reason).toBe(ways.length === 1 ? ways[0] : "add");
    }
  });

  it("spec 0021 AC-23: warns when a removal leaves less than is reserved", () => {
    const at = (over: Partial<CorrectionDraft>, onHand = 6, reserved = 5) =>
      reservedWarning({ onHand, reserved }, draft(over));
    expect(at({ direction: "remove", quantity: "4" })).toBe(
      "5 are reserved for orders. The newest of those orders will go back to Awaiting stock.",
    );
    expect(at({ direction: "remove", quantity: "6" }, 6, 1)).toMatch(/^1 is reserved for orders\./);
    // Exactly what is reserved stays, nothing is reserved, more than there is, or not typed yet.
    expect(at({ direction: "remove", quantity: "1" })).toBeNull();
    expect(at({ direction: "remove", quantity: "6" }, 6, 0)).toBeNull();
    expect(at({ direction: "remove", quantity: "7" })).toBeNull();
    expect(at({ direction: "remove" })).toBeNull();
    // Stock that comes in never takes any back, also when the shelf is short already.
    expect(at({ direction: "add", quantity: "1" }, 2)).toBeNull();
  });

  it("says what on hand becomes, once there is enough to tell", () => {
    expect(onHandLine(40, draft({ quantity: "3" }))).toBeNull();
    expect(onHandLine(40, draft({ direction: "remove", quantity: "x" }))).toBeNull();
    expect(onHandLine(40, draft({ direction: "remove", quantity: "3" }))).toBe(
      "On hand goes from 40 to 37",
    );
    expect(onHandLine(0, draft({ direction: "add", quantity: "1200" }))).toBe(
      "On hand goes from 0 to 1,200",
    );
    expect(onHandLine(40, draft({ direction: "remove", quantity: "40" }))).toBe(
      "On hand goes from 40 to 0",
    );
    // Never a number below zero: the quantity has an error instead.
    const tooMany = draft({ direction: "remove", quantity: "41" });
    expect(onHandLine(40, tooMany)).toBeNull();
    expect(tooManyError(40, tooMany)).toBe("Only 40 on hand");
    for (const fine of [
      draft({ quantity: "41" }),
      draft({ direction: "remove", quantity: "40" }),
    ]) {
      expect(tooManyError(40, fine)).toBeUndefined();
    }
  });

  it("names everything that is missing at once", () => {
    expect(errorsOf({})).toEqual({
      reason: "Choose a reason",
      direction: "Choose Add or Remove",
      quantity: "Enter a quantity",
    });
    expect(errorsOf({ reason: "other", quantity: "0" })).toEqual({
      direction: "Choose Add or Remove",
      quantity: QUANTITY_ERROR,
      note: "Say why in a note",
    });
    const good = { reason: "lost", direction: "remove", quantity: "3" } as const;
    expect(errorsOf({ ...good, quantity: "41" })).toEqual({ quantity: "Only 40 on hand" });
    expect(errorsOf({ ...good, note: "x".repeat(501) })).toEqual({
      note: "Use at most 500 characters",
    });
    expect(errorsOf({ ...good, note: "a\u200bb" })).toEqual({ note: "Use plain text" });
    expect(errorsOf(good)).toBeNull();
  });

  it("makes a body the API's own schema takes, and says the same in one sentence", () => {
    const read = readCorrection(
      item,
      draft({ reason: "damaged", direction: "remove", quantity: " 3 ", note: "  wet " }),
    );
    if (!read.ok) throw new Error("expected a body");
    expect(read.body).toEqual({
      skuId: uuid(7),
      direction: "remove",
      quantity: 3,
      reason: "damaged",
      note: "wet",
    });
    expect(stockCorrectionInputSchema.parse(read.body)).toEqual(read.body);
    expect(read.sentence).toBe("This removes 3 units as Damaged, so on hand goes from 40 to 37.");
    const add = readCorrection(item, draft({ reason: "found", direction: "add", quantity: "1" }));
    expect(add.ok && add.sentence).toBe(
      "This adds 1 unit as Found, so on hand goes from 40 to 41.",
    );
  });

  it("a refusal for too many says how many there are", () => {
    const refused = (details?: unknown) =>
      messageOf(
        correctionRefusal(new ApiFailure(409, "INSUFFICIENT_STOCK", "Not enough", details)),
      );
    expect(refused({ skuId: uuid(7), onHand: 1200 })).toBe("Only 1,200 on hand");
    expect(refused()).toBe("Not enough");
    const other = new ApiFailure(409, "SKU_ARCHIVED", "This product is archived");
    expect(correctionRefusal(other)).toBe(other);
  });
});
