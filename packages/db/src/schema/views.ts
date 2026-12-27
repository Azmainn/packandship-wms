import { sql } from "drizzle-orm";
import { SAVED_VIEW_SURFACES } from "@pns/shared";
import { check, foreignKey, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, inList, timestamps } from "./columns";
import { users } from "./tenancy";

/**
 * A person's own named filters of a list (spec 0020). Row level security shows and changes a
 * row only for its own user. `params` holds filters, never the words of a search.
 */
export const savedViews = pgTable(
  "saved_views",
  {
    id: id(),
    orgId: uuid("org_id").notNull(),
    userId: uuid("user_id").notNull(),
    surface: text("surface", { enum: SAVED_VIEW_SURFACES }).notNull(),
    name: text("name").notNull(),
    params: jsonb("params").notNull(),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "saved_views_user_fk",
      columns: [t.userId, t.orgId],
      foreignColumns: [users.id, users.orgId],
    }).onDelete("restrict"),
    uniqueIndex("saved_views_user_surface_name_key").on(t.userId, t.surface, sql`lower(name)`),
    check("saved_views_surface_check", inList("surface", SAVED_VIEW_SURFACES)),
    check(
      "saved_views_name_check",
      sql`char_length(name) BETWEEN 1 AND 40 AND name = btrim(name) AND name !~ '[[:cntrl:]]'`,
    ),
    check(
      "saved_views_params_check",
      sql`jsonb_typeof(params) = 'object' AND octet_length(params::text) <= 2000`,
    ),
  ],
);
