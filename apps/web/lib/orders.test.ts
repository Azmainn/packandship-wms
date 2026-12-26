import { ADDRESS_PROBLEM_LABELS, ADDRESS_PROBLEMS } from "@pns/domain/browser";
import { describe, expect, it } from "vitest";
import { ApiFailure, ApiTimeout } from "./api";
import {
  ageText,
  clientOf,
  EMPTY_ORDER_DRAFT,
  MAY_NOT_BE_SAVED,
  type OrderDraft,
  orderErrors,
  type OrderListItem,
  ordersUrl,
  pickerNote,
  placeText,
  plural,
  readOrder,
  savedText,
  saveUnclear,
  unclearText,
  withoutErrors,
} from "./orders";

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
  lines: [{ product: TEE, quantity: "2" }],
};
const errorsOf = (over: Partial<OrderDraft>) => {
  const read = readOrder({ ...good, ...over });
  return read.ok ? {} : read.errors;
};
const refusal = (status: number, code: string, details?: unknown) =>
  new ApiFailure(status, code, "The server's words", details);

describe("the list's texts", () => {
  it("asks for the Ready tab, and for the picked client when there is one", () => {
    expect(ordersUrl(null, { clientId: null })).toBe("/api/v1/orders?limit=50&tab=ready");
    expect(ordersUrl("abc", { clientId: CLIENT })).toBe(
      `/api/v1/orders?limit=50&cursor=abc&tab=ready&clientId=${CLIENT}`,
    );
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
      placeText({ name: null, city, region });
    expect([place("Austin", "TX"), place(null, "TX"), place(null, null)]).toEqual([
      "Austin, TX",
      "TX",
      "",
    ]);
  });
});

it.each([
  [0, true, false, "There are more products. Search for the one you need."],
  [0, true, true, "There are more products. Search for the one you need."],
  [3, true, false, "Type to find more."],
  [3, false, true, null],
  [0, false, true, "No product matches."],
  [0, false, false, "No products to add."],
])("the picker with %i to show, more: %s, searched: %s", (shown, more, searched, text) => {
  expect(pickerNote({ shown, more, searched })).toBe(text);
});

describe("the form's body (AC-4, AC-17)", () => {
  it("sends the client, the filled address fields and each product with its quantity", () => {
    expect(readOrder({ ...good, shipTo: { ...good.shipTo, company: "  " } })).toEqual({
      ok: true,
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
      },
    });
  });

  it("names everything that is missing at once, each at its field", () => {
    expect(readOrder(EMPTY_ORDER_DRAFT)).toEqual({
      ok: false,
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
      const lines = [
        { product: TEE, quantity: "1" },
        { product: MUG, quantity },
      ];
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
    expect(orderErrors(refusal(422, "VALIDATION_FAILED", { issues }))).toEqual({
      "lines.2.quantity": "Enter a whole number from 1 to 100,000.",
      "lines.0.skuId": "This product can't be ordered any more. Remove it to go on.",
      "shipTo.postalCode": "Use up to 1,000 characters.",
    });
  });

  it("shows each address problem at its field, and only a wrong ZIP in the form's own words", () => {
    for (const problem of ADDRESS_PROBLEMS) {
      const details = { addressProblems: [problem], unmatchedLines: [] };
      const errors = orderErrors(refusal(422, "ORDER_INCOMPLETE", details));
      expect(Object.values(errors), problem).toEqual([
        problem === "postal_code_invalid"
          ? "Enter a 5 digit ZIP, or ZIP+4"
          : ADDRESS_PROBLEM_LABELS[problem],
      ]);
    }
  });

  it("shows a product that stopped being active at its line", () => {
    const details = { addressProblems: [], unmatchedLines: [1] };
    expect(Object.keys(orderErrors(refusal(422, "ORDER_INCOMPLETE", details)))).toEqual([
      "lines.1.skuId",
    ]);
  });

  it("puts the client's refusals under Client and anything else on the form", () => {
    for (const [status, code] of [
      [404, "NOT_FOUND"],
      [409, "CLIENT_ARCHIVED"],
    ] as const) {
      expect(orderErrors(refusal(status, code))).toEqual({ clientId: "The server's words" });
    }
    for (const error of [
      refusal(403, "FORBIDDEN"),
      refusal(409, "STORE_NOT_ACTIVE"),
      refusal(422, "VALIDATION_FAILED", { issues: [{ path: "idempotency-key" }] }),
      refusal(422, "ORDER_INCOMPLETE"),
    ]) {
      expect(orderErrors(error)).toEqual({ form: "The server's words" });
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

describe("the toast (AC-18)", () => {
  const order = {
    number: "PS-000123",
    status: "READY_TO_SHIP",
    blockers: [],
  } as unknown as OrderListItem;

  it("says what happened, from the answer", () => {
    expect(savedText({ order, created: true })).toBe("Order PS-000123 is ready to ship.");
    expect(savedText({ order, created: false })).toBe("This order was already saved as PS-000123.");
    const waiting = { ...order, status: "NEW", blockers: ["client_inactive", "stock_pending"] };
    expect(savedText({ order: waiting as OrderListItem, created: true })).toBe(
      "Order PS-000123 saved. It waits in New: Client not active, Waiting for stock check.",
    );
  });
});
