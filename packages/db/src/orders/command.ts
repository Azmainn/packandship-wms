import { type OrderCommand, type OrderFacts, transition } from "@pns/domain";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "../database";
import { clients, orderEvents, orderLines, orders, skus } from "../schema";
import type { OrderRow } from "./create";
import { OrderNotFoundError } from "./errors";

type OrderEventRow = typeof orderEvents.$inferSelect;

/**
 * What the gates look at, read in the caller's transaction (spec 0013, Value sourcing).
 * Plain reads: a locking read of `clients` returns no rows under a client list scope.
 */
export async function readOrderFacts(tx: Tx, order: OrderRow): Promise<OrderFacts> {
  const [client] = await tx
    .select({ status: clients.status, shippingOnly: clients.shippingOnly })
    .from(clients)
    .where(and(eq(clients.id, order.clientId), eq(clients.orgId, order.orgId)));
  if (!client) throw new Error("the order's client is not readable in this scope");
  const lines = await tx
    .select({ skuId: skus.id, skuStatus: skus.status })
    .from(orderLines)
    .leftJoin(skus, and(eq(skus.id, orderLines.skuId), eq(skus.clientId, orderLines.clientId)))
    .where(eq(orderLines.orderId, order.id));
  return {
    source: order.source,
    channelPaid: order.channelPaid,
    addressComplete: order.addressProblems.length === 0,
    allLinesMapped: lines.length > 0 && lines.every((line) => line.skuStatus === "active"),
    clientActive: client.status === "active",
    shippingOnly: client.shippingOnly,
  };
}

/**
 * The one writer of an order's status (spec 0013 AC-10, CLAUDE.md rule 3). In the caller's
 * transaction: lock the order, read the facts, ask `transition`, and when something changed
 * save it with one `order_events` row under the next version. When nothing changed it
 * writes nothing and `event` is null. Lock the order before anything else (stock rows too).
 */
export async function applyOrderCommand(
  tx: Tx,
  input: { orderId: string; command: OrderCommand },
): Promise<{ order: OrderRow; event: OrderEventRow | null }> {
  const { orderId, command } = input;
  if (!z.uuid().safeParse(orderId).success) throw new OrderNotFoundError();
  const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
  if (!order) throw new OrderNotFoundError();

  const next = transition(
    {
      status: order.status,
      stockState: order.stockState,
      blockers: order.readinessBlockers,
      facts: await readOrderFacts(tx, order),
    },
    command,
  );
  if (!next.changed) return { order, event: null };

  const [updated] = await tx
    .update(orders)
    .set({
      status: next.status,
      stockState: next.stockState,
      readinessBlockers: [...next.blockers],
      orderVersion: sql`${orders.orderVersion} + 1`,
    })
    .where(eq(orders.id, order.id))
    .returning();
  if (!updated) throw new Error("order update returned no row");
  const [event] = await tx
    .insert(orderEvents)
    .values({
      orgId: order.orgId,
      clientId: order.clientId,
      orderId: order.id,
      orderVersion: updated.orderVersion,
      command: command.type,
      cause: command.cause,
      fromStatus: order.status,
      toStatus: updated.status,
      blockers: updated.readinessBlockers,
    })
    .returning();
  if (!event) throw new Error("order event insert returned no row");
  return { order: updated, event };
}
