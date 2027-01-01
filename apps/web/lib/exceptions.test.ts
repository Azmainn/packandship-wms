import { EXCEPTION_KINDS } from "@pns/shared/channels";
import { describe, expect, it } from "vitest";
import {
  emptyText,
  exceptionOrderHref,
  exceptionText,
  storeReference,
  timesText,
} from "./exceptions";

// Spec 0026 AC-15: what each row of "Needs attention" says, in plain words.
const of = (
  kind: (typeof EXCEPTION_KINDS)[number],
  errorCode: string | null = null,
  sourceRef = "sync",
) => exceptionText({ kind, errorCode, sourceRef });

describe("exceptionText", () => {
  it("has a title of its own and a detail for every kind, and never shows a code", () => {
    const texts = EXCEPTION_KINDS.map((kind) => of(kind, "SOME_NEW_CODE"));
    expect(new Set(texts.map((t) => t.title)).size).toBe(EXCEPTION_KINDS.length);
    for (const { title, detail } of texts) {
      expect(detail).not.toBe("");
      expect(`${title} ${detail}`).not.toMatch(/_|null|undefined/);
    }
  });
  it("tells a failed sync from a failed import and a failed reading of the products", () => {
    expect(of("store_sync_failed", "UNAVAILABLE")).toEqual({
      title: "Orders could not be synced",
      detail: "Shopify did not answer. Clears after the next good sync.",
    });
    expect(of("store_sync_failed", "RUN_LOST", "backfill").title).toBe(
      "Old orders could not be imported",
    );
    expect(of("store_sync_failed", "BLOCKED", "products").title).toBe(
      "The store's products could not be read",
    );
  });
  it("says why a store is disconnected", () => {
    expect(of("store_disconnected", "APP_UNINSTALLED").detail).toBe(
      "Our app was removed from the shop. No orders arrive until an admin connects it again.",
    );
    expect(of("store_disconnected", "TOKEN_REFUSED").detail).toContain("no longer accepts");
  });
  it("says what changed in the store on an order we left alone", () => {
    const title = (code: string) => of("items_changed_in_store", code).title;
    expect(
      [
        "ITEMS_CHANGED",
        "ADDRESS_CHANGED",
        "ITEMS_AND_ADDRESS_CHANGED",
        "ORDER_CANCELLED",
        "ORDER_FULFILLED",
      ].map(title),
    ).toEqual([
      "Items changed in the store",
      "Address changed in the store",
      "Items and address changed in the store",
      "Order cancelled in the store",
      "Order fulfilled in the store",
    ]);
  });
});

it("the store's reference shows only where we have no order to open", () => {
  const order = { id: "00000000-0000-4000-8000-000000000001", number: "#1001" };
  expect(storeReference({ kind: "order_unreadable", sourceRef: "991", order: null })).toBe("991");
  expect(storeReference({ kind: "webhook_dead", sourceRef: "992", order: null })).toBe("992");
  expect(storeReference({ kind: "webhook_dead", sourceRef: "992", order })).toBeNull();
  expect(storeReference({ kind: "store_sync_failed", sourceRef: "sync", order: null })).toBeNull();
  expect(exceptionOrderHref(order.id)).toBe(`/orders?tab=all&order=${order.id}`);
});

it("counts, and an empty page", () => {
  expect([1, 2].map(timesText)).toEqual(["Once", "2 times"]);
  expect(emptyText(false)).toBe("Nothing needs attention right now.");
  expect(emptyText(true)).toBe("Nothing more on this page.");
});
