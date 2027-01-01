import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ClientDetail } from "@/lib/clients";
import { channelKeys } from "@/lib/store-connection";
import { ClientStores } from "./clients-stores";

const store = (n: number, over: Partial<ClientDetail["stores"][number]>) => ({
  id: `${n}1111111-2222-4333-8444-555555555555`,
  channel: "shopify" as const,
  name: `Shop ${n}`,
  status: "active" as const,
  shopDomain: `made-up-${n}.myshopify.com`,
  lastSyncedAt: null,
  ...over,
});
const client = {
  id: "6f1c2a4e-8b3d-4c5e-9f60-7a8b9c0d1e2f",
  storesTruncated: false,
  stores: [
    store(1, { channel: "manual", name: "Manual and CSV", shopDomain: null }),
    store(2, {}),
    store(3, { status: "disconnected" }),
    store(4, { status: "archived" }),
  ],
} as ClientDetail;

function render(may: { connect: boolean; match: boolean } | null) {
  const queries = new QueryClient();
  queries.setQueryData(channelKeys.connection(client.stores[2]!.id), {
    connected: false,
    connectedAt: null,
    grantedScopes: ["read_products"],
    missingScopes: ["read_orders"],
    appClientId: "id",
    lastErrorCode: "SCOPES_MISSING",
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={queries}>
      <ClientStores client={client} channel={may ? { ...may, open: () => undefined } : undefined} />
    </QueryClientProvider>,
  );
}
const labels = (html: string) =>
  [...html.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]);

describe("a store's sales channel in the drawer (spec 0022)", () => {
  it("an admin connects, matches and disconnects, and sees which access is missing", () => {
    const html = render({ connect: true, match: true });
    expect(labels(html)).toEqual([
      "Products of Shop 2",
      "Import orders of Shop 2",
      "Disconnect Shop 2",
      "Connect Shop 3",
    ]);
    expect(html).toContain("Access is missing: Orders.");
  });
  it("a supervisor only matches, and anyone else gets no button", () => {
    const html = render({ connect: false, match: true });
    expect(labels(html)).toEqual(["Products of Shop 2"]);
    expect(html).not.toContain("Access is missing");
    expect(render(null)).not.toContain("<button");
    expect(render({ connect: false, match: false })).not.toContain("<button");
  });
});
