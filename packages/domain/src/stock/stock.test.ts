import { describe, expect, it } from "vitest";
import {
  openingStockInputSchema,
  STOCK_KIND_RULES,
  STOCK_LINES_MAX,
  STOCK_MOVEMENT_TYPES,
  STOCK_QUANTITY_MAX,
  STOCK_REASON_CODES,
  STOCK_REASON_DIRECTIONS,
  STOCK_REASON_LABELS,
  stockCorrectionInputSchema,
  type StockPostInput,
  stockPostSchema,
} from ".";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [CLIENT, SKU, LOC, LOC2] = [uuid(1), uuid(2), uuid(3), uuid(4)];

/** The paths a schema refused, or [] when it passed. */
const paths = (
  schema: { safeParse: (v: unknown) => { error?: { issues: { path: PropertyKey[] }[] } } },
  v: unknown,
) => schema.safeParse(v).error?.issues.map((i) => i.path.join(".")) ?? [];

describe("lists", () => {
  it("every kind says what it refuses, and both kinds of this spec refuse all three", () => {
    expect(Object.keys(STOCK_KIND_RULES).sort()).toEqual([...STOCK_MOVEMENT_TYPES].sort());
    for (const rules of Object.values(STOCK_KIND_RULES)) {
      expect(rules).toEqual({ archivedClient: true, shippingOnlyClient: true, archivedSku: true });
    }
  });

  it("the eight reasons, their labels and their directions (owner, 25 Dec 2026)", () => {
    expect(
      STOCK_REASON_CODES.map((r) => [STOCK_REASON_LABELS[r], ...STOCK_REASON_DIRECTIONS[r]]),
    ).toEqual([
      ["Entry mistake", "add", "remove"],
      ["Count correction", "add", "remove"],
      ["Stock received", "add"],
      ["Damaged", "remove"],
      ["Lost", "remove"],
      ["Found", "add"],
      ["Returned to client", "remove"],
      ["Other", "add", "remove"],
    ]);
  });
});

describe("opening stock body (AC-8)", () => {
  const body = (over: object = {}) => ({
    clientId: CLIENT,
    lines: [{ skuId: SKU, quantity: 1 }],
    ...over,
  });

  it("takes 1 to 200 lines of 1 to 1,000,000 whole units, with ids in small letters", () => {
    const upper = body({ clientId: CLIENT.toUpperCase() });
    expect(openingStockInputSchema.parse(upper)).toEqual(body());
    const lines = Array.from({ length: STOCK_LINES_MAX }, (_, i) => ({
      skuId: uuid(i + 10),
      quantity: STOCK_QUANTITY_MAX,
    }));
    expect(paths(openingStockInputSchema, body({ lines }))).toEqual([]);
    expect(
      paths(
        openingStockInputSchema,
        body({ lines: [...lines, { skuId: uuid(999), quantity: 1 }] }),
      ),
    ).toEqual(["lines"]);
    expect(paths(openingStockInputSchema, body({ lines: [] }))).toEqual(["lines"]);
  });

  it.each([0, -1, 1.5, STOCK_QUANTITY_MAX + 1, "1", null, Number.NaN])(
    "refuses the quantity %s",
    (quantity) => {
      expect(paths(openingStockInputSchema, body({ lines: [{ skuId: SKU, quantity }] }))).toEqual([
        "lines.0.quantity",
      ]);
    },
  );

  it("refuses a product listed twice, in any letter case, and names the second", () => {
    const a = "00000000-0000-4000-8000-00000000000a";
    const lines = [a, uuid(5), a.toUpperCase()].map((skuId) => ({ skuId, quantity: 1 }));
    expect(paths(openingStockInputSchema, body({ lines }))).toEqual(["lines.2.skuId"]);
  });

  it.each(["orgId", "locationId", "actorUserId", "type"])("refuses a forged %s", (key) => {
    expect(openingStockInputSchema.safeParse(body({ [key]: SKU })).success).toBe(false);
    const lines = [{ skuId: SKU, quantity: 1, [key]: SKU }];
    expect(openingStockInputSchema.safeParse(body({ lines })).success).toBe(false);
  });
});

