import {
  type BackfillCounts,
  ChannelRefusedError,
  failRun,
  handleEventOnce,
  ImportInputError,
  ImportRefusedError,
  markWebhooksChecked,
  NO_COUNTS,
  OrderCommandInputError,
  readSyncWindow,
  reportUnreadable,
  saveSyncProgress,
  startSyncRun,
  type StoreOrderOutcome,
  type StoreRef,
  syncStoreOrder,
} from "@pns/db";
import { ConnectorError, type StoreOrder } from "@pns/integrations-shopify";
import { events, jobs } from "@pns/shared";
import { z } from "zod";
import { toImport } from "./channel-backfill";
import type { ChannelContext } from "./channel-connection";
import { askStore, endingRun, findOverAllOrgs, type JobTry } from "./channel-run";
import type { WorkerLogger } from "./worker";

/** What we count an order of a run as. */
const COUNTED_AS = {
  created: "created",
  updated: "alreadyThere",
  unchanged: "alreadyThere",
  skipped: "skipped",
  unreadable: "unreadable",
} as const satisfies Record<StoreOrderOutcome | "unreadable", keyof BackfillCounts>;

/**
 * Brings one order in line with what its store just told (spec 0026 AC-4), in its own
 * transaction under its own client's scope. One that is bad input goes on the list a person
 * looks at. A store or client that may take no order now throws `ImportRefusedError`.
 */
export async function applyStoreOrder(
  { db, protection }: ChannelContext,
  ref: StoreRef,
  order: StoreOrder,
  logger: WorkerLogger,
): Promise<StoreOrderOutcome | "unreadable"> {
  const scope = { orgId: ref.orgId, clientIds: [ref.clientId], userId: null };
  try {
    return await db.withScope(scope, (tx) =>
      syncStoreOrder(tx, protection, ref, { ...toImport(order), cancelled: order.cancelled }),
    );
  } catch (error) {
    if (!(error instanceof ImportInputError || error instanceof OrderCommandInputError)) {
      throw error;
    }
    // The names of the fields, never what they hold.
    logger.error("store order not readable", { storeId: ref.storeId, fields: error.fields });
    await db.withScope(scope, (tx) => reportUnreadable(tx, ref, order.id));
    return "unreadable";
  }
}

/**
 * A change younger than this when the run started may have moved an order past a page that was
 * read already, so its time says nothing about the orders of the pages that are left.
 */
const SETTLED_MS = 60_000;

/**
 * `channels.sync-store` (spec 0026 AC-10 to AC-14): takes over what changed in a store since its
 * place, oldest change first, each order as the list has it. The place moves to the newest change
 * that was handled, after each page and when a try stops inside one. An order whose import is
 * refused ends the run where it is; one that is bad input is put on the list and passed. The
 * regular look also asks the store to send its messages here, where it does not yet.
 */
