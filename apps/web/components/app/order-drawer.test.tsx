import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { OrderDetail } from "@/lib/order-detail";
import { OrderDetailBody } from "./order-drawer";
import { OrderNoteBody } from "./order-notes";

const order: OrderDetail = {
  id: "0b6f1c2e-0000-4000-8000-000000000001",
  number: "PS-000001",
  status: "NEW",
  orderVersion: 1,
  source: "manual",
  placedAt: "2026-12-26T10:00:00.000Z",
  servicePromise: null,
  tags: [],
  client: { id: "0b6f1c2e-0000-4000-8000-000000000002", code: "MAPLE", name: "Maple Orders" },
  store: { id: "0b6f1c2e-0000-4000-8000-000000000003", name: "Manual and CSV", channel: "manual" },
  payment: { gated: false, paid: false },
  shippingOnly: true,
  stockState: "pending",
  blockers: ["address_incomplete"],
  addressProblems: ["postal_code_missing"],
  hold: null,
  shipTo: {
    name: "Jane Doe",
    company: null,
    address1: "1 Main St",
    address2: null,
    city: "Austin",
    region: "TX",
    postalCode: null,
    country: "US",
    phone: "512-555-0100",
    email: null,
    unreadable: false,
  },
  lines: [
    {
      id: "0b6f1c2e-0000-4000-8000-000000000004",
      lineNo: 1,
      title: "Sticker",
      quantity: 3,
      externalSku: "STK-1",
      sku: null,
      stock: null,
    },
  ],
};
const text = (
  over: Partial<OrderDetail> = {},
  role: "operator" | "client_admin" | "finance" = "operator",
  canEdit?: boolean,
) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <OrderDetailBody
        order={{ ...order, ...over }}
        role={role}
        masked={role === "finance"}
        {...(canEdit === undefined ? {} : { canEdit })}
      />
    </QueryClientProvider>,
  )
    .replace(/<[^>]+>/g, "|")
    .replace(/\|+/g, "|");

describe("OrderDetailBody (spec 0018 AC-19, AC-20)", () => {
  it("says under a masked address that it is shown in part, and only there", () => {
    expect(text({}, "finance")).toContain("Shown in part");
    expect(text({}, "operator")).not.toContain("Shown in part");
    const none = { ...order.shipTo, unreadable: true };
    expect(text({ shipTo: none }, "finance")).not.toContain("Shown in part");
  });

  it("shows the sections in order, each name once", () => {
    const out = text();
    const at = ["Can&#x27;t ship yet: Address incomplete", "Items", "Ship to", "Order details"].map(
      (t) => out.indexOf(t),
    );
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(-1);
    for (const name of ["Jane Doe", "Manual and CSV"]) expect(out.split(name)).toHaveLength(2);
    // The title and the line under it are the drawer's.
    expect(out).not.toContain("PS-000001");
    expect(out).not.toContain("Maple Orders");
    expect(out).toContain("|Sticker|STK-1|Not in catalog|× 3|");
    expect(out).toContain("|1 Main St|Austin, TX|512-555-0100|");
    expect(out).toContain("Missing or not valid|ZIP code is missing|");
    expect(out).not.toContain("Paid on the store");
  });

  it("an address that can't be read says so, and the rest stays", () => {
    const out = text({
      addressProblems: [],
      shipTo: {
        ...order.shipTo,
        name: null,
        address1: null,
        city: null,
        region: null,
        phone: null,
        unreadable: true,
      },
    });
    expect(out).toContain("Ship to|Address can&#x27;t be read|");
    expect(out).not.toContain("No address");
    expect(out).toContain("Sticker");
  });

  it("an order with nothing of an address says so, above what is missing", () => {
    const none = {
      ...order.shipTo,
      name: null,
      address1: null,
      city: null,
      region: null,
      phone: null,
    };
    expect(text({ shipTo: none })).toContain("No address|Missing or not valid|");
  });

  it("a held order says why, and by whom; an archived product is marked; a store order says paid", () => {
    const out = text({
      status: "ON_HOLD",
      hold: {
        reason: "stock_problem",
        at: "2026-12-26T10:00:00.000Z",
        by: { kind: "client", name: "Kim" },
      },
      payment: { gated: true, paid: false },
      tags: ["vip"],
      servicePromise: "2 day",
      lines: [
        {
          ...order.lines[0]!,
          sku: {
            id: order.id,
            sku: "TEE",
            name: "Tee",
            imageUrl: null,
            status: "archived",
          },
        },
      ],
    });
    expect(out).toContain("On hold: Stock problem");
    expect(out).toContain("Kim (client)");
    expect(out).toContain("|TEE · Tee|Product archived|");
    expect(out).toContain("Paid on the store|No|");
    expect(out).toContain("|vip|");
    expect(out).toContain("Service promise|2 day|");
  });
});

