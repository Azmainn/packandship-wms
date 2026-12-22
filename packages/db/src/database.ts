import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { z } from "zod";
import * as schema from "./schema";

export type Schema = typeof schema;
export type Db = NodePgDatabase<Schema>;
/** An open transaction. Helpers that change several rows take one, so callers own the boundary. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Database logins created by migration 0001 (spec 0003). */
export const APP_ROLE = "pns_app";
export const RELAY_ROLE = "pns_relay";
/** Better Auth's login (ADR 0005, migration 0006): the auth tables and nothing else. */
export const AUTH_ROLE = "pns_auth";
/** Connections in the `pns_auth` pool of one process (spec 0009; no variable). */
export const AUTH_POOL_MAX = 5;
/** Owns the four `app.auth_*` functions (migration 0006); never logs in. */
export const AUTH_FN_ROLE = "pns_auth_fn";

export interface DatabaseOptions {
  connectionString: string;
  poolMax: number;
  /** Shown in pg_stat_activity, e.g. "pns-api". */
  applicationName: string;
  /**
   * The `pns_auth` login (`DATABASE_AUTH_URL`) behind `authDb`, a second pool of
   * `AUTH_POOL_MAX` connections. Only the API needs it; without it `authDb` throws.
   */
  authConnectionString?: string | undefined;
}

/**
 * Who a transaction acts for. `clientIds: "all"` means every client of the org;
 * a list means exactly those clients; `[]` means no client owned rows. `userId` is
 * `null` for a system job.
 */
export interface TenantScope {
  orgId: string;
  clientIds: "all" | readonly string[];
  userId: string | null;
}

export const tenantScopeSchema = z.object({
  orgId: z.uuid(),
  clientIds: z.union([z.literal("all"), z.array(z.uuid()).readonly()]),
  userId: z.uuid().nullable(),
});

/** Thrown before any query when a scope is malformed (AC-9). Never echoes the values. */
export class ScopeError extends Error {
  constructor() {
    super("Invalid tenant scope: orgId, clientIds and userId must be UUIDs");
    this.name = "ScopeError";
  }
}

/**
 * A lost connection (a Postgres restart, a dropped socket) must not end the process.
 * The pool listens for idle clients only and stops listening at checkout, so each
 * client gets its own listener too. The query in flight still rejects, and the next
 * checkout reconnects.
 */
export function surviveLostConnections(
  pool: Pool,
  onLost: (error: Error) => void = () => undefined,
): void {
  pool.on("error", onLost);
  pool.on("connect", (client) => client.on("error", onLost));
}

function createPool(options: DatabaseOptions): Pool {
  const pool = new Pool({
    connectionString: options.connectionString,
    max: options.poolMax,
    application_name: options.applicationName,
    connectionTimeoutMillis: 5_000,
  });
  surviveLostConnections(pool);
  return pool;
}

async function ping(pool: Pool): Promise<number> {
  const result = await pool.query<{ v: string }>(
    "select current_setting('server_version_num') as v",
  );
  return Number(result.rows[0]?.v);
}

/** Problems with the app's own login (spec 0003, key invariants). Empty means safe. */
export interface LoginCheck {
  login: string;
  problems: string[];
}

/**
 * What can make a login skip row level security or reach what it shouldn't: a
 * superuser, BYPASSRLS, membership in such a role, or owning a table (in `public`
 * only, or in any schema when `ownedIn` is null).
 */
