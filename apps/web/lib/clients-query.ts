"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { ApiFailure, api } from "./api";
import {
  clientDetailSchema,
  clientIdParam,
  clientKeys,
  clientListSchema,
  CLIENTS_PAGE_SIZE,
} from "./clients";
import { useCursorPages } from "./cursor-pages";

/** The URL of one page of `GET /api/v1/clients`. */
export function clientListUrl(cursor: string | null): string {
  const q = new URLSearchParams({ limit: String(CLIENTS_PAGE_SIZE) });
  if (cursor) q.set("cursor", cursor);
  return `/api/v1/clients?${q.toString()}`;
}

/** The clients in the caller's scope, newest first, one server page at a time (AC-5). */
export function useClientList() {
  const { cursor, loaded, failed, pager } = useCursorPages();
  const q = useQuery({
    queryKey: clientKeys.list(cursor),
    queryFn: () => api(clientListUrl(cursor), { schema: clientListSchema }),
    retry: false,
  });
  useEffect(() => {
    if (q.data) loaded(q.data.nextCursor);
    else if (q.isError) failed();
  }, [q.data, q.isError, loaded, failed]);
  return { query: q, pager };
}

/** True for the answer "not available": a `404` (out of scope, other org, missing). */
export const isNotFound = (error: unknown): boolean =>
  error instanceof ApiFailure && error.status === 404;

/**
 * One client for the drawer (AC-6, AC-9). A param that is not a UUID makes no call;
 * the drawer shows "not available" for it, exactly as for a `404`.
 */
export function useClientDetail(rawId: string | null) {
  const id = clientIdParam(rawId);
  const q = useQuery({
    queryKey: clientKeys.detail(id ?? ""),
    queryFn: () => api(`/api/v1/clients/${id}`, { schema: clientDetailSchema }),
    enabled: id !== null,
    retry: false,
  });
  const state =
    rawId === null
      ? ("closed" as const)
      : id === null || (q.isError && isNotFound(q.error))
        ? ("unavailable" as const)
        : q.isError
          ? ("error" as const)
          : q.isPending
            ? ("loading" as const)
            : ("ready" as const);
  return { query: q, state };
}
