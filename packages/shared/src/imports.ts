import {
  IMPORT_FIELDS,
  type ImportField,
  type ImportMapping,
  IMPORT_ROW_ERRORS,
  READINESS_BLOCKERS,
} from "@pns/domain/browser";
import { z } from "zod";

// The CSV order import (spec 0025). The web imports this one file (`@pns/shared/imports`).

export const IMPORT_JOB_STATUSES = ["previewed", "importing", "done", "failed"] as const;
/** What the preview says will happen to a row (AC-4). */
export const IMPORT_PREVIEWS = ["ready", "will_wait", "already_imported", "error"] as const;
export type ImportPreview = (typeof IMPORT_PREVIEWS)[number];
/** What the import did with a row. */
export const IMPORT_OUTCOMES = ["pending", "created", "already_imported", "error"] as const;
/** Why a row can't be read (capitals), or what its order will wait for (small letters). */
const IMPORT_REASONS = [...IMPORT_ROW_ERRORS, ...READINESS_BLOCKERS] as const;
export type ImportReason = (typeof IMPORT_REASONS)[number];

/** AC-1. */
export const IMPORT_FILE_BYTES_MAX = 5 * 1024 * 1024;
export const IMPORT_ROWS_MAX = 5_000;

/** The multipart fields of `POST /api/v1/imports` beside the file. */
export const importUploadInputSchema = z.strictObject({ clientId: z.uuid() });

const column = z.number().int().min(0).nullable();
/** `PUT /api/v1/imports/:id/mapping` body: the column of each field; null or left out is none. */
export const importMappingInputSchema = z.strictObject({
  mapping: z
    .strictObject(
      Object.fromEntries(IMPORT_FIELDS.map((field) => [field, column.optional()])) as Record<
        ImportField,
        z.ZodOptional<typeof column>
      >,
    )
    .transform(
      (mapping) =>
        Object.fromEntries(
          Object.entries(mapping).filter(([, value]) => typeof value === "number"),
        ) as ImportMapping,
    ),
});

/** One import: `GET /api/v1/imports/:id`, and the answer of the upload and of a new mapping. */
export const importJobSchema = z.object({
  id: z.uuid(),
  clientId: z.uuid(),
  fileName: z.string(),
  status: z.enum(IMPORT_JOB_STATUSES),
  rowCount: z.number().int(),
  /** The rows of each preview outcome; they add up to `rowCount`. */
  counts: z.object({
    ready: z.number().int(),
    willWait: z.number().int(),
    alreadyImported: z.number().int(),
    error: z.number().int(),
  }),
  /** The rows at each outcome of the import; they add up to `rowCount` too. */
  outcomes: z.object({
    pending: z.number().int(),
    created: z.number().int(),
    alreadyImported: z.number().int(),
    error: z.number().int(),
  }),
  /** The names of the file's columns, in their order. */
  header: z.array(z.string()),
  /** The column of each field, counted from 0; null for none. */
  mapping: z.record(z.enum(IMPORT_FIELDS), z.number().int().nullable()),
  /** The fields that still need a column before the import can start. */
  missingFields: z.array(z.enum(IMPORT_FIELDS)),
  errorCode: z.string().nullable(),
  createdAt: z.iso.datetime(),
  startedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
  /** The rows are emptied on this day (AC-9). */
  purgeAfter: z.iso.datetime(),
  purged: z.boolean(),
});
export type ImportJob = z.infer<typeof importJobSchema>;

/** `GET /api/v1/imports/:id/rows`. */
export const importRowsQuerySchema = z.object({
  preview: z.enum(IMPORT_PREVIEWS).optional(),
  /** The number of the last row of the page before. */
  cursor: z.coerce.number().int().min(0).max(100_000_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const importRowsSchema = z.object({
  items: z.array(
    z.object({
      /** The row's place in the file, as a spreadsheet counts it: the header is 1. */
      rowNo: z.number().int(),
      /** Null when it is missing or too long. */
      reference: z.string().nullable(),
      preview: z.enum(IMPORT_PREVIEWS),
      outcome: z.enum(IMPORT_OUTCOMES),
      reasons: z.array(z.enum(IMPORT_REASONS)),
      /** The order this row is in, once there is one. */
      order: z.object({ id: z.uuid(), number: z.string() }).nullable(),
    }),
  ),
  nextCursor: z.string().nullable(),
});
export type ImportRows = z.infer<typeof importRowsSchema>;
