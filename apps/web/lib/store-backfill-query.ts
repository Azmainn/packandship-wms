"use client";

import { type BackfillInput, syncRunSchema, syncRunsSchema } from "@pns/shared/channels";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { backfillUrl, syncRunsKey, syncRunsUrl } from "./store-backfill";

/** How often a run in progress is looked at. */
const RUN_POLL_MS = 3_000;

/** A store's newest runs. Looks again by itself while one works (spec 0022 AC-14). */
export const useSyncRuns = (clientId: string, storeId: string) =>
  useQuery({
    queryKey: syncRunsKey(storeId),
    queryFn: () => api(syncRunsUrl(clientId, storeId), { schema: syncRunsSchema }),
    refetchInterval: (query) =>
      query.state.data?.items.some((run) => run.status === "running") ? RUN_POLL_MS : false,
  });

/** Starts an import. Never repeated by itself. */
export function useStartBackfill(clientId: string, storeId: string) {
  const queryClient = useQueryClient();
  return (body: BackfillInput) =>
    api(backfillUrl(clientId, storeId), { method: "POST", body, schema: syncRunSchema }).finally(
      () => void queryClient.invalidateQueries({ queryKey: syncRunsKey(storeId) }),
    );
}
