import type { USER_STATUSES } from "@pns/shared";
import type { Role } from "@pns/domain";
import { randomUUID } from "node:crypto";
import { arrayContains, eq, sql } from "drizzle-orm";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  APP_ROLE,
  AUTH_FN_ROLE,
  AUTH_ROLE,
  createDataProtection,
  customerSearchKeys,
  Database,
  MigratorDatabase,
  RELAY_ROLE,
  resolveScope,
  runMigrations,
  runSeed,
  schema as s,
  ScopeError,
  setupRoles,
  type TenantScope,
  type Tx,
  UnknownUserError,
  urlForRole,
  withBootstrapScope,
} from "./index";
import {
  createTestDatabase,
  createTestOrder,
  testBaseUrl,
  testKey,
  testPasswords,
  withRolesLock,
} from "./testing";

// Integration (spec 0003): row level security as the app login sees it. A throwaway
// database per file. Skipped locally without a database URL, never in CI.
const baseUrl = testBaseUrl();

type Priv = "SELECT" | "INSERT" | "UPDATE" | "DELETE";
const ALL_PRIVS: Priv[] = ["SELECT", "INSERT", "UPDATE", "DELETE"];
const SIU: Priv[] = ["SELECT", "INSERT", "UPDATE"];

/**
 * Table grants per role (spec 0003, grants table). A new table fails until it's listed. The
 * order status guard (migration 0009) checks `pns_app` by name: another login that may write
 * `orders` needs the guard widened first.
 */
const GRANTS: Record<string, { app: Priv[]; relay: Priv[] }> = {
  organizations: { app: ["SELECT"], relay: [] },
  warehouses: { app: SIU, relay: [] },
  // UPDATE on named columns only (migration 0007): pinned below.
  clients: { app: ["SELECT", "INSERT"], relay: [] },
  users: { app: SIU, relay: [] },
  // Deletable, but only from a scope that covers every client (spec 0024).
  user_scopes: { app: ALL_PRIVS, relay: [] },
  // UPDATE on named columns only (migration of spec 0015): pinned below.
  stores: { app: ["SELECT", "INSERT"], relay: [] },
  // UPDATE on named columns only (migration of spec 0014): pinned below.
  skus: { app: ["SELECT", "INSERT"], relay: [] },
  sku_barcodes: { app: ["SELECT", "INSERT"], relay: [] },
  orders: { app: SIU, relay: [] },
  order_lines: { app: SIU, relay: [] },
  order_events: { app: ["SELECT", "INSERT"], relay: [] },
  order_notes: { app: ["SELECT", "INSERT"], relay: [] },
  // Spec 0017: the ledger is append only, and only its trigger writes a balance.
  locations: { app: ["SELECT"], relay: [] },
  stock_movements: { app: ["SELECT", "INSERT"], relay: [] },
  stock_balances: { app: ["SELECT"], relay: [] },
  // UPDATE on three columns only (migration 0016): pinned below.
  reservations: { app: ["SELECT", "INSERT"], relay: [] },
  // UPDATE on named columns only (migration 0017): pinned below.
  store_connections: { app: ["SELECT", "INSERT"], relay: [] },
  sku_mappings: { app: ["SELECT", "INSERT"], relay: [] },
  sync_runs: { app: ["SELECT", "INSERT"], relay: [] },
  exceptions: { app: ["SELECT", "INSERT"], relay: [] },
  // UPDATE on named columns only (migration 0020): pinned below.
  webhook_inbox: { app: ["SELECT", "INSERT"], relay: [] },
  // UPDATE on named columns only (migration 0018): pinned below.
  import_jobs: { app: ["SELECT", "INSERT"], relay: [] },
  import_rows: { app: ["SELECT", "INSERT"], relay: [] },
  org_settings: { app: SIU, relay: [] },
  org_counters: { app: SIU, relay: [] },
  idempotency_keys: { app: ALL_PRIVS, relay: [] },
  outbox: { app: ["SELECT", "INSERT"], relay: ["SELECT"] },
  processed_events: { app: ["SELECT", "INSERT"], relay: [] },
  invites: { app: SIU, relay: [] },
  // Deletable, but only by the person who owns the row (spec 0020).
  saved_views: { app: ALL_PRIVS, relay: [] },
  audit_log: { app: ["SELECT", "INSERT"], relay: [] },
};

const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });

/** The Postgres error behind a drizzle error, if any. */
function pgError(e: unknown): { code?: string; message?: string } {
  const err = e as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  return err?.cause?.code ? err.cause : err;
}

async function failure(p: Promise<unknown>): Promise<{ code?: string; message?: string }> {
  try {
    await p;
  } catch (e) {
    return pgError(e);
  }
  throw new Error("expected the statement to fail");
}

const RLS_VIOLATION = /violates row-level security policy/;
const PERMISSION_DENIED = /permission denied/;

