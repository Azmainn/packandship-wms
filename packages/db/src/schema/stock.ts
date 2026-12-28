import { sql } from "drizzle-orm";
import {
  LOCATION_TYPES,
  RESERVATION_QTY_MAX,
  RESERVATION_RELEASE_REASONS,
  RESERVATION_STATUSES,
  STOCK_MOVEMENT_TYPES,
  STOCK_NOTE_MAX,
  STOCK_QUANTITY_MAX,
  STOCK_REASON_CODES,
  STOCK_REASON_DIRECTIONS,
  STOCK_SCAN_ID_MAX,
  type StockDirection,
} from "@pns/domain";
import {
  boolean,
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
import { skus } from "./catalog";
import { citext, id, inList, timestamps } from "./columns";
import { orderLines, orders } from "./orders";
import { clients, organizations, users, warehouses } from "./tenancy";

/** The reasons that go one way only, from the domain's table. */
const onlyReasons = (direction: StockDirection) =>
  STOCK_REASON_CODES.filter((r) => {
    const allowed = STOCK_REASON_DIRECTIONS[r];
    return allowed.length === 1 && allowed[0] === direction;
  });

/** `CHECK` text: a reason that goes one way only needs that side. Code constants, never user input. */
const oneWay = (direction: StockDirection, column: string) =>
  sql.raw(
    `reason_code NOT IN (${onlyReasons(direction)
      .map((r) => `'${r}'`)
      .join(", ")}) OR ${column} IS NOT NULL`,
  );

/**
 * Where stock lies (spec 0017). Until feature 37 each warehouse has one, its default
 * "General stock". The app login only reads it.
 */
export const locations = pgTable(
  "locations",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    warehouseId: uuid("warehouse_id").notNull(),
    code: citext("code").notNull(),
    name: text("name").notNull(),
    type: text("type", { enum: LOCATION_TYPES }).notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "locations_warehouse_fk",
      columns: [t.warehouseId, t.orgId],
      foreignColumns: [warehouses.id, warehouses.orgId],
    }).onDelete("restrict"),
    unique("locations_warehouse_id_code_key").on(t.warehouseId, t.code),
    unique("locations_id_org_id_key").on(t.id, t.orgId),
    uniqueIndex("locations_one_default_per_warehouse")
      .on(t.warehouseId)
      .where(sql`is_default`),
    check(
      "locations_code_format_check",
      sql`char_length(code::text) BETWEEN 1 AND 40 AND code::text = btrim(code::text)`,
    ),
    check("locations_name_length_check", sql`char_length(name) BETWEEN 1 AND 120`),
    check("locations_type_check", inList("type", LOCATION_TYPES)),
    check("locations_default_is_sellable", sql`NOT is_default OR type = 'sellable'`),
  ],
);

/**
 * The stock ledger, append only: `pns_app` may only SELECT and INSERT, and only `postStock`
 * inserts. A trigger (in the migration) applies each row to `stock_balances` in the same
 * transaction, so app code never writes a balance.
 */
