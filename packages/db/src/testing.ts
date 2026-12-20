import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { runMigrations } from "./migrate";

/**
 * A throwaway, migrated database for one test file, created next to `DATABASE_URL`'s
 * database (the role needs CREATEDB, as in CI and local dev). `drop()` removes it.
 */
export async function createTestDatabase(
  baseUrl: string,
): Promise<{ url: string; drop: () => Promise<void> }> {
  const name = `pns_test_${randomBytes(6).toString("hex")}`;
  const admin = new Client({ connectionString: baseUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  const drop = async () => {
    const c = new Client({ connectionString: baseUrl });
    await c.connect();
    try {
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    } finally {
      await c.end();
    }
  };
  try {
    await runMigrations(url.toString());
  } catch (error) {
    await drop(); // the caller never gets `drop` on this path
    throw error;
  }
  return { url: url.toString(), drop };
}

/** Fresh 32 byte base64 keys for tests. */
export const testKey = () => randomBytes(32).toString("base64");