export async function syncStore(
  context: ChannelContext,
  data: unknown,
  logger: WorkerLogger,
  { signal, lastTry }: JobTry,
): Promise<void> {
  const { db, connector } = context;
  const ev = jobs.channelsSyncStore.payload.parse(data);
  const { storeId, runId, kind } = events["store.sync_requested"].payload.parse(ev.payload);
  const { orgId, clientId } = ev;
  if (clientId === null) throw new Error("the event names no client");
  const ref = { orgId, clientId, storeId };
  const run = { runId, kind };
  // The whole org, so that the run is locked after its store (`lockRunningRun`).
  const scope = { orgId, clientIds: "all" as const, userId: null };

  await endingRun(context, ref, { ...run, lastTry }, logger, async () => {
    const since = await db.withScope(scope, (tx) => readSyncWindow(tx, ref, run));
    if (!since) return;
    if (kind === "poll") await checkSubscriptions(context, ref, logger, signal);

    const settled = new Date(Date.now() - SETTLED_MS);
    /** The newest change that was handled, and the newest whose place in the list is certain. */
    let newest: Date | null = null;
    let certain: Date | null = null;
    let after: string | null = null;
    do {
      signal?.throwIfAborted();
      const place: string | null = after;
      const page: { orders: StoreOrder[]; next: string | null } = await askStore(
        context,
        ref,
        (access) => connector.listChangedOrders(access, { since, after: place }, signal),
      );
      after = page.next;
      const counts: BackfillCounts = { ...NO_COUNTS };
      try {
        for (const order of page.orders) {
          signal?.throwIfAborted();
          counts[COUNTED_AS[await applyStoreOrder(context, ref, order, logger)]]++;
          const { updatedAt } = order;
          if (newest === null || updatedAt > newest) newest = updatedAt;
          if (updatedAt <= settled && (certain === null || updatedAt > certain)) {
            certain = updatedAt;
          }
        }
      } catch (error) {
        const through = certain;
        if (error instanceof ImportRefusedError) {
          counts.refused++;
          const errorCode = error.code;
          logger.info("store orders refused", { storeId, runId, code: errorCode });
          await db.withScope(scope, async (tx) => {
            await saveSyncProgress(tx, ref, run, { through, counts, done: false });
            // Someone paused the store or archived the client: nothing to look at. The run that
            // comes after goes on from the place (AC-12).
            await failRun(tx, ref, { ...run, errorCode, quiet: true });
          });
          return;
        }
        // What was done is kept for the next try. The error is still why this one stopped.
        await db
          .withScope(scope, (tx) =>
            saveSyncProgress(tx, ref, run, { through, counts, done: false }),
          )
          .catch((failure: unknown) => {
            // The next try meets the same orders, unchanged. The code only: a database error's
            // text can hold values.
            const { name, cause } = failure as { name?: string; cause?: { code?: string } };
            logger.error("store progress not saved", { storeId, runId, code: cause?.code ?? name });
          });
        throw error;
      }
      const done = after === null;
      const through = done ? newest : certain;
      const saved = await db.withScope(scope, (tx) =>
        saveSyncProgress(tx, ref, run, { through, counts, done }),
      );
      if (!saved) return;
      logger.info("store changes read", { storeId, runId, kind, ...counts, done });
    } while (after !== null);
  });
  await db.withScope(scope, (tx) =>
    handleEventOnce(tx, jobs.channelsSyncStore.name, ev, () => Promise.resolve()),
  );
}

/**
 * The store sends its messages to our route, or is asked to (AC-11). When that does not work the
 * poll still brings every change in, so it is logged and the run goes on.
 */
async function checkSubscriptions(
  context: ChannelContext,
  ref: StoreRef,
  logger: WorkerLogger,
  signal: AbortSignal | undefined,
): Promise<void> {
  const { db, connector, webhookAddress } = context;
  const { orgId, clientId, storeId } = ref;
  if (webhookAddress === undefined) return;
  try {
    const missing = await askStore(context, ref, (access) =>
      connector.ensureSubscriptions(access, webhookAddress, signal),
    );
    await db.withScope({ orgId, clientIds: [clientId], userId: null }, (tx) =>
      markWebhooksChecked(tx, storeId),
    );
    if (missing > 0) logger.info("store subscriptions made", { storeId, count: missing });
  } catch (error) {
    if (!(error instanceof ConnectorError)) throw error;
    logger.error("store subscriptions not checked", { storeId, code: error.code });
  }
}

const storeSchema = z.object({ org_id: z.uuid(), client_id: z.uuid(), store_id: z.uuid() });

/**
 * `channels.poll-stores` (spec 0026 AC-10): every 15 minutes one run for each store that is
 * active and connected, from `app.stores_to_poll()`, over every org. One with a run in progress
 * waits for the next round, and so does one that could not be started.
 */
export async function pollStores(
  { db }: ChannelContext,
  relayConnectionString: string,
  logger: WorkerLogger,
  signal?: AbortSignal,
): Promise<void> {
  const stores = await findOverAllOrgs(relayConnectionString, logger, {
    name: "pns-store-poll",
    text: "select org_id, client_id, store_id from app.stores_to_poll($1::uuid, $2)",
    row: storeSchema,
    idOf: (row) => row.store_id,
  });
  const count = { stores: stores.length, started: 0, busy: 0, failed: 0 };
  for (const { org_id: orgId, client_id: clientId, store_id: storeId } of stores) {
    signal?.throwIfAborted();
    try {
      await db.withScope({ orgId, clientIds: "all", userId: null }, (tx) =>
        startSyncRun(tx, { orgId, clientId, storeId }, { kind: "poll", startedBy: null }),
      );
      count.started++;
    } catch (error) {
      // Busy, or paused since the list was read.
      if (error instanceof ChannelRefusedError) count.busy++;
      else {
        count.failed++;
        logger.error("store poll not started", {
          storeId,
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    }
  }
  logger.info("store polls started", count);
}
