"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { DataTableState } from "@/components/app/data-table";
import { keepsLoaded } from "./api";

type Page<T> = { items: T[]; nextCursor: string | null };

/** The URL of one page of a list endpoint. */
export function pageUrl(path: string, cursor: string | null): string {
  const q = new URLSearchParams({ limit: "50" });
  if (cursor) q.set("cursor", cursor);
  return `${path}?${q.toString()}`;
}

/** What the table shows; `keepsLoaded` decides when an error replaces loaded rows. */
export function listState(q: {
  data: { items: readonly unknown[] } | undefined;
  isError: boolean;
  error: unknown;
}): DataTableState {
  if (q.data && keepsLoaded(q)) return q.data.items.length === 0 ? "empty" : "ready";
  return q.isError ? "error" : "loading";
}

/**
 * A list read one server page at a time over its cursor (CLAUDE.md: server side
 * pages). Spread `list` onto DataTable. Previous and Next are off while a page loads,
 * so one click moves exactly one page. When `queryKey` changes (a filter, a view) the
 * list starts again at its first page.
 */
export function usePagedList<T>({
  queryKey,
  load,
}: {
  /** The page's cursor is added at the end. */
  queryKey: readonly unknown[];
  load: (cursor: string | null) => Promise<Page<T>>;
}) {
  // The cursors of the pages up to the one on screen; null is the first page.
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  // A cursor belongs to the list it came from. Reset while rendering, not in an effect,
  // so the old cursor is never asked for with the new filter.
  const id = JSON.stringify(queryKey);
  const [shownId, setShownId] = useState(id);
  if (shownId !== id) {
    setShownId(id);
    setCursors([null]);
  }
  const cursor = cursors.at(-1) ?? null;
  const q = useQuery({ queryKey: [...queryKey, cursor], queryFn: () => load(cursor) });
  const next = q.data?.nextCursor ?? null;
  const hasPrevious = cursors.length > 1 && !q.isPending;
  return {
    refetch: q.refetch,
    list: {
      rows: q.data?.items,
      state: listState(q),
      error: q.error,
      onRetry: () => void q.refetch(),
      pager: {
        hasPrevious,
        hasNext: next !== null,
        onPrevious: () => {
          if (hasPrevious) setCursors(cursors.slice(0, -1));
        },
        onNext: () => {
          if (next !== null) setCursors([...cursors, next]);
        },
      },
    },
  };
}
