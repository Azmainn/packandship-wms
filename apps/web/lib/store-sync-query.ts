"use client";

import { storeSyncResultSchema, storeSyncStatusSchema } from "@pns/shared/channels";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, keepsLoaded } from "./api";
import { orderKeys } from "./orders";
import {
  STORE_SYNC_URL,
  SYNC_UNSURE,
  storeSyncBody,
  storeSyncKey,
  storeSyncUrl,
  syncMoved,
} from "./store-sync";

/** How often the time is read: on an open page, and while a sync that was just asked for works. */
const IDLE_MS = 60_000;
const WATCH_MS = 5_000;
/** How long after the click the sync is watched. */
const WATCH_FOR_MS = 120_000;

/**
 * When the stores of the picked client (null: of everyone in scope) were last synced, and the
 * command that syncs them now (spec 0026 AC-13). While a sync is watched, the orders on screen
 * are read again once the time moves.
 */
export function useStoreSync(clientId: string | null, enabled: boolean) {
  const queryClient = useQueryClient();
  const [watchUntil, setWatchUntil] = useState(0);
  const queryKey = storeSyncKey(clientId);
  const q = useQuery({
    queryKey,
    queryFn: async () => {
      const now = await api(storeSyncUrl(clientId), { schema: storeSyncStatusSchema });
      if (Date.now() < watchUntil && syncMoved(queryClient.getQueryData(queryKey), now)) {
        void queryClient.invalidateQueries({ queryKey: orderKeys.lists });
      }
      return now;
    },
    enabled,
    refetchInterval: () => (Date.now() < watchUntil ? WATCH_MS : IDLE_MS),
  });
  return {
    status: keepsLoaded(q) ? q.data : undefined,
    /** Never repeated by itself. A repeat by hand is harmless: one run per store at a time. */
    start: () =>
      api(STORE_SYNC_URL, {
        method: "POST",
        body: storeSyncBody(clientId),
        schema: storeSyncResultSchema,
        unsure: SYNC_UNSURE,
      }).finally(() => {
        setWatchUntil(Date.now() + WATCH_FOR_MS);
        void queryClient.invalidateQueries({ queryKey });
      }),
  };
}
