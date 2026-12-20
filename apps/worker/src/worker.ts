import { PgBoss } from "pg-boss";
import { jobs, type JobQueue } from "@pns/shared";
import { PGBOSS_SCHEMA, queueDefinitions } from "./queues";
import { allQueueNames } from "./setup";
import { runAuthCleanup } from "./auth-cleanup";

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
  boss.on("error", (err: Error) => logger.error("pg-boss error", { message: err.message }));

  await boss.start();
  try {
    for (const name of allQueueNames()) {
      if (!(await boss.getQueue(name))) throw new MissingQueueError(name);
    }
  } catch (error) {
    await boss.stop({ graceful: false });
    throw error;
  }

  if (options.consume ?? true) {
    await boss.work(jobs.noop.name, (batch) => {
      for (const job of batch) {
        const payload = jobs.noop.payload.parse(job.data);
        logger.info("noop job handled", { jobId: job.id, note: payload.note });
      }
      return Promise.resolve();
    });
    await boss.work(jobs.authCleanup.name, async () => {
      const [sessions, verifications, lockouts, rateLimits] = await runAuthCleanup(boss.getDb());
      logger.info("auth cleanup done", { sessions, verifications, lockouts, rateLimits });
    });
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
      await boss.stop({ graceful: true, timeout: 10_000 });
    },
  };
}
