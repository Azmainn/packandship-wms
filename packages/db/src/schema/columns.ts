import { sql } from "drizzle-orm";
import { customType, timestamp, uuid } from "drizzle-orm/pg-core";

/** Case-insensitive text (Postgres `citext` extension, created by the first migration). */
export const citext = customType<{ data: string }>({
  dataType: () => "citext",
});

export const id = () =>
  uuid("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`);

export const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/** Kept current by the `set_updated_at` trigger the migration attaches to every table that has it. */
export const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const archivedAt = () => timestamp("archived_at", { withTimezone: true });

export const timestamps = () => ({ createdAt: createdAt(), updatedAt: updatedAt() });

/** `CHECK (column IN (...))` text for a status list. Values are code constants, never user input. */
export function inList(column: string, values: readonly string[]) {
  return sql.raw(`${column} IN (${values.map((v) => `'${v}'`).join(", ")})`);
}
