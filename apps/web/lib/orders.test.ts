import { ADDRESS_PROBLEM_LABELS, ADDRESS_PROBLEMS, ORDER_STATUSES } from "@pns/domain/browser";
import { orderListItemSchema } from "@pns/shared/orders";
import { describe, expect, it } from "vitest";
import { ApiFailure, ApiTimeout } from "./api";
import {
  ageText,
  clientOf,
  describedLine,
  EMPTY_ORDER_DRAFT,
  inactiveProducts,
  MAY_NOT_BE_SAVED,
  type OrderDraft,
  orderErrors,
  type OrderListItem,
  ordersCall,
  leavesOut,
  lineName,
  pickerChoices,
  placeText,
  plural,
  readOrder,
  productLine,
  reasonsOf,
  savedToast,
  saveUnclear,
  unclearText,
  withoutErrors,
  wordsRefused,
} from "./orders";
import { plainTab } from "./order-queue";

const CLIENT = "0b9a8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const TEE = {
  id: "6f1c2a4e-8b3d-4c5e-9f60-7a8b9c0d1e2f",
  sku: "TEE-1",
  name: "Black tee",
  imageUrl: null,
};
const MUG = { ...TEE, id: "7a1c2a4e-8b3d-4c5e-9f60-7a8b9c0d1e2f", sku: "MUG-1", name: "Mug" };

const good: OrderDraft = {
  linesClientId: CLIENT,
  clientId: CLIENT,
  shipTo: {
    ...EMPTY_ORDER_DRAFT.shipTo,
    name: "Jane Doe",
    address1: "1 Main St",
    city: "Austin",
    region: "TX",
    postalCode: "78701",
  },
  lines: [{ ...productLine(TEE), quantity: "2" }],
};
const errorsOf = (over: Partial<OrderDraft>) => {
  const read = readOrder({ ...good, ...over });
  return read.kind === "complete" ? {} : read.errors;
};
const refusal = (status: number, code: string, details?: unknown) =>
  new ApiFailure(status, code, "The server's words", details);

describe("the list's texts", () => {
  it("asks for its tab, and for the picked client when there is one", () => {
    const plain = { ...plainTab("ready"), clientId: null, words: "" };
    expect(ordersCall(null, plain)).toEqual({ path: "/api/v1/orders?limit=50&tab=ready" });
    expect(ordersCall("abc", { ...plain, tab: "all", clientId: CLIENT })).toEqual({
      path: `/api/v1/orders?limit=50&cursor=abc&tab=all&clientId=${CLIENT}`,
    });
  });

  it("asks with every filter, and sends search words in a body only (spec 0020 AC-13)", () => {
    const filter = {
      ...plainTab("all"),
      clientId: CLIENT,
      storeId: "s-1",
      range: "week",
      status: ["NEW", "ON_HOLD"],
      skuId: "p-1",
      words: "",
    } as const;
    expect(ordersCall(null, filter).path).toBe(
      `/api/v1/orders?limit=50&tab=all&clientId=${CLIENT}&storeId=s-1&range=week&skuId=p-1&status=NEW%2CON_HOLD`,
    );
    expect(ordersCall("abc", { ...filter, words: "jane doe" })).toEqual({
      path: "/api/v1/orders/search",
      readOnly: true,
      body: {
        text: "jane doe",
        tab: "all",
        clientId: CLIENT,
        storeId: "s-1",
        range: "week",
        status: ["NEW", "ON_HOLD"],
        skuId: "p-1",
        limit: 50,
        cursor: "abc",
      },
    });
    // Spec 0022 AC-6: the reason, in both kinds of call.
    const abroad = {
      ...plainTab("all"),
      clientId: null,
      words: "",
      reason: "outside_area",
    } as const;
    expect(ordersCall(null, abroad).path).toBe(
      "/api/v1/orders?limit=50&tab=all&reason=outside_area",
    );
    expect(ordersCall(null, { ...abroad, words: "x" }).body).toMatchObject({
      reason: "outside_area",
    });
  });

  it("spec 0027 AC-4: asks for only this product, and never without one", () => {
    const only = { ...plainTab("ready"), clientId: null, words: "", skuId: "p-1", onlySku: true };
    expect(ordersCall(null, only).path).toBe(
      "/api/v1/orders?limit=50&tab=ready&skuId=p-1&onlySku=true",
    );
    expect(ordersCall(null, { ...only, words: "x" }).body).toMatchObject({
      skuId: "p-1",
      onlySku: true,
    });
    expect(ordersCall(null, { ...only, skuId: null }).path).toBe(
      "/api/v1/orders?limit=50&tab=ready",
    );
  });

  it("knows a refusal of the words from any other", () => {
    const at = (path: string) => refusal(422, "VALIDATION_FAILED", { issues: [{ path }] });
    expect([at("text"), at("cursor"), new Error("x")].map(wordsRefused)).toEqual([
      true,
      false,
      false,
    ]);
  });

  it.each([
    [-5_000, "now"],
    [59_999, "now"],
    [60_000, "1 min"],
    [3_599_999, "59 min"],
    [5 * 3_600_000, "5 h"],
    [86_399_999, "23 h"],
    [86_400_000, "1 day"],
    [3 * 86_400_000, "3 days"],
  ])("an order placed %i ms ago reads %s", (age, text) => {
    const now = Date.parse("2026-12-26T10:00:00Z");
    expect(ageText(new Date(now - age).toISOString(), now)).toBe(text);
  });

  it("counts units and names a place with what is there", () => {
    expect([plural(1, "unit"), plural(1200, "unit")]).toEqual(["1 unit", "1,200 units"]);
    const place = (city: string | null, region: string | null) =>
      placeText({ name: null, city, region, unreadable: false });
    expect([place("Austin", "TX"), place(null, "TX"), place(null, null)]).toEqual([
      "Austin, TX",
      "TX",
      "",
    ]);
  });
});

