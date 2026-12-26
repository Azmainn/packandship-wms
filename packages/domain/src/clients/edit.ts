import { z } from "zod";
import { CLIENT_NAME_MAX } from "./code";
import { line, lineOrEmpty } from "./text";

/**
 * The two letter codes a return address may use: the states, the district, the territories
 * and freely associated states, and the military codes. The same codes as the ship to
 * check (`orders/address.ts`); a test holds the two together.
 */
export const US_REGIONS: readonly string[] = (
  "AA AE AK AL AP AR AS AZ CA CO CT DC DE FL FM GA GU HI IA ID IL IN KS KY LA MA MD ME MH MI MN " +
  "MO MP MS MT NC ND NE NH NJ NM NV NY OH OK OR PA PR PW RI SC SD TN TX UT VA VI VT WA WI WV WY"
).split(" ");

/** Longest text each field takes; the form uses the same numbers. */
export const RETURN_ADDRESS_MAX = {
  name: 100,
  company: 100,
  address1: 100,
  address2: 100,
  city: 60,
  postalCode: 10,
  phone: 20,
} as const;

/** Where returns of a client go, as stored in `clients.return_address`. */
export interface ReturnAddress {
  name: string;
  company?: string;
  address1: string;
  address2?: string;
  city: string;
  region: string;
  postalCode: string;
  country: "US";
  phone?: string;
}

/**
 * A return address as sent (spec 0015 AC-2). Format checks only. An optional field sent
 * empty is left out of the result, and the country is always US.
 */
const returnAddressSchema = z
  .strictObject({
    name: line(RETURN_ADDRESS_MAX.name),
    company: lineOrEmpty(RETURN_ADDRESS_MAX.company).optional(),
    address1: line(RETURN_ADDRESS_MAX.address1),
    address2: lineOrEmpty(RETURN_ADDRESS_MAX.address2).optional(),
    city: line(RETURN_ADDRESS_MAX.city),
    region: z
      .string()
      .trim()
      .refine((code) => US_REGIONS.includes(code), "Use a two letter US code"),
    postalCode: z
      .string()
      .trim()
      .regex(/^\d{5}(-\d{4})?$/),
    country: z.literal("US").optional(),
    phone: z
      .string()
      .trim()
      .regex(/^([\d +().-]{7,20})?$/)
      .optional(),
  })
  .transform((a): ReturnAddress => ({
    name: a.name,
    ...(a.company ? { company: a.company } : {}),
    address1: a.address1,
    ...(a.address2 ? { address2: a.address2 } : {}),
    city: a.city,
    region: a.region,
    postalCode: a.postalCode,
    country: "US",
    ...(a.phone ? { phone: a.phone } : {}),
  }));

const FIELDS = [
  "name",
  "company",
  "address1",
  "address2",
  "city",
  "region",
  "postalCode",
  "country",
  "phone",
] as const satisfies readonly (keyof ReturnAddress)[];

/** Equal field by field: the database does not keep the order of an object's keys. */
export function sameReturnAddress(a: ReturnAddress | null, b: ReturnAddress | null): boolean {
  if (a === null || b === null) return a === b;
  return FIELDS.every((field) => a[field] === b[field]);
}

/**
 * `PATCH /api/v1/clients/:id` body (spec 0015 AC-1): only the fields to change, at least
 * one. Strict: a code, a status, a warehouse or an org is refused. A new address comes with
 * `previousReturnAddress`, the one the person started from, so that it never silently
 * replaces an address someone else saved in the meantime.
 */
export const clientEditInputSchema = z
  .strictObject({
    name: line(CLIENT_NAME_MAX),
    returnAddress: returnAddressSchema.nullable(),
    previousReturnAddress: returnAddressSchema.nullable(),
    shippingOnly: z.boolean(),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, "Send at least one field")
  .refine(
    (body) => (body.returnAddress === undefined) === (body.previousReturnAddress === undefined),
    { message: "Send both addresses or neither", path: ["previousReturnAddress"] },
  );
export type ClientEditInput = z.output<typeof clientEditInputSchema>;
