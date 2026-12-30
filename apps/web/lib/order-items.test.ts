import { describe, expect, it } from "vitest";
import type { OrderDetail } from "./order-detail";
import { itemsOf, readItems, withProduct } from "./order-items";

const id = (n: number) => `0b6f1c2e-0000-4000-8000-00000000000${n}`;
const TEE = { id: id(1), sku: "TEE", name: "Tee", imageUrl: null };
const CAP = { id: id(2), sku: "CAP", name: "Cap", imageUrl: null };
const order = {
  lines: [
    { id: id(3), lineNo: 1, title: "Black tee", quantity: 2, sku: { ...TEE, status: "active" } },
    { id: id(4), lineNo: 3, title: "Blue mug", quantity: 1, sku: null },
  ] as OrderDetail["lines"],
};

describe("the items form (spec 0028 AC-9)", () => {
  it("starts with the order's lines and sends the full list, each line named its own way", () => {
    const items = itemsOf(order);
    expect(items.map((l) => [l.lineId, l.title, l.quantity])).toEqual([
      [id(3), "Black tee", "2"],
      [id(4), "Blue mug", "1"],
    ]);
    const next = withProduct([{ ...items[0]!, quantity: " 5 " }], CAP, order);
    expect(readItems(next, 7)).toEqual({
      ok: true,
      body: {
        expectedVersion: 7,
        lines: [
          { id: id(3), quantity: 5 },
          { skuId: CAP.id, quantity: 1 },
        ],
      },
    });
  });

  it("a product taken off and picked again is the line it was", () => {
    const [tee, mug] = itemsOf(order);
    expect(withProduct([mug!], TEE, order)).toEqual([mug, tee]);
  });

  it("names a wrong quantity at its line, and an empty list", () => {
    const items = itemsOf(order);
    for (const quantity of ["", "0", "1.5", "-1", "100001", "two"]) {
      expect(readItems([items[0]!, { ...items[1]!, quantity }], 1), quantity).toEqual({
        ok: false,
        errors: { "lines.1.quantity": "Enter a whole number from 1 to 100,000." },
      });
    }
    expect(readItems([], 1)).toEqual({ ok: false, errors: { lines: "Add 1 to 500 products." } });
  });
});
