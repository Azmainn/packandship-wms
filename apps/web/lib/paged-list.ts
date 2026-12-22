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

/** The cursors of the pages up to the one on screen (null is the first), for one list. */
interface Position {
  list: string;
  cursors: (string | null)[];
}

/** A cursor belongs to the list it came from: another filter or view starts at page one. */
export const cursorsOf = (at: Position, list: string): (string | null)[] =>
  at.list === list ? at.cursors : [null];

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
  const id = JSON.stringify(queryKey);
  const [at, setAt] = useState<Position>({ list: id, cursors: [null] });
  const cursors = cursorsOf(at, id);
  const setCursors = (next: (string | null)[]) => setAt({ list: id, cursors: next });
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
