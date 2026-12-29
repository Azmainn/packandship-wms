import { ORDER_STATUSES } from "@pns/domain/browser";
import { describe, expect, it } from "vitest";
import { ApiFailure, ApiTimeout } from "./api";
import type { OrderDetail } from "./order-detail";
import {
  editFailure,
  editOpeners,
  editSavedToast,
  editUnclearText,
  editUrl,
  matchQuestion,
  partIsOpen,
  partMoved,
  readShipTo,
  shipToDraftOf,
} from "./order-edit";
import { INCOMPLETE_WARNING } from "./orders";

const EMPTY = {
  name: null,
  company: null,
  address1: null,
  address2: null,
  city: null,
  region: null,
  postalCode: null,
  country: "US",
  phone: null,
  email: null,
  unreadable: false,
};
const FULL = {
  ...EMPTY,
  name: "Jane Doe",
  address1: "1 Main St",
  city: "Austin",
  region: "TX",
  postalCode: "78701",
};
const line = (id: string, matched: boolean) =>
  ({ id, title: "Sticker", sku: matched ? { id: "s-1" } : null }) as OrderDetail["lines"][number];
const order = {
  status: "NEW" as OrderDetail["status"],
  source: "manual" as OrderDetail["source"],
  lines: [line("l-1", true), line("l-2", false), line("l-3", false)],
};
const openers = (
  over: Partial<typeof order> = {},
  at: Partial<Parameters<typeof editOpeners>[1]> = {},
) => {
  const o = editOpeners({ ...order, ...over }, { canEdit: true, formIsOpen: false, ...at });
  return [o.address, o.items, [...o.lines]];
};

describe("which openers show (specs 0019 AC-12 and 0028 AC-9)", () => {
  it("the address and the items until the order is in work, a match only while it waits", () => {
    expect(openers()).toEqual([true, "edit", ["l-2", "l-3"]]);
    const some = ORDER_STATUSES.filter((status) => openers({ status })[0]);
    expect([...some].sort()).toEqual(["AWAITING_STOCK", "NEW", "ON_HOLD", "READY_TO_SHIP"]);
    expect(openers({ status: "ON_HOLD" })).toEqual([true, "edit", ["l-2", "l-3"]]);
    expect(openers({ status: "READY_TO_SHIP" })).toEqual([true, "edit", []]);
    for (const status of ["PROCESSING", "SHIPPED", "CANCELLED"] as const) {
      expect(openers({ status })).toEqual([false, null, []]);
      expect(openers({ status, source: "shopify" })).toEqual([false, null, []]);
    }
  });

  it("none without the permission, or while a form is open", () => {
    expect(openers({}, { canEdit: false })).toEqual([false, null, []]);
    expect(openers({}, { formIsOpen: true })).toEqual([false, null, []]);
  });

  it("a store's order gets its address edited; its items change in the store", () => {
    expect(openers({ source: "shopify" })).toEqual([true, "in-store", []]);
    expect(openers({ source: "csv" })).toEqual([true, "edit", ["l-2", "l-3"]]);
  });

  it("knows whether a part is still open", () => {
    expect(partIsOpen(order, { kind: "line", lineId: "l-2" })).toBe(true);
    for (const lineId of ["l-1", "gone"]) {
      expect(partIsOpen(order, { kind: "line", lineId })).toBe(false);
    }
    for (const kind of ["address", "items"] as const) {
      expect(partIsOpen(order, { kind })).toBe(true);
      expect(partIsOpen({ ...order, status: "CANCELLED" }, { kind })).toBe(false);
    }
    expect(partIsOpen({ ...order, source: "shopify" }, { kind: "items" })).toBe(false);
  });

  it("notices that someone else changed the part that is being edited, and only that part", () => {
    const seen = { shipTo: FULL, lines: order.lines };
    const moved = { ...seen, shipTo: { ...FULL, city: "Dallas" } };
    const fewer = { ...seen, lines: order.lines.slice(1) };
    const more = { ...seen, lines: order.lines.map((l) => ({ ...l, quantity: 9 })) };
    const [address, items] = [{ kind: "address" }, { kind: "items" }] as const;
    expect([seen, moved, fewer, more].map((now) => partMoved(seen, now, address))).toEqual([
      false,
      true,
      false,
      false,
    ]);
    expect([seen, moved, fewer, more].map((now) => partMoved(seen, now, items))).toEqual([
      false,
      false,
      true,
      true,
    ]);
    // The server refuses a match that came too late by itself.
    expect(partMoved(seen, fewer, { kind: "line", lineId: "l-2" })).toBe(false);
  });
});

