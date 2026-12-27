"use client";

import { useQuery } from "@tanstack/react-query";
import { useClientPick } from "@/components/shell/use-client-pick";
import { api } from "@/lib/api";
import { ME_CONTEXT_KEY, meContextSchema, selectedClientId } from "@/lib/context";

/**
 * The client a list is narrowed to: the sidebar's pick, once the caller's clients are known.
 * Only a filter; the server decides what the caller may see.
 */
export function useClientFilter() {
  const context = useQuery({
    queryKey: ME_CONTEXT_KEY,
    queryFn: () => api("/api/v1/me/context", { schema: meContextSchema }),
  });
  const [stored] = useClientPick();
  const clients = context.data?.clients ?? [];
  return { context, clients, stored, clientId: selectedClientId(clients, stored) };
}