describe("the product picker (AC-16)", () => {
  const tee = { ...TEE, barcodes: ["4006381333931"] };
  const mug = { ...MUG, barcodes: [] };
  const choices = (over: Partial<Parameters<typeof pickerChoices>[0]>) => {
    const at = { found: [tee, mug], onOrder: new Set<string>(), more: false, text: "" };
    const { products, describe: described, note } = pickerChoices({ ...at, ...over });
    return [products.map((p) => p.name), described, note];
  };
  const both = new Set([TEE.id, MUG.id]);

  it("offers what is not on the order yet, and says when there is more", () => {
    expect(choices({})).toEqual([["Black tee", "Mug"], false, null]);
    expect(choices({ more: true, onOrder: new Set([TEE.id]) })).toEqual([
      ["Mug"],
      false,
      "Type to find more.",
    ]);
    expect(choices({ onOrder: both })).toEqual([[], false, "No products to add."]);
    expect(choices({ onOrder: both, more: true })).toEqual([
      [],
      false,
      "There are more products. Search for the one you need.",
    ]);
    expect(choices({ onOrder: both, more: true, text: "e" })).toEqual([
      [],
      true,
      "Type more to narrow it.",
    ]);
  });

  it("offers the typed text as a description, also beside products", () => {
    expect(choices({ found: [], text: " A lamp " })).toEqual([[], true, "No product matches."]);
    expect(choices({ found: [mug], text: "mug" })).toEqual([["Mug"], true, null]);
  });

  it.each(["TEE-1", "tee-1", " black TEE ", "4006381333931"])(
    "%j names a product on the order: it says so, and offers no description",
    (text) => {
      const onOrder = new Set([TEE.id]);
      expect(choices({ found: [tee], onOrder, text })).toEqual([
        [],
        false,
        "Already on this order.",
      ]);
    },
  );

  it("a part of such a name may still describe something else", () => {
    const onOrder = new Set([TEE.id]);
    expect(choices({ found: [tee], onOrder, text: "tee" })).toEqual([
      [],
      true,
      "Already on this order.",
    ]);
  });
});

it("lines that read the same are told apart by their place", () => {
  const lines = [describedLine("a", "Lamp"), productLine(TEE), describedLine("b", "Lamp")];
  expect(lines.map((_, i) => lineName(lines, i))).toEqual([
    "Lamp, line 1",
    "Black tee",
    "Lamp, line 3",
  ]);
});

