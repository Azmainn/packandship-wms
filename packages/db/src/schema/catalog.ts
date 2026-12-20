import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { archivedAt, citext, id, inList, timestamps } from "./columns";
import { clients } from "./tenancy";

export const STORE_CHANNELS = ["shopify", "manual"] as const;
export const STORE_STATUSES = ["active", "paused", "disconnected", "archived"] as const;
export const SKU_STATUSES = ["active", "archived"] as const;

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
    barcode: text("barcode"),
    imageUrl: text("image_url"),
    weightOz: numeric("weight_oz", { precision: 10, scale: 2 }),
    lengthIn: numeric("length_in", { precision: 8, scale: 2 }),
    widthIn: numeric("width_in", { precision: 8, scale: 2 }),
    heightIn: numeric("height_in", { precision: 8, scale: 2 }),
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
    uniqueIndex("skus_client_id_barcode_key")
      .on(t.clientId, t.barcode)
      .where(sql`barcode IS NOT NULL`),
    unique("skus_id_client_id_org_id_key").on(t.id, t.clientId, t.orgId),
    check("skus_status_check", inList("status", SKU_STATUSES)),
    check(
      "skus_measures_non_negative",
      sql`weight_oz >= 0 AND length_in >= 0 AND width_in >= 0 AND height_in >= 0`,
    ),
  ],
);
