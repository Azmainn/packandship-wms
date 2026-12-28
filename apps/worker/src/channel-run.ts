import {
  ChannelRefusedError,
  failRun,
  storeAccess,
  type StoreRef,
  StoreTokenRefusedError,
} from "@pns/db";
import { ConnectorError, type ShopAccess } from "@pns/integrations-shopify";
import type { SyncRunKind } from "@pns/shared";
import { type ChannelContext, isRefusal, renewalWith } from "./channel-connection";
import type { WorkerLogger } from "./worker";

/** Which try of a job this is, so the last one can end what it could not finish. */
export interface JobTry {
  signal?: AbortSignal | undefined;
  lastTry: boolean;
}

/**
 * One call to a store. When the store does not accept the token, it is renewed once and the call
 * is made again: only a renewal that is refused disconnects the store. A new token that is not
 * accepted either is the answer's own error, and the store keeps its tokens.
 */
export async function askStore<T>(
  { db, protection, connector }: ChannelContext,
  ref: StoreRef,
  call: (access: ShopAccess) => Promise<T>,
): Promise<T> {
  const renewal = renewalWith(connector);
  const access = await storeAccess(db, protection, ref, renewal);
  try {
    return await call(access);
  } catch (error) {
    if (!isRefusal(error)) throw error;
    const rejected = access.accessToken;
    return call(await storeAccess(db, protection, ref, renewal, { rejected }));
  }
}

/**
 * Does the work of a run (spec 0022 AC-12, AC-18). An answer that will not change ends the run
 * as failed; any other error is tried again by the queue, and the last try ends the run, so it
 * never blocks the next one.
 */
export async function endingRun(
  { db }: ChannelContext,
  ref: StoreRef,
  { runId, kind, lastTry }: { runId: string; kind: SyncRunKind; lastTry: boolean },
  logger: WorkerLogger,
  work: () => Promise<void>,
): Promise<void> {
  const { orgId, storeId } = ref;
  const fail = (errorCode: string) =>
    db.withScope({ orgId, clientIds: "all", userId: null }, (tx) =>
      failRun(tx, ref, { runId, kind, errorCode }),
    );
  try {
    await work();
  } catch (error) {
    // The store is disconnected, which has ended the run: nothing is left to do.
    if (error instanceof StoreTokenRefusedError || error instanceof ChannelRefusedError) {
      logger.info("store not read", { storeId, runId, kind, code: error.code });
      await fail(error.code);
    } else if (error instanceof ConnectorError && error.code !== "UNAVAILABLE") {
      logger.error("store not read", { storeId, runId, kind, code: error.code });
      await fail(error.code);
    } else {
      if (lastTry) await fail(error instanceof ConnectorError ? error.code : "INTERNAL");
      throw error;
    }
  }
}
