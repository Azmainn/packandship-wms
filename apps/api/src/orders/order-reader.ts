import { Injectable, Logger } from "@nestjs/common";
import {
  type DataProtection,
  type DataProtectionError,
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

/** An order's address as this role may see it. Throws `DataProtectionError` on a damaged one. */
export function readShipTo(
  dp: DataProtection,
  row: { id: string; orgId: string } & Parameters<typeof decryptShipTo>[2],
  role: Role,
) {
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
    country: row.shipToCountry,
    phone: seen.phone ?? null,
    email: seen.email ?? null,
  };
}

/**
 * Tells the log and Sentry about what is stored and can't be read: ids and a code, never a
 * part of an address or a note, of a key, or a key id.
 */
@Injectable()
export class UnreadableReports {
  readonly #log = new Logger("Orders");
  /** Notes already sent to Sentry by this process. */
  readonly #reported = new Set<string>();

  /**
   * Once per request. A key that is gone, or more than one row at once, points to the data
   * keys, and has a message of its own in Sentry, so it is not lost among damaged rows.
   */
  addresses(
    orders: readonly { id: string; code: DataProtectionError["code"] }[],
    /** Off when the request fails: its error goes to Sentry by itself. */
    { sentry = true } = {},
  ): string {
    const count = orders.length;
    const code = [...new Set(orders.map((o) => o.code))].join(", ");
    const keys = count > 1 || orders.some((o) => o.code === "UNKNOWN_KEY_ID");
    this.#log.error({ event: "order.address_unreadable", count, orders });
    if (sentry) {
      reportToSentry(keys ? "order.address_keys" : "order.address_unreadable", { count, code });
    }
    return code;
  }

  /**
   * One log line for each read of a note that did not decrypt (AC-10). Sentry hears of a note
   * once per process: after a lost key every open drawer would send it again.
   */
  note(orderId: string, noteId: string): void {
    this.#log.error({ event: "order.note_unreadable", noteId, orderId });
    if (this.#reported.has(noteId)) return;
    if (this.#reported.size >= 10_000) this.#reported.clear();
    this.#reported.add(noteId);
    reportToSentry("order.note_unreadable", { noteId, orderId });
  }
}
