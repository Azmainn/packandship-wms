import { createHash } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import type { PgBoss } from "pg-boss";
import { events, isEventType, type EventJob } from "@pns/shared";
import type { WorkerLogger } from "./worker";

/** Rows per pass and the pause between passes (spec 0006 AC-8). */
export const RELAY_BATCH = 100;
export const RELAY_INTERVAL_MS = 1000;

/** The same event and queue always give the same job id, so a resend adds no job. */
export function jobIdFor(eventId: string, queue: string): string {
  const h = createHash("sha256").update(`${eventId}:${queue}`).digest("hex");
  // Shaped as a version 8 (custom) UUID: pg-boss ids are uuid columns.
  const v = (8).toString(16) + h.slice(13, 16);
  const variant = ((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16) + h.slice(18, 20);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${v}-${variant}-${h.slice(20, 32)}`;
}

// A stuck row is retried every pass; log it once per process, not once a second.
const warned = new Set<string>();
function warnOnce(
  logger: WorkerLogger,
  eventId: string,
  message: string,
  meta: Record<string, unknown>,
): void {
  if (warned.has(eventId)) return;
  if (warned.size > 10_000) warned.clear();
  warned.add(eventId);
  logger.error(message, { eventId, ...meta });
}

interface OutboxRow {
  id: string;
  org_id: string;
  client_id: string | null;
  type: string;
  payload: Record<string, unknown>;
}

/**
 * One relay pass as `pns_relay`: take up to `RELAY_BATCH` unsent rows (SKIP LOCKED, so
 * two relays never take the same row), send each routed job in the same transaction,
 * mark the rows sent and commit. A crash before commit leaves them for the next pass.
 * Rows of an unknown type, or whose send fails, stay unsent. Returns how many rows it
 * marked sent.
 */
export async function relayOnce(pool: Pool, boss: PgBoss, logger: WorkerLogger): Promise<number> {
  const client: PoolClient = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<OutboxRow>(
      `SELECT id, org_id, client_id, type, payload FROM outbox
        WHERE sent_at IS NULL ORDER BY occurred_at, id
        LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [RELAY_BATCH],
    );
    const db = { executeSql: (text: string, values?: unknown[]) => client.query(text, values) };
    const sent: string[] = [];
    for (const row of rows) {
      // Unknown type (say, a newer API than this worker): leave it unsent for a
      // worker that knows it, never drop it.
      if (!isEventType(row.type)) {
        warnOnce(logger, row.id, "outbox event type not in the registry", { type: row.type });
        continue;
      }
      // One savepoint per row: a row that fails to send stays unsent and the rest
      // of the batch still goes out.
      await client.query("SAVEPOINT relay_row");
      try {
        for (const queue of events[row.type].routes) {
          const data: EventJob = {
            eventId: row.id,
            queue,
            orgId: row.org_id,
            clientId: row.client_id,
            type: row.type,
            payload: row.payload,
          };
          await boss.send(queue, data, { id: jobIdFor(row.id, queue), db });
        }
        await client.query("RELEASE SAVEPOINT relay_row");
        sent.push(row.id);
      } catch (error) {
        await client.query("ROLLBACK TO SAVEPOINT relay_row");
        warnOnce(logger, row.id, "outbox event could not be sent", {
          type: row.type,
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    }
    if (sent.length > 0) {
      await client.query("UPDATE outbox SET sent_at = now() WHERE id = ANY($1::uuid[])", [sent]);
    }
    await client.query("COMMIT");
    return sent.length;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export interface RunningRelay {
  stop(): Promise<void>;
}

/** Runs `relayOnce` about every second until stopped; a failed pass is logged and retried. */
export function startRelay(
  connectionString: string,
  boss: PgBoss,
  logger: WorkerLogger,
  intervalMs = RELAY_INTERVAL_MS,
): RunningRelay {
  const pool = new Pool({ connectionString, max: 2, application_name: "pns-relay" });
  pool.on("error", (err) => logger.error("relay pool error", { message: err.message }));
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> = Promise.resolve();
  const tick = () => {
    current = (async () => {
      try {
        // Keep going while full batches come back, then wait.
        while (!stopped && (await relayOnce(pool, boss, logger)) === RELAY_BATCH);
      } catch (error) {
        logger.error("relay pass failed", {
          message: error instanceof Error ? error.message : "unknown",
        });
      }
      if (!stopped) timer = setTimeout(tick, intervalMs);
    })();
  };
  tick();
  return {
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      await current;
      await pool.end();
    },
  };
}
