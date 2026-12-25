import { EARLY_ORDER_STATUSES, type OrderCommand, type OrderStatus } from "@pns/domain";
import { eq } from "drizzle-orm";
import type { Tx } from "../database";
import { orders } from "../schema";
import { applyOrderCommand } from "./command";
import type { OrderRow } from "./create";
import { OrderNotFoundError } from "./errors";
import { lockOrder } from "./facts";

/**
 * The one way to change a fact the gates look at: payment, lines, address (spec 0013 AC-24).
 * Locks the order, runs `write`, which changes those columns or lines in the same
 * transaction, then rechecks. A write that changes a line's SKU or quantity passes
 * `resetStock`. A cancelled order, and one already in work or shipped, keeps the fact and
 * is not rechecked, so a late refund is stored and never refused.
 *
 * @public Features 21 (edits), 23 and 24 (payments, SKU matching) will call it.
 */
export async function writeOrderFact(
  tx: Tx,
  orderId: string,
  write: (order: OrderRow) => Promise<void>,
  recheck: Omit<Extract<OrderCommand, { type: "recheck" }>, "type">,
) {
  const locked = await lockOrder(tx, orderId);
  if (!locked) throw new OrderNotFoundError();
  await write(locked);
  const early: readonly OrderStatus[] = EARLY_ORDER_STATUSES;
  if (!early.includes(locked.status)) {
    const [order] = await tx.select().from(orders).where(eq(orders.id, locked.id));
    if (!order) throw new Error("the order is not readable after its fact was written");
    return { order, event: null, rechecked: false };
  }
  const { order, event } = await applyOrderCommand(tx, {
    orderId: locked.id,
    command: { type: "recheck", ...recheck },
  });
  return { order, event, rechecked: true };
}
