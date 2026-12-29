import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { OrderListItem } from "@/lib/orders";
import { bulkProps } from "./orders-panel";
import { OrdersTable } from "./orders-table";

const order: OrderListItem = {
  id: "0b6f1c2e-0000-4000-8000-000000000001",
  number: "PS-000001",
  status: "READY_TO_SHIP",
  orderVersion: 2,
  blockers: [],
  placedAt: "2026-12-26T10:00:00.000Z",
  client: { id: "0b6f1c2e-0000-4000-8000-000000000002", code: "MAPLE", name: "Maple Orders" },
  store: { id: "0b6f1c2e-0000-4000-8000-000000000003", name: "Manual and CSV", channel: "manual" },
  shipTo: { name: "Jane Doe", city: "Austin", region: "TX", unreadable: false },
  lineCount: 1,
  unitCount: 1,
  firstLine: { title: "Sticker", quantity: 1, sku: null },
  weightOz: null,
  latestNote: null,
  hold: null,
};

/** The table as the panel draws it, with this order picked. */
const markup = (actions: Parameters<typeof bulkProps>[0]) =>
  renderToStaticMarkup(
    <OrdersTable
      tab="ready"
      rows={[order]}
      state="ready"
      oneClient
      masked={false}
      now={0}
      empty={{ title: "" }}
      {...bulkProps(actions, new Set([order.id]), vi.fn(), vi.fn())}
    />,
  );

describe("the checkboxes and the bulk bar (spec 0020 AC-20)", () => {
  it("without an action there is neither, even with an order picked", () => {
    const html = markup([]);
    expect(html).toContain("PS-000001");
    expect(html).not.toContain("checkbox");
    expect(html).not.toContain("bulk-bar");
  });

  it("with one action there are both, and they say order", () => {
    const html = markup(["hold"]);
    expect(html).toContain('aria-label="Select all orders on this page"');
    expect(html).toContain('aria-label="Select order PS-000001"');
    expect(html).toContain('data-slot="bulk-bar"');
    expect(html).toContain("1 order selected");
    expect(html).toContain("Hold</button>");
  });
});

describe("the On hold tab (spec 0023 AC-9)", () => {
  const NOW = Date.parse("2026-12-29T12:00:00.000Z");
  const cells = (hold: NonNullable<OrderListItem["hold"]>) =>
    renderToStaticMarkup(
      <OrdersTable
        tab="hold"
        rows={[{ ...order, status: "ON_HOLD", hold }]}
        state="ready"
        oneClient
        masked={false}
        now={NOW}
        empty={{ title: "" }}
      />,
    )
      .replace(/<[^>]+>/g, "|")
      .replace(/\|+/g, "|");
  const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
  const reason = "payment_or_fraud_check";

  it("says the reason, how long ago and who placed the hold", () => {
    const by = { kind: "staff", name: "Sam Example" } as const;
    const out = cells({ reason, heldAt: hoursAgo(5), by });
    expect(out).toContain("|Payment or fraud check|5 h · Sam Example|");
    expect(out).not.toContain("Overdue");
  });

  it("marks a hold older than 24 hours, and calls no person the System", () => {
    const by = { kind: "system", name: null } as const;
    expect(cells({ reason, heldAt: hoursAgo(24), by })).not.toContain("Overdue");
    expect(cells({ reason, heldAt: hoursAgo(30), by })).toContain("|1 day · System|Overdue|");
  });
});
