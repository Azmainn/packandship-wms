"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { clientDetailSchema, clientKeys } from "./clients";
import { drawerStateOf, recordIdParam } from "./drawer-param";

/**
 * One client for the drawer (AC-6, AC-9). A param that is not a UUID makes no call;
 * the drawer shows "not available" for it, exactly as for a `404`.
 */
export function useClientDetail(rawId: string | null) {
  const id = recordIdParam(rawId);
  const q = useQuery({
    queryKey: clientKeys.detail(id ?? ""),
    queryFn: () => api(`/api/v1/clients/${id}`, { schema: clientDetailSchema }),
    enabled: id !== null,
  });
  return { query: q, state: drawerStateOf(rawId, q) };
}
