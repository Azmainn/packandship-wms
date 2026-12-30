import { isDeepStrictEqual } from "node:util";
import {
  EARLY_ORDER_STATUSES,
  type OrderCommand,
  type OrderPart,
  type OrderStatus,
} from "@pns/domain";
import { and, eq } from "drizzle-orm";
import { emitEvent } from "../audit";
import type { Tx } from "../database";
import { orderEvents, orders } from "../schema";
import { applyOrderCommand } from "./command";
import type { OrderRow } from "./create";
import {
  OrderNotFoundError,
  OrderRequestKeyConflictError,
  OrderVersionConflictError,
} from "./errors";
import { lockOrder, readInsideArea, readLines } from "./facts";

/** What a person's save brings along, so it runs once and only on the order they saw. */
interface FactGuard {
  expectedVersion?: number | undefined;
  /** Starts with the caller's own name (`edit:address:...`): keys are shared per order. */
  requestKey?: string | undefined;
}

/**
 * What `write` may say it changed. The names go on the event, and tell the other modules with
 * `order.edited`. An empty list: it wrote nothing. A `write` that says nothing changed a fact.
 */
export interface FactChange {
  changedParts: readonly OrderPart[];
}

/**
 * The one way to change a fact the gates look at: payment, lines, address (spec 0013 AC-24).
 * Locks the order, runs `write`, which changes those columns or lines in the same
 * transaction, then rechecks. When the lines' SKUs or quantities differ after `write`, the
 * stock answer is reset, whether or not the caller passed `resetStock`, so an order never
 * keeps stock reserved for other lines than its own; the same when `write` moved the order
 * across the area line, in either direction (spec 0022 AC-5). A cancelled order, and one
 * already in work or shipped, keeps the fact and is not rechecked, so a late refund is stored
 * and never refused.
 *
 * With a `guard` (spec 0019 AC-2) a stored `requestKey` answers with its first event and the
 * order as it is now, and `write` never runs; only then is the version compared. The key is
 * stored on the event, so a write that ends without one (`event` null) is not remembered.
 *
 * A `write` that reports no change ends here: no recheck, no event, no new version (spec 0028
 * AC-5).
 */
export async function writeOrderFact(
  tx: Tx,
  orderId: string,
  write: (order: OrderRow) => Promise<FactChange | void>,
  recheck: Omit<Extract<OrderCommand, { type: "recheck" }>, "type" | "changedParts">,
  guard: FactGuard = {},
) {
  const { expectedVersion, requestKey } = guard;
  const locked = await lockOrder(tx, orderId);
  if (!locked) throw new OrderNotFoundError();
  if (requestKey !== undefined) {
    const [event] = await tx
      .select()
      .from(orderEvents)
      .where(and(eq(orderEvents.orderId, locked.id), eq(orderEvents.requestKey, requestKey)));
    if (event) {
      if (event.command !== "recheck" || event.cause !== recheck.cause) {
        throw new OrderRequestKeyConflictError();
      }
      return { order: locked, event, rechecked: true, repeated: true };
    }
  }
  if (expectedVersion !== undefined && expectedVersion !== locked.orderVersion) {
    throw new OrderVersionConflictError(locked.orderVersion);
  }
  const early: readonly OrderStatus[] = EARLY_ORDER_STATUSES;
  if (!early.includes(locked.status)) {
    await write(locked);
    const [order] = await tx.select().from(orders).where(eq(orders.id, locked.id));
    if (!order) throw new Error("the order is not readable after its fact was written");
    return { order, event: null, rechecked: false, repeated: false };
  }
  const before = await readLines(tx, locked.id);
  const wasInside = await readInsideArea(tx, locked.id);
  const changedParts = (await write(locked))?.changedParts;
  if (changedParts?.length === 0) {
    return { order: locked, event: null, rechecked: false, repeated: false };
  }
  const linesChanged = !isDeepStrictEqual(before, await readLines(tx, locked.id));
  const areaChanged = wasInside !== (await readInsideArea(tx, locked.id));
  const { order, event } = await applyOrderCommand(tx, {
    orderId: locked.id,
    command: {
      ...recheck,
      type: "recheck",
      resetStock: linesChanged || areaChanged || recheck.resetStock,
      changedParts,
    },
    requestKey,
  });
  if (changedParts) {
    await emitEvent(tx, {
      type: "order.edited",
      orgId: order.orgId,
      clientId: order.clientId,
      payload: { orderId: order.id, version: order.orderVersion, changedParts: [...changedParts] },
    });
  }
  return { order, event, rechecked: true, repeated: false };
}
