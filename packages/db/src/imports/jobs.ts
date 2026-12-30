import { guessImportMapping, type ImportCells, type ImportMapping } from "@pns/domain";
import { IMPORT_OUTCOMES, type ImportPreview } from "@pns/shared";
import { and, asc, count, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { recordAudit } from "../audit";
import type { Tx } from "../database";
import type { DataProtection } from "../protection";
import { importJobs, importRows, orders } from "../schema";
import { decryptImportCells, encryptImportCells } from "./cells";
import { ImportJobError } from "./errors";
import { planImport, type PlannedRow, readImportTarget } from "./plan";

export type ImportJobRow = typeof importJobs.$inferSelect;

/** Rows in one insert, far below the most parameters a statement may have. */
const CHUNK = 1_000;

const countsOf = (planned: readonly PlannedRow[]) => {
  const of = (preview: ImportPreview) => planned.filter((row) => row.preview === preview).length;
  return {
    readyCount: of("ready"),
    waitingCount: of("will_wait"),
    duplicateCount: of("already_imported"),
    errorCount: of("error"),
  };
};

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, i) => value === b[i]);
const sameMapping = (a: ImportMapping, b: ImportMapping) =>
  sameList(Object.entries(a).map(String).sort(), Object.entries(b).map(String).sort());

/** The columns the client's last import used, when this file has the same header (AC-2). */
async function lastMapping(tx: Tx, clientId: string, header: readonly string[]) {
  const [last] = await tx
    .select({ header: importJobs.header, mapping: importJobs.mapping })
    .from(importJobs)
    .where(eq(importJobs.clientId, clientId))
    .orderBy(desc(importJobs.createdAt), desc(importJobs.id))
    .limit(1);
  return last && sameList(last.header, header) ? last.mapping : undefined;
}

/**
 * Stores a file that was read, its rows encrypted, with the first preview (spec 0025 AC-1 to
 * AC-4). Makes no order. The same file for the same client answers the import that is there, as
 * it is, until that one is purged. The caller's route checks `orders.create`; row level security limits
 * the client.
 */
export async function createImport(
  tx: Tx,
  dp: DataProtection,
  input: {
    clientId: string;
    userId: string;
    fileName: string;
    fileSha256: string;
    header: string[];
    rows: readonly ImportCells[];
  },
): Promise<{ job: ImportJobRow; created: boolean }> {
  const { header, rows, fileSha256 } = input;
  const target = await readImportTarget(tx, input.clientId);
  if (target.clientStatus === "archived") throw new ImportJobError("CLIENT_ARCHIVED");
  const { orgId, clientId } = target;
  // Two uploads of one file at once make one import: the second waits here for the first.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`import|${clientId}|${fileSha256}`}, 0))`,
  );
  const [same] = await tx
    .select()
    .from(importJobs)
    .where(
      and(
        eq(importJobs.clientId, clientId),
        eq(importJobs.fileSha256, fileSha256),
        isNull(importJobs.purgedAt),
      ),
    )
    .limit(1);
  if (same) return { job: same, created: false };
  const mapping = (await lastMapping(tx, clientId, header)) ?? guessImportMapping(header);
  const planned = await planImport(tx, target, {
    rows,
    columns: header.length,
    mapping,
    uploadedAt: new Date(),
  });
  const [job] = await tx
    .insert(importJobs)
    .values({
      orgId,
      clientId,
      storeId: target.storeId,
      fileName: input.fileName,
      fileSha256,
      rowCount: rows.length,
      header,
      mapping,
      ...countsOf(planned),
      createdBy: input.userId,
    })
    .returning();
  if (!job) throw new Error("import insert returned no row");
  const plans = new Map(planned.map((row) => [row.rowNo, row]));
  for (let i = 0; i < rows.length; i += CHUNK) {
    await tx.insert(importRows).values(
      rows.slice(i, i + CHUNK).map(({ rowNo, cells }) => {
        const { orderRef, preview, reasons, orderId } = plans.get(rowNo)!;
        return {
          jobId: job.id,
          rowNo,
          orgId,
          clientId,
          orderRef,
          cellsEnc: encryptImportCells(dp, { orgId, jobId: job.id, rowNo }, cells),
          preview,
          reasonCodes: reasons,
          orderId,
        };
      }),
    );
  }
  await recordAudit(tx, {
    action: "import.created",
    orgId,
    clientId,
    targetId: job.id,
    details: { rowCount: rows.length },
  });
  return { job, created: true };
}

/** How many rows are at each outcome now; they add up to the row count, also after the purge. */
export async function readImportOutcomes(tx: Tx, jobId: string) {
  const counted = await tx
    .select({ outcome: importRows.outcome, rows: count() })
    .from(importRows)
    .where(eq(importRows.jobId, jobId))
    .groupBy(importRows.outcome);
  const none = Object.fromEntries(IMPORT_OUTCOMES.map((outcome) => [outcome, 0]));
  return Object.assign(
    none,
    ...counted.map(({ outcome, rows }) => ({ [outcome]: rows })),
  ) as Record<(typeof IMPORT_OUTCOMES)[number], number>;
}