describe("correction body (AC-10)", () => {
  const body = (over: object = {}) => ({
    skuId: SKU,
    direction: "add",
    quantity: 3,
    reason: "entry_mistake",
    ...over,
  });

  it("each reason takes exactly its own directions", () => {
    for (const reason of STOCK_REASON_CODES) {
      for (const direction of ["add", "remove"] as const) {
        expect(
          paths(stockCorrectionInputSchema, body({ reason, direction, note: "why" })),
          `${reason} ${direction}`,
        ).toEqual(STOCK_REASON_DIRECTIONS[reason].includes(direction) ? [] : ["direction"]);
      }
    }
  });

  it("'other' needs a note, also when the note is only spaces", () => {
    for (const note of [undefined, "", "  \n "]) {
      expect(paths(stockCorrectionInputSchema, body({ reason: "other", note }))).toEqual(["note"]);
    }
  });

  it("a note is trimmed, at most 500 characters, line breaks allowed, nothing invisible", () => {
    const note = (text: string) => stockCorrectionInputSchema.safeParse(body({ note: text }));
    expect(note("  two\nlines ").data?.note).toBe("two\nlines");
    expect(note("  ").data?.note).toBeUndefined();
    expect(note("x".repeat(500)).success).toBe(true);
    expect(note("x".repeat(501)).success).toBe(false);
    for (const bad of ["a\u0000b", "a\tb", "a\u200bb", "a\u2028b"]) {
      expect(note(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("a post (AC-4 step 1)", () => {
  type Line = StockPostInput["lines"][number];
  const post = (line: object, over: object = {}) => ({
    clientId: CLIENT,
    scanId: "request:x",
    lines: [{ skuId: SKU, type: "opening", toLocationId: LOC, quantity: 1, ...line } as Line],
    ...over,
  });
  const adjust = (line: object) =>
    post({ type: "adjustment", toLocationId: undefined, reasonCode: "entry_mistake", ...line });

  it("one product may be on several lines", () => {
    const line = post({}).lines[0];
    expect(paths(stockPostSchema, post({}, { lines: [line, line] }))).toEqual([]);
  });

  it("every id comes out in small letters", () => {
    const up = (id: string) => id.replace(/0{12}|0+(?=\d$)/, "abcdefabcde").toUpperCase();
    const parsed = stockPostSchema.parse(
      post({ skuId: up(SKU), toLocationId: up(LOC) }, { clientId: up(CLIENT) }),
    );
    expect(parsed.clientId).toBe(up(CLIENT).toLowerCase());
    expect(parsed.lines[0]).toMatchObject({
      skuId: up(SKU).toLowerCase(),
      toLocationId: up(LOC).toLowerCase(),
    });
  });

  it("opening stock has a to side only, and no reason", () => {
    expect(paths(stockPostSchema, post({}))).toEqual([]);
    expect(paths(stockPostSchema, post({ fromLocationId: LOC2 }))).toEqual([
      "lines.0.fromLocationId",
    ]);
    expect(paths(stockPostSchema, post({ toLocationId: undefined }))).toEqual([
      "lines.0.toLocationId",
    ]);
    expect(paths(stockPostSchema, post({ reasonCode: "found" }))).toEqual(["lines.0.reasonCode"]);
  });

  it("a correction has exactly one side, a reason that allows it, and its note", () => {
    expect(paths(stockPostSchema, adjust({ toLocationId: LOC }))).toEqual([]);
    expect(paths(stockPostSchema, adjust({ fromLocationId: LOC }))).toEqual([]);
    for (const sides of [{}, { fromLocationId: LOC, toLocationId: LOC2 }]) {
      expect(paths(stockPostSchema, adjust(sides))).toEqual(["lines.0.toLocationId"]);
    }
    expect(paths(stockPostSchema, adjust({ toLocationId: LOC, reasonCode: undefined }))).toEqual([
      "lines.0.reasonCode",
    ]);
    expect(paths(stockPostSchema, adjust({ toLocationId: LOC, reasonCode: "lost" }))).toEqual([
      "lines.0.toLocationId",
    ]);
    expect(paths(stockPostSchema, adjust({ fromLocationId: LOC, reasonCode: "found" }))).toEqual([
      "lines.0.fromLocationId",
    ]);
    expect(paths(stockPostSchema, adjust({ toLocationId: LOC, reasonCode: "other" }))).toEqual([
      "lines.0.note",
    ]);
  });

  it("a scan id needs a known prefix and something after it", () => {
    for (const bad of [
      "",
      "request",
      "request:",
      "shipment:1",
      "Request:1",
      "1",
      "x".repeat(201),
    ]) {
      expect(paths(stockPostSchema, post({}, { scanId: bad })), bad).toContain("scanId");
    }
    expect(paths(stockPostSchema, post({}, { scanId: `request:${"x".repeat(192)}` }))).toEqual([]);
    expect(paths(stockPostSchema, post({}, { scanId: `request:${"x".repeat(193)}` }))).toEqual([
      "scanId",
    ]);
  });
});
