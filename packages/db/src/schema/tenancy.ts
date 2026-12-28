import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  check,
  foreignKey,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { type ReturnAddress, ROLES } from "@pns/domain";
import { CLIENT_STATUSES, USER_STATUSES } from "@pns/shared";
import { archivedAt, citext, id, inList, timestamps } from "./columns";

export const ORG_STATUSES = ["active", "suspended"] as const;
export const WAREHOUSE_STATUSES = ["active", "archived"] as const;

export const organizations = pgTable(
  "organizations",
  {
    id: id(),
    slug: citext("slug").notNull(),
    name: text("name").notNull(),
    status: text("status", { enum: ORG_STATUSES }).notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    unique("organizations_slug_key").on(t.slug),
    check("organizations_status_check", inList("status", ORG_STATUSES)),
  ],
);

export const warehouses = pgTable(
  "warehouses",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    code: citext("code").notNull(),
    name: text("name").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    address: jsonb("address"),
    /** The country it ships in: the area of its orders (spec 0022). No route changes it. */
    country: char("country", { length: 2 }).notNull().default("US"),
    timezone: text("timezone").notNull().default("America/New_York"),
    status: text("status", { enum: WAREHOUSE_STATUSES }).notNull().default("active"),
    archivedAt: archivedAt(),
    ...timestamps(),
  },
  (t) => [
    unique("warehouses_org_id_code_key").on(t.orgId, t.code),
    unique("warehouses_id_org_id_key").on(t.id, t.orgId),
    uniqueIndex("warehouses_one_default_per_org")
      .on(t.orgId)
      .where(sql`is_default`),
    check("warehouses_status_check", inList("status", WAREHOUSE_STATUSES)),
    check("warehouses_country_check", sql`country ~ '^[A-Z]{2}$'`),
  ],
);

export const clients = pgTable(
  "clients",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    warehouseId: uuid("warehouse_id").notNull(),
    code: citext("code").notNull(),
    name: text("name").notNull(),
    status: text("status", { enum: CLIENT_STATUSES }).notNull().default("onboarding"),
    shippingOnly: boolean("shipping_only").notNull().default(false),
    /** The client's own business address, stored plain. Null: returns go to the warehouse. */
    returnAddress: jsonb("return_address").$type<ReturnAddress>(),
    archivedAt: archivedAt(),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "clients_warehouse_fk",
      columns: [t.warehouseId, t.orgId],
      foreignColumns: [warehouses.id, warehouses.orgId],
    }).onDelete("restrict"),
    unique("clients_org_id_code_key").on(t.orgId, t.code),
    unique("clients_id_org_id_key").on(t.id, t.orgId),
    check("clients_status_check", inList("status", CLIENT_STATUSES)),
    // Spec 0009 AC-7: the code is stored in capitals. The cast matters: on citext `~`
    // ignores letter case, so small letters would pass without it.
    check("clients_code_format_check", sql`code::text ~ '^[A-Z0-9][A-Z0-9-]{0,10}[A-Z0-9]$'`),
    // Spec 0015 AC-12: both archive marks, or neither; an address is one object.
    check("clients_archived_agree", sql`(status = 'archived') = (archived_at IS NOT NULL)`),
    check(
      "clients_return_address_object",
      sql`return_address IS NULL OR jsonb_typeof(return_address) = 'object'`,
    ),
  ],
);

export const users = pgTable(
  "users",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    email: citext("email").notNull(),
    name: text("name").notNull(),
    role: text("role", { enum: ROLES }).notNull(),
    status: text("status", { enum: USER_STATUSES }).notNull().default("invited"),
    archivedAt: archivedAt(),
    ...timestamps(),
  },
  (t) => [
    unique("users_email_key").on(t.email),
    unique("users_id_org_id_key").on(t.id, t.orgId),
    check("users_role_check", inList("role", ROLES)),
    check("users_status_check", inList("status", USER_STATUSES)),
  ],
);

export const userScopes = pgTable(
  "user_scopes",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    userId: uuid("user_id").notNull(),
    warehouseId: uuid("warehouse_id"),
    clientId: uuid("client_id"),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "user_scopes_user_fk",
      columns: [t.userId, t.orgId],
      foreignColumns: [users.id, users.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "user_scopes_warehouse_fk",
      columns: [t.warehouseId, t.orgId],
      foreignColumns: [warehouses.id, warehouses.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "user_scopes_client_fk",
      columns: [t.clientId, t.orgId],
      foreignColumns: [clients.id, clients.orgId],
    }).onDelete("restrict"),
    unique("user_scopes_user_id_warehouse_id_key").on(t.userId, t.warehouseId),
    unique("user_scopes_user_id_client_id_key").on(t.userId, t.clientId),
    check("user_scopes_exactly_one_target", sql`num_nonnulls(warehouse_id, client_id) = 1`),
  ],
);

export const orgSettings = pgTable(
  "org_settings",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    key: text("key").notNull(),
    value: jsonb("value").notNull(),
    updatedBy: uuid("updated_by"),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ name: "org_settings_pkey", columns: [t.orgId, t.key] }),
    foreignKey({
      name: "org_settings_updated_by_fk",
      columns: [t.updatedBy, t.orgId],
      foreignColumns: [users.id, users.orgId],
    }).onDelete("restrict"),
  ],
);

export const orgCounters = pgTable(
  "org_counters",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    value: bigint("value", { mode: "number" }).notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ name: "org_counters_pkey", columns: [t.orgId, t.name] }),
    check("org_counters_value_check", sql`value >= 0`),
  ],
);
