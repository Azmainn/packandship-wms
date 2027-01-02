import type { Role } from "@pns/domain";
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  APP_ROLE,
  AUTH_ROLE,
  Database,
  MigratorDatabase,
  RELAY_ROLE,
  schema as s,
  type TenantScope,
  withBootstrapScope,
} from "./index";
import { createTestDatabase, testBaseUrl } from "./testing";

// Integration (spec 0004, migration 0002): the auth schema grants, the invites RLS
// policy and the one lookup before any scope, `app.open_invite`.
const baseUrl = testBaseUrl();
const AUTH_TABLES = [
  "account",
  "rate_limit",
  "session",
  "sign_in_lockouts",
  "two_factor",
  "user",
  "verification",
];
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

function pgCode(e: unknown): string | undefined {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.cause?.code ?? err?.code;
}

describe.skipIf(!baseUrl && !process.env.CI)("auth schema and invites", () => {
  let tdb: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: MigratorDatabase;
  let app: Database;
  let f: Awaited<ReturnType<typeof fixtures>>;

  async function fixtures() {
    return owner.transaction(async (tx) => {
      const org = async (label: string) => {
        const [o] = await tx
          .insert(s.organizations)
          .values({ slug: `auth-${label}-${randomUUID().slice(0, 8)}`, name: label })
          .returning();
        const [w] = await tx
          .insert(s.warehouses)
          .values({ orgId: o!.id, code: "W1", name: "W1", isDefault: true })
          .returning();
        return { org: o!, wh: w! };
      };
      const a = await org("a");
      const b = await org("b");
      const client = async (code: string) => {
        const [c] = await tx
          .insert(s.clients)
          .values({ orgId: a.org.id, warehouseId: a.wh.id, code, name: code })
          .returning();
        return c!;
      };
      const a1 = await client("A1");
      const a2 = await client("A2");
      const user = async (orgId: string, role: Role) => {
        const [u] = await tx
          .insert(s.users)
          .values({ orgId, email: `${randomUUID()}@example.com`, name: role, role })
          .returning();
        return u!;
      };
      const staff = await user(a.org.id, "operator");
      const oneClient = await user(a.org.id, "client_viewer");
      const twoClients = await user(a.org.id, "client_viewer");
      const userB = await user(b.org.id, "admin");
      const invite = async (
        userId: string,
        orgId: string,
        clientIds: string[],
        extra: Partial<typeof s.invites.$inferInsert> = {},
      ) => {
        const token = randomUUID();
        const [row] = await tx
          .insert(s.invites)
          .values({
            orgId,
            userId,
            clientIds,
            tokenHash: hashOf(token),
            expiresAt: new Date(Date.now() + 86_400_000),
            ...extra,
          })
          .returning();
        return { row: row!, token };
      };
      return {
        a,
        b,
        a1,
        a2,
        staff,
        oneClient,
        twoClients,
        userB,
        invites: {
          staff: await invite(staff.id, a.org.id, []),
          one: await invite(oneClient.id, a.org.id, [a1.id]),
          two: await invite(twoClients.id, a.org.id, [a1.id, a2.id]),
          orgB: await invite(userB.id, b.org.id, []),
        },
      };
    });
  }

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 2, applicationName: "t" });
    app = new Database({ connectionString: tdb.appUrl, poolMax: 2, applicationName: "t" });
    f = await fixtures();
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  async function asOwner<T>(fn: (c: Client) => Promise<T>): Promise<T> {
    const c = new Client({ connectionString: tdb.url });
    await c.connect();
    try {
      return await fn(c);
    } finally {
      await c.end();
    }
  }

  it("grants: pns_auth may use every auth table (no DELETE on users), pns_app and pns_relay none, PUBLIC nothing", async () => {
    await asOwner(async (c) => {
      const { rows } = await c.query<{ table: string; rls: boolean }>(
        `select c.relname as table, c.relrowsecurity as rls from pg_class c
           join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'auth' and c.relkind = 'r' order by 1`,
      );
      expect(rows.map((r) => r.table)).toEqual(AUTH_TABLES);
      for (const t of AUTH_TABLES) {
        const { rows: privs } = await c.query<{ role: string; p: string }>(
          `select r as role, p from unnest($2::text[]) r, unnest($3::text[]) p
            where has_table_privilege(r, $1, p) order by 1, 2`,
          [
            `auth.${t}`,
            [APP_ROLE, RELAY_ROLE, AUTH_ROLE],
            ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"],
          ],
        );
        // Spec 0005 AC-10: users are archived, never deleted. ADR 0005: only pns_auth.
        const expected =
          t === "user" ? ["INSERT", "SELECT", "UPDATE"] : ["DELETE", "INSERT", "SELECT", "UPDATE"];
        expect(privs, t).toEqual(expected.map((p) => ({ role: AUTH_ROLE, p })));
      }
      const { rows: schema } = await c.query<{
        app: boolean;
        relay: boolean;
        auth: boolean;
        pub: boolean;
      }>(
        `select has_schema_privilege($1, 'auth', 'USAGE') as app,
                has_schema_privilege($2, 'auth', 'USAGE') as relay,
                has_schema_privilege($3, 'auth', 'USAGE') as auth,
                has_schema_privilege('public', 'auth', 'USAGE') as pub`,
        [APP_ROLE, RELAY_ROLE, AUTH_ROLE],
      );
      expect(schema[0]).toEqual({ app: false, relay: false, auth: true, pub: false });
    });
  });

  it.each([
    "open_invite",
    "user_in_scope",
    "author_side",
    "viewer_is_client",
    "orders_by_name_words",
  ])(
    "app.%s is owned by the migrator, SECURITY DEFINER, pinned search_path, pns_app only",
    async (fn) => {
      await asOwner(async (c) => {
        const { rows } = await c.query<{
          owner: string;
          secdef: boolean;
          config: string[] | null;
          app: boolean;
          relay: boolean;
          pub: boolean;
        }>(
          `select pg_get_userbyid(p.proowner) as owner, p.prosecdef as secdef, p.proconfig as config,
                has_function_privilege($1, p.oid, 'EXECUTE') as app,
                has_function_privilege($2, p.oid, 'EXECUTE') as relay,
                exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) as pub
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'app' and p.proname = $3`,
          [APP_ROLE, RELAY_ROLE, fn],
        );
        const { rows: me } = await c.query<{ u: string }>("select current_user as u");
        expect(rows).toHaveLength(1);
        expect(rows[0]).toEqual({
          owner: me[0]!.u,
          secdef: true,
          config: ["search_path=pg_catalog, pg_temp"],
          app: true,
          relay: false,
          pub: false,
        });
        // The only SECURITY DEFINER functions in our schemas.
        const { rows: all } = await c.query<{ name: string }>(
          `select n.nspname || '.' || p.proname as name from pg_proc p
           join pg_namespace n on n.oid = p.pronamespace
          where p.prosecdef and n.nspname in ('app', 'public', 'auth') order by 1`,
        );
        expect(all.map((r) => r.name)).toEqual([
          "app.apply_stock_movement", // spec 0017: the trigger that writes a balance
          "app.auth_create_invited_user",
          "app.auth_reset_credentials",
          "app.auth_set_credential",
          "app.auth_set_invited_name",
          "app.author_side", // spec 0018: whose side a note's author is on
          "app.imports_to_purge", // spec 0025: the daily purge job, pns_relay only
          "app.open_invite",
          "app.orders_by_name_words", // spec 0020: search by name; applies the orders policy itself
          "app.orders_to_settle", // spec 0021: the stock sweeps, pns_relay only
          "app.reservation_guard", // spec 0021: the trigger that refuses a wrong reservation
          "app.stock_ledger_differences", // spec 0017: the nightly check, pns_relay only
          "app.stock_reservation_differences", // spec 0021: the nightly check, pns_relay only
          "app.store_tokens_to_renew", // spec 0022: the daily token job, pns_relay only
          "app.stores_to_poll", // spec 0026: the 15 minute poll, pns_relay only
          "app.user_in_scope",
          "app.viewer_is_client", // spec 0018: hides a note from client users
          "app.webhook_store", // spec 0026: the store behind a signed message, pns_app only
          "app.webhooks_to_purge", // spec 0026: the daily purge job, pns_relay only
        ]);
      });
    },
  );

  it("a function of ours that reads order_lines says for each read what it does with removed lines (spec 0028)", async () => {
    await asOwner(async (c) => {
      const { rows } = await c.query<{ name: string; body: string }>(
        `select p.proname as name, p.prosrc as body from pg_proc p
           join pg_namespace n on n.oid = p.pronamespace
          where n.nspname in ('app', 'public', 'auth') and p.prosrc like '%order_lines%'
          order by 1`,
      );
      expect(rows.map((r) => r.name)).toEqual([
        "reservation_guard",
        "stock_reservation_differences",
      ]);
      for (const { name, body } of rows) {
        const reads = body.match(/\border_lines\b/g);
        expect(body.match(/\bremoved_at IS (NOT )?NULL\b/g), name).toHaveLength(reads!.length);
        // The nightly check looks for a removed line that still holds stock; nothing else may.
        const removed = body.match(/\bremoved_at IS NOT NULL\b/g) ?? [];
        expect(removed, name).toHaveLength(name === "stock_reservation_differences" ? 1 : 0);
      }
    });
  });

  it("store_tokens_to_renew is SECURITY DEFINER, pinned search_path, pns_relay only, and answers ids (spec 0022)", async () => {
    await asOwner(async (c) => {
      const { rows } = await c.query(
        `select pg_get_userbyid(p.proowner) = current_user as mine, p.prosecdef as secdef,
                p.proconfig as config, pg_get_function_result(p.oid) as answers,
                has_function_privilege($1, p.oid, 'EXECUTE') as app,
                has_function_privilege($2, p.oid, 'EXECUTE') as relay,
                has_function_privilege($3, p.oid, 'EXECUTE') as auth,
                exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) as pub
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'app' and p.proname = 'store_tokens_to_renew'`,
        [APP_ROLE, RELAY_ROLE, AUTH_ROLE],
      );
      expect(rows).toEqual([
        {
          mine: true,
          secdef: true,
          config: ["search_path=pg_catalog, pg_temp"],
          answers: "TABLE(org_id uuid, client_id uuid, store_id uuid)",
          app: false,
          relay: true,
          auth: false,
          pub: false,
        },
      ]);
    });
  });

  it.each([
    {
      name: "webhook_store",
      answers:
        "TABLE(store_id uuid, org_id uuid, client_id uuid, status text, app_secret_enc text)",
      app: true,
      relay: false,
    },
    {
      name: "stores_to_poll",
      answers: "TABLE(org_id uuid, client_id uuid, store_id uuid)",
      app: false,
      relay: true,
    },
    {
      name: "webhooks_to_purge",
      answers: "TABLE(org_id uuid, client_id uuid, webhook_id uuid)",
      app: false,
      relay: true,
    },
  ])(
    "$name is SECURITY DEFINER, STABLE, pinned search_path, for one login only (spec 0026)",
    async ({ name, answers, app, relay }) => {
      await asOwner(async (c) => {
        const { rows } = await c.query(
          `select pg_get_userbyid(p.proowner) = current_user as mine, p.prosecdef as secdef,
                  p.provolatile as volatile, p.proconfig as config,
                  pg_get_function_result(p.oid) as answers,
                  has_function_privilege($1, p.oid, 'EXECUTE') as app,
                  has_function_privilege($2, p.oid, 'EXECUTE') as relay,
                  has_function_privilege($3, p.oid, 'EXECUTE') as auth,
                  exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) as pub
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'app' and p.proname = $4`,
          [APP_ROLE, RELAY_ROLE, AUTH_ROLE, name],
        );
        expect(rows).toEqual([
          {
            mine: true,
            secdef: true,
            volatile: "s",
            config: ["search_path=pg_catalog, pg_temp"],
            answers,
            app,
            relay,
            auth: false,
            pub: false,
          },
        ]);
      });
    },
  );

  it("imports_to_purge is SECURITY DEFINER, pinned search_path, pns_relay only, and answers ids (spec 0025)", async () => {
    await asOwner(async (c) => {
      const { rows } = await c.query(
        `select pg_get_userbyid(p.proowner) = current_user as mine, p.prosecdef as secdef,
                p.proconfig as config, pg_get_function_result(p.oid) as answers,
                has_function_privilege($1, p.oid, 'EXECUTE') as app,
                has_function_privilege($2, p.oid, 'EXECUTE') as relay,
                has_function_privilege($3, p.oid, 'EXECUTE') as auth,
                exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) as pub
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'app' and p.proname = 'imports_to_purge'`,
        [APP_ROLE, RELAY_ROLE, AUTH_ROLE],
      );
      expect(rows).toEqual([
        {
          mine: true,
          secdef: true,
          config: ["search_path=pg_catalog, pg_temp"],
          answers: "TABLE(org_id uuid, client_id uuid, job_id uuid)",
          app: false,
          relay: true,
          auth: false,
          pub: false,
        },
      ]);
    });
  });

  it("open_invite finds an open invite by token hash with no scope, and nothing else", async () => {
    const lookup = (hash: string) =>
      app.withScope({ orgId: f.b.org.id, clientIds: [], userId: null }, async (tx) => {
        const r = await tx.execute<{ invite_id: string; org_id: string }>(
          sql`select * from app.open_invite(${hash})`,
        );
        return r.rows;
      });
    // Found from another org's (empty) scope: the lookup ignores RLS, by design.
    expect(await lookup(hashOf(f.invites.two.token))).toEqual([
      { invite_id: f.invites.two.row.id, org_id: f.a.org.id },
    ]);
    expect(await lookup(hashOf("not a real token"))).toEqual([]);
    expect(await lookup(f.invites.two.token)).toEqual([]); // the raw token is not the key

    await asOwner(async (c) => {
      await c.query("update invites set expires_at = now() - interval '1 second' where id = $1", [
        f.invites.one.row.id,
      ]);
      await c.query("update invites set revoked_at = now() where id = $1", [
        f.invites.staff.row.id,
      ]);
      await c.query("update invites set accepted_at = now() where id = $1", [
        f.invites.orgB.row.id,
      ]);
    });
    expect(await lookup(hashOf(f.invites.one.token))).toEqual([]);
    expect(await lookup(hashOf(f.invites.staff.token))).toEqual([]);
    expect(await lookup(hashOf(f.invites.orgB.token))).toEqual([]);
    await asOwner(async (c) => {
      await c.query(
        "update invites set expires_at = now() + interval '1 day', revoked_at = null, accepted_at = null",
      );
    });
  });

  it("invites RLS: staff invites need an all clients scope; client invites need every client", async () => {
    const visible = (scope: TenantScope) =>
      app.withScope(scope, async (tx) =>
        (await tx.select({ id: s.invites.id }).from(s.invites)).map((r) => r.id).sort(),
      );
    const { staff, one, two } = f.invites;
    const org = f.a.org.id;
    expect(await visible({ orgId: org, clientIds: "all", userId: null })).toEqual(
      [staff.row.id, one.row.id, two.row.id].sort(),
    );
    expect(await visible({ orgId: org, clientIds: [f.a1.id], userId: null })).toEqual([one.row.id]);
    expect(await visible({ orgId: org, clientIds: [f.a1.id, f.a2.id], userId: null })).toEqual(
      [one.row.id, two.row.id].sort(),
    );
    expect(await visible({ orgId: org, clientIds: [], userId: null })).toEqual([]);
    expect(await visible({ orgId: f.b.org.id, clientIds: "all", userId: null })).toEqual([
      f.invites.orgB.row.id,
    ]);
  });

  it("invites RLS: a client scope can't write an invite for a client it can't see, or a staff invite", async () => {
    const scope = { orgId: f.a.org.id, clientIds: [f.a1.id], userId: null };
    const insert = (clientIds: string[]) =>
      app.withScope(scope, (tx) =>
        tx.insert(s.invites).values({
          orgId: f.a.org.id,
          userId: f.staff.id,
          clientIds,
          tokenHash: hashOf(randomUUID()),
          expiresAt: new Date(Date.now() + 1000),
        }),
      );
    for (const ids of [[f.a1.id, f.a2.id], [f.a2.id], []]) {
      await expect(insert(ids), JSON.stringify(ids)).rejects.toMatchObject({
        cause: { code: "42501" },
      });
    }
    // Widening an invite it can see to a client it can't is refused too.
    await expect(
      app.withScope(scope, (tx) =>
        tx
          .update(s.invites)
          .set({ clientIds: [f.a1.id, f.a2.id] })
          .where(sql`id = ${f.invites.one.row.id}`),
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
  });

  it("pns_app can't delete invites (revoke instead)", async () => {
    const err = await withBootstrapScope(app, f.a.org.id, (tx) =>
      tx.delete(s.invites).where(sql`id = ${f.invites.two.row.id}`),
    ).catch((e: unknown) => e);
    expect(pgCode(err)).toBe("42501");
  });

  it("auth.user must match a users row in the same org", async () => {
    const insert = (id: string, orgId: string) =>
      owner.transaction((tx) =>
        tx.insert(s.authUser).values({ id, orgId, email: `${randomUUID()}@x.test`, name: "x" }),
      );
    // Unknown user, and a real user under the wrong org: both refused.
    expect(pgCode(await insert(randomUUID(), f.a.org.id).catch((e: unknown) => e))).toBe("23503");
    expect(pgCode(await insert(f.staff.id, f.b.org.id).catch((e: unknown) => e))).toBe("23503");
    await expect(insert(f.staff.id, f.a.org.id)).resolves.toBeDefined();
  });

  it("a client scope can't attach an invite to a user outside it (security audit S-6)", async () => {
    const scope = { orgId: f.a.org.id, clientIds: [f.a1.id], userId: null };
    const write = (userId: string, kind: "invite" | "recovery" = "invite") =>
      app
        .withScope(scope, (tx) =>
          tx.insert(s.invites).values({
            orgId: f.a.org.id,
            kind,
            userId,
            clientIds: [f.a1.id],
            tokenHash: hashOf(randomUUID()),
            expiresAt: new Date(Date.now() + 60_000),
            revokedAt: new Date(), // not open, so only the policy can refuse it
          }),
        )
        .then(
          () => "written",
          (e: unknown) => (e as { cause?: { code?: string } }).cause?.code,
        );
    expect(await write(f.staff.id)).toBe("42501");
    await owner.transaction((tx) =>
      tx
        .insert(s.userScopes)
        .values({ orgId: f.a.org.id, userId: f.twoClients.id, clientId: f.a2.id }),
    );
    expect(await write(f.twoClients.id)).toBe("42501"); // holds a client outside the scope
    expect(await write(f.oneClient.id)).toBe("written");
    // A recovery link that names a client is refused whoever writes it.
    expect(await write(f.oneClient.id, "recovery")).toBe("23514");
  });
});
