import { isInsideArea, type OrderFacts, stockWanted } from "@pns/domain";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "../database";
import { clients, orderLines, orders, skus, warehouses } from "../schema";
import type { OrderRow } from "./create";

/**
 * Locks the order until the transaction ends; undefined when this scope does not see it.
 * Always the first lock a transaction takes, before stock rows.
 */
export async function lockOrder(tx: Tx, orderId: string): Promise<OrderRow | undefined> {
  // An id that is no id names no order.
  if (!z.uuid().safeParse(orderId).success) return undefined;
  const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
  return order;
}

/**
 * The client as the gates see it now. A plain read: a locking read of `clients` returns no
 * rows under a client list scope.
 */
async function readClient(tx: Tx, order: OrderRow) {
  const [client] = await tx
    .select({ status: clients.status, shippingOnly: clients.shippingOnly })
    .from(clients)
    .where(and(eq(clients.id, order.clientId), eq(clients.orgId, order.orgId)));
  if (!client) throw new Error("the order's client is not readable in this scope");
  return client;
}

/** The country an order ships to, and that of its warehouse. */
export async function readCountries(tx: Tx, orderId: string) {
  const [row] = await tx
    .select({ shipTo: orders.shipToCountry, warehouse: warehouses.country })
    .from(orders)
    .innerJoin(warehouses, eq(warehouses.id, orders.warehouseId))
    .where(eq(orders.id, orderId));
  if (!row) throw new Error("the order's warehouse is not readable in this scope");
  return row;
}

/** Whether the order's stored address is in the country of its warehouse (spec 0022 AC-2). */
export async function readInsideArea(tx: Tx, orderId: string): Promise<boolean> {
  const { shipTo, warehouse } = await readCountries(tx, orderId);
  return isInsideArea(shipTo, warehouse);
}

/** The lines the order has now: one that an edit took off stays stored, and is none (spec 0028). */
export const liveLinesOf = (orderId: string) =>
  and(eq(orderLines.orderId, orderId), isNull(orderLines.removedAt));

/** What the gates look at, read in the caller's transaction (spec 0013, Value sourcing). */
export async function readOrderFacts(tx: Tx, order: OrderRow): Promise<OrderFacts> {
  const client = await readClient(tx, order);
  const lines = await tx
    .select({ skuId: skus.id, skuStatus: skus.status })
    .from(orderLines)
    .leftJoin(skus, and(eq(skus.id, orderLines.skuId), eq(skus.clientId, orderLines.clientId)))
    .where(liveLinesOf(order.id));
  return {
    source: order.source,
    channelPaid: order.channelPaid,
    channelHold: order.channelHold,
    insideArea: await readInsideArea(tx, order.id),
    addressComplete: order.addressProblems.length === 0,
    allLinesMapped: lines.length > 0 && lines.every((line) => line.skuStatus === "active"),
    clientActive: client.status === "active",
    shippingOnly: client.shippingOnly,
  };
}

/** What a reservation is made for: each line's SKU and quantity. */
export const readLines = (tx: Tx, orderId: string) =>
  tx
    .select({ id: orderLines.id, skuId: orderLines.skuId, quantity: orderLines.quantity })
    .from(orderLines)
    .where(liveLinesOf(orderId))
    .orderBy(asc(orderLines.lineNo));

/**
 * What the stock module needs to answer for an order (spec 0013 AC-16). Null when the scope
 * does not see it. The order stays locked, so the answer (`stock_reserved` or `stock_short`
 * through `applyOrderCommand`) belongs in the same transaction. An ask may come twice, and an
 * ask needs an answer only while `stockWanted`.
 *
 * @public Feature 18 (reservations) will call it.
 */
export async function readOrderForStock(tx: Tx, orderId: string) {
  const order = await lockOrder(tx, orderId);
  if (!order) return null;
  const { shippingOnly } = await readClient(tx, order);
  const lines = await readLines(tx, order.id);
  const { id, orgId, clientId, warehouseId, status, stockState, orderVersion } = order;
  return {
    order: { id, orgId, clientId, warehouseId, status, stockState, orderVersion },
    stockWanted: stockWanted({ status, blockers: order.readinessBlockers }, shippingOnly),
    lines,
  };
}

/** Where a page ended. The time is text, because a `Date` drops the microseconds. */
export interface RecheckCursor {
  placedAt: string;
  id: string;
}

/**
 * One page of the orders a client's activation can move: New and On hold, oldest first,
 * starting after `after`. Never an offset: a rechecked order leaves this list, and an
 * offset would skip the ones behind it (spec 0013 AC-19).
 */
export async function listOrdersToRecheck(
  tx: Tx,
  client: { orgId: string; clientId: string },
  after: RecheckCursor | null,
  limit: number,
): Promise<RecheckCursor[]> {
  return tx
    .select({ id: orders.id, placedAt: sql<string>`${orders.placedAt}::text` })
    .from(orders)
    .where(
      and(
        eq(orders.orgId, client.orgId),
        eq(orders.clientId, client.clientId),
        inArray(orders.status, ["NEW", "ON_HOLD"]),
        after
          ? sql`(${orders.placedAt}, ${orders.id}) > (${after.placedAt}::timestamptz, ${after.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(asc(orders.placedAt), asc(orders.id))
    .limit(limit);
}
