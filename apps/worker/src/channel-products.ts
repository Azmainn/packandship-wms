import {
  ChannelRefusedError,
  failRun,
  finishProductsRun,
  handleEventOnce,
  listOrdersToMatch,
  lockRunningRun,
  matchOrderToStore,
  saveVariantPage,
  storeAccess,
  type StoreRef,
  StoreTokenRefusedError,
} from "@pns/db";
import { ConnectorError, type VariantPage } from "@pns/integrations-shopify";
import { events, jobs } from "@pns/shared";
import { type ChannelContext, isRefusal, renewalWith } from "./channel-connection";
import type { WorkerLogger } from "./worker";

const ORDER_PAGE = 100;
/** As in `orders-recheck.ts`: an order locked for longer waits for the retry. */
const LOCK_TIMEOUT = "3s";

/** Which try of a job this is, so the last one can end what it could not finish. */
interface JobTry {
  signal?: AbortSignal | undefined;
  lastTry: boolean;
}

/**
 * Gives matched products to the waiting orders of a store, each in its own transaction
 * (spec 0022 AC-13). An order that fails does not stop the others; then the job fails and the
 * queue tries again. Safe to repeat: an order whose lines have their products is passed.
 */
async function matchOrders(
  { db }: ChannelContext,
  ref: StoreRef,
  logger: WorkerLogger,
  { mappingId, signal }: { mappingId?: string; signal?: AbortSignal | undefined },
): Promise<number> {
  const scope = { orgId: ref.orgId, clientIds: [ref.clientId], userId: null };
  let matched = 0;
  let failed = 0;
  let after: string | null = null;
  for (;;) {
    const page: string[] = await db.withScope(scope, (tx) =>
      listOrdersToMatch(tx, ref, {
        ...(mappingId === undefined ? {} : { mappingId }),
        after,
        limit: ORDER_PAGE,
      }),
    );
    for (const orderId of page) {
      signal?.throwIfAborted();
      try {
        const changed = await db.withScope(scope, async (tx) => {
          await tx.execute(`set local lock_timeout = '${LOCK_TIMEOUT}'`);
          return matchOrderToStore(tx, orderId, mappingId);
        });
        if (changed) matched++;
      } catch (error) {
        failed++;
        logger.error("order match failed", {
          orderId,
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    }
    after = page.at(-1) ?? null;
    if (page.length < ORDER_PAGE) break;
  }
  if (failed > 0) throw new Error(`${failed} orders of the store could not be matched`);
  return matched;
}

/**
 * One page of the store's variants. When the store does not accept the token, it is renewed once
 * and the page is asked for again: only a renewal that is refused disconnects the store. A new
 * token that is not accepted either is the answer's own error, and the store keeps its tokens.
 */
async function readPage(
  { db, protection, connector }: ChannelContext,
  ref: StoreRef,
  place: string | null,
): Promise<VariantPage> {
  const renewal = renewalWith(connector);
  const access = await storeAccess(db, protection, ref, renewal);
  try {
    return await connector.listVariants(access, place);
  } catch (error) {
    if (!isRefusal(error)) throw error;
    const rejected = access.accessToken;
    return connector.listVariants(
      await storeAccess(db, protection, ref, renewal, { rejected }),
      place,
    );
  }
}

/**
 * `channels.refresh-products` (spec 0022 AC-12): reads the store's variants page by page into
 * `sku_mappings`, matches them, and gives the matched products to the orders that wait for one.
 * Each page is saved with its place, so a retry goes on from there. An answer that will not change ends the run as failed; any other error is
 * tried again, and the last try ends the run, so it never blocks the next one.
 */
export async function refreshProducts(
  context: ChannelContext,
  data: unknown,
  logger: WorkerLogger,
  { signal, lastTry }: JobTry,
): Promise<void> {
  const { db } = context;
  const ev = jobs.channelsRefreshProducts.payload.parse(data);
  const { storeId, runId } = events["store.products_requested"].payload.parse(ev.payload);
  const { orgId, clientId } = ev;
  if (clientId === null) throw new Error("the event names no client");
  const ref = { orgId, clientId, storeId };
  // The whole org, so that the run is locked after its store (`lockRunningRun`).
  const scope = { orgId, clientIds: "all" as const, userId: null };
  const fail = (errorCode: string) =>
    db.withScope(scope, (tx) => failRun(tx, ref, { runId, kind: "products", errorCode }));

  try {
    let run = await db.withScope(scope, (tx) => lockRunningRun(tx, ref, runId, "products"));
    // `read` tells a run that has read its last page from one that has not started.
    let place = run?.cursor ?? null;
    let reading = run !== undefined && !(run.cursor === null && run.seen > 0);
    while (reading) {
      signal?.throwIfAborted();
      const page = await readPage(context, ref, place);
      const saved = await db.withScope(scope, (tx) => saveVariantPage(tx, ref, runId, page));
      place = page.next;
      reading = saved && place !== null;
    }
    run = await db.withScope(scope, (tx) => lockRunningRun(tx, ref, runId, "products"));
    if (run) {
      const orders = await matchOrders(context, ref, logger, { signal });
      await db.withScope(scope, (tx) => finishProductsRun(tx, ref, runId));
      logger.info("store products read", { storeId, runId, variants: run.seen, orders });
    }
  } catch (error) {
    // The store is disconnected, which has ended the run: nothing is left to do.
    if (error instanceof StoreTokenRefusedError || error instanceof ChannelRefusedError) {
      logger.info("store products not read", { storeId, runId, code: error.code });
      await fail(error.code);
    } else if (error instanceof ConnectorError && error.code !== "UNAVAILABLE") {
      logger.error("store products not read", { storeId, runId, code: error.code });
      await fail(error.code);
    } else {
      if (lastTry) await fail(error instanceof ConnectorError ? error.code : "INTERNAL");
      throw error;
    }
  }
  await db.withScope(scope, (tx) =>
    handleEventOnce(tx, jobs.channelsRefreshProducts.name, ev, () => Promise.resolve()),
  );
}

/** `channels.apply-mapping` (spec 0022 AC-13): one match by hand, for the open orders. */
export async function applyMapping(
  context: ChannelContext,
  data: unknown,
  logger: WorkerLogger,
  signal?: AbortSignal,
): Promise<void> {
  const ev = jobs.channelsApplyMapping.payload.parse(data);
  const { mappingId, storeId } = events["sku_mapping.matched"].payload.parse(ev.payload);
  const { orgId, clientId } = ev;
  if (clientId === null) throw new Error("the event names no client");
  const orders = await matchOrders(context, { orgId, clientId, storeId }, logger, {
    mappingId,
    signal,
  });
  logger.info("product match applied", { mappingId, storeId, orders });
  await context.db.withScope({ orgId, clientIds: [clientId], userId: null }, (tx) =>
    handleEventOnce(tx, jobs.channelsApplyMapping.name, ev, () => Promise.resolve()),
  );
}
