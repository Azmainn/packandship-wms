import {
  type Database,
  handleEventOnce,
  listOrdersWaitingForSku,
  newestHoldersOfSku,
  readClientStockNumbers,
  type RecheckCursor,
  settleOrderStock,
  type SettleResult,
  sqlStateOf,
  takeBackOrderStock,
  type TenantScope,
  type Tx,
} from "@pns/db";
import { events, jobs, type ErrorReporter, type EventJob } from "@pns/shared";
import type { Job } from "pg-boss";
import { z } from "zod";
import type { WorkerLogger } from "./worker";

type Signal = AbortSignal | undefined;

const PAGE = 100;
/**
 * How long a transaction here waits for an order or a product. An edit or a stock post in
 * flight takes well under it; one locked for longer counts as failed and blocks nothing.
 */
const LOCK_TIMEOUT = "3s";

/** One transaction of a stock job. No user: the system acts, for one client. */
const inTransaction = <T>(
  db: Database,
  scope: TenantScope,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> =>
  db.withScope(scope, async (tx) => {
    await tx.execute(`set local lock_timeout = '${LOCK_TIMEOUT}'`);
    return fn(tx);
  });

const systemScope = (orgId: string, clientId: string): TenantScope => ({
  orgId,
  clientIds: [clientId],
  userId: null,
});

/** Settles one order in its own transaction (the product job and the sweeps). */
export const settleOne = (
  db: Database,
  at: { orgId: string; clientId: string; orderId: string },
): Promise<SettleResult> =>
  inTransaction(db, systemScope(at.orgId, at.clientId), (tx) => settleOrderStock(tx, at.orderId));

/** Ids, a name and an SQLSTATE: a database error's message may hold values. */
export function logOrderFailure(logger: WorkerLogger, orderId: string | null, error: unknown) {
  logger.error("order stock could not be settled", {
    orderId,
    error: error instanceof Error ? error.name : "unknown",
    code: sqlStateOf(error) ?? null,
  });
}

/** Every order event names its order; `order.imported` says more, which is not needed here. */
const orderPayload = z.object({ orderId: z.uuid() });

async function settleFromEvent(db: Database, ev: EventJob, logger: WorkerLogger) {
  const { orderId } = orderPayload.parse(ev.payload);
  if (ev.clientId === null) throw new Error("the event names no client");
  let outcome: string = "repeated";
  await inTransaction(db, systemScope(ev.orgId, ev.clientId), (tx) =>
    handleEventOnce(tx, jobs.stockSettleOrder.name, ev, async () => {
      ({ outcome } = await settleOrderStock(tx, orderId));
    }),
  );
  logger.info("order stock settled", { orderId, outcome });
}

/**
 * `stock.settle-order` (spec 0021): an order was imported, asks again, or was cancelled. Each
 * job has its own transaction, with its mark in it. A throw fails the whole batch, so a failure
 * waits until every job had its turn; the others are then repeats that write nothing.
 */
export async function settleOrders(
  db: Database,
  batch: readonly Pick<Job<unknown>, "data" | "signal">[],
  logger: WorkerLogger,
): Promise<void> {
  let failed = 0;
  for (const job of batch) {
    job.signal.throwIfAborted();
    try {
      await settleFromEvent(db, jobs.stockSettleOrder.payload.parse(job.data), logger);
    } catch (error) {
      failed++;
      const named = z.object({ payload: orderPayload }).safeParse(job.data);
      logOrderFailure(logger, named.data?.payload.orderId ?? null, error);
    }
  }
  if (failed > 0) throw new Error(`${failed} orders could not be settled`);
}

/** The product of an event, or null when the event is about something this job leaves alone. */
function skuOf(ev: EventJob): string | null {
  if (ev.type === "sku.updated") {
    const { skuId, changedFields } = events["sku.updated"].payload.parse(ev.payload);
    return changedFields.includes("safety_stock") ? skuId : null;
  }
  return z.object({ skuId: z.uuid() }).parse(ev.payload).skuId;
}

interface Product {
  orgId: string;
  clientId: string;
  skuId: string;
}

const readNumbers = (db: Database, product: Product) =>
  inTransaction(db, systemScope(product.orgId, product.clientId), (tx) =>
    readClientStockNumbers(tx, product),
  );

/** Takes back, then fills. Throws at the end when an order failed. */
async function settleProduct(
  db: Database,
  product: Product,
  { logger, reporter, signal }: { logger: WorkerLogger; reporter: ErrorReporter; signal: Signal },
) {
  const { orgId, clientId, skuId } = product;
  const scope = systemScope(orgId, clientId);
  const count = { takenBack: 0, filled: 0, skipped: 0, failed: 0 };
  /** One order's own transaction: its outcome, or null when it failed. */
  const attempt = async (orderId: string, work: () => Promise<{ outcome: string }>) => {
    signal?.throwIfAborted();
    try {
      return (await work()).outcome;
    } catch (error) {
      count.failed++;
      logOrderFailure(logger, orderId, error);
      return null;
    }
  };

  let now = await readNumbers(db, product);
  const tried = new Set<string>();
  while (now && now.reserved > now.sellableOnHand) {
    // One more than those that were tried and may still hold units, so the next is among them.
    const holders = await inTransaction(db, scope, (tx) =>
      newestHoldersOfSku(tx, product, tried.size + 1),
    );
    const next = holders.find((h) => !tried.has(h.orderId));
    if (!next) {
      reporter.report("stock reserved above the shelf", { skuId });
      break;
    }
    const { orderId, status } = next;
    tried.add(orderId);
    // A cancelled order that still holds units is only behind: settling it releases them.
    const outcome = await attempt(orderId, () =>
      status === "CANCELLED"
        ? settleOne(db, { orgId, clientId, orderId })
        : inTransaction(db, scope, (tx) => takeBackOrderStock(tx, { orderId, skuId })),
    );
    // The next one was placed earlier and would lose its units in this one's place. The shelf
    // stays promised too far, so nothing is filled, until the queue delivers this job again.
    if (outcome === null) break;
    if (outcome === "taken" || outcome === "released") count.takenBack++;
    now = await readNumbers(db, product);
  }

  let after: RecheckCursor | null = null;
  fill: while (now && now.available > 0) {
    const page: RecheckCursor[] = await inTransaction(db, scope, (tx) =>
      listOrdersWaitingForSku(tx, product, after, PAGE),
    );
    for (const { id: orderId } of page) {
      const outcome = await attempt(orderId, () => settleOne(db, { orgId, clientId, orderId }));
      if (outcome === "reserved") {
        count.filled++;
        now = await readNumbers(db, product);
        if (!now || now.available === 0) break fill;
      } else if (outcome !== null) count.skipped++;
    }
    after = page.at(-1) ?? null;
    if (page.length < PAGE) break;
  }

  logger.info("product stock settled", { skuId, ...count });
  if (count.failed > 0) {
    throw new Error(`${count.failed} orders of the product could not be settled`);
  }
}

/**
 * `stock.settle-sku` (spec 0021): a product's stock, or what may be promised of it, changed.
 * When its reservations are above its shelf, the order placed last gives its stock back, then
 * the next; one that fails ends this, and the next delivery starts again from the newest. Then
 * the client's waiting orders are filled, oldest first; one that still can't be
 * filled is passed over. Each order has its own transaction, and one that fails does not stop
 * the others.
 *
 * The work comes before the mark on purpose: a repeated delivery finds nothing to do, while a
 * crash after the mark would leave orders waiting beside stock. A job with a failed order ends
 * unmarked, and the queue delivers it again.
 */
export async function settleSku(
  db: Database,
  data: unknown,
  logger: WorkerLogger,
  reporter: ErrorReporter,
  signal?: AbortSignal,
): Promise<void> {
  const ev = jobs.stockSettleSku.payload.parse(data);
  const { orgId, clientId } = ev;
  if (clientId === null) throw new Error("the event names no client");
  const skuId = skuOf(ev);
  if (skuId !== null) {
    await settleProduct(db, { orgId, clientId, skuId }, { logger, reporter, signal });
  }
  await inTransaction(db, systemScope(orgId, clientId), (tx) =>
    handleEventOnce(tx, jobs.stockSettleSku.name, ev, () => Promise.resolve()),
  );
}
