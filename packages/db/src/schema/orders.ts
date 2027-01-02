import { sql } from "drizzle-orm";
import {
  ADDRESS_PROBLEMS,
  COMMAND_NOTE_TYPES,
  DIRECT_ORDER_SOURCES,
  HOLD_REASONS,
  NOTE_AUTHOR_KINDS,
  ORDER_COMMANDS,
  ORDER_NOTE_TYPES,
  ORDER_PARTS,
  ORDER_SOURCES,
  ORDER_STATUSES,
  READINESS_BLOCKERS,
  RECHECK_CAUSES,
  STOCK_STATES,
} from "@pns/domain";
import { AUDIT_ACTOR_KINDS } from "@pns/shared";
import {
  boolean,
  char,
  check,
  customType,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id, inList, timestamps } from "./columns";
import { skus, stores } from "./catalog";
import { clients, users, warehouses } from "./tenancy";

/** `CHECK` text: every value of a text array comes from the list. Code constants, never user input. */
const allInList = (column: string, values: readonly string[]) =>
  sql.raw(`${column} <@ ARRAY[${values.map((v) => `'${v}'`).join(", ")}]::text[]`);

const emptyTextArray = sql`'{}'::text[]`;

/**
 * Postgres transaction id (64 bit). Never reused inside one cluster; after a restore into a
 * new one old values can come round again. Written by its default only.
 */
const xid8 = customType<{ data: string }>({ dataType: () => "xid8" });

/**
 * Spec 0013: after an order is created only `applyOrderCommand` writes `status`,
 * `order_version`, the hold fields, `stock_state` and `readiness_blockers`. A deferred
 * trigger (migration 0009) refuses a status without its `order_events` row.
 */
