import { Database, schema as s, type TenantScope } from "@pns/db";
import { testBaseUrl } from "@pns/db/testing";
import type { Role } from "@pns/domain";
import {
  CLIENT_STATUS_VALUES,
  clientDetailSchema,
  clientListSchema,
  STORE_CHANNEL_VALUES,
  STORE_STATUS_VALUES,
} from "@pns/shared";
import { and, eq } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  acceptLink,
  api,
  enrollTwoFactor,
  type Harness,
  lastLink,
  makeOrg,
  startHarness,
} from "../testing/harness";

// Integration (spec 0009 AC-1 to AC-7, AC-11, AC-12): the clients API and the wall
// between clients, for all six roles, plus the database rules of migration 0007.
const baseUrl = testBaseUrl();

describe("client shapes match the database lists", () => {
  it("statuses and channels have one meaning", () => {
    expect([...CLIENT_STATUS_VALUES]).toEqual([...s.CLIENT_STATUSES]);
    expect([...STORE_STATUS_VALUES]).toEqual([...s.STORE_STATUSES]);
    expect([...STORE_CHANNEL_VALUES]).toEqual([...s.STORE_CHANNELS]);
  });
});

type Org = Awaited<ReturnType<typeof makeOrg>>;
type Res = { status: number; body: Record<string, unknown> };

/** The SQLSTATE behind a query error (drizzle wraps pg's error in `cause`). */
async function failure(p: Promise<unknown>): Promise<{ code?: string; message?: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as {
      code?: string;
      message?: string;
      cause?: { code?: string; message?: string };
    };
    return err.cause?.code ? err.cause : err;
  }
  throw new Error("expected the statement to fail");
}

