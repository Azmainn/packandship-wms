import type { Action, Role } from "@pns/domain";

/**
 * The one nav table (spec 0008, "Nav table, routes and role matrix"). An item shows
 * when the role holds any of its actions. The order never changes. Hiding is only for
 * comfort: the API decides again on every call (spec 0005).
 */
export const NAV = [
  { key: "overview", label: "Overview", href: "/", actions: ["me.read"], phase: null },
  {
    key: "orders",
    label: "Orders",
    href: "/orders",
    actions: ["orders.read"],
    phase: "Phase 1: OMS core",
  },
  {
    key: "dispatch",
    label: "Dispatch",
    href: "/dispatch",
    actions: ["dispatch.work"],
    phase: "Phase 3: Warehouse",
  },
  {
    key: "inventory",
    label: "Inventory",
    href: "/inventory",
    actions: ["stock.read"],
    phase: "Phase 1: OMS core",
  },
  {
    key: "warehouse",
    label: "Warehouse",
    href: "/warehouse",
    actions: ["stock.work"],
    phase: "Phase 3: Warehouse",
  },
  {
    key: "shipments",
    label: "Shipments",
    href: "/shipments",
    actions: ["labels.buy"],
    phase: "Phase 2: Shipping MVP",
  },
  {
    key: "returns",
    label: "Returns",
    href: "/returns",
    actions: ["returns.work", "returns.request"],
    phase: "Phase 3: Warehouse",
  },
  {
    key: "stores",
    label: "Store management",
    href: "/stores",
    actions: ["clients.manage"],
    phase: null,
  },
  { key: "users", label: "User management", href: "/users", actions: ["users.read"], phase: null },
  {
    key: "billing",
    label: "Billing",
    href: "/billing",
    actions: ["billing.read"],
    phase: "Phase 2: Shipping MVP",
  },
  {
    key: "reports",
    label: "Reports",
    href: "/reports",
    actions: ["reports.read"],
    phase: "Phase 4: SKU batches and billing",
  },
  { key: "settings", label: "Settings", href: "/settings", actions: ["me.read"], phase: null },
] as const satisfies readonly {
  key: string;
  label: string;
  href: string;
  actions: readonly Action[];
  /** The phase that ships the first screen; null when the screen is built. */
  phase: string | null;
}[];

export type NavItem = (typeof NAV)[number];
export type NavKey = NavItem["key"];

export const navItem = (key: NavKey): NavItem => NAV.find((i) => i.key === key)!;

/** True when a role holding `permissions` may use the item. */
export const navAllowed = (item: NavItem, permissions: readonly string[]): boolean =>
  item.actions.some((a) => permissions.includes(a));

/** The items a role sees, in the fixed order. */
export const navFor = (permissions: readonly string[]): NavItem[] =>
  NAV.filter((i) => navAllowed(i, permissions));

/** The active item: the longest route that prefixes the path; Overview only on `/`. */
export function activeNav(pathname: string, items: readonly NavItem[]): NavKey | null {
  let best: NavItem | null = null;
  for (const i of items) {
    const hit =
      i.href === "/" ? pathname === "/" : pathname === i.href || pathname.startsWith(`${i.href}/`);
    if (hit && (!best || i.href.length > best.href.length)) best = i;
  }
  return best?.key ?? null;
}

/** "This screen is not built yet. It arrives in Phase N: <name>." */
export const placeholderText = (phase: string) =>
  `This screen is not built yet. It arrives in ${phase}.`;

/** Display only: never used to decide access. An unknown role is shown as is. */
const ROLE_LABELS: Record<Role, string> = {
  admin: "Admin",
  finance: "Finance",
  supervisor: "Supervisor",
  operator: "Operator",
  client_admin: "Client admin",
  client_viewer: "Client viewer",
};
export const roleLabel = (role: string): string =>
  (ROLE_LABELS as Partial<Record<string, string>>)[role] ?? role;
