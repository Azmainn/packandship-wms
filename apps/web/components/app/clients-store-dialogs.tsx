"use client";

import { STORE_NAME_MAX, type StoreCommand, type StoreCreateInput } from "@pns/domain/browser";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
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
import { ApiFailure } from "@/lib/api";
import {
  archiveQuestion,
  EMPTY_STORE,
  hasStore,
  type NewStoreDraft,
  readNewStore,
  readStoreName,
  type Store,
  STORE_DONE,
  type StoreAction,
  storeCommandLanded,
  type StoreErrors,
  storeErrors,
  takenHere,
} from "@/lib/client-stores";
import { isUnsure, saveFailure } from "@/lib/clients";
import { useClientWrites } from "@/lib/clients-query";
import { STORE_CHANNEL_LABELS } from "@/lib/status";
import type { ChannelAction } from "@/lib/store-connection";
import { useMounted } from "@/lib/use-mounted";
import { useOpenForm } from "@/lib/use-open-form";
import { ConfirmDialog } from "./confirm-dialog";
import { StoreBackfillDialog } from "./store-backfill";
import { ConnectStoreDialog, DisconnectStoreDialog } from "./store-connect";
import { StoreProductsDialog } from "./store-products";

/** What the drawer's Stores section can open: a form, or a question about one store. */
export type StoreDialog = {
  /** The button it was opened from. The keyboard goes back there. */
  opener: HTMLElement | null;
} & ({ kind: "add" } | { kind: "rename" | "pause" | "archive" | ChannelAction; store: Store });

export const STORE_LABELS: Record<StoreAction, string> = {
  rename: "Rename",
  pause: "Pause",
  resume: "Resume",
  archive: "Archive",
  restore: "Restore",
};
const DONE: Record<StoreCommand, string> = {
  pause: "Store paused",
  resume: "Store resumed",
  archive: "Store archived",
  restore: "Store restored. It is not connected.",
};
/** A store's pause stops new orders; a client's pause stops shipping. So each says which. */
const PAUSE_QUESTION =
  "Stops new orders from this store. Orders already here carry on, and orders placed meanwhile are fetched when you resume it.";

/**
 * Sends one status command of a store. After a try with no clear answer, a refusal that says
 * the store is already where the command leads means that try went through.
 */
export function useStoreCommand(clientId: string, storeId: string) {
  const writes = useClientWrites(clientId);
  const unsure = useRef<StoreCommand | null>(null);
  return async (command: StoreCommand) => {
    try {
      await writes.storeCommand(storeId, command);
    } catch (error) {
      if (!(unsure.current === command && storeCommandLanded(command, error))) {
        unsure.current = isUnsure(error) ? command : null;
        throw error;
      }
    }
    unsure.current = null;
    toast.success(DONE[command]);
  };
}

/** "Pause" and "Archive" ask first, and show a refusal where they asked. */
function AskStore({
  clientId,
  store,
  command,
  onClose,
}: {
  clientId: string;
  store: Store;
  command: "pause" | "archive";
  onClose: () => void;
}) {
  const run = useStoreCommand(clientId, store.id);
  const mounted = useMounted();
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={<span className="wrap-anywhere">{`${STORE_LABELS[command]} ${store.name}?`}</span>}
      description={command === "pause" ? PAUSE_QUESTION : archiveQuestion(store)}
      actionLabel={`${STORE_LABELS[command]} store`}
      variant={command === "archive" ? "danger" : "normal"}
      onConfirm={async () => {
        try {
          await run(command);
        } catch (error) {
          const says = saveFailure(error, "store", STORE_DONE[command]);
          // With the drawer gone a toast says it, else the dialog does.
          if (!mounted.current) toast.error(says);
          else if (isUnsure(error)) throw new ApiFailure(0, "UNSURE", says);
          else throw error;
        }
      }}
    />
  );
}

/**
 * The frame of both store forms. While a save is on its way the dialog stays open and its
 * fields take nothing: the save may still land, so closing must not seem to stop it. Nothing
 * is sent again by itself.
 */
