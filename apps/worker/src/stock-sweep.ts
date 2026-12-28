import type { Database } from "@pns/db";
import { Client } from "pg";
import { z } from "zod";
import { logOrderFailure, settleOne } from "./stock-settle";
import type { WorkerLogger } from "./worker";

const PAGE = 100;
/** The most one run of the 5 minute sweep settles; the next run goes on. */
export const SWEEP_PENDING_MAX = 2_000;
/** One page is a short read, also of the nightly kinds that look at every reservation. */
const READ_TIMEOUT_MS = 60_000;

const orderSchema = z.object({
  org_id: z.uuid(),
  client_id: z.uuid(),
  order_id: z.uuid(),
  placed_at: z.string(),
});

interface SweepOptions {
  logger: WorkerLogger;
  signal?: AbortSignal;
  /** At most this many orders of each kind. */
  max?: number;
}

/**
 * The two stock sweeps (spec 0021 AC-18): they repeat the settle that a lost message, a job out
 * of retries or a deploy with two versions would have caused. `pending`: orders that wait for a
 * stock answer. `stale`: orders that disagree with their rows. `awaiting`: every order that
 * waits for stock.
 *
 * The orders come from `app.orders_to_settle()`, over every org, on a connection as `pns_relay`
 * that is closed afterwards. Each is settled as the app login, for its client alone, in its own
 * transaction. One that fails is logged and left for the next run.
 */
export async function sweepStock(
  db: Database,
  relayConnectionString: string,
  kinds: readonly ("pending" | "stale" | "awaiting")[],
  { logger, signal, max = Infinity }: SweepOptions,
): Promise<void> {
  const client = new Client({
    connectionString: relayConnectionString,
    application_name: "pns-stock-sweep",
    connectionTimeoutMillis: 5_000,
    statement_timeout: READ_TIMEOUT_MS,
  });
  // A socket error mid sweep must fail the job, not end the process.
  client.on("error", (err) => logger.error("stock sweep connection error", { error: err.message }));
  await client.connect();
  try {
    for (const kind of kinds) {
      const count = { seen: 0, reserved: 0, short: 0, released: 0, failed: 0 };
      let after: { placed_at: string; order_id: string } | undefined;
      while (count.seen < max) {
        const limit = Math.min(PAGE, max - count.seen);
        const { rows } = await client.query(
          `select org_id, client_id, order_id, placed_at::text
             from app.orders_to_settle($1, $2::timestamptz, $3::uuid, $4)`,
          [kind, after?.placed_at ?? null, after?.order_id ?? null, limit],
        );
        const page = z.array(orderSchema).parse(rows);
        for (const { org_id: orgId, client_id: clientId, order_id: orderId } of page) {
          signal?.throwIfAborted();
          count.seen++;
          try {
            const { outcome } = await settleOne(db, { orgId, clientId, orderId });
            if (outcome === "reserved" || outcome === "short" || outcome === "released") {
              count[outcome]++;
            }
          } catch (error) {
            count.failed++;
            logOrderFailure(logger, orderId, error);
          }
        }
        after = page.at(-1);
        if (page.length < limit) break;
      }
      logger.info("stock sweep done", { kind, ...count });
    }
  } finally {
    await client.end();
  }
}
