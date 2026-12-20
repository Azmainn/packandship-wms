import { Pool } from "pg";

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

  constructor(options: DatabaseOptions) {
    this.#pool = new Pool({
      connectionString: options.connectionString,
      max: options.poolMax,
      application_name: options.applicationName,
      connectionTimeoutMillis: 5_000,
    });
    // An idle client error must not crash the process; the next checkout reconnects.
    this.#pool.on("error", () => undefined);
  }

  /** Round trip to Postgres. Resolves to the server version number, e.g. 160004. */
  async ping(): Promise<number> {
    const result = await this.#pool.query<{ v: string }>(
      "select current_setting('server_version_num') as v",
    );
    return Number(result.rows[0]?.v);
  }

  async close(): Promise<void> {
    await this.#pool.end();
  }
}
