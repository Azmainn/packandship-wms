"use client";

import type { Role } from "@pns/domain";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import { api, keepsLoaded } from "./api";
import { drawerStateOf, recordIdParam } from "./drawer-param";
import {
  type NoteDraft,
  notesSchemaFor,
  orderDetailKeys,
  orderDetailSchema,
  orderHistoryPageSchema,
  orderPartUrl,
  orderUrl,
} from "./order-detail";

/**
 * One order for the drawer (spec 0018 AC-19). A param that is not a UUID makes no call; the
 * drawer shows "Not available" for it, exactly as for a `404`.
 */
export function useOrderDetail(rawId: string | null) {
  const id = recordIdParam(rawId);
  const query = useQuery({
    queryKey: orderDetailKeys.detail(id ?? ""),
    queryFn: () => api(orderUrl(id ?? ""), { schema: orderDetailSchema }),
    enabled: id !== null,
  });
  return { id, query, state: drawerStateOf(rawId, query) };
}

type Page<T> = { items: T[]; nextCursor: string | null };
/**
 * A section that loads by itself, page after page under each other, so a failed read of it
 * never hides the order. `error` with items is a later read that failed: they stay.
 */
function usePart<T>(
  key: readonly unknown[],
  url: (cursor: string | null) => string,
  schema: z.ZodType<Page<T>>,
) {
  const q = useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => api(url(pageParam), { schema }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
  return {
    items: keepsLoaded(q) ? q.data?.pages.flatMap((page) => page.items) : undefined,
    error: q.isFetchNextPageError ? null : q.error,
    hasMore: q.hasNextPage,
    /** Only the next page failed: what is on screen is as it was. */
    moreFailed: q.isFetchNextPageError,
    loadingMore: q.isFetchingNextPage,
    showMore: () => void q.fetchNextPage(),
    retry: () => void q.refetch(),
  };
}
export type OrderPart<T> = ReturnType<typeof usePart<T>>;

export const useOrderNotes = (id: string, role: Role) =>
  usePart(
    orderDetailKeys.notes(id),
    (cursor) => orderPartUrl(id, "notes", cursor),
    notesSchemaFor(role),
  );
export const useOrderHistory = (id: string) =>
  usePart(
    orderDetailKeys.history(id),
    (cursor) => orderPartUrl(id, "history", cursor),
    orderHistoryPageSchema,
  );

/** A note that was sent and has no clear answer: what it takes to ask for it again. */
export interface UnsureNote {
  key: string;
  body: object;
  draft: NoteDraft;
}
/**
 * The note of an order that may or may not be saved. It counts from the moment it is sent,
 * since Back can take the form away while it runs, and until its clear answer. A new form for
 * the order starts from it, with its key: written again under a new one it could be there
 * twice, and a note can never be taken back.
 *
 * Kept in this tab's memory, under the user's own cache. It does not outlive a reload.
 */
export function useUnsureNote(orderId: string) {
  const queryClient = useQueryClient();
  const queryKey = ["order-note-unsure", orderId] as const;
  // Never asked from a server: the query is only the place, and keeps it from being cleaned up.
  useQuery<UnsureNote | null>({
    queryKey,
    queryFn: () => null,
    initialData: null,
    enabled: false,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const read = () => queryClient.getQueryData<UnsureNote | null>(queryKey) ?? null;
  return {
    read,
    open: (note: UnsureNote) => void queryClient.setQueryData(queryKey, note),
    /** The clear answer of this one; it says nothing about another. */
    settled: (key: string) => {
      if (read()?.key === key) queryClient.setQueryData(queryKey, null);
    },
  };
}
