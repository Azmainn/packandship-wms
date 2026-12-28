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
  addressProblems: ["postal_code_missing"] as OrderDetail["addressProblems"],
  shipTo: { ...FULL, postalCode: null } as OrderDetail["shipTo"],
  lines: [line("l-1", true), line("l-2", false), line("l-3", false)],
};
const openers = (
  over: Partial<typeof order> = {},
  at: Partial<Parameters<typeof editOpeners>[1]> = {},
) => {
  const o = editOpeners({ ...order, ...over }, { canEdit: true, formIsOpen: false, ...at });
  return [o.address, [...o.lines]];
};

describe("which openers show (spec 0019 AC-12)", () => {
  it("one at each gap, only while the order is New or On hold", () => {
    expect(openers()).toEqual(["Fix address", ["l-2", "l-3"]]);
    const some = ORDER_STATUSES.filter((status) => openers({ status })[0] !== null);
    expect(some).toEqual(["NEW", "ON_HOLD"]);
    expect(openers({ status: "READY_TO_SHIP" })).toEqual([null, []]);
  });

  it("none without the permission, or while a form is open", () => {
    expect(openers({}, { canEdit: false })).toEqual([null, []]);
    expect(openers({}, { formIsOpen: true })).toEqual([null, []]);
  });

  it("says Add when nothing of an address is stored, or it can't be read", () => {
    expect(openers({ shipTo: EMPTY })[0]).toBe("Add address");
    expect(openers({ shipTo: { ...EMPTY, unreadable: true } })[0]).toBe("Add address");
    expect(openers({ addressProblems: [] })[0]).toBeNull();
  });

  it("a store's order gets its address fixed, and never a match by hand", () => {
    expect(openers({ source: "shopify" })).toEqual(["Fix address", []]);
    expect(openers({ source: "csv" })).toEqual(["Fix address", ["l-2", "l-3"]]);
  });

  it("knows whether a part is still open", () => {
    expect(partIsOpen(order, { kind: "line", lineId: "l-2" })).toBe(true);
    for (const lineId of ["l-1", "gone"]) {
      expect(partIsOpen(order, { kind: "line", lineId })).toBe(false);
    }
    expect(partIsOpen({ ...order, status: "CANCELLED" }, { kind: "address" })).toBe(false);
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
      "ADDRESS_ALREADY_COMPLETE",
      "LINE_ALREADY_MATCHED",
      "LINE_MATCH_NOT_ALLOWED",
      "ORDER_REQUEST_KEY_CONFLICT",
    ]) {
      expect(kind(refusal(409, code)), code).toBe("closed");
    }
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
    editSavedToast(part as "address" | "line", {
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

it("the texts and the URLs of the two forms", () => {
  expect(matchQuestion("Blue mug", { sku: "MUG-1", name: "Mug, blue" })).toBe(
    'Match "Blue mug" to MUG-1, Mug, blue?',
  );
  expect(editUrl("o-1", { kind: "address" })).toBe("/api/v1/orders/o-1/ship-to");
  expect(editUrl("o-1", { kind: "line", lineId: "l-2" })).toBe("/api/v1/orders/o-1/lines/l-2/sku");
  expect(INCOMPLETE_WARNING).toMatch(
    /You can complete it later from the order\. It can't be cancelled yet\.$/,
  );
});
