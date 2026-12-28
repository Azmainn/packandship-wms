"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, keepsLoaded } from "@/lib/api";
import { drawerStateOf, recordIdParam, useDrawerParam } from "@/lib/drawer-param";
import { SKU_PARAM } from "@/lib/skus";
import {
  formatCount,
  historyUrl,
  movementLabel,
  signedQuantity,
  type StockItem,
  stockItemSchema,
  stockItemUrl,
  stockKeys,
  type StockMovement,
  stockMovementListSchema,
} from "@/lib/stock";
import { useUnsureCorrections } from "@/lib/unsure-corrections";
import { DetailDrawer } from "./detail-drawer";
import { LocalDate } from "./local-date";
import { ProductPhoto } from "./product-photo";
import { ErrorState, StaleNote } from "./states";
import { CorrectStockDialog } from "./stock-correction-dialog";

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="wrap-anywhere">{children}</dd>
    </div>
  );
}

/** The drawer's first part, under the name in its title. */
export function StockSummary({ item }: { item: StockItem }) {
  const number = (n: number) => (
    <span className={item.counted ? "font-medium tabular-nums" : "text-muted-foreground"}>
      {formatCount(n)}
    </span>
  );
  return (
    <div className="flex items-start gap-4">
      <ProductPhoto src={item.sku.imageUrl} alt="" size={64} />
      <dl className="grid min-w-0 flex-1 grid-cols-2 gap-x-6 gap-y-4">
        <Detail label="SKU">{item.sku.sku}</Detail>
        <Detail label="Client">{item.client.name}</Detail>
        <Detail label="On hand">
          {item.counted ? (
            number(item.onHand)
          ) : (
            <span className="text-muted-foreground">Not counted</span>
          )}
        </Detail>
        <Detail label="Reserved">{number(item.reserved)}</Detail>
        {item.safetyStock > 0 ? (
          <Detail label="Held back">{number(item.safetyStock)}</Detail>
        ) : null}
        <Detail label="Available">
          {number(item.available)}
          <span className="block text-xs text-muted-foreground">
            Available is what a new order can take.
          </span>
        </Detail>
      </dl>
    </div>
  );
}

/** One movement: what and how many on the first line, when and who under it, then the note. */
export function StockMovementRow({ movement: m }: { movement: StockMovement }) {
  return (
    <li className="grid gap-1 border-b border-border py-3">
      <div className="flex items-baseline justify-between gap-4">
        <span>{movementLabel(m)}</span>
        <span className="font-medium tabular-nums">{signedQuantity(m)}</span>
      </div>
      <div className="text-xs wrap-anywhere text-muted-foreground">
        <LocalDate iso={m.createdAt} withTime /> · {m.actor?.name ?? "Automatic"}
      </div>
      {m.note ? (
        <p className="text-sm wrap-anywhere whitespace-pre-line text-muted-foreground">{m.note}</p>
      ) : null}
    </li>
  );
}

function StockHistory({ skuId }: { skuId: string }) {
  const query = useInfiniteQuery({
    queryKey: stockKeys.history(skuId),
    queryFn: ({ pageParam }) =>
      api(historyUrl(skuId, pageParam), { schema: stockMovementListSchema }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
  const items = keepsLoaded(query) ? query.data?.pages.flatMap((p) => p.items) : undefined;
  return (
    <section aria-labelledby="stock-history" className="grid gap-1">
      <h3 id="stock-history" className="text-md font-semibold">
        History
      </h3>
      {items ? (
        <>
          {query.isRefetchError ? (
            <StaleNote what="history" onRetry={() => void query.refetch()} />
          ) : null}
          {items.length === 0 ? (
            <p className="py-3 text-sm text-muted-foreground">Nothing yet</p>
          ) : (
            <ul aria-labelledby="stock-history">
              {items.map((m) => (
                <StockMovementRow key={m.id} movement={m} />
              ))}
            </ul>
          )}
          {query.hasNextPage ? (
            <div className="flex flex-wrap items-center gap-3 pt-3 text-sm">
              {query.isFetchNextPageError ? (
                <span role="alert">The older entries could not be loaded.</span>
              ) : null}
              <Button loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
                Show more
              </Button>
            </div>
          ) : null}
        </>
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <div role="status" aria-label="Loading the history" className="grid gap-3 py-3">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      )}
    </section>
  );
}

/**
 * The stock drawer (spec 0017 AC-23), opened by `?sku=<id>` on the Stock tab and over the
 * opening stock page. An id out of the caller's scope, of another org, missing or not a UUID
 * all show "not available". Warehouse staff see the history; no request for it is sent for
 * anyone else. "Correct stock" shows for `stock.approve`, and only when a post would be taken.
 */
export function StockDrawer({
  seesHistory,
  canCorrect,
}: {
  seesHistory: boolean;
  canCorrect: boolean;
}) {
  const { value, close } = useDrawerParam(SKU_PARAM);
  const id = recordIdParam(value);
  const query = useQuery({
    queryKey: stockKeys.detail(id ?? ""),
    queryFn: () => api(stockItemUrl(id!), { schema: stockItemSchema }),
    enabled: id !== null,
  });
  const state = drawerStateOf(value, query);
  const item = state === "ready" ? (query.data ?? null) : null;
  const unsure = useUnsureCorrections();
  /** The product whose correction form is open, and whether the drawer warned before it. */
  const [correcting, setCorrecting] = useState<{ item: StockItem; warned: boolean } | null>(null);
  // Back, or another product: the form goes with the drawer it was opened from.
  if (correcting && correcting.item.sku.id !== id) setCorrecting(null);
  // While the form is open it says itself how its save went: no line comes and goes behind it.
  const warns = correcting ? correcting.warned : id !== null && unsure.has(id);
  return (
    <>
      <DetailDrawer
        open={state !== "closed"}
        onClose={close}
        // The one place the name shows, so a long one wraps here instead of being cut.
        title={
          item ? (
            <span className="block wrap-anywhere whitespace-normal">{item.sku.name}</span>
          ) : (
            "Stock"
          )
        }
        state={state === "closed" ? "loading" : state}
        error={query.error}
        onRetry={() => void query.refetch()}
        footer={
          canCorrect && item?.postable ? (
            <Button variant="primary" onClick={() => setCorrecting({ item, warned: warns })}>
              Correct stock
            </Button>
          ) : null
        }
      >
        {item ? (
          <>
            <StockSummary item={item} />
            {warns ? (
              <p role="status" className="text-sm">
                The last correction may or may not have been saved. Check the history before you
                correct again.
              </p>
            ) : null}
            {seesHistory ? <StockHistory skuId={item.sku.id} /> : null}
          </>
        ) : null}
      </DetailDrawer>
      {correcting && correcting.item.sku.id === id ? (
        // The number as last read, so the form follows a refresh.
        <CorrectStockDialog
          item={query.data ?? correcting.item}
          onClose={() => setCorrecting(null)}
        />
      ) : null}
    </>
  );
}
