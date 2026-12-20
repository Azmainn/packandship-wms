import { PgBoss } from "pg-boss";
import { jobs, type JobQueue, type SendOptions } from "@pns/shared";
import { DEAD_LETTER_QUEUE, queueDefinitions } from "./queues";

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
  /** Postgres schema for pg-boss tables. Default `pgboss`; tests use their own. */
  schema?: string;
}

export interface RunningWorker {
  queue: JobQueue;
  stop(): Promise<void>;
}

/**
 * Starts pg-boss on our Postgres and registers the handlers. Today the API calls it
 * in-process (WORKER_IN_PROCESS=true, ADR 0003). Splitting out later: run `main.ts`
 * as its own service and set WORKER_IN_PROCESS=false, so the API only sends.
 */
export async function startWorker(options: StartWorkerOptions): Promise<RunningWorker> {
  const { logger } = options;
  const boss = new PgBoss({
    connectionString: options.connectionString,
    max: options.poolMax,
    application_name: "pns-worker",
    schema: options.schema ?? "pgboss",
  });
  // pg-boss reports background errors through this event; without a listener they would throw.
  boss.on("error", (err: Error) => logger.error("pg-boss error", { message: err.message }));

  await boss.start();
  await boss.createQueue(DEAD_LETTER_QUEUE);
  for (const def of queueDefinitions) {
    await boss.createQueue(def.name, { ...def.options });
  }

  if (options.consume ?? true) {
    await boss.work(jobs.noop.name, async (batch) => {
      for (const job of batch) {
        const payload = jobs.noop.payload.parse(job.data);
        logger.info("noop job handled", { jobId: job.id, note: payload.note });
      }
    });
    logger.info("worker started", { queues: queueDefinitions.map((q) => q.name) });
  }

  let started = true;
  const queue: JobQueue = {
    async send(job, payload, sendOptions?: SendOptions) {
      const data = job.payload.parse(payload);
      return boss.send(job.name, data, sendOptions?.singletonKey ? { singletonKey: sendOptions.singletonKey } : {});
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