/** The import, or undefined when this scope does not see it. */
export async function readImport(tx: Tx, jobId: string): Promise<ImportJobRow | undefined> {
  const [job] = await tx.select().from(importJobs).where(eq(importJobs.id, jobId));
  return job;
}

/**
 * Reads the file again with other columns (AC-2) and works out every row anew, also when the
 * columns are the same: a product may have been added since. Only before the import starts.
 * Undefined when this scope does not see it.
 */
export async function changeImportMapping(
  tx: Tx,
  dp: DataProtection,
  jobId: string,
  mapping: ImportMapping,
): Promise<ImportJobRow | undefined> {
  // Locked, so a start and a change of the columns never cross.
  const [job] = await tx.select().from(importJobs).where(eq(importJobs.id, jobId)).for("update");
  if (!job) return undefined;
  if (job.status !== "previewed") throw new ImportJobError("IMPORT_STARTED");
  const { orgId, clientId } = job;
  const planned = await planImport(tx, await readImportTarget(tx, clientId), {
    rows: await readCells(tx, dp, job),
    columns: job.header.length,
    mapping,
    uploadedAt: job.createdAt,
  });
  await tx.execute(
    sql`update ${importRows} r
           set order_ref = v."orderRef", preview = v.preview, reason_codes = v.reasons,
               order_id = v."orderId"
          from jsonb_to_recordset(${JSON.stringify(planned)}::jsonb)
               as v("rowNo" int, "orderRef" text, preview text, reasons text[], "orderId" uuid)
         where r.job_id = ${jobId}::uuid and r.row_no = v."rowNo"`,
  );
  const [updated] = await tx
    .update(importJobs)
    .set({ mapping, ...countsOf(planned) })
    .where(eq(importJobs.id, jobId))
    .returning();
  if (!updated) throw new Error("import update returned no row");
  if (!sameMapping(job.mapping, mapping)) {
    await recordAudit(tx, { action: "import.mapping_changed", orgId, clientId, targetId: jobId });
  }
  return updated;
}

/** The rows' cells in the file's order: all of them, those that can't be read, or of some orders. */
export async function readCells(
  tx: Tx,
  dp: DataProtection,
  job: ImportJobRow,
  only: "all" | "errors" | { references: string[] } = "all",
): Promise<(ImportCells & { reasons: string[] })[]> {
  if (job.purgedAt) throw new ImportJobError("ROWS_PURGED");
  const rows = await tx
    .select({
      rowNo: importRows.rowNo,
      cellsEnc: importRows.cellsEnc,
      reasons: importRows.reasonCodes,
    })
    .from(importRows)
    .where(
      and(
        eq(importRows.jobId, job.id),
        only === "errors"
          ? or(eq(importRows.preview, "error"), eq(importRows.outcome, "error"))
          : only === "all"
            ? undefined
            : inArray(importRows.orderRef, only.references),
      ),
    )
    .orderBy(asc(importRows.rowNo));
  return rows.map(({ rowNo, cellsEnc, reasons }) => {
    if (cellsEnc === null) throw new ImportJobError("ROWS_PURGED");
    const place = { orgId: job.orgId, jobId: job.id, rowNo };
    return { rowNo, reasons, cells: decryptImportCells(dp, place, cellsEnc) };
  });
}

/** What the error file holds (AC-8): the rows that can't be read, with their reasons. */
export const readImportErrors = (tx: Tx, dp: DataProtection, job: ImportJobRow) =>
  readCells(tx, dp, job, "errors");

/** One page of rows in the file's order, starting after the row `after`. Never a cell. */
export async function listImportRows(
  tx: Tx,
  job: ImportJobRow,
  page: { preview?: ImportPreview | undefined; after?: number | undefined; limit: number },
) {
  if (job.purgedAt) throw new ImportJobError("ROWS_PURGED");
  return tx
    .select({
      rowNo: importRows.rowNo,
      reference: importRows.orderRef,
      preview: importRows.preview,
      outcome: importRows.outcome,
      reasons: importRows.reasonCodes,
      order: { id: orders.id, number: orders.number },
    })
    .from(importRows)
    .leftJoin(orders, eq(orders.id, importRows.orderId))
    .where(
      and(
        eq(importRows.jobId, job.id),
        page.preview ? eq(importRows.preview, page.preview) : undefined,
        page.after === undefined ? undefined : gt(importRows.rowNo, page.after),
      ),
    )
    .orderBy(asc(importRows.rowNo))
    .limit(page.limit);
}
