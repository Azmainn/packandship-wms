import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  check,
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
import { id, inList, timestamps } from "./columns";
import { skus, stores } from "./catalog";
import { warehouses } from "./tenancy";

export const ORDER_SOURCES = ["shopify", "csv", "manual"] as const;
/** CLAUDE.md rule 4. Transitions belong to feature 15; this only constrains the column. */
export const ORDER_STATUSES = [
  "NEW",
  "READY_TO_SHIP",
  "PROCESSING",
  "SHIPPED",
  "DELIVERED",
  "ON_HOLD",
  "AWAITING_STOCK",
  "CANCELLED",
  "PARTIALLY_SHIPPED",
  "RETURN_IN_PROGRESS",
] as const;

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
    channelPaid: boolean("channel_paid").notNull().default(false),
    channelPaymentStatus: text("channel_payment_status"),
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
    unique("orders_store_id_source_id_key").on(t.storeId, t.sourceId),
    unique("orders_id_client_id_org_id_key").on(t.id, t.clientId, t.orgId),
    index("orders_org_status_placed_idx").on(t.orgId, t.status, t.placedAt.desc()),
    index("orders_org_number_idx").on(t.orgId, t.number),
    // Our own PS numbers are unique per org; store numbers (Shopify) may repeat across stores.
    uniqueIndex("orders_org_own_number_key")
      .on(t.orgId, t.number)
      .where(sql`source <> 'shopify'`),
    index("orders_ship_to_name_bidx_idx").using("gin", t.shipToNameBidx),
    index("orders_ship_to_email_bidx_idx").on(t.orgId, t.shipToEmailBidx),
    index("orders_ship_to_phone_bidx_idx").on(t.orgId, t.shipToPhoneBidx),
    index("orders_ship_to_postal_code_bidx_idx").on(t.orgId, t.shipToPostalCodeBidx),
    index("orders_ship_to_city_bidx_idx").on(t.orgId, t.shipToCityBidx),
    check("orders_source_check", inList("source", ORDER_SOURCES)),
    check("orders_status_check", inList("status", ORDER_STATUSES)),
    check("orders_order_version_check", sql`order_version >= 1`),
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
    /** NULL = not mapped to a SKU yet (a readiness gate in feature 16). */
    skuId: uuid("sku_id"),
    externalSku: text("external_sku"),
    title: text("title").notNull(),
    quantity: integer("quantity").notNull(),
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
    uniqueIndex("order_lines_order_id_source_line_id_key")
      .on(t.orderId, t.sourceLineId)
      .where(sql`source_line_id IS NOT NULL`),
    check("order_lines_quantity_check", sql`quantity > 0`),
    check("order_lines_line_no_check", sql`line_no >= 1`),
  ],
);
