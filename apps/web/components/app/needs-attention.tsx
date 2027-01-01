"use client";

import { type ExceptionItem, exceptionSchema, exceptionsSchema } from "@pns/shared/channels";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { type ReactNode, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, messageOf } from "@/lib/api";
import {
  emptyText,
  EXCEPTIONS_URL,
  exceptionOrderHref,
  exceptionsKey,
  exceptionText,
  RESOLVE_UNSURE,
  resolveUrl,
  storeReference,
  timesText,
} from "@/lib/exceptions";
import { pageUrl, usePagedList } from "@/lib/paged-list";
import { LocalDate } from "./local-date";
import { Pager } from "./pager";
import { Sheet } from "./sheet";
import { ErrorState, StaleNote } from "./states";

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-1">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** One thing that went wrong: what, where, since when, and the way to be done with it. */
export function AttentionRow({
  item,
  onDone,
}: {
  item: ExceptionItem;
  onDone: (item: ExceptionItem) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const { title, detail } = exceptionText(item);
  const reference = storeReference(item);
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 border-t border-border p-4">
      <div className="grid min-w-0 flex-1 gap-1">
        <p className="font-medium">{title}</p>
        <p className="text-sm wrap-anywhere">
          {item.store.name}, {item.client.name}
          {item.order ? (
            <>
              {", "}
              <Link className="underline" href={exceptionOrderHref(item.order.id)}>
                order {item.order.number}
              </Link>
            </>
          ) : null}
        </p>
        <p className="text-sm wrap-anywhere text-muted-foreground">{detail}</p>
        <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <Fact label="First seen">
            <LocalDate iso={item.firstSeenAt} withTime />
          </Fact>
          <Fact label="Last seen">
            <LocalDate iso={item.lastSeenAt} withTime />
          </Fact>
          <Fact label="Seen">{timesText(item.timesSeen)}</Fact>
          <Fact label="Last good sync">
            {item.store.lastSyncedAt ? (
              <LocalDate iso={item.store.lastSyncedAt} withTime />
            ) : (
              "Never"
            )}
          </Fact>
          {reference ? (
            <Fact label="Reference in the store">
              <span className="wrap-anywhere">{reference}</span>
            </Fact>
          ) : null}
        </dl>
      </div>
      {/* The others end by themselves once the store works again. */}
      {item.resolvable ? (
        <Button
          size="sm"
          loading={busy}
          aria-label={`Mark as done: ${title}, ${item.order ? `order ${item.order.number}` : item.store.name}`}
          onClick={() => {
            setBusy(true);
            void onDone(item).finally(() => setBusy(false));
          }}
        >
          Mark as done
        </Button>
      ) : null}
    </li>
  );
}

/**
 * Overview's "Needs attention" (spec 0026 AC-15), for `exceptions.read`: what went wrong with the
 * stores, last seen first. Like "Your clients" it ignores the sidebar's pick, so a problem of
 * another client is not missed.
 */
export function NeedsAttention() {
  const queryClient = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const { list } = usePagedList({
    queryKey: exceptionsKey,
    load: (cursor) => api(pageUrl(EXCEPTIONS_URL, cursor), { schema: exceptionsSchema }),
  });
  const { rows = [], state, error, onRetry, pager } = list;

  async function done(item: ExceptionItem) {
    try {
      await api(resolveUrl(item.id), {
        method: "POST",
        schema: exceptionSchema,
        unsure: RESOLVE_UNSURE,
      });
      toast.success("Marked as done.");
      // Its button goes away with the row.
      heading.current?.focus();
    } catch (failure) {
      toast.error(messageOf(failure));
    }
    // Also after a failure: it may be done, or someone else was first.
    await queryClient.invalidateQueries({ queryKey: exceptionsKey });
  }

  return (
    <Sheet aria-labelledby="needs-attention-h" data-testid="needs-attention" className="p-0">
      <h2 ref={heading} id="needs-attention-h" tabIndex={-1} className="p-4 text-md font-semibold">
        Needs attention
      </h2>
      {state === "error" ? <ErrorState error={error} onRetry={onRetry} /> : null}
      {state === "loading" ? (
        <div role="status" aria-label="Loading" className="px-4 pb-4">
          <Skeleton className="h-10 w-full" />
        </div>
      ) : null}
      {error && (state === "ready" || state === "empty") ? (
        <div className="px-4 pb-4">
          <StaleNote what="list" onRetry={onRetry} />
        </div>
      ) : null}
      {state === "empty" ? (
        <p className="px-4 pb-4 text-sm text-muted-foreground">{emptyText(pager.hasPrevious)}</p>
      ) : null}
      {state === "ready" ? (
        <ul aria-labelledby="needs-attention-h">
          {rows.map((item) => (
            <AttentionRow key={item.id} item={item} onDone={done} />
          ))}
        </ul>
      ) : null}
      {pager.hasPrevious || pager.hasNext ? <Pager {...pager} className="pb-4" /> : null}
    </Sheet>
  );
}