describe("the address form (AC-13)", () => {
  it("starts with what is stored, and a state only when it is one of the list", () => {
    expect(shipToDraftOf({ ...FULL, region: "Texas" })).toMatchObject({
      name: "Jane Doe",
      region: "",
    });
    expect(shipToDraftOf(FULL)).toMatchObject({ region: "TX", company: "" });
    expect(Object.values(shipToDraftOf({ ...EMPTY, unreadable: true })).join("")).toBe("");
  });

  it("names each problem at its field in the form's words", () => {
    const read = readShipTo({ ...shipToDraftOf(FULL), city: " ", postalCode: "7870" }, 3);
    expect(read).toEqual({
      ok: false,
      errors: {
        "shipTo.city": "City is missing",
        "shipTo.postalCode": "Enter a 5 digit ZIP, or ZIP+4",
      },
    });
    const long = readShipTo({ ...shipToDraftOf(FULL), phone: "5".repeat(1_001) }, 3);
    expect(long).toMatchObject({ errors: { "shipTo.phone": "Use up to 1,000 characters." } });
  });

  it("sends the filled fields and the version on screen, and nothing else", () => {
    expect(readShipTo({ ...shipToDraftOf(FULL), company: "  " }, 3)).toEqual({
      ok: true,
      body: {
        expectedVersion: 3,
        shipTo: {
          name: "Jane Doe",
          address1: "1 Main St",
          city: "Austin",
          region: "TX",
          postalCode: "78701",
        },
      },
    });
  });
});

describe("what a failed save means (AC-15)", () => {
  const refusal = (status: number, code: string, details?: unknown) =>
    new ApiFailure(status, code, "The server's words", details);
  const kind = (error: unknown, again = false) => editFailure(error, again).kind;

  it("is unclear without a clear answer", () => {
    for (const error of [new ApiTimeout(true), new TypeError("lost"), refusal(502, "HTTP_502")]) {
      expect(kind(error)).toBe("unclear");
    }
    // After an unclear try only 409 and 422 settle it.
    for (const status of [401, 403, 404]) {
      expect([kind(refusal(status, "X")), kind(refusal(status, "X"), true)]).toEqual([
        "refused",
        "unclear",
      ]);
    }
    expect(kind(refusal(422, "ADDRESS_INCOMPLETE"), true)).toBe("refused");
  });

  it("reads the order again after a version conflict, and closes on every other 409", () => {
    expect(kind(refusal(409, "ORDER_VERSION_CONFLICT"), true)).toBe("conflict");
    for (const code of [
      "ORDER_NOT_EDITABLE",
      "ORDER_IN_PROCESS",
      "ORDER_HAS_ACTIVE_LABEL",
      "ITEMS_CHANGE_IN_STORE",
      "LINE_ALREADY_MATCHED",
      "LINE_MATCH_NOT_ALLOWED",
      "ORDER_REQUEST_KEY_CONFLICT",
    ]) {
      expect(kind(refusal(409, code)), code).toBe("closed");
    }
  });

  it("says why an order in work or with a label can't be edited (spec 0028 AC-1)", () => {
    const text = (code: string) => {
      const failure = editFailure(refusal(409, code), false);
      return failure.kind === "closed" ? failure.text : null;
    };
    for (const code of ["ORDER_IN_PROCESS", "ORDER_HAS_ACTIVE_LABEL", "ITEMS_CHANGE_IN_STORE"]) {
      expect(text(code)).toBe("The server's words");
    }
    expect(text("ORDER_NOT_EDITABLE")).toMatch(/changed by someone else/);
  });

  it("keeps the items form for a product or a line that is refused (spec 0028)", () => {
    for (const [status, code] of [
      [409, "SKU_NOT_ACTIVE"],
      [409, "SKU_ON_ORDER"],
      [404, "SKU_NOT_FOUND"],
      [404, "LINE_NOT_FOUND"],
    ] as const) {
      expect(editFailure(refusal(status, code), false), code).toEqual({
        kind: "refused",
        errors: { form: "The server's words" },
        productRefused: false,
      });
    }
    const issues = { issues: [{ path: "lines.1.quantity", code: "too_big" }] };
    expect(editFailure(refusal(422, "VALIDATION_FAILED", issues), false)).toMatchObject({
      errors: { "lines.1.quantity": "Enter a whole number from 1 to 100,000." },
    });
  });

  it("shows a refusal at its field, and a refused product leads back to the search", () => {
    const details = { addressProblems: ["city_missing", "a_new_code"] };
    expect(editFailure(refusal(422, "ADDRESS_INCOMPLETE", details), false)).toMatchObject({
      errors: { "shipTo.city": "City is missing" },
      productRefused: false,
    });
    const issues = { issues: [{ path: "skuId", code: "sku_not_active" }] };
    expect(editFailure(refusal(422, "VALIDATION_FAILED", issues), false)).toEqual({
      kind: "refused",
      errors: { form: "This product can't be used. Pick another." },
      productRefused: true,
    });
    expect(editFailure(refusal(403, "FORBIDDEN"), false)).toMatchObject({
      errors: { form: "The server's words" },
    });
  });

  it("never says that nothing was saved while that is not known", () => {
    const ended = new ApiFailure(401, "UNAUTHENTICATED", "Ended, so nothing was saved.");
    expect(editUnclearText("address", ended)).toMatch(/^The address may not be saved\. .*sign in/);
    expect(editUnclearText("line", new ApiTimeout(true))).toMatch(/^The match may not be saved\./);
  });
});

