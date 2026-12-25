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
 * `orders.recheck-client` (spec 0013 AC-19). When a client becomes active, its New and held
 * orders are decided again, oldest first, each in its own transaction. Held orders too, so
 * one released at that very moment is not missed: the recheck waits for the release and
 * then decides with the new status. The work comes before the mark on purpose: a repeated
 * delivery finds nothing to change, while a crash after the mark would lose orders. An order
 * that fails does not stop the others; the job then fails, unmarked, and the queue retries.
 */
export async function recheckClientOrders(
  db: Database,
  data: unknown,
  logger: WorkerLogger,
): Promise<void> {
  const ev = jobs.ordersRecheckClient.payload.parse(data);
  const { clientId, to } = events["client.status_changed"].payload.parse(ev.payload);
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
        try {
          const { event } = await db.withScope(scope, (tx) =>
            applyOrderCommand(tx, {
              orderId,
              command: { type: "recheck", cause: "client_change" },
            }),
          );
          if (event && event.fromStatus !== event.toStatus) moved++;
        } catch (error) {
          // Cancelled or gone since the page was read.
          if (error instanceof OrderNotFoundError || error instanceof IllegalTransitionError) {
            continue;
          }
          failed++;
          // The name only: a database error's message carries the values of the query.
          logger.error("order recheck failed", {
            orderId,
            error: error instanceof Error ? error.name : "unknown",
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