describe("editing an order in the drawer (specs 0019 AC-12 and 0028 AC-9)", () => {
  it("offers each part at its place to a person who may edit it, and to nobody else", () => {
    const out = text({}, "client_admin", true);
    expect(out).toContain("|Not in catalog|Match product|× 3|");
    expect(out).toContain("|× 3|Edit items|");
    expect(out).toContain("|ZIP code is missing|Edit address|");
    expect(text()).not.toMatch(/Match product|Edit (address|items)/);
    const ready = text({ status: "READY_TO_SHIP" }, "client_admin", true);
    expect(ready).not.toContain("Match product");
    expect(ready).toMatch(/Edit items.*Edit address/);
    expect(text({ status: "PROCESSING" }, "client_admin", true)).not.toContain("|Edit ");
    const shop = text({ source: "shopify" }, "client_admin", true);
    expect(shop).toContain("|Change items in the store|");
    expect(shop).not.toContain("Edit items");
    expect(shop).toContain("|Edit address|");
    expect(text({ source: "shopify" })).not.toContain("Change items in the store");
  });

  it("a matched line keeps its typed title, and says which product it is", () => {
    const sku = {
      id: order.id,
      sku: "STK",
      name: "Round sticker",
      imageUrl: null,
      status: "active" as const,
    };
    const line = order.lines[0]!;
    expect(text({ lines: [{ ...line, sku }] })).toContain("|Sticker|STK · Round sticker|× 3|");
    const same = { ...sku, name: "Sticker" };
    expect(text({ lines: [{ ...line, sku: same }] })).toContain("|Sticker|STK|× 3|");
    // Spec 0021 AC-24: after the tags that are there, what the line holds or what is short.
    const short = { ...line, sku: same, stock: { reserved: 0, needed: 8, available: 5 } };
    expect(text({ lines: [short] })).toContain("|Sticker|STK|Needs 8, 5 available|× 3|");
    const held = { ...short, stock: { reserved: 3, needed: 3, available: 5 } };
    expect(text({ status: "READY_TO_SHIP", lines: [held] })).toContain("|STK|Reserved|× 3|");
  });
});

describe("OrderNoteBody (spec 0018 AC-10, AC-19)", () => {
  const note = {
    id: order.id,
    type: "customer_issue" as const,
    text: "Line one\n<b>two</b>",
    unreadable: false,
    holdReason: null,
    visibleToClient: true,
    author: { kind: "staff" as const, name: "Sam" },
    createdAt: "2026-12-26T10:00:00.000Z",
  };
  it("shows the text as plain text, and marks what the client can see", () => {
    const html = renderToStaticMarkup(<OrderNoteBody note={note} role="operator" />);
    expect(html).toContain("Line one\n&lt;b&gt;two&lt;/b&gt;");
    expect(html).toContain("whitespace-pre-wrap");
    expect(html).toContain("Client can see this");
    const hidden = { ...note, visibleToClient: false };
    expect(renderToStaticMarkup(<OrderNoteBody note={hidden} role="operator" />)).not.toContain(
      "Client can see this",
    );
  });
  it("a note that can't be read says so in its place", () => {
    const html = renderToStaticMarkup(
      <OrderNoteBody note={{ ...note, text: null, unreadable: true }} role="operator" />,
    );
    expect(html).toContain("This note can&#x27;t be shown right now.");
    expect(html).toContain("Customer issue");
  });
});