describe.skipIf(!baseUrl && !process.env.CI)("tenancy and row level security", () => {
  let tdb: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: MigratorDatabase;
  let app: Database;

  /** Org A: warehouses W1, W2; clients A1 (W1), A2 (W2). Org B: one client. One order each. */
  let f: Awaited<ReturnType<typeof makeFixtures>>;

  async function makeFixtures() {
    return owner.transaction(async (tx) => {
      const org = async (label: string) => {
        const [row] = await tx
          .insert(s.organizations)
          .values({ slug: `rls-${label}-${randomUUID().slice(0, 8)}`, name: label })
          .returning();
        return row!;
      };
      const warehouse = async (orgId: string, code: string) => {
        const [row] = await tx
          .insert(s.warehouses)
          .values({ orgId, code, name: code, isDefault: code === "W1" })
          .returning();
        return row!;
      };
      const client = async (orgId: string, warehouseId: string, code: string) => {
        const [c] = await tx
          .insert(s.clients)
          .values({ orgId, warehouseId, code, name: code })
          .returning();
        const [store] = await tx
          .insert(s.stores)
          .values({ orgId, clientId: c!.id, channel: "manual", name: "Manual" })
          .returning();
        const [sku] = await tx
          .insert(s.skus)
          .values({ orgId, clientId: c!.id, sku: "TEE", name: "Tee" })
          .returning();
        await tx
          .insert(s.skuBarcodes)
          .values({ orgId, clientId: c!.id, skuId: sku!.id, barcode: "0001" });
        const order = await createTestOrder(tx, dp, { storeId: store!.id });
        return { client: c!, store: store!, sku: sku!, order };
      };
      const user = async (
        orgId: string,
        role: Role,
        scopes: { warehouseId?: string; clientId?: string }[] = [],
        status: (typeof USER_STATUSES)[number] = "active",
      ) => {
        const [u] = await tx
          .insert(s.users)
          .values({ orgId, email: `${randomUUID()}@example.com`, name: role, role, status })
          .returning();
        for (const sc of scopes) {
          await tx.insert(s.userScopes).values({
            orgId,
            userId: u!.id,
            warehouseId: sc.warehouseId ?? null,
            clientId: sc.clientId ?? null,
          });
        }
        return u!;
      };

      const orgA = await org("a");
      const orgB = await org("b");
      const w1 = await warehouse(orgA.id, "W1");
      const w2 = await warehouse(orgA.id, "W2");
      const wb = await warehouse(orgB.id, "W1");
      const a1 = await client(orgA.id, w1.id, "A1");
      const a2 = await client(orgA.id, w2.id, "A2");
      const b1 = await client(orgB.id, wb.id, "B1");
      const users = {
        admin: await user(orgA.id, "admin"),
        finance: await user(orgA.id, "finance"),
        supervisor: await user(orgA.id, "supervisor", [{ warehouseId: w1.id }]),
        operator: await user(orgA.id, "operator", [{ warehouseId: w1.id }, { warehouseId: w2.id }]),
        clientAdmin: await user(orgA.id, "client_admin", [{ clientId: a1.client.id }]),
        clientViewer: await user(orgA.id, "client_viewer", [
          { clientId: a1.client.id },
          { clientId: a2.client.id },
        ]),
        disabledAdmin: await user(orgA.id, "admin", [], "disabled"),
        unscopedOperator: await user(orgA.id, "operator"),
        adminB: await user(orgB.id, "admin"),
      };
      return { orgA, orgB, w1, w2, a1, a2, b1, users };
    });
  }

  const scopeA1 = (): TenantScope => ({
    orgId: f.orgA.id,
    clientIds: [f.a1.client.id],
    userId: null,
  });

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 4, applicationName: "t" });
    app = new Database({ connectionString: tdb.appUrl, poolMax: 4, applicationName: "t" });
    f = await makeFixtures();
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  /** One raw connection as `url`'s login, closed after `fn`. */
  async function asLogin<T>(url: string, fn: (c: Client) => Promise<T>): Promise<T> {
    const c = new Client({ connectionString: url });
    await c.connect();
    try {
      return await fn(c);
    } finally {
      await c.end();
    }
  }

  it("AC-1: every table has RLS on, an app policy and exactly the listed grants", async () => {
    await asLogin(tdb.url, async (c) => {
      const { rows } = await c.query<{
        table: string;
        rls: boolean;
        forced: boolean;
        app_policies: number;
      }>(`
        select c.relname as table, c.relrowsecurity as rls, c.relforcerowsecurity as forced,
               (select count(*)::int from pg_policies p
                 where p.schemaname = 'public' and p.tablename = c.relname
                   and '${APP_ROLE}' = any(p.roles)) as app_policies
          from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind in ('r', 'p')`);
      expect(rows.map((r) => r.table).sort()).toEqual(Object.keys(GRANTS).sort());
      for (const r of rows) {
        expect(r.rls, r.table).toBe(true);
        expect(r.forced, r.table).toBe(false); // the owner (migrator) stays unfiltered
        expect(r.app_policies, r.table).toBeGreaterThan(0);
      }
      for (const [table, expected] of Object.entries(GRANTS)) {
        // pns_auth and pns_auth_fn hold no table grant in public (ADR 0005); the
        // functions' column reads are pinned in auth-login.test.ts.
        for (const [role, privs] of [
          [APP_ROLE, expected.app],
          [RELAY_ROLE, expected.relay],
          [AUTH_ROLE, []],
          [AUTH_FN_ROLE, []],
        ] as const) {
          const { rows: got } = await c.query<{ priv: Priv }>(
            `select p as priv from unnest($3::text[]) p
              where has_table_privilege($1, $2, p)`,
            [role, `public.${table}`, [...ALL_PRIVS, "TRUNCATE", "REFERENCES", "TRIGGER"]],
          );
          expect(got.map((g) => g.priv).sort(), `${role} on ${table}`).toEqual([...privs].sort());
        }
      }
      // The relay may change one outbox column and nothing else.
      const { rows: cols } = await c.query<{ column_name: string }>(
        `select column_name from information_schema.columns
          where table_schema = 'public' and table_name = 'outbox'
            and has_column_privilege($1, 'public.outbox', column_name, 'UPDATE')`,
        [RELAY_ROLE],
      );
      expect(cols.map((x) => x.column_name)).toEqual(["sent_at"]);
      // The app may change these client columns and no other: code, org_id, id and
      // created_at are fixed (spec 0009 AC-7).
      const { rows: clientCols } = await c.query<{ column_name: string }>(
        `select column_name from information_schema.columns
          where table_schema = 'public' and table_name = 'clients'
            and has_column_privilege($1, 'public.clients', column_name, 'UPDATE')`,
        [APP_ROLE],
      );
      expect(clientCols.map((x) => x.column_name).sort()).toEqual(
        ["archived_at", "name", "return_address", "shipping_only", "status", "warehouse_id"].sort(),
      );
      // A product never changes client or org; a barcode is only taken off (spec 0014 AC-11).
      const updatable = async (table: string) =>
        (
          await c.query<{ column_name: string }>(
            `select column_name from information_schema.columns
              where table_schema = 'public' and table_name = $2
                and has_column_privilege($1, 'public.' || $2, column_name, 'UPDATE')
              order by column_name`,
            [APP_ROLE, table],
          )
        ).rows.map((x) => x.column_name);
      expect(await updatable("skus")).toEqual(
        [
          "sku",
          "name",
          "image_url",
          "weight_oz",
          "length_in",
          "width_in",
          "height_in",
          "handling_flags",
          "reorder_level",
          "safety_stock",
          "status",
          "archived_at",
        ].sort(),
      );
      expect(await updatable("sku_barcodes")).toEqual(["removed_at"]);
      // A reservation is only released (spec 0021 AC-2).
      expect(await updatable("reservations")).toEqual(["release_reason", "released_at", "status"]);
      // The functions that read across orgs are the relay's alone.
      const { rows: runners } = await c.query<{ fn: string; role: string }>(
        `select f.fn, r.role from unnest($1::text[]) f(fn), unnest($2::text[]) r(role)
          where has_function_privilege(r.role, f.fn, 'EXECUTE')`,
        [
          [
            "app.orders_to_settle(text, timestamptz, uuid, integer)",
            "app.stock_reservation_differences(interval)",
            "app.reservation_guard()",
            "app.store_tokens_to_renew(timestamptz, uuid, integer)",
            "app.imports_to_purge(timestamptz, uuid, integer)",
            "app.stores_to_poll(uuid, integer)",
            "app.webhooks_to_purge(timestamptz, uuid, integer)",
          ],
          [APP_ROLE, RELAY_ROLE, AUTH_ROLE, AUTH_FN_ROLE],
        ],
      );
      expect(runners.map((r) => r.role)).toEqual(Array<string>(6).fill(RELAY_ROLE));
      expect(runners.map((r) => r.fn)).not.toContain("app.reservation_guard()");
      // A store never changes client, channel or shop domain (spec 0015 AC-12).
      expect(await updatable("stores")).toEqual(
        ["name", "status", "last_synced_at", "archived_at"].sort(),
      );
      // Spec 0022: nothing moves to another org, client, store, variant or kind.
      const fixed: Record<string, string[]> = {
        store_connections: ["client_id", "created_at", "org_id", "store_id", "updated_at"],
        sku_mappings: [
          "client_id",
          "created_at",
          "external_variant_id",
          "id",
          "org_id",
          "store_id",
          "updated_at",
        ],
        sync_runs: [
          "client_id",
          "created_at",
          "from_date",
          "id",
          "kind",
          "org_id",
          "started_at",
          "started_by",
          "store_id",
          "updated_at",
        ],
        exceptions: [
          "client_id",
          "first_seen_at",
          "id",
          "kind",
          "org_id",
          "source_ref",
          "store_id",
        ],
        // Spec 0026: what a message said, and whose it is.
        webhook_inbox: [
          "api_version",
          "client_id",
          "event_id",
          "id",
          "org_id",
          "received_at",
          "store_id",
          "topic",
          "triggered_at",
          "webhook_id",
        ],
        // Spec 0025: the file's hash, its owner and its purge day stay; so does a row's place.
        import_jobs: [
          "client_id",
          "created_at",
          "created_by",
          "file_sha256",
          "id",
          "org_id",
          "purge_after",
          "row_count",
          "store_id",
        ],
        import_rows: ["client_id", "job_id", "org_id", "row_no"],
      };
      for (const [table, columns] of Object.entries(fixed)) {
        const { rows: all } = await c.query<{ column_name: string }>(
          `select column_name from information_schema.columns
            where table_schema = 'public' and table_name = $1 order by column_name`,
          [table],
        );
        const changeable = await updatable(table);
        expect(
          all.map((x) => x.column_name).filter((name) => !changeable.includes(name)),
          table,
        ).toEqual(columns);
      }
    });
  });

  it("AC-2: the app login can't skip row level security", async () => {
    await asLogin(tdb.url, async (c) => {
      const { rows } = await c.query<{ rolname: string }>(
        `select rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb,
                (select count(*)::int from pg_auth_members m where m.member = r.oid) as member_of,
                (select count(*)::int from pg_tables t where t.tableowner = r.rolname) as owned
           from pg_roles r where rolname = any($1) order by rolname`,
        [[APP_ROLE, RELAY_ROLE, AUTH_ROLE, AUTH_FN_ROLE]],
      );
      expect(rows).toHaveLength(4);
      for (const r of rows) {
        expect(r, r.rolname).toMatchObject({
          rolsuper: false,
          rolbypassrls: false,
          rolcreaterole: false,
          rolcreatedb: false,
          member_of: 0,
          owned: 0,
        });
      }
    });
    const owner = new URL(tdb.url).username;
    const err = await asLogin(tdb.appUrl, (c) => failure(c.query(`SET ROLE "${owner}"`)));
    expect(err.code).toBe("42501");
    expect(await app.checkLogin()).toEqual({ login: APP_ROLE, problems: [] });
  });

  it("AC-2: the boot check refuses a login that reaches the owner through membership", async () => {
    const suffix = randomUUID().slice(0, 8);
    const ownerRole = `pns_t_owner_${suffix}`;
    const login = `pns_t_login_${suffix}`;
    const table = `zz_owned_${suffix}`;
    const password = `pw-${randomUUID()}`;
    const run = (q: string) => asLogin(tdb.url, (c) => c.query(q));
    // The migrator created ownerRole, so it may grant it and hand it a table.
    await run(`CREATE ROLE ${ownerRole} NOLOGIN`);
    await run(`CREATE ROLE ${login} LOGIN PASSWORD '${password}' IN ROLE ${ownerRole}`);
    const indirect = new Database({
      connectionString: urlForRole(tdb.url, login, password),
      poolMax: 1,
      applicationName: "t",
    });
    try {
      await run(`GRANT ${ownerRole} TO CURRENT_USER`);
      await run(`GRANT CREATE ON SCHEMA public TO ${ownerRole}`); // a new owner needs it
      await run(`CREATE TABLE public.${table} (id int)`);
      await run(`ALTER TABLE public.${table} OWNER TO ${ownerRole}`);
      const check = await indirect.checkLogin();
      expect(check.login).toBe(login);
      expect(check.problems.join("; ")).toMatch(/member of the owner of, 1 table/);
    } finally {
      await indirect.close();
      await run(`DROP TABLE IF EXISTS public.${table}`);
      await run(`REVOKE CREATE ON SCHEMA public FROM ${ownerRole}`);
      await run(`REVOKE ${ownerRole} FROM CURRENT_USER`).catch(() => undefined);
      await run(`DROP ROLE IF EXISTS ${login}`);
      await run(`DROP ROLE IF EXISTS ${ownerRole}`);
    }
  });

  it("AC-3: with no scope the app login sees nothing and can't insert", async () => {
    await asLogin(tdb.appUrl, async (c) => {
      for (const table of Object.keys(GRANTS)) {
        const { rows } = await c.query(`select count(*)::int as n from ${table}`);
        expect(rows[0].n, table).toBe(0);
      }
      const err = await failure(
        c.query("insert into warehouses (org_id, code, name) values ($1, 'X', 'X')", [f.orgA.id]),
      );
      expect(err.message).toMatch(RLS_VIOLATION);
    });
  });

  it("AC-3: a pooled connection carries no scope after commit or rollback", async () => {
    // The pool is private, so take it from its first checkout: only a query on this same
    // connection, outside any transaction, can show a scope that was left behind.
    const connect = vi.spyOn(Pool.prototype, "connect");
    const leftBehind = async () => {
      const { rows } = await (connect.mock.contexts[0] as Pool).query<{ scope: string }>(
        `select coalesce(current_setting('app.org_id', true), '')
             || coalesce(current_setting('app.client_ids', true), '')
             || coalesce(current_setting('app.user_id', true), '') as scope`,
      );
      return rows[0]?.scope;
    };
    const one = new Database({ connectionString: tdb.appUrl, poolMax: 1, applicationName: "t" });
    try {
      const all: TenantScope = { orgId: f.orgA.id, clientIds: "all", userId: f.users.admin.id };
      expect(await one.withScope(all, (tx) => tx.select().from(s.orders))).toHaveLength(2);
      expect(await leftBehind()).toBe("");
      await expect(one.withScope(all, () => Promise.reject(new Error("boom")))).rejects.toThrow(
        "boom",
      );
      expect(await leftBehind()).toBe("");
      // The next scope sees only its own settings.
      expect(
        await one.withScope({ ...all, clientIds: [] }, (tx) => tx.select().from(s.orders)),
      ).toHaveLength(0);
    } finally {
      connect.mockRestore();
      await one.close();
    }
  });

  it("AC-4: forged ids read nothing and change nothing", async () => {
    await app.withScope(scopeA1(), async (tx) => {
      for (const id of [f.b1.order.id, f.a2.order.id]) {
        expect(await tx.select().from(s.orders).where(eq(s.orders.id, id))).toEqual([]);
        expect(await tx.select().from(s.orderLines).where(eq(s.orderLines.orderId, id))).toEqual(
          [],
        );
        const res = await tx
          .update(s.orders)
          .set({ tags: ["forged"] })
          .where(eq(s.orders.id, id));
        expect(res.rowCount).toBe(0);
      }
      expect(await tx.select().from(s.clients).where(eq(s.clients.id, f.b1.client.id))).toEqual([]);
      expect(await tx.select().from(s.organizations)).toEqual([
        expect.objectContaining({ id: f.orgA.id }),
      ]);
    });
    // Nothing changed underneath.
    const tags = await owner.transaction((tx) =>
      tx
        .select({ tags: s.orders.tags })
        .from(s.orders)
        .where(eq(s.orders.tags, ["forged"])),
    );
    expect(tags).toEqual([]);
  });

  it("AC-4: a delete of a hidden row fails on the missing grant", async () => {
    const err = await failure(
      app.withScope(scopeA1(), (tx) => tx.delete(s.orders).where(eq(s.orders.id, f.b1.order.id))),
    );
    expect(err.message).toMatch(PERMISSION_DENIED);
  });

  it("AC-4: writes that would land outside the scope fail with 42501", async () => {
    const base = {
      storeId: f.a1.store.id,
      warehouseId: f.w1.id,
      source: "manual" as const,
      number: "PS-FORGED",
      placedAt: new Date(),
      shipToNameEnc: "x",
      shipToAddress1Enc: "x",
      shipToCityEnc: "x",
      shipToPostalCodeEnc: "x",
    };
    const cases: Array<(tx: Tx) => Promise<unknown>> = [
      // Another client of the same org.
      (tx) =>
        tx.insert(s.orders).values({
          ...base,
          orgId: f.orgA.id,
          clientId: f.a2.client.id,
          storeId: f.a2.store.id,
          warehouseId: f.w2.id,
          sourceId: randomUUID(),
        }),
      // Another org.
      (tx) =>
        tx.insert(s.orders).values({
          ...base,
          orgId: f.orgB.id,
          clientId: f.b1.client.id,
          storeId: f.b1.store.id,
          sourceId: randomUUID(),
        }),
      // Move a visible order to another client.
      (tx) =>
        tx.update(s.orders).set({ clientId: f.a2.client.id }).where(eq(s.orders.id, f.a1.order.id)),
      // An org level row for another org.
      (tx) => tx.insert(s.warehouses).values({ orgId: f.orgB.id, code: "X", name: "X" }),
      // An outbox event for a hidden client.
      (tx) =>
        tx
          .insert(s.outbox)
          .values({ orgId: f.orgA.id, clientId: f.a2.client.id, type: "t", payload: {} }),
    ];
    for (const run of cases) {
      const err = await failure(app.withScope(scopeA1(), run));
      expect(err.code).toBe("42501");
      expect(err.message).toMatch(RLS_VIOLATION);
    }
  });

  it("spec 0014 AC-11: a product keeps its client, and a barcode row only gets removed_at", async () => {
    const denied: Array<(tx: Tx) => Promise<unknown>> = [
      (tx) => tx.update(s.skus).set({ clientId: f.a1.client.id }),
      (tx) => tx.update(s.skus).set({ orgId: f.orgA.id }),
      (tx) => tx.update(s.skuBarcodes).set({ barcode: "x" }),
      (tx) => tx.update(s.skuBarcodes).set({ skuId: f.a1.sku.id }),
      (tx) => tx.delete(s.skuBarcodes),
    ];
    for (const run of denied) {
      const err = await failure(app.withScope(scopeA1(), run));
      expect(err.message).toMatch(PERMISSION_DENIED);
    }
    // Another client's row, or a row for it, is out of reach.
    const forged = await failure(
      app.withScope(scopeA1(), (tx) =>
        tx.insert(s.skuBarcodes).values({
          orgId: f.orgA.id,
          clientId: f.a2.client.id,
          skuId: f.a2.sku.id,
          barcode: "forged",
        }),
      ),
    );
    expect(forged.message).toMatch(RLS_VIOLATION);
    await app.withScope(scopeA1(), async (tx) => {
      const hidden = await tx
        .update(s.skuBarcodes)
        .set({ removedAt: new Date() })
        .where(eq(s.skuBarcodes.skuId, f.a2.sku.id));
      expect(hidden.rowCount).toBe(0);
    });
  });

  it("AC-5: the client list decides visibility; org tables show in every scope", async () => {
    const count = (clientIds: TenantScope["clientIds"]) =>
      app.withScope({ orgId: f.orgA.id, clientIds, userId: null }, async (tx) => ({
        clients: (await tx.select().from(s.clients)).length,
        stores: (await tx.select().from(s.stores)).length,
        skus: (await tx.select().from(s.skus)).length,
        barcodes: (await tx.select().from(s.skuBarcodes)).length,
        orders: (await tx.select().from(s.orders)).length,
        lines: (await tx.select().from(s.orderLines)).length,
        events: (await tx.select().from(s.orderEvents)).length,
        warehouses: (await tx.select().from(s.warehouses)).length,
        users: (await tx.select().from(s.users)).length,
      }));
    const org = { warehouses: 2, users: 8 };
    expect(await count("all")).toEqual({
      clients: 2,
      stores: 2,
      skus: 2,
      barcodes: 2,
      orders: 2,
      lines: 2,
      events: 2,
      ...org,
    });
    expect(await count([f.a1.client.id])).toEqual({
      clients: 1,
      stores: 1,
      skus: 1,
      barcodes: 1,
      orders: 1,
      lines: 1,
      events: 1,
      ...org,
    });
    expect(await count([])).toEqual({
      clients: 0,
      stores: 0,
      skus: 0,
      barcodes: 0,
      orders: 0,
      lines: 0,
      events: 0,
      ...org,
    });
    // A client of another org in the list shows nothing.
    expect((await count([f.b1.client.id])).orders).toBe(0);
  });

  it("AC-5: the app can create an order inside its scope", async () => {
    const order = await app.withScope(scopeA1(), (tx) =>
      createTestOrder(tx, dp, { storeId: f.a1.store.id }),
    );
    expect(order.clientId).toBe(f.a1.client.id);
    expect(order.number).toMatch(/^PS-\d{6}$/);
    // A store of a hidden client is "not found", never used.
    await expect(
      app.withScope(scopeA1(), (tx) => createTestOrder(tx, dp, { storeId: f.a2.store.id })),
    ).rejects.toMatchObject({ code: "STORE_NOT_FOUND" });
  });

  it("AC-6: resolveScope follows the role", async () => {
    const resolve = (userId: string, orgId = f.orgA.id) =>
      withBootstrapScope(app, orgId, (tx) => resolveScope(tx, userId));
    const sorted = (ids: string[]) => [...ids].sort();
    const u = f.users;
    expect(await resolve(u.admin.id)).toEqual({
      orgId: f.orgA.id,
      clientIds: "all",
      userId: u.admin.id,
    });
    expect((await resolve(u.finance.id)).clientIds).toBe("all");
    expect((await resolve(u.supervisor.id)).clientIds).toEqual([f.a1.client.id]);
    expect((await resolve(u.operator.id)).clientIds).toEqual(
      sorted([f.a1.client.id, f.a2.client.id]),
    );
    expect((await resolve(u.clientAdmin.id)).clientIds).toEqual([f.a1.client.id]);
    expect((await resolve(u.clientViewer.id)).clientIds).toEqual(
      sorted([f.a1.client.id, f.a2.client.id]),
    );
    expect((await resolve(u.disabledAdmin.id)).clientIds).toEqual([]);
    expect((await resolve(u.unscopedOperator.id)).clientIds).toEqual([]);
    // A user of another org is unknown in this org's bootstrap scope.
    await expect(resolve(u.adminB.id)).rejects.toBeInstanceOf(UnknownUserError);
    expect((await resolve(u.adminB.id, f.orgB.id)).orgId).toBe(f.orgB.id);
    // The resolved scope works as a scope.
    const scope = await resolve(u.supervisor.id);
    const orders = await app.withScope(scope, (tx) => tx.select().from(s.orders));
    expect(new Set(orders.map((o) => o.clientId))).toEqual(new Set([f.a1.client.id]));
  });

  it("spec 0015 AC-7: an archived client leaves the scope of its own users only", async () => {
    const resolve = (userId: string) =>
      withBootstrapScope(app, f.orgA.id, (tx) => resolveScope(tx, userId));
    const setStatus = (status: "active" | "paused" | "archived") =>
      owner.transaction((tx) =>
        tx
          .update(s.clients)
          .set({ status, archivedAt: status === "archived" ? new Date() : null })
          .where(eq(s.clients.id, f.a1.client.id)),
      );
    const u = f.users;
    const [a1, a2] = [f.a1.client.id, f.a2.client.id];
    const both = [a1, a2].sort();
    try {
      await setStatus("archived");
      const own = await resolve(u.clientAdmin.id);
      expect(own.clientIds).toEqual([]);
      expect((await resolve(u.clientViewer.id)).clientIds).toEqual([a2]);
      // Row level security hides every row of the client from its users.
      await app.withScope(own, async (tx) => {
        for (const table of [s.clients, s.stores, s.skus, s.skuBarcodes, s.orders, s.orderLines]) {
          expect(await tx.select().from(table)).toEqual([]);
        }
      });
      // Staff keep it, to read the history.
      expect((await resolve(u.admin.id)).clientIds).toBe("all");
      expect((await resolve(u.finance.id)).clientIds).toBe("all");
      expect((await resolve(u.supervisor.id)).clientIds).toEqual([a1]);
      expect((await resolve(u.operator.id)).clientIds).toEqual(both);
      // Back after a restore, which lands in paused; a paused client is in scope.
      await setStatus("paused");
      expect((await resolve(u.clientAdmin.id)).clientIds).toEqual([a1]);
      expect((await resolve(u.clientViewer.id)).clientIds).toEqual(both);
    } finally {
      await setStatus("active");
    }
  });

  it("spec 0015: an invite that also names an archived client stays readable and revocable", async () => {
    const [a1, a2] = [f.a1.client.id, f.a2.client.id];
    const caller = f.users.clientViewer.id; // holds A1 and A2
    const insert = (tx: Tx, userId: string, clientIds: string[]) =>
      tx
        .insert(s.invites)
        .values({
          orgId: f.orgA.id,
          userId,
          clientIds,
          tokenHash: randomUUID(),
          expiresAt: new Date(Date.now() + 60_000),
        })
        .returning({ id: s.invites.id });
    const made = await owner.transaction(async (tx) => {
      const ids: string[] = [];
      for (const clientIds of [[a1, a2], [a1], [a2], []]) {
        const [u] = await tx
          .insert(s.users)
          .values({
            orgId: f.orgA.id,
            email: `${randomUUID()}@example.com`,
            name: "i",
            role: "client_viewer",
            status: "invited",
          })
          .returning();
        ids.push((await insert(tx, u!.id, clientIds))[0]!.id);
      }
      return ids;
    });
    const [both, one, archivedOnly] = made as [string, string, string, string];
    // The scope once A2 is archived: A1 only.
    const scope = (userId: string | null): TenantScope => ({
      orgId: f.orgA.id,
      clientIds: [a1],
      userId,
    });
    const seen = async (sc: TenantScope) =>
      (await app.withScope(sc, (tx) => tx.select({ id: s.invites.id }).from(s.invites)))
        .map((r) => r.id)
        .sort();
    try {
      expect(await seen(scope(caller))).toEqual([both, one].sort());
      // Someone who never held A2, and a job with no user, see what they saw before.
      expect(await seen(scope(f.users.clientAdmin.id))).toEqual([one]);
      expect(await seen(scope(null))).toEqual([one]);
      expect(await seen({ ...scope(caller), clientIds: [] })).toEqual([]);
      const revoke = (sc: TenantScope, id: string) =>
        app.withScope(sc, (tx) =>
          tx.update(s.invites).set({ revokedAt: new Date() }).where(eq(s.invites.id, id)),
        );
      expect((await revoke(scope(caller), archivedOnly)).rowCount).toBe(0);
      expect((await revoke(scope(f.users.clientAdmin.id), both)).rowCount).toBe(0);
      expect((await revoke(scope(caller), both)).rowCount).toBe(1);
      // A new invite needs every client in the scope.
      const err = await failure(app.withScope(scope(caller), (tx) => insert(tx, caller, [a1, a2])));
      expect(err.message).toMatch(RLS_VIOLATION);
    } finally {
      await owner.transaction(async (tx) => {
        for (const id of made) await tx.delete(s.invites).where(eq(s.invites.id, id));
      });
    }
  });

  it("spec 0015 AC-12: a store keeps its client, channel and domain in every scope", async () => {
    const all: TenantScope = { orgId: f.orgA.id, clientIds: "all", userId: null };
    for (const scope of [all, scopeA1()]) {
      for (const set of [
        { shopDomain: "x.myshopify.com" },
        { channel: "shopify" as const },
        { clientId: f.a2.client.id },
        { orgId: f.orgB.id },
      ]) {
        const err = await failure(app.withScope(scope, (tx) => tx.update(s.stores).set(set)));
        expect(err.message, JSON.stringify(set)).toMatch(PERMISSION_DENIED);
      }
    }
    // The columns slice 2 and the channels write are open, in an all clients scope only.
    const rename = (scope: TenantScope) =>
      app.withScope(scope, (tx) =>
        tx.update(s.stores).set({ name: "Manual" }).where(eq(s.stores.id, f.a1.store.id)),
      );
    expect((await rename(all)).rowCount).toBe(1);
    expect((await rename(scopeA1())).rowCount).toBe(0);
  });

  it("AC-7: the app login deletes nothing but expired idempotency keys, a person's own saved views and (all clients) scope rows", async () => {
    const all: TenantScope = { orgId: f.orgA.id, clientIds: "all", userId: null };
    for (const table of [
      s.orders,
      s.clients,
      s.skus,
      s.skuBarcodes,
      s.users,
      s.warehouses,
      s.outbox,
    ]) {
      const err = await failure(app.withScope(all, (tx) => tx.delete(table)));
      expect(err.message).toMatch(PERMISSION_DENIED);
    }
    const eventId = randomUUID();
    await app.withScope(all, (tx) =>
      tx.insert(s.processedEvents).values({ orgId: f.orgA.id, consumer: "test", eventId }),
    );
    for (const run of [
      (tx: Tx) => tx.update(s.processedEvents).set({ consumer: "x" }),
      (tx: Tx) => tx.delete(s.processedEvents),
      (tx: Tx) => tx.update(s.outbox).set({ sentAt: new Date() }),
    ]) {
      const err = await failure(app.withScope(all, run));
      expect(err.message).toMatch(PERMISSION_DENIED);
    }

    const key = (orgId: string, k: string, expiresAt: Date) => ({
      orgId,
      command: "test",
      key: k,
      requestHash: "h",
      expiresAt,
    });
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 3_600_000);
    await owner.transaction((tx) =>
      tx
        .insert(s.idempotencyKeys)
        .values([
          key(f.orgA.id, "expired", past),
          key(f.orgA.id, "live", future),
          key(f.orgB.id, "expired-b", past),
        ]),
    );
    const deleted = await app.withScope(all, (tx) =>
      tx.delete(s.idempotencyKeys).returning({ key: s.idempotencyKeys.key }),
    );
    expect(deleted.map((d) => d.key)).toEqual(["expired"]);
    const left = await owner.transaction((tx) =>
      tx.select({ key: s.idempotencyKeys.key }).from(s.idempotencyKeys),
    );
    expect(left.map((l) => l.key).sort()).toEqual(["expired-b", "live"]);
  });

  it("spec 0020 AC-16: a saved view belongs to one person", async () => {
    const as = (orgId: string, userId: string | null): TenantScope => ({
      orgId,
      clientIds: "all",
      userId,
    });
    const { admin, finance, adminB } = f.users;
    const mine = as(f.orgA.id, admin.id);
    const view = (orgId: string, userId: string, name: string) => ({
      orgId,
      userId,
      surface: "orders" as const,
      name,
      params: { tab: "ready", clientId: null },
    });
    await app.withScope(mine, (tx) =>
      tx.insert(s.savedViews).values(view(f.orgA.id, admin.id, "Morning")),
    );
    const names = (scope: TenantScope) =>
      app.withScope(scope, async (tx) =>
        (await tx.select({ name: s.savedViews.name }).from(s.savedViews)).map((v) => v.name),
      );
    expect(await names(mine)).toEqual(["Morning"]);

    // A colleague, a caller with no user, another org, and the right person under another org.
    const others = [
      as(f.orgA.id, finance.id),
      as(f.orgA.id, null),
      as(f.orgB.id, adminB.id),
      as(f.orgB.id, admin.id),
    ];
    for (const other of others) {
      expect(await names(other)).toEqual([]);
      const changed = await app.withScope(other, (tx) =>
        tx.update(s.savedViews).set({ name: "Taken" }).returning(),
      );
      const deleted = await app.withScope(other, (tx) => tx.delete(s.savedViews).returning());
      expect([changed, deleted]).toEqual([[], []]);
      const forged = await failure(
        app.withScope(other, (tx) =>
          tx.insert(s.savedViews).values(view(f.orgA.id, admin.id, "Forged")),
        ),
      );
      expect(forged.message).toMatch(RLS_VIOLATION);
    }
    const givenAway = await failure(
      app.withScope(mine, (tx) => tx.update(s.savedViews).set({ userId: finance.id })),
    );
    expect(givenAway.message).toMatch(RLS_VIOLATION);

    // The person must belong to the org, also where the policy would let the row pass.
    const wrongOrg = await failure(
      app.withScope(as(f.orgB.id, admin.id), (tx) =>
        tx.insert(s.savedViews).values(view(f.orgB.id, admin.id, "Elsewhere")),
      ),
    );
    expect(wrongOrg.code).toBe("23503");

    // One name per person, whatever the letter case; a colleague may use it too.
    const again = await failure(
      app.withScope(mine, (tx) =>
        tx.insert(s.savedViews).values(view(f.orgA.id, admin.id, "MORNING")),
      ),
    );
    expect(again.code).toBe("23505");
    await app.withScope(as(f.orgA.id, finance.id), (tx) =>
      tx.insert(s.savedViews).values(view(f.orgA.id, finance.id, "Morning")),
    );

    const deleted = await app.withScope(mine, (tx) => tx.delete(s.savedViews).returning());
    expect(deleted.map((v) => v.userId)).toEqual([admin.id]);
    expect(await names(as(f.orgA.id, finance.id))).toEqual(["Morning"]);
  });

  it("spec 0020 AC-16: the database checks a saved view's name, list and size", async () => {
    const { id: userId } = f.users.admin;
    const insert = (over: { name?: string; surface?: "orders"; params?: unknown }) =>
      app.withScope({ orgId: f.orgA.id, clientIds: "all", userId }, (tx) =>
        tx
          .insert(s.savedViews)
          .values({ orgId: f.orgA.id, userId, surface: "orders", name: "A", params: {}, ...over }),
      );
    for (const bad of [
      { name: "" },
      { name: " A" },
      { name: "A\nB" },
      { name: "x".repeat(41) },
      { surface: "stock" as "orders" },
      { params: [] },
      { params: { a: "x".repeat(2000) } },
    ]) {
      expect((await failure(insert(bad))).code, JSON.stringify(bad)).toBe("23514");
    }
    await insert({ name: "x".repeat(40) });
  });

  it("spec 0020 AC-21: the search by name words finds the same orders as the policy", async () => {
    // Every order of the fixtures has the same made up name; its hash differs per org.
    const keys = (orgId: string) => customerSearchKeys(dp, orgId, "jane smith").nameWords;
    const search = (scope: Omit<TenantScope, "userId">, words: string[]) =>
      app.withScope({ ...scope, userId: null }, async (tx) => {
        const found = await tx.execute<{ id: string }>(
          sql`select id from app.orders_by_name_words(${sql.param(words)}::text[]) as id`,
        );
        const ids = found.rows.map((r) => r.id).sort();
        if (words.length === 0) return ids;
        // The same rows as the policy gives, so the two rules can't drift apart unseen.
        const seen = await tx
          .select({ id: s.orders.id })
          .from(s.orders)
          .where(arrayContains(s.orders.shipToNameBidx, words));
        expect(ids).toEqual(seen.map((r) => r.id).sort());
        return ids;
      });
    const { orgA, orgB, a1, a2, b1 } = f;
    const all = await search({ orgId: orgA.id, clientIds: "all" }, keys(orgA.id));
    expect(all).toEqual(expect.arrayContaining([a1.order.id, a2.order.id]));
    const onlyA1 = await search({ orgId: orgA.id, clientIds: [a1.client.id] }, keys(orgA.id));
    expect(onlyA1).toContain(a1.order.id);
    expect(onlyA1).not.toContain(a2.order.id);
    // Another org's keys, another org's client, no client, no word, and a word that is not there.
    expect(await search({ orgId: orgA.id, clientIds: "all" }, keys(orgB.id))).toEqual([]);
    expect(await search({ orgId: orgB.id, clientIds: [a1.client.id] }, keys(orgA.id))).toEqual([]);
    expect(await search({ orgId: orgB.id, clientIds: "all" }, keys(orgB.id))).toContain(
      b1.order.id,
    );
    expect(await search({ orgId: orgA.id, clientIds: [] }, keys(orgA.id))).toEqual([]);
    expect(await search({ orgId: orgA.id, clientIds: "all" }, [])).toEqual([]);
    expect(
      await search({ orgId: orgA.id, clientIds: "all" }, [keys(orgA.id)[0]!, "missing"]),
    ).toEqual([]);

    // With no scope at all, and for the logins that never search.
    const call = "select app.orders_by_name_words($1)";
    await asLogin(tdb.appUrl, async (c) => {
      expect((await c.query(call, [keys(orgA.id)])).rowCount).toBe(0);
    });
    for (const url of [tdb.relayUrl, tdb.authUrl]) {
      const err = await failure(asLogin(url, (c) => c.query(call, [keys(orgA.id)])));
      expect(err.message).toMatch(PERMISSION_DENIED);
    }
  });

  it("AC-8: the relay reads every org's outbox, marks rows sent and reads nothing else", async () => {
    await owner.transaction((tx) =>
      tx.insert(s.outbox).values([
        { orgId: f.orgA.id, clientId: f.a1.client.id, type: "relay.test", payload: {} },
        { orgId: f.orgB.id, clientId: null, type: "relay.test", payload: {} },
      ]),
    );
    await asLogin(tdb.relayUrl, async (c) => {
      const { rows } = await c.query<{ id: string; org_id: string }>(
        "select id, org_id from outbox where type = 'relay.test' and sent_at is null",
      );
      expect(new Set(rows.map((r) => r.org_id))).toEqual(new Set([f.orgA.id, f.orgB.id]));
      const sent = await c.query(
        "update outbox set sent_at = now() where type = 'relay.test' and sent_at is null",
      );
      expect(sent.rowCount).toBe(2);
      // A sent row is no longer the relay's to change.
      const again = await c.query("update outbox set sent_at = now() where type = 'relay.test'");
      expect(again.rowCount).toBe(0);
      for (const q of [
        "update outbox set type = 'x'",
        "insert into outbox (org_id, type, payload) values (gen_random_uuid(), 'x', '{}')",
        "delete from outbox",
        "select * from orders",
        "select * from organizations",
      ]) {
        expect((await failure(c.query(q))).message, q).toMatch(PERMISSION_DENIED);
      }
    });
  });

  it("AC-9: a malformed scope is rejected before any query", async () => {
    // Points at nothing: reaching the network would fail differently.
    const dead = new Database({
      connectionString: "postgres://nobody:x@127.0.0.1:1/none",
      poolMax: 1,
      applicationName: "t",
    });
    try {
      const fn = vi.fn(() => Promise.resolve());
      const bad: unknown[] = [
        { orgId: "not-a-uuid", clientIds: "all", userId: null },
        { orgId: randomUUID(), clientIds: ["x"], userId: null },
        { orgId: randomUUID(), clientIds: [`${randomUUID()}',*`], userId: null },
        { orgId: randomUUID(), clientIds: "*", userId: null },
        { orgId: randomUUID(), clientIds: "all", userId: "admin" },
      ];
      for (const scope of bad) {
        await expect(dead.withScope(scope as TenantScope, fn)).rejects.toBeInstanceOf(ScopeError);
      }
      expect(fn).not.toHaveBeenCalled();
    } finally {
      await dead.close();
    }
  });

  // Spec 0005 AC-9: a client only scope (a client admin) writes only its own client users.
  describe("spec 0005: org tables under a client only scope", () => {
    class Rollback extends Error {}
    /** Runs `fn` in a scope and rolls back, so the fixtures stay as they were. */
    async function tryIn<T>(scope: TenantScope, fn: (tx: Tx) => Promise<T>): Promise<T> {
      let out: T | undefined;
      await app
        .withScope(scope, async (tx) => {
          out = await fn(tx);
          throw new Rollback();
        })
        .catch((e: unknown) => {
          if (!(e instanceof Rollback)) throw e;
        });
      return out as T;
    }
    const newUser = (role: Role) => ({
      orgId: f.orgA.id,
      email: `${randomUUID()}@example.com`,
      name: "new",
      role,
    });
    const rename = (tx: Tx, id: string) =>
      tx.update(s.users).set({ name: "renamed" }).where(eq(s.users.id, id)).returning();

    it("can't create a staff user, but can create a client user and scope it to its client", async () => {
      for (const role of ["admin", "finance", "supervisor", "operator"] as const) {
        const err = await failure(
          app.withScope(scopeA1(), (tx) => tx.insert(s.users).values(newUser(role))),
        );
        expect(err.message, role).toMatch(RLS_VIOLATION);
      }
      const scoped = await tryIn(scopeA1(), async (tx) => {
        const [u] = await tx.insert(s.users).values(newUser("client_viewer")).returning();
        return tx
          .insert(s.userScopes)
          .values({ orgId: f.orgA.id, userId: u!.id, clientId: f.a1.client.id })
          .returning();
      });
      expect(scoped).toHaveLength(1);
    });

    it("can't scope a user to another client or to a warehouse", async () => {
      for (const target of [{ clientId: f.a2.client.id }, { warehouseId: f.w1.id }]) {
        const err = await failure(
          app.withScope(scopeA1(), async (tx) => {
            const [u] = await tx.insert(s.users).values(newUser("client_viewer")).returning();
            await tx.insert(s.userScopes).values({ orgId: f.orgA.id, userId: u!.id, ...target });
          }),
        );
        expect(err.message, JSON.stringify(target)).toMatch(RLS_VIOLATION);
      }
    });

    it("can't grant its client to staff or to a user who also holds another client", async () => {
      for (const u of [f.users.operator, f.users.clientViewer, f.users.unscopedOperator]) {
        const err = await failure(
          app.withScope(scopeA1(), (tx) =>
            tx.insert(s.userScopes).values({
              orgId: f.orgA.id,
              userId: u.id,
              clientId: f.a1.client.id,
            }),
          ),
        );
        expect(err.message, u.role).toMatch(RLS_VIOLATION);
      }
      // Nor move its own user's A1 row over to that other team's user.
      const err = await failure(
        app.withScope(scopeA1(), (tx) =>
          tx
            .update(s.userScopes)
            .set({ userId: f.users.clientViewer.id })
            .where(eq(s.userScopes.userId, f.users.clientAdmin.id)),
        ),
      );
      expect(err.message).toMatch(RLS_VIOLATION);
    });

    it("changes only users whose every scope is inside its clients", async () => {
      const { users } = f;
      // Staff, a user who also sees A2, and an unscoped staff user: nothing changes.
      for (const u of [users.operator, users.supervisor, users.admin, users.clientViewer]) {
        expect(await tryIn(scopeA1(), (tx) => rename(tx, u.id)), u.role).toHaveLength(0);
      }
      expect(await tryIn(scopeA1(), (tx) => rename(tx, users.clientAdmin.id))).toHaveLength(1);
      // Their scope rows for A2 can't be touched either.
      const moved = await tryIn(scopeA1(), (tx) =>
        tx
          .update(s.userScopes)
          .set({ clientId: f.a1.client.id })
          .where(eq(s.userScopes.userId, users.clientViewer.id))
          .returning(),
      );
      expect(moved).toHaveLength(0);
      // Nor can a client user be promoted to staff.
      const err = await failure(
        app.withScope(scopeA1(), (tx) =>
          tx.update(s.users).set({ role: "admin" }).where(eq(s.users.id, users.clientAdmin.id)),
        ),
      );
      expect(err.message).toMatch(RLS_VIOLATION);
    });

    it("spec 0024: deletes no scope row, not even its own user's", async () => {
      const left = () =>
        owner.transaction((tx) =>
          tx.select({ id: s.userScopes.id }).from(s.userScopes).orderBy(s.userScopes.id),
        );
      const before = await left();
      expect(before.length).toBeGreaterThan(0);
      const none: TenantScope = { orgId: f.orgA.id, clientIds: [], userId: null };
      const orgB: TenantScope = { orgId: f.orgB.id, clientIds: "all", userId: null };
      const mine = eq(s.userScopes.userId, f.users.clientAdmin.id);
      for (const scope of [scopeA1(), none, orgB]) {
        // The row it asks for is there to be found, so only the policy keeps it.
        const gone = await app.withScope(scope, (tx) =>
          tx.delete(s.userScopes).where(mine).returning(),
        );
        expect(gone, JSON.stringify(scope)).toHaveLength(0);
      }
      expect(await left()).toEqual(before);
      const all: TenantScope = { orgId: f.orgA.id, clientIds: "all", userId: null };
      expect(
        await tryIn(all, (tx) => tx.delete(s.userScopes).where(mine).returning()),
      ).not.toHaveLength(0);
    });

    it("may switch its own user between client roles", async () => {
      const out = await tryIn(scopeA1(), (tx) =>
        tx
          .update(s.users)
          .set({ role: "client_viewer" })
          .where(eq(s.users.id, f.users.clientAdmin.id))
          .returning(),
      );
      expect(out.map((u) => u.role)).toEqual(["client_viewer"]);
    });

    it("the definer check relies on these tables not forcing row level security", async () => {
      // app.user_in_scope reads users and user_scopes as their owner. FORCE would make
      // it see nothing and silently refuse every client admin write.
      const { rows } = await asLogin(tdb.url, (c) =>
        c.query<{ t: string }>(
          `select relname as t from pg_class where relforcerowsecurity
              and relname in ('users', 'user_scopes')`,
        ),
      );
      expect(rows).toEqual([]);
    });

    it("can't write warehouses or org settings, but still reads them", async () => {
      const ins = await failure(
        app.withScope(scopeA1(), (tx) =>
          tx.insert(s.warehouses).values({ orgId: f.orgA.id, code: "W9", name: "W9" }),
        ),
      );
      expect(ins.message).toMatch(RLS_VIOLATION);
      const set = await failure(
        app.withScope(scopeA1(), (tx) =>
          tx.insert(s.orgSettings).values({ orgId: f.orgA.id, key: "x", value: 1 }),
        ),
      );
      expect(set.message).toMatch(RLS_VIOLATION);
      const upd = await tryIn(scopeA1(), (tx) =>
        tx.update(s.warehouses).set({ name: "x" }).where(eq(s.warehouses.id, f.w1.id)).returning(),
      );
      expect(upd).toHaveLength(0);
      const read = await app.withScope(scopeA1(), (tx) => tx.select().from(s.warehouses));
      expect(read.map((w) => w.code).sort()).toEqual(["W1", "W2"]);
    });

    it("an all clients scope still writes all of them", async () => {
      const all: TenantScope = { orgId: f.orgA.id, clientIds: "all", userId: null };
      const out = await tryIn(all, async (tx) => ({
        staff: await tx.insert(s.users).values(newUser("operator")).returning(),
        renamed: await rename(tx, f.users.operator.id),
        warehouse: await tx
          .update(s.warehouses)
          .set({ name: "x" })
          .where(eq(s.warehouses.id, f.w1.id))
          .returning(),
        setting: await tx
          .insert(s.orgSettings)
          .values({ orgId: f.orgA.id, key: "x", value: 1 })
          .returning(),
      }));
      expect(out.staff).toHaveLength(1);
      expect(out.renamed).toHaveLength(1);
      expect(out.warehouse).toHaveLength(1);
      expect(out.setting).toHaveLength(1);
    });
  });

  it("AC-10: migrate, seed and roles still run as the migrator, again and again", async () => {
    await runMigrations(tdb.url);
    const first = await runSeed(tdb.url, { orgSlug: "seed-org" });
    const second = await runSeed(tdb.url, { orgSlug: "seed-org" });
    expect(second.orgId).toBe(first.orgId);

    const passwords = testPasswords();
    const { appPassword, relayPassword, authPassword } = passwords;
    const spies = (["log", "info", "warn", "error"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    try {
      await withRolesLock(baseUrl ?? tdb.url, async () => {
        await setupRoles(tdb.url, passwords);
        await setupRoles(tdb.url, passwords);
      });
      const printed = spies.flatMap((spy) => spy.mock.calls.flat().map(String)).join("\n");
      expect(printed).not.toContain(appPassword);
      expect(printed).not.toContain(relayPassword);
      expect(printed).not.toContain(authPassword);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
    // The three logins still work after a re-run.
    expect(await asLogin(tdb.appUrl, (c) => c.query("select 1"))).toBeTruthy();
    expect(await asLogin(tdb.relayUrl, (c) => c.query("select 1"))).toBeTruthy();
    expect(await asLogin(tdb.authUrl, (c) => c.query("select 1"))).toBeTruthy();
    // The seed org is invisible to the app until a scope names it.
    const n = await app.withScope({ orgId: first.orgId, clientIds: "all", userId: null }, (tx) =>
      tx.execute(sql`select count(*)::int as n from warehouses`),
    );
    expect(n.rows[0]).toEqual({ n: 1 });
  });
});