function StoreFormDialog({
  title,
  description,
  actionLabel,
  done,
  send,
  errors,
  setErrors,
  onClose,
  children,
}: {
  title: string;
  description: string;
  actionLabel: string;
  done: string;
  /** Checks the fields and sends them; null when they have errors, which it returns. */
  send: () => { errors: StoreErrors } | { sent: Promise<unknown> };
  errors: StoreErrors;
  setErrors: (errors: StoreErrors) => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const mounted = useMounted();
  useOpenForm();

  function refuse(next: StoreErrors) {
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
    const result = send();
    if ("errors" in result) {
      refuse(result.errors);
      return;
    }
    // The fields are inert from here, so the keyboard waits on the button.
    saveButton.current?.focus();
    setBusy(true);
    setErrors({});
    try {
      await result.sent;
    } catch (error) {
      // The form is gone (Back, a link): say it where the person is now.
      if (mounted.current) refuse(storeErrors(error));
      else toast.error(saveFailure(error, "store"));
      return;
    }
    toast.success(done);
    if (mounted.current) onClose();
  }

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
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <div inert={busy} className="grid gap-4">
            {children}
          </div>
          <FormError>{errors.form}</FormError>
          <DialogFooter>
            <DialogClose asChild>
              <Button disabled={busy}>Cancel</Button>
            </DialogClose>
            <Button ref={saveButton} variant="primary" type="submit" loading={busy}>
              {actionLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function NameField({
  value,
  error,
  onChange,
}: {
  value: string;
  error: string | undefined;
  onChange: (name: string) => void;
}) {
  return (
    <Field label="Name" error={error}>
      {(control) => (
        <Input
          {...control}
          name="name"
          autoComplete="off"
          maxLength={STORE_NAME_MAX}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

function AddStoreDialog({ clientId, onClose }: { clientId: string; onClose: () => void }) {
  const [draft, setDraft] = useState<NewStoreDraft>(EMPTY_STORE);
  const [errors, setErrors] = useState<StoreErrors>({});
  const writes = useClientWrites(clientId);
  /** The shops of the tries that got no clear answer. */
  const unclear = useRef(new Set<string>());
  /**
   * Adds the store. After a try with no clear answer, "already on this client" may mean that
   * try went through: when the store is there as asked for, and was not before, it did. Else
   * the refusal stands.
   */
  async function add(body: StoreCreateInput) {
    const before = writes.showsShop(body.shopDomain);
    try {
      await writes.addStore(body);
    } catch (error) {
      if (isUnsure(error) && !before) unclear.current.add(body.shopDomain);
      if (!takenHere(error) || !unclear.current.has(body.shopDomain)) throw error;
      const now = await writes.readNow().catch(() => null);
      if (!now || !hasStore(now, body)) throw error;
    }
  }
  function change(field: "name" | "shopDomain", value: string) {
    setDraft((before) => ({ ...before, [field]: value }));
    // The error of the changed field goes, and the form's.
    setErrors(({ name, shopDomain }) => ({
      ...(name && field !== "name" ? { name } : {}),
      ...(shopDomain && field !== "shopDomain" ? { shopDomain } : {}),
    }));
  }
  return (
    <StoreFormDialog
      title="Add store"
      description="You can connect it later. No orders come in until then."
      actionLabel="Add store"
      done="Store added"
      errors={errors}
      setErrors={setErrors}
      onClose={onClose}
      send={() => {
        const read = readNewStore(draft);
        return read.ok ? { sent: add(read.body) } : { errors: read.errors };
      }}
    >
      {/* Text, not a choice, for as long as there is one. */}
      <div className="grid gap-1">
        <span className="text-xs text-muted-foreground">Sales channel</span>
        <span>{STORE_CHANNEL_LABELS[draft.channel]}</span>
      </div>
      <NameField value={draft.name} error={errors.name} onChange={(v) => change("name", v)} />
      <Field label="Shop domain" hint="yourshop.myshopify.com" error={errors.shopDomain}>
        {(control) => (
          <Input
            {...control}
            name="shopDomain"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={draft.shopDomain}
            onChange={(e) => change("shopDomain", e.target.value)}
          />
        )}
      </Field>
    </StoreFormDialog>
  );
}

function RenameStoreDialog({
  clientId,
  store,
  onClose,
}: {
  clientId: string;
  store: Store;
  onClose: () => void;
}) {
  const [name, setName] = useState(store.name);
  const [errors, setErrors] = useState<StoreErrors>({});
  const writes = useClientWrites(clientId);
  return (
    <StoreFormDialog
      title="Rename store"
      description="Only the name changes."
      actionLabel="Save store"
      done="Store saved"
      errors={errors}
      setErrors={setErrors}
      onClose={onClose}
      send={() => {
        const read = readStoreName(name);
        // Sent also when it looks the same: an earlier save without an answer may have changed
        // it, and the server writes nothing for the name it has.
        return read.ok
          ? { sent: writes.renameStore(store.id, read.body) }
          : { errors: read.errors };
      }}
    >
      <NameField
        value={name}
        error={errors.name}
        onChange={(value) => {
          setName(value);
          setErrors({});
        }}
      />
    </StoreFormDialog>
  );
}

/** The open form or question about a client's stores. */
export function StoreDialogs({
  clientId,
  dialog,
  onClose,
}: {
  clientId: string;
  dialog: StoreDialog;
  onClose: () => void;
}) {
  const { opener } = dialog;
  // Radix gives focus back to a dialog's own trigger only, and these have none.
  useEffect(
    () => () => {
      setTimeout(() => {
        if (opener?.isConnected) opener.focus();
      });
    },
    [opener],
  );
  if (dialog.kind === "add") return <AddStoreDialog clientId={clientId} onClose={onClose} />;
  const { kind, store } = dialog;
  const about = { clientId, store, onClose };
  switch (kind) {
    case "rename":
      return <RenameStoreDialog {...about} />;
    case "connect":
      return <ConnectStoreDialog {...about} />;
    case "disconnect":
      return <DisconnectStoreDialog {...about} />;
    case "products":
      return <StoreProductsDialog {...about} />;
    case "orders":
      return <StoreBackfillDialog {...about} />;
    default:
      return <AskStore {...about} command={kind} />;
  }
}