describe("the form's body (AC-4, AC-17)", () => {
  it("sends the client, the filled address fields and each product with its quantity", () => {
    expect(readOrder({ ...good, shipTo: { ...good.shipTo, company: "  " } })).toEqual({
      kind: "complete",
      body: {
        clientId: CLIENT,
        shipTo: {
          name: "Jane Doe",
          address1: "1 Main St",
          city: "Austin",
          region: "TX",
          postalCode: "78701",
        },
        lines: [{ skuId: TEE.id, quantity: 2 }],
        allowIncomplete: false,
      },
    });
  });

  it("names everything that is missing at once, each at its field", () => {
    expect(readOrder(EMPTY_ORDER_DRAFT)).toEqual({
      kind: "refused",
      errors: {
        clientId: "Choose a client.",
        lines: "Add 1 to 500 products.",
        "shipTo.name": "Name or company is missing",
        "shipTo.address1": "Street address is missing",
        "shipTo.city": "City is missing",
        "shipTo.region": "State is missing",
        "shipTo.postalCode": "ZIP code is missing",
      },
    });
  });

  it("a company is enough of a name; a ZIP must look like one", () => {
    expect(errorsOf({ shipTo: { ...good.shipTo, name: "", company: "Acme" } })).toEqual({});
    expect(errorsOf({ shipTo: { ...good.shipTo, postalCode: "7870" } })).toEqual({
      "shipTo.postalCode": "Enter a 5 digit ZIP, or ZIP+4",
    });
  });

  it.each(["", "0", "-1", "1.5", "1e3", "two", "100001"])(
    "quantity %j is refused at its own line",
    (quantity) => {
      const lines = [productLine(TEE), { ...productLine(MUG), quantity }];
      expect(errorsOf({ lines })).toEqual({
        "lines.1.quantity": "Enter a whole number from 1 to 100,000.",
      });
    },
  );

  it("a change drops the errors it is about, and the form's", () => {
    const errors = {
      form: "x",
      "shipTo.name": "x",
      "shipTo.city": "x",
      "lines.0.skuId": "x",
      "lines.1.quantity": "x",
    };
    expect(Object.keys(withoutErrors(errors, "shipTo.city"))).toEqual([
      "shipTo.name",
      "lines.0.skuId",
      "lines.1.quantity",
    ]);
    // The lines moved, so no error may stay at a number.
    expect(Object.keys(withoutErrors(errors, "lines"))).toEqual(["shipTo.name", "shipTo.city"]);
    expect(withoutErrors(errors, "shipTo.company")).not.toHaveProperty("shipTo.name");
  });
});

describe("the client an order is for (AC-15, AC-16)", () => {
  const a = { id: CLIENT, name: "Acme" };
  const b = { id: TEE.id, name: "Bolt" };
  const none = { clientId: null, linesClientId: null };

  it("is the choice, else the one client there is, else the sidebar's pick", () => {
    expect(clientOf({ ...none, clientId: b.id }, [a, b], a.id).clientId).toBe(b.id);
    expect(clientOf(none, [a], null)).toEqual({ clientId: a.id, fixed: a });
    expect(clientOf(none, [a, b], a.id)).toEqual({ clientId: a.id, fixed: null });
    expect(clientOf(none, [a, b], "gone").clientId).toBeNull();
    expect(clientOf(none, undefined, a.id)).toEqual({ clientId: null, fixed: null });
  });

  it("is the products' own while there are any, and never shown under another's name", () => {
    const draft = { clientId: null, linesClientId: a.id };
    expect(clientOf(draft, [b], b.id)).toEqual({ clientId: a.id, fixed: null });
    expect(clientOf({ ...draft, linesClientId: null }, [b], null)).toEqual({
      clientId: b.id,
      fixed: b,
    });
  });

  it("a choice that left the list is dropped, but not while the list is unknown", () => {
    expect(clientOf({ ...none, clientId: a.id }, [b], null).clientId).toBe(b.id);
    expect(clientOf({ ...none, clientId: a.id }, undefined, null).clientId).toBe(a.id);
  });
});

