import { createHash } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  changeImportMapping,
  createImport,
  type Database,
  type DataProtection,
  ImportJobError,
  type ImportJobRow,
  listImportRows,
  readImport,
  readImportErrors,
  type Tx,
} from "@pns/db";
import {
  csvLine,
  IMPORT_FIELD_LABELS,
  IMPORT_FIELDS,
  IMPORT_ROW_ERROR_LABELS,
  type ImportMapping,
  missingImportFields,
} from "@pns/domain";
import {
  type ImportJob,
  importJobSchema,
  type ImportRows,
  importRowsQuerySchema,
  importRowsSchema,
} from "@pns/shared";
import type { z } from "zod";
import type { RequestAuth } from "../auth/request-auth";
import { ApiError } from "../common/errors";
import { DATA_PROTECTION, DATABASE } from "../infra.module";
import { readCsvFile } from "./csv-file";

const FILE_NAME_MAX = 200;
/** With it a spreadsheet reads the accents right. Our own reader takes it off. */
const BYTE_ORDER_MARK = "\ufeff";

/** What the upload reads of the multipart file. */
export interface UploadedCsv {
  originalname: string;
  buffer: Buffer;
}

const importNotFound = () => new ApiError(404, "NOT_FOUND", "Import not found");

/** A refusal of the import as this route answers it. */
function answer(error: unknown): unknown {
  if (!(error instanceof ImportJobError)) return error;
  switch (error.code) {
    case "CLIENT_NOT_FOUND":
      return new ApiError(404, "NOT_FOUND", "Client not found");
    case "CLIENT_ARCHIVED":
      return new ApiError(409, "CLIENT_ARCHIVED", "This client is archived");
    case "IMPORT_STARTED":
      return new ApiError(409, "IMPORT_STARTED", "This import has started already");
    case "ROWS_PURGED":
      return new ApiError(410, "ROWS_PURGED", "The rows of this import were deleted after 30 days");
  }
}

/** For show only: one line of visible characters. */
const shownName = (name: string) =>
  [...name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").trim()].slice(0, FILE_NAME_MAX).join("") ||
  "orders.csv";

/**
 * Order files over HTTP (spec 0025, PR 1): read one, show what will happen to each row, change
 * its columns, and hand back the rows that can't be read. Makes no order. Every query runs in
 * the caller's scope. Logs carry ids and counts, never a cell, a column or a file name.
 */
@Injectable()
export class ImportsService {
  readonly #log = new Logger("Imports");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(DATA_PROTECTION) private readonly dp: DataProtection,
  ) {}

  /**
   * `POST /imports` (AC-1, AC-2, AC-4). A refused file keeps nothing, and a file the client has
   * already answers the import that is there.
   */
  async upload(
    actor: RequestAuth,
    clientId: string,
    file: UploadedCsv,
  ): Promise<{ job: ImportJob; created: boolean }> {
    const { header, rows } = readCsvFile(file.buffer);
    const { job, created } = await this.#scoped(actor, (tx) =>
      createImport(tx, this.dp, {
        clientId,
        userId: actor.userId,
        fileName: shownName(file.originalname),
        fileSha256: createHash("sha256").update(file.buffer).digest("hex"),
        header,
        rows,
      }),
    );
    if (created) {
      const { id: importId, orgId, rowCount } = job;
      this.#log.log({ event: "import.created", orgId, clientId, importId, rowCount });
    }
    return { job: toImport(job), created };
  }

  /** `GET /imports/:id`. */
  async get(actor: RequestAuth, id: string): Promise<ImportJob> {
    return toImport(await this.#scoped(actor, (tx) => this.#job(tx, id)));
  }

  /** `PUT /imports/:id/mapping` (AC-2): other columns, and the preview worked out again. */
  async setMapping(actor: RequestAuth, id: string, mapping: ImportMapping): Promise<ImportJob> {
    return this.#scoped(actor, async (tx) => {
      const { header } = await this.#job(tx, id);
      const unknown = Object.entries(mapping).filter(
        ([, column]) => (column ?? 0) >= header.length,
      );
      if (unknown.length > 0) {
        throw new ApiError(422, "VALIDATION_FAILED", "Some fields are missing or invalid", {
          issues: unknown.map(([field]) => ({ path: `mapping.${field}`, code: "too_big" })),
        });
      }
      const job = await changeImportMapping(tx, this.dp, id, mapping);
      if (!job) throw importNotFound();
      return toImport(job);
    });
  }

  /** `GET /imports/:id/rows` (AC-4), in the file's order. */
  async rows(
    actor: RequestAuth,
    id: string,
    { preview, cursor, limit }: z.output<typeof importRowsQuerySchema>,
  ): Promise<ImportRows> {
    const found = await this.#scoped(actor, async (tx) =>
      listImportRows(tx, await this.#job(tx, id), { preview, after: cursor, limit: limit + 1 }),
    );
    const items = found.slice(0, limit);
    const last = items.at(-1);
    return importRowsSchema.parse({
      items,
      nextCursor: found.length > limit && last ? String(last.rowNo) : null,
    });
  }

  /** `GET /imports/:id/errors.csv` (AC-8): built on request and kept nowhere. */
  async errorFile(actor: RequestAuth, id: string): Promise<string> {
    const { header, rows } = await this.#scoped(actor, async (tx) => {
      const job = await this.#job(tx, id);
      return { header: job.header, rows: await readImportErrors(tx, this.dp, job) };
    });
    // A row may have more cells than the header; its reasons still go in the last column.
    const width = rows.reduce((most, { cells }) => Math.max(most, cells.length), header.length);
    const padded = (cells: readonly string[]) =>
      Array.from({ length: width }, (_, i) => cells[i] ?? "");
    const labels: Readonly<Record<string, string>> = IMPORT_ROW_ERROR_LABELS;
    return [
      BYTE_ORDER_MARK,
      csvLine([...padded(header), "Error"]),
      ...rows.map(({ cells, reasons }) =>
        csvLine([...padded(cells), reasons.map((code) => labels[code] ?? code).join("; ")]),
      ),
    ].join("");
  }

  /** `GET /imports/template.csv` (AC-2): the column names we know for sure. */
  template(): string {
    return BYTE_ORDER_MARK + csvLine(IMPORT_FIELDS.map((field) => IMPORT_FIELD_LABELS[field]));
  }

  async #job(tx: Tx, id: string): Promise<ImportJobRow> {
    const job = await readImport(tx, id);
    if (!job) throw importNotFound();
    return job;
  }

  #scoped<T>(actor: RequestAuth, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.withScope(actor.scope, fn).catch((error: unknown) => {
      throw answer(error);
    });
  }
}

function toImport(job: ImportJobRow): ImportJob {
  return importJobSchema.parse({
    id: job.id,
    clientId: job.clientId,
    fileName: job.fileName,
    status: job.status,
    rowCount: job.rowCount,
    counts: {
      ready: job.readyCount,
      willWait: job.waitingCount,
      alreadyImported: job.duplicateCount,
      error: job.errorCount,
    },
    header: job.header,
    mapping: Object.fromEntries(IMPORT_FIELDS.map((field) => [field, job.mapping[field] ?? null])),
    missingFields: missingImportFields(job.mapping),
    errorCode: job.errorCode,
    createdAt: job.createdAt.toISOString(),
    startedAt: job.startedAt?.toISOString() ?? null,
    finishedAt: job.finishedAt?.toISOString() ?? null,
    purgeAfter: job.purgeAfter.toISOString(),
    purged: job.purgedAt !== null,
  });
}
