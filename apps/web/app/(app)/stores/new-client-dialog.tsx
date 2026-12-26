"use client";

import { CLIENT_NAME_MAX } from "@pns/domain/browser";
import { PlusIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { useMounted } from "@/lib/use-mounted";
import { useOpenForm } from "@/lib/use-open-form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FormError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import {
  CLIENT_PARAM,
  clientDetailSchema,
  clientKeys,
  createErrors,
  draftAfter,
  draftErrors,
  EMPTY_DRAFT,
  isUnsure,
  type NewClientDraft,
  type NewClientErrors,
  saveFailure,
} from "@/lib/clients";
import { ME_CONTEXT_KEY } from "@/lib/context";
import { useDrawerParam } from "@/lib/drawer-param";
import { useHydrated } from "@/lib/hydrated";

const CODE_HINT = "2 to 12 letters, digits or hyphens. It cannot be changed later.";

/**
 * "New client" (spec 0009 AC-8): a dialog with Name and Code. The code is suggested
 * from the name until the person types in the code field, and shows in capitals. The
 * rule is checked here first; the server checks it again, and whether a code is free
 * is only known on save. On success: a toast, the list refreshes and the new client's
 * drawer opens. While saving, the dialog stays open: a client cannot be deleted, so
 * Cancel must not seem to stop a create that is already on its way.
 */
export function NewClientDialog() {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<NewClientDraft>(EMPTY_DRAFT);
  const [errors, setErrors] = useState<NewClientErrors>({});
  const [busy, setBusy] = useState(false);
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const drawer = useDrawerParam(CLIENT_PARAM);
  const mounted = useMounted();
  useOpenForm(open);
  // An earlier try of this form had no clear answer: the client may exist.
  const unsure = useRef(false);
  const createButton = useRef<HTMLButtonElement>(null);

  function change(field: "name" | "code", value: string) {
    setDraft((d) => draftAfter(d, { field, value }));
    // A field's error goes when the person changes that field; the form's on any change.
    setErrors((e) => {
      const next = { ...e };
      delete next[field];
      delete next.form;
      if (field === "name" && !draft.codeEdited) delete next.code;
      return next;
    });
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const local = draftErrors(draft);
    if (local.name || local.code) {
      setErrors(local);
      return;
    }
    // The fields are inert from here, so the keyboard waits on the button.
    createButton.current?.focus();
    setBusy(true);
    setErrors({});
    try {
      const created = await api("/api/v1/clients", {
        body: { name: draft.name, code: draft.code },
        schema: clientDetailSchema,
      });
      queryClient.setQueryData(clientKeys.detail(created.id), created);
      void queryClient.invalidateQueries({ queryKey: clientKeys.lists });
      // The client switcher lists clients too.
      void queryClient.invalidateQueries({ queryKey: ME_CONTEXT_KEY });
      toast.success("Client created");
      // The person left this page: its drawer must not open, nor the address change.
      if (!mounted.current) return;
      unsure.current = false;
      setOpen(false);
      setDraft(EMPTY_DRAFT);
      drawer.open(created.id);
    } catch (err) {
      if (mounted.current) setErrors(createErrors(err, unsure.current));
      else toast.error(saveFailure(err));
      if (isUnsure(err)) {
        unsure.current = true;
        // Show it in the list, if it is there, before a second try.
        void queryClient.invalidateQueries({ queryKey: clientKeys.lists });
        void queryClient.invalidateQueries({ queryKey: ME_CONTEXT_KEY });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
        if (!next) {
          setDraft(EMPTY_DRAFT);
          setErrors({});
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="primary">
          <PlusIcon aria-hidden />
          New client
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form method="post" noValidate onSubmit={(e) => void onSubmit(e)} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>New client</DialogTitle>
            <DialogDescription>
              The client starts as Onboarding on the default warehouse, with a Manual and CSV store.
            </DialogDescription>
          </DialogHeader>
          <FormError>{errors.form}</FormError>
          <div inert={busy} className="grid gap-4">
            <Field label="Name" error={errors.name}>
              {(control) => (
                <Input
                  {...control}
                  name="name"
                  autoComplete="off"
                  maxLength={CLIENT_NAME_MAX}
                  value={draft.name}
                  onChange={(ev) => change("name", ev.target.value)}
                />
              )}
            </Field>
            <Field label="Code" hint={CODE_HINT} error={errors.code}>
              {(control) => (
                <Input
                  {...control}
                  name="code"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  maxLength={12}
                  value={draft.code}
                  onChange={(ev) => change("code", ev.target.value)}
                />
              )}
            </Field>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button disabled={busy}>Cancel</Button>
            </DialogClose>
            <Button
              ref={createButton}
              variant="primary"
              type="submit"
              loading={busy}
              disabled={!hydrated}
            >
              Create client
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
