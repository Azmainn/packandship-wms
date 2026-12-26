"use client";

import { useQuery } from "@tanstack/react-query";
import { useClientPick } from "@/components/shell/use-client-pick";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useDrawerParam } from "@/lib/drawer-param";
import { SKU_PARAM } from "@/lib/skus";
import { ME_CONTEXT_KEY, meContextSchema, selectedClientId } from "@/lib/context";
import { usePagedList } from "@/lib/paged-list";
import { type StockFilter, stockKeys, stockListSchema, stockUrl } from "@/lib/stock";
import { ProductSearch, useProductSearch } from "./product-search";
import { StockDrawer } from "./stock-drawer";
import { StockTable } from "./stock-table";

const NO_PRODUCTS = {
  title: "No products to show",
  description: "Products of shipping only clients are not listed.",
};

function StockList({ filter, oneClient }: { filter: StockFilter; oneClient: boolean }) {
  const { list } = usePagedList({
    queryKey: stockKeys.list(filter),
    load: (cursor) => api(stockUrl(cursor, filter), { schema: stockListSchema }),
  });
  const drawer = useDrawerParam(SKU_PARAM);
  return (
    <StockTable
      {...list}
      drawer={drawer}
      oneClient={oneClient}
      empty={
        filter.q
          ? {
              title: "No products match your search",
              description: "Search by SKU, by name, or by a whole barcode.",
            }
          : NO_PRODUCTS
      }
    />
  );
}

/**
 * The Stock tab (spec 0017 AC-21): on hand per product, with a search, and the drawer a row
 * opens (AC-23). The sidebar's client
 * pick narrows the list; it is only a filter, the server decides what the caller may see.
 */
export function StockPanel(may: { seesHistory: boolean; canCorrect: boolean }) {
  const search = useProductSearch();
  const context = useQuery({
    queryKey: ME_CONTEXT_KEY,
    queryFn: () => api("/api/v1/me/context", { schema: meContextSchema }),
  });
  const [stored] = useClientPick();
  const clients = context.data?.clients ?? [];
  const clientId = selectedClientId(clients, stored);
  return (
    <>
      <ProductSearch search={search} />
      {context.isError && !context.data && stored !== null ? (
        // Without the client list the pick cannot be checked, so it is not used: say so.
        <div role="status" className="flex flex-wrap items-center gap-3 px-4 pb-3 text-sm">
          Your clients could not be loaded, so this list is not narrowed to the one you picked.
          <Button size="sm" onClick={() => void context.refetch()}>
            Retry
          </Button>
        </div>
      ) : null}
      {context.isPending ? (
        // Until the clients are known, the pick is not: asking now would show, for a
        // moment, the stock of every client.
        <StockTable rows={undefined} state="loading" oneClient={false} empty={NO_PRODUCTS} />
      ) : (
        <StockList
          filter={{ q: search.q, clientId }}
          oneClient={clientId !== null || clients.length === 1}
        />
      )}
      <StockDrawer {...may} />
    </>
  );
}
