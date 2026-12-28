"use client";

import { type Role, roleKind } from "@pns/domain/browser";
import { type InviteOptions, inviteOptionsSchema } from "@pns/shared/users";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FormError } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api, messageOf } from "@/lib/api";
import { roleLabel } from "@/lib/nav";

/** The clients and warehouses the caller may give someone; archived clients are left out. */
export const useAccessOptions = ({ fresh = false } = {}) =>
  useQuery({
    queryKey: ["invite-options"],
    queryFn: () => api("/api/v1/invites/options", { schema: inviteOptionsSchema }),
    ...(fresh ? { refetchOnMount: "always" as const } : {}),
  });

/** What a role is limited to: clients, warehouses, or nothing. */
export function accessChoices(role: Role, options: InviteOptions | undefined) {
  const kind = roleKind(role);
  const of = kind === "client" ? "clients" : kind === "warehouse" ? "warehouses" : null;
  return { of, choices: of ? (options?.[of] ?? []) : [] };
}

/**
 * The role, and the clients or warehouses it is limited to: for the invite form and for
 * "Edit role and access" (spec 0024 AC-10). The server checks both again.
 */
export function AccessFields({
  roles,
  role,
  onRole,
  picked,
  onPicked,
  options,
}: {
  roles: readonly Role[];
  role: Role;
  onRole: (role: Role) => void;
  picked: ReadonlySet<string>;
  onPicked: (picked: ReadonlySet<string>) => void;
  options: Pick<
    UseQueryResult<InviteOptions>,
    "data" | "error" | "isPending" | "isError" | "refetch"
  >;
}) {
  const roleId = useId();
  const { of, choices } = accessChoices(role, options.data);
  return (
    <>
      <div className="grid gap-2">
        <Label htmlFor={roleId}>Role</Label>
        <Select
          value={role}
          onValueChange={(value) => {
            const r = roles.find((x) => x === value);
            if (r) onRole(r);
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
      {of && options.isPending ? (
        <p className="text-sm text-muted-foreground" role="status">
          Loading {of}…
        </p>
      ) : null}
      {of && options.isError && !options.data ? (
        <div className="grid justify-items-start gap-2">
          <FormError>
            The {of} could not be loaded. {messageOf(options.error)}
          </FormError>
          <Button size="sm" onClick={() => void options.refetch()}>
            Retry
          </Button>
        </div>
      ) : null}
      {choices.length > 0 && (
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-xs text-muted-foreground">
            {of === "clients" ? "Clients" : "Warehouses"}
          </legend>
          {choices.map((c) => (
            <Label key={c.id} className="flex items-center gap-2 font-normal">
              <Checkbox
                checked={picked.has(c.id)}
                onCheckedChange={(on) => {
                  const next = new Set(picked);
                  if (on === true) next.add(c.id);
                  else next.delete(c.id);
                  onPicked(next);
                }}
              />
              {c.code} · {c.name}
            </Label>
          ))}
        </fieldset>
      )}
    </>
  );
}
