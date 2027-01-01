import { Client } from "pg";
import { PgBoss, type JobWithMetadata } from "pg-boss";
import { Database, handleEventOnce } from "@pns/db";
import { jobs, type ErrorReporter, type JobQueue } from "@pns/shared";
import { DEAD_LETTER_QUEUE, PGBOSS_SCHEMA, queueDefinitions } from "./queues";
import { startRelay, type RunningRelay } from "./relay";
import { allQueueNames } from "./setup";
import { runAuthCleanup } from "./auth-cleanup";
import { backfillOrders } from "./channel-backfill";
import type { ChannelWork } from "./channel-connection";
import { applyMapping, refreshProducts } from "./channel-products";
import { purgePayloads } from "./channel-purge";
import { pollStores, syncStore } from "./channel-sync";
import { renewStoreTokens } from "./channel-tokens";
import { processWebhook } from "./channel-webhook";
import { cleanHandler } from "./clean-handler";
import { importFile } from "./import-file";
import { purgeImports } from "./import-purge";
import { recheckClientOrders } from "./orders-recheck";
import { runStockCheck } from "./stock-check";
import { settleOrders, settleSku } from "./stock-settle";
import { SWEEP_PENDING_MAX, sweepStock } from "./stock-sweep";

export interface WorkerLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export interface StartWorkerOptions {
  connectionString: string;
  poolMax: number;
  logger: WorkerLogger;
  /**
   * `true` (default) registers the queue handlers. `false` starts a send-only
   * client, for an API process when the worker runs as its own service.
   */
  consume?: boolean;
  /**
   * The `pns_relay` login (spec 0006). Required when consuming: the relay runs in
   * the same process as the handlers.
   */
  relayConnectionString?: string | undefined;
  /**
   * The `pns_auth` login (ADR 0005). Required when consuming: the daily auth sweep
   * opens one short lived connection with it and closes it after the job.
   */
  authConnectionString?: string | undefined;
  /**
   * The data keys and the sales channel connector (spec 0022). Without them the channel queues
   * are not read; both real processes give them.
   */
  channels?: ChannelWork;
  /** Where dead letters are reported; defaults to an error log line. */
  reporter?: ErrorReporter;
}

/** Thrown at start when a queue the app uses doesn't exist yet. */
export class MissingQueueError extends Error {
  constructor(public readonly queue: string) {
    super(`Queue "${queue}" does not exist. Run \`pnpm db:migrate\` to create it.`);
    this.name = "MissingQueueError";
  }
}

export interface RunningWorker {
  queue: JobQueue;
  stop(): Promise<void>;
}

/**
 * Starts pg-boss on our Postgres and registers the handlers. It connects as the
 * app login (`pns_app`), so it never installs, migrates or creates anything:
 * `pnpm db:migrate` does that as the migrator (spec 0003), and a missing queue
 * fails the start.
 *
 * Today the API calls it in-process (WORKER_IN_PROCESS=true, ADR 0003). Splitting
 * out later: run `main.ts` as its own service and set WORKER_IN_PROCESS=false, so
 * the API only sends.
 */
