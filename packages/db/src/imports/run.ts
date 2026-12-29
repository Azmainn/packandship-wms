import { missingImportFields } from "@pns/domain";
import type { ImportReason } from "@pns/shared";
import { and, eq, sql } from "drizzle-orm";
import { emitEvent, recordAudit } from "../audit";
import type { Tx } from "../database";
import { importOrder, ImportRefusedError } from "../orders/index";
import type { DataProtection } from "../protection";
import { importJobs, importRows } from "../schema";
import { ImportJobError } from "./errors";
import { type ImportJobRow, readCells } from "./jobs";
import { readFileOrders, readImportTarget } from "./plan";

/** Orders in one transaction. A rename of the store waits for them (spec 0015). */
const BATCH_ORDERS = 100;

/** Locked, so a start, a batch, the end and the purge of one import never cross. */
async function lockImport(tx: Tx, importId: string): Promise<ImportJobRow | undefined> {
  const [job] = await tx.select().from(importJobs).where(eq(importJobs.id, importId)).for("update");
  return job;
}

/**
 * Starts an import, or starts again one that failed (spec 0025 AC-6, AC-10): the event sends its
 * job. One that is done stays as it is. Of two starts at once the second is refused, so no
 * request key is needed. The caller's route checks `orders.create`; row level security limits
 * the client. Undefined when this scope does not see it.
 */
export async function startImport(
  tx: Tx,
  importId: string,
): Promise<{ job: ImportJobRow; started: boolean } | undefined> {
  const job = await lockImport(tx, importId);
  if (!job) return undefined;
  if (job.purgedAt) throw new ImportJobError("ROWS_PURGED");
  if (job.status === "importing") throw new ImportJobError("IMPORT_RUNNING");
  if (job.status === "done") return { job, started: false };
  if (missingImportFields(job.mapping).length > 0) throw new ImportJobError("MAPPING_INCOMPLETE");
  const [started] = await tx
    .update(importJobs)
    .set({ status: "importing", startedAt: new Date(), finishedAt: null, errorCode: null })
    .where(eq(importJobs.id, importId))
    .returning();
  if (!started) throw new Error("import update returned no row");
  const { orgId, clientId, rowCount } = started;
  await recordAudit(tx, {
    action: "import.started",
    orgId,
    clientId,
    targetId: importId,
    details: { rowCount },
  });
  await emitEvent(tx, { type: "import.started", orgId, clientId, payload: { importId } });
  return { job: started, started: true };
}

/** Ends an import that runs with a code (AC-10). Its rows not tried yet stay `pending`. */
export async function failImport(tx: Tx, importId: string, errorCode: string): Promise<void> {
  await tx
    .update(importJobs)
    .set({ status: "failed", errorCode, finishedAt: new Date() })
    .where(and(eq(importJobs.id, importId), eq(importJobs.status, "importing")));
}

/** Ends an import that runs and has tried every row. False when it has not, or is not running. */
export async function finishImport(tx: Tx, importId: string): Promise<boolean> {
  const done = await tx
    .update(importJobs)
    .set({ status: "done", finishedAt: new Date() })
    .where(
      and(
        eq(importJobs.id, importId),
        eq(importJobs.status, "importing"),
        sql`not exists (select 1 from ${importRows} r
                         where r.job_id = ${importId}::uuid and r.outcome = 'pending')`,
      ),
    )
    .returning({ id: importJobs.id });
  return done.length > 0;
}

/** The next orders of the file with a row not tried yet, by their first such row after `after`. */
async function nextReferences(tx: Tx, importId: string, after: number) {
  const { rows } = await tx.execute<{ reference: string; first: number }>(
    sql`select r.order_ref as reference, min(r.row_no) as first
          from ${importRows} r
         where r.job_id = ${importId}::uuid and r.outcome = 'pending'
         group by r.order_ref having min(r.row_no) > ${after}
         order by first limit ${BATCH_ORDERS}`,
  );
  return rows;
}

/** What a batch did. `next` goes to the following batch; null when none is left. */
export interface ImportBatch {
  next: number | null;
  created: number;
  /** The orders that failed for a reason of their own. Their rows stay `pending`. */
  failures: unknown[];
}

/**
 * Makes the next 100 orders of a started file through `importOrder` and writes what came of each
 * row, in the caller's transaction (spec 0025 AC-6). First locks the import: when it does not
 * run (any more) there is nothing to do. An order that is there already is skipped, never
 * changed (AC-7). One that fails leaves nothing behind and does not stop the others. A refusal
 * that hits every order ends the import with its code (AC-10).
 */
export async function runImportBatch(
  tx: Tx,
  dp: DataProtection,
  importId: string,
  after: number,
): Promise<ImportBatch> {
  const batch: ImportBatch = { next: null, created: 0, failures: [] };
  const job = await lockImport(tx, importId);
  if (job?.status !== "importing") return batch;
  if (job.purgedAt) {
    await failImport(tx, importId, "ROWS_PURGED");
    return batch;
  }
  // What the preview could not read is not tried.
  await tx
    .update(importRows)
    .set({ outcome: "error" })
    .where(
      and(
        eq(importRows.jobId, importId),
        eq(importRows.preview, "error"),
        eq(importRows.outcome, "pending"),
      ),
    );
  const wanted = await nextReferences(tx, importId, after);
  if (wanted.length === 0) return batch;
  batch.next = wanted.at(-1)!.first;

  const fileOrders = await readFileOrders(tx, await readImportTarget(tx, job.clientId), {
    rows: await readCells(tx, dp, job, { references: wanted.map((order) => order.reference) }),
    columns: job.header.length,
    mapping: job.mapping,
    uploadedAt: job.createdAt,
  });
  const written: {
    rowNo: number;
    outcome: "created" | "already_imported" | "error";
    orderId: string | null;
    /** Null keeps what the preview said. */
    reasons: ImportReason[] | null;
  }[] = [];
  let refusal: string | null = null;
  for (const fileOrder of fileOrders) {
    const { rows, input } = fileOrder;
    if (input === null) {
      // Only when our rules became stricter since the preview.
      written.push(
        ...rows.map(({ rowNo }, i) => ({
          rowNo,
          outcome: "error" as const,
          orderId: null,
          reasons: fileOrder.reasons[i]!,
        })),
      );
      continue;
    }
    try {
      const { order, created } = await importOrder(tx, dp, input);
      if (created) batch.created++;
      written.push(
        ...rows.map(({ rowNo }) => ({
          rowNo,
          outcome: created ? ("created" as const) : ("already_imported" as const),
          orderId: order.id,
          reasons: null,
        })),
      );
    } catch (error) {
      if (error instanceof ImportRefusedError) {
        refusal = error.code;
        break;
      }
      batch.failures.push(error);
    }
  }
  if (written.length > 0) {
    await tx.execute(
      sql`update ${importRows} r
             set outcome = v.outcome, order_id = v."orderId",
                 reason_codes = coalesce(v.reasons, r.reason_codes)
            from jsonb_to_recordset(${JSON.stringify(written)}::jsonb)
                 as v("rowNo" int, outcome text, "orderId" uuid, reasons text[])
           where r.job_id = ${importId}::uuid and r.row_no = v."rowNo"`,
    );
  }
  if (refusal !== null) {
    await failImport(tx, importId, refusal);
    batch.next = null;
  }
  return batch;
}
