"use client";

import { useQuery } from "@tanstack/react-query";
import { useClientPick } from "@/components/shell/use-client-pick";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { ME_CONTEXT_KEY, meContextSchema, selectedClientId } from "@/lib/context";
import { useDrawerParam } from "@/lib/drawer-param";
import { usePagedList } from "@/lib/paged-list";
import { SKU_PARAM, type SkuFilter, skuKeys, skuListSchema, skusUrl } from "@/lib/skus";
import { ProductDrawer } from "./product-drawer";
import { ProductSearch, useProductSearch } from "./product-search";
import { ProductsTable } from "./products-table";

function ProductsList({
  filter,
  oneClient,
  canManage,
}: {
  filter: SkuFilter;
  oneClient: boolean;
  canManage: boolean;
}) {
  const { list } = usePagedList({
    queryKey: skuKeys.list(filter),
    load: (cursor) => api(skusUrl(cursor, filter), { schema: skuListSchema }),
  });
  const drawer = useDrawerParam(SKU_PARAM);
  return (
    <ProductsTable
      {...list}
      oneClient={oneClient}
      drawer={drawer}
      empty={
        filter.q
          ? {
              title: "No products match your search",
              description: "Search by SKU, by name, or by a whole barcode.",
            }
          : {
              title: "No products yet",
              description: canManage
                ? "Add the first one with New product, at the top of the page."
                : "A product holds its SKU, barcodes, weight and size.",
            }
      }
    />
  );
}

/**
 * The Products list with its search, and the drawer a row opens (spec 0014 AC-13, AC-14).
 * The sidebar's client pick narrows the list; it is only a filter, the server decides what
 * the caller may see.
 */
export function ProductsPanel({ canManage }: { canManage: boolean }) {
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
        // moment, the products of every client.
        <ProductsTable
          rows={undefined}
          state="loading"
          oneClient={false}
          empty={{ title: "No products yet" }}
        />
      ) : (
        <ProductsList
          filter={{ q: search.q, clientId }}
          oneClient={clientId !== null || clients.length === 1}
          canManage={canManage}
        />
      )}
      <ProductDrawer canManage={canManage} />
    </>
  );
}
