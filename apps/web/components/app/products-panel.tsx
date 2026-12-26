"use client";

import { useQuery } from "@tanstack/react-query";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useClientPick } from "@/components/shell/use-client-pick";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { ME_CONTEXT_KEY, meContextSchema, selectedClientId } from "@/lib/context";
import { useDrawerParam } from "@/lib/drawer-param";
import { staysForForm, useFormClosed } from "@/lib/open-form";
import { usePagedList } from "@/lib/paged-list";
import {
  SEARCH_MAX,
  SEARCH_PARAM,
  searchText,
  SKU_PARAM,
  type SkuFilter,
  skuKeys,
  skuListSchema,
  skusUrl,
} from "@/lib/skus";
import { FilterBar } from "./filter-bar";
import { ProductDrawer } from "./product-drawer";
import { ProductsTable } from "./products-table";

/** How long typing rests before the search runs. */
const SEARCH_DELAY_MS = 250;

/**
 * The search text, kept in the URL (`?q=`), so a link or a reload shows the same list. The
 * field follows the person's typing; the URL, and with it the list, follows when they pause.
 */
function useSearch() {
  const pathname = usePathname();
  const params = useSearchParams();
  const q = searchText(params.get(SEARCH_PARAM));
  const [text, setText] = useState(q);
  // The value this field last wrote. A URL that changes to anything else was changed from
  // outside (Back, a link), and then the field follows it; its own value arriving late must
  // not undo what was typed since.
  const [written, setWritten] = useState(q);
  const [seen, setSeen] = useState(q);
  if (q !== seen) {
    setSeen(q);
    if (q !== written) {
      setWritten(q);
      setText(q);
    }
  }
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  function write(raw: string) {
    clearTimeout(timer.current);
    const next = searchText(raw);
    if (next === written) return;
    setWritten(next);
    const p = new URLSearchParams(window.location.search);
    if (next) p.set(SEARCH_PARAM, next);
    else p.delete(SEARCH_PARAM);
    const query = p.toString();
    window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname);
  }
  return {
    q,
    text,
    change: (next: string) => {
      setText(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => write(next), SEARCH_DELAY_MS);
    },
    /** Now, without the pause: on leaving the field, so a row opens over the right list. */
    flush: () => write(text),
    clear: () => {
      setText("");
      write("");
    },
  };
}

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
    load: (cursor) =>
      api(skusUrl(cursor, filter), { schema: skuListSchema, keepsPage: staysForForm() }),
  });
  useFormClosed(list);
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
  const search = useSearch();
  const context = useQuery({
    queryKey: ME_CONTEXT_KEY,
    queryFn: () => api("/api/v1/me/context", { schema: meContextSchema }),
  });
  const [stored] = useClientPick();
  const clients = context.data?.clients ?? [];
  const clientId = selectedClientId(clients, stored);
  return (
    <>
      <FilterBar
        className="px-4 py-3"
        filters={[
          {
            id: "q",
            label: "Search",
            primary: true,
            value: search.text,
            defaultValue: "",
            render: (id) => (
              <Input
                id={id}
                type="search"
                autoComplete="off"
                spellCheck={false}
                maxLength={SEARCH_MAX}
                placeholder="SKU, name or barcode"
                className="w-72"
                value={search.text}
                onChange={(e) => search.change(e.target.value)}
                onBlur={search.flush}
              />
            ),
          },
        ]}
        onClearAll={search.clear}
      />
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
