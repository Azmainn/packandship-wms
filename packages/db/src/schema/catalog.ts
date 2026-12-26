import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { HANDLING_FLAGS, SKU_STATUSES } from "@pns/domain";
import { STORE_CHANNELS, STORE_STATUSES } from "@pns/shared";
import { archivedAt, citext, id, inList, timestamps } from "./columns";
import { clients } from "./tenancy";

/** `ARRAY['a', 'b']::text[]` from a list of our own constants, never user input. */
const textArray = (values: readonly string[]) =>
  sql.raw(`ARRAY[${values.map((v) => `'${v}'`).join(", ")}]::text[]`);

export const stores = pgTable(
  "stores",
  {
    id: id(),
    orgId: uuid("org_id").notNull(),
    clientId: uuid("client_id").notNull(),
    channel: text("channel", { enum: STORE_CHANNELS }).notNull(),
    name: text("name").notNull(),
    shopDomain: citext("shop_domain"),
    status: text("status", { enum: STORE_STATUSES }).notNull().default("active"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    archivedAt: archivedAt(),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "stores_client_fk",
      columns: [t.clientId, t.orgId],
      foreignColumns: [clients.id, clients.orgId],
    }).onDelete("restrict"),
    unique("stores_id_client_id_org_id_key").on(t.id, t.clientId, t.orgId),
    uniqueIndex("stores_shop_domain_key")
      .on(t.shopDomain)
      .where(sql`shop_domain IS NOT NULL`),
    uniqueIndex("stores_one_manual_per_client")
      .on(t.clientId)
      .where(sql`channel = 'manual'`),
    check("stores_channel_check", inList("channel", STORE_CHANNELS)),
    check("stores_status_check", inList("status", STORE_STATUSES)),
    check("stores_shopify_needs_domain", sql`channel <> 'shopify' OR shop_domain IS NOT NULL`),
    // Spec 0015 AC-12. The cast matters: on citext `~` ignores letter case. The format is
    // Shopify's; a store of another channel is not held to it.
    check(
      "stores_shop_domain_format",
      sql`channel <> 'shopify' OR shop_domain::text ~ '^[a-z0-9][a-z0-9-]*\\.myshopify\\.com$'`,
    ),
    check(
      "stores_manual_fixed",
      sql`channel <> 'manual' OR (status = 'active' AND shop_domain IS NULL)`,
    ),
    check("stores_archived_agree", sql`(status = 'archived') = (archived_at IS NOT NULL)`),
  ],
);

export const skus = pgTable(
  "skus",
  {
    id: id(),
    orgId: uuid("org_id").notNull(),
    clientId: uuid("client_id").notNull(),
    sku: citext("sku").notNull(),
    name: text("name").notNull(),
    imageUrl: text("image_url"),
    weightOz: numeric("weight_oz", { precision: 10, scale: 2 }),
    lengthIn: numeric("length_in", { precision: 8, scale: 2 }),
    widthIn: numeric("width_in", { precision: 8, scale: 2 }),
    heightIn: numeric("height_in", { precision: 8, scale: 2 }),
    handlingFlags: text("handling_flags", { enum: HANDLING_FLAGS })
      .array()
      .notNull()
      .default(sql`'{}'`),
    /** Shown only: no logic reads it. */
    reorderLevel: integer("reorder_level"),
    /** Units held back from sale; feature 18 reads it. */
    safetyStock: integer("safety_stock").notNull().default(0),
    status: text("status", { enum: SKU_STATUSES }).notNull().default("active"),
    archivedAt: archivedAt(),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "skus_client_fk",
      columns: [t.clientId, t.orgId],
      foreignColumns: [clients.id, clients.orgId],
    }).onDelete("restrict"),
    unique("skus_client_id_sku_key").on(t.clientId, t.sku),
    unique("skus_id_client_id_org_id_key").on(t.id, t.clientId, t.orgId),
    // One client's products, newest first: the list, and the picker of a new order.
    index("skus_client_id_created_at_id_idx").on(
      t.clientId,
      t.createdAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    check("skus_status_check", inList("status", SKU_STATUSES)),
    check(
      "skus_measures_non_negative",
      sql`weight_oz >= 0 AND length_in >= 0 AND width_in >= 0 AND height_in >= 0`,
    ),
    check(
      "skus_sku_format_check",
      sql`char_length(sku::text) BETWEEN 1 AND 255 AND sku::text = btrim(sku::text)`,
    ),
    check("skus_name_length_check", sql`char_length(name) BETWEEN 1 AND 200`),
    check(
      "skus_dimensions_together_check",
      sql`num_nonnulls(length_in, width_in, height_in) IN (0, 3)`,
    ),
    check("skus_handling_flags_check", sql`handling_flags <@ ${textArray(HANDLING_FLAGS)}`),
    check("skus_stock_levels_non_negative", sql`reorder_level >= 0 AND safety_stock >= 0`),
  ],
);

/**
 * A product's barcodes (spec 0014). A removed one keeps its row with `removed_at` set, so
 * the unique rule holds among live rows only; the app login may change nothing else.
 */
export const skuBarcodes = pgTable(
  "sku_barcodes",
  {
    id: id(),
    orgId: uuid("org_id").notNull(),
    clientId: uuid("client_id").notNull(),
    skuId: uuid("sku_id").notNull(),
    barcode: text("barcode").notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "sku_barcodes_sku_fk",
      columns: [t.skuId, t.clientId, t.orgId],
      foreignColumns: [skus.id, skus.clientId, skus.orgId],
    }).onDelete("restrict"),
    uniqueIndex("sku_barcodes_client_id_barcode_key")
      .on(t.clientId, t.barcode)
      .where(sql`removed_at IS NULL`),
    index("sku_barcodes_sku_id_idx")
      .on(t.skuId)
      .where(sql`removed_at IS NULL`),
    check(
      "sku_barcodes_barcode_format_check",
      sql`char_length(barcode) BETWEEN 1 AND 255 AND barcode = btrim(barcode)`,
    ),
  ],
);
