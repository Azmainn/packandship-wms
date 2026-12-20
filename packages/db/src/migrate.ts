import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

/** The reviewed SQL migrations, shipped beside `dist/` in this package. */
export const MIGRATIONS_FOLDER = path.resolve(__dirname, "..", "migrations");

/**
 * Apply every pending migration (forward only, CLAUDE.md rule 13). Safe to run again:
 * applied migrations are recorded in `drizzle.__drizzle_migrations` and skipped.
 */
export async function runMigrations(connectionString: string): Promise<void> {
  const pool = new Pool({ connectionString, max: 1, application_name: "pns-migrate" });
  try {
    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await pool.end();
  }
}
