import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ClientDetail, ClientSummary } from "@/lib/clients";
import { ClientDetailBody } from "./client-drawer";
import { ClientsTable } from "./clients-table";

const client: ClientDetail = {
  id: "6f1c2a4e-8b3d-4c5e-9f60-7a8b9c0d1e2f",
  code: "ACMETE",
  name: "Acme Tees",
  status: "onboarding",
  warehouse: { id: "0b9a8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d", code: "W1", name: "Main warehouse" },
  createdAt: "2026-12-22T10:00:00.000Z",
  updatedAt: "2026-12-22T10:00:00.000Z",
  shippingOnly: false,
  returnAddress: null,
  userCount: null,
  invitedCount: null,
  stores: [
    {
      id: "11111111-2222-4333-8444-555555555555",
      channel: "manual",
      name: "Manual and CSV",
      status: "active",
      shopDomain: null,
      lastSyncedAt: null,
    },
    {
      id: "21111111-2222-4333-8444-555555555555",
      channel: "shopify",
      name: "Acme shop",
      status: "disconnected",
      shopDomain: "acme.myshopify.com",
      lastSyncedAt: null,
    },
  ],
  storesTruncated: false,
};

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("ClientDetailBody (spec 0009 AC-9)", () => {
  it("shows code, status, warehouse and every store with its channel and status", () => {
    const t = text(renderToStaticMarkup(<ClientDetailBody client={client} />));
    for (const s of [
      "Code ACMETE",
      "Status Onboarding",
      "Warehouse Main warehouse",
      "Created",
      "Shipping mode Stock control",
      "Return address Not set",
      "Manual and CSV Active",
      "Acme shop acme.myshopify.com Last sync: Never Not connected",
    ]) {
      expect(t).toContain(s);
    }
    expect(t).not.toContain("Showing the first");
    // The manual store's channel label equals its name, so it is shown once.
    expect(t).not.toContain("Manual and CSV Manual and CSV");
  });

  it("shows the return address as on a label, and shipping only (spec 0015 AC-16)", () => {
    const returnAddress = {
      name: "Acme Returns",
      address1: "1 Main St",
      city: "Austin",
      region: "TX",
      postalCode: "78701",
      country: "US" as const,
      phone: "512-555-0100",
    };
    const t = text(
      renderToStaticMarkup(
        <ClientDetailBody client={{ ...client, returnAddress, shippingOnly: true }} />,
      ),
    );
    expect(t).toContain("Shipping mode Shipping only");
    expect(t).toContain("Return address Acme Returns 1 Main St Austin, TX 78701 512-555-0100");
    // Not again while the setup list above shows it.
    const below = text(renderToStaticMarkup(<ClientDetailBody client={client} inSetup />));
    expect(below).not.toContain("Return address");
  });

  it("is read only: no input, button or form", () => {
    const html = renderToStaticMarkup(<ClientDetailBody client={client} />);
    expect(html).not.toMatch(/<(input|button|form|select|textarea)\b/);
  });

  it("a store that lost its connection says so, and when it last synced (spec 0015 AC-16)", () => {
    const [manual, shop] = client.stores;
    const stores = [manual!, { ...shop!, lastSyncedAt: "2026-12-20T10:00:00.000Z" }];
    const t = text(renderToStaticMarkup(<ClientDetailBody client={{ ...client, stores }} />));
    expect(t).toMatch(/Last sync: .*Disconnected/);
    expect(t).not.toMatch(/Never|Not connected/);
    // The manual store never syncs.
    expect(t.match(/Last sync/g)).toHaveLength(1);
  });

  it("who manages clients can add a store and gets a menu per store (spec 0015 AC-15)", () => {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <ClientDetailBody client={client} manageStores={() => undefined} />
      </QueryClientProvider>,
    );
    expect([...html.matchAll(/<button[^>]*?(?:aria-label="([^"]+)")?[^>]*>/g)]).toHaveLength(3);
    expect(text(html)).toContain("Add store");
    for (const label of [
      "Actions for Manual and CSV",
      "Actions for Acme shop, acme.myshopify.com",
    ]) {
      expect(html).toContain(`aria-label="${label}"`);
    }
  });

  it("says when stores were cut off, and when there are none", () => {
    expect(
      text(
        renderToStaticMarkup(<ClientDetailBody client={{ ...client, storesTruncated: true }} />),
      ),
    ).toContain("Showing the first 2 stores.");
    expect(
      text(renderToStaticMarkup(<ClientDetailBody client={{ ...client, stores: [] }} />)),
    ).toContain("No stores yet.");
  });
});

describe("ClientsTable (spec 0009 AC-8, AC-10)", () => {
  const rows: ClientSummary[] = [
    client,
    {
      ...client,
      id: "31111111-2222-4333-8444-555555555555",
      name: "Bolt Goods",
      code: "BOLT",
      status: "active",
    },
  ];
  const pager = { hasPrevious: false, hasNext: false, onPrevious() {}, onNext() {} };
  const render = (state: "loading" | "ready" | "empty" | "error") =>
    renderToStaticMarkup(
      <ClientsTable
        rows={rows}
        state={state}
        error={new Error("x")}
        onRetry={() => undefined}
        drawer={{ href: (id) => `/stores?client=${id}`, open: () => undefined }}
        pager={pager}
        empty={{ title: "No clients yet" }}
      />,
    );

  it("has the columns Name, Code, Warehouse and Status, and one row per client", () => {
    const html = render("ready");
    const headers = [...html.matchAll(/<th[^>]*>(.*?)<\/th>/g)].map((m) => text(m[1]!).trim());
    expect(headers).toEqual(["Name", "Code", "Warehouse", "Status"]);
    expect(html.match(/data-row-id=/g)).toHaveLength(2);
    // The code twice: under the name on a phone, and in its column from 768 px up.
    // Code and Warehouse, header and cells, are left out on a phone so the status fits.
    expect(text(html)).toContain("Bolt Goods BOLT BOLT Main warehouse Active");
    expect(html.match(/md:hidden/g)).toHaveLength(2);
    expect(html.match(/md:table-cell/g)).toHaveLength(6);
  });

  it("opens a client by a link in the first cell, which a screen reader announces", () => {
    const html = render("ready");
    const links = [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/g)];
    expect(links.map((m) => [m[1], text(m[2]!).trim()])).toEqual(
      rows.map((r) => [`/stores?client=${r.id}`, `${r.name} ${r.code}`]),
    );
    // One way in for the keyboard: the row itself takes no focus.
    expect(html).not.toMatch(/<tr[^>]*tabindex/);
  });

  it("keeps the rows after a failed refresh, with a note and Retry", () => {
    const stale = "This list could not be refreshed, so it may be out of date.";
    expect(text(render("ready"))).toContain(`${stale} Retry`);
    expect(text(render("ready"))).toContain("Bolt Goods BOLT");
    // A first load that failed says so in the table, once.
    expect(text(render("error"))).not.toContain(stale);
  });

  it("shows the empty and error states", () => {
    expect(text(render("empty"))).toContain("No clients yet");
    expect(render("error")).toContain('data-slot="error-state"');
    expect(render("loading")).toContain('aria-busy="true"');
  });
});
