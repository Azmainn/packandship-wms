"use client";

import { DotsThreeIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  type Store,
  STORE_DONE,
  type StoreAction,
  storeActions,
  storeActionsLabel,
  storesInOrder,
} from "@/lib/client-stores";
import { type ClientDetail, clientKeys, saveFailure } from "@/lib/clients";
import { STORE_CHANNEL_LABELS } from "@/lib/status";
import { useSyncRuns } from "@/lib/store-backfill-query";
import { type ChannelAction, channelActions } from "@/lib/store-connection";
import { syncState } from "@/lib/store-sync";
import { STORE_LABELS, type StoreDialog, useStoreCommand } from "./clients-store-dialogs";
import { LocalDate } from "./local-date";
import { StoreStatusPill } from "./status-pill";
import { StoreProblem } from "./store-connect";

/** One line under a store's name: its shop, or its channel unless the name says it. */
function storeLine(store: Store): string | null {
  const channel = STORE_CHANNEL_LABELS[store.channel];
  return store.shopDomain ?? (channel === store.name ? null : channel);
}

/** What an admin can do with one store. Resume and Restore act at once; the rest ask first. */
function StoreMenu({
  clientId,
  store,
  open,
}: {
  clientId: string;
  store: Store;
  open: (dialog: StoreDialog) => void;
}) {
  const [busy, setBusy] = useState(false);
  const run = useStoreCommand(clientId, store.id);
  const trigger = useRef<HTMLButtonElement>(null);
  async function start(action: StoreAction) {
    if (action === "rename" || action === "pause" || action === "archive") {
      open({ kind: action, store, opener: trigger.current });
      return;
    }
    setBusy(true);
    try {
      await run(action);
    } catch (error) {
      toast.error(saveFailure(error, "store", STORE_DONE[action]));
    } finally {
      setBusy(false);
    }
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          size="icon"
          variant="ghost"
          aria-label={storeActionsLabel(store)}
          loading={busy}
        >
          <DotsThreeIcon aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {storeActions(store).map((action) => (
          <DropdownMenuItem
            key={action}
            variant={action === "archive" ? "danger" : "default"}
            onSelect={() => void start(action)}
          >
            {STORE_LABELS[action]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Under the last sync of a connected store: that one runs now, or that the newest one failed and
 * why (spec 0026 AC-15). For admins, who may read the store's runs.
 */
function StoreSyncState({ clientId, store }: { clientId: string; store: Store }) {
  const queryClient = useQueryClient();
  const { data } = useSyncRuns(clientId, store.id);
  const state = data ? syncState(data.items) : null;
  const running = state === "running";
  const wasRunning = useRef(false);
  useEffect(() => {
    // The time of the last sync is the client's, so it is read again when the sync is over.
    if (wasRunning.current && !running) {
      void queryClient.invalidateQueries({ queryKey: clientKeys.detail(clientId) });
    }
    wasRunning.current = running;
  }, [clientId, queryClient, running]);
  if (state === null) return null;
  return state === "running" ? (
    <span className="text-xs text-muted-foreground">Syncing now…</span>
  ) : (
    <span className="text-xs wrap-anywhere text-destructive-text">{state.failed}</span>
  );
}

/** What the viewer may do with the stores' sales channels (spec 0022), and how it opens. */
export interface StoreChannelAccess {
  connect: boolean;
  match: boolean;
  open: (dialog: StoreDialog) => void;
}

/** What each button says, and before the store's name for a screen reader. */
const CHANNEL_LABELS: Record<ChannelAction, { text: string; before: string }> = {
  connect: { text: "Connect", before: "Connect" },
  products: { text: "Products", before: "Products of" },
  orders: { text: "Import orders", before: "Import orders of" },
  disconnect: { text: "Disconnect", before: "Disconnect" },
};

/** Under a store: why it is not connected, and what to do with its sales channel. */
function StoreChannel({
  clientId,
  store,
  access,
}: {
  clientId: string;
  store: Store;
  access: StoreChannelAccess;
}) {
  const actions = channelActions(store, access);
  if (actions.length === 0) return null;
  return (
    <div className="grid basis-full gap-2">
      {actions.includes("connect") ? <StoreProblem clientId={clientId} store={store} /> : null}
      <div className="flex flex-wrap gap-2">
        {actions.map((kind) => (
          <Button
            key={kind}
            size="sm"
            aria-label={`${CHANNEL_LABELS[kind].before} ${store.name}`}
            onClick={(e) => access.open({ kind, store, opener: e.currentTarget })}
          >
            {CHANNEL_LABELS[kind].text}
          </Button>
        ))}
      </div>
    </div>
  );
}

/**
 * The stores of a client in its drawer (spec 0015 AC-15, AC-16): read only, or with `manage`
 * a way to add one and a menu for each, and with `channel` the way to its sales channel.
 */
export function ClientStores({
  client,
  manage,
  channel,
}: {
  client: ClientDetail;
  manage?: ((dialog: StoreDialog) => void) | undefined;
  channel?: StoreChannelAccess | undefined;
}) {
  return (
    <section className="grid gap-3">
      <div className="flex min-h-(--control-sm-h) items-center justify-between gap-3">
        <h3 id="client-stores-h" className="text-sm font-semibold">
          Stores
        </h3>
        {manage ? (
          <Button size="sm" onClick={(e) => manage({ kind: "add", opener: e.currentTarget })}>
            Add store
          </Button>
        ) : null}
      </div>
      {client.stores.length === 0 ? (
        <p className="text-sm text-muted-foreground">No stores yet.</p>
      ) : (
        <ul className="grid gap-2" aria-labelledby="client-stores-h">
          {storesInOrder(client.stores).map((s) => (
            <li
              key={s.id}
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border py-2"
            >
              <span className="grid min-w-0 flex-1">
                {/* Whole, on as many lines as it takes: it shows nowhere else. */}
                <span className="font-medium wrap-anywhere">{s.name}</span>
                {storeLine(s) ? (
                  <span className="text-xs wrap-anywhere text-muted-foreground">
                    {storeLine(s)}
                  </span>
                ) : null}
                {/* The manual store has nothing to sync with. */}
                {s.channel === "manual" ? null : (
                  <span className="text-xs text-muted-foreground">
                    Last sync:{" "}
                    {s.lastSyncedAt ? <LocalDate iso={s.lastSyncedAt} withTime /> : "Never"}
                  </span>
                )}
                {channel?.connect && s.channel !== "manual" && s.status === "active" ? (
                  <StoreSyncState clientId={client.id} store={s} />
                ) : null}
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <StoreStatusPill store={s} />
                {manage ? <StoreMenu clientId={client.id} store={s} open={manage} /> : null}
              </span>
              {channel ? <StoreChannel clientId={client.id} store={s} access={channel} /> : null}
            </li>
          ))}
        </ul>
      )}
      {client.storesTruncated ? (
        <p className="text-xs text-muted-foreground">
          Showing the first {client.stores.length} stores.
        </p>
      ) : null}
    </section>
  );
}
