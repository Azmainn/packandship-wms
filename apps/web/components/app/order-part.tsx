"use client";

import { type ReactNode, useId } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { OrderPart } from "@/lib/order-detail-query";
import { ErrorState, StaleNote } from "./states";

/** A titled part of the drawer. */
export function DrawerSection({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="grid gap-3">
      <h3 id={id} className="text-sm font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** The list of a part that loads by itself: loading, failed, empty, and "Show more". */
export function PartList<T extends { id: string }>({
  part,
  what,
  empty,
  children,
}: {
  part: OrderPart<T>;
  /** Names the list, in small letters: "notes". */
  what: string;
  empty: string;
  children: (item: T) => ReactNode;
}) {
  const { items, error, hasMore, moreFailed, loadingMore, showMore, retry } = part;
  if (!items) {
    return error ? (
      <ErrorState
        className="px-0 py-6"
        title={`The ${what} could not be loaded`}
        error={error}
        onRetry={retry}
      />
    ) : (
      <div role="status" aria-label={`Loading ${what}`} className="grid gap-3">
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-4 w-3/4" />
      </div>
    );
  }
  return (
    <div className="grid gap-3">
      {error ? <StaleNote what="list" onRetry={retry} /> : null}
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul aria-label={`Order ${what}`} className="grid gap-4">
          {items.map((item) => (
            <li key={item.id} className="grid gap-1 border-b border-border pb-4 last:border-b-0">
              {children(item)}
            </li>
          ))}
        </ul>
      )}
      {hasMore ? (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {moreFailed ? <span role="alert">The older ones could not be loaded.</span> : null}
          <Button
            size="sm"
            aria-label={`Show more ${what}`}
            loading={loadingMore}
            onClick={showMore}
          >
            Show more
          </Button>
        </div>
      ) : null}
    </div>
  );
}
