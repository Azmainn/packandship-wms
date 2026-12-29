import type { ImportMapping } from "@pns/domain";
import {
  IMPORT_JOB_STATUSES,
  IMPORT_OUTCOMES,
  IMPORT_PREVIEWS,
  type ImportReason,
} from "@pns/shared";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { stores } from "./catalog";
import { createdAt, id, inList } from "./columns";
import { orders } from "./orders";
import { users } from "./tenancy";

const at = (name: string) => timestamp(name, { withTimezone: true });
const count = (name: string) => integer(name).notNull().default(0);

/**
 * A file of orders for one client and what the preview says of it (spec 0025). The file name and
 * the header are plain text, as is `order_ref` of a row: the purge empties them with the cells.
 */
export const importJobs = pgTable(
  "import_jobs",
  {
    id: id(),
    orgId: uuid("org_id").notNull(),
    clientId: uuid("client_id").notNull(),
    /** The client's "Manual and CSV" store. */
    storeId: uuid("store_id").notNull(),
    fileName: text("file_name").notNull(),
    fileSha256: text("file_sha256").notNull(),
    rowCount: integer("row_count").notNull(),
    /** The names of the file's columns. */
    header: jsonb("header").$type<string[]>().notNull(),
    /** Our field to the place of its column, counted from 0. */
    mapping: jsonb("mapping").$type<ImportMapping>().notNull(),
    status: text("status", { enum: IMPORT_JOB_STATUSES }).notNull().default("previewed"),
    readyCount: count("ready_count"),
    waitingCount: count("waiting_count"),
    duplicateCount: count("duplicate_count"),
    errorCount: count("error_count"),
    errorCode: text("error_code"),
    createdBy: uuid("created_by").notNull(),
    createdAt: createdAt(),
    startedAt: at("started_at"),
    finishedAt: at("finished_at"),
    /** From here on the daily job empties the rows (AC-9). */
    purgeAfter: at("purge_after")
      .notNull()
      .default(sql`now() + interval '30 days'`),
    purgedAt: at("purged_at"),
  },
  (t) => [
    foreignKey({
      name: "import_jobs_store_fk",
      columns: [t.storeId, t.clientId, t.orgId],
      foreignColumns: [stores.id, stores.clientId, stores.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "import_jobs_created_by_fk",
      columns: [t.createdBy, t.orgId],
      foreignColumns: [users.id, users.orgId],
    }).onDelete("restrict"),
    unique("import_jobs_id_client_id_org_id_key").on(t.id, t.clientId, t.orgId),
    /** The same file again (AC-1), and the client's last import (AC-2). */
    index("import_jobs_client_file_idx").on(t.clientId, t.fileSha256),
    index("import_jobs_client_newest_idx").on(
      t.clientId,
      t.createdAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    index("import_jobs_to_purge_idx")
      .on(t.purgeAfter)
      .where(sql`purged_at IS NULL`),
    check("import_jobs_status_check", inList("status", IMPORT_JOB_STATUSES)),
    check("import_jobs_header_array", sql`jsonb_typeof(header) = 'array'`),
    check("import_jobs_mapping_object", sql`jsonb_typeof(mapping) = 'object'`),
    check(
      "import_jobs_counts_check",
      sql.raw(
        "least(ready_count, waiting_count, duplicate_count, error_count) >= 0 AND " +
          "ready_count + waiting_count + duplicate_count + error_count = row_count",
      ),
    ),
  ],
);

/** One row of the file, encrypted, with what will happen to it and what did (spec 0025). */
export const importRows = pgTable(
  "import_rows",
  {
    jobId: uuid("job_id").notNull(),
    /** Its place in the file; the header is 1. */
    rowNo: integer("row_no").notNull(),
    orgId: uuid("org_id").notNull(),
    clientId: uuid("client_id").notNull(),
    orderRef: text("order_ref"),
    /** The cells as a JSON list, bound to the row (`imports/cells.ts`). NULL once purged. */
    cellsEnc: text("cells_enc"),
    preview: text("preview", { enum: IMPORT_PREVIEWS }).notNull(),
    outcome: text("outcome", { enum: IMPORT_OUTCOMES }).notNull().default("pending"),
    reasonCodes: text("reason_codes")
      .array()
      .$type<ImportReason[]>()
      .notNull()
      .default(sql`'{}'::text[]`),
    orderId: uuid("order_id"),
  },
  (t) => [
    primaryKey({ name: "import_rows_pkey", columns: [t.jobId, t.rowNo] }),
    foreignKey({
      name: "import_rows_job_fk",
      columns: [t.jobId, t.clientId, t.orgId],
      foreignColumns: [importJobs.id, importJobs.clientId, importJobs.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "import_rows_order_fk",
      columns: [t.orderId, t.clientId, t.orgId],
      foreignColumns: [orders.id, orders.clientId, orders.orgId],
    }).onDelete("restrict"),
    check("import_rows_preview_check", inList("preview", IMPORT_PREVIEWS)),
    check("import_rows_outcome_check", inList("outcome", IMPORT_OUTCOMES)),
  ],
);