describe("the toast after a save (AC-16)", () => {
  const saved = (over: Partial<Pick<OrderDetail, "status" | "blockers">>, part = "address") =>
    editSavedToast(part as "address" | "items" | "line", {
      number: "PS-000123",
      status: "NEW",
      blockers: [],
      ...over,
    });

  it("says what was saved, and what the order does now", () => {
    expect(saved({ status: "READY_TO_SHIP" })).toBe(
      "Address saved. Order PS-000123 is ready to ship.",
    );
    expect(saved({ status: "ON_HOLD", blockers: ["sku_unmapped"] }, "line")).toBe(
      "Product matched. Order PS-000123 stays on hold.",
    );
    expect(saved({ blockers: ["sku_unmapped", "stock_pending"] })).toBe(
      "Address saved. Order PS-000123 still can't ship: Product not matched, Waiting for stock check.",
    );
    expect(saved({ blockers: ["stock_pending"] }, "items")).toBe(
      "Items saved. Order PS-000123 is being checked for stock.",
    );
    // Spec 0021 AC-25: the last gap is closed, and the worker answers in a moment.
    expect(saved({ blockers: ["stock_pending"] })).toBe(
      "Address saved. Order PS-000123 is being checked for stock.",
    );
    expect(saved({ status: "AWAITING_STOCK", blockers: ["stock_short"] }, "line")).toBe(
      "Product matched. Order PS-000123 still can't ship: Not enough stock.",
    );
    expect(saved({ status: "PROCESSING" })).toBe("Address saved. Its status is Processing.");
  });
});

it("the texts and the URLs of the forms", () => {
  expect(matchQuestion("Blue mug", { sku: "MUG-1", name: "Mug, blue" })).toBe(
    'Match "Blue mug" to MUG-1, Mug, blue?',
  );
  expect(editUrl("o-1", { kind: "address" })).toBe("/api/v1/orders/o-1/ship-to");
  expect(editUrl("o-1", { kind: "items" })).toBe("/api/v1/orders/o-1/lines");
  expect(editUrl("o-1", { kind: "line", lineId: "l-2" })).toBe("/api/v1/orders/o-1/lines/l-2/sku");
  expect(INCOMPLETE_WARNING).toMatch(/You can complete it later from the order\.$/);
});
