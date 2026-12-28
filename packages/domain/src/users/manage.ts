import {
  can,
  isStaff,
  type Role,
  type ScopeField,
  type ScopeGrant,
  scopeFieldToFix,
} from "../policy";

/**
 * Who may deactivate, reactivate or change whom (spec 0024). The caller loads the people
 * under a lock and asks here; every rule is in `refuseUserCommand` and nowhere else.
 */
export type UserCommand =
  | { type: "deactivate" }
  | { type: "reactivate" }
  | { type: "change"; role: Role; grant: ScopeGrant };

export interface UserManager {
  id: string;
  role: Role;
  /** `all`, or the clients in scope: the caller's own that aren't archived. */
  clientIds: "all" | readonly string[];
  /** The caller's own clients that are archived. Alone they reach nobody. */
  archivedClientIds: readonly string[];
}

export interface ManagedUser extends ScopeGrant {
  id: string;
  role: Role;
  status: "invited" | "active" | "disabled" | "archived";
}

export type UserRefusal =
  | {
      code:
        | "NOT_ALLOWED"
        | "NOT_FOUND"
        | "CANNOT_CHANGE_SELF"
        | "USER_NOT_ACTIVE"
        | "USER_NOT_DISABLED"
        | "LAST_ADMIN"
        | "ROLE_KIND_CHANGE";
    }
  | { code: "SCOPE_INVALID"; field: ScopeField };

/** Only our own staff change a role or access: a client admin can't, also not in their clients. */
export const mayChangeUsers = (role: Role): boolean => can(role, "users.manage") && isStaff(role);

/**
 * The rule of the user list: someone limited to some clients reaches a client user with no
 * warehouse, at least one client in scope, and no client that isn't the caller's own.
 */
function reaches(actor: UserManager, target: ManagedUser): boolean {
  const { clientIds: mine, archivedClientIds } = actor;
  if (mine === "all") return true;
  return (
    !isStaff(target.role) &&
    target.warehouseIds.length === 0 &&
    target.clientIds.some((id) => mine.includes(id)) &&
    target.clientIds.every((id) => mine.includes(id) || archivedClientIds.includes(id))
  );
}

/**
 * Why the command is refused, or null. `activeAdmins` counts the org's active admins, the
 * target included. Out of reach and missing are the same `NOT_FOUND`, asked before anything
 * that would tell them apart.
 */
export function refuseUserCommand(
  command: UserCommand,
  actor: UserManager,
  target: ManagedUser | undefined,
  activeAdmins: number,
): UserRefusal | null {
  if (!can(actor.role, "users.manage")) return { code: "NOT_ALLOWED" };
  if (command.type === "change" && !mayChangeUsers(actor.role)) return { code: "NOT_ALLOWED" };
  if (!target || target.status === "archived" || !reaches(actor, target))
    return { code: "NOT_FOUND" };
  if (target.id === actor.id) return { code: "CANNOT_CHANGE_SELF" };
  if (target.status === "invited") return { code: "USER_NOT_ACTIVE" };
  if (command.type === "deactivate" && target.status !== "active")
    return { code: "USER_NOT_ACTIVE" };
  if (command.type === "reactivate" && target.status !== "disabled")
    return { code: "USER_NOT_DISABLED" };
  if (command.type === "change") {
    if (isStaff(command.role) !== isStaff(target.role)) return { code: "ROLE_KIND_CHANGE" };
    const field = scopeFieldToFix(command.role, command.grant);
    if (field) return { code: "SCOPE_INVALID", field };
  }
  const losesAdmin =
    target.role === "admin" &&
    target.status === "active" &&
    (command.type === "deactivate" || (command.type === "change" && command.role !== "admin"));
  if (losesAdmin && activeAdmins <= 1) return { code: "LAST_ADMIN" };
  return null;
}
