"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { messageOf } from "@/lib/api";
import { neverSyncedText, syncAnswer } from "@/lib/store-sync";
import { useStoreSync } from "@/lib/store-sync-query";
import { LocalDate } from "./local-date";
import { useClientFilter } from "./use-client-filter";

/**
 * "Sync orders" on the Orders page, with when the stores were last synced (spec 0026 AC-13), for
 * `stores.sync`. The sidebar's pick narrows it, as it does the list. Nothing at all until a
 * connected store is known.
 */
export function SyncOrders() {
  const { context, clientId } = useClientFilter();
  // Until the clients are known the pick is not, and the answer would be for every client.
  const { status, start } = useStoreSync(clientId, !context.isPending);
  const [busy, setBusy] = useState(false);
  if (!status || status.connectedStores === 0) return null;

  async function sync() {
    setBusy(true);
    try {
      const { started, text } = syncAnswer(await start());
      if (started) toast.success(text);
      else toast(text);
    } catch (error) {
      toast.error(messageOf(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <span data-testid="last-synced" className="text-xs text-muted-foreground">
        {status.lastSyncedAt === null ? (
          "Not synced yet"
        ) : (
          <>
            Last synced <LocalDate iso={status.lastSyncedAt} withTime />
            {neverSyncedText(status)}
          </>
        )}
      </span>
      <Button loading={busy} onClick={() => void sync()}>
        Sync orders
      </Button>
    </>
  );
}
