import {
  availableUnits,
  EARLY_ORDER_STATUSES,
  type OrderStatus,
  planReservation,
  type ReservationReleaseReason,
} from "@pns/domain";
import { and, asc, desc, eq, exists, inArray, isNull, sql } from "drizzle-orm";
import { emitEvent } from "../audit";
import type { Tx } from "../database";
import { applyOrderCommand, readOrderForStock, type RecheckCursor } from "../orders/index";
import { clients, orderLines, orders, reservations, skus } from "../schema";
import { lockSkusForStock, readSellableOnHand } from "./reads";

type LockedOrder = NonNullable<Awaited<ReturnType<typeof readOrderForStock>>>;
type ReservationRow = typeof reservations.$inferSelect;

const isEarly = (status: OrderStatus) =>
  (EARLY_ORDER_STATUSES as readonly OrderStatus[]).includes(status);

const activeRows = (tx: Tx, orderId: string) =>
  tx
    .select()
    .from(reservations)
    .where(and(eq(reservations.orderId, orderId), eq(reservations.status, "active")));

/** One active row per line, for the line's product and quantity, and no other active row. */
const rowsMatchLines = (rows: readonly ReservationRow[], lines: LockedOrder["lines"]) =>
  rows.length === lines.length &&
  lines.every((line) => {
    const row = rows.find((r) => r.orderLineId === line.id);
    return row !== undefined && row.skuId === line.skuId && row.qty === line.quantity;
  });

/** As text, because a JavaScript date would lose the microseconds. Read under the locks. */
async function readClock(tx: Tx) {
  const { rows } = await tx.execute<{ at: string }>(sql`select clock_timestamp()::text as at`);
  return sql`${rows[0]!.at}::timestamptz`;
}
type Clock = Awaited<ReturnType<typeof readClock>>;

/** Gives back everything the order holds. Needs the order's lock and the products' locks. */
const releaseRows = (tx: Tx, orderId: string, reason: ReservationReleaseReason, at: Clock) =>
  tx
    .update(reservations)
    .set({ status: "released", releaseReason: reason, releasedAt: at })
    .where(and(eq(reservations.orderId, orderId), eq(reservations.status, "active")));

/** Says that units of these products are free again, so that waiting orders get them (AC-14). */
async function emitReleased(tx: Tx, order: LockedOrder["order"], skuIds: readonly string[]) {
  for (const skuId of skuIds) {
    await emitEvent(tx, {
      type: "stock.released",
      orgId: order.orgId,
      clientId: order.clientId,
      payload: { skuId },
    });
  }
}

const idsOf = (rows: readonly { skuId: string }[]) => [...new Set(rows.map((r) => r.skuId))].sort();

export interface StockNumbers {
  sellableOnHand: number;
  reserved: number;
  safetyStock: number;
  /** What a new order could take now. Never below zero. */
  available: number;
}

/**
 * The numbers of each product in one warehouse (spec 0021 AC-7). Exact only after
 * `lockSkusForStock`; a product this scope does not see is left out.
 */
export async function readStockNumbers(
  tx: Tx,
  input: { warehouseId: string; skuIds: readonly string[] },
): Promise<Map<string, StockNumbers>> {
  const { warehouseId } = input;
  // As the database writes them: the answer is by its ids.
  const skuIds = input.skuIds.map((id) => id.toLowerCase());
  const sellable = await readSellableOnHand(tx, { warehouseId, skuIds });
  const rows = await tx
    .select({
      id: skus.id,
      safetyStock: skus.safetyStock,
      reserved: sql`coalesce(sum(${reservations.qty}), 0)`.mapWith(Number),
    })
    .from(skus)
    .leftJoin(
      reservations,
      and(
        eq(reservations.skuId, skus.id),
        eq(reservations.warehouseId, warehouseId),
        eq(reservations.status, "active"),
      ),
    )
    .where(inArray(skus.id, [...skuIds]))
    .groupBy(skus.id);
  return new Map(
    rows.map(({ id, reserved, safetyStock }) => {
      const sellableOnHand = sellable.get(id) ?? 0;
      const available = availableUnits(sellableOnHand, reserved, safetyStock);
      return [id, { sellableOnHand, reserved, safetyStock, available }];
    }),
  );
}

