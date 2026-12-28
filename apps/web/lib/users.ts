import { type Role, roleKind, ROLES } from "@pns/domain/browser";
import type { InviteOptions, User, UserChangeInput } from "@pns/shared/users";

/** What the row menu of the Users page offers (spec 0024 AC-10). The server decides again. */
export type UserAction = "edit" | "deactivate" | "reactivate";

/** Who is looking: their id, and whether they may manage users and change a role or access. */
export interface UserManager {
  id: string;
  canManage: boolean;
  canEdit: boolean;
}

/** Nothing for yourself, an invited person (their invite is on the Invites tab) or an archived one. */
export function userActions(user: User, me: UserManager): UserAction[] {
  if (!me.canManage || user.id === me.id) return [];
  if (user.status !== "active" && user.status !== "disabled") return [];
  // Without the access there is nothing to start from, and a save would take all of it away.
  const edit = me.canEdit && user.clientIds !== undefined && user.warehouseIds !== undefined;
  return [
    ...(edit ? (["edit"] as const) : []),
    user.status === "active" ? "deactivate" : "reactivate",
  ];
}

/** The word on the page; the API's `disabled` is what its button calls "Deactivate". */
export const userStatusLabel = (status: User["status"]): string =>
  status === "disabled" ? "deactivated" : status;

const isClientRole = (role: Role) => roleKind(role) === "client";

/** The roles a person may move to: staff stay staff and client users stay client users. */
export const rolesFor = (role: Role): Role[] =>
  ROLES.filter((r) => isClientRole(r) === isClientRole(role));

/** How many clients `GET /invites/options` names at most. */
const OPTIONS_MAX = 500;

/**
 * The person's clients that the choices don't name. That means archived, so a save leaves
 * them out; unless the list of choices is full, when they are kept as they are and the server
 * says if one of them is archived.
 */
export function unlistedClients(
  user: Pick<User, "clientIds">,
  options: InviteOptions,
): { archived: string[]; kept: string[] } {
  const listed = new Set(options.clients.map((c) => c.id));
  const unlisted = (user.clientIds ?? []).filter((id) => !listed.has(id));
  return options.clients.length >= OPTIONS_MAX
    ? { archived: [], kept: unlisted }
    : { archived: unlisted, kept: [] };
}

/** The clients or warehouses ticked when the dialog opens. */
export const currentPicks = (user: User): ReadonlySet<string> =>
  new Set([...(user.clientIds ?? []), ...(user.warehouseIds ?? [])]);

/** The whole new access of a save, or what to choose first. */
export function readUserChange(
  user: User,
  role: Role,
  picked: ReadonlySet<string>,
  options: InviteOptions,
): { ok: true; body: UserChangeInput; changed: boolean } | { ok: false; error: string } {
  const kind = roleKind(role);
  const ticked = (list: { id: string }[]) => list.map((c) => c.id).filter((id) => picked.has(id));
  const clientIds =
    kind === "client" ? [...ticked(options.clients), ...unlistedClients(user, options).kept] : [];
  const warehouseIds = kind === "warehouse" ? ticked(options.warehouses) : [];
  if (kind === "client" && clientIds.length === 0)
    return { ok: false, error: "Choose at least one client." };
  if (kind === "warehouse" && warehouseIds.length === 0)
    return { ok: false, error: "Choose at least one warehouse." };
  const before = currentPicks(user);
  const after = [...clientIds, ...warehouseIds];
  const changed =
    role !== user.role || after.length !== before.size || after.some((id) => !before.has(id));
  return { ok: true, body: { role, clientIds, warehouseIds }, changed };
}