export async function startWorker(options: StartWorkerOptions): Promise<RunningWorker> {
  const { logger } = options;
  const boss = new PgBoss({
    connectionString: options.connectionString,
    max: options.poolMax,
    application_name: "pns-worker",
    schema: PGBOSS_SCHEMA,
    migrate: false,
    createSchema: false,
    // REINDEX needs table ownership, which the app login doesn't have. Index bloat
    // still shows as a pg-boss warning; the operator reindexes as the migrator.
    reindex: false,
  });
  // pg-boss reports background errors through this event; without a listener they would throw.
  boss.on("error", (err: Error) => logger.error("pg-boss error", { error: err.message }));

  await boss.start();
  try {
    for (const name of allQueueNames()) {
      if (!(await boss.getQueue(name))) throw new MissingQueueError(name);
    }
  } catch (error) {
    await boss.stop({ graceful: false });
    throw error;
  }

  const consume = options.consume ?? true;
  if (consume && !options.relayConnectionString) {
    await boss.stop({ graceful: false });
    throw new Error("DATABASE_RELAY_URL is required where the worker consumes (spec 0006)");
  }
  if (consume && !options.authConnectionString) {
    await boss.stop({ graceful: false });
    throw new Error("DATABASE_AUTH_URL is required where the worker consumes (ADR 0005)");
  }
  // The log line is always written; a reporter (Sentry, in the API) is in addition.
  const reporter: ErrorReporter = {
    report: (message, context) => {
      logger.error(message, context);
      options.reporter?.report(message, context);
    },
  };
  let db: Database | undefined;
  let relay: RunningRelay | undefined;

  if (consume) {
    db = new Database({
      connectionString: options.connectionString,
      poolMax: 2,
      applicationName: "pns-worker-consumers",
      onConnectionLost: (error) =>
        logger.error("worker database connection lost", { error: error.message }),
    });
    const consumers = db;
    // pg-boss takes one job every 2 seconds unless told otherwise: fine for these test and
    // daily queues. A queue with real traffic sets `batchSize` and `burstWhenBatchFull`.
    await boss.work(
      jobs.eventProbe.name,
      cleanHandler(async (batch) => {
        for (const job of batch) {
          const ev = jobs.eventProbe.payload.parse(job.data);
          const scope = {
            orgId: ev.orgId,
            clientIds: ev.clientId ? [ev.clientId] : ("all" as const),
            userId: null,
          };
          const first = await consumers.withScope(scope, (tx) =>
            handleEventOnce(tx, jobs.eventProbe.name, ev, () => Promise.resolve()),
          );
          logger.info("event probe handled", { eventId: ev.eventId, first });
        }
      }),
    );
    await boss.work(
      jobs.ordersRecheckClient.name,
      cleanHandler(async (batch) => {
        for (const job of batch) await recheckClientOrders(consumers, job.data, logger, job.signal);
      }),
    );
    // Spec 0021. A big import sends thousands of orders at once, so this queue is read in
    // batches and at once again while they come back full.
    await boss.work(
      jobs.stockSettleOrder.name,
      { batchSize: 20, pollingIntervalSeconds: 0.5, burstWhenBatchFull: true },
      cleanHandler((batch) => settleOrders(consumers, batch, logger)),
    );
    // One product at a time, and the next at once while any wait: a count of stock sends one
    // job for each line.
    await boss.work(
      jobs.stockSettleSku.name,
      { pollingIntervalSeconds: 1, burstWhenBatchFull: true },
      cleanHandler(async (batch) => {
        for (const job of batch) await settleSku(consumers, job.data, logger, reporter, job.signal);
      }),
    );
    // Spec 0006 AC-10: a job out of retries lands here; say so loudly, without payload values.
    // pg-boss keeps the source queue and original job id on the dead letter copy
    // (metadata), so every queue reports its name, even jobs with no data.
    await boss.work(
      DEAD_LETTER_QUEUE,
      { includeMetadata: true },
      cleanHandler((batch: JobWithMetadata<unknown>[]) => {
        for (const job of batch) {
          const data = (job.data ?? {}) as { eventId?: unknown; queue?: unknown };
          reporter.report("job dead lettered", {
            jobId: job.sourceId ?? job.id,
            queue: job.sourceName ?? (typeof data.queue === "string" ? data.queue : null),
            eventId: typeof data.eventId === "string" ? data.eventId : null,
          });
        }
        return Promise.resolve();
      }),
    );
    await boss.work(
      jobs.noop.name,
      cleanHandler((batch) => {
        for (const job of batch) {
          const payload = jobs.noop.payload.parse(job.data);
          logger.info("noop job handled", { jobId: job.id, note: payload.note });
        }
        return Promise.resolve();
      }),
    );
    const authUrl = options.authConnectionString!;
    await boss.work(
      jobs.authCleanup.name,
      cleanHandler(async () => {
        // Its own connection as pns_auth, only for the job, so no pool stays open for a
        // daily sweep (spec 0009, connection budget).
        const client = new Client({
          connectionString: authUrl,
          application_name: "pns-auth-cleanup",
          connectionTimeoutMillis: 5_000,
        });
        // A socket error mid sweep must fail the job, not end the process (the worker
        // can run inside the API).
        client.on("error", (err) =>
          logger.error("auth cleanup connection error", { error: err.message }),
        );
        await client.connect();
        try {
          const [sessions, verifications, lockouts, rateLimits] = await runAuthCleanup({
            executeSql: (text, values) => client.query(text, values),
          });
          logger.info("auth cleanup done", { sessions, verifications, lockouts, rateLimits });
        } finally {
          await client.end();
        }
      }),
    );
    const relayUrl = options.relayConnectionString!;
    await boss.work(
      jobs.stockCheckLedger.name,
      cleanHandler(async (batch) => {
        for (const job of batch) {
          await runStockCheck(relayUrl, logger, reporter, { signal: job.signal });
        }
      }),
    );
    await boss.work(
      jobs.stockSweepPending.name,
      cleanHandler(async (batch) => {
        for (const { signal } of batch) {
          await sweepStock(consumers, relayUrl, ["pending"], {
            logger,
            signal,
            max: SWEEP_PENDING_MAX,
          });
        }
      }),
    );
    await boss.work(
      jobs.stockSweepNightly.name,
      cleanHandler(async (batch) => {
        for (const { signal } of batch) {
          await sweepStock(consumers, relayUrl, ["stale", "awaiting"], { logger, signal });
        }
      }),
    );
    if (options.channels) {
      const channels = { db: consumers, ...options.channels };
      await boss.work(
        jobs.channelsRefreshProducts.name,
        { includeMetadata: true, pollingIntervalSeconds: 5 },
        cleanHandler(async (batch: JobWithMetadata<unknown>[]) => {
          for (const job of batch) {
            await refreshProducts(channels, job.data, logger, {
              signal: job.signal,
              lastTry: job.retryCount >= job.retryLimit,
            });
          }
        }),
      );
      await boss.work(
        jobs.channelsBackfillOrders.name,
        { includeMetadata: true, pollingIntervalSeconds: 5 },
        cleanHandler(async (batch: JobWithMetadata<unknown>[]) => {
          for (const job of batch) {
            await backfillOrders(channels, job.data, logger, {
              signal: job.signal,
              lastTry: job.retryCount >= job.retryLimit,
            });
          }
        }),
      );
      await boss.work(
        jobs.channelsApplyMapping.name,
        { burstWhenBatchFull: true },
        cleanHandler(async (batch) => {
          for (const job of batch) await applyMapping(channels, job.data, logger, job.signal);
        }),
      );
      await boss.work(
        jobs.channelsRenewTokens.name,
        { pollingIntervalSeconds: 10 },
        cleanHandler(async (batch) => {
          for (const job of batch) await renewStoreTokens(channels, relayUrl, logger, job.signal);
        }),
      );
      // Spec 0026. One at a time, and the next at once while any wait: an order is here within a
      // minute of its message.
      await boss.work(
        jobs.channelsProcessWebhook.name,
        { includeMetadata: true, burstWhenBatchFull: true },
        cleanHandler(async (batch: JobWithMetadata<unknown>[]) => {
          for (const job of batch) {
            await processWebhook(channels, job.data, logger, {
              signal: job.signal,
              lastTry: job.retryCount >= job.retryLimit,
            });
          }
        }),
      );
      await boss.work(
        jobs.channelsSyncStore.name,
        { includeMetadata: true, pollingIntervalSeconds: 5, burstWhenBatchFull: true },
        cleanHandler(async (batch: JobWithMetadata<unknown>[]) => {
          for (const job of batch) {
            await syncStore(channels, job.data, logger, {
              signal: job.signal,
              lastTry: job.retryCount >= job.retryLimit,
            });
          }
        }),
      );
      await boss.work(
        jobs.channelsPollStores.name,
        { pollingIntervalSeconds: 10 },
        cleanHandler(async (batch) => {
          for (const job of batch) await pollStores(channels, relayUrl, logger, job.signal);
        }),
      );
      // Spec 0025: the rows are encrypted, so this queue needs the data keys too.
      await boss.work(
        jobs.ordersImportFile.name,
        { includeMetadata: true },
        cleanHandler(async (batch: JobWithMetadata<unknown>[]) => {
          for (const job of batch) {
            await importFile(channels, job.data, logger, {
              signal: job.signal,
              lastTry: job.retryCount >= job.retryLimit,
            });
          }
        }),
      );
    }
    await boss.work(
      jobs.importsPurge.name,
      { pollingIntervalSeconds: 10 },
      cleanHandler(async (batch) => {
        for (const { signal } of batch) await purgeImports(consumers, relayUrl, logger, signal);
      }),
    );
    await boss.work(
      jobs.channelsPurgePayloads.name,
      { pollingIntervalSeconds: 10 },
      cleanHandler(async (batch) => {
        for (const { signal } of batch) await purgePayloads(consumers, relayUrl, logger, signal);
      }),
    );
    relay = startRelay(relayUrl, boss, logger);
    logger.info("worker started", { queues: queueDefinitions.map((q) => q.name) });
  }

  let started = true;
  const queue: JobQueue = {
    async send(job, payload) {
      return boss.send(job.name, job.payload.parse(payload));
    },
    async isHealthy() {
      if (!started) return false;
      try {
        return (await boss.getQueue(jobs.noop.name)) !== null;
      } catch {
        return false;
      }
    },
  };

  return {
    queue,
    async stop() {
      started = false;
      try {
        await relay?.stop();
      } finally {
        try {
          await boss.stop({ graceful: true, timeout: 10_000 });
        } finally {
          await db?.close();
        }
      }
    },
  };
}
