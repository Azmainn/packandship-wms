import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { EXCEPTION_KINDS, SYNC_RUN_KINDS, SYNC_RUN_STATUSES } from "@pns/shared";
import { skus, stores } from "./catalog";
import { id, inList, timestamps } from "./columns";
import { orders } from "./orders";
import { users } from "./tenancy";

const at = (name: string) => timestamp(name, { withTimezone: true });
const count = (name: string) => integer(name).notNull().default(0);

/**
 * How we reach a client's store (spec 0022): the keys of its own app and the token pair its
 * owner approved. One row per store, made when an admin saves the keys. The secret and the
 * tokens are ciphertext bound to the store and the column (`channels/connection.ts`). Row
 * level security hides the table from client users.
 */
export const storeConnections = pgTable(
  "store_connections",
  {
    storeId: uuid("store_id").primaryKey(),
    orgId: uuid("org_id").notNull(),
    clientId: uuid("client_id").notNull(),
    appClientId: text("app_client_id").notNull(),
    appSecretEnc: text("app_secret_enc").notNull(),
    accessTokenEnc: text("access_token_enc"),
    accessTokenExpiresAt: at("access_token_expires_at"),
    refreshTokenEnc: text("refresh_token_enc"),
    refreshTokenExpiresAt: at("refresh_token_expires_at"),
    grantedScopes: text("granted_scopes")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    apiVersion: text("api_version"),
    externalShopId: text("external_shop_id"),
    /** Of the state value and the caller's user id, so only that caller can finish. */
    connectStateHash: text("connect_state_hash"),
    connectStateExpiresAt: at("connect_state_expires_at"),
    connectedAt: at("connected_at"),
    connectedBy: uuid("connected_by"),
    lastErrorCode: text("last_error_code"),
    lastErrorAt: at("last_error_at"),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "store_connections_store_fk",
      columns: [t.storeId, t.clientId, t.orgId],
      foreignColumns: [stores.id, stores.clientId, stores.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "store_connections_connected_by_fk",
      columns: [t.connectedBy, t.orgId],
      foreignColumns: [users.id, users.orgId],
    }).onDelete("restrict"),
    check(
      "store_connections_tokens_together",
      sql`num_nonnulls(access_token_enc, access_token_expires_at, refresh_token_enc, refresh_token_expires_at) IN (0, 4)`,
    ),
    check(
      "store_connections_state_together",
      sql`num_nonnulls(connect_state_hash, connect_state_expires_at) IN (0, 2)`,
    ),
    check(
      "store_connections_error_together",
      sql`num_nonnulls(last_error_code, last_error_at) IN (0, 2)`,
    ),
  ],
);

/** The variants of a store and which of the client's products each one is (spec 0022). */
export const skuMappings = pgTable(
  "sku_mappings",
  {
    id: id(),
    orgId: uuid("org_id").notNull(),
    clientId: uuid("client_id").notNull(),
    storeId: uuid("store_id").notNull(),
    externalProductId: text("external_product_id").notNull(),
    externalVariantId: text("external_variant_id").notNull(),
    externalSku: text("external_sku"),
    title: text("title").notNull(),
    /** The store's own link to the picture. */
    imageUrl: text("image_url"),
    /** NULL = not matched. */
    skuId: uuid("sku_id"),
    /** NULL on a match that the job made by itself. */
    matchedBy: uuid("matched_by"),
    matchedAt: at("matched_at"),
    /** False once a person took the match off: no reading of the store matches it again. */
    autoMatch: boolean("auto_match").notNull().default(true),
    lastSeenAt: at("last_seen_at").notNull(),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "sku_mappings_store_fk",
      columns: [t.storeId, t.clientId, t.orgId],
      foreignColumns: [stores.id, stores.clientId, stores.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "sku_mappings_sku_fk",
      columns: [t.skuId, t.clientId, t.orgId],
      foreignColumns: [skus.id, skus.clientId, skus.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "sku_mappings_matched_by_fk",
      columns: [t.matchedBy, t.orgId],
      foreignColumns: [users.id, users.orgId],
    }).onDelete("restrict"),
    unique("sku_mappings_store_id_external_variant_id_key").on(t.storeId, t.externalVariantId),
    check("sku_mappings_match_has_time", sql`(sku_id IS NULL) = (matched_at IS NULL)`),
    check("sku_mappings_matched_by_has_sku", sql`matched_by IS NULL OR sku_id IS NOT NULL`),
  ],
);

