"use client";

import { type FormEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";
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
import { Field, FormError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { Store } from "@/lib/client-stores";
import {
  carriesOn,
  type FromErrors,
  fromErrors,
  importCounts,
  importLine,
  lastBackfill,
  readFrom,
} from "@/lib/store-backfill";
import { useStartBackfill, useSyncRuns } from "@/lib/store-backfill-query";
import { useMounted } from "@/lib/use-mounted";
import { ErrorState, StaleNote } from "./states";

/**
 * Brings in a store's open orders from a day the admin picks, and shows how the last import went
 * while it works (spec 0022 AC-14). After one that failed its day is filled in, because an
 * import from the same day carries on where that one stopped.
 */
export function StoreBackfillDialog({
  clientId,
  store,
  onClose,
}: {
  clientId: string;
  store: Store;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const [errors, setErrors] = useState<FromErrors>({});
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const mounted = useMounted();
  const { data, error, refetch } = useSyncRuns(clientId, store.id);
  const start = useStartBackfill(clientId, store.id);
  const runs = data?.items;
  const last = runs && lastBackfill(runs);
  const running = runs?.some((run) => run.status === "running") ?? false;
  const from = typed ?? (last?.status === "failed" ? last.from : null) ?? "";

  function refuse(next: FromErrors) {
    // Drawn at once, with the field usable again, so it takes focus.
    flushSync(() => {
      setBusy(false);
      setErrors(next);
    });
    form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus(); // token-exempt: selector, not a class
  }
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || running) return;
    const read = readFrom(from);
    if (!read.ok) {
      refuse(read.errors);
      return;
    }
    setBusy(true);
    setErrors({});
    try {
      await start(read.body);
    } catch (failure) {
      const next = fromErrors(failure);
      if (mounted.current) refuse(next);
      else toast.error(next.form ?? next.from);
      return;
    }
    toast.success("Import started. You can close this window.");
    if (mounted.current) setBusy(false);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{`Import orders of ${store.name}`}</DialogTitle>
          <DialogDescription>
            Brings in the store&apos;s open orders that still have something to ship. An order that
            is already here is not added again.
          </DialogDescription>
        </DialogHeader>
        <form
          ref={form}
          method="post"
          noValidate
          onSubmit={(e) => void onSubmit(e)}
          className="grid gap-4"
        >
          <Field
            label="Orders placed from"
            hint={
              carriesOn(last, from)
                ? "Carries on where the last import stopped."
                : "At most 60 days ago."
            }
            error={errors.from}
          >
            {(control) => (
              <Input
                {...control}
                type="date"
                name="from"
                disabled={busy || running}
                value={from}
                onChange={(e) => {
                  setTyped(e.target.value);
                  setErrors({});
                }}
              />
            )}
          </Field>
          <FormError>{errors.form}</FormError>
          <Button
            variant="primary"
            type="submit"
            className="justify-self-start"
            loading={busy || running}
          >
            Import orders
          </Button>
        </form>
        {runs === undefined ? (
          error ? (
            <ErrorState error={error} onRetry={() => void refetch()} />
          ) : (
            <div role="status" aria-label="Loading">
              <Skeleton className="h-10 w-full" />
            </div>
          )
        ) : (
          <div className="grid gap-2">
            {error ? <StaleNote what="import" onRetry={() => void refetch()} /> : null}
            <p role="status" className="text-sm">
              {importLine(runs)}
            </p>
            {last ? (
              <dl aria-label="Last import" className="grid gap-1 text-sm">
                {importCounts(last).map(({ label, count }) => (
                  <div key={label} className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="tabular-nums">{count}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </div>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button>Close</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
