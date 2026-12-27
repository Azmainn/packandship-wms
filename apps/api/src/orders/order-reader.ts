import { Injectable, Logger } from "@nestjs/common";
import {
  type DataProtection,
  DataProtectionError,
  decryptShipTo,
  type OrderNote,
  schema as s,
  type Tx,
} from "@pns/db";
import { maskShipTo, type Role, roleKind, visibilityFor } from "@pns/domain";
import type { OrderActor } from "@pns/shared";
import { eq } from "drizzle-orm";
import type { RequestAuth } from "../auth/request-auth";
import { reportToSentry } from "../observability/sentry";

/** What the list and the drawer share: how an order reads for the person who asks. */
export const audienceOf = (role: Role) => (roleKind(role) === "client" ? "client" : "staff");

/**
 * Names the people of an order for one reader (spec 0018 AC-18): a client never gets a staff
 * member's name, only the organization's. Reads that name once, when it is needed.
 */
export async function actorsFor(tx: Tx, reader: RequestAuth) {
  let organization: string | null = null;
  if (audienceOf(reader.role) === "client") {
    const [org] = await tx
      .select({ name: s.organizations.name })
      .from(s.organizations)
      .where(eq(s.organizations.id, reader.scope.orgId));
    if (!org) throw new Error("the caller's organization is not readable");
    organization = org.name;
  }
  return (kind: OrderNote["authorKind"], name: string | null): OrderActor => {
    if (kind === "system") return { kind, name: null };
    if (kind === "staff" && organization !== null) {
      return { kind: "organization", name: organization };
    }
    return { kind, name };
  };
}

type ErrorCode = DataProtectionError["code"];

/** An address nobody can read. No part of it that could still be read: half of one misleads. */
const UNREADABLE = {
  name: null,
  company: null,
  address1: null,
  address2: null,
  city: null,
  region: null,
  postalCode: null,
  phone: null,
  email: null,
} as const;

/** An order's address as this role may see it. Throws `DataProtectionError` on a damaged one. */
export function readShipTo(dp: DataProtection, row: StoredShipTo, role: Role) {
  const full = decryptShipTo(dp, { orgId: row.orgId, orderId: row.id }, row);
  const seen = visibilityFor(role).customer === "masked" ? maskShipTo(full) : full;
  return {
    name: seen.name ?? null,
    company: seen.company ?? null,
    address1: seen.address1 ?? null,
    address2: seen.address2 ?? null,
    city: seen.city ?? null,
    region: seen.region ?? null,
    postalCode: seen.postalCode ?? null,
    phone: seen.phone ?? null,
    email: seen.email ?? null,
    country: row.shipToCountry,
    unreadable: false,
  };
}
type StoredShipTo = { id: string; orgId: string } & Parameters<typeof decryptShipTo>[2];

const FIELDS = [
  "shipToNameEnc",
  "shipToCompanyEnc",
  "shipToAddress1Enc",
  "shipToAddress2Enc",
  "shipToCityEnc",
  "shipToRegionEnc",
  "shipToPostalCodeEnc",
  "shipToEmailEnc",
  "shipToPhoneEnc",
] as const;

/**
 * Whether a wrong key is why an address can't be read, from this one order. Damage hits a
 * field; a wrong key under the right id hits them all. So: two fields or more, and none of them
 * decrypts.
 */
function noFieldReads(dp: DataProtection, row: StoredShipTo): boolean {
  const stored = FIELDS.filter((field) => row[field] !== null);
  const owner = { orgId: row.orgId, orderId: row.id };
  const alone = Object.fromEntries(FIELDS.map((field) => [field, null])) as Record<
    (typeof FIELDS)[number],
    null
  >;
  const reads = (field: (typeof FIELDS)[number]) => {
    try {
      const { shipToCountry } = row;
      decryptShipTo(dp, owner, { ...alone, shipToCountry, [field]: row[field] });
      return true;
    } catch (error) {
      if (error instanceof DataProtectionError) return false;
      throw error;
    }
  };
  return stored.length > 1 && !stored.some(reads);
}

/** The address, or a marked one and what to tell `UnreadableReports`. */
export function tryShipTo(dp: DataProtection, row: StoredShipTo, role: Role) {
  try {
    return { shipTo: readShipTo(dp, row, role), trouble: null };
  } catch (error) {
    if (!(error instanceof DataProtectionError)) throw error;
    const trouble: Unreadable = { id: row.id, code: error.code, keys: noFieldReads(dp, row) };
    return {
      shipTo: { ...UNREADABLE, country: row.shipToCountry, unreadable: true },
      trouble,
    };
  }
}

const idsOf = (what: "address" | "note", { id, orderId }: Unreadable) =>
  what === "address" ? { orderId: id } : { noteId: id, ...(orderId ? { orderId } : {}) };

export interface Unreadable {
  id: string;
  /** The order of a note; an address has its order's id already. */
  orderId?: string;
  code: ErrorCode;
  /** The record itself says that the key is wrong. */
  keys?: boolean;
}

/**
 * Tells the log and Sentry about what is stored and can't be read: ids, a count and codes,
 * never a part of an address or a note, of a key, or a key id.
 */
@Injectable()
export class UnreadableReports {
  readonly #log = new Logger("Orders");
  /** Notes already sent to Sentry by this process. */
  readonly #reported = new Set<string>();

  /**
   * Called once per request, with everything of it that could not be read: one log line and at
   * most one message to Sentry. A key that is gone or wrong, or more than one record at once,
   * points to the data keys, and has a message of its own, so it is not lost among damaged
   * rows (`docs/runbooks/staging-free.md`).
   */
  report(
    { addresses = [], notes = [] }: { addresses?: Unreadable[]; notes?: Unreadable[] },
    /** Off when the request fails: its error goes to Sentry by itself. */
    { sentry = true } = {},
  ): string {
    const all = [...addresses, ...notes];
    const count = all.length;
    if (count === 0) return "";
    const code = [...new Set(all.map((o) => o.code))].join(", ");
    const plain = (list: Unreadable[]) =>
      list.map(({ id, code, orderId }) => ({ id, code, ...(orderId ? { orderId } : {}) }));
    const what = addresses.length > 0 ? "address" : "note";
    this.#log.error({
      event: `order.${what}_unreadable`,
      count,
      ...(addresses.length > 0 ? { orders: plain(addresses) } : {}),
      ...(notes.length > 0 ? { notes: plain(notes) } : {}),
    });
    // Every open drawer reads a note again; Sentry has heard of it.
    const news = addresses.length > 0 || notes.some((note) => !this.#reported.has(note.id));
    if (sentry && news) {
      if (this.#reported.size > 10_000) this.#reported.clear();
      for (const { id } of notes) this.#reported.add(id);
      const keys = count > 1 || all.some((o) => o.keys || o.code === "UNKNOWN_KEY_ID");
      reportToSentry(`order.${what}_${keys ? "keys" : "unreadable"}`, {
        count,
        code,
        ...(count === 1 ? idsOf(what, all[0]!) : {}),
      });
    }
    return code;
  }
}
