import { createHash, randomUUID } from "node:crypto";
import { checkAddress, isDirectOrderSource, normalizeShipTo, type OrderSource } from "@pns/domain";
import { and, eq, sql } from "drizzle-orm";
import type { DataProtection } from "../protection";
import { clients, orderLines, orders, orgCounters, stores, warehouses } from "../schema";
import { encryptShipTo, type ShipTo } from "../ship-to";
import type { Tx } from "../database";

const ORDER_NUMBER_PREFIX = "PS-";

/**
 * Next order number for an org, e.g. `PS-000123` (spec 0002, AC-7). The upsert takes a
 * row lock, so concurrent callers queue and get distinct numbers; a rolled back
 * transaction gives its number back, so numbers stay gap free. Works when the counter
 * row doesn't exist yet.
 */
export async function nextOrderNumber(tx: Tx, orgId: string): Promise<string> {
  const [row] = await tx
    .insert(orgCounters)
    .values({ orgId, name: "order_number", value: 1 })
    .onConflictDoUpdate({
      target: [orgCounters.orgId, orgCounters.name],
      set: { value: sql`${orgCounters.value} + 1` },
    })
    .returning({ value: orgCounters.value });
  if (!row) throw new Error("order number counter returned no row");
  return `${ORDER_NUMBER_PREFIX}${String(row.value).padStart(6, "0")}`;
}

/**
 * Stable `source_id` for a CSV row (AC-11): the client's own order id when the file has
 * one, else a hash of the store and the row's normalized content. Re-importing the same
 * file gives the same ids, so the `(store_id, source_id)` key catches repeats.
 */
export function csvSourceId(
  storeId: string,
  row: { orderId?: string | null; content: Readonly<Record<string, string>> },
): string {
  const own = row.orderId?.trim();
  if (own) return `csv:${own}`;
  const canonical = Object.keys(row.content)
    .sort()
    .map((k) => [k.trim().toLowerCase(), (row.content[k] ?? "").trim()]);
  const digest = createHash("sha256")
    .update(JSON.stringify([storeId.toLowerCase(), canonical]))
    .digest("hex");
  return `csv:sha256:${digest}`;
}

/** `source_id` for a manual order: the create command's required idempotency key. */
export function manualSourceId(idempotencyKey: string): string {
  const key = idempotencyKey.trim();
  if (!key) throw new Error("a manual order needs an idempotency key");
  return `manual:${key}`;
}

interface NewOrderLine {
  title: string;
  quantity: number;
  skuId?: string | null | undefined;
  externalSku?: string | null | undefined;
  sourceLineId?: string | null | undefined;
  externalVariantId?: string | null | undefined;
}

interface NewOrder {
  storeId: string;
  source: OrderSource;
  sourceId: string;
  /** The store's own order number, e.g. `#1001`: every source but the direct ones, which get `PS-…`. */
  number?: string | undefined;
  placedAt: Date;
  shipTo: ShipTo;
  lines: readonly NewOrderLine[];
  channelPaid?: boolean;
  channelPaymentStatus?: string | undefined;
  channelHold?: boolean;
  channelUpdatedAt?: Date | undefined;
  servicePromise?: string | undefined;
  tags?: string[];
}

export type OrderRow = typeof orders.$inferSelect;

/** The tenant an order belongs to. Read from the store, never from the caller (rule 9). */
interface OrderOwner {
  orgId: string;
  clientId: string;
  warehouseId: string;
  /** The country the warehouse ships in (spec 0022 AC-1). */
  warehouseCountry: string;
}

/**
 * The order already stored for `(store_id, source_id)`, if any. First takes a per key
 * advisory lock, so of two imports of one order the second waits and finds the first's row.
 * The key is text, so the store id goes in as small letters: a UUID may come in either case.
 */
