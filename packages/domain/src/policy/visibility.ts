import type { Role } from "./roles";

/**
 * What a caller may see of a price (ADR 0007 item 8, spec 0029 AC-11). `platform`: everything.
 * `three_pl`: what the 3PL pays and earns, never the carrier cost or the platform's markup.
 * No role holds `platform` yet; spec 0032 adds the grant that does.
 */
type MoneyVisibility = "platform" | "three_pl" | "client_price";
type CustomerVisibility = "full" | "masked";
export interface Visibility {
  money: MoneyVisibility;
  customer: CustomerVisibility;
}

const VISIBILITY: Record<Role, Visibility> = {
  admin: { money: "three_pl", customer: "full" },
  finance: { money: "three_pl", customer: "masked" },
  supervisor: { money: "client_price", customer: "full" },
  operator: { money: "client_price", customer: "full" },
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
export function project<Platform, ThreePl, Client>(
  role: Role,
  value: Platform,
  schemas: {
    platform: OutputSchema<Platform>;
    three_pl: OutputSchema<ThreePl>;
    client_price: OutputSchema<Client>;
  },
): Platform | ThreePl | Client {
  return schemas[visibilityFor(role).money].parse(value);
}
