import { roleKind, type Role } from "./roles";

export interface ScopeGrant {
  clientIds: readonly string[];
  warehouseIds: readonly string[];
}

/**
 * Role and scopes agree (spec 0005 AC-12): admin and finance hold none, warehouse
 * roles one or more warehouses and no clients, client roles one or more clients and
 * no warehouses.
 */
export function scopesFitRole(role: Role, { clientIds, warehouseIds }: ScopeGrant): boolean {
  switch (roleKind(role)) {
    case "staff":
      return clientIds.length === 0 && warehouseIds.length === 0;
    case "warehouse":
      return clientIds.length === 0 && warehouseIds.length > 0;
    case "client":
      return clientIds.length > 0 && warehouseIds.length === 0;
  }
}
