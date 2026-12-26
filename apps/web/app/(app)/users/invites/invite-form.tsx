"use client";

import { CLIENT_ROLES, type Role, roleKind, ROLES } from "@pns/domain/browser";
import { inviteOptionsSchema } from "@pns/shared/users";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FormError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api, formText, messageOf } from "@/lib/api";
import { useHydrated } from "@/lib/hydrated";
import { invitePrefill, invitesKey, inviteSelection, picksAfterRole } from "@/lib/invites";
import { roleLabel } from "@/lib/nav";
import { useOpenForm } from "@/lib/use-open-form";

/** True while the email or the name holds something. */
function hasTypedText(form: HTMLFormElement): boolean {
  const data = new FormData(form);
  return ["email", "name"].some((field) => formText(data, field).trim() !== "");
}

/**
 * Invite someone (spec 0004 AC-12). From a client's drawer the URL carries `clientId`
 * and `role` (spec 0009 AC-9): once the options load, the form ticks that client and
 * picks that role, only when both are among the caller's own choices, until the
 * person picks a role. Only a prefill: the server checks the invite again.
 */
export function InviteForm({ canInviteStaff }: { canInviteStaff: boolean }) {
  const roles = canInviteStaff ? ROLES : CLIENT_ROLES;
  const defaultRole = roles.at(-1)!;
  // null until the person chooses; till then the URL's prefill (if any) applies.
  const [roleChoice, setRole] = useState<Role | null>(null);
  const [pickedChoice, setPicked] = useState<ReadonlySet<string> | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // The form is part of its page, so it only counts as open while there is something to lose:
  // typed text, or a role or ticks the person chose, until the invite is sent. With nothing
  // filled in an ended session goes to sign in like anywhere else.
  const [typed, setTyped] = useState(false);
  const [chosen, setChosen] = useState(false);
  useOpenForm(typed || chosen);
  // What was typed before the page was ready, or put back by the browser, sent no event here.
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (form.current) setTyped(hasTypedText(form.current));
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const hydrated = useHydrated();
  const roleId = useId();
  const params = useSearchParams();
  const queryClient = useQueryClient();

  const options = useQuery({
    queryKey: ["invite-options"],
    queryFn: () => api("/api/v1/invites/options", { schema: inviteOptionsSchema }),
  });
  // Derived, not copied in an effect: the URL's pick holds until the person chooses.
  const prefill = options.data
    ? invitePrefill(
        { clientId: params.get("clientId"), role: params.get("role") },
        { roles, clientIds: options.data.clients.map((c) => c.id) },
      )
    : null;
  const { role, picked } = inviteSelection(
    { role: roleChoice, picked: pickedChoice },
    prefill,
    defaultRole,
  );

  const needsClients = roleKind(role) === "client";
  const needsWarehouses = roleKind(role) === "warehouse";
  const choices = needsClients
    ? (options.data?.clients ?? [])
    : needsWarehouses
      ? (options.data?.warehouses ?? [])
      : [];
  // Roles that are scoped to clients or warehouses cannot be invited until the
  // choices have loaded: an empty pick would only be refused by the API.
  const needsChoices = needsClients || needsWarehouses;
  const choicesReady = !needsChoices || options.data !== undefined;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const data = new FormData(formEl);
    const ids = [...picked].filter((id) => choices.some((c) => c.id === id));
    setBusy(true);
    setError("");
    try {
      await api("/api/v1/invites", {
        body: {
          email: data.get("email"),
          name: data.get("name"),
          role,
          ...(needsClients ? { clientIds: ids } : {}),
          ...(needsWarehouses ? { warehouseIds: ids } : {}),
        },
        schema: z.unknown(),
      });
      formEl.reset();
      setTyped(false);
      setChosen(false);
      setPicked(new Set());
      toast.success("Invite sent");
      await queryClient.invalidateQueries({ queryKey: invitesKey });
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      ref={form}
      method="post"
      onSubmit={(e) => void onSubmit(e)}
      onInput={(e) => setTyped(hasTypedText(e.currentTarget))}
      className="grid max-w-105 gap-4"
    >
      <h2 className="text-md font-semibold">Invite someone</h2>
      <FormError>{error}</FormError>
      <Field label="Email">
        {(control) => <Input {...control} name="email" type="email" required />}
      </Field>
      <Field label="Name">
        {(control) => <Input {...control} name="name" required maxLength={60} />}
      </Field>
      <div className="grid gap-2">
        <Label htmlFor={roleId}>Role</Label>
        <Select
          value={role}
          onValueChange={(value) => {
            const r = roles.find((x) => x === value);
            if (!r) return;
            setRole(r);
            setChosen(true);
            setPicked(picksAfterRole(role, r, picked));
          }}
        >
          <SelectTrigger id={roleId}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {roles.map((r) => (
              <SelectItem key={r} value={r}>
                {roleLabel(r)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {needsChoices && options.isPending ? (
        <p className="text-sm text-muted-foreground" role="status">
          Loading {needsClients ? "clients" : "warehouses"}…
        </p>
      ) : null}
      {needsChoices && options.isError && !options.data ? (
        <div className="grid justify-items-start gap-2">
          <FormError>
            The {needsClients ? "clients" : "warehouses"} could not be loaded.{" "}
            {messageOf(options.error)}
          </FormError>
          <Button size="sm" onClick={() => void options.refetch()}>
            Retry
          </Button>
        </div>
      ) : null}
      {choices.length > 0 && (
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-xs text-muted-foreground">
            {needsClients ? "Clients" : "Warehouses"}
          </legend>
          {choices.map((c) => (
            <Label key={c.id} className="flex items-center gap-2 font-normal">
              <Checkbox
                checked={picked.has(c.id)}
                onCheckedChange={(on) => {
                  const next = new Set(picked);
                  if (on === true) next.add(c.id);
                  else next.delete(c.id);
                  setPicked(next);
                  setChosen(true);
                }}
              />
              {c.code} · {c.name}
            </Label>
          ))}
        </fieldset>
      )}
      <div>
        <Button
          variant="primary"
          type="submit"
          loading={busy}
          disabled={!hydrated || !choicesReady}
        >
          Send invite
        </Button>
      </div>
    </form>
  );
}
