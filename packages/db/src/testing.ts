import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { APP_ROLE, AUTH_ROLE, RELAY_ROLE } from "./database";
import { runMigrations } from "./migrate";
import { setupRoles, urlForRole, type RolePasswords } from "./roles";

/**
 * The passwords `db:roles` uses (`DATABASE_APP_PASSWORD`, `DATABASE_RELAY_PASSWORD`,
 * `DATABASE_AUTH_PASSWORD`). Roles belong to the whole cluster, so the test helper
 * sets the same ones a developer's `.env` has, never a default that would lock
 * their local app out.
 */
export function testPasswords(): RolePasswords {
  const appPassword = process.env.DATABASE_APP_PASSWORD;
  const relayPassword = process.env.DATABASE_RELAY_PASSWORD;
  const authPassword = process.env.DATABASE_AUTH_PASSWORD;
  if (!appPassword || !relayPassword || !authPassword) {
    throw new Error(
      "Integration tests set the pns_app, pns_relay and pns_auth passwords: export " +
        "DATABASE_APP_PASSWORD, DATABASE_RELAY_PASSWORD and DATABASE_AUTH_PASSWORD (the same " +
        "values db:roles uses, see .env.example).",
    );
  }
  return { appPassword, relayPassword, authPassword };
}

/**
 * The privileged URL integration tests start from. Never `DATABASE_URL`: that is the
 * `pns_app` login, which can't create a database.
 */
export const testBaseUrl = (): string | undefined => process.env.DATABASE_MIGRATOR_URL;

/**
 * Roles are shared by the whole cluster, so two test files setting the same role's
 * password at once fail with "tuple concurrently updated". Every test that runs
 * `setupRoles` does it inside this lock, taken in the base database all test files
 * share, so they queue instead.
 */
export async function withRolesLock<T>(baseUrl: string, fn: () => Promise<T>): Promise<T> {
  const lock = new Client({ connectionString: baseUrl });
  await lock.connect();
  try {
    await lock.query("select pg_advisory_lock(hashtext('pns_test_roles'))");
    return await fn();
  } finally {
    await lock.end(); // ending the session releases the lock
  }
}

export interface TestDatabase {
  /** The migrator (owner) login: not filtered by row level security. */
  url: string;
  /** `pns_app`, as the API connects. */
  appUrl: string;
  /** `pns_relay`, as the outbox relay connects. */
  relayUrl: string;
  /** `pns_auth`, as Better Auth and the session guard connect (ADR 0005). */
  authUrl: string;
  drop: () => Promise<void>;
}

/**
 * A throwaway, migrated database for one test file, created next to `baseUrl`'s
 * database (the login needs CREATEDB and CREATEROLE, as in CI and local dev). Runs
 * `db:roles` too, so `appUrl`, `relayUrl` and `authUrl` can log in. `drop()` removes it.
 */
export async function createTestDatabase(baseUrl: string): Promise<TestDatabase> {
  const passwords = testPasswords(); // before anything is created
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
    await withRolesLock(baseUrl, () => setupRoles(url.toString(), passwords));
  } catch (error) {
    await drop(); // the caller never gets `drop` on this path
    throw error;
  }
  return {
    url: url.toString(),
    appUrl: urlForRole(url.toString(), APP_ROLE, passwords.appPassword),
    relayUrl: urlForRole(url.toString(), RELAY_ROLE, passwords.relayPassword),
    authUrl: urlForRole(url.toString(), AUTH_ROLE, passwords.authPassword),
    drop,
  };
}

/** Fresh 32 byte base64 keys for tests. */
export const testKey = () => randomBytes(32).toString("base64");
