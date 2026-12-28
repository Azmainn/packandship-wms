import {
  createDataProtection,
  Database,
  importOrder,
  manualSourceId,
  postStock,
  requestScanId,
  schema as s,
  type TenantScope,
} from "@pns/db";
import {
  createTestOrder,
  ensureTestStockLocation,
  expectLedgerMatches,
  testBaseUrl,
  testKey,
} from "@pns/db/testing";
import {
  CLIENT_COMMANDS,
  CLIENT_STATUSES,
  type ClientCommand,
  type ClientStatus,
  nextClientStatus,
  OPEN_ORDER_STATUSES,
  ORDER_STATUSES,
  type OrderStatus,
  type Role,
  ROLES,
} from "@pns/domain";
import { type ClientDetail, clientDetailSchema, clientListSchema, jobs } from "@pns/shared";
import { eq } from "drizzle-orm";
import { Client } from "pg";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  acceptLink,
  api,
  enrollTwoFactor,
  type Harness,
  invitePerson,
  lastLink,
  makeAdmin,
  makeOrg,
  makeRoles,
  ORIGIN,
  startHarness,
} from "../testing/harness";

// Integration (spec 0015, slice 1): client edit, the five status commands, the list's
// filter and search, who may do what, and the race of an archive against an import.
const baseUrl = testBaseUrl();
type Org = Awaited<ReturnType<typeof makeOrg>>;
type Res = { status: number; body: Record<string, unknown> };

const ADDRESS = {
  name: "Acme Returns",
  address1: "1 Main St",
  city: "Austin",
  region: "TX",
  postalCode: "78701",
};
const CLIENT_NOT_FOUND = { code: "NOT_FOUND", message: "Client not found" };
/** What the API answers for a command the client's status does not allow. */
const conflict = (status: ClientStatus) => ({
  status: 409,
  body: { code: "CLIENT_STATUS_CONFLICT", details: { status } },
});
const openOrders = (count: number) => ({
  status: 409,
  body: { code: "CLIENT_HAS_OPEN_ORDERS", details: { count } },
});