describe("a refused save (AC-20)", () => {
  it("shows a broken rule under the field it names", () => {
    const issues = [
      { path: "lines.2.quantity" },
      { path: "lines.0.skuId" },
      { path: "shipTo.postalCode" },
    ];
    expect(orderErrors(refusal(422, "VALIDATION_FAILED", { issues }), good.lines)).toEqual({
      "lines.2.quantity": "Enter a whole number from 1 to 100,000.",
      "lines.0.skuId": "This product can't be ordered any more. Remove it to go on.",
      "shipTo.postalCode": "Use up to 1,000 characters.",
    });
  });

  it("shows each address problem at its field, and only a wrong ZIP in the form's own words", () => {
    for (const problem of ADDRESS_PROBLEMS) {
      const details = { addressProblems: [problem], unmatchedLines: [] };
      const errors = orderErrors(refusal(422, "ORDER_INCOMPLETE", details), good.lines);
      expect(Object.values(errors), problem).toEqual([
        problem === "postal_code_invalid"
          ? "Enter a 5 digit ZIP, or ZIP+4"
          : ADDRESS_PROBLEM_LABELS[problem],
      ]);
    }
  });

  it("shows a line without an active product at that line, and remembers which product", () => {
    const lines = [productLine(TEE), productLine(MUG), describedLine("d-1", "Lamp")];
    const details = { addressProblems: [], unmatchedLines: [1, 2] };
    const error = refusal(422, "ORDER_INCOMPLETE", details);
    expect(orderErrors(error, lines)).toEqual({
      "lines.1.skuId": "This product is no longer active, so the order can't ship with it.",
      "lines.2.description": "Can't ship until it is matched to a product.",
    });
    expect(inactiveProducts(error, lines)).toEqual([MUG.id]);
    expect(inactiveProducts(refusal(409, "CLIENT_ARCHIVED"), lines)).toEqual([]);
  });

  it("puts the client's refusals under Client and anything else on the form", () => {
    for (const [status, code] of [
      [404, "NOT_FOUND"],
      [409, "CLIENT_ARCHIVED"],
    ] as const) {
      expect(orderErrors(refusal(status, code), good.lines)).toEqual({
        clientId: "The server's words",
      });
    }
    for (const error of [
      refusal(403, "FORBIDDEN"),
      refusal(409, "STORE_NOT_ACTIVE"),
      refusal(422, "VALIDATION_FAILED", { issues: [{ path: "idempotency-key" }] }),
      refusal(422, "ORDER_INCOMPLETE"),
    ]) {
      expect(orderErrors(error, good.lines)).toEqual({ form: "The server's words" });
    }
  });
});

describe("a save with no clear answer (AC-19)", () => {
  it("is unclear without an answer, or with an error of the server's own", () => {
    for (const error of [
      new ApiTimeout(true),
      new TypeError("Failed to fetch"),
      refusal(500, "INTERNAL_ERROR"),
      refusal(502, "HTTP_502"),
    ]) {
      expect(saveUnclear(error, false)).toBe(true);
      expect(saveUnclear(error, true)).toBe(true);
    }
  });

  it("a first refusal is a plain no; after an unclear save only 409 and 422 settle it", () => {
    for (const status of [401, 403, 404, 409, 422, 429]) {
      const error = refusal(status, "X");
      expect(saveUnclear(error, false), String(status)).toBe(false);
      expect(saveUnclear(error, true), String(status)).toBe(status !== 409 && status !== 422);
    }
  });

  it("never says that nothing was saved, also when the session has ended", () => {
    const ended = new ApiFailure(
      401,
      "UNAUTHENTICATED",
      "Your session has ended, so nothing was saved.",
    );
    for (const text of [unclearText(ended), unclearText(new ApiTimeout(true))]) {
      expect(text.startsWith(MAY_NOT_BE_SAVED)).toBe(true);
      expect(text).not.toContain("nothing was saved");
    }
    expect(unclearText(ended)).toContain("sign in again");
  });
});

describe("an order that can't ship yet (AC-5, AC-17)", () => {
  const LAMP = describedLine("d-1", "  A blue lamp ");
  const noZip = { ...good.shipTo, postalCode: "" };

  it("can be saved: its body, its problems at their fields, and the reasons in one line", () => {
    const read = readOrder({ ...good, shipTo: noZip, lines: [...good.lines, LAMP] });
    expect(read).toMatchObject({
      kind: "incomplete",
      reasons: "Address incomplete, Product not matched",
      errors: {
        "shipTo.postalCode": "ZIP code is missing",
        "lines.1.description": "Can't ship until it is matched to a product.",
      },
      body: {
        lines: [
          { skuId: TEE.id, quantity: 2 },
          { description: "A blue lamp", quantity: 1 },
        ],
      },
    });
  });

  it("names only the reasons there are", () => {
    const reasons = (over: Partial<OrderDraft>, inactive?: ReadonlySet<string>) => {
      const read = readOrder({ ...good, ...over }, inactive);
      return read.kind === "incomplete" ? read.reasons : read.kind;
    };
    expect(reasons({ shipTo: noZip })).toBe("Address incomplete");
    expect(reasons({ lines: [LAMP] })).toBe("Product not matched");
    expect(reasons({}, new Set([TEE.id]))).toBe("Product not matched");
    expect(reasons({}, new Set([MUG.id]))).toBe("complete");
  });

  it("is refused whole, not offered to save, when a rule is broken too", () => {
    for (const over of [
      { clientId: null },
      { lines: [] },
      { lines: [{ ...LAMP, quantity: "0" }] },
      { lines: [describedLine("d-2", "x".repeat(201))] },
      { lines: [describedLine("d-3", "zero\u200bwidth")] },
    ]) {
      const read = readOrder({ ...good, shipTo: noZip, ...over });
      expect(read.kind).toBe("refused");
      expect(errorsOf({ shipTo: noZip, ...over })).toHaveProperty(["shipTo.postalCode"]);
    }
    expect(errorsOf({ lines: [describedLine("d-3", "zero\u200bwidth")] })).toEqual({
      "lines.0.description": "Use 1 to 200 visible characters. Remove it and describe it again.",
    });
  });
});

