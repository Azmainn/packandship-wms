import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { OrderListItem } from "@/lib/orders";
import { bulkProps } from "./orders-panel";
import { OrdersTable } from "./orders-table";

const order: OrderListItem = {
  id: "0b6f1c2e-0000-4000-8000-000000000001",
  number: "PS-000001",
  status: "READY_TO_SHIP",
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
      {...bulkProps(actions, new Set([order.id]), vi.fn())}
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
    const html = markup([{ id: "hold", label: "Hold", run: vi.fn() }]);
    expect(html).toContain('aria-label="Select all orders on this page"');
    expect(html).toContain('aria-label="Select order PS-000001"');
    expect(html).toContain('data-slot="bulk-bar"');
    expect(html).toContain("1 order selected");
    expect(html).toContain("Hold</button>");
  });
});
