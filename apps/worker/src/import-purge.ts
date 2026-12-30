import { type Database, purgeImport } from "@pns/db";
import { Client } from "pg";
import { z } from "zod";
import type { WorkerLogger } from "./worker";

const PAGE = 100;

const dueSchema = z.object({ org_id: z.uuid(), client_id: z.uuid(), job_id: z.uuid() });

/**
 * `imports.purge` (spec 0025 AC-9): once a day the order files uploaded over 30 days ago are
 * emptied, each in its own transaction under its own org and client. They come from
 * `app.imports_to_purge()`, over every org, on a connection as `pns_relay` that is closed before
 * the first one. One that fails does not stop the others; the job then fails, so the queue tries
 * again and says so when it gives up: a customer's details must not stay unseen.
 */
export async function purgeImports(
  db: Database,
  relayConnectionString: string,
  logger: WorkerLogger,
  signal?: AbortSignal,
): Promise<void> {
  const before = new Date();
  const due: z.infer<typeof dueSchema>[] = [];
  const client = new Client({
    connectionString: relayConnectionString,
    application_name: "pns-import-purge",
    connectionTimeoutMillis: 5_000,
    statement_timeout: 60_000,
  });
  // A socket error must fail the job, not end the process.
  client.on("error", (err) =>
    logger.error("import purge connection error", { error: err.message }),
  );
  await client.connect();
  try {
    for (;;) {
      const { rows } = await client.query(
        "select org_id, client_id, job_id from app.imports_to_purge($1, $2::uuid, $3)",
        [before, due.at(-1)?.job_id ?? null, PAGE],
      );
      due.push(...z.array(dueSchema).parse(rows));
      if (rows.length < PAGE) break;
    }
  } finally {
    await client.end();
  }

  const count = { due: due.length, purged: 0, failed: 0 };
  for (const { org_id: orgId, client_id: clientId, job_id: importId } of due) {
    signal?.throwIfAborted();
    try {
      const scope = { orgId, clientIds: [clientId], userId: null };
      if (await db.withScope(scope, (tx) => purgeImport(tx, importId, before))) count.purged++;
    } catch (error) {
      count.failed++;
      logger.error("order file not purged", {
        importId,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  logger.info("order files purged", count);
  if (count.failed > 0) throw new Error(`${count.failed} order files could not be purged`);
}
