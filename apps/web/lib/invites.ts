import { type Role, roleKind } from "@pns/domain/browser";
import { recordIdParam } from "./drawer-param";

/** Query key of the invites list: the form refreshes it after a send. */
export const invitesKey = ["invites"] as const;

/** The "Invite user" link from the drawer (AC-9): this client and the role Client admin. */
export function inviteLink(clientId: string): string {
  const q = new URLSearchParams({ clientId, role: "client_admin" });
  return `/users/invites?${q.toString()}`;
}

/**
 * What the invite form opens with when it came from a client's drawer (AC-9): the
 * `clientId` and `role` params, kept only when the client is in the caller's invite
 * options AND the role is one the form offers. Otherwise null: the form opens as
 * usual. Only a prefill; the server checks the invite again.
 */
export function invitePrefill(
  params: { clientId: string | null; role: string | null },
  allowed: { roles: readonly Role[]; clientIds: readonly string[] },
): { role: Role; clientId: string } | null {
  const clientId = recordIdParam(params.clientId);
  const role = allowed.roles.find((r) => r === params.role);
  if (!clientId || !role || roleKind(role) !== "client") return null;
  const match = allowed.clientIds.find((id) => id.toLowerCase() === clientId);
  return match ? { role, clientId: match } : null;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * The invite form's role and ticks: the person's own choice where they made one (null
 * until then), else the URL's prefill, else the default role with nothing ticked.
 */
export function inviteSelection(
  choice: { role: Role | null; picked: ReadonlySet<string> | null },
  prefill: { role: Role; clientId: string } | null,
  defaultRole: Role,
): { role: Role; picked: ReadonlySet<string> } {
  return {
    role: choice.role ?? prefill?.role ?? defaultRole,
    picked: choice.picked ?? (prefill && choice.role === null ? new Set([prefill.clientId]) : NONE),
  };
}

/** The ticks after a role change: kept between two client roles (same list), else cleared. */
export function picksAfterRole(
  from: Role,
  to: Role,
  picked: ReadonlySet<string>,
): ReadonlySet<string> {
  return roleKind(from) === "client" && roleKind(to) === "client" ? picked : NONE;
}
