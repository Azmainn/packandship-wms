import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { DataProtection } from "./protection";
import { clients, orderLines, orders, orgCounters, stores } from "./schema";
import { encryptShipTo, type ShipTo } from "./ship-to";
import type { Tx } from "./database";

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
    .update(JSON.stringify([storeId, canonical]))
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
  skuId?: string | null;
  externalSku?: string | null;
  sourceLineId?: string | null;
}

export interface NewOrder {
  storeId: string;
  source: "shopify" | "csv" | "manual";
  sourceId: string;
  /** Shopify only: the store's own order name, e.g. `#1001`. CSV and manual get `PS-…`. */
  number?: string;
  placedAt: Date;
  shipTo: ShipTo;
  lines: readonly NewOrderLine[];
  channelPaid?: boolean;
  tags?: string[];
}

export type OrderRow = typeof orders.$inferSelect;

/**
 * Insert an order once per `(store_id, source_id)` (AC-11, CLAUDE.md rule 11). A repeat
 * returns the existing order and uses no order number. Tenant columns come from the
 * store row, never from the caller (rule 9). A per key advisory lock serializes two
 * imports of the same order, so the loser finds the winner's row instead of failing.
 */
export async function createOrderOnce(
  tx: Tx,
  dp: DataProtection,
  input: NewOrder,
): Promise<{ order: OrderRow; created: boolean }> {
  if (input.lines.length === 0) throw new Error("an order needs at least one line");
  if ((input.source === "shopify") !== (input.number !== undefined)) {
    throw new Error("only Shopify orders bring their own number");
  }

  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`${input.storeId}|${input.sourceId}`}, 0))`,
  );

  const [existing] = await tx
    .select()
    .from(orders)
    .where(and(eq(orders.storeId, input.storeId), eq(orders.sourceId, input.sourceId)));
  if (existing) return { order: existing, created: false };

  const [store] = await tx
    .select({ orgId: stores.orgId, clientId: stores.clientId, warehouseId: clients.warehouseId })
    .from(stores)
    .innerJoin(clients, and(eq(clients.id, stores.clientId), eq(clients.orgId, stores.orgId)))
    .where(eq(stores.id, input.storeId));
  if (!store) throw new Error("store not found");

  const number = input.number ?? (await nextOrderNumber(tx, store.orgId));
  // Made here, because the encrypted address is bound to it.
  const orderId = randomUUID();
  const [order] = await tx
    .insert(orders)
    .values({
      id: orderId,
      orgId: store.orgId,
      clientId: store.clientId,
      storeId: input.storeId,
      warehouseId: store.warehouseId,
      source: input.source,
      sourceId: input.sourceId,
      number,
      placedAt: input.placedAt,
      channelPaid: input.channelPaid ?? false,
      tags: input.tags ?? [],
      ...encryptShipTo(dp, { orgId: store.orgId, orderId }, input.shipTo),
    })
    .returning();
  if (!order) throw new Error("order insert returned no row");

  await tx.insert(orderLines).values(
    input.lines.map((line, i) => ({
      orgId: store.orgId,
      clientId: store.clientId,
      orderId: order.id,
      lineNo: i + 1,
      title: line.title,
      quantity: line.quantity,
      skuId: line.skuId ?? null,
      externalSku: line.externalSku ?? null,
      sourceLineId: line.sourceLineId ?? null,
    })),
  );
  return { order, created: true };
}
