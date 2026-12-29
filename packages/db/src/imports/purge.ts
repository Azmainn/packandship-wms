import { and, eq, isNull, lt } from "drizzle-orm";
import { recordAudit } from "../audit";
import type { Tx } from "../database";
import { importJobs, importRows } from "../schema";
import { failImport, finishImport } from "./run";

/**
 * Empties a file whose 30 days ended before `before` (spec 0025 AC-9): its cells, and what is
 * plain text and may hold a customer's details. Counts, outcomes and the links to orders stay.
 * False when there was nothing to do. Waits for a batch of an import that still runs, and ends
 * that import itself, because its job may be lost: `failed` when a row was not tried yet.
 */
export async function purgeImport(tx: Tx, importId: string, before: Date): Promise<boolean> {
  const [job] = await tx
    .select({ orgId: importJobs.orgId, clientId: importJobs.clientId })
    .from(importJobs)
    .where(
      and(
        eq(importJobs.id, importId),
        isNull(importJobs.purgedAt),
        lt(importJobs.purgeAfter, before),
      ),
    )
    .for("update");
  if (!job) return false;
  // Both change only an import that runs.
  if (!(await finishImport(tx, importId))) await failImport(tx, importId, "ROWS_PURGED");
  await tx
    .update(importRows)
    .set({ cellsEnc: null, orderRef: null })
    .where(eq(importRows.jobId, importId));
  await tx
    .update(importJobs)
    .set({ fileName: "", header: [], purgedAt: new Date() })
    .where(eq(importJobs.id, importId));
  await recordAudit(tx, { action: "import.purged", ...job, targetId: importId });
  return true;
}