export const orders = pgTable(
  "orders",
  {
    id: id(),
    orgId: uuid("org_id").notNull(),
    clientId: uuid("client_id").notNull(),
    storeId: uuid("store_id").notNull(),
    warehouseId: uuid("warehouse_id").notNull(),
    source: text("source", { enum: ORDER_SOURCES }).notNull(),
    sourceId: text("source_id").notNull(),
    number: text("number").notNull(),
    orderVersion: integer("order_version").notNull().default(1),
    status: text("status", { enum: ORDER_STATUSES }).notNull().default("NEW"),
    holdReason: text("hold_reason", { enum: HOLD_REASONS }),
    heldAt: timestamp("held_at", { withTimezone: true }),
    /** None when the system placed the hold. */
    heldBy: uuid("held_by"),
    /** The last answer of the stock module (feature 18); the order module's own record. */
    stockState: text("stock_state", { enum: STOCK_STATES }).notNull().default("pending"),
    /** From `checkAddress`: field codes, never values. Empty means complete. */
    addressProblems: text("address_problems", { enum: ADDRESS_PROBLEMS })
      .array()
      .notNull()
      .default(emptyTextArray),
    /** The gates that failed at the last decision. */
    readinessBlockers: text("readiness_blockers", { enum: READINESS_BLOCKERS })
      .array()
      .notNull()
      .default(emptyTextArray),
    channelPaid: boolean("channel_paid").notNull().default(false),
    channelPaymentStatus: text("channel_payment_status"),
    /** The store holds the whole order back (spec 0022 AC-16). */
    channelHold: boolean("channel_hold").notNull().default(false),
    /** A keyed hash of the address the store sent; spec 0026 compares it. */
    channelAddressHash: text("channel_address_hash"),
    /** The store's own time of change when we last took it over (spec 0026); NULL is older. */
    channelUpdatedAt: timestamp("channel_updated_at", { withTimezone: true }),
    placedAt: timestamp("placed_at", { withTimezone: true }).notNull(),
    servicePromise: text("service_promise"),
    tags: text("tags")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    // Ship to: every customer detail is AES-256-GCM ciphertext (spec 0002, owner decision).
    shipToNameEnc: text("ship_to_name_enc"),
    shipToCompanyEnc: text("ship_to_company_enc"),
    shipToAddress1Enc: text("ship_to_address1_enc"),
    shipToAddress2Enc: text("ship_to_address2_enc"),
    shipToCityEnc: text("ship_to_city_enc"),
    shipToRegionEnc: text("ship_to_region_enc"),
    shipToPostalCodeEnc: text("ship_to_postal_code_enc"),
    shipToEmailEnc: text("ship_to_email_enc"),
    shipToPhoneEnc: text("ship_to_phone_enc"),
    shipToCountry: char("ship_to_country", { length: 2 }).notNull().default("US"),
    // Blind indexes (keyed hashes) for exact search on encrypted fields.
    shipToNameBidx: text("ship_to_name_bidx")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    shipToEmailBidx: text("ship_to_email_bidx"),
    shipToPhoneBidx: text("ship_to_phone_bidx"),
    shipToPostalCodeBidx: text("ship_to_postal_code_bidx"),
    shipToCityBidx: text("ship_to_city_bidx"),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "orders_store_fk",
      columns: [t.storeId, t.clientId, t.orgId],
      foreignColumns: [stores.id, stores.clientId, stores.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "orders_warehouse_fk",
      columns: [t.warehouseId, t.orgId],
      foreignColumns: [warehouses.id, warehouses.orgId],
    }).onDelete("restrict"),
    // Makes every order insert take a key share lock on its client row, so an import and a
    // change of that client (spec 0015) wait for each other (AC-14).
    foreignKey({
      name: "orders_client_fk",
      columns: [t.clientId, t.orgId],
      foreignColumns: [clients.id, clients.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "orders_held_by_fk",
      columns: [t.heldBy, t.orgId],
      foreignColumns: [users.id, users.orgId],
    }).onDelete("restrict"),
    unique("orders_store_id_source_id_key").on(t.storeId, t.sourceId),
    unique("orders_id_client_id_org_id_key").on(t.id, t.clientId, t.orgId),
    // The queue (spec 0020). NULLS FIRST is what ORDER BY ... DESC asks for; read backwards they
    // give the oldest first.
    index("orders_org_placed_idx").on(
      t.orgId,
      t.placedAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    index("orders_org_status_placed_idx").on(
      t.orgId,
      t.status,
      t.placedAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    index("orders_client_placed_idx").on(
      t.orgId,
      t.clientId,
      t.placedAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    index("orders_store_placed_idx").on(
      t.storeId,
      t.placedAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    // The filter "Outside our area" (spec 0022 AC-6). A query must hold this very condition.
    index("orders_outside_area_idx")
      .on(t.orgId, t.placedAt.desc().nullsFirst(), t.id.desc().nullsFirst())
      .where(sql`'outside_area' = ANY (readiness_blockers)`),
    index("orders_org_number_idx").on(t.orgId, t.number),
    // Our own PS numbers are unique per org; a sales channel's numbers may repeat across stores.
    uniqueIndex("orders_org_own_number_key")
      .on(t.orgId, t.number)
      .where(inList("source", DIRECT_ORDER_SOURCES)),
    index("orders_open_by_client_idx")
      .on(t.orgId, t.clientId, t.placedAt, t.id)
      .where(sql`status NOT IN ('SHIPPED', 'DELIVERED', 'CANCELLED')`),
    index("orders_ship_to_name_bidx_idx").using("gin", t.shipToNameBidx),
    index("orders_ship_to_email_bidx_idx").on(t.orgId, t.shipToEmailBidx),
    index("orders_ship_to_phone_bidx_idx").on(t.orgId, t.shipToPhoneBidx),
    index("orders_ship_to_postal_code_bidx_idx").on(t.orgId, t.shipToPostalCodeBidx),
    index("orders_ship_to_city_bidx_idx").on(t.orgId, t.shipToCityBidx),
    check("orders_source_check", inList("source", ORDER_SOURCES)),
    check("orders_status_check", inList("status", ORDER_STATUSES)),
    check("orders_order_version_check", sql`order_version >= 1`),
    check("orders_hold_reason_check", inList("hold_reason", HOLD_REASONS)),
    check("orders_stock_state_check", inList("stock_state", STOCK_STATES)),
    check("orders_address_problems_check", allInList("address_problems", ADDRESS_PROBLEMS)),
    check("orders_readiness_blockers_check", allInList("readiness_blockers", READINESS_BLOCKERS)),
    check("orders_hold_has_reason", sql`(status = 'ON_HOLD') = (hold_reason IS NOT NULL)`),
    check("orders_hold_has_time", sql`(hold_reason IS NULL) = (held_at IS NULL)`),
    check(
      "orders_ready_has_no_blocker",
      sql`status <> 'READY_TO_SHIP' OR cardinality(readiness_blockers) = 0`,
    ),
    check(
      "orders_awaiting_stock_is_short",
      sql`status <> 'AWAITING_STOCK' OR readiness_blockers = ARRAY['stock_short']::text[]`,
    ),
    check("orders_ship_to_country_check", sql`ship_to_country ~ '^[A-Z]{2}$'`),
  ],
);

export const orderLines = pgTable(
  "order_lines",
  {
    id: id(),
    orgId: uuid("org_id").notNull(),
    clientId: uuid("client_id").notNull(),
    orderId: uuid("order_id").notNull(),
    lineNo: integer("line_no").notNull(),
    sourceLineId: text("source_line_id"),
    /** NULL = not mapped to a SKU yet (a readiness gate, spec 0013). */
    skuId: uuid("sku_id"),
    externalSku: text("external_sku"),
    /** The store's variant, by which its product mapping finds the line (spec 0022). */
    externalVariantId: text("external_variant_id"),
    title: text("title").notNull(),
    quantity: integer("quantity").notNull(),
    /**
     * Set when an edit took the line off the order (spec 0028 AC-4). Such a line is never
     * deleted and never brought back, and every reader leaves it out.
     */
    removedAt: timestamp("removed_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "order_lines_order_fk",
      columns: [t.orderId, t.clientId, t.orgId],
      foreignColumns: [orders.id, orders.clientId, orders.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "order_lines_sku_fk",
      columns: [t.skuId, t.clientId, t.orgId],
      foreignColumns: [skus.id, skus.clientId, skus.orgId],
    }).onDelete("restrict"),
    unique("order_lines_order_id_line_no_key").on(t.orderId, t.lineNo),
    // The target of `reservations`: a row's line is one of the same order.
    unique("order_lines_id_order_id_key").on(t.id, t.orderId),
    uniqueIndex("order_lines_order_id_source_line_id_key")
      .on(t.orderId, t.sourceLineId)
      .where(sql`source_line_id IS NOT NULL AND removed_at IS NULL`),
    // The orders that hold a product (specs 0020 and 0021). A query must ask for live lines.
    index("order_lines_sku_idx")
      .on(t.skuId, t.orderId)
      .where(sql`sku_id IS NOT NULL AND removed_at IS NULL`),
    // The lines a store's mapping can still give a product (spec 0022 AC-13).
    index("order_lines_unmatched_variant_idx")
      .on(t.externalVariantId, t.orderId)
      .where(sql`external_variant_id IS NOT NULL AND sku_id IS NULL`),
    check("order_lines_quantity_check", sql`quantity > 0`),
    check("order_lines_line_no_check", sql`line_no >= 1`),
  ],
);

/**
 * The history of every order (spec 0013), append only: `pns_app` may only SELECT and
 * INSERT. The actor defaults to the transaction's `app.user_id`, and RLS rejects any
 * other value. Holds ids and codes, never customer details.
 */
export const orderEvents = pgTable(
  "order_events",
  {
    id: id(),
    orgId: uuid("org_id").notNull(),
    clientId: uuid("client_id").notNull(),
    orderId: uuid("order_id").notNull(),
    /** The order's version after this event. */
    orderVersion: integer("order_version").notNull(),
    command: text("command", { enum: ORDER_COMMANDS }).notNull(),
    cause: text("cause", { enum: RECHECK_CAUSES }),
    fromStatus: text("from_status", { enum: ORDER_STATUSES }),
    toStatus: text("to_status", { enum: ORDER_STATUSES }).notNull(),
    reasonCode: text("reason_code", { enum: HOLD_REASONS }),
    /** The gates that failed after this event. */
    blockers: text("blockers", { enum: READINESS_BLOCKERS })
      .array()
      .notNull()
      .default(emptyTextArray),
    actorKind: text("actor_kind", { enum: AUDIT_ACTOR_KINDS })
      .notNull()
      .default(
        sql`CASE WHEN nullif(current_setting('app.user_id', true), '') IS NULL THEN 'system' ELSE 'user' END`,
      ),
    actorUserId: uuid("actor_user_id").default(
      sql`nullif(current_setting('app.user_id', true), '')::uuid`,
    ),
    requestKey: text("request_key"),
    /** What an edit changed (spec 0028 AC-5); empty for every other event. */
    changedParts: text("changed_parts", { enum: ORDER_PARTS })
      .array()
      .notNull()
      .default(emptyTextArray),
    /** Read by the status guard: an event counts only in the transaction that wrote it. */
    xactId: xid8("xact_id")
      .notNull()
      .default(sql`pg_current_xact_id()`),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "order_events_order_fk",
      columns: [t.orderId, t.clientId, t.orgId],
      foreignColumns: [orders.id, orders.clientId, orders.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "order_events_actor_fk",
      columns: [t.actorUserId, t.orgId],
      foreignColumns: [users.id, users.orgId],
    }).onDelete("restrict"),
    unique("order_events_order_id_order_version_key").on(t.orderId, t.orderVersion),
    // The target of `order_notes`: a note's event is one of the same order.
    unique("order_events_id_order_id_key").on(t.id, t.orderId),
    uniqueIndex("order_events_order_id_request_key_key")
      .on(t.orderId, t.requestKey)
      .where(sql`request_key IS NOT NULL`),
    check("order_events_order_version_check", sql`order_version >= 1`),
    check("order_events_command_check", inList("command", ORDER_COMMANDS)),
    check("order_events_cause_check", inList("cause", RECHECK_CAUSES)),
    check("order_events_recheck_has_cause", sql`(command = 'recheck') = (cause IS NOT NULL)`),
    check("order_events_from_status_check", inList("from_status", ORDER_STATUSES)),
    check("order_events_import_has_no_from", sql`(command = 'import') = (from_status IS NULL)`),
    check("order_events_to_status_check", inList("to_status", ORDER_STATUSES)),
    check("order_events_reason_code_check", inList("reason_code", HOLD_REASONS)),
    check("order_events_hold_has_reason", sql`(command = 'hold') = (reason_code IS NOT NULL)`),
    check("order_events_blockers_check", allInList("blockers", READINESS_BLOCKERS)),
    check("order_events_changed_parts_check", allInList("changed_parts", ORDER_PARTS)),
    check(
      "order_events_changed_parts_only_edited",
      sql`cardinality(changed_parts) = 0 OR cause IS NOT DISTINCT FROM 'edited'`,
    ),
    check("order_events_actor_kind_check", inList("actor_kind", AUDIT_ACTOR_KINDS)),
    check("order_events_actor_check", sql`(actor_kind = 'user') = (actor_user_id IS NOT NULL)`),
  ],
);

/**
 * The notes of every order (spec 0018), append only: `pns_app` may only SELECT and INSERT, so
 * a note and its visibility never change. The text is ciphertext bound to the org and the row
 * (`orders/notes.ts`). Row level security hides a note the client may not see from client
 * users. A deferred trigger on `order_events` (migration 0013) refuses a hold or a cancel
 * without its note.
 */
export const orderNotes = pgTable(
  "order_notes",
  {
    /** Made by the app before the insert, because the text is bound to it. */
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id").notNull(),
    clientId: uuid("client_id").notNull(),
    orderId: uuid("order_id").notNull(),
    type: text("type", { enum: ORDER_NOTE_TYPES }).notNull(),
    /** NULL only for a note that a command wrote without words. */
    bodyEnc: text("body_enc"),
    visibleToClient: boolean("visible_to_client").notNull(),
    authorKind: text("author_kind", { enum: NOTE_AUTHOR_KINDS }).notNull(),
    authorUserId: uuid("author_user_id").default(
      sql`nullif(current_setting('app.user_id', true), '')::uuid`,
    ),
    /** The hold, cancel or release that wrote it. */
    orderEventId: uuid("order_event_id"),
    /** Only for a note written by hand: a command's key is on its event. */
    requestKey: text("request_key"),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: "order_notes_order_fk",
      columns: [t.orderId, t.clientId, t.orgId],
      foreignColumns: [orders.id, orders.clientId, orders.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "order_notes_author_fk",
      columns: [t.authorUserId, t.orgId],
      foreignColumns: [users.id, users.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "order_notes_event_fk",
      columns: [t.orderEventId, t.orderId],
      foreignColumns: [orderEvents.id, orderEvents.orderId],
    }).onDelete("restrict"),
    uniqueIndex("order_notes_order_event_id_key")
      .on(t.orderEventId)
      .where(sql`order_event_id IS NOT NULL`),
    uniqueIndex("order_notes_order_id_request_key_key")
      .on(t.orderId, t.requestKey)
      .where(sql`request_key IS NOT NULL`),
    index("order_notes_order_idx").on(
      t.orderId,
      t.createdAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    index("order_notes_order_visible_idx")
      .on(t.orderId, t.createdAt.desc().nullsFirst(), t.id.desc().nullsFirst())
      .where(sql`visible_to_client`),
    check("order_notes_type_check", inList("type", ORDER_NOTE_TYPES)),
    check("order_notes_has_text_or_event", sql`body_enc IS NOT NULL OR order_event_id IS NOT NULL`),
    check("order_notes_cancellation_has_text", sql`type <> 'cancellation' OR body_enc IS NOT NULL`),
    check("order_notes_internal_is_hidden", sql`type <> 'internal' OR NOT visible_to_client`),
    check(
      "order_notes_cancellation_request_is_visible",
      sql`type <> 'cancellation_request' OR visible_to_client`,
    ),
    check("order_notes_client_note_is_visible", sql`author_kind <> 'client' OR visible_to_client`),
    check("order_notes_author_kind_check", inList("author_kind", NOTE_AUTHOR_KINDS)),
    check("order_notes_author_check", sql`(author_kind = 'system') = (author_user_id IS NULL)`),
    check(
      "order_notes_command_type_has_event",
      sql`NOT (${inList("type", COMMAND_NOTE_TYPES)}) OR order_event_id IS NOT NULL`,
    ),
    check(
      "order_notes_hand_type_has_no_event",
      sql`type NOT IN ('internal', 'customer_issue') OR order_event_id IS NULL`,
    ),
    check("order_notes_one_key_check", sql`request_key IS NULL OR order_event_id IS NULL`),
  ],
);
