"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { ToggleGroup as ToggleGroupPrimitive } from "radix-ui";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, keepsLoaded } from "@/lib/api";
import {
  bySkuPath,
  cardTexts,
  CUT_OFF,
  listHref,
  mixedText,
  NO_GROUPS,
  type OrdersBySku as Answer,
  ordersBySkuSchema,
} from "@/lib/order-by-sku";
import type { QueueState, QueueView } from "@/lib/order-queue";
import { orderKeys } from "@/lib/orders";
import { ProductPhoto } from "./product-photo";
import { EmptyState, ErrorState, StaleNote } from "./states";

const VIEWS: readonly { value: QueueView; label: string }[] = [
  { value: "list", label: "List" },
  { value: "by_sku", label: "By SKU" },
];

/** "List" and "By SKU" on Ready to ship (spec 0027 AC-6): one choice, like the time range. */
export function OrdersViewSwitch({
  value,
  onChange,
}: {
  value: QueueView;
  onChange: (view: QueueView) => void;
}) {
  return (
    <ToggleGroupPrimitive.Root
      type="single"
      value={value}
      // Choosing the chosen one again gives nothing.
      onValueChange={(view) => {
        if (view) onChange(view as QueueView);
      }}
      aria-label="View"
      className="inline-flex items-center gap-0.5 rounded-full bg-secondary p-0.5"
    >
      {VIEWS.map((view) => (
        <ToggleGroupPrimitive.Item
          key={view.value}
          value={view.value}
          className="inline-flex h-(--control-sm-h) shrink-0 cursor-pointer items-center rounded-full px-3 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-[state=on]:bg-card data-[state=on]:font-medium data-[state=on]:text-foreground data-[state=on]:shadow-control"
        >
          {view.label}
        </ToggleGroupPrimitive.Item>
      ))}
    </ToggleGroupPrimitive.Root>
  );
}

/** One product's orders. The whole card is the link to them; it starts nothing (AC-7, AC-8). */
export function SkuCard({
  group,
  href,
  withClient,
  onOpen,
}: {
  group: Answer["groups"][number];
  href: string;
  /** The cards on the page can be of several clients. */
  withClient: boolean;
  onOpen: () => void;
}) {
  const { sku, client } = group;
  const { orders, units, single, multi } = cardTexts(group);
  return (
    <Link
      href={href}
      // Many cards, one page: reading it ahead for each would ask the server for nothing new.
      prefetch={false}
      onClick={onOpen}
      className="grid h-full content-between gap-4 rounded-control border border-sheet-line p-4 no-underline transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <span className="flex min-w-0 items-start gap-3">
        <ProductPhoto src={sku.imageUrl} alt="" size={64} />
        <span className="grid min-w-0">
          <span className="line-clamp-2 font-medium wrap-anywhere">{sku.name}</span>
          <span className="text-xs wrap-anywhere text-muted-foreground">{sku.sku}</span>
          {withClient ? (
            <span className="text-xs wrap-anywhere text-muted-foreground">{client.name}</span>
          ) : null}
        </span>
      </span>
      <span className="grid gap-1 tabular-nums">
        <span className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="text-md font-medium">{orders}</span>
          <span>{units}</span>
        </span>
        <span className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
          <span>{single}</span>
          <span>{multi}</span>
        </span>
      </span>
    </Link>
  );
}

const GRID = "grid gap-3 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4";

/**
 * Ready to ship as one card per client and product (spec 0027): the orders that hold only that
 * product. It lists and counts; no batch starts here yet.
 */
export function OrdersBySku(props: Parameters<typeof Cards>[0]) {
  // Other filters are another view, which starts at its first products again.
  return (
    <Cards key={bySkuPath(props.state, { clientId: props.clientId, all: false })} {...props} />
  );
}

function Cards({
  state,
  clientId,
  waiting,
  withClient,
  onOpen,
}: {
  state: QueueState;
  /** The sidebar's pick; null is every client the caller has. */
  clientId: string | null;
  /** The clients are not known yet, or a filter of the URL may not fit. */
  waiting: boolean;
  withClient: boolean;
  /** Before a link of this view leads to the list. */
  onOpen: () => void;
}) {
  const [all, setAll] = useState(false);
  const region = useRef<HTMLDivElement>(null);
  const path = bySkuPath(state, { clientId, all });
  const query = useQuery({
    queryKey: orderKeys.bySku(path),
    queryFn: () => api(path, { schema: ordersBySkuSchema }),
    enabled: !waiting,
    // The first products stay on screen while "Show more" loads.
    placeholderData: keepPreviousData,
  });
  const { data, error, isPlaceholderData } = query;
  const retry = () => void query.refetch();
  if (!waiting && error && !keepsLoaded(query)) {
    return <ErrorState error={error} onRetry={retry} />;
  }
  if (waiting || !data) {
    return (
      <div role="status" aria-label="Loading the products" className={`${GRID} px-4 pb-4`}>
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  const { groups, mixedOrders, truncated } = data;
  const mixed = mixedText(mixedOrders);
  return (
    <div
      ref={region}
      role="region"
      aria-label="Orders by product"
      tabIndex={-1}
      className="grid gap-4 px-4 pb-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      {error ? <StaleNote what="view" onRetry={retry} /> : null}
      {groups.length === 0 ? (
        <EmptyState title={NO_GROUPS} />
      ) : (
        <ul aria-label="Products" className={GRID}>
          {groups.map((group) => (
            <li key={group.sku.id}>
              <SkuCard
                group={group}
                href={listHref(state, group.sku.id)}
                withClient={withClient}
                onOpen={onOpen}
              />
            </li>
          ))}
        </ul>
      )}
      {truncated && (!all || isPlaceholderData) ? (
        <Button
          size="sm"
          className="justify-self-start"
          loading={isPlaceholderData}
          onClick={() => {
            setAll(true);
            // The button goes away with the answer; keep the place in the page.
            region.current?.focus({ preventScroll: true });
          }}
        >
          Show more
        </Button>
      ) : null}
      {truncated && all && !isPlaceholderData ? (
        <p className="text-sm text-muted-foreground">{CUT_OFF}</p>
      ) : null}
      {mixed ? (
        <p className="text-sm">
          <Link href={listHref(state)} onClick={onOpen} className="underline underline-offset-4">
            {mixed}
          </Link>
        </p>
      ) : null}
    </div>
  );
}
