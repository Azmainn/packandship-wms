import {
  IMPORT_FIELD_LABELS,
  IMPORT_ROW_ERROR_LABELS,
  type ImportField,
  type ImportMapping,
  READINESS_BLOCKER_LABELS,
  REQUIRED_IMPORT_FIELDS,
} from "@pns/domain/browser";
import {
  IMPORT_FILE_BYTES_MAX,
  IMPORT_ROWS_MAX,
  type ImportJob,
  importJobSchema,
  type ImportPreview,
  type ImportReason,
  type ImportRows,
  importRowsSchema,
} from "@pns/shared/imports";
import { z } from "zod";
import { api, ApiFailure, ApiTimeout, messageOf } from "./api";
import { plural } from "./orders";
import { pageUrl } from "./paged-list";

/** The import screens' calls and words (spec 0025). The API answers with the shared schemas. */
const IMPORTS = "/api/v1/imports";

export type ImportRowItem = ImportRows["items"][number];

export const importKeys = {
  detail: (id: string) => ["imports", "detail", id] as const,
  /** The rows of one import, whatever is shown of them. */
  allRows: (id: string) => ["imports", "rows", id] as const,
  /** `version` moves on with everything that changes the rows. */
  rows: (id: string, preview: ImportPreview | null, version: string) =>
    ["imports", "rows", id, preview, version] as const,
};

export const importPath = (id: string): string => `/orders/import/${id}`;

/** 5 MB on a slow line; the API reads and checks the file after that. */
const UPLOAD_TIMEOUT_MS = 3 * 60_000;

/** AC-1. The same file for the same client gives the import that is there. */
export function uploadImport(clientId: string, file: Blob, name: string): Promise<ImportJob> {
  const body = new FormData();
  body.set("clientId", clientId);
  body.set("file", file, name);
  return api(IMPORTS, {
    method: "POST",
    body,
    schema: importJobSchema,
    timeoutMs: UPLOAD_TIMEOUT_MS,
    unsure: "No answer came back. Upload the file again: the same file is never kept twice.",
  });
}

export const readImport = (id: string): Promise<ImportJob> =>
  api(`${IMPORTS}/${id}`, { schema: importJobSchema });

/** AC-2: the preview is worked out again, also when the columns stay as they are. */
export const saveMapping = (id: string, mapping: ImportMapping): Promise<ImportJob> =>
  api(`${IMPORTS}/${id}/mapping`, { method: "PUT", body: { mapping }, schema: importJobSchema });

export const startImport = (id: string, idempotencyKey: string): Promise<ImportJob> =>
  api(`${IMPORTS}/${id}/start`, { method: "POST", idempotencyKey, schema: importJobSchema });

export function readImportRows(
  id: string,
  preview: ImportPreview | null,
  cursor: string | null,
): Promise<ImportRows> {
  const page = pageUrl(`${IMPORTS}/${id}/rows`, cursor);
  return api(preview ? `${page}&preview=${preview}` : page, { schema: importRowsSchema });
}

const csvFile = (path: string): Promise<Blob> =>
  api(path, { file: true, schema: z.instanceof(Blob) });
export const readTemplate = (): Promise<Blob> => csvFile(`${IMPORTS}/template.csv`);
export const readErrorFile = (id: string): Promise<Blob> => csvFile(`${IMPORTS}/${id}/errors.csv`);

/** What keeps a file from being sent, before it is. The API checks all of it again. */
export function fileProblem(file: { size: number } | null): string | null {
  if (!file) return "Choose a file.";
  if (file.size === 0) return "This file is empty.";
  if (file.size > IMPORT_FILE_BYTES_MAX) return `The file is larger than ${FILE_MB} MB.`;
  return null;
}
const FILE_MB = IMPORT_FILE_BYTES_MAX / 1024 / 1024;
export const FILE_HINT = `A CSV file (UTF-8, separated by commas) with a header row, up to ${FILE_MB} MB and ${IMPORT_ROWS_MAX.toLocaleString("en-US")} rows. Dates are read month first (12/05/2026 is December 5) or as 2026-12-05.`;