async function checkPoolLogin(pool: Pool, ownedIn: "public" | null): Promise<LoginCheck> {
  // pg_has_role(..., 'MEMBER') covers direct and inherited membership and any
  // role the login could SET ROLE to, so a login that reaches the owner (or a
  // superuser or BYPASSRLS role) through membership is refused too.
  const { rows } = await pool.query<{
    login: string;
    rolsuper: boolean;
    rolbypassrls: boolean;
    owned: string;
    via: string | null;
  }>(
    `select r.rolname as login, r.rolsuper, r.rolbypassrls,
            (select count(*) from pg_tables t
              where ($1::text is null and t.schemaname not in ('pg_catalog', 'information_schema')
                     or t.schemaname = $1::text)
                and pg_has_role(r.oid, t.tableowner::name, 'MEMBER')) as owned,
            (select string_agg(m.rolname, ', ' order by m.rolname) from pg_roles m
              where m.oid <> r.oid and (m.rolsuper or m.rolbypassrls)
                and pg_has_role(r.oid, m.oid, 'MEMBER')) as via
       from pg_roles r where r.rolname = current_user`,
    [ownedIn],
  );
  const row = rows[0];
  if (!row) return { login: "unknown", problems: ["login not found in pg_roles"] };
  const problems: string[] = [];
  if (row.rolsuper) problems.push("is a superuser");
  if (row.rolbypassrls) problems.push("has BYPASSRLS");
  if (row.via) problems.push(`is a member of a superuser or BYPASSRLS role (${row.via})`);
  if (Number(row.owned) > 0) {
    const where = ownedIn ? `in ${ownedIn}` : "in the database";
    problems.push(`owns, or is a member of the owner of, ${row.owned} table(s) ${where}`);
  }
  return { login: row.login, problems };
}

/**
 * The app's pool, connected as `pns_app` (`DATABASE_URL`). Every tenant query runs
 * inside `withScope`, which tells Postgres the org and the visible clients; row
 * level security filters everything else. There is no unscoped transaction here.
 */
export class Database {
  readonly #pool: Pool;
  readonly #db: Db;
  readonly #authPool: Pool | undefined;
  readonly #authDb: Db | undefined;