/** One reading of a store, with its place and its counts (spec 0022). */
export const syncRuns = pgTable(
  "sync_runs",
  {
    id: id(),
    orgId: uuid("org_id").notNull(),
    clientId: uuid("client_id").notNull(),
    storeId: uuid("store_id").notNull(),
    kind: text("kind", { enum: SYNC_RUN_KINDS }).notNull(),
    fromDate: date("from_date"),
    status: text("status", { enum: SYNC_RUN_STATUSES }).notNull().default("running"),
    /** Where the next page starts. */
    cursor: text("cursor"),
    seen: count("seen"),
    created: count("created"),
    alreadyThere: count("already_there"),
    skipped: count("skipped"),
    refused: count("refused"),
    unreadable: count("unreadable"),
    /** None when the system started it. */
    startedBy: uuid("started_by"),
    startedAt: at("started_at").notNull().defaultNow(),
    finishedAt: at("finished_at"),
    errorCode: text("error_code"),
    /** `updated_at` is the time of its last progress. */
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "sync_runs_store_fk",
      columns: [t.storeId, t.clientId, t.orgId],
      foreignColumns: [stores.id, stores.clientId, stores.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "sync_runs_started_by_fk",
      columns: [t.startedBy, t.orgId],
      foreignColumns: [users.id, users.orgId],
    }).onDelete("restrict"),
    uniqueIndex("sync_runs_one_running_per_store")
      .on(t.storeId)
      .where(sql`status = 'running'`),
    check("sync_runs_kind_check", inList("kind", SYNC_RUN_KINDS)),
    check("sync_runs_status_check", inList("status", SYNC_RUN_STATUSES)),
    check("sync_runs_backfill_has_date", sql`kind <> 'backfill' OR from_date IS NOT NULL`),
    check("sync_runs_finished_has_time", sql`(status = 'running') = (finished_at IS NULL)`),
    check("sync_runs_failed_has_code", sql`(status = 'failed') = (error_code IS NOT NULL)`),
    check(
      "sync_runs_counts_check",
      sql`least(seen, created, already_there, skipped, refused, unreadable) >= 0`,
    ),
  ],
);

/** What needs a person's look: ids and codes only, one open row per thing (spec 0022). */
export const exceptions = pgTable(
  "exceptions",
  {
    id: id(),
    orgId: uuid("org_id").notNull(),
    clientId: uuid("client_id").notNull(),
    storeId: uuid("store_id").notNull(),
    orderId: uuid("order_id"),
    kind: text("kind", { enum: EXCEPTION_KINDS }).notNull(),
    /** What it is about at the source, e.g. the store's order id. */
    sourceRef: text("source_ref").notNull(),
    details: jsonb("details")
      .$type<Record<string, string | number | boolean>>()
      .notNull()
      .default({}),
    firstSeenAt: at("first_seen_at").notNull().defaultNow(),
    lastSeenAt: at("last_seen_at").notNull().defaultNow(),
    timesSeen: integer("times_seen").notNull().default(1),
    resolvedAt: at("resolved_at"),
    /** None when it was resolved by itself. */
    resolvedBy: uuid("resolved_by"),
  },
  (t) => [
    foreignKey({
      name: "exceptions_store_fk",
      columns: [t.storeId, t.clientId, t.orgId],
      foreignColumns: [stores.id, stores.clientId, stores.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "exceptions_order_fk",
      columns: [t.orderId, t.clientId, t.orgId],
      foreignColumns: [orders.id, orders.clientId, orders.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "exceptions_resolved_by_fk",
      columns: [t.resolvedBy, t.orgId],
      foreignColumns: [users.id, users.orgId],
    }).onDelete("restrict"),
    uniqueIndex("exceptions_one_open_key")
      .on(t.kind, t.storeId, t.sourceRef)
      .where(sql`resolved_at IS NULL`),
    check("exceptions_kind_check", inList("kind", EXCEPTION_KINDS)),
    check("exceptions_details_object", sql`jsonb_typeof(details) = 'object'`),
    check("exceptions_times_seen_check", sql`times_seen >= 1`),
    check("exceptions_resolved_by_has_time", sql`resolved_by IS NULL OR resolved_at IS NOT NULL`),
  ],
);