describe.skipIf(!baseUrl && !process.env.CI)("clients API and isolation (spec 0009)", () => {
  let h: Harness;
  let a: Org;
  let b: Org;
  let app: Database;
  const cookies = {} as Record<Role, string>;
  const ids = {} as Record<Role, string>;
  let adminB: string;
  let unenrolledAdmin: string;
  let n = 0;

  // The owner login, unfiltered by RLS, for checks and fixtures. Parameterized.
  let pg: Client;
  const sql1 = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await pg.query<T>(text, params)).rows;
  const count = async (text: string, params: unknown[] = []) =>
    Number((await sql1<{ n: number }>(text, params))[0]!.n);

  const create = (cookie: string, body: unknown) =>
    api(h, cookie).post("/api/v1/clients", body as object) as unknown as Promise<Res>;
  const list = (cookie: string, query = "") =>
    api(h, cookie).get(`/api/v1/clients${query}`) as unknown as Promise<Res>;
  const getOne = (cookie: string, id: string) =>
    api(h, cookie).get(`/api/v1/clients/${id}`) as unknown as Promise<Res>;

  const listedIds = async (cookie: string) => {
    const res = await list(cookie, "?limit=100");
    expect(res.status).toBe(200);
    return clientListSchema.parse(res.body).items.map((c) => c.id);
  };

  const auditCount = (orgId: string) =>
    count("select count(*)::int as n from audit_log where org_id = $1", [orgId]);

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    a = await makeOrg(h, "iso-a");
    b = await makeOrg(h, "iso-b");
    app = new Database({ connectionString: h.tdb.appUrl, poolMax: 2, applicationName: "t" });
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    const first = await acceptLink(
      h,
      await h.invites.issueFirstAdmin(a.org.id, "admin@iso-a.test", "Admin"),
    );
    cookies.admin = (await enrollTwoFactor(h, first.cookie)).cookie;
    ids.admin = first.body.userId;
    const firstB = await acceptLink(
      h,
      await h.invites.issueFirstAdmin(b.org.id, "admin@iso-b.test", "Admin B"),
    );
    adminB = (await enrollTwoFactor(h, firstB.cookie)).cookie;
    const invite = async (body: Record<string, unknown>) => {
      const email = `u${++n}@iso-a.test`;
      await api(h, cookies.admin)
        .post("/api/v1/invites", { name: "Person", email, ...body })
        .expect(201);
      return acceptLink(h, lastLink(h, email));
    };
    const roles: [Role, Record<string, unknown>][] = [
      ["finance", {}],
      ["supervisor", { warehouseIds: [a.w1.id] }],
      ["operator", { warehouseIds: [a.w1.id] }],
      ["client_admin", { clientIds: [a.c1.id] }],
      ["client_viewer", { clientIds: [a.c2.id] }],
    ];
    for (const [role, scopes] of roles) {
      const { cookie, body } = await invite({ role, ...scopes });
      ids[role] = body.userId;
      cookies[role] = body.mfaSetupRequired ? (await enrollTwoFactor(h, cookie)).cookie : cookie;
    }
    unenrolledAdmin = (await invite({ role: "admin" })).cookie;
  }, 180_000);

  afterAll(async () => {
    await pg?.end();
    await app?.close();
    await h?.close();
  });

  // The role table in spec 0009, Feature design. Runs first, before any create.
  describe("AC-12: the role table", () => {
    const visible = (): Record<Role, string[]> => ({
      admin: [a.c1.id, a.c2.id],
      finance: [a.c1.id, a.c2.id],
      supervisor: [a.c1.id],
      operator: [a.c1.id],
      client_admin: [a.c1.id],
      client_viewer: [a.c2.id],
    });

    it("GET /clients lists exactly the clients in each role's scope", async () => {
      for (const [role, expected] of Object.entries(visible()) as [Role, string[]][]) {
        expect((await listedIds(cookies[role])).sort(), role).toEqual([...expected].sort());
      }
      // Org B's admin sees only org B's clients (X is its first).
      expect((await listedIds(adminB)).sort()).toEqual([b.c1.id, b.c2.id].sort());
    });

    it("GET /clients/:id answers in scope, 404 out of scope, other org or missing; no audit row", async () => {
      const before = await auditCount(a.org.id);
      const missing = crypto.randomUUID();
      for (const [role, expected] of Object.entries(visible()) as [Role, string[]][]) {
        for (const id of [a.c1.id, a.c2.id, b.c1.id, missing]) {
          const res = await getOne(cookies[role], id);
          if (expected.includes(id)) {
            expect(res.status, `${role} ${id}`).toBe(200);
            const detail = clientDetailSchema.parse(res.body);
            expect(detail.id).toBe(id);
          } else {
            expect([res.status, res.body], `${role} ${id}`).toEqual([
              404,
              { code: "NOT_FOUND", message: "Client not found" },
            ]);
          }
        }
      }
      // A refused read leaves only the request log line (owner answer Q3).
      expect(await auditCount(a.org.id)).toBe(before);
    });

    it("C1 in detail: warehouse W1, no stores in the fixture, fields only from the shape", async () => {
      const res = await getOne(cookies.client_admin, a.c1.id);
      expect(res.body).toEqual({
        id: a.c1.id,
        code: "C1",
        name: "C1",
        status: "onboarding",
        warehouse: { id: a.w1.id, code: "W1", name: "W1" },
        createdAt: expect.any(String) as string,
        stores: [],
        storesTruncated: false,
      });
    });

    it("POST /clients: admin only; the other five get 403 FORBIDDEN and an authz.denied row", async () => {
      const clientsBefore = await count("select count(*)::int as n from clients");
      for (const role of ["finance", "supervisor", "operator", "client_admin", "client_viewer"]) {
        const r = role as Role;
        const res = await create(cookies[r], { name: "Nope", code: `NO${role.length}` });
        expect([res.status, res.body.code], role).toEqual([403, "FORBIDDEN"]);
        const rows = await sql1<{ details: unknown; client_id: string | null }>(
          `select details, client_id from audit_log
            where action = 'authz.denied' and actor_user_id = $1`,
          [ids[r]],
        );
        expect(rows, role).toEqual([
          {
            details: { action: "clients.manage", route: "POST /api/v1/clients" },
            client_id: null,
          },
        ]);
      }
      expect(await count("select count(*)::int as n from clients")).toBe(clientsBefore);
      expect(
        await count("select count(*)::int as n from audit_log where action = 'client.created'"),
      ).toBe(0);
    });
  });

  describe("sign in rules", () => {
    it("signed out gets 401 on all three routes", async () => {
      expect((await list("")).status).toBe(401);
      expect((await getOne("", a.c1.id)).status).toBe(401);
      expect((await create("", { name: "X", code: "XX" })).status).toBe(401);
    });

    it("an admin without two factor gets 403 MFA_ENROLLMENT_REQUIRED", async () => {
      for (const res of [
        await list(unenrolledAdmin),
        await getOne(unenrolledAdmin, a.c1.id),
        await create(unenrolledAdmin, { name: "X", code: "XX" }),
      ]) {
        expect([res.status, res.body.code]).toEqual([403, "MFA_ENROLLMENT_REQUIRED"]);
      }
      expect(await count("select count(*)::int as n from clients where code = 'XX'")).toBe(0);
    });

    it("a non UUID id is refused before any query", async () => {
      expect((await getOne(cookies.admin, "not-a-uuid")).status).toBe(400);
    });
  });

  describe("AC-1: create", () => {
    it("writes the client, its manual store, one audit row and one event; the relay sends no job", async () => {
      const res = await create(cookies.admin, { name: "  Acme Tees ", code: " ab-1 " });
      expect(res.status).toBe(201);
      const detail = clientDetailSchema.parse(res.body);
      expect(detail).toMatchObject({
        code: "AB-1",
        name: "Acme Tees",
        status: "onboarding",
        warehouse: { id: a.w1.id, code: "W1", name: "W1" },
        stores: [{ channel: "manual", name: "Manual and CSV", status: "active" }],
        storesTruncated: false,
      });
      const id = detail.id;
      expect(
        await sql1(
          `select org_id, warehouse_id, code::text, name, status, shipping_only, return_address,
                  archived_at from clients where id = $1`,
          [id],
        ),
      ).toEqual([
        {
          org_id: a.org.id,
          warehouse_id: a.w1.id,
          code: "AB-1",
          name: "Acme Tees",
          status: "onboarding",
          shipping_only: false,
          return_address: null,
          archived_at: null,
        },
      ]);
      expect(
        await sql1("select id, org_id, channel, name, status from stores where client_id = $1", [
          id,
        ]),
      ).toEqual([
        {
          id: detail.stores[0]!.id,
          org_id: a.org.id,
          channel: "manual",
          name: "Manual and CSV",
          status: "active",
        },
      ]);
      const audit = await sql1(
        `select org_id, client_id, actor_kind, actor_user_id, target_type, target_id,
                changed_fields, details
           from audit_log where action = 'client.created' and target_id = $1`,
        [id],
      );
      expect(audit).toEqual([
        {
          org_id: a.org.id,
          client_id: id,
          actor_kind: "user",
          actor_user_id: ids.admin,
          target_type: "client",
          target_id: id,
          changed_fields: [],
          details: {},
        },
      ]);
      // No email, name or code in the row.
      expect(JSON.stringify(audit)).not.toMatch(/AB-1|Acme|@/);
      const events = await sql1<{ id: string }>(
        `select id, org_id, client_id, payload from outbox
          where type = 'client.created' and client_id = $1`,
        [id],
      );
      expect(events).toEqual([
        {
          id: expect.any(String) as string,
          org_id: a.org.id,
          client_id: id,
          payload: { clientId: id },
        },
      ]);
      // The in-process relay marks it sent and, with no route, queues nothing.
      const eventId = events[0]!.id;
      await expect
        .poll(
          () =>
            count("select count(*)::int as n from outbox where id = $1 and sent_at is not null", [
              eventId,
            ]),
          { timeout: 15_000, interval: 200 },
        )
        .toBe(1);
      expect(
        await count("select count(*)::int as n from pgboss.job where data->>'eventId' = $1", [
          eventId,
        ]),
      ).toBe(0);
      // The new client shows to the admin, newest first, and its detail reads back.
      const listed = clientListSchema.parse((await list(cookies.admin)).body);
      expect(listed.items[0]!.id).toBe(id);
      expect((await getOne(cookies.admin, id)).body).toEqual(res.body);
      // A client user of C1 still cannot see it.
      expect((await getOne(cookies.client_admin, id)).status).toBe(404);
    });

    it("rolls back all four rows when the last write fails", async () => {
      await sql1(`
        create function test_fail_client_event() returns trigger language plpgsql as $f$
        begin raise exception 'forced failure'; end $f$;
        create trigger test_fail_client_event before insert on outbox
          for each row when (new.type = 'client.created') execute function test_fail_client_event();`);
      try {
        const before = {
          clients: await count("select count(*)::int as n from clients"),
          stores: await count("select count(*)::int as n from stores"),
          audit: await auditCount(a.org.id),
        };
        const res = await create(cookies.admin, { name: "Rollback", code: "RB1" });
        expect(res.status).toBe(500);
        expect(await count("select count(*)::int as n from clients")).toBe(before.clients);
        expect(await count("select count(*)::int as n from stores")).toBe(before.stores);
        expect(await auditCount(a.org.id)).toBe(before.audit);
        expect(await count("select count(*)::int as n from clients where code = 'RB1'")).toBe(0);
      } finally {
        await sql1(`drop trigger test_fail_client_event on outbox;
                    drop function test_fail_client_event();`);
      }
      // With the fault gone the same request works: nothing was half written.
      expect((await create(cookies.admin, { name: "Rollback", code: "RB1" })).status).toBe(201);
    });
  });

  describe("AC-2, AC-4: validation", () => {
    it("refuses bad names and codes with 422 naming the field, and writes nothing", async () => {
      const before = await count("select count(*)::int as n from clients");
      const cases: [unknown, string][] = [
        [{ name: "", code: "OK1" }, "name"],
        [{ name: "   ", code: "OK1" }, "name"],
        [{ name: "x".repeat(121), code: "OK1" }, "name"],
        [{ name: "Ok", code: "A" }, "code"],
        [{ name: "Ok", code: "-AB" }, "code"],
        [{ name: "Ok", code: "AB-" }, "code"],
        [{ name: "Ok", code: "A B" }, "code"],
        [{ name: "Ok", code: "ABCDEFGHIJKLM" }, "code"],
        [{ name: "Ok", code: "AB_1" }, "code"],
        [{ name: "Ok" }, "code"],
        [{ code: "OK1" }, "name"],
        [{ name: "Nul\u0000here", code: "OK1" }, "name"],
        [{ name: "\u200b\u200b", code: "OK1" }, "name"],
        [{ name: "Two\nlines", code: "OK1" }, "name"],
        [{ name: "Tab\there", code: "OK1" }, "name"],
      ];
      for (const [body, field] of cases) {
        const res = await create(cookies.admin, body);
        expect([res.status, res.body.code], JSON.stringify(body)).toEqual([
          422,
          "VALIDATION_FAILED",
        ]);
        const issues = (res.body.details as { issues: { path: string }[] }).issues;
        expect(
          issues.map((i) => i.path),
          JSON.stringify(body),
        ).toEqual([field]);
      }
      // 1 and 120 characters pass.
      expect((await create(cookies.admin, { name: "x".repeat(120), code: "N120" })).status).toBe(
        201,
      );
      expect((await create(cookies.admin, { name: "Y", code: "N1" })).status).toBe(201);
      expect(await count("select count(*)::int as n from clients")).toBe(before + 2);
    });

    it("refuses any key besides name and code (a forged org, warehouse or status)", async () => {
      const before = await count("select count(*)::int as n from clients");
      for (const extra of [
        { orgId: b.org.id },
        { warehouseId: a.w2.id },
        { status: "active" },
        { clientId: a.c1.id },
      ]) {
        const res = await create(cookies.admin, { name: "Forged", code: "FORGED", ...extra });
        expect([res.status, res.body.code], JSON.stringify(extra)).toEqual([
          422,
          "VALIDATION_FAILED",
        ]);
      }
      expect(await count("select count(*)::int as n from clients")).toBe(before);
    });

    it("a taken code in any letter case is 409 CLIENT_CODE_TAKEN; another org may use it", async () => {
      const before = await count("select count(*)::int as n from clients");
      for (const code of ["ab-1", "AB-1", " Ab-1 "]) {
        const res = await create(cookies.admin, { name: "Again", code });
        expect([res.status, res.body], code).toEqual([
          409,
          {
            code: "CLIENT_CODE_TAKEN",
            message: "This code is already used",
            details: { field: "code" },
          },
        ]);
      }
      // Two clients may share a name.
      expect((await create(cookies.admin, { name: "Acme Tees", code: "ACME2" })).status).toBe(201);
      expect(await count("select count(*)::int as n from clients")).toBe(before + 1);
      const other = await create(adminB, { name: "Acme Tees", code: "ab-1" });
      expect(other.status).toBe(201);
      expect(other.body.code).toBe("AB-1");
      expect(
        await count("select count(*)::int as n from clients where code = 'AB-1' and org_id = $1", [
          b.org.id,
        ]),
      ).toBe(1);
    });

    it("two creates with one code at the same moment: one 201, one 409, one of each row", async () => {
      const [x, y] = await Promise.all([
        create(cookies.admin, { name: "Race one", code: "RACE" }),
        create(cookies.admin, { name: "Race two", code: "race" }),
      ]);
      expect([x.status, y.status].sort()).toEqual([201, 409]);
      const loser = x.status === 409 ? x : y;
      expect(loser.body.code).toBe("CLIENT_CODE_TAKEN");
      const rows = await sql1<{ id: string }>(
        "select id from clients where org_id = $1 and code = 'RACE'",
        [a.org.id],
      );
      expect(rows).toHaveLength(1);
      const id = rows[0]!.id;
      expect(await count("select count(*)::int as n from stores where client_id = $1", [id])).toBe(
        1,
      );
      expect(
        await count(
          `select count(*)::int as n from audit_log a join clients c on c.id = a.target_id
            where a.action = 'client.created' and c.org_id = $1 and c.code = 'RACE'`,
          [a.org.id],
        ),
      ).toBe(1);
      expect(
        await count(
          "select count(*)::int as n from outbox where type = 'client.created' and client_id = $1",
          [id],
        ),
      ).toBe(1);
    });
  });

  describe("AC-3: default warehouse", () => {
    const reset = () =>
      sql1(
        `update warehouses set is_default = (code = 'W1'), archived_at = null, status = 'active'
          where org_id = $1`,
        [b.org.id],
      );

    it("no default, an archived default or a default marked archived: 409, nothing written", async () => {
      const setups = [
        "update warehouses set is_default = false where org_id = $1",
        "update warehouses set archived_at = now() where org_id = $1 and is_default",
        "update warehouses set status = 'archived' where org_id = $1 and is_default",
      ];
      try {
        for (const setup of setups) {
          await reset();
          await sql1(setup, [b.org.id]);
          const before = await count("select count(*)::int as n from clients where org_id = $1", [
            b.org.id,
          ]);
          const res = await create(adminB, { name: "No home", code: "NOHOME" });
          expect([res.status, res.body.code], setup).toEqual([409, "DEFAULT_WAREHOUSE_MISSING"]);
          expect(
            await count("select count(*)::int as n from clients where org_id = $1", [b.org.id]),
          ).toBe(before);
        }
      } finally {
        await reset();
      }
      expect((await create(adminB, { name: "Home", code: "NOHOME" })).status).toBe(201);
    });
  });

  describe("AC-5: list", () => {
    it("pages newest first with no repeat and leaves archived clients out", async () => {
      // Archived by either mark: absent from the list, still readable by id.
      const [gone, half] = await h.owner.transaction(async (tx) =>
        tx
          .insert(s.clients)
          .values([
            {
              orgId: a.org.id,
              warehouseId: a.w1.id,
              code: "GONE",
              name: "Gone",
              status: "archived",
              archivedAt: new Date(),
            },
            {
              orgId: a.org.id,
              warehouseId: a.w1.id,
              code: "HALF",
              name: "Half",
              status: "archived",
            },
          ])
          .returning({ id: s.clients.id }),
      );
      const all = await listedIds(cookies.admin);
      expect(all.length).toBeGreaterThanOrEqual(3);
      expect(all).not.toContain(gone!.id);
      expect(all).not.toContain(half!.id);
      expect(clientDetailSchema.parse((await getOne(cookies.admin, gone!.id)).body).status).toBe(
        "archived",
      );

      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const q: string = cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : "?limit=2";
        const page = clientListSchema.parse((await list(cookies.admin, q)).body);
        expect(page.items.length).toBeLessThanOrEqual(2);
        seen.push(...page.items.map((c) => c.id));
        cursor = page.nextCursor;
        pages++;
      } while (cursor && pages < 50);
      expect(pages).toBeGreaterThanOrEqual(2);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).toEqual(all);
      // Newest first.
      const listed = clientListSchema.parse((await list(cookies.admin, "?limit=100")).body).items;
      const times = listed.map((c) => Date.parse(c.createdAt));
      expect([...times].sort((x, y) => y - x)).toEqual(times);
      // The default limit is 50.
      expect((await list(cookies.admin)).status).toBe(200);
    });

    it("a client's detail shows its first 100 stores, oldest first, and says when there are more", async () => {
      const res = await create(cookies.admin, { name: "Many Stores", code: "MANY" });
      expect(res.status).toBe(201);
      const id = res.body.id as string;
      // The manual store plus 100 Shopify stores (one manual store per client),
      // one second apart, so the order is certain.
      await sql1(
        `insert into stores (org_id, client_id, channel, name, shop_domain, created_at)
         select $1, $2, 'shopify', 'S' || lpad(i::text, 3, '0'),
                'many-' || i || '.myshopify.com', now() + make_interval(secs => i)
           from generate_series(1, 100) i`,
        [a.org.id, id],
      );
      const detail = (await getOne(cookies.admin, id)).body as {
        stores: { name: string }[];
        storesTruncated: boolean;
      };
      expect(detail.stores).toHaveLength(100);
      expect(detail.storesTruncated).toBe(true);
      expect(detail.stores[0]!.name).toBe("Manual and CSV");
      expect(detail.stores[99]!.name).toBe("S099");
    });

    it("a bad cursor or limit is 422", async () => {
      for (const q of ["?limit=0", "?limit=101", "?limit=x", "?cursor=nope"]) {
        const res = await list(cookies.admin, q);
        expect([res.status, res.body.code], q).toEqual([422, "VALIDATION_FAILED"]);
      }
    });
  });

  describe("AC-11: invite audit rows carry the one client", () => {
    it("one client: its id; staff or two clients: null; on create, resend and revoke", async () => {
      const send = async (body: Record<string, unknown>) => {
        const email = `audit${++n}@iso-a.test`;
        await api(h, cookies.admin)
          .post("/api/v1/invites", { name: "Person", email, ...body })
          .expect(201);
        const [row] = await sql1<{ id: string }>(
          `select i.id from invites i join users u on u.id = i.user_id
            where u.email = $1 and i.revoked_at is null`,
          [email],
        );
        return row!.id;
      };
      const auditClient = (action: string, target: string) =>
        sql1<{ client_id: string | null }>(
          "select client_id from audit_log where action = $1 and target_id = $2",
          [action, target],
        );
      const one = await send({ role: "client_admin", clientIds: [a.c1.id, a.c1.id] });
      expect(await auditClient("invite.created", one)).toEqual([{ client_id: a.c1.id }]);
      const two = await send({ role: "client_viewer", clientIds: [a.c1.id, a.c2.id] });
      expect(await auditClient("invite.created", two)).toEqual([{ client_id: null }]);
      const staff = await send({ role: "finance" });
      expect(await auditClient("invite.created", staff)).toEqual([{ client_id: null }]);

      await api(h, cookies.admin).post(`/api/v1/invites/${one}/resend`).expect(200);
      expect(await auditClient("invite.resent", one)).toEqual([{ client_id: a.c1.id }]);
      const [current] = await sql1<{ id: string }>(
        `select id from invites where user_id = (select user_id from invites where id = $1)
            and revoked_at is null and accepted_at is null`,
        [one],
      );
      await api(h, cookies.admin).post(`/api/v1/invites/${current!.id}/revoke`).expect(200);
      expect(await auditClient("invite.revoked", current!.id)).toEqual([{ client_id: a.c1.id }]);
      await api(h, cookies.admin).post(`/api/v1/invites/${staff}/revoke`).expect(200);
      expect(await auditClient("invite.revoked", staff)).toEqual([{ client_id: null }]);
      // The fixture invites: the client admin of C1 and the viewer of C2.
      const fixture = await sql1<{ client_id: string | null }>(
        `select a.client_id from audit_log a join invites i on i.id = a.target_id
          where a.action = 'invite.created' and i.user_id = $1`,
        [ids.client_viewer],
      );
      expect(fixture).toEqual([{ client_id: a.c2.id }]);
    });
  });

  describe("AC-7: the database rules, as pns_app", () => {
    const clientScope = (): TenantScope => ({
      orgId: a.org.id,
      clientIds: [a.c1.id],
      userId: null,
    });
    const allScope = (): TenantScope => ({ orgId: a.org.id, clientIds: "all", userId: null });

    it("a client scope cannot insert clients or stores (42501)", async () => {
      const ins = await failure(
        app.withScope(clientScope(), (tx) =>
          tx
            .insert(s.clients)
            .values({ orgId: a.org.id, warehouseId: a.w1.id, code: "SNEAK", name: "Sneak" }),
        ),
      );
      expect(ins.code).toBe("42501");
      const store = await failure(
        app.withScope(clientScope(), (tx) =>
          tx
            .insert(s.stores)
            .values({ orgId: a.org.id, clientId: a.c1.id, channel: "manual", name: "Own" }),
        ),
      );
      expect(store.code).toBe("42501");
    });

    it("a client scope updates zero rows, even of its own client", async () => {
      // A real store, so the stores update has a row it could reach.
      const [ownStore] = await sql1<{ id: string }>(
        "insert into stores (org_id, client_id, channel, name) values ($1, $2, 'manual', 'Own') returning id",
        [a.org.id, a.c1.id],
      );
      const changed = await app.withScope(clientScope(), async (tx) => ({
        clients: await tx
          .update(s.clients)
          .set({ name: "Renamed" })
          .where(eq(s.clients.id, a.c1.id))
          .returning({ id: s.clients.id }),
        stores: await tx
          .update(s.stores)
          .set({ name: "Renamed" })
          .where(eq(s.stores.clientId, a.c1.id))
          .returning({ id: s.stores.id }),
      }));
      expect(changed).toEqual({ clients: [], stores: [] });
      // It still reads its own client.
      const own = await app.withScope(clientScope(), (tx) =>
        tx.select({ id: s.clients.id }).from(s.clients),
      );
      expect(own).toEqual([{ id: a.c1.id }]);
      expect(await count("select count(*)::int as n from clients where name = 'Renamed'")).toBe(0);
      expect(await count("select count(*)::int as n from stores where name = 'Renamed'")).toBe(0);
      await sql1("delete from stores where id = $1", [ownStore!.id]);
    });

    it("an all clients scope cannot write another org's clients or stores", async () => {
      const [bStore] = await sql1<{ id: string }>(
        "insert into stores (org_id, client_id, channel, name) values ($1, $2, 'manual', 'B own') returning id",
        [b.org.id, b.c1.id],
      );
      const changed = await app.withScope(allScope(), async (tx) => ({
        clients: await tx
          .update(s.clients)
          .set({ name: "Taken" })
          .where(eq(s.clients.id, b.c1.id))
          .returning({ id: s.clients.id }),
        stores: await tx
          .update(s.stores)
          .set({ name: "Taken" })
          .where(eq(s.stores.id, bStore!.id))
          .returning({ id: s.stores.id }),
      }));
      expect(changed).toEqual({ clients: [], stores: [] });
      const client = await failure(
        app.withScope(allScope(), (tx) =>
          tx
            .insert(s.clients)
            .values({ orgId: b.org.id, warehouseId: b.w1.id, code: "XORG", name: "Cross" }),
        ),
      );
      expect(client.code).toBe("42501");
      const store = await failure(
        app.withScope(allScope(), (tx) =>
          tx
            .insert(s.stores)
            .values({ orgId: b.org.id, clientId: b.c1.id, channel: "manual", name: "Cross" }),
        ),
      );
      expect(store.code).toBe("42501");
      expect(
        await count("select count(*)::int as n from clients where name in ('Taken', 'Cross')"),
      ).toBe(0);
      expect(
        await count("select count(*)::int as n from stores where name in ('Taken', 'Cross')"),
      ).toBe(0);
      await sql1("delete from stores where id = $1", [bStore!.id]);
    });

    it("an all clients scope may update allowed columns, never the code", async () => {
      const renamed = await app.withScope(allScope(), (tx) =>
        tx
          .update(s.clients)
          .set({ name: "C1" })
          .where(eq(s.clients.id, a.c1.id))
          .returning({ id: s.clients.id }),
      );
      expect(renamed).toHaveLength(1);
      for (const set of [{ code: "C9" }, { orgId: b.org.id }]) {
        const err = await failure(
          app.withScope(allScope(), (tx) =>
            tx.update(s.clients).set(set).where(eq(s.clients.id, a.c1.id)),
          ),
        );
        expect([err.code, err.message], JSON.stringify(set)).toEqual([
          "42501",
          "permission denied for table clients",
        ]);
      }
      expect(
        await count("select count(*)::int as n from clients where id = $1 and code = 'C1'", [
          a.c1.id,
        ]),
      ).toBe(1);
    });

    it("pns_app has no DELETE on clients or stores", async () => {
      for (const run of [
        (tx: Parameters<Parameters<Database["withScope"]>[1]>[0]) =>
          tx.delete(s.clients).where(eq(s.clients.id, a.c1.id)),
        (tx: Parameters<Parameters<Database["withScope"]>[1]>[0]) =>
          tx.delete(s.stores).where(and(eq(s.stores.orgId, a.org.id))),
      ]) {
        const err = await failure(app.withScope(allScope(), run));
        expect(err.code).toBe("42501");
      }
    });

    it("a small letter code fails the CHECK even for the owner", async () => {
      for (const code of ["ab", "Ab-1", "A", "-AB", "AB-", "A B", "ABCDEFGHIJKLM"]) {
        const err = await failure(
          h.owner.transaction((tx) =>
            tx.insert(s.clients).values({ orgId: a.org.id, warehouseId: a.w1.id, code, name: "x" }),
          ),
        );
        expect([err.code, code]).toEqual(["23514", code]);
      }
    });
  });
});
