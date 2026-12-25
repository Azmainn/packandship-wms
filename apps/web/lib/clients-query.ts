"use client";

import type { ClientCommand, ClientEditInput } from "@pns/domain";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiFailure } from "./api";
import { clientDetailSchema, clientKeys } from "./clients";
import { ME_CONTEXT_KEY } from "./context";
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

/**
 * The writes of one client (spec 0015). Each answers with the whole client, which fills the
 * drawer; the lists and the sidebar's client switcher load again.
 */
export function useClientWrites(id: string) {
  const queryClient = useQueryClient();
  async function send(path: string, method: "POST" | "PATCH", body: object) {
    try {
      const saved = await api(`/api/v1/clients/${id}${path}`, {
        method,
        body,
        schema: clientDetailSchema,
      });
      // A read that left before this write must not put the old client back.
      await queryClient.cancelQueries({ queryKey: clientKeys.detail(id) });
      queryClient.setQueryData(clientKeys.detail(id), saved);
      void queryClient.invalidateQueries({ queryKey: clientKeys.lists });
      void queryClient.invalidateQueries({ queryKey: ME_CONTEXT_KEY });
      return saved;
    } catch (error) {
      // Someone else changed it first: show what it is now.
      if (error instanceof ApiFailure && error.status === 409) {
        void queryClient.invalidateQueries({ queryKey: clientKeys.all });
      }
      throw error;
    }
  }
  return {
    edit: (body: ClientEditInput) => send("", "PATCH", body),
    command: (command: ClientCommand) => send(`/${command}`, "POST", {}),
  };
}
