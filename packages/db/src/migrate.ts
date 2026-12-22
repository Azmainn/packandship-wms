import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { repairAuthFunctionOwner } from "./roles";

/** The reviewed SQL migrations, shipped beside `dist/` in this package. */
export const MIGRATIONS_FOLDER = path.resolve(__dirname, "..", "migrations");

/**
 * Apply every pending migration (forward only, CLAUDE.md rule 13). Safe to run again:
 * applied migrations are recorded in `drizzle.__drizzle_migrations` and skipped.
 */
export async function runMigrations(connectionString: string): Promise<void> {
  const client = new Client({ connectionString, application_name: "pns-migrate" });
  await client.connect();
  try {
    await repairAuthFunctionOwner(client);
  } finally {
    await client.end();
  }
  const pool = new Pool({ connectionString, max: 1, application_name: "pns-migrate" });
  try {
    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await pool.end();
  }
}

/** How long a deploy waits for another one to finish before it gives up. */
const DEPLOY_LOCK_WAIT_MS = 5 * 60_000;

/**
 * Runs `fn` while holding the one deploy lock of this database (spec 0007 AC-17), so
 * two starts at the same moment run one after the other. Postgres ties the lock to a
 * connection of its own and frees it when that connection ends, also after a crash.
 * Never call it inside `fn`: the inner call would wait for the outer one.
 */
export async function withDeployLock<T>(
  connectionString: string,
  fn: () => Promise<T>,
  options: { waitMs?: number } = {},
): Promise<T> {
  const waitMs = options.waitMs ?? DEPLOY_LOCK_WAIT_MS;
  const client = new Client({
    connectionString,
    application_name: "pns-deploy-lock",
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
  });
  let lost = false;
  client.on("error", () => (lost = true));
  await client.connect();
  try {
    // Keepalives: when a container vanishes, Postgres notices in about a minute.
    await client.query(
      `select set_config('lock_timeout', $1, false),
              set_config('tcp_keepalives_idle', '30', false),
              set_config('tcp_keepalives_interval', '10', false),
              set_config('tcp_keepalives_count', '3', false)`,
      [String(waitMs)],
    );
    await client
      .query("select pg_advisory_lock(hashtextextended('pns:predeploy', 0))")
      .catch((error: unknown) => {
        const tooLong = (error as { code?: string }).code === "55P03";
        throw new Error(
          tooLong
            ? `deploy lock: another deploy still holds it after ${waitMs / 1000} s`
            : "deploy lock: its database connection was lost while waiting",
          { cause: error },
        );
      });
    const result = await fn();
    // Without the lock another deploy may have run at the same time: don't call it done.
    await client.query("select 1").catch(() => (lost = true));
    if (lost) throw new Error("deploy lock: its database connection was lost during the deploy");
    return result;
  } finally {
    await client.end().catch(() => undefined);
  }
}
