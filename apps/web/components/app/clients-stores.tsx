"use client";

import { DotsThreeIcon } from "@phosphor-icons/react";
import { useRef, useState } from "react";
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
import { type ClientDetail, saveFailure } from "@/lib/clients";
import { STORE_CHANNEL_LABELS } from "@/lib/status";
import { STORE_LABELS, type StoreDialog, useStoreCommand } from "./clients-store-dialogs";
import { LocalDate } from "./local-date";
import { StoreStatusPill } from "./status-pill";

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
 * The stores of a client in its drawer (spec 0015 AC-15, AC-16): read only, or with `manage`
 * a way to add one and a menu for each.
 */
export function ClientStores({
  client,
  manage,
}: {
  client: ClientDetail;
  manage?: ((dialog: StoreDialog) => void) | undefined;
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
              className="flex items-center justify-between gap-3 border-b border-border py-2"
            >
              <span className="grid min-w-0">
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
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <StoreStatusPill store={s} />
                {manage ? <StoreMenu clientId={client.id} store={s} open={manage} /> : null}
              </span>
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
