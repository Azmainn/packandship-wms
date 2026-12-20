import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export * as schema from "./schema";
export * from "./protection";
export * from "./ship-to";
export * from "./orders";

export type Schema = typeof schema;
export type Db = NodePgDatabase<Schema>;
/** An open transaction. Helpers that change several rows take one, so callers own the boundary. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface DatabaseOptions {
  connectionString: string;
  poolMax: number;
  /** Shown in pg_stat_activity, e.g. "pns-api". */
  applicationName: string;
}

/**
 * Owns the connection pool. The raw `Pool` is never exported (spec 0001, wiring
 * rules): tenant queries will go through `withScope` once RLS lands (feature 5).
 */
export class Database {
  readonly #pool: Pool;
  readonly #db: Db;

  constructor(options: DatabaseOptions) {
    this.#pool = new Pool({
      connectionString: options.connectionString,
      max: options.poolMax,
      application_name: options.applicationName,
      connectionTimeoutMillis: 5_000,
    });
    // An idle client error must not crash the process; the next checkout reconnects.
    this.#pool.on("error", () => undefined);
    this.#db = drizzle(this.#pool, { schema });
  }

  /** Round trip to Postgres. Resolves to the server version number, e.g. 160004. */
  async ping(): Promise<number> {
    const result = await this.#pool.query<{ v: string }>(
      "select current_setting('server_version_num') as v",
    );
    return Number(result.rows[0]?.v);
  }

  /** Run `fn` in one transaction; it commits when `fn` resolves and rolls back when it throws. */
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#db.transaction(fn);
  }

  async close(): Promise<void> {
    await this.#pool.end();
  }
}
export { MIGRATIONS_FOLDER, runMigrations } from "./migrate";
export { SEED_DEFAULTS, runSeed, type SeedOptions } from "./seed";