describe.skipIf(!baseUrl && !process.env.CI)("client management API (spec 0015)", () => {
  const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
  let h: Harness;
  let a: Org;
  let b: Org;
  let app: Database;
  let cookies: Record<Role, string>;
  let ids: Record<Role, string>;
  let unenrolledAdmin: string;
  let n = 0;
  // The owner login, unfiltered by RLS, for checks and fixtures. Parameterized.
  let pg: Client;
  const rows = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await pg.query<T>(text, params)).rows;
  const count = async (from: string, params: unknown[] = []) =>
    (await rows<{ n: number }>(`select count(*)::int as n from ${from}`, params))[0]!.n;

  const edit = (cookie: string, id: string, body: object) =>
    request(h.app.getHttpServer())
      .patch(`/api/v1/clients/${id}`)
      .set({ origin: ORIGIN, "sec-fetch-site": "same-origin", ...(cookie ? { cookie } : {}) })
      .send(body) as unknown as Promise<Res>;
  const command = (cookie: string, id: string, name: ClientCommand, body: object = {}) =>
    api(h, cookie).post(`/api/v1/clients/${id}/${name}`, body) as unknown as Promise<Res>;
  const getOne = (cookie: string, id: string) =>
    api(h, cookie).get(`/api/v1/clients/${id}`) as unknown as Promise<Res>;
  const list = (cookie: string, query = "") =>
    api(h, cookie).get(`/api/v1/clients${query}`) as unknown as Promise<Res>;
  const listed = async (cookie: string, query = "") => {
    const res = await list(cookie, `?limit=100${query}`);
    expect(res.status, query).toBe(200);
    return clientListSchema.parse(res.body).items.map((c) => c.id);
  };
  const ok = (res: Res): ClientDetail => {
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return clientDetailSchema.parse(res.body);
  };

  /** A client made over the API, moved to `status` by the owner login (no audit, no event). */
  const make = async (status: ClientStatus = "active", name = "Managed"): Promise<ClientDetail> => {
    const res = (await api(h, cookies.admin).post("/api/v1/clients", {
      name,
      code: `M${++n}`,
    })) as unknown as Res;
    expect(res.status).toBe(201);
    const client = clientDetailSchema.parse(res.body);
    await rows(
      "update clients set status = $2::text, archived_at = case when $2 = 'archived' then now() end where id = $1",
      [client.id, status],
    );
    return client;
  };
  const allScope = (): TenantScope => ({ orgId: a.org.id, clientIds: "all", userId: null });
  /** An order of the client in `status`. The owner login may set a status by hand. */
  const addOrder = async (client: ClientDetail, status: OrderStatus) => {
    const order = await app.withScope(allScope(), (tx) =>
      createTestOrder(tx, dp, { storeId: client.stores[0]!.id }),
    );
    await rows(
      `update orders set status = $2::text,
              hold_reason = case when $2 = 'ON_HOLD' then 'other' end,
              held_at = case when $2 = 'ON_HOLD' then now() end,
              readiness_blockers = case $2 when 'AWAITING_STOCK' then array['stock_short']
                                           when 'READY_TO_SHIP' then '{}' else readiness_blockers end
        where id = $1`,
      [order.id, status],
    );
    return order.id;
  };
  /** Every row a write could leave for one client, so "writes nothing" is one comparison. */
  const written = async (id: string) => ({
    client: await rows("select * from clients where id = $1", [id]),
    audit: await count("audit_log where client_id = $1", [id]),
    events: await count("outbox where client_id = $1", [id]),
  });
  const auditOf = (id: string, action: string) =>
    rows(
      `select client_id, actor_user_id, target_type, target_id, changed_fields, details
         from audit_log where client_id = $1 and action = $2 order by occurred_at, id`,
      [id, action],
    );
  const movesOf = (id: string) =>
    rows<{ payload: unknown }>(
      `select org_id, client_id, payload from outbox
        where client_id = $1 and type = 'client.status_changed' order by created_at, id`,
      [id],
    );

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    a = await makeOrg(h, "mng-a");
    b = await makeOrg(h, "mng-b");
    app = new Database({ connectionString: h.tdb.appUrl, poolMax: 2, applicationName: "t" });
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    ({ cookies, ids } = await makeRoles(h, await makeAdmin(h, a.org.id, "admin@mng-a.test"), {
      supervisor: { warehouseIds: [a.w1.id] },
      operator: { warehouseIds: [a.w1.id] },
      client_admin: { clientIds: [a.c1.id] },
      client_viewer: { clientIds: [a.c2.id] },
    }));
    unenrolledAdmin = (await invitePerson(h, cookies.admin, { role: "admin" })).cookie;
  }, 180_000);

  afterAll(async () => {
    await pg?.end();
    await app?.close();
    await h?.close();
  });

  /** Every write of slice 1, with a body it would accept. */
  const writes = (cookie: string, id: string): [string, Promise<Res>][] => [
    ["PATCH /api/v1/clients/:id", edit(cookie, id, { name: "Nope" })],
    ...CLIENT_COMMANDS.map((c): [string, Promise<Res>] => [
      `POST /api/v1/clients/:id/${c}`,
      command(cookie, id, c),
    ]),
  ];

  describe("AC-14: the role table", () => {
    it("the five other roles get 403 and one authz.denied row per route, for any client", async () => {
      for (const role of ROLES) {
        if (role === "admin") continue;
        for (const id of [a.c1.id, a.c2.id, b.c1.id]) {
          const before = await written(id);
          for (const [route, sent] of writes(cookies[role], id)) {
            const res = await sent;
            expect([res.status, res.body.code], `${role} ${route}`).toEqual([403, "FORBIDDEN"]);
            const [row] = await rows(
              `select client_id, details from audit_log
                where action = 'authz.denied' and actor_user_id = $1 and details->>'route' = $2`,
              [ids[role], route],
            );
            expect(row).toEqual({ client_id: null, details: { action: "clients.manage", route } });
          }
          expect(await written(id), role).toEqual(before);
        }
        // One row per route: the guard writes a repeat within its window once (spec 0006 AC-5).
        expect(
          await count("audit_log where action = 'authz.denied' and actor_user_id = $1", [
            ids[role],
          ]),
        ).toBe(6);
      }
    });

    it("the admin gets 404 for another org's client and a missing one, with no audit row", async () => {
      const before = [await written(b.c1.id), await count("audit_log")];
      for (const id of [b.c1.id, crypto.randomUUID()]) {
        for (const [route, sent] of writes(cookies.admin, id)) {
          const res = await sent;
          expect([res.status, res.body], route).toEqual([404, CLIENT_NOT_FOUND]);
        }
      }
      expect([await written(b.c1.id), await count("audit_log")]).toEqual(before);
    });

    it("signed out 401, an admin without two factor 403, an id that is no UUID 400", async () => {
      for (const [route, sent] of writes("", a.c1.id)) expect((await sent).status, route).toBe(401);
      for (const [route, sent] of writes(unenrolledAdmin, a.c1.id)) {
        expect((await sent).body.code, route).toBe("MFA_ENROLLMENT_REQUIRED");
      }
      for (const [route, sent] of writes(cookies.admin, "nope")) {
        expect((await sent).status, route).toBe(400);
      }
    });

    it("a forged key in a body is 422 and writes nothing", async () => {
      const before = await written(a.c1.id);
      for (const extra of [
        { orgId: b.org.id },
        { clientId: a.c2.id },
        { status: "active" },
        { code: "ZZ" },
        { warehouseId: a.w2.id },
      ]) {
        const sent = [
          edit(cookies.admin, a.c1.id, { name: "Forged", ...extra }),
          ...CLIENT_COMMANDS.map((c) => command(cookies.admin, a.c1.id, c, extra)),
        ];
        for (const next of sent) {
          const res = await next;
          expect([res.status, res.body.code]).toEqual([422, "VALIDATION_FAILED"]);
        }
      }
      expect(await written(a.c1.id)).toEqual(before);
    });

    it("AC-7: once C1 is archived its own user loses it, staff keep it, and a restore undoes it", async () => {
      const scopeRows = () => rows("select * from user_scopes order by id");
      const people = () => rows("select id, status, role, updated_at from users order by id");
      const before = [await scopeRows(), await people()];
      const own = cookies.client_admin;
      expect(await listed(own)).toEqual([a.c1.id]);

      ok(await command(cookies.admin, a.c1.id, "archive"));
      expect(await listed(own)).toEqual([]);
      const gone = await getOne(own, a.c1.id);
      expect([gone.status, gone.body]).toEqual([404, CLIENT_NOT_FOUND]);
      // Still signed in, with every row about them as it was.
      const me = (await api(h, own).get("/api/v1/me")) as unknown as Res;
      expect([me.status, me.body.clientIds]).toEqual([200, []]);
      expect([await scopeRows(), await people()]).toEqual(before);
      for (const role of ["admin", "finance", "supervisor", "operator"] as const) {
        expect(ok(await getOne(cookies[role], a.c1.id)).status, role).toBe("archived");
        expect(await listed(cookies[role]), role).not.toContain(a.c1.id);
        expect(await listed(cookies[role], "&status=archived"), role).toEqual([a.c1.id]);
      }
      expect((await getOne(cookies.client_viewer, a.c1.id)).status).toBe(404);

      expect(ok(await command(cookies.admin, a.c1.id, "restore")).status).toBe("paused");
      expect(await listed(own)).toEqual([a.c1.id]);
      expect(ok(await getOne(own, a.c1.id)).status).toBe("paused");
    });

    it("AC-8: a paused client stays in every scope, and its user can ask for it by status", async () => {
      expect(await listed(cookies.client_admin, "&status=paused")).toEqual([a.c1.id]);
      expect(await listed(cookies.client_admin, "&status=active")).toEqual([]);
      // The viewer of C2 sees no paused client: C1 is not theirs.
      expect(await listed(cookies.client_viewer, "&status=paused")).toEqual([]);
      for (const role of ["admin", "finance", "supervisor", "operator"] as const) {
        expect(await listed(cookies[role], "&status=paused"), role).toEqual([a.c1.id]);
      }
    });
  });

  describe("AC-1 to AC-3: edit", () => {
    it("saves the name and the address in one audit row; the same body again writes nothing", async () => {
      const client = await make();
      const body = {
        name: "  New name ",
        returnAddress: { ...ADDRESS, company: " ", phone: " 512 555 0100 ", country: "US" },
        previousReturnAddress: null,
      };
      const saved = ok(await edit(cookies.admin, client.id, body));
      const stored = { ...ADDRESS, country: "US", phone: "512 555 0100" };
      expect(saved).toMatchObject({ name: "New name", returnAddress: stored, status: "active" });
      expect(Date.parse(saved.updatedAt)).toBeGreaterThan(Date.parse(client.updatedAt));
      const [row] = await rows("select name, return_address from clients where id = $1", [
        client.id,
      ]);
      expect(row).toEqual({ name: "New name", return_address: stored });
      const audit = await auditOf(client.id, "client.updated");
      expect(audit).toEqual([
        {
          client_id: client.id,
          actor_user_id: ids.admin,
          target_type: "client",
          target_id: client.id,
          changed_fields: ["name", "return_address"],
          details: {},
        },
      ]);
      expect(JSON.stringify(audit)).not.toMatch(/New name|Main St|555 0100|Austin/);

      const before = await written(client.id);
      expect(ok(await edit(cookies.admin, client.id, body))).toEqual(saved);
      expect(await written(client.id)).toEqual(before);
      // No event is emitted for an edit: only the create's.
      expect(before.events).toBe(1);

      const cleared = { returnAddress: null, previousReturnAddress: stored };
      expect(ok(await edit(cookies.admin, client.id, cleared)).returnAddress).toBeNull();
      expect(await auditOf(client.id, "client.updated")).toHaveLength(2);
      expect(await count("clients where id = $1 and return_address is null", [client.id])).toBe(1);
    });

    it("a bad value is 422 naming the field, never the value, and nothing is saved", async () => {
      const client = await make();
      const before = await written(client.id);
      const address = (change: object) => ({
        returnAddress: { ...ADDRESS, ...change },
        previousReturnAddress: null,
      });
      const cases: [object, string][] = [
        [{}, ""],
        [{ name: "" }, "name"],
        [{ name: "x".repeat(121) }, "name"],
        [{ name: "Good", ...address({ region: "ZZ" }) }, "returnAddress.region"],
        [address({ postalCode: "1234" }), "returnAddress.postalCode"],
        [address({ postalCode: "12345-67" }), "returnAddress.postalCode"],
        [address({ country: "CA" }), "returnAddress.country"],
        [address({ city: "Aus\u0000tin" }), "returnAddress.city"],
        [address({ email: "secret@value.test" }), "returnAddress"],
        [{ returnAddress: [], previousReturnAddress: null }, "returnAddress"],
        [{ returnAddress: ADDRESS }, "previousReturnAddress"],
        [{ shippingOnly: "yes" }, "shippingOnly"],
      ];
      for (const [body, field] of cases) {
        const res = await edit(cookies.admin, client.id, body);
        expect([res.status, res.body.code], JSON.stringify(body)).toEqual([
          422,
          "VALIDATION_FAILED",
        ]);
        const { issues } = res.body.details as { issues: { path: string }[] };
        expect(issues.map((i) => i.path)).toEqual([field]);
        expect(JSON.stringify(res.body)).not.toContain("secret@value");
      }
      expect(await written(client.id)).toEqual(before);
    });

    it("an archived client is 409 CLIENT_ARCHIVED, also for an edit that changes nothing", async () => {
      const client = await make("archived");
      const before = await written(client.id);
      for (const name of ["Other", client.name]) {
        expect(await edit(cookies.admin, client.id, { name })).toMatchObject({
          status: 409,
          body: { code: "CLIENT_ARCHIVED" },
        });
      }
      expect(await written(client.id)).toEqual(before);
    });

    it("AC-3: shipping only waits until no order is open, both ways, and saves nothing else", async () => {
      const client = await make();
      expect(client.shippingOnly).toBe(false);
      const order = await addOrder(client, "NEW");
      const before = await written(client.id);
      const body = { name: "With the switch", shippingOnly: true };
      const refused = await edit(cookies.admin, client.id, body);
      expect(refused).toMatchObject(openOrders(1));
      expect(refused.body.message).toContain("1 open order.");
      expect(await written(client.id)).toEqual(before);
      // The value it already has is no change, so it is not refused.
      expect(
        ok(await edit(cookies.admin, client.id, { name: "Kept", shippingOnly: false })).name,
      ).toBe("Kept");

      await rows("update orders set status = 'SHIPPED' where id = $1", [order]);
      expect(ok(await edit(cookies.admin, client.id, body))).toMatchObject(body);
      expect((await auditOf(client.id, "client.updated")).at(-1)).toMatchObject({
        changed_fields: ["name", "shipping_only"],
        details: { shippingOnly: true },
      });
      await addOrder(client, "ON_HOLD");
      expect(await edit(cookies.admin, client.id, { shippingOnly: false })).toMatchObject(
        openOrders(1),
      );
      expect(await count("outbox where client_id = $1 and type like 'client.%'", [client.id])).toBe(
        1,
      );
    });

    it("an address changed since the form opened is 409 with the one stored now, and saves nothing", async () => {
      const client = await make();
      const mine = { ...ADDRESS, city: "Dallas" };
      const theirs = { ...ADDRESS, city: "Houston", country: "US" };
      ok(
        await edit(cookies.admin, client.id, {
          returnAddress: theirs,
          previousReturnAddress: null,
        }),
      );
      const before = await written(client.id);
      const stale = { name: "Not kept", returnAddress: mine, previousReturnAddress: null };
      expect(await edit(cookies.admin, client.id, stale)).toMatchObject({
        status: 409,
        body: { code: "CLIENT_ADDRESS_CHANGED", details: { returnAddress: theirs } },
      });
      // Clearing it is a change too.
      const clear = { returnAddress: null, previousReturnAddress: { ...ADDRESS } };
      expect((await edit(cookies.admin, client.id, clear)).body.code).toBe(
        "CLIENT_ADDRESS_CHANGED",
      );
      expect(await written(client.id)).toEqual(before);

      // The same address twice is no change, also from a stale form (a save sent again).
      const again = { returnAddress: theirs, previousReturnAddress: null };
      ok(await edit(cookies.admin, client.id, again));
      expect(await written(client.id)).toEqual(before);
      // Name and shipping only have no such check; and with the address as it is now, it saves.
      ok(await edit(cookies.admin, client.id, { name: "Kept" }));
      const known = { returnAddress: mine, previousReturnAddress: theirs };
      expect(ok(await edit(cookies.admin, client.id, known)).returnAddress?.city).toBe("Dallas");
    });

    it("two addresses at once: one is saved, the other hears about it", async () => {
      const client = await make();
      const save = (city: string) =>
        edit(cookies.admin, client.id, {
          returnAddress: { ...ADDRESS, city },
          previousReturnAddress: null,
        });
      const both = await Promise.all([save("Dallas"), save("Houston")]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    });

    it("two edits at once: each compares with what is really stored", async () => {
      const client = await make();
      const [x, y] = await Promise.all([
        edit(cookies.admin, client.id, { name: "Same name" }),
        edit(cookies.admin, client.id, { name: "Same name" }),
      ]);
      expect([x.status, y.status]).toEqual([200, 200]);
      expect(await auditOf(client.id, "client.updated")).toHaveLength(1);
    });
  });

  describe("AC-4 to AC-6: the status commands", () => {
    it("every command from every status follows the domain's table", async () => {
      for (const from of CLIENT_STATUSES) {
        for (const name of CLIENT_COMMANDS) {
          const client = await make(from);
          const before = await written(client.id);
          const res = await command(cookies.admin, client.id, name);
          const to = nextClientStatus(name, from);
          const what = `${name} from ${from}`;
          if (!to) {
            expect(res, what).toMatchObject(conflict(from));
            expect(await written(client.id), what).toEqual(before);
            continue;
          }
          expect(ok(res).status, what).toBe(to);
          const [row] = await rows<{ archived_at: Date | null }>(
            "select status, archived_at from clients where id = $1",
            [client.id],
          );
          expect(row, what).toEqual({
            status: to,
            archived_at: to === "archived" ? expect.any(Date) : null,
          });
          expect(await auditOf(client.id, "client.status_changed"), what).toEqual([
            {
              client_id: client.id,
              actor_user_id: ids.admin,
              target_type: "client",
              target_id: client.id,
              changed_fields: [],
              details: { from, to },
            },
          ]);
          expect(await movesOf(client.id), what).toEqual([
            {
              org_id: a.org.id,
              client_id: client.id,
              payload: { clientId: client.id, from, to },
            },
          ]);
        }
      }
    });

    it("two pauses at once: one 200, one 409, one audit row and one event", async () => {
      const client = await make("active");
      const both = await Promise.all([
        command(cookies.admin, client.id, "pause"),
        command(cookies.admin, client.id, "pause"),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(both.find((r) => r.status === 409)).toMatchObject(conflict("paused"));
      expect(await auditOf(client.id, "client.status_changed")).toHaveLength(1);
      expect(await movesOf(client.id)).toHaveLength(1);
    });

    it("a failure after the status update leaves the status, the audit log and the outbox", async () => {
      const client = await make("active");
      const before = await written(client.id);
      await rows(`
        create function test_fail_move() returns trigger language plpgsql as $f$
        begin raise exception 'forced failure'; end $f$;
        create trigger test_fail_move before insert on outbox
          for each row when (new.type = 'client.status_changed') execute function test_fail_move();`);
      try {
        expect((await command(cookies.admin, client.id, "pause")).status).toBe(500);
        expect(await written(client.id)).toEqual(before);
      } finally {
        await rows("drop trigger test_fail_move on outbox; drop function test_fail_move();");
      }
      ok(await command(cookies.admin, client.id, "pause"));
    });

    it("AC-5: archive counts exactly the open statuses, and leaves stores, users and scopes", async () => {
      const client = await make("active");
      await invitePerson(h, cookies.admin, { role: "client_viewer", clientIds: [client.id] });
      for (const status of ORDER_STATUSES) await addOrder(client, status);
      const refused = await command(cookies.admin, client.id, "archive");
      expect(refused).toMatchObject(openOrders(OPEN_ORDER_STATUSES.length));
      expect(refused.body.message).toContain("7 open orders.");
      await rows(
        `update orders set status = 'CANCELLED', hold_reason = null, held_at = null
          where client_id = $1 and status not in ('ON_HOLD', 'AWAITING_STOCK', 'SHIPPED', 'DELIVERED')`,
        [client.id],
      );
      const before = await written(client.id);
      expect(await command(cookies.admin, client.id, "archive")).toMatchObject(openOrders(2));
      expect(await written(client.id)).toEqual(before);

      await rows(
        `update orders set status = 'CANCELLED', hold_reason = null, held_at = null
          where client_id = $1 and status in ('ON_HOLD', 'AWAITING_STOCK')`,
        [client.id],
      );
      const around = async () => [
        await rows("select * from stores where client_id = $1", [client.id]),
        await rows("select * from user_scopes where client_id = $1", [client.id]),
        await rows("select id, status, updated_at from users order by id"),
      ];
      const untouched = await around();
      expect(ok(await command(cookies.admin, client.id, "archive")).status).toBe("archived");
      expect(await around()).toEqual(untouched);
    });

    it("AC-6: no command touches an order, and each leaves exactly one event", async () => {
      const client = await make("active");
      const open = await addOrder(client, "READY_TO_SHIP");
      for (const status of ["NEW", "AWAITING_STOCK", "SHIPPED", "CANCELLED"] as const) {
        await addOrder(client, status);
      }
      const orders = async () => [
        await rows("select * from orders where client_id = $1 order by id", [client.id]),
        await rows("select * from order_lines where client_id = $1 order by id", [client.id]),
        await rows("select * from order_events where client_id = $1 order by id", [client.id]),
      ];
      const run = async (name: ClientCommand) => {
        const before = await orders();
        const events = (await movesOf(client.id)).length;
        ok(await command(cookies.admin, client.id, name));
        expect(await orders(), name).toEqual(before);
        expect(await movesOf(client.id), name).toHaveLength(events + 1);
      };
      await run("pause");
      await run("resume");
      expect(open).toBeTruthy();
      await rows("update orders set status = 'CANCELLED' where client_id = $1", [client.id]);
      await run("archive");
      await run("restore");
      expect((await movesOf(client.id)).map((e) => e.payload)).toEqual(
        [
          ["active", "paused"],
          ["paused", "active"],
          ["active", "archived"],
          ["archived", "paused"],
        ].map(([from, to]) => ({ clientId: client.id, from, to })),
      );
    });
  });

  // Spec 0013 slice 3 listens to our event: the whole way, through the relay and the worker.
  it("an order that arrived during a pause moves on once the client is resumed", async () => {
    const client = await make("active");
    ok(await edit(cookies.admin, client.id, { shippingOnly: true }));
    await rows("insert into skus (org_id, client_id, sku, name) values ($1, $2, 'TEE', 'Tee')", [
      a.org.id,
      client.id,
    ]);
    ok(await command(cookies.admin, client.id, "pause"));
    const [sku] = await rows<{ id: string }>("select id from skus where client_id = $1", [
      client.id,
    ]);
    const { id } = await app.withScope(allScope(), (tx) =>
      createTestOrder(tx, dp, {
        storeId: client.stores[0]!.id,
        order: { lines: [{ title: "Tee", quantity: 1, skuId: sku!.id }] },
      }),
    );
    const stored = async () =>
      (await rows("select status, readiness_blockers from orders where id = $1", [id]))[0];
    expect(await stored()).toEqual({ status: "NEW", readiness_blockers: ["client_inactive"] });

    // The worker takes one job every two seconds. Once the relay has sent every event of the
    // tests before this one, drop their jobs, so ours is the only one.
    await expect
      .poll(() => count("outbox where sent_at is null"), { timeout: 15_000, interval: 100 })
      .toBe(0);
    await rows("delete from pgboss.job where name = $1", [jobs.ordersRecheckClient.name]);
    ok(await command(cookies.admin, client.id, "resume"));
    await expect
      .poll(stored, { timeout: 20_000, interval: 200 })
      .toEqual({ status: "READY_TO_SHIP", readiness_blockers: [] });
    // Another module moved it, by its own command: one step in its history says why.
    expect(
      await rows(
        "select command, from_status, to_status from order_events where order_id = $1 order by order_version",
        [id],
      ),
    ).toEqual([
      { command: "import", from_status: null, to_status: "NEW" },
      { command: "recheck", from_status: "NEW", to_status: "READY_TO_SHIP" },
    ]);
  }, 30_000);

  describe("AC-13: reads", () => {
    it("userCount counts invited and active people once, for an all clients scope only", async () => {
      expect(ok(await getOne(cookies.admin, a.c1.id)).userCount).toBe(1);
      expect(ok(await getOne(cookies.finance, a.c1.id)).userCount).toBe(1);
      for (const role of ["supervisor", "operator", "client_admin"] as const) {
        expect(ok(await getOne(cookies[role], a.c1.id)).userCount, role).toBeNull();
      }
      const client = await make();
      expect(client.userCount).toBe(0);
      // An invite holds its clients itself: the scope row comes on accept, so until then the
      // person is invited, not a user.
      const invite = { name: "P", role: "client_viewer", clientIds: [client.id] };
      const counts = async (role: Role = "admin") => {
        const { userCount, invitedCount } = ok(await getOne(cookies[role], client.id));
        return [userCount, invitedCount];
      };
      const send = async (email: string) => {
        await api(h, cookies.admin)
          .post("/api/v1/invites", { ...invite, email })
          .expect(201);
        const [row] = await rows<{ id: string }>(
          `select i.id from invites i join users u on u.id = i.user_id
            where u.email = $1 and i.revoked_at is null`,
          [email],
        );
        return row!.id;
      };
      await send("waiting@mng-a.test");
      expect(await counts()).toEqual([0, 1]);
      expect(await counts("finance")).toEqual([0, 1]);
      expect(await counts("supervisor")).toEqual([null, null]);
      // Accepted: a user now, also when the invite names another client too.
      await invitePerson(h, cookies.admin, { ...invite, clientIds: [client.id, a.c2.id] });
      expect(await counts()).toEqual([1, 1]);
      // Expired, and revoked: neither can still be accepted.
      const expired = await send("expired@mng-a.test");
      const revoked = await send("revoked@mng-a.test");
      expect(await counts()).toEqual([1, 3]);
      await rows("update invites set expires_at = now() - interval '1 minute' where id = $1", [
        expired,
      ]);
      await api(h, cookies.admin).post(`/api/v1/invites/${revoked}/revoke`).expect(200);
      expect(await counts()).toEqual([1, 1]);

      const second = await invitePerson(h, cookies.admin, invite);
      expect(await counts()).toEqual([2, 1]);
      for (const [status, expected] of [
        ["invited", 2],
        ["disabled", 1],
      ] as const) {
        await rows("update users set status = $2 where id = $1", [second.body.userId, status]);
        expect((await counts())[0], status).toBe(expected);
      }
    });

    it("a store shows its shop domain and its last sync", async () => {
      const client = await make();
      await rows(
        `insert into stores (org_id, client_id, channel, name, shop_domain, status, last_synced_at)
         values ($1, $2, 'shopify', 'Shop', 'read-one.myshopify.com', 'disconnected', '2026-12-01T10:00:00Z')`,
        [a.org.id, client.id],
      );
      expect(ok(await getOne(cookies.admin, client.id)).stores).toMatchObject([
        { channel: "manual", shopDomain: null, lastSyncedAt: null },
        {
          channel: "shopify",
          shopDomain: "read-one.myshopify.com",
          lastSyncedAt: "2026-12-01T10:00:00.000Z",
        },
      ]);
    });

    it("filters by status and searches name and code, before paging", async () => {
      const [tees, percent, slash] = [
        await make("active", "Zebra Tees"),
        await make("paused", "Zebra 100% Cotton"),
        await make("archived", "Zebra \\ Sons"),
      ];
      await rows("update clients set code = 'ZEBRA-1' where id = $1", [tees.id]);
      const q = (text: string, extra = "") =>
        listed(cookies.admin, `&q=${encodeURIComponent(text)}${extra}`);

      expect(await q("zebra")).toEqual([percent.id, tees.id]);
      expect(await q("  ZEBRA t ")).toEqual([tees.id]);
      expect(await q("zebra-")).toEqual([tees.id]); // by its code
      expect(await q("ebra-1")).toEqual([]); // a code matches from its start only
      expect(await q("%")).toEqual([percent.id]);
      expect(await q("zebra_")).toEqual([]);
      expect(await q("\\", "&status=archived")).toEqual([slash.id]);
      expect(await q("zebra", "&status=archived")).toEqual([slash.id]);
      expect(await q("zebra", "&status=paused")).toEqual([percent.id]);
      expect(await q("zebra", "&status=onboarding")).toEqual([]);

      // Three matches, two on a page: no repeat, none skipped.
      const third = await make("active", "Third zebra");
      const first = clientListSchema.parse((await list(cookies.admin, "?q=zebra&limit=2")).body);
      expect(first.items.map((c) => c.id)).toEqual([third.id, percent.id]);
      const cursor = encodeURIComponent(first.nextCursor!);
      const second = clientListSchema.parse(
        (await list(cookies.admin, `?q=zebra&limit=2&cursor=${cursor}`)).body,
      );
      expect(second).toMatchObject({ items: [{ id: tees.id }], nextCursor: null });
      // A search never reaches past the scope.
      expect(await listed(cookies.client_admin, "&q=zebra")).toEqual([]);
    });

    it("a bad status or search is 422", async () => {
      for (const query of [
        "?status=gone",
        "?status=",
        "?status=active&status=paused",
        "?q=",
        "?q=%20%20",
        `?q=${"x".repeat(121)}`,
        "?q=a%00b",
      ]) {
        const res = await list(cookies.admin, query);
        expect([res.status, res.body.code], query).toEqual([422, "VALIDATION_FAILED"]);
      }
    });
  });

  // Independent review, 26 Dec 2026: a person who holds a live client and an archived one.
  describe("a client admin with two clients, one of them archived", () => {
    type Person = Awaited<ReturnType<typeof invitePerson>>;
    let live: ClientDetail;
    let gone: ClientDetail;
    let foreign: ClientDetail;
    let boss: { cookie: string; id: string };
    const people: Record<string, Person> = {};
    const invites: Record<string, { id: string; email: string; link: string }> = {};

    const usersSeen = async () => {
      const res = await api(h, boss.cookie).get("/api/v1/users?limit=100").expect(200);
      return (res.body as { items: { id: string }[] }).items.map((u) => u.id).sort();
    };
    const invitesSeen = async () => {
      const res = await api(h, boss.cookie).get("/api/v1/invites?limit=100").expect(200);
      return (res.body as { items: { id: string; status: string }[] }).items
        .filter((i) => i.status === "sent")
        .map((i) => i.id)
        .sort();
    };
    const invite = async (key: string, clientIds: string[]) => {
      const email = `${key}@two.test`;
      await api(h, cookies.admin)
        .post("/api/v1/invites", { name: "P", email, role: "client_viewer", clientIds })
        .expect(201);
      const [row] = await rows<{ id: string }>(
        "select i.id from invites i join users u on u.id = i.user_id where u.email = $1",
        [email],
      );
      invites[key] = { id: row!.id, email, link: lastLink(h, email) };
    };
    const idsOf = (list: Record<string, { id: string }>, ...keys: string[]) =>
      keys.map((k) => list[k]!.id).sort();
    const userIds = (...keys: string[]) =>
      [boss.id, ...keys.map((k) => people[k]!.body.userId)].sort();

    beforeAll(async () => {
      [live, gone, foreign] = [await make(), await make(), await make()];
      const both = [live.id, gone.id];
      const admin = await invitePerson(h, cookies.admin, { role: "client_admin", clientIds: both });
      boss = {
        id: admin.body.userId,
        cookie: (await enrollTwoFactor(h, admin.cookie)).cookie,
      };
      for (const [key, clientIds] of [
        ["both", both],
        ["live", [live.id]],
        ["gone", [gone.id]],
        ["foreign", [live.id, gone.id, foreign.id]],
      ] as const) {
        people[key] = await invitePerson(h, cookies.admin, {
          role: "client_viewer",
          clientIds: [...clientIds],
        });
        await invite(key, [...clientIds]);
      }
      // Sent while both clients are live: nobody is invited to an archived one (spec 0024 AC-8).
      for (const key of ["spare", "again"]) await invite(key, both);
      expect(await usersSeen()).toEqual(userIds("both", "live", "gone"));
      expect(await invitesSeen()).toEqual(idsOf(invites, "both", "live", "gone", "spare", "again"));
      ok(await command(cookies.admin, gone.id, "archive"));
    }, 60_000);

    it("still sees the people and invites of the live client, and nothing it did not see before", async () => {
      expect(await usersSeen()).toEqual(userIds("both", "live"));
      expect(await invitesSeen()).toEqual(idsOf(invites, "both", "live", "spare", "again"));
      expect((await getOne(boss.cookie, gone.id)).status).toBe(404);
    });

    it("may revoke such an invite, not resend it; the archived client's own stay 404", async () => {
      const act = (key: string, what: string) =>
        api(h, boss.cookie).post(
          `/api/v1/invites/${invites[key]!.id}/${what}`,
        ) as unknown as Promise<Res>;
      for (const key of ["gone", "foreign"]) {
        for (const what of ["revoke", "resend"]) {
          expect((await act(key, what)).status, `${what} ${key}`).toBe(404);
        }
      }
      expect(await act("both", "resend")).toMatchObject({
        status: 409,
        body: { code: "CLIENT_ARCHIVED" },
      });
      expect((await act("spare", "revoke")).status).toBe(200);
      expect(
        await count("invites where id = $1 and revoked_at is not null", [invites.spare!.id]),
      ).toBe(1);
      // Nor may it name the archived client on a new invite.
      const sent = (await api(h, boss.cookie).post("/api/v1/invites", {
        name: "P",
        email: "new@two.test",
        role: "client_viewer",
        clientIds: [live.id, gone.id],
      })) as unknown as Res;
      expect(sent).toMatchObject({ status: 422, body: { code: "CLIENT_ARCHIVED" } });
    });

    it("may invite the person again for the live client: the old link stops working", async () => {
      const old = invites.again!;
      await api(h, boss.cookie)
        .post("/api/v1/invites", {
          name: "P",
          email: old.email,
          role: "client_viewer",
          clientIds: [live.id],
        })
        .expect(201);
      const open = await rows(
        `select i.client_ids, i.revoked_at is null as open from invites i
          join users u on u.id = i.user_id where u.email = $1 order by i.created_at`,
        [old.email],
      );
      expect(open).toEqual([
        { client_ids: [live.id, gone.id], open: false },
        { client_ids: [live.id], open: true },
      ]);
    });

    it("an accepted invite that names the archived client opens only the live one, until a restore", async () => {
      const { cookie } = await acceptLink(h, invites.both!.link);
      expect(await listed(cookie)).toEqual([live.id]);
      expect((await getOne(cookie, gone.id)).status).toBe(404);
      ok(await command(cookies.admin, gone.id, "restore"));
      expect((await listed(cookie)).sort()).toEqual([live.id, gone.id].sort());
      expect(await usersSeen()).toContain(people.gone!.body.userId);
    });
  });

  it("AC-18: the rows of a whole thread hold no name, code or address", async () => {
    const client = await make("onboarding", "Secretive Brand");
    const steps = [
      edit(cookies.admin, client.id, {
        name: "Secretive Renamed",
        returnAddress: { ...ADDRESS, name: "Hidden Person", phone: "512-555-0199" },
        previousReturnAddress: null,
      }),
    ];
    ok(await steps[0]!);
    for (const c of ["activate", "pause", "resume", "archive", "restore"] as const) {
      ok(await command(cookies.admin, client.id, c));
    }
    const left = JSON.stringify([
      await rows("select * from audit_log where client_id = $1", [client.id]),
      await rows("select * from outbox where client_id = $1", [client.id]),
    ]);
    expect(left).toContain("client.updated");
    expect(left).not.toMatch(/Secretive|Hidden|555-0199|Main St|Austin/);
    expect(left).not.toContain(client.code);
  });

  describe("AC-19: a client archive against the real import", () => {
    const importInto = (client: ClientDetail, whileOpen?: () => Promise<void>) =>
      app
        .withScope(allScope(), async (tx) => {
          const result = await importOrder(tx, dp, {
            storeId: client.stores[0]!.id,
            source: "manual",
            sourceId: manualSourceId(crypto.randomUUID()),
            placedAt: new Date(),
            shipTo: ADDRESS,
            lines: [{ title: "Tee", quantity: 1 }],
          });
          await whileOpen?.();
          return result;
        })
        .then(
          () => "imported",
          (error: unknown) => (error as { code?: string }).code ?? String(error),
        );
    /** Both outcomes the spec allows; anything else fails, and names what is stored. */
    const outcomeOf = async (client: ClientDetail, imported: string, archive: Res) => {
      const stored = {
        orders: await count("orders where client_id = $1", [client.id]),
        status: (
          await rows<{ status: string }>("select status from clients where id = $1", [client.id])
        )[0]!.status,
      };
      if (imported === "imported") {
        expect(archive).toMatchObject(openOrders(1));
        expect(stored).toEqual({ orders: 1, status: "active" });
        return "order kept" as const;
      }
      expect(imported).toBe("CLIENT_ARCHIVED");
      expect(archive.status).toBe(200);
      expect(stored).toEqual({ orders: 0, status: "archived" });
      return "archived" as const;
    };
    const waiting = (atLeast: number) =>
      vi.waitFor(
        async () => {
          const blocked = await count(
            "pg_stat_activity where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0",
          );
          expect(blocked).toBeGreaterThanOrEqual(atLeast);
        },
        { timeout: 5_000, interval: 10 },
      );

    it("an import in flight: the archive waits for it, then counts its order", async () => {
      const client = await make("active");
      let archive!: Promise<Res>;
      const imported = await importInto(client, async () => {
        archive = Promise.resolve(command(cookies.admin, client.id, "archive"));
        await waiting(1);
      });
      expect(await outcomeOf(client, imported, await archive)).toBe("order kept");
    });

    it("an archive in flight: the import waits for it, then is refused and leaves nothing", async () => {
      const client = await make("active");
      // Holds the archive at its audit row: the client is locked and changed, not committed.
      const gate = new Client({ connectionString: h.tdb.url });
      await gate.connect();
      try {
        await gate.query("begin; lock table audit_log in share row exclusive mode");
        const archive = Promise.resolve(command(cookies.admin, client.id, "archive"));
        await waiting(1);
        const imported = importInto(client);
        await waiting(2);
        await gate.query("commit");
        expect(await outcomeOf(client, await imported, await archive)).toBe("archived");
      } finally {
        await gate.end();
      }
    });

    it("60 times at the same moment: always one of the two, never both or neither", async () => {
      const seen = { "order kept": 0, archived: 0 };
      for (let i = 0; i < 60; i++) {
        const client = await make("active");
        // The head start moves from one side to the other, over the length of an import.
        const lead = (i % 12) - 4;
        const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
        const [imported, archive] = await Promise.all([
          after(Math.max(0, lead)).then(() => importInto(client)),
          after(Math.max(0, -lead)).then(() => command(cookies.admin, client.id, "archive")),
        ]);
        seen[await outcomeOf(client, imported, archive)]++;
      }
      expect(seen["order kept"] + seen.archived).toBe(60);
    }, 60_000);
  });

  // Spec 0017 AC-19, and AC-18 with the real commands.
  describe("spec 0017 AC-19: a client with stock on hand stays", () => {
    const HAS_STOCK = "This client still has stock on hand. Send it back and remove it first.";
    const hasStock = (count: number) => [
      409,
      { code: "CLIENT_HAS_STOCK", message: HAS_STOCK, details: { count } },
    ];
    let shelf: string;
    beforeAll(async () => {
      shelf = await h.owner.transaction((tx) => ensureTestStockLocation(tx, a.w1));
    });
    afterEach(() => expectLedgerMatches(h.owner));

    const product = async (clientId: string) =>
      (
        await rows<{ id: string }>(
          "insert into skus (org_id, client_id, sku, name) values ($1, $2, $3, 'P') returning id",
          [a.org.id, clientId, `P-${++n}`],
        )
      )[0]!.id;
    /** The real route, as an operator. */
    const count1 = (clientId: string, skuId: string, quantity = 5) =>
      api(h, cookies.operator)
        .post("/api/v1/stock/opening", { clientId, lines: [{ skuId, quantity }] })
        .set("idempotency-key", crypto.randomUUID()) as unknown as Promise<Res>;
    /** Slice 2 brings the route for this. */
    const correct = (clientId: string, skuId: string, quantity: number, place = shelf) =>
      app.withScope(allScope(), (tx) =>
        postStock(tx, {
          clientId,
          scanId: requestScanId(crypto.randomUUID()),
          lines: [
            {
              skuId,
              type: "adjustment",
              ...(quantity > 0 ? { toLocationId: place } : { fromLocationId: place }),
              quantity: Math.abs(quantity),
              reasonCode: "count_correction",
            },
          ],
        }),
      );
    const commands = {
      archive: (id: string) => command(cookies.admin, id, "archive"),
      "switch to shipping only": (id: string) => edit(cookies.admin, id, { shippingOnly: true }),
    };
    const REFUSES_POST = {
      archive: "CLIENT_ARCHIVED",
      "switch to shipping only": "CLIENT_SHIPPING_ONLY",
    };
    const NAMES = ["archive", "switch to shipping only"] as const;

    it("both are refused with the number of products, and write nothing; an empty shelf lets them", async () => {
      const client = await make("active");
      const [p1, p2, empty] = [
        await product(client.id),
        await product(client.id),
        await product(client.id),
      ];
      for (const id of [p1, p2, empty]) expect((await count1(client.id, id)).status).toBe(201);
      await correct(client.id, empty, -5);
      // In two places, one of them not for sale: one product all the same.
      const [quarantine] = await rows<{ id: string }>(
        `insert into locations (org_id, warehouse_id, code, name, type)
         values ($1, $2, 'QC', 'QC', 'quarantine') returning id`,
        [a.org.id, a.w1.id],
      );
      await correct(client.id, p1, 2, quarantine!.id);
      // Another client's stock is not this one's.
      const other = await make("active");
      await count1(other.id, await product(other.id));

      const before = await written(client.id);
      const archive = await commands.archive(client.id);
      expect([archive.status, archive.body]).toEqual(hasStock(2));
      // Nothing else of the same edit is saved either.
      const change = await edit(cookies.admin, client.id, { name: "New name", shippingOnly: true });
      expect([change.status, change.body]).toEqual(hasStock(2));
      expect(await written(client.id)).toEqual(before);

      await correct(client.id, p2, -5);
      await correct(client.id, p1, -5);
      // What is left is in quarantine, and it counts.
      expect((await commands.archive(client.id)).body).toMatchObject({ details: { count: 1 } });
      await correct(client.id, p1, -2, quarantine!.id);
      expect(ok(await commands["switch to shipping only"](client.id)).shippingOnly).toBe(true);
      expect(ok(await commands.archive(client.id)).status).toBe("archived");
    });

    it("open orders are named first", async () => {
      const client = await make("active");
      await count1(client.id, await product(client.id));
      await addOrder(client, "NEW");
      for (const name of NAMES) {
        expect(await commands[name](client.id), name).toMatchObject(openOrders(1));
      }
    });

    it("no other change looks at stock", async () => {
      const client = await make("onboarding");
      await count1(client.id, await product(client.id));
      expect(ok(await edit(cookies.admin, client.id, { name: "Renamed" })).name).toBe("Renamed");
      ok(await edit(cookies.admin, client.id, { name: "Again", shippingOnly: false }));
      for (const c of ["activate", "pause", "resume"] as const) {
        ok(await command(cookies.admin, client.id, c));
      }
      // States the app no longer makes, set by hand: the way back stays open.
      await rows("update clients set shipping_only = true where id = $1", [client.id]);
      ok(await edit(cookies.admin, client.id, { shippingOnly: false }));
      await rows("update clients set status = 'archived', archived_at = now() where id = $1", [
        client.id,
      ]);
      ok(await command(cookies.admin, client.id, "restore"));
    });

    it("only an admin of the org hears about the stock", async () => {
      const client = await make("active");
      await count1(client.id, await product(client.id));
      const otherAdmin = (await makeAdmin(h, b.org.id, "admin@mng-b.test")).cookie;
      const before = await written(client.id);
      const both = (cookie: string) => [
        command(cookie, client.id, "archive"),
        edit(cookie, client.id, { shippingOnly: true }),
      ];
      for (const role of ROLES) {
        if (role === "admin") continue;
        for (const res of await Promise.all(both(cookies[role]))) {
          expect([res.status, res.body.code], role).toEqual([403, "FORBIDDEN"]);
          expect(res.body.details, role).toBeUndefined();
        }
      }
      for (const res of await Promise.all(both(otherAdmin))) {
        expect([res.status, res.body]).toEqual([404, CLIENT_NOT_FOUND]);
      }
      expect(await written(client.id)).toEqual(before);
    });

    /**
     * Runs `first`, stopped at its audit row with its locks held, then `second`, and lets go
     * once `second` waits as well. Both are real requests.
     */
    async function inOrder(first: () => Promise<Res>, second: () => Promise<Res>) {
      const gate = new Client({ connectionString: h.tdb.url });
      await gate.connect();
      const waiting = async (want: number) => {
        for (let i = 0; i < 200; i++) {
          const [row] = await rows<{ n: number }>(
            `select count(*)::int as n from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`,
          );
          if (row!.n >= want) return;
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error(`expected ${want} to wait for a lock`);
      };
      try {
        await gate.query("begin; lock table audit_log in share mode");
        // supertest sends on `then`, so each is started here.
        const one = first().then((r) => r);
        await waiting(1);
        const two = second().then((r) => r);
        await waiting(2);
        await gate.query("rollback");
        return await Promise.all([one, two]);
      } finally {
        await gate.end();
      }
    }
    const movements = (clientId: string) =>
      count("stock_movements where client_id = $1", [clientId]);

    it.each(NAMES)("a post in flight: the %s waits for it, then finds its stock", async (name) => {
      const client = await make("active");
      const skuId = await product(client.id);
      const [posted, changed] = await inOrder(
        () => count1(client.id, skuId),
        () => commands[name](client.id),
      );
      expect(posted.status).toBe(201);
      expect([changed.status, changed.body]).toEqual(hasStock(1));
      expect(await movements(client.id)).toBe(1);
    });

    it.each(NAMES)("the %s in flight: a post waits for it, then is refused", async (name) => {
      const client = await make("active");
      const skuId = await product(client.id);
      const [changed, posted] = await inOrder(
        () => commands[name](client.id),
        () => count1(client.id, skuId),
      );
      expect(changed.status).toBe(200);
      expect([posted.status, posted.body.code]).toEqual([409, REFUSES_POST[name]]);
      expect(await movements(client.id)).toBe(0);
    });

    it.each(NAMES)(
      "the %s and a post, 60 times at the same moment: always one of the two",
      async (name) => {
        const seen = { "stock kept": 0, changed: 0 };
        const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
        for (let i = 0; i < 60; i++) {
          const client = await make("active");
          const skuId = await product(client.id);
          // The head start moves from one side to the other.
          const lead = (i % 12) - 6;
          const [posted, changed] = await Promise.all([
            after(Math.max(0, lead)).then(() => count1(client.id, skuId)),
            after(Math.max(0, -lead)).then(() => commands[name](client.id)),
          ]);
          // A changed client has a `code` of its own, so only a refusal's is read.
          const refusal = (res: Res) => (res.status < 300 ? undefined : res.body.code);
          const got = [posted.status, refusal(posted), changed.status, refusal(changed)];
          if (posted.status === 201) {
            expect(got).toEqual([201, undefined, 409, "CLIENT_HAS_STOCK"]);
            expect(await movements(client.id)).toBe(1);
            seen["stock kept"]++;
          } else {
            expect(got).toEqual([409, REFUSES_POST[name], 200, undefined]);
            expect(await movements(client.id)).toBe(0);
            seen.changed++;
          }
        }
        expect(seen["stock kept"] + seen.changed).toBe(60);
      },
      60_000,
    );
  });

  describe("AC-12: the database rules, as pns_app", () => {
    it("a client list scope cannot change its own client; the archive marks go together", async () => {
      const own: TenantScope = { orgId: a.org.id, clientIds: [a.c1.id], userId: null };
      const changed = await app.withScope(own, (tx) =>
        tx.update(s.clients).set({ status: "active" }).where(eq(s.clients.id, a.c1.id)),
      );
      expect(changed.rowCount).toBe(0);
      const error = await app
        .withScope(allScope(), (tx) =>
          tx.update(s.clients).set({ status: "archived" }).where(eq(s.clients.id, a.c1.id)),
        )
        .then(
          () => null,
          (e: unknown) => (e as { cause: { code: string } }).cause,
        );
      expect(error).toMatchObject({ code: "23514", constraint: "clients_archived_agree" });
    });
  });
});