  constructor(options: DatabaseOptions) {
    this.#pool = createPool(options);
    this.#db = drizzle(this.#pool, { schema });
    if (options.authConnectionString) {
      this.#authPool = createPool({
        connectionString: options.authConnectionString,
        poolMax: AUTH_POOL_MAX,
        applicationName: `${options.applicationName}-auth`,
      });
      this.#authDb = drizzle(this.#authPool, { schema });
    }
  }

  /** Round trip to Postgres. Resolves to the server version number, e.g. 160004. */
  ping(): Promise<number> {
    return ping(this.#pool);
  }

  /**
   * The Drizzle handle for Better Auth, the session guard, lockouts and rate limits
   * (spec 0004), on its own pool as `pns_auth` (ADR 0005). That login reaches the
   * `auth` schema only: a tenant table read through it fails with `permission
   * denied`. Use `withScope` for those; a tenant transaction changes auth tables
   * only through the `app.auth_*` functions.
   */
  get authDb(): Db {
    if (!this.#authDb) {
      throw new Error("This Database has no auth pool: pass authConnectionString");
    }
    return this.#authDb;
  }

  /**
   * The one lookup before any scope exists (`app.open_invite`, spec 0004): the open
   * invite behind a token hash, on the app login with no scope. Undefined when the
   * hash names no open invite.
   */
  async openInvite(tokenHash: string): Promise<{ inviteId: string; orgId: string } | undefined> {
    const { rows } = await this.#pool.query<{ invite_id: string; org_id: string }>(
      "select invite_id, org_id from app.open_invite($1)",
      [tokenHash],
    );
    const row = rows[0];
    return row ? { inviteId: row.invite_id, orgId: row.org_id } : undefined;
  }

  /**
   * Run `fn` in one transaction scoped to `scope`. The settings are transaction
   * local (`set_config(..., true)`), so a pooled connection never carries them
   * into the next checkout. Commits when `fn` resolves, rolls back when it throws.
   */
  withScope<T>(scope: TenantScope, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const parsed = tenantScopeSchema.safeParse(scope);
    if (!parsed.success) return Promise.reject(new ScopeError());
    const { orgId, clientIds, userId } = parsed.data;
    const clients = clientIds === "all" ? "*" : clientIds.join(",");
    return this.#db.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.org_id', ${orgId}, true),
                   set_config('app.client_ids', ${clients}, true),
                   set_config('app.user_id', ${userId ?? ""}, true)`,
      );
      return fn(tx);
    });
  }

  /**
   * The scope settings a connection shows outside any transaction. Always empty
   * strings: `withScope` sets them transaction local. Tests use it to prove a pooled
   * connection carries no scope into the next checkout (AC-3).
   */
  async settingsOutsideScope(): Promise<{ orgId: string; clientIds: string; userId: string }> {
    const { rows } = await this.#pool.query<{ org: string; clients: string; usr: string }>(
      `select coalesce(current_setting('app.org_id', true), '') as org,
              coalesce(current_setting('app.client_ids', true), '') as clients,
              coalesce(current_setting('app.user_id', true), '') as usr`,
    );
    const row = rows[0];
    return { orgId: row?.org ?? "", clientIds: row?.clients ?? "", userId: row?.usr ?? "" };
  }

  /**
   * Checks that this pool's login can't skip row level security: not a superuser,
   * no BYPASSRLS, owns no table in `public`. The API refuses to start otherwise.
   */
  async checkLogin(): Promise<LoginCheck> {
    const check = await checkPoolLogin(this.#pool, "public");
    // ADR 0005: the app login reaches no auth table, belongs to neither auth role,
    // and the four app.auth_* functions still run as pns_auth_fn (a restore with
    // --no-owner hands them to the restoring login, which RLS does not bind).
    const { rows } = await this.#pool.query<{
      auth_usage: boolean;
      via: string | null;
      fns: string | null;
    }>(
      `select has_schema_privilege(current_user, 'auth', 'USAGE') as auth_usage,
              (select string_agg(m.rolname, ', ' order by m.rolname) from pg_roles m
                where m.rolname in ('pns_auth', 'pns_auth_fn')
                  and pg_has_role(current_user, m.oid, 'MEMBER')) as via,
              (select string_agg(p.proname || ' (' || pg_get_userbyid(p.proowner) || ')', ', '
                                 order by p.proname)
                 from pg_proc p
                where p.pronamespace = 'app'::regnamespace and p.proname like 'auth\\_%'
                  and pg_get_userbyid(p.proowner) <> 'pns_auth_fn') as fns`,
    );
    const row = rows[0];
    if (row?.auth_usage) check.problems.push("can use schema auth");
    if (row?.via) check.problems.push(`is a member of an auth role (${row.via})`);
    if (row?.fns) check.problems.push(`auth functions not owned by pns_auth_fn: ${row.fns}`);
    return check;
  }

  /** Round trip on the auth pool (health, spec 0009). Rejects when there is none. */
  pingAuth(): Promise<number> {
    if (!this.#authPool) return Promise.reject(new Error("no auth pool"));
    return ping(this.#authPool);
  }

  /**
   * The same check for the auth pool (spec 0009 AC-17), owning a table in any
   * schema counts. Undefined when this Database has no auth pool.
   */
  async checkAuthLogin(): Promise<LoginCheck | undefined> {
    if (!this.#authPool) return undefined;
    const check = await checkPoolLogin(this.#authPool, null);
    // pns_auth belongs to no role at all (spec 0009 AC-14).
    const { rows } = await this.#authPool.query<{ via: string | null }>(
      `select string_agg(m.rolname, ', ' order by m.rolname) as via
         from pg_auth_members am join pg_roles m on m.oid = am.roleid
        where am.member = (select oid from pg_roles where rolname = current_user)`,
    );
    if (rows[0]?.via) check.problems.push(`is a member of ${rows[0].via}`);
    return check;
  }

  async close(): Promise<void> {
    await Promise.all([this.#pool.end(), this.#authPool?.end()]);
  }
}

/**
 * The privileged pool (`DATABASE_MIGRATOR_URL`): owns the tables, so row level
 * security doesn't filter it. For `db:seed`, `db:roles` and test setup only; the
 * API and worker never construct it.
 */
export class MigratorDatabase {
  readonly #pool: Pool;
  readonly #db: Db;

  constructor(options: DatabaseOptions) {
    this.#pool = createPool(options);
    this.#db = drizzle(this.#pool, { schema });
  }

  ping(): Promise<number> {
    return ping(this.#pool);
  }

  /** Run `fn` in one unscoped transaction; commits when `fn` resolves, rolls back when it throws. */
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#db.transaction(fn);
  }

  async close(): Promise<void> {
    await this.#pool.end();
  }
}

/**
 * An org wide scope with no acting user: for `resolveScope` and org wide system
 * jobs. The org id must come from a trusted source (the session record, a job
 * payload), never from a request.
 */
export function withBootstrapScope<T>(
  db: Database,
  orgId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.withScope({ orgId, clientIds: "all", userId: null }, fn);
}
