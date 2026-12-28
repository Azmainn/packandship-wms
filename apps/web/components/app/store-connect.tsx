"use client";

import { useSearchParams } from "next/navigation";
import { type FormEvent, useEffect, useRef, useState } from "react";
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
import type { Store } from "@/lib/client-stores";
import {
  CONNECT_PARAM,
  connectionProblem,
  isShopPage,
  type KeysDraft,
  type KeysErrors,
  keysErrors,
  NO_KEYS,
  readKeys,
  returnAddressOf,
  returnProblem,
} from "@/lib/store-connection";
import { useStoreChannel, useStoreConnection } from "@/lib/store-connection-query";
import { useMounted } from "@/lib/use-mounted";
import { useOpenForm } from "@/lib/use-open-form";
import { ConfirmDialog } from "./confirm-dialog";

/** Says once why Shopify's return was refused (AC-9), and takes the reason out of the address. */
export function ConnectNotice() {
  const reason = useSearchParams().get(CONNECT_PARAM);
  useEffect(() => {
    if (reason === null) return;
    toast.error(returnProblem(reason), { id: "store-connect" });
    const url = new URL(window.location.href);
    url.searchParams.delete(CONNECT_PARAM);
    window.history.replaceState(null, "", url);
  }, [reason]);
  return null;
}

/** Under a store that is not connected: why, when a try or its access failed (AC-9, AC-10). */
export function StoreProblem({ clientId, store }: { clientId: string; store: Store }) {
  const { data } = useStoreConnection(clientId, store.id);
  const problem = data ? connectionProblem(data) : null;
  return problem ? <p className="text-xs wrap-anywhere text-destructive-text">{problem}</p> : null;
}

/**
 * Takes the two keys of the shop's own app and goes on to Shopify, where the shop's owner
 * approves the access (spec 0022 AC-8). The secret is never shown again, not even here.
 */
export function ConnectStoreDialog({
  clientId,
  store,
  onClose,
}: {
  clientId: string;
  store: Store;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<KeysDraft>(NO_KEYS);
  const [errors, setErrors] = useState<KeysErrors>({});
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const mounted = useMounted();
  const { saveKeys } = useStoreChannel(clientId, store.id);
  useOpenForm();

  function refuse(next: KeysErrors) {
    // Drawn at once, with the fields usable again, so the first one with an error takes focus.
    flushSync(() => {
      setBusy(false);
      setErrors(next);
    });
    form.current?.querySelector<HTMLElement>(":not(form)[aria-invalid=true]")?.focus();
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const read = readKeys(draft);
    if (!read.ok) {
      refuse(read.errors);
      return;
    }
    setBusy(true);
    setErrors({});
    try {
      const address = await saveKeys(read.body);
      if (!mounted.current) return;
      if (!isShopPage(address, store.shopDomain)) {
        refuse({ form: "The approval page of this shop could not be opened. Try again." });
        return;
      }
      // Stays busy: the page is leaving.
      window.location.assign(address);
    } catch (error) {
      const next = keysErrors(error);
      if (mounted.current) refuse(next);
      else toast.error(next.form ?? "The keys were not saved.");
    }
  }

  const field = (name: keyof KeysDraft) => (value: string) => {
    setDraft((before) => ({ ...before, [name]: value }));
    setErrors(({ [name]: _gone, form: _form, ...rest }) => rest);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent>
        <form
          ref={form}
          method="post"
          noValidate
          onSubmit={(e) => void onSubmit(e)}
          className="grid gap-4"
        >
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">{`Connect ${store.name}`}</DialogTitle>
            <DialogDescription>
              Enter the keys of the app you made for this shop in Shopify. Next, Shopify asks the
              shop&apos;s owner to approve the access.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1">
            <span className="text-xs text-muted-foreground">Redirect URL for the app</span>
            <code className="text-xs wrap-anywhere">{returnAddressOf(window.location.origin)}</code>
          </div>
          <div inert={busy} className="grid gap-4">
            <Field label="Client ID" error={errors.appClientId}>
              {(control) => (
                <Input
                  {...control}
                  name="appClientId"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={255}
                  value={draft.appClientId}
                  onChange={(e) => field("appClientId")(e.target.value)}
                />
              )}
            </Field>
            <Field label="Client secret" error={errors.appClientSecret}>
              {(control) => (
                <Input
                  {...control}
                  type="password"
                  name="appClientSecret"
                  // Not a password of ours: the browser must neither fill nor keep it.
                  autoComplete="new-password"
                  maxLength={255}
                  value={draft.appClientSecret}
                  onChange={(e) => field("appClientSecret")(e.target.value)}
                />
              )}
            </Field>
          </div>
          <FormError>{errors.form}</FormError>
          <DialogFooter>
            <DialogClose asChild>
              <Button disabled={busy}>Cancel</Button>
            </DialogClose>
            <Button variant="primary" type="submit" loading={busy}>
              Continue to Shopify
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Asks before a store's access is given up (spec 0022 AC-11). Safe to send twice. */
export function DisconnectStoreDialog({
  clientId,
  store,
  onClose,
}: {
  clientId: string;
  store: Store;
  onClose: () => void;
}) {
  const { disconnect } = useStoreChannel(clientId, store.id);
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={<span className="wrap-anywhere">{`Disconnect ${store.name}?`}</span>}
      description="We give up our access to this shop. Its orders stay here, and you can connect it again."
      actionLabel="Disconnect store"
      variant="danger"
      onConfirm={async () => {
        await disconnect();
        toast.success("Store disconnected");
      }}
    />
  );
}
