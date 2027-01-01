import {
  ChannelRefusedError,
  failRun,
  storeAccess,
  type StoreRef,
  StoreTokenRefusedError,
} from "@pns/db";
import { ConnectorError, type ShopAccess } from "@pns/integrations-shopify";
import type { SyncRunKind } from "@pns/shared";
import { Client } from "pg";
import { z } from "zod";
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

const PAGE = 100;

/**
 * Every row of a finder, a function of ours that reads over every org and answers ids only, page
 * by page after the last one's id. On a connection as `pns_relay` that is closed before the work
 * starts.
 */
export async function findOverAllOrgs<T extends z.ZodType>(
  relayConnectionString: string,
  logger: WorkerLogger,
  finder: {
    name: string;
    /** Takes the id to go on after as `$1` and the page's size as `$2`. */
    text: string;
    params?: unknown[];
    row: T;
    idOf: (row: z.output<T>) => string;
  },
): Promise<z.output<T>[]> {
  const found: z.output<T>[] = [];
  const client = new Client({
    connectionString: relayConnectionString,
    application_name: finder.name,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 60_000,
  });
  // A socket error must fail the job, not end the process.
  client.on("error", (err) =>
    logger.error("finder connection error", { finder: finder.name, error: err.message }),
  );
  await client.connect();
  try {
    for (;;) {
      const last = found.at(-1);
      const after = last === undefined ? null : finder.idOf(last);
      const { rows } = await client.query(finder.text, [after, PAGE, ...(finder.params ?? [])]);
      found.push(...z.array(finder.row).parse(rows));
      if (rows.length < PAGE) return found;
    }
  } finally {
    await client.end();
  }
}