export interface SettleResult {
  /**
   * `reserved`: it holds its stock now. `short`: it holds nothing, and waits. `released`: what
   * it held went back. `kept`: it holds what its lines ask for. `skipped`: nothing to do.
   */
  outcome: "reserved" | "short" | "released" | "kept" | "skipped";
  /** Products of which units went back and were not taken again. */
  freedSkuIds: string[];
}

/**
 * Settles one order with the stock (spec 0021): gives back what it should not hold, and when it
 * wants stock sets aside every line or nothing, with its answer (`stock_reserved` or
 * `stock_short`) in the same transaction. It decides from what is stored, so it may be called
 * for any order at any time and again: a second call writes nothing.
 *
 * With `takeBackOrderStock` the only code that writes `reservations`. The lock order: the
 * order, then all its products in one `lockSkusForStock`, then its rows. One order per
 * transaction, which may not post stock. A release takes the product locks too: an order that
 * is being told "short" at that moment then commits first, so the release's event finds it.
 */
export async function settleOrderStock(tx: Tx, orderId: string): Promise<SettleResult> {
  const nothing = (outcome: "kept" | "skipped"): SettleResult => ({ outcome, freedSkuIds: [] });
  const found = await readOrderForStock(tx, orderId);
  if (!found) return nothing("skipped");
  const { order, lines, stockWanted } = found;
  const cancelled = order.status === "CANCELLED";
  if (!cancelled && !isEarly(order.status)) return nothing("skipped");

  const rows = await activeRows(tx, order.id);
  const saysReserved = !cancelled && order.stockState === "reserved";
  if (saysReserved && rowsMatchLines(rows, lines)) return nothing("kept");
  // An order that says reserved without its rows is repaired as if it wanted stock (AC-16).
  const wants = !cancelled && (stockWanted || (saysReserved && !(await isShippingOnly(tx, order))));
  // A line without a product can't be reserved for, so then nothing is.
  const wanted = wants ? lines.flatMap(({ skuId, ...l }) => (skuId ? [{ ...l, skuId }] : [])) : [];
  const reserve = wanted.length > 0 && wanted.length === lines.length;
  // It may not go on saying reserved with nothing set aside.
  const takesBackWord = saysReserved && wants && !reserve;
  if (rows.length === 0 && !reserve && !takesBackWord) return nothing("skipped");

  await lockSkusForStock(tx, idsOf([...rows, ...(reserve ? wanted : [])]));
  const at = await readClock(tx);
  if (rows.length > 0) {
    await releaseRows(tx, order.id, cancelled ? "order_cancelled" : "order_changed", at);
  }

  let taken = new Map<string, number>();
  if (reserve) {
    const { warehouseId } = order;
    const numbers = await readStockNumbers(tx, { warehouseId, skuIds: idsOf(wanted) });
    const { fits, needed } = planReservation(
      wanted,
      new Map([...numbers].map(([id, n]) => [id, n.available])),
    );
    if (fits) {
      taken = needed;
      await tx.insert(reservations).values(
        [...wanted]
          // By product, then by line: a sort keeps the lines of one product in their order.
          .sort((a, b) => (a.skuId < b.skuId ? -1 : a.skuId > b.skuId ? 1 : 0))
          .map((line) => ({
            orgId: order.orgId,
            clientId: order.clientId,
            orderId: order.id,
            orderLineId: line.id,
            skuId: line.skuId,
            warehouseId,
            qty: line.quantity,
            createdAt: at,
          })),
      );
    }
  }
  if (reserve || takesBackWord) {
    const type = taken.size > 0 ? "stock_reserved" : "stock_short";
    await applyOrderCommand(tx, { orderId: order.id, command: { type } });
  }

  const given = new Map<string, number>();
  for (const row of rows) given.set(row.skuId, (given.get(row.skuId) ?? 0) + row.qty);
  const freedSkuIds = idsOf(rows).filter((id) => given.get(id)! > (taken.get(id) ?? 0));
  await emitReleased(tx, order, freedSkuIds);
  const outcome = taken.size > 0 ? "reserved" : reserve || takesBackWord ? "short" : "released";
  return { outcome, freedSkuIds };
}

/** Its client keeps no stock with us. A plain read, as in the order module. */
async function isShippingOnly(tx: Tx, order: LockedOrder["order"]): Promise<boolean> {
  const [client] = await tx
    .select({ shippingOnly: clients.shippingOnly })
    .from(clients)
    .where(eq(clients.id, order.clientId));
  return client?.shippingOnly ?? false;
}

