"use client";

import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useEffect, useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { DataTable, type DataTableColumn, type DataTableState } from "@/components/app/data-table";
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
import { Tag } from "@/components/ui/tag";
import { api, messageOf } from "@/lib/api";
import {
  CLIENT_ROLES,
  invitePrefill,
  inviteSelection,
  isClientRole,
  picksAfterRole,
} from "@/lib/clients";
import { useCursorPages } from "@/lib/cursor-pages";
import { useHydrated } from "@/lib/hydrated";
import { roleLabel } from "@/lib/nav";

const option = z.object({ id: z.string(), code: z.string(), name: z.string() });
const optionsSchema = z.object({ clients: z.array(option), warehouses: z.array(option) });
const inviteSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  role: z.string(),
  kind: z.string(),
  status: z.string(),
  expiresAt: z.string(),
});
const listSchema = z.object({ items: z.array(inviteSchema), nextCursor: z.string().nullable() });
type Invite = z.infer<typeof inviteSchema>;
const PAGE_SIZE = 50;

const STAFF_ROLES = ["admin", "finance", "supervisor", "operator"] as const;
const WAREHOUSE_ROLES = new Set(["supervisor", "operator"]);

/**
 * Invite form plus the list with resend and revoke (spec 0004 AC-12). From a client's
 * drawer the URL carries `clientId` and `role` (spec 0009 AC-9): once the options
 * load, the form ticks that client and picks that role, only when both are among
 * the caller's own choices, until the person picks a role. Only a prefill: the
 * server checks the invite again.
 */
export function InvitesManager({
  canManage,
  canInviteStaff,
}: {
  canManage: boolean;
  canInviteStaff: boolean;
}) {
  const roles = canInviteStaff ? [...STAFF_ROLES, ...CLIENT_ROLES] : [...CLIENT_ROLES];
  const defaultRole = roles.at(-1)!;
  // null until the person chooses; till then the URL's prefill (if any) applies.
  const [roleChoice, setRole] = useState<string | null>(null);
  const [pickedChoice, setPicked] = useState<ReadonlySet<string> | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState<string | null>(null);
  const hydrated = useHydrated();
  const roleId = useId();
  const params = useSearchParams();

  const options = useQuery({
    queryKey: ["invite-options"],
    queryFn: () => api("/api/v1/invites/options", { schema: optionsSchema }),
    enabled: canManage,
    retry: false,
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
  const { cursor, loaded, failed, pager } = useCursorPages();
  const list = useQuery({
    queryKey: ["invites", cursor],
    queryFn: () => {
      const query = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
      return api(`/api/v1/invites?limit=${PAGE_SIZE}${query}`, { schema: listSchema });
    },
    retry: false,
  });
  useEffect(() => {
    if (list.data) loaded(list.data.nextCursor);
    else if (list.isError) failed();
  }, [list.data, list.isError, loaded, failed]);

  const needsClients = isClientRole(role);
  const needsWarehouses = WAREHOUSE_ROLES.has(role);
  const choices = needsClients
    ? (options.data?.clients ?? [])
    : needsWarehouses
      ? (options.data?.warehouses ?? [])
      : [];
  // Roles that are scoped to clients or warehouses cannot be invited until the
  // choices have loaded: an empty pick would only be refused by the API.
  const needsChoices = needsClients || needsWarehouses;
  const choicesReady = !needsChoices || options.isSuccess;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const form = new FormData(formEl);
    const ids = [...picked].filter((id) => choices.some((c) => c.id === id));
    setBusy(true);
    setError("");
    try {
      await api("/api/v1/invites", {
        body: {
          email: form.get("email"),
          name: form.get("name"),
          role,
          ...(needsClients ? { clientIds: ids } : {}),
          ...(needsWarehouses ? { warehouseIds: ids } : {}),
        },
        schema: z.unknown(),
      });
      formEl.reset();
      setPicked(new Set());
      toast.success("Invite sent");
      await list.refetch();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  async function resend(id: string) {
    setResending(id);
    try {
      await api(`/api/v1/invites/${id}/resend`, { body: {}, schema: z.unknown() });
      toast.success("A new link was sent. The old one stops working.");
      await list.refetch();
    } catch (err) {
      toast.error(messageOf(err));
    } finally {
      setResending(null);
    }
  }

  // Revoking is destructive, so it is confirmed in a dialog; a failure stays there.
  async function revoke(id: string) {
    await api(`/api/v1/invites/${id}/revoke`, { body: {}, schema: z.unknown() });
    toast.success("Invite revoked");
    await list.refetch();
  }

  const columns: DataTableColumn<Invite>[] = [
    {
      id: "person",
      header: "Person",
      cell: (i) => (
        <span className="grid">
          <span className="font-medium">{i.name}</span>
          <span className="text-xs text-muted-foreground">{i.email}</span>
        </span>
      ),
    },
    {
      id: "role",
      header: "Role",
      cell: (i) => `${roleLabel(i.role)}${i.kind === "recovery" ? " (recovery)" : ""}`,
    },
    { id: "status", header: "Status", cell: (i) => <Tag>{i.status}</Tag> },
    {
      id: "actions",
      header: <span className="sr-only">Actions</span>,
      align: "end",
      cell: (i) => {
        const open = i.status === "pending" || i.status === "sent" || i.status === "expired";
        if (!canManage || !open) return null;
        return (
          <span className="inline-flex gap-2">
            <Button
              size="sm"
              loading={resending === i.id}
              disabled={resending !== null}
              onClick={() => void resend(i.id)}
            >
              Resend
            </Button>
            <ConfirmDialog
              title="Revoke this invite?"
              description={`The link sent to ${i.email} stops working at once.`}
              actionLabel="Revoke invite"
              variant="danger"
              onConfirm={() => revoke(i.id)}
              trigger={<Button size="sm">Revoke</Button>}
            />
          </span>
        );
      },
    },
  ];
  const state: DataTableState = list.isPending
    ? "loading"
    : list.isError
      ? "error"
      : list.data.items.length === 0
        ? "empty"
        : "ready";

  return (
    <div className="grid gap-8">
      {canManage && (
        <form method="post" onSubmit={(e) => void onSubmit(e)} className="grid max-w-105 gap-4">
          <h2 className="text-base font-semibold">Invite someone</h2>
          <FormError>{error}</FormError>
          <Field label="Email">
            {(control) => <Input {...control} name="email" type="email" required />}
          </Field>
          <Field label="Name">
            {(control) => <Input {...control} name="name" required maxLength={120} />}
          </Field>
          <div className="grid gap-2">
            <Label htmlFor={roleId}>Role</Label>
            <Select
              value={role}
              onValueChange={(r) => {
                setRole(r);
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
          {needsChoices && options.isError ? (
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
      )}

      <section className="grid gap-3" aria-labelledby="sent-h">
        <h2 id="sent-h" className="text-base font-semibold">
          Sent
        </h2>
        <DataTable
          label="Invites"
          columns={columns}
          rows={list.data?.items}
          rowId={(i) => i.id}
          state={state}
          error={list.error}
          onRetry={() => void list.refetch()}
          empty={{ title: "No invites yet" }}
          pager={pager}
        />
      </section>
    </div>
  );
}
