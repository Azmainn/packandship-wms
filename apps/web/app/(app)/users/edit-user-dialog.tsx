"use client";

import type { Role } from "@pns/domain/browser";
import { type User, userSchema } from "@pns/shared/users";
import { type FormEvent, useState } from "react";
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
import { FormError } from "@/components/ui/field";
import { api, messageOf } from "@/lib/api";
import { picksAfterRole } from "@/lib/invites";
import { useMounted } from "@/lib/use-mounted";
import { useOpenForm } from "@/lib/use-open-form";
import { currentPicks, readUserChange, rolesFor, unlistedClients } from "@/lib/users";
import { AccessFields, accessChoices, useAccessOptions } from "./access-fields";

function EditUserForm({
  user: latest,
  busy,
  setBusy,
  onDone,
  onChanged,
}: {
  user: User;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onDone: () => void;
  onChanged: () => Promise<unknown>;
}) {
  // The person as they were when the form opened: a refresh behind it must not move the ticks.
  const [user] = useState(latest);
  const [role, setRole] = useState<Role>(user.role);
  const [picked, setPicked] = useState(() => currentPicks(user));
  const [error, setError] = useState("");
  const mounted = useMounted();
  useOpenForm();
  // Read again for every opening: a client that is not among the choices is called archived,
  // which an older list could say of a new one.
  const query = useAccessOptions({ fresh: true });
  const [openedAt] = useState(() => Date.now());
  const options = query.dataUpdatedAt >= openedAt ? query.data : undefined;
  const { of } = accessChoices(role, options);
  const archived = of === "clients" && options ? unlistedClients(user, options).archived.length : 0;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !options) return;
    const read = readUserChange(user, role, picked, options);
    if (!read.ok) {
      setError(read.error);
      return;
    }
    if (!read.changed) {
      onDone();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api(`/api/v1/users/${user.id}`, {
        method: "PATCH",
        body: read.body,
        schema: userSchema,
      });
    } catch (err) {
      void onChanged();
      // The form is gone (Back, a link): say it where the person is now.
      if (!mounted.current) toast.error(messageOf(err));
      setError(messageOf(err));
      setBusy(false);
      return;
    }
    toast.success(`${user.name}'s role and access are saved`);
    await onChanged();
    setBusy(false);
    onDone();
  }

  return (
    <form
      method="post"
      noValidate
      onSubmit={(e) => void onSubmit(e)}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div inert={busy} className="grid min-h-0 flex-1 gap-4 overflow-y-auto px-6 pb-6">
        <AccessFields
          roles={rolesFor(user.role)}
          role={role}
          onRole={(next) => {
            setRole(next);
            // Back to the person's own role brings their own access back.
            setPicked(next === user.role ? currentPicks(user) : picksAfterRole(role, next, picked));
            setError("");
          }}
          picked={picked}
          onPicked={(next) => {
            setPicked(next);
            setError("");
          }}
          options={{
            data: options,
            error: query.error,
            isPending: options === undefined && !query.isError,
            isError: query.isError,
            refetch: query.refetch,
          }}
        />
        {archived > 0 ? (
          <p role="note" className="text-sm text-muted-foreground">
            {archived === 1
              ? `${user.name} also has a client that is archived. It will be removed when you save.`
              : `${user.name} also has ${archived} clients that are archived. They will be removed when you save.`}
          </p>
        ) : null}
      </div>
      <div className="grid gap-3 border-t border-border px-6 py-4">
        <FormError>{error}</FormError>
        <DialogFooter>
          <DialogClose asChild>
            <Button disabled={busy}>Cancel</Button>
          </DialogClose>
          <Button variant="primary" type="submit" loading={busy} disabled={!options}>
            Save
          </Button>
        </DialogFooter>
      </div>
    </form>
  );
}

/**
 * "Edit role and access" (spec 0024 AC-10), for admins. While a save is on its way the dialog
 * stays open: it may still land, so closing must not seem to stop it.
 */
export function EditUserDialog({
  user,
  open,
  onOpenChange,
  onChanged,
}: {
  user: User;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogContent className="flex max-h-11/12 flex-col p-0">
        <DialogHeader className="px-6 pt-6">
          <DialogTitle>Edit role and access</DialogTitle>
          <DialogDescription>
            {user.name}, {user.email}. The change applies from their next click.
          </DialogDescription>
        </DialogHeader>
        <EditUserForm
          user={user}
          busy={busy}
          setBusy={setBusy}
          onDone={() => onOpenChange(false)}
          onChanged={onChanged}
        />
      </DialogContent>
    </Dialog>
  );
}
