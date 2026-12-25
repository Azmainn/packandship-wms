import {
  applyOrderCommand,
  type Database,
  handleEventOnce,
  IllegalTransitionError,
  listOrdersToRecheck,
  OrderNotFoundError,
  type RecheckCursor,
} from "@pns/db";
import { events, jobs } from "@pns/shared";
import type { WorkerLogger } from "./worker";

const PAGE = 100;
/**
 * How long one order's recheck waits for its row lock. Long enough for a release or an edit
 * in flight; an order locked for longer counts as failed, so it cannot stop the others.
 */
const LOCK_TIMEOUT = "3s";

/** The SQLSTATE behind an error, which holds no values, unlike a database error's message. */
function sqlState(error: unknown): string | null {
  const { code, cause } = error as { code?: unknown; cause?: { code?: unknown } | undefined };
  const state = cause?.code ?? code;
  return typeof state === "string" ? state : null;
}

/**
 * `orders.recheck-client` (spec 0013 AC-19). When a client becomes active, its New and held
 * orders are decided again, oldest first, each in its own transaction. Held orders too, so
 * one released at that very moment is not missed: the recheck waits for the release and
 * then decides with the new status. The work comes before the mark on purpose: a repeated
 * delivery finds nothing to change, while a crash after the mark would lose orders. An order
 * that fails does not stop the others; the job then fails, unmarked, and the queue retries.
 * When the retries run out: docs/runbooks/order-recheck.md. `signal` ends the job between two
 * orders, at a shutdown or when the queue has given it up.
 */
export async function recheckClientOrders(
  db: Database,
  data: unknown,
  logger: WorkerLogger,
  signal?: AbortSignal,
): Promise<void> {
  const ev = jobs.ordersRecheckClient.payload.parse(data);
  const { clientId, to } = events["client.status_changed"].payload.parse(ev.payload);
  if (ev.clientId !== clientId) throw new Error("the event names two clients");
  const { orgId } = ev;
  const scope = { orgId, clientIds: [clientId], userId: null };

  if (to === "active") {
    let moved = 0;
    let failed = 0;
    let after: RecheckCursor | null = null;
    for (;;) {
      const page: RecheckCursor[] = await db.withScope(scope, (tx) =>
        listOrdersToRecheck(tx, { orgId, clientId }, after, PAGE),
      );
      for (const { id: orderId } of page) {
        signal?.throwIfAborted();
        try {
          const { event } = await db.withScope(scope, async (tx) => {
            await tx.execute(`set local lock_timeout = '${LOCK_TIMEOUT}'`);
            return applyOrderCommand(tx, {
              orderId,
              command: { type: "recheck", cause: "client_change" },
            });
          });
          if (event && event.fromStatus !== event.toStatus) moved++;
        } catch (error) {
          // Cancelled or gone since the page was read.
          if (error instanceof OrderNotFoundError || error instanceof IllegalTransitionError) {
            continue;
          }
          failed++;
          logger.error("order recheck failed", {
            orderId,
            error: error instanceof Error ? error.name : "unknown",
            code: sqlState(error),
          });
        }
      }
      after = page.at(-1) ?? null;
      if (page.length < PAGE) break;
    }
    logger.info("client orders rechecked", { clientId, moved, failed });
    if (failed > 0) throw new Error(`${failed} orders of the client could not be rechecked`);
  }

  await db.withScope(scope, (tx) =>
    handleEventOnce(tx, jobs.ordersRecheckClient.name, ev, () => Promise.resolve()),
  );
}