export function uploadProblem(error: unknown): string {
  if (error instanceof ApiFailure && error.code === "TOO_MANY_UPLOADS")
    return "Other files are being uploaded right now. Try again in a moment.";
  if (error instanceof ApiFailure) {
    const at = z.object({ line: z.number() }).safeParse(error.details);
    return `${messageOf(error).replace(/\.$/, "")}${at.success ? ` (line ${at.data.line})` : ""}.`;
  }
  if (error instanceof ApiTimeout) return messageOf(error);
  return "The file could not be sent. Check your connection and try again.";
}

/** The names of the file's columns, each with its place when the name alone does not tell. */
export function columnNames(header: readonly string[]): string[] {
  const names = header.map((name) => name.trim());
  return names.map((name, i) => {
    if (!name) return `Column ${i + 1}, no name`;
    return names.indexOf(name) === i && names.lastIndexOf(name) === i
      ? name
      : `${name} (column ${i + 1})`;
  });
}

const REQUIRED: readonly ImportField[] = REQUIRED_IMPORT_FIELDS;
export const fieldLabel = (field: ImportField): string =>
  REQUIRED.includes(field)
    ? `${IMPORT_FIELD_LABELS[field]} (required)`
    : IMPORT_FIELD_LABELS[field];

/** The mapping of the answer with one field on another column, or on none. */
export function mappingWith(
  mapping: ImportJob["mapping"],
  field: ImportField,
  column: number | null,
): ImportMapping {
  const all = { ...mapping, [field]: column };
  return Object.fromEntries(Object.entries(all).filter(([, at]) => at !== null));
}

export const PREVIEW_LABELS: Record<ImportPreview, string> = {
  ready: "Ready",
  will_wait: "Will wait",
  already_imported: "Already imported",
  error: "Can't be read",
};

const REASON_LABELS: Record<ImportReason, string> = {
  ...IMPORT_ROW_ERROR_LABELS,
  ...READINESS_BLOCKER_LABELS,
};
export const reasonText = (reasons: readonly ImportReason[]): string =>
  reasons.map((reason) => REASON_LABELS[reason]).join("; ");

/** What a row will do, or once it was tried what came of it. */
export function resultText({ preview, outcome }: Pick<ImportRowItem, "preview" | "outcome">) {
  if (outcome === "pending") return PREVIEW_LABELS[preview];
  return outcome === "created" ? "Imported" : PREVIEW_LABELS[outcome];
}

/** The rows of each kind, which add up to the file's rows: planned, or what came of them. */
export function countsOf(job: ImportJob): { label: string; count: number; note?: string }[] {
  const { counts, outcomes } = job;
  if (job.status === "previewed") {
    return [
      {
        label: PREVIEW_LABELS.ready,
        count: counts.ready,
        note: "Stock is checked after the import",
      },
      {
        label: PREVIEW_LABELS.will_wait,
        count: counts.willWait,
        note: "Imported, and waits in New",
      },
      { label: PREVIEW_LABELS.already_imported, count: counts.alreadyImported, note: "Skipped" },
      { label: PREVIEW_LABELS.error, count: counts.error, note: "Not imported" },
    ];
  }
  return [
    { label: "Imported", count: outcomes.created },
    { label: PREVIEW_LABELS.already_imported, count: outcomes.alreadyImported, note: "Skipped" },
    { label: PREVIEW_LABELS.error, count: outcomes.error, note: "Not imported" },
    { label: "Not tried yet", count: outcomes.pending },
  ];
}

export const rowsDone = ({ rowCount, outcomes }: ImportJob): number => rowCount - outcomes.pending;

/** Why the file can't be started yet; null when it can. */
export function startProblem({ missingFields, counts, rowCount }: ImportJob): string | null {
  if (missingFields.length > 0) {
    const names = missingFields.map((field) => IMPORT_FIELD_LABELS[field]).join(", ");
    return `Choose a column for: ${names}.`;
  }
  if (rowCount === 0) return "This file has no rows.";
  if (counts.ready + counts.willWait === 0) return "No row of this file can be imported.";
  return null;
}

/** What stopped an import, and what to do. */
export function failureText({ errorCode, outcomes }: ImportJob): string {
  const why =
    errorCode === "CLIENT_ARCHIVED"
      ? "The client was archived, so the import stopped."
      : errorCode === "ROWS_PURGED"
        ? "The rows were deleted before the import had finished."
        : "Something went wrong on our side, so the import stopped.";
  return `${why} ${plural(outcomes.pending, "row")} not tried yet.`;
}
