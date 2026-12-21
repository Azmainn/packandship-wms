import type { Role } from "./roles";

export type MoneyVisibility = "full" | "client_price" | "none";
export type CustomerVisibility = "full" | "masked";
export interface Visibility {
  money: MoneyVisibility;
  customer: CustomerVisibility;
}

const VISIBILITY: Record<Role, Visibility> = {
  admin: { money: "full", customer: "full" },
  finance: { money: "full", customer: "masked" },
  supervisor: { money: "none", customer: "full" },
  operator: { money: "none", customer: "full" },
  client_admin: { money: "client_price", customer: "full" },
  client_viewer: { money: "client_price", customer: "full" },
};

export const visibilityFor = (role: Role): Visibility => VISIBILITY[role];

/** Anything with a `parse` that strips unknown keys, such as a Zod object schema. */
export interface OutputSchema<T> {
  parse(value: unknown): T;
}

/**
 * Shapes a money carrying value for the caller's audience (AC-5). Each audience has
 * its own schema, so a field is sent only when that audience's schema lists it.
 */
export function project<Full, Client, None>(
  role: Role,
  value: Full,
  schemas: {
    full: OutputSchema<Full>;
    client_price: OutputSchema<Client>;
    none: OutputSchema<None>;
  },
): Full | Client | None {
  return schemas[visibilityFor(role).money].parse(value);
}