describe("the reasons (AC-14)", () => {
  it("names the first reason, counts the others, and holds them all", () => {
    const reasons = (...blockers: OrderListItem["blockers"]) =>
      reasonsOf({ status: "NEW", blockers });
    expect(reasons()).toBeNull();
    expect(reasons("stock_pending")).toEqual({
      short: "Waiting for stock check",
      all: "Waiting for stock check",
    });
    expect(reasons("address_incomplete", "sku_unmapped", "stock_pending")).toEqual({
      short: "Address incomplete +2",
      all: "Address incomplete, Product not matched, Waiting for stock check",
    });
  });

  it("gives a reason only to an order that can still wait", () => {
    const waits = ORDER_STATUSES.filter((status) =>
      reasonsOf({ status, blockers: ["address_incomplete"] }),
    );
    expect(waits).toEqual(["NEW", "READY_TO_SHIP", "ON_HOLD", "AWAITING_STOCK"]);
  });
});

describe("the toast (AC-18)", () => {
  const ready = {
    id: "o-1",
    number: "PS-000123",
    status: "READY_TO_SHIP",
    blockers: [],
    client: { id: CLIENT, code: "ACME", name: "Acme" },
  };
  const toastFor = (over: Partial<OrderListItem>, created = true) =>
    savedToast({ order: { ...ready, ...over } as unknown as OrderListItem, created });
  const view = "/orders?tab=all&order=o-1";

  it("says what happened, from the answer, and leads to the order", () => {
    expect(toastFor({})).toEqual({ text: "Order PS-000123 is ready to ship.", view });
    expect(toastFor({}, false)).toEqual({
      text: "This order was already saved as PS-000123.",
      view,
    });
    expect(toastFor({ status: "NEW", blockers: ["client_inactive", "stock_pending"] })).toEqual({
      text: "Order PS-000123 saved. It waits in New: Client not active, Waiting for stock check.",
      view,
    });
    for (const [blockers, reasons] of [
      [["address_incomplete", "stock_pending"], "Address incomplete, Waiting for stock check"],
      [["sku_unmapped"], "Product not matched"],
    ] as const) {
      expect(toastFor({ status: "NEW", blockers: [...blockers] })).toEqual({
        text: `Order PS-000123 saved as incomplete. It waits in New: ${reasons}.`,
        view,
      });
    }
  });

  it("spec 0021 AC-25: checking stock, only while nothing else is missing", () => {
    expect(toastFor({ status: "NEW", blockers: ["stock_pending"] })).toEqual({
      text: "Order PS-000123 saved. Checking stock.",
      view,
    });
    expect(toastFor({ status: "NEW", blockers: ["stock_pending"] }, false).text).toBe(
      "This order was already saved as PS-000123.",
    );
  });

  it("with no reason to give, it names the status", () => {
    expect(toastFor({ status: "NEW" }).text).toBe("Order PS-000123 saved. Its status is New.");
    expect(toastFor({ status: "AWAITING_STOCK", blockers: ["stock_short"] }).text).toBe(
      "Order PS-000123 saved. It waits in Awaiting stock: Not enough stock.",
    );
  });

  it("knows when the sidebar's pick leaves an order out", () => {
    expect([null, CLIENT, TEE.id].map((picked) => leavesOut(picked, CLIENT))).toEqual([
      false,
      false,
      true,
    ]);
  });

  it("reads an order from an API that does not know of unreadable addresses yet", () => {
    const { shipTo } = orderListItemSchema.shape;
    const old = { name: "Jane", city: null, region: null };
    expect(shipTo.parse(old)).toEqual({ ...old, unreadable: false });
    // Nor of notes (spec 0018).
    expect(orderListItemSchema.shape.latestNote.parse(undefined)).toBeNull();
    // Nor of holds (spec 0020 AC-4).
    expect(orderListItemSchema.shape.hold.parse(undefined)).toBeNull();
  });
});