export const stockMovements = pgTable(
  "stock_movements",
  {
    id: id(),
    orgId: uuid("org_id").notNull(),
    clientId: uuid("client_id").notNull(),
    skuId: uuid("sku_id").notNull(),
    type: text("type", { enum: STOCK_MOVEMENT_TYPES }).notNull(),
    fromLocationId: uuid("from_location_id"),
    toLocationId: uuid("to_location_id"),
    qty: integer("qty").notNull(),
    reasonCode: text("reason_code", { enum: STOCK_REASON_CODES }),
    note: text("note"),
    /** The key of the request or scan that caused the row, behind its kind's prefix. */
    scanId: text("scan_id").notNull(),
    lineNo: integer("line_no").notNull().default(1),
    /** Null for the system; row level security pins it to the transaction's user. */
    actorUserId: uuid("actor_user_id"),
    /** Clock time read after the product locks, so a product's history is in lock order. */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({
      name: "stock_movements_sku_fk",
      columns: [t.skuId, t.clientId, t.orgId],
      foreignColumns: [skus.id, skus.clientId, skus.orgId],
    }).onDelete("restrict"),
    // Makes every post wait for a command that holds the client row FOR UPDATE (AC-18).
    foreignKey({
      name: "stock_movements_client_fk",
      columns: [t.clientId, t.orgId],
      foreignColumns: [clients.id, clients.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_movements_from_location_fk",
      columns: [t.fromLocationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_movements_to_location_fk",
      columns: [t.toLocationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_movements_actor_fk",
      columns: [t.actorUserId, t.orgId],
      foreignColumns: [users.id, users.orgId],
    }).onDelete("restrict"),
    // One request key posts once.
    unique("stock_movements_scan_key").on(t.orgId, t.scanId, t.lineNo),
    uniqueIndex("stock_movements_one_opening_key")
      .on(t.skuId, t.toLocationId)
      .where(sql`type = 'opening'`),
    index("stock_movements_sku_id_created_at_id_idx").on(
      t.skuId,
      t.createdAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    check("stock_movements_type_check", inList("type", STOCK_MOVEMENT_TYPES)),
    check(
      "stock_movements_opening_sides_check",
      sql`type <> 'opening' OR (to_location_id IS NOT NULL AND from_location_id IS NULL)`,
    ),
    check(
      "stock_movements_adjustment_sides_check",
      sql`type <> 'adjustment' OR num_nonnulls(from_location_id, to_location_id) = 1`,
    ),
    check("stock_movements_qty_check", sql.raw(`qty BETWEEN 1 AND ${STOCK_QUANTITY_MAX}`)),
    check("stock_movements_reason_code_check", inList("reason_code", STOCK_REASON_CODES)),
    check(
      "stock_movements_adjustment_has_reason",
      sql`(type = 'adjustment') = (reason_code IS NOT NULL)`,
    ),
    check("stock_movements_reason_adds_check", oneWay("add", "to_location_id")),
    check("stock_movements_reason_removes_check", oneWay("remove", "from_location_id")),
    check(
      "stock_movements_note_length_check",
      sql.raw(`char_length(note) BETWEEN 1 AND ${STOCK_NOTE_MAX}`),
    ),
    check("stock_movements_other_has_note", sql`reason_code <> 'other' OR note IS NOT NULL`),
    check(
      "stock_movements_scan_id_check",
      sql.raw(`char_length(scan_id) <= ${STOCK_SCAN_ID_MAX} AND scan_id ~ '^[a-z]+:.'`),
    ),
    check("stock_movements_line_no_check", sql`line_no >= 1`),
  ],
);

/**
 * On hand per product and location. Written only by the trigger on `stock_movements`; the
 * app login may only read it.
 */
export const stockBalances = pgTable(
  "stock_balances",
  {
    id: id(),
    orgId: uuid("org_id").notNull(),
    clientId: uuid("client_id").notNull(),
    skuId: uuid("sku_id").notNull(),
    locationId: uuid("location_id").notNull(),
    onHand: integer("on_hand").notNull(),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "stock_balances_sku_fk",
      columns: [t.skuId, t.clientId, t.orgId],
      foreignColumns: [skus.id, skus.clientId, skus.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_balances_location_fk",
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }).onDelete("restrict"),
    unique("stock_balances_sku_id_location_id_key").on(t.skuId, t.locationId),
    // Stock by place (feature 37), and the check of a location's foreign key.
    index("stock_balances_location_id_idx").on(t.locationId),
    index("stock_balances_client_on_hand_idx")
      .on(t.clientId)
      .where(sql`on_hand > 0`),
    check("stock_balances_on_hand_check", sql`on_hand >= 0`),
  ],
);

/**
 * Units set aside for an order (spec 0021): one active row per order line while the order holds
 * its stock. On hand does not change. Written only by `reservations.ts` in this package's
 * `stock` folder; `pns_app` may only turn an active row into a released one, once. A trigger
 * (migration 0016) refuses a row beyond what is available (`PS002`) and one that differs from
 * its order line (`PS003`). No `updated_at`: a row changes once, at `released_at`.
 */
export const reservations = pgTable(
  "reservations",
  {
    id: id(),
    orgId: uuid("org_id").notNull(),
    clientId: uuid("client_id").notNull(),
    orderId: uuid("order_id").notNull(),
    orderLineId: uuid("order_line_id").notNull(),
    skuId: uuid("sku_id").notNull(),
    warehouseId: uuid("warehouse_id").notNull(),
    qty: integer("qty").notNull(),
    status: text("status", { enum: RESERVATION_STATUSES }).notNull().default("active"),
    releaseReason: text("release_reason", { enum: RESERVATION_RELEASE_REASONS }),
    /** Clock time read after the product locks, like the ledger's. */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: "reservations_order_fk",
      columns: [t.orderId, t.clientId, t.orgId],
      foreignColumns: [orders.id, orders.clientId, orders.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "reservations_order_line_fk",
      columns: [t.orderLineId, t.orderId],
      foreignColumns: [orderLines.id, orderLines.orderId],
    }).onDelete("restrict"),
    foreignKey({
      name: "reservations_sku_fk",
      columns: [t.skuId, t.clientId, t.orgId],
      foreignColumns: [skus.id, skus.clientId, skus.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "reservations_warehouse_fk",
      columns: [t.warehouseId, t.orgId],
      foreignColumns: [warehouses.id, warehouses.orgId],
    }).onDelete("restrict"),
    uniqueIndex("reservations_one_active_per_line")
      .on(t.orderLineId)
      .where(sql`status = 'active'`),
    // What is reserved of a product.
    index("reservations_active_by_sku_idx")
      .on(t.skuId, t.warehouseId, t.qty)
      .where(sql`status = 'active'`),
    index("reservations_order_id_idx").on(t.orderId),
    check("reservations_qty_check", sql.raw(`qty BETWEEN 1 AND ${RESERVATION_QTY_MAX}`)),
    check("reservations_status_check", inList("status", RESERVATION_STATUSES)),
    check(
      "reservations_release_reason_check",
      inList("release_reason", RESERVATION_RELEASE_REASONS),
    ),
    check(
      "reservations_released_has_reason",
      sql`(status = 'released') = (release_reason IS NOT NULL)`,
    ),
    check("reservations_released_has_time", sql`(status = 'released') = (released_at IS NOT NULL)`),
  ],
);
