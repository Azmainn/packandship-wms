import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StockItem, StockMovement } from "@/lib/stock";
import { StockMovementRow, StockSummary } from "./stock-drawer";

const item: StockItem = {
  sku: { id: "6f1c2a4e-8b3d-4c5e-9f60-7a8b9c0d1e2f", sku: "MUG-1", name: "Mug", imageUrl: null },
  client: { id: "0b9a8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d", code: "ACME", name: "Acme Tees" },
  onHand: 1200,
  reserved: 30,
  available: 1165,
  safetyStock: 5,
  counted: true,
  postable: true,
};
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("StockSummary (spec 0017 AC-23)", () => {
  it("shows the code, the client and on hand, and leaves the name to the title", () => {
    expect(text(renderToStaticMarkup(<StockSummary item={item} />))).toBe(
      "SKU MUG-1 Client Acme Tees On hand 1,200 Reserved 30 Held back 5 Available 1,165 Available is what a new order can take.",
    );
    const none = { ...item, safetyStock: 0 };
    expect(text(renderToStaticMarkup(<StockSummary item={none} />))).not.toContain("Held back");
  });

  it("not counted is not zero", () => {
    const never = { ...item, onHand: 0, counted: false };
    expect(text(renderToStaticMarkup(<StockSummary item={never} />))).toContain(
      "On hand Not counted",
    );
    const zero = { ...item, onHand: 0 };
    expect(text(renderToStaticMarkup(<StockSummary item={zero} />))).toContain(
      "On hand 0 Reserved",
    );
  });
});

describe("StockMovementRow (AC-23)", () => {
  const movement: StockMovement = {
    id: "31111111-2222-4333-8444-555555555555",
    type: "adjustment",
    direction: "out",
    quantity: 3,
    reason: "damaged",
    note: "Two crushed",
    actor: { id: "41111111-2222-4333-8444-555555555555", name: "Sam" },
    createdAt: "2026-12-26T10:00:00.000Z",
  };

  it("shows the reason, the signed quantity, who and the note", () => {
    const t = text(renderToStaticMarkup(<StockMovementRow movement={movement} />));
    expect(t).toMatch(/^Damaged -3 .*· Sam Two crushed$/);
  });

  it("the system has no name, and no note leaves no line", () => {
    const html = renderToStaticMarkup(
      <StockMovementRow
        movement={{
          ...movement,
          type: "opening",
          reason: null,
          direction: "in",
          note: null,
          actor: null,
        }}
      />,
    );
    expect(text(html)).toMatch(/^Opening stock \+3 .*· Automatic$/);
    expect(html).not.toContain("<p");
  });
});
