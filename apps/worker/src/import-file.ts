import {
  type Database,
  type DataProtection,
  failImport,
  finishImport,
  handleEventOnce,
  type ImportBatch,
  readImport,
  runImportBatch,
} from "@pns/db";
import { events, jobs } from "@pns/shared";
import type { WorkerLogger } from "./worker";

/** What went wrong with one order, by code: the error's own text could hold a cell. */
function reasonOf(error: unknown) {
  const { code, cause } = error as { code?: unknown; cause?: { code?: unknown } | undefined };
  const state = cause?.code ?? code;
  return {
    error: error instanceof Error ? error.name : "unknown",
    code: typeof state === "string" ? state : null,
  };
}

/**
 * `orders.import-file` (spec 0025 AC-6, AC-7, AC-10): makes the orders of a started file, 100 in
 * a transaction, as the system and under the import's own org and client. A repeated delivery or
 * a retry goes on with the rows not tried yet, and finds nothing once the import has ended. An
 * order that fails does not stop the others; the job then fails and the queue tries again. The
 * last try marks the import `failed`, so a person can start it again. `signal` ends the job
 * between two batches.
 */
export async function importFile(
  { db, protection }: { db: Database; protection: DataProtection },
  data: unknown,
  logger: WorkerLogger,
  { signal, lastTry }: { signal?: AbortSignal | undefined; lastTry: boolean },
): Promise<void> {
  const ev = jobs.ordersImportFile.payload.parse(data);
  const { importId } = events["import.started"].payload.parse(ev.payload);
  const { orgId, clientId } = ev;
  if (clientId === null) throw new Error("the event names no client");
  const scope = { orgId, clientIds: [clientId], userId: null };

  try {
    let created = 0;
    let failed = 0;
    let after: number | null = 0;
    while (after !== null) {
      signal?.throwIfAborted();
      const from: number = after;
      const batch: ImportBatch = await db.withScope(scope, (tx) =>
        runImportBatch(tx, protection, importId, from),
      );
      created += batch.created;
      failed += batch.failures.length;
      for (const failure of batch.failures) {
        logger.error("order of a file not imported", { importId, ...reasonOf(failure) });
      }
      after = batch.next;
    }
    if (failed > 0) throw new Error(`${failed} orders of the file could not be imported`);
    const { done, status } = await db.withScope(scope, async (tx) => ({
      done: await finishImport(tx, importId),
      status: (await readImport(tx, importId))?.status,
    }));
    // Rows are left that this job did not see. Right when a second job is at work; alone, nobody
    // goes on with them.
    if (status === "importing") logger.error("order file left unfinished", { importId, created });
    else logger.info("order file imported", { importId, created, done });
  } catch (error) {
    if (lastTry) {
      await db.withScope(scope, (tx) => failImport(tx, importId, "INTERNAL_ERROR"));
    }
    throw error;
  }
  await db.withScope(scope, (tx) =>
    handleEventOnce(tx, jobs.ordersImportFile.name, ev, () => Promise.resolve()),
  );
}
