import type { USER_STATUSES } from "@pns/shared";
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  APP_ROLE,
  AUTH_FN_ROLE,
  AUTH_POOL_MAX,
  AUTH_ROLE,
  Database,
  MigratorDatabase,
  RELAY_ROLE,
  schema as s,
  type TenantScope,
  urlForRole,
} from "./index";
import { setupRoles } from "./roles";
import { createTestDatabase, testBaseUrl, testPasswords, withRolesLock } from "./testing";

// Integration (ADR 0005, spec 0009 AC-14, AC-15, AC-17): migration 0006 puts the
// auth tables on their own login. pns_app reaches no auth table, pns_auth reaches
// nothing else, and four SECURITY DEFINER functions are the only bridge.
const baseUrl = testBaseUrl();

const FUNCTIONS = [
  "auth_create_invited_user",
  "auth_reset_credentials",
  "auth_set_credential",
  "auth_set_invited_name",
] as const;
const PRIVS = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];
const SIUD = ["DELETE", "INSERT", "SELECT", "UPDATE"];
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

interface PgFailure {
  code?: string;
  message?: string;
}
function failure(e: unknown): PgFailure {
  const err = e as PgFailure & { cause?: PgFailure };
  return err?.cause?.code ? err.cause : err;
}

describe.skipIf(!baseUrl && !process.env.CI)("auth login split (migration 0006)", () => {
  let tdb: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: MigratorDatabase;
  let app: Database;
  let f: Awaited<ReturnType<typeof fixtures>>;

  async function asLogin<T>(url: string, fn: (c: Client) => Promise<T>): Promise<T> {
    const c = new Client({ connectionString: url });
    await c.connect();
    try {
      return await fn(c);
    } finally {
      await c.end();
    }
  }
  const asOwner = <T>(fn: (c: Client) => Promise<T>) => asLogin(tdb.url, fn);

  async function fixtures() {
    return owner.transaction(async (tx) => {
      const org = async (label: string) => {
        const [o] = await tx
          .insert(s.organizations)
          .values({ slug: `login-${label}-${randomUUID().slice(0, 8)}`, name: label })
          .returning();
        const [w] = await tx
          .insert(s.warehouses)
          .values({ orgId: o!.id, code: "W1", name: "W1", isDefault: true })
          .returning();
        const [c] = await tx
          .insert(s.clients)
          .values({ orgId: o!.id, warehouseId: w!.id, code: "C1", name: "C1" })
          .returning();
        return { org: o!, client: c! };
      };
      const a = await org("a");
      const b = await org("b");
      const user = async (
        orgId: string,
        status: (typeof USER_STATUSES)[number],
        withAuth: boolean,
      ) => {
        const email = `${randomUUID()}@example.com`;
        const [u] = await tx
          .insert(s.users)
          .values({ orgId, email, name: `User ${status}`, role: "operator", status })
          .returning();
        if (withAuth) {
          await tx.insert(s.authUser).values({ id: u!.id, orgId, email, name: u!.name });
        }
        return u!;
      };
      const invite = async (
        userId: string,
        orgId: string,
        extra: Partial<typeof s.invites.$inferInsert> = {},
      ) => {
        const [row] = await tx
          .insert(s.invites)
          .values({
            orgId,
            userId,
            tokenHash: hashOf(randomUUID()),
            expiresAt: new Date(Date.now() + 86_400_000),
            ...extra,
          })
          .returning();
        return row!;
      };
      const fresh = await user(a.org.id, "invited", false);
      const invited = await user(a.org.id, "invited", true);
      const active = await user(a.org.id, "active", true);
      const disabled = await user(a.org.id, "disabled", true);
      const archived = await user(a.org.id, "archived", true);
      const closed = await user(a.org.id, "invited", true);
      const neverJoined = await user(a.org.id, "invited", true);
      const invitedB = await user(b.org.id, "invited", false);
      const activeB = await user(b.org.id, "active", true);
      const past = new Date(Date.now() - 60_000);
      return {
        a,
        b,
        users: { fresh, invited, active, disabled, archived, closed, invitedB, activeB },
        invites: {
          open: await invite(invited.id, a.org.id),
          accepted: await invite(closed.id, a.org.id, { acceptedAt: past }),
          revoked: await invite(closed.id, a.org.id, { revokedAt: past }),
          expired: await invite(closed.id, a.org.id, { expiresAt: past }),
          disabled: await invite(disabled.id, a.org.id),
          archived: await invite(archived.id, a.org.id),
          orgB: await invite(activeB.id, b.org.id),
          toActive: await invite(active.id, a.org.id),
          recoverInvited: await invite(neverJoined.id, a.org.id, { kind: "recovery" }),
        },
      };
    });
  }

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 2, applicationName: "t" });
    app = new Database({
      connectionString: tdb.appUrl,
      poolMax: 2,
      applicationName: "t",
      authConnectionString: tdb.authUrl,
    });
    f = await fixtures();
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  /** Schemas (outside Postgres' own) where `role` has USAGE, and where it has CREATE. */
  async function schemasOf(c: Client, role: string) {
    const { rows } = await c.query<{ name: string; usage: boolean; create: boolean }>(
      `select nspname as name, has_schema_privilege($1, oid, 'USAGE') as usage,
              has_schema_privilege($1, oid, 'CREATE') as create
         from pg_namespace
        where nspname not in ('pg_catalog', 'information_schema') and nspname not like 'pg\\_%'`,
      [role],
    );
    const pick = (k: "usage" | "create") =>
      rows
        .filter((r) => r[k])
        .map((r) => r.name)
        .sort();
    return { usage: pick("usage"), create: pick("create") };
  }

  const byKey = <T extends { name: string; p?: string }>(rows: T[]) =>
    [...rows].sort((x, y) => `${x.name} ${x.p ?? ""}`.localeCompare(`${y.name} ${y.p ?? ""}`));

  const scopeA = (): TenantScope => ({ orgId: f.a.org.id, clientIds: "all", userId: null });

  /** Every row of the auth tables, so a refusal can prove it wrote nothing. */
  const authState = () =>
    asOwner(async (c) => {
      const out: Record<string, unknown[]> = {};
      for (const t of ['"user"', "account", "session", "two_factor"]) {
        out[t] = (await c.query(`select * from auth.${t} order by 1`)).rows;
      }
      return out;
    });

  /** Runs `statement` as pns_app in `scope`, expects PA001 and an unchanged auth schema. */
  async function expectRefused(fn: string, statement: ReturnType<typeof sql>, scope = scopeA()) {
    const before = await authState();
    const err = failure(
      await app
        .withScope(scope, (tx) => tx.execute(statement))
        .then(
          () => ({}),
          (e: unknown) => e,
        ),
    );
    expect(err.code, fn).toBe("PA001");
    // A fixed message naming the function only: no id, no email.
    expect(err.message, fn).toBe(`app.${fn} refused`);
    expect(await authState(), fn).toEqual(before);
  }

  describe("AC-14: grants in both directions", () => {
    it("pns_app can't read auth.account, auth.session or auth.user", async () => {
      for (const t of ["account", "session", '"user"', "two_factor", "rate_limit"]) {
        const err = await asLogin(tdb.appUrl, (c) => c.query(`select * from auth.${t}`)).catch(
          (e: unknown) => e as PgFailure,
        );
        expect(failure(err), t).toMatchObject({ code: "42501" });
        expect(failure(err).message, t).toMatch(/permission denied/);
      }
    });

    it("pns_auth can't read orders, clients or users, nor call app functions", async () => {
      for (const q of [
        "select * from public.orders",
        "select * from public.clients",
        "select * from public.users",
        "select * from public.invites",
        "select * from app.open_invite('x')",
        `select app.auth_set_credential('${randomUUID()}', 'x')`,
        "select app.org_id()",
      ]) {
        const err = await asLogin(tdb.authUrl, (c) => c.query(q)).catch(
          (e: unknown) => e as PgFailure,
        );
        expect(failure(err), q).toMatchObject({ code: "42501" });
        expect(failure(err).message, q).toMatch(/permission denied/);
      }
    });

    it("pns_auth reads and writes the auth tables, but deletes no auth user", async () => {
      await asLogin(tdb.authUrl, async (c) => {
        await c.query("insert into auth.rate_limit (key, count, last_request) values ($1, 1, 1)", [
          `t-${randomUUID()}`,
        ]);
        expect((await c.query("select id from auth.user")).rows.length).toBeGreaterThan(0);
        const err = await c.query("delete from auth.user").catch((e: unknown) => e as PgFailure);
        expect(failure(err)).toMatchObject({ code: "42501" });
      });
    });

    it("pins pns_auth: no superuser, no BYPASSRLS, no membership, owns nothing, only auth tables", async () => {
      await asOwner(async (c) => {
        const { rows: role } = await c.query(
          `select rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolinherit,
                  (select count(*)::int from pg_auth_members m where m.member = r.oid) as member_of,
                  (select count(*)::int from pg_class k where k.relowner = r.oid) as owned,
                  (select count(*)::int from pg_proc p where p.proowner = r.oid) as owned_fns
             from pg_roles r where rolname = $1`,
          [AUTH_ROLE],
        );
        expect(role).toEqual([
          {
            rolsuper: false,
            rolbypassrls: false,
            rolcreaterole: false,
            rolcreatedb: false,
            rolinherit: false,
            member_of: 0,
            owned: 0,
            owned_fns: 0,
          },
        ]);
        // Every table privilege it holds, in every schema of this database.
        const { rows: grants } = await c.query<{ name: string; p: string }>(
          `select n.nspname || '.' || k.relname as name, p
             from pg_class k join pg_namespace n on n.oid = k.relnamespace,
                  unnest($2::text[]) p
            where k.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
              and n.nspname not in ('pg_catalog', 'information_schema')
              and n.nspname not like 'pg_toast%'
              and (case when k.relkind = 'S' then has_sequence_privilege($1, k.oid, 'USAGE')
                        else has_table_privilege($1, k.oid, p) end)
            order by 1, 2`,
          [AUTH_ROLE, PRIVS],
        );
        const expected: { name: string; p: string }[] = [];
        for (const t of ["account", "rate_limit", "session", "sign_in_lockouts", "two_factor"]) {
          for (const p of SIUD) expected.push({ name: `auth.${t}`, p });
        }
        for (const p of ["INSERT", "SELECT", "UPDATE"]) expected.push({ name: "auth.user", p });
        for (const p of SIUD) expected.push({ name: "auth.verification", p });
        expect(byKey(grants)).toEqual(byKey(expected));
        // No column grant on any tenant table either.
        const { rows: cols } = await c.query(
          `select k.relname from pg_class k join pg_namespace n on n.oid = k.relnamespace
            where n.nspname in ('public', 'app', 'pgboss') and k.relkind in ('r', 'p')
              and has_any_column_privilege($1, k.oid, 'SELECT, INSERT, UPDATE')`,
          [AUTH_ROLE],
        );
        expect(cols).toEqual([]);
        // USAGE on auth, and on public (citext lives there; the USAGE every role has
        // must stay); CREATE nowhere.
        expect(await schemasOf(c, AUTH_ROLE)).toEqual({ usage: ["auth", "public"], create: [] });
      });
    });

    it("pins pns_auth_fn: no login, the listed table and column grants only, owns the four functions", async () => {
      await asOwner(async (c) => {
        const { rows: role } = await c.query(
          `select rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb,
                  (select count(*)::int from pg_auth_members m where m.member = r.oid) as member_of,
                  (select count(*)::int from pg_class k where k.relowner = r.oid) as owned
             from pg_roles r where rolname = $1`,
          [AUTH_FN_ROLE],
        );
        expect(role).toEqual([
          {
            rolcanlogin: false,
            rolsuper: false,
            rolbypassrls: false,
            rolcreaterole: false,
            rolcreatedb: false,
            member_of: 0,
            owned: 0,
          },
        ]);
        const { rows: grants } = await c.query<{ name: string; p: string }>(
          `select n.nspname || '.' || k.relname as name, p
             from pg_class k join pg_namespace n on n.oid = k.relnamespace,
                  unnest($2::text[]) p
            where k.relkind in ('r', 'p', 'v', 'm', 'f')
              and n.nspname not in ('pg_catalog', 'information_schema')
              and has_table_privilege($1, k.oid, p)
            order by 1, 2`,
          [AUTH_FN_ROLE, PRIVS],
        );
        expect(byKey(grants)).toEqual(
          byKey([
            { name: "auth.account", p: "DELETE" },
            { name: "auth.account", p: "INSERT" },
            { name: "auth.account", p: "SELECT" },
            { name: "auth.session", p: "DELETE" },
            { name: "auth.session", p: "SELECT" },
            { name: "auth.two_factor", p: "DELETE" },
            { name: "auth.two_factor", p: "SELECT" },
            { name: "auth.user", p: "INSERT" },
            { name: "auth.user", p: "SELECT" },
            { name: "auth.user", p: "UPDATE" },
            { name: "auth.verification", p: "DELETE" },
          ]),
        );
        const { rows: cols } = await c.query<{ name: string }>(
          `select a.attrelid::regclass::text || '.' || a.attname as name
             from pg_attribute a join pg_class k on k.oid = a.attrelid
             join pg_namespace n on n.oid = k.relnamespace
            where n.nspname = 'public' and k.relkind = 'r' and a.attnum > 0 and not a.attisdropped
              and has_column_privilege($1, a.attrelid, a.attnum, 'SELECT')
            order by 1`,
          [AUTH_FN_ROLE],
        );
        expect(cols.map((r) => r.name).sort()).toEqual(
          [
            ...["id", "org_id", "email", "name", "status"].map((x) => `users.${x}`),
            ...["id", "org_id", "user_id", "kind", "accepted_at", "revoked_at", "expires_at"].map(
              (x) => `invites.${x}`,
            ),
          ].sort(),
        );
        const { rows: writes } = await c.query(
          `select k.relname from pg_class k join pg_namespace n on n.oid = k.relnamespace
            where n.nspname = 'public' and k.relkind = 'r'
              and has_any_column_privilege($1, k.oid, 'INSERT, UPDATE')`,
          [AUTH_FN_ROLE],
        );
        expect(writes).toEqual([]);
        // CREATE on app was lent for the hand over only.
        expect(await schemasOf(c, AUTH_FN_ROLE)).toEqual({
          usage: ["app", "auth", "public"],
          create: [],
        });
        // Of the app helpers, only the two the functions call.
        const { rows: fns } = await c.query<{ name: string }>(
          `select p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'app' and has_function_privilege($1, p.oid, 'EXECUTE')
              and pg_get_userbyid(p.proowner) <> $1
            order by 1`,
          [AUTH_FN_ROLE],
        );
        expect(fns.map((r) => r.name).sort()).toEqual(["all_clients", "org_id"]);
        const { rows: policies } = await c.query(
          `select tablename, policyname, cmd, roles::text[] as roles from pg_policies
            where $1 = any(roles) order by 1`,
          [AUTH_FN_ROLE],
        );
        expect(policies).toEqual([
          {
            tablename: "invites",
            policyname: "invites_auth_fn_select",
            cmd: "SELECT",
            roles: [AUTH_FN_ROLE],
          },
          {
            tablename: "users",
            policyname: "users_auth_fn_select",
            cmd: "SELECT",
            roles: [AUTH_FN_ROLE],
          },
        ]);
      });
    });

    it("pns_app and pns_relay are members of neither auth role; only pns_app may run the functions", async () => {
      await asOwner(async (c) => {
        const { rows } = await c.query(
          `select pg_has_role($1, $3, 'MEMBER') as app_auth, pg_has_role($1, $4, 'MEMBER') as app_fn,
                  pg_has_role($2, $3, 'MEMBER') as relay_auth, pg_has_role($2, $4, 'MEMBER') as relay_fn,
                  pg_has_role($3, $4, 'MEMBER') as auth_fn`,
          [APP_ROLE, RELAY_ROLE, AUTH_ROLE, AUTH_FN_ROLE],
        );
        expect(rows[0]).toEqual({
          app_auth: false,
          app_fn: false,
          relay_auth: false,
          relay_fn: false,
          auth_fn: false,
        });
        const { rows: fns } = await c.query(
          `select p.proname as name, pg_get_userbyid(p.proowner) as owner, p.prosecdef as secdef,
                  p.proconfig as config,
                  has_function_privilege($1, p.oid, 'EXECUTE') as app,
                  has_function_privilege($2, p.oid, 'EXECUTE') as relay,
                  has_function_privilege($3, p.oid, 'EXECUTE') as auth,
                  exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) as pub
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'app' and p.proname like 'auth\\_%' order by 1`,
          [APP_ROLE, RELAY_ROLE, AUTH_ROLE],
        );
        expect(byKey(fns as { name: string }[])).toEqual(
          FUNCTIONS.map((name) => ({
            name,
            owner: AUTH_FN_ROLE,
            secdef: true,
            config: ["search_path=pg_catalog, pg_temp"],
            app: true,
            relay: false,
            auth: false,
            pub: false,
          })),
        );
      });
      for (const url of [tdb.relayUrl, tdb.authUrl]) {
        const err = await asLogin(url, (c) =>
          c.query("select app.auth_reset_credentials($1)", [randomUUID()]),
        ).catch((e: unknown) => e as PgFailure);
        expect(failure(err)).toMatchObject({ code: "42501" });
      }
    });
  });

  describe("AC-15: each function refuses outside its preconditions", () => {
    it("auth_create_invited_user: copies the invited user; refuses another org's, a non invited or unknown user", async () => {
      const fn = "auth_create_invited_user";
      for (const id of [
        f.users.invitedB.id, // another org
        f.users.active.id, // not invited
        f.users.disabled.id,
        randomUUID(), // unknown
      ]) {
        await expectRefused(fn, sql`select app.auth_create_invited_user(${id})`);
      }
      const { fresh } = f.users;
      await app.withScope(scopeA(), (tx) =>
        tx.execute(sql`select app.auth_create_invited_user(${fresh.id})`),
      );
      const row = await asOwner(
        async (c) =>
          (
            await c.query(
              `select id, org_id, email::text, name, email_verified, two_factor_enabled from auth.user where id = $1`,
              [fresh.id],
            )
          ).rows[0] as unknown,
      );
      expect(row).toEqual({
        id: fresh.id,
        org_id: fresh.orgId,
        email: fresh.email,
        name: fresh.name,
        email_verified: false,
        two_factor_enabled: false,
      });
      // A second call for the same person is the normal unique violation.
      const again = await app
        .withScope(scopeA(), (tx) =>
          tx.execute(sql`select app.auth_create_invited_user(${fresh.id})`),
        )
        .catch((e: unknown) => e);
      expect(failure(again).code).toBe("23505");
    });

    it("auth_set_invited_name: follows the users row; refuses another org's or a non invited user", async () => {
      const fn = "auth_set_invited_name";
      for (const id of [f.users.invitedB.id, f.users.active.id, f.users.archived.id]) {
        await expectRefused(fn, sql`select app.auth_set_invited_name(${id})`);
      }
      const { invited } = f.users;
      await app.withScope(scopeA(), async (tx) => {
        await tx.execute(sql`update users set name = 'Renamed' where id = ${invited.id}`);
        await tx.execute(sql`select app.auth_set_invited_name(${invited.id})`);
      });
      const { rows } = await asOwner((c) =>
        c.query("select name from auth.user where id = $1", [invited.id]),
      );
      expect(rows).toEqual([{ name: "Renamed" }]);
    });

    it("auth_set_credential: refuses closed invites, another org's, a disabled or archived user, an empty hash", async () => {
      const fn = "auth_set_credential";
      const { invites } = f;
      for (const id of [
        invites.accepted.id,
        invites.revoked.id,
        invites.expired.id,
        invites.disabled.id,
        invites.archived.id,
        invites.orgB.id, // another org, from org A's scope
        invites.toActive.id, // an ordinary invite for someone who already has an account
        invites.recoverInvited.id, // a recovery link for someone who never had one
        randomUUID(),
      ]) {
        await expectRefused(fn, sql`select app.auth_set_credential(${id}, 'argon2-hash')`);
      }
      await expectRefused(fn, sql`select app.auth_set_credential(${invites.open.id}, '')`);
      await expectRefused(fn, sql`select app.auth_set_credential(${invites.open.id}, null)`);

      const { rows } = await app.withScope(scopeA(), (tx) =>
        tx.execute<{ enabled: boolean }>(
          sql`select app.auth_set_credential(${invites.open.id}, 'argon2-hash') as enabled`,
        ),
      );
      expect(rows).toEqual([{ enabled: false }]);
      const stored = await asOwner(async (c) => ({
        accounts: (
          await c.query(
            "select account_id, provider_id, password from auth.account where user_id = $1",
            [f.users.invited.id],
          )
        ).rows,
        user: (
          await c.query("select email_verified from auth.user where id = $1", [f.users.invited.id])
        ).rows,
      }));
      expect(stored).toEqual({
        accounts: [
          { account_id: f.users.invited.id, provider_id: "credential", password: "argon2-hash" },
        ],
        user: [{ email_verified: true }],
      });
      // Called again (a recovery link), it replaces the credential, never adds one.
      await app.withScope(scopeA(), (tx) =>
        tx.execute(sql`select app.auth_set_credential(${invites.open.id}, 'second-hash')`),
      );
      const { rows: after } = await asOwner((c) =>
        c.query("select password from auth.account where user_id = $1", [f.users.invited.id]),
      );
      expect(after).toEqual([{ password: "second-hash" }]);
    });

    it("auth_reset_credentials: refuses a client scope or another org's user; clears two factor, password and sessions", async () => {
      const fn = "auth_reset_credentials";
      const target = f.users.active;
      await asOwner(async (c) => {
        await c.query(
          `insert into auth.account (user_id, account_id, provider_id, password)
           values ($1, $2, 'credential', 'h')`,
          [target.id, target.id],
        );
        await c.query(
          `insert into auth.two_factor (user_id, secret, backup_codes) values ($1, 's', 'b')`,
          [target.id],
        );
        await c.query(
          `insert into auth.session (token, user_id, expires_at)
           values ($2, $1, now() + interval '1 day'), ($3, $1, now() + interval '1 day')`,
          [target.id, randomUUID(), randomUUID()],
        );
        await c.query("update auth.user set two_factor_enabled = true where id = $1", [target.id]);
        await c.query(
          `insert into auth.verification (identifier, value, expires_at)
           values ('a mailed reset link', $1, now() + interval '30 minutes'),
                  ('someone else', $2, now() + interval '30 minutes')`,
          [target.id, f.users.activeB.id],
        );
      });
      const clientScope: TenantScope = {
        orgId: f.a.org.id,
        clientIds: [f.a.client.id],
        userId: null,
      };
      await expectRefused(fn, sql`select app.auth_reset_credentials(${target.id})`, clientScope);
      await expectRefused(fn, sql`select app.auth_reset_credentials(${f.users.activeB.id})`);
      await expectRefused(fn, sql`select app.auth_reset_credentials(${randomUUID()})`);

      await app.withScope(scopeA(), (tx) =>
        tx.execute(sql`select app.auth_reset_credentials(${target.id})`),
      );
      const left = await asOwner(async (c) => {
        const n = async (q: string) =>
          ((await c.query<{ n: number }>(q, [target.id])).rows[0] as { n: number }).n;
        return {
          accounts: await n("select count(*)::int as n from auth.account where user_id = $1"),
          twoFactor: await n("select count(*)::int as n from auth.two_factor where user_id = $1"),
          sessions: await n("select count(*)::int as n from auth.session where user_id = $1"),
          links: (await c.query("select identifier from auth.verification")).rows,
          enabled: (
            await c.query("select two_factor_enabled from auth.user where id = $1", [target.id])
          ).rows[0] as unknown,
        };
      });
      expect(left).toEqual({
        accounts: 0,
        twoFactor: 0,
        sessions: 0,
        links: [{ identifier: "someone else" }],
        enabled: { two_factor_enabled: false },
      });
    });
  });

  describe("AC-16, AC-17: the auth pool and its boot check", () => {
    it("authDb runs as pns_auth on its own small pool; openInvite runs on the app login", async () => {
      expect(AUTH_POOL_MAX).toBe(5);
      const { rows } = await app.authDb.execute<{ u: string }>(sql`select current_user as u`);
      expect(rows).toEqual([{ u: AUTH_ROLE }]);
      const token = randomUUID();
      await asOwner((c) =>
        c.query("update invites set token_hash = $1 where id = $2", [
          hashOf(token),
          f.invites.disabled.id,
        ]),
      );
      expect(await app.openInvite(hashOf(token))).toEqual({
        inviteId: f.invites.disabled.id,
        orgId: f.a.org.id,
      });
      expect(await app.openInvite(hashOf("not a token"))).toBeUndefined();
      const bare = new Database({ connectionString: tdb.appUrl, poolMax: 1, applicationName: "t" });
      try {
        expect(() => bare.authDb).toThrow(/no auth pool/);
        expect(await bare.checkAuthLogin()).toBeUndefined();
      } finally {
        await bare.close();
      }
    });

    it("checkAuthLogin passes pns_auth and names what is wrong with other logins", async () => {
      expect(await app.checkAuthLogin()).toEqual({ login: AUTH_ROLE, problems: [] });
      const check = async (url: string) => {
        const db = new Database({
          connectionString: tdb.appUrl,
          poolMax: 1,
          applicationName: "t",
          authConnectionString: url,
        });
        try {
          return await db.checkAuthLogin();
        } finally {
          await db.close();
        }
      };
      // The app login passes these checks; the API's boot check refuses it by name.
      expect(await check(tdb.appUrl)).toEqual({ login: APP_ROLE, problems: [] });
      // The migrator owns the tables (and is a superuser in CI and local dev).
      const ownerCheck = await check(tdb.url);
      expect(ownerCheck?.problems.join("; ")).toMatch(/superuser|owns/);

      const { rows } = await asOwner((c) =>
        c.query<{ su: boolean }>(
          "select rolsuper as su from pg_roles where rolname = current_user",
        ),
      );
      if (!rows[0]?.su) return; // BYPASSRLS roles need a superuser to create
      const suffix = randomUUID().slice(0, 8);
      const password = `pw-${randomUUID()}`;
      const bypass = `pns_t_bypass_${suffix}`;
      const viaRole = `pns_t_via_${suffix}`;
      const tableOwner = `pns_t_tables_${suffix}`;
      const run = (q: string) => asOwner((c) => c.query(q));
      await run(`CREATE ROLE ${bypass} LOGIN BYPASSRLS PASSWORD '${password}'`);
      await run(`CREATE ROLE ${viaRole} LOGIN PASSWORD '${password}' IN ROLE ${bypass}`);
      await run(`CREATE ROLE ${tableOwner} LOGIN PASSWORD '${password}'`);
      try {
        await run(`CREATE TABLE auth.zz_${suffix} (id int)`);
        await run(`ALTER TABLE auth.zz_${suffix} OWNER TO ${tableOwner}`);
        const at = (role: string) => check(urlForRole(tdb.url, role, password));
        expect((await at(bypass))?.problems).toEqual(["has BYPASSRLS"]);
        expect((await at(viaRole))?.problems.join("; ")).toMatch(
          /member of a superuser or BYPASSRLS role/,
        );
        expect((await at(tableOwner))?.problems.join("; ")).toMatch(
          /owns, or is a member of the owner of, 1 table\(s\) in the database/,
        );
      } finally {
        await run(`DROP TABLE IF EXISTS auth.zz_${suffix}`);
        await run(`DROP ROLE IF EXISTS ${viaRole}`);
        await run(`DROP ROLE IF EXISTS ${bypass}`);
        await run(`DROP ROLE IF EXISTS ${tableOwner}`);
      }
    });

    it("the app login's boot check refuses an auth role membership or a wrong function owner; db:roles repairs the owner", async () => {
      expect(await app.checkLogin()).toEqual({ login: APP_ROLE, problems: [] });
      // What pg_restore --no-owner leaves behind: a function owned by the restorer.
      await asOwner((c) =>
        c.query("ALTER FUNCTION app.auth_set_invited_name(uuid) OWNER TO current_user"),
      );
      expect((await app.checkLogin()).problems.join("; ")).toMatch(
        /auth functions not owned by pns_auth_fn: auth_set_invited_name/,
      );
      // Roles are cluster wide: the same lock createTestDatabase takes, or a parallel
      // file's setupRoles can fail with "tuple concurrently updated".
      await withRolesLock(baseUrl ?? tdb.url, () => setupRoles(tdb.url, testPasswords()));
      expect(await app.checkLogin()).toEqual({ login: APP_ROLE, problems: [] });
      const { rows } = await asOwner((c) =>
        c.query<{ owners: string; create: boolean }>(
          `select string_agg(distinct pg_get_userbyid(proowner), ',') as owners,
                  has_schema_privilege('pns_auth_fn', 'app', 'CREATE') as create
             from pg_proc where pronamespace = 'app'::regnamespace and proname like 'auth\\_%'`,
        ),
      );
      expect(rows[0]).toEqual({ owners: AUTH_FN_ROLE, create: false });
    });

    it("the auth pool answers its own ping (health)", async () => {
      expect(await app.pingAuth()).toBeGreaterThan(160000);
      const bare = new Database({ connectionString: tdb.appUrl, poolMax: 1, applicationName: "t" });
      try {
        await expect(bare.pingAuth()).rejects.toThrow(/no auth pool/);
      } finally {
        await bare.close();
      }
    });
  });
});
