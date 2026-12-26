"use client";

import type { Role } from "@pns/domain";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { z } from "zod";
import { api, keepsLoaded } from "./api";
import { drawerStateOf, recordIdParam } from "./drawer-param";
import {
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
    // A next page that failed says so at its button, but only beside pages that stay: a 403 or
    // 404 takes them away, and then its error is the part's own.
    error: q.isFetchNextPageError && keepsLoaded(q) ? null : q.error,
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