export async function findOrderOnce(
  tx: Tx,
  { storeId, sourceId }: { storeId: string; sourceId: string },
): Promise<OrderRow | undefined> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`${storeId.toLowerCase()}|${sourceId}`}, 0))`,
  );
  const [existing] = await tx
    .select()
    .from(orders)
    .where(and(eq(orders.storeId, storeId), eq(orders.sourceId, sourceId)));
  return existing;
}

/**
 * A keyed hash of the address a sales channel sent, normalized as we store it (spec 0022). It
 * tells whether the store's own address changed since, also after ours was corrected here, so
 * it is made from what the store sent and never from the stored fields. Every caller passes the
 * whole address as the store sends it: name, company, both street lines, city, region, postal
 * code, country and phone, since a field left out by one of them reads as a change. An email is
 * the customer's contact and no part of it, so it changes nothing. A new rule here or in
 * `normalizeShipTo` needs a new number in front, to tell an old hash from a changed address.
 */
export function channelAddressHash(dp: DataProtection, orgId: string, sent: ShipTo): string {
  const to = normalizeShipTo({ ...sent, country: sent.country ?? "US" });
  const parts = [
    to.name,
    to.company,
    to.address1,
    to.address2,
    to.city,
    to.region,
    to.postalCode,
    to.country,
    to.phone,
  ];
  // Never null: the text of a list is not empty.
  return `v1:${dp.blindIndex(orgId, "channel_address", JSON.stringify(parts))!}`;
}

/** Inserts the order and its lines as `NEW`. The address is checked here, while it is readable. */
export async function insertOrder(
  tx: Tx,
  dp: DataProtection,
  owner: OrderOwner,
  input: NewOrder,
): Promise<OrderRow> {
  const { orgId, clientId, warehouseId, warehouseCountry } = owner;
  const number = input.number ?? (await nextOrderNumber(tx, orgId));
  // Made here, because the encrypted address is bound to it.
  const orderId = randomUUID();
  const [order] = await tx
    .insert(orders)
    .values({
      id: orderId,
      orgId,
      clientId,
      storeId: input.storeId,
      warehouseId,
      source: input.source,
      sourceId: input.sourceId,
      number,
      placedAt: input.placedAt,
      channelPaid: input.channelPaid ?? false,
      channelPaymentStatus: input.channelPaymentStatus ?? null,
      channelHold: input.channelHold ?? false,
      channelUpdatedAt: input.channelUpdatedAt ?? null,
      channelAddressHash: isDirectOrderSource(input.source)
        ? null
        : channelAddressHash(dp, orgId, input.shipTo),
      servicePromise: input.servicePromise ?? null,
      tags: input.tags ?? [],
      addressProblems: checkAddress(
        normalizeShipTo({ country: "US", ...input.shipTo }),
        warehouseCountry,
      ),
      ...encryptShipTo(dp, { orgId, orderId }, input.shipTo),
    })
    .returning();
  if (!order) throw new Error("order insert returned no row");

  await tx.insert(orderLines).values(
    input.lines.map((line, i) => ({
      orgId,
      clientId,
      orderId,
      lineNo: i + 1,
      title: line.title,
      quantity: line.quantity,
      skuId: line.skuId ?? null,
      externalSku: line.externalSku ?? null,
      sourceLineId: line.sourceLineId ?? null,
      externalVariantId: line.externalVariantId ?? null,
    })),
  );
  return order;
}

/**
 * Insert an order once per `(store_id, source_id)` (spec 0002 AC-11, CLAUDE.md rule 11). A
 * repeat returns the existing order and uses no order number. It writes no history, so the
 * app login cannot commit it alone (the status guard, migration 0009). For fixtures made as
 * the migrator only, so the package does not export it: features use `importOrder`.
 */
export async function createOrderOnce(
  tx: Tx,
  dp: DataProtection,
  input: NewOrder,
): Promise<{ order: OrderRow; created: boolean }> {
  if (input.lines.length === 0) throw new Error("an order needs at least one line");
  if (isDirectOrderSource(input.source) !== (input.number === undefined)) {
    throw new Error("only an order from a sales channel brings its own number");
  }
  const existing = await findOrderOnce(tx, input);
  if (existing) return { order: existing, created: false };

  const [owner] = await tx
    .select({
      orgId: stores.orgId,
      clientId: stores.clientId,
      warehouseId: clients.warehouseId,
      warehouseCountry: warehouses.country,
    })
    .from(stores)
    .innerJoin(clients, and(eq(clients.id, stores.clientId), eq(clients.orgId, stores.orgId)))
    .innerJoin(warehouses, eq(warehouses.id, clients.warehouseId))
    .where(eq(stores.id, input.storeId));
  if (!owner) throw new Error("store not found");
  return { order: await insertOrder(tx, dp, owner, input), created: true };
}
