import {
  type BackfillCounts,
  failRun,
  handleEventOnce,
  ImportInputError,
  ImportRefusedError,
  importStoreOrder,
  NO_COUNTS,
  readBackfill,
  saveBackfillProgress,
  type StoreOrderInput,
} from "@pns/db";
import type { StoreOrder } from "@pns/integrations-shopify";
import { events, jobs } from "@pns/shared";
import type { ChannelContext } from "./channel-connection";
import { askStore, endingRun, type JobTry } from "./channel-run";
import type { WorkerLogger } from "./worker";

/** A field the store left empty is left out, as `importOrder` wants it. */
const kept = <T extends object>(fields: T) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null)) as {
    [K in keyof T]?: NonNullable<T[K]>;
  };

/** The store's order as facts for the import; its statuses decide nothing here (AC-19). */
export const toImport = (order: StoreOrder): StoreOrderInput & { channelUpdatedAt: Date } => ({
  source: "shopify",
  sourceId: order.id,
  number: order.number,
  placedAt: order.placedAt,
  shipTo: kept(order.shipTo ?? {}),
  channelPaid: order.paid,
  channelHold: order.held,
  channelUpdatedAt: order.updatedAt,
  ...kept({ channelPaymentStatus: order.paymentStatus, servicePromise: order.service }),
  tags: order.tags,
  note: order.note,
  lines: order.lines.map((line) => ({
    title: line.title,
    quantity: line.quantity,
    sourceLineId: line.id,
    ...kept({ externalSku: line.sku, externalVariantId: line.variantId }),
  })),
});

/**
 * `channels.backfill-orders` (spec 0022 AC-15 to AC-18): brings in a store's open orders from a
 * day on, page by page, each order in its own transaction under its own client's scope. The place
 * is saved after each page, and when a try stops inside one, after its last whole order; the
 * next try goes on from there. An order whose import is refused ends the run without moving its
 * place, so the run after it meets that order again. An order that is bad input is counted, put
 * on the list a person looks at, and passed.
 */
export async function backfillOrders(
  context: ChannelContext,
  data: unknown,
  logger: WorkerLogger,
  { signal, lastTry }: JobTry,
): Promise<void> {
  const { db, protection, connector } = context;
  const ev = jobs.channelsBackfillOrders.payload.parse(data);
  const { storeId, runId } = events["store.backfill_requested"].payload.parse(ev.payload);
  const { orgId, clientId } = ev;
  if (clientId === null) throw new Error("the event names no client");
  const ref = { orgId, clientId, storeId };
  // The whole org, so that the run is locked after its store (`lockRunningRun`).
  const scope = { orgId, clientIds: "all" as const, userId: null };
  const orderScope = { orgId, clientIds: [clientId], userId: null };

  /** Imports a page; answers with where the next one starts, or null when the run is over. */
  async function importPage(
    from: string | null,
    page: { orders: StoreOrder[]; next: string | null },
  ): Promise<string | null> {
    const counts: BackfillCounts = { ...NO_COUNTS };
    const stored: string[] = [];
    const unreadable: string[] = [];
    let place = from;
    const progress = { from, counts, stored, unreadable };
    try {
      for (const order of page.orders) {
        signal?.throwIfAborted();
        if (order.cancelled || order.lines.length === 0) {
          counts.skipped++;
        } else {
          try {
            const { created } = await db.withScope(orderScope, (tx) =>
              importStoreOrder(tx, protection, ref, toImport(order)),
            );
            counts[created ? "created" : "alreadyThere"]++;
            stored.push(order.id);
          } catch (error) {
            if (!(error instanceof ImportInputError)) throw error;
            counts.unreadable++;
            unreadable.push(order.id);
            // The names of the fields, never what they hold.
            logger.error("store order not readable", { storeId, runId, fields: error.fields });
          }
        }
        place = order.id;
      }
    } catch (error) {
      if (error instanceof ImportRefusedError) {
        counts.refused++;
        const errorCode = error.code;
        logger.info("store orders refused", { storeId, runId, code: errorCode });
        await db.withScope(scope, async (tx) => {
          await saveBackfillProgress(tx, ref, runId, { ...progress, next: from, done: false });
          await failRun(tx, ref, { runId, kind: "backfill", errorCode });
        });
        return null;
      }
      // What was done is kept for the next try. The error is still why this one stopped.
      if (place !== from) {
        await db
          .withScope(scope, (tx) =>
            saveBackfillProgress(tx, ref, runId, { ...progress, next: place, done: false }),
          )
          .catch((failure: unknown) => {
            // The next try counts these orders as already here. The code only: a database
            // error's text can hold values.
            const { name, cause } = failure as { name?: string; cause?: { code?: string } };
            logger.error("store progress not saved", { storeId, runId, code: cause?.code ?? name });
          });
      }
      throw error;
    }
    const { next } = page;
    const saved = await db.withScope(scope, (tx) =>
      saveBackfillProgress(tx, ref, runId, { ...progress, next, done: next === null }),
    );
    if (saved) logger.info("store orders read", { storeId, runId, ...counts, done: next === null });
    return saved ? next : null;
  }

  await endingRun(context, ref, { runId, kind: "backfill", lastTry }, logger, async () => {
    const run = await db.withScope(scope, (tx) => readBackfill(tx, ref, runId));
    if (!run) return;
    const { since } = run;
    let after = run.place;
    do {
      signal?.throwIfAborted();
      const place = after;
      const page = await askStore(context, ref, (access) =>
        connector.listOrders(access, { since, after: place }, signal),
      );
      after = await importPage(place, page);
    } while (after !== null);
  });
  await db.withScope(scope, (tx) =>
    handleEventOnce(tx, jobs.channelsBackfillOrders.name, ev, () => Promise.resolve()),
  );
}
