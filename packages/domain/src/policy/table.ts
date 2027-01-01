import type { Role } from "./roles";

/**
 * Every action in the product and the roles allowed to do it (spec 0005). Client
 * roles act only inside their own clients and warehouse roles inside their
 * warehouses' clients (row level security). Changing a row is a two key change.
 */
export const PERMISSIONS = {
  "me.read": ["admin", "finance", "supervisor", "operator", "client_admin", "client_viewer"],
  "users.read": ["admin", "client_admin"],
  // A client admin may only deactivate and reactivate, in their own clients (spec 0024).
  "users.manage": ["admin", "client_admin"],
  "users.reset_two_factor": ["admin"],
  "audit.read": ["admin"],
  "invites.read": ["admin", "client_admin"],
  "invites.manage": ["admin", "client_admin"],
  "clients.read": ["admin", "finance", "supervisor", "operator", "client_admin", "client_viewer"],
  "clients.manage": ["admin"],
  // "Sync orders" and its "Last synced" (spec 0026 AC-13).
  "stores.sync": ["admin", "supervisor"],
  // "Needs attention": what went wrong between a store and us (spec 0026 AC-15).
  "exceptions.read": ["admin", "supervisor"],
  "catalog.manage": ["admin", "supervisor"],
  "orders.read": ["admin", "finance", "supervisor", "operator", "client_admin", "client_viewer"],
  "orders.create": ["admin", "supervisor", "client_admin"],
  "orders.edit": ["admin", "supervisor", "client_admin"],
  // Whoever sees a problem stops the order; ending the stop is a supervisor's (spec 0023).
  "orders.hold": ["admin", "supervisor", "operator"],
  "orders.release": ["admin", "supervisor"],
  "orders.cancel": ["admin", "supervisor"],
  // Only a client asks; staff cancel, or put the order on hold (ADR 0006 item 2).
  "orders.request_cancel": ["client_admin"],
  "orders.notes": ["admin", "finance", "supervisor", "operator", "client_admin"],
  "labels.buy": ["admin", "supervisor", "operator"],
  "labels.void": ["admin", "supervisor"],
  "batches.manage": ["admin", "supervisor"],
  "dispatch.work": ["admin", "supervisor", "operator"],
  "stock.read": ["admin", "finance", "supervisor", "operator", "client_admin", "client_viewer"],
  "stock.work": ["admin", "supervisor", "operator"],
  "stock.approve": ["admin", "supervisor"],
  "returns.work": ["admin", "supervisor", "operator"],
  "returns.request": ["admin", "supervisor", "client_admin"],
  "markup.manage": ["admin", "finance"],
  "billing.read": ["admin", "finance", "client_admin", "client_viewer"],
  "wallet.top_up": ["admin", "finance", "client_admin"],
  "billing.manage": ["admin", "finance"],
  "reports.read": ["admin", "finance", "supervisor", "client_admin", "client_viewer"],
} as const satisfies Record<string, readonly Role[]>;

export type Action = keyof typeof PERMISSIONS;

export const ACTIONS = Object.keys(PERMISSIONS) as Action[];

export const isAction = (value: unknown): value is Action =>
  typeof value === "string" && Object.hasOwn(PERMISSIONS, value);

/** Deny by default: unknown roles, unknown actions and empty lists are all false. */
export function can(role: unknown, action: unknown): boolean {
  if (!isAction(action) || typeof role !== "string") return false;
  return (PERMISSIONS[action] as readonly string[]).includes(role);
}

/** Every action the role may do, in table order (for `GET /me`). */
export const permissionsFor = (role: Role): Action[] => ACTIONS.filter((a) => can(role, a));