/**
 * Takes all its stock back from one order that holds the product, when the product's
 * reservations are above what its shelf holds (spec 0021 AC-15). The order then waits, or stays
 * on hold. Safety stock plays no part: raising it takes nothing back. Checked again under the
 * locks, so a caller may work from a list it read before.
 */
export async function takeBackOrderStock(
  tx: Tx,
  { orderId, skuId }: { orderId: string; skuId: string },
): Promise<{ outcome: "taken" | "not_needed" | "skipped" }> {
  const found = await readOrderForStock(tx, orderId);
  if (!found || !isEarly(found.order.status)) return { outcome: "skipped" };
  const { order } = found;
  const rows = await activeRows(tx, order.id);
  if (!rows.some((row) => row.skuId === skuId)) return { outcome: "skipped" };

  const held = idsOf(rows);
  await lockSkusForStock(tx, held);
  const { warehouseId } = order;
  const now = (await readStockNumbers(tx, { warehouseId, skuIds: [skuId] })).get(skuId);
  if (!now || now.reserved <= now.sellableOnHand) return { outcome: "not_needed" };

  await releaseRows(tx, order.id, "stock_short", await readClock(tx));
  await applyOrderCommand(tx, { orderId: order.id, command: { type: "stock_short" } });
  await emitReleased(
    tx,
    order,
    held.filter((id) => id !== skuId),
  );
  return { outcome: "taken" };
}

interface ClientSku {
  orgId: string;
  clientId: string;
  skuId: string;
}

/** The product's numbers in its client's warehouse. Null when this client has no such product. */
export async function readClientStockNumbers(
  tx: Tx,
  { orgId, clientId, skuId }: ClientSku,
): Promise<StockNumbers | null> {
  const [row] = await tx
    .select({ warehouseId: clients.warehouseId })
    .from(skus)
    .innerJoin(clients, eq(clients.id, skus.clientId))
    .where(and(eq(skus.id, skuId), eq(skus.orgId, orgId), eq(skus.clientId, clientId)));
  if (!row) return null;
  return (await readStockNumbers(tx, { ...row, skuIds: [skuId] })).get(skuId) ?? null;
}

/**
 * One page of the client's orders in Awaiting stock with a line of the product, oldest first,
 * starting after `after`. Never an offset: an order that is filled leaves this list.
 */
export async function listOrdersWaitingForSku(
  tx: Tx,
  { orgId, clientId, skuId }: ClientSku,
  after: RecheckCursor | null,
  limit: number,
): Promise<RecheckCursor[]> {
  return tx
    .select({ id: orders.id, placedAt: sql<string>`${orders.placedAt}::text` })
    .from(orders)
    .where(
      and(
        eq(orders.orgId, orgId),
        eq(orders.clientId, clientId),
        eq(orders.status, "AWAITING_STOCK"),
        exists(
          tx
            .select({ one: sql`1` })
            .from(orderLines)
            .where(
              and(
                eq(orderLines.orderId, orders.id),
                eq(orderLines.skuId, skuId),
                isNull(orderLines.removedAt),
              ),
            ),
        ),
        after
          ? sql`(${orders.placedAt}, ${orders.id}) > (${after.placedAt}::timestamptz, ${after.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(asc(orders.placedAt), asc(orders.id))
    .limit(limit);
}

/** The client's orders that hold units of the product, the one placed last first. */
export async function newestHoldersOfSku(
  tx: Tx,
  { orgId, clientId, skuId }: ClientSku,
  limit: number,
): Promise<{ orderId: string; status: OrderStatus }[]> {
  return tx
    .select({ orderId: orders.id, status: orders.status })
    .from(orders)
    .where(
      and(
        eq(orders.orgId, orgId),
        eq(orders.clientId, clientId),
        exists(
          tx
            .select({ one: sql`1` })
            .from(reservations)
            .where(
              and(
                eq(reservations.orderId, orders.id),
                eq(reservations.skuId, skuId),
                eq(reservations.status, "active"),
              ),
            ),
        ),
      ),
    )
    .orderBy(desc(orders.placedAt), asc(orders.id))
    .limit(limit);
}
