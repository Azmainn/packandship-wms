import { describe, expect, it } from "vitest";
import { bySkuPath, cardTexts, listHref, mixedText } from "./order-by-sku";
import { queueStateOf } from "./order-queue";

const SKU = "5b0f3a52-7f0e-4c43-8a0e-3f0b6d2c9e22";
const STORE = "0f5c1c1e-6f0a-4a57-9a51-0c8f8a5b1a11";
const plain = { storeId: null, range: null };
const narrowed = { storeId: STORE, range: "week" } as const;

describe("the By SKU view (spec 0027)", () => {
  it("AC-3, AC-6: asks under the pick, the store and the time, and for more only when told", () => {
    expect(bySkuPath(plain, { clientId: null, all: false })).toBe("/api/v1/orders/by-sku");
    expect(bySkuPath(narrowed, { clientId: "c1", all: true })).toBe(
      `/api/v1/orders/by-sku?clientId=c1&storeId=${STORE}&range=week&limit=500`,
    );
  });

  it("AC-8: a card opens Ready to ship with its product alone and the same store and time", () => {
    const href = listHref(narrowed, SKU);
    expect(href).toBe(`/orders?store=${STORE}&range=week&sku=${SKU}&only=1`);
    expect(queueStateOf(new URL(href, "http://x").searchParams)).toMatchObject({
      ...narrowed,
      tab: "ready",
      view: "list",
      skuId: SKU,
      onlySku: true,
    });
    expect(listHref(narrowed)).toBe(`/orders?store=${STORE}&range=week`);
    expect(listHref(plain)).toBe("/orders");
  });

  it("AC-7: says the numbers of a card and of the mixed orders", () => {
    const group = {
      sku: { id: SKU, sku: "TEE", name: "Tee", imageUrl: null },
      client: { id: STORE, code: "C1", name: "Acme" },
    };
    const numbers = { orders: 1201, units: 2400, singleUnitOrders: 1200, multiUnitOrders: 1 };
    expect(cardTexts({ ...group, ...numbers })).toEqual({
      orders: "1,201 orders",
      units: "2,400 units",
      single: "1 unit: 1,200",
      multi: "2 or more: 1",
    });
    const one = { orders: 1, units: 1, singleUnitOrders: 1, multiUnitOrders: 0 };
    expect(cardTexts({ ...group, ...one })).toMatchObject({ orders: "1 order", units: "1 unit" });
    expect([0, 1, 12].map(mixedText)).toEqual([
      null,
      "1 order with several products is in the list",
      "12 orders with several products are in the list",
    ]);
  });
});
