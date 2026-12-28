import { roleKind, type Role } from "./roles";

export interface ScopeGrant {
  clientIds: readonly string[];
  warehouseIds: readonly string[];
}

export type ScopeField = keyof ScopeGrant;

/**
 * The field that keeps role and scopes from agreeing, or null (spec 0005 AC-12): admin and
 * finance hold none, warehouse roles one or more warehouses and no clients, client roles one
 * or more clients and no warehouses.
 */
export function scopeFieldToFix(
  role: Role,
  { clientIds, warehouseIds }: ScopeGrant,
): ScopeField | null {
  const kind = roleKind(role);
  if (kind !== "client" && clientIds.length > 0) return "clientIds";
  if (kind !== "warehouse" && warehouseIds.length > 0) return "warehouseIds";
  if (kind === "client" && clientIds.length === 0) return "clientIds";
  if (kind === "warehouse" && warehouseIds.length === 0) return "warehouseIds";
  return null;
}

export const scopesFitRole = (role: Role, grant: ScopeGrant): boolean =>
  scopeFieldToFix(role, grant) === null;
