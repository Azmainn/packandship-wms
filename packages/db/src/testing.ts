import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { APP_ROLE, RELAY_ROLE } from "./database";
import { runMigrations } from "./migrate";
import { setupRoles, urlForRole } from "./roles";

/**
 * Passwords the test helper gives `pns_app` and `pns_relay`. Roles belong to the
 * whole cluster, so tests reuse the ones in the environment (CI and local `.env`)
 * rather than changing a developer's login.
 */
const testPasswords = () => ({
  appPassword: process.env.DATABASE_APP_PASSWORD ?? "pns-app-local-only",
  relayPassword: process.env.DATABASE_RELAY_PASSWORD ?? "pns-relay-local-only",
});

/** The privileged URL integration tests start from: the migrator, else `DATABASE_URL`. */
export const testBaseUrl = (): string | undefined =>
  process.env.DATABASE_MIGRATOR_URL ?? process.env.DATABASE_URL;

export interface TestDatabase {
  /** The migrator (owner) login: not filtered by row level security. */
  url: string;
  /** `pns_app`, as the API connects. */
  appUrl: string;
  /** `pns_relay`, as the outbox relay connects. */
  relayUrl: string;
  drop: () => Promise<void>;
}

/**
 * A throwaway, migrated database for one test file, created next to `baseUrl`'s
 * database (the login needs CREATEDB and CREATEROLE, as in CI and local dev). Runs
 * `db:roles` too, so `appUrl` and `relayUrl` can log in. `drop()` removes it.
 */
export async function createTestDatabase(baseUrl: string): Promise<TestDatabase> {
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
  const passwords = testPasswords();
  try {
    await runMigrations(url.toString());
    await setupRoles(url.toString(), passwords);
  } catch (error) {
    await drop(); // the caller never gets `drop` on this path
    throw error;
  }
  return {
    url: url.toString(),
    appUrl: urlForRole(url.toString(), APP_ROLE, passwords.appPassword),
    relayUrl: urlForRole(url.toString(), RELAY_ROLE, passwords.relayPassword),
    drop,
  };
}

/** Fresh 32 byte base64 keys for tests. */
export const testKey = () => randomBytes(32).toString("base64");
