"use client";

import type { StoreMapping } from "@pns/shared/channels";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { messageOf } from "@/lib/api";
import type { Store } from "@/lib/client-stores";
import { type MappingState, noMappings, readingLine, waitingText } from "@/lib/store-connection";
import { useStoreChannel, useStoreMappings } from "@/lib/store-connection-query";
import { ProductPhoto } from "./product-photo";
import { ProductPicker } from "./product-picker";
import { EmptyState, ErrorState, StaleNote } from "./states";

/** One product of the store: what it is, who waits for it, and our product, if it has one. */
function MappingRow({
  clientId,
  mapping,
  match,
}: {
  clientId: string;
  mapping: StoreMapping;
  /** True when it was saved. */
  match: (mapping: StoreMapping, skuId: string | null) => Promise<boolean>;
}) {
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const pickButton = useRef<HTMLButtonElement>(null);
  const { product } = mapping;
  const waiting = waitingText(mapping);
  async function save(skuId: string | null) {
    if (busy) return;
    setBusy(true);
    const saved = await match(mapping, skuId);
    setBusy(false);
    if (saved) setPicking(false);
  }
  function stop() {
    setPicking(false);
    setTimeout(() => pickButton.current?.focus());
  }
  return (
    <li className="grid gap-3 border-b border-border py-3" aria-busy={busy || undefined}>
      <div className="flex flex-wrap items-start gap-3">
        <ProductPhoto src={mapping.imageUrl} alt="" />
        <div className="grid min-w-40 flex-1 text-sm">
          <span className="font-medium wrap-anywhere">{mapping.title}</span>
          <span className="text-xs wrap-anywhere text-muted-foreground">
            {mapping.externalSku ?? "No SKU in the store"}
          </span>
          {waiting ? <span className="text-xs">{waiting}</span> : null}
          {product ? (
            <span className="text-xs wrap-anywhere">
              <span className="text-muted-foreground">Matched to </span>
              {product.sku}, {product.name}
              {product.status === "archived" ? " (archived)" : null}
            </span>
          ) : null}
        </div>
        {picking ? null : (
          <div className="flex gap-2">
            <Button
              ref={pickButton}
              size="sm"
              disabled={busy}
              aria-label={`${product ? "Change the match of" : "Match"} ${mapping.title}`}
              onClick={() => setPicking(true)}
            >
              {product ? "Change" : "Match"}
            </Button>
            {product ? (
              <Button
                size="sm"
                variant="ghost"
                loading={busy}
                aria-label={`Remove the match of ${mapping.title}`}
                onClick={() => void save(null)}
              >
                Remove
              </Button>
            ) : null}
          </div>
        )}
      </div>
      {picking ? (
        <div className="grid gap-2">
          <div inert={busy} className="rounded-control border border-input">
            <ProductPicker
              clientId={clientId}
              autoFocus
              initialText={mapping.externalSku ?? ""}
              noResult="Not in the catalog yet? Add the product under Inventory first."
              onPick={({ id }) => void save(id)}
            />
          </div>
          <Button size="sm" className="justify-self-end" disabled={busy} onClick={stop}>
            Cancel
          </Button>
        </div>
      ) : null}
    </li>
  );
}

/**
 * The products of a store and which of the client's products each one is (spec 0022 AC-12,
 * AC-13): those an open order waits for first. For admins and supervisors.
 */
export function StoreProductsDialog({
  clientId,
  store,
  onClose,
}: {
  clientId: string;
  store: Store;
  onClose: () => void;
}) {
  const [state, setState] = useState<MappingState>("unmatched");
  const [asking, setAsking] = useState(false);
  const showId = useId();
  const list = useRef<HTMLDivElement>(null);
  const channel = useStoreChannel(clientId, store.id);
  const { items, lastRead, error, hasMore, loadingMore, showMore, retry } = useStoreMappings(
    clientId,
    store.id,
    state,
  );
  const reading = lastRead?.status === "running";

  async function refresh() {
    setAsking(true);
    try {
      await channel.refreshProducts();
    } catch (failure) {
      toast.error(messageOf(failure));
    } finally {
      setAsking(false);
    }
  }
  async function match(mapping: StoreMapping, skuId: string | null): Promise<boolean> {
    try {
      await channel.match(mapping.id, skuId);
    } catch (failure) {
      toast.error(messageOf(failure));
      return false;
    }
    toast.success(
      skuId === null
        ? "Match removed. Orders already here keep their product."
        : "Product matched. Open orders get it in a moment.",
    );
    // The row, and the button that was used, may be gone from this list.
    setTimeout(() => {
      if (document.activeElement === document.body) list.current?.focus();
    });
    return true;
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="flex max-h-11/12 max-w-2xl flex-col">
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{`Products of ${store.name}`}</DialogTitle>
          <DialogDescription>
            Match each product of the store to one of yours, so its orders can ship.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="grid w-40 gap-1">
            <Label htmlFor={showId}>Show</Label>
            <Select
              value={state}
              onValueChange={(value) => setState(value === "all" ? "all" : "unmatched")}
            >
              <SelectTrigger id={showId}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="unmatched">Not matched</SelectItem>
                <SelectItem value="all">All products</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <p role="status" className="text-xs text-muted-foreground">
              {items ? readingLine(lastRead) : null}
            </p>
            <Button size="sm" loading={asking || reading} onClick={() => void refresh()}>
              Refresh products
            </Button>
          </div>
        </div>
        <div
          ref={list}
          tabIndex={-1}
          role="region"
          aria-label="Products of the store"
          className="min-h-0 flex-1 overflow-y-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          {items === undefined ? (
            error ? (
              <ErrorState error={error} onRetry={retry} />
            ) : (
              <div role="status" aria-label="Loading" className="grid gap-3 py-3">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            )
          ) : (
            <>
              {error ? <StaleNote what="list" onRetry={retry} /> : null}
              {items.length === 0 ? (
                <EmptyState title="Nothing here" description={noMappings(state, lastRead)} />
              ) : (
                <ul>
                  {items.map((mapping) => (
                    <MappingRow
                      key={mapping.id}
                      clientId={clientId}
                      mapping={mapping}
                      match={match}
                    />
                  ))}
                </ul>
              )}
              {hasMore ? (
                <Button size="sm" className="mt-3" loading={loadingMore} onClick={showMore}>
                  Show more
                </Button>
              ) : null}
            </>
          )}
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button>Done</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
