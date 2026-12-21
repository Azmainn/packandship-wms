/** The six fixed roles (spec 0005). One per user; no custom roles. */
export const ROLES = [
  "admin",
  "finance",
  "supervisor",
  "operator",
  "client_admin",
  "client_viewer",
] as const;

export type Role = (typeof ROLES)[number];
export type RoleKind = "staff" | "warehouse" | "client";

const ROLE_INFO: Record<Role, { kind: RoleKind; mfaRequired: boolean }> = {
  admin: { kind: "staff", mfaRequired: true },
  finance: { kind: "staff", mfaRequired: true },
  supervisor: { kind: "warehouse", mfaRequired: false },
  operator: { kind: "warehouse", mfaRequired: false },
  client_admin: { kind: "client", mfaRequired: true },
  client_viewer: { kind: "client", mfaRequired: false },
};

export const isRole = (value: unknown): value is Role =>
  typeof value === "string" && (ROLES as readonly string[]).includes(value);

export const roleKind = (role: Role): RoleKind => ROLE_INFO[role].kind;

/** Two factor is required for anyone with money, margin or user powers (spec 0004 AC-4). */
export const mfaRequired = (role: Role): boolean => ROLE_INFO[role].mfaRequired;

/** Staff session rules (12 hours) apply to every role that isn't a client role. */
export const isStaff = (role: Role): boolean => roleKind(role) !== "client";

export const CLIENT_ROLES: readonly Role[] = ROLES.filter((r) => roleKind(r) === "client");
