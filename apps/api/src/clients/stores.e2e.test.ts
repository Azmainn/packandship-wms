import { Logger } from "@nestjs/common";
import {
  createDataProtection,
  Database,
  importOrder,
  manualSourceId,
  schema as s,
  type TenantScope,
} from "@pns/db";
import { createTestOrder, testBaseUrl, testKey } from "@pns/db/testing";
import {
  nextStoreStatus,
  OPEN_ORDER_STATUSES,
  ORDER_STATUSES,
  type OrderStatus,
  type Role,
  ROLES,
  STORE_COMMANDS,
  STORE_STATUSES,
  type StoreCommand,
  type StoreStatus,
} from "@pns/domain";
import { CLIENT_STORES_MAX, type ClientDetail, clientDetailSchema } from "@pns/shared";
import { eq } from "drizzle-orm";
import { Client } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  api,
  type Harness,
  invitePerson,
  makeAdmin,
  makeOrg,
  makeRoles,
  ORIGIN,
  startHarness,
} from "../testing/harness";

// Integration (spec 0015, slice 2): a client's stores, who may change them, and the race of a
// store command against an import. Made up shops only.
const baseUrl = testBaseUrl();
type Org = Awaited<ReturnType<typeof makeOrg>>;
type Res = { status: number; body: Record<string, unknown> };
type Store = ClientDetail["stores"][number];

const CLIENT_NOT_FOUND = { code: "NOT_FOUND", message: "Client not found" };
const STORE_NOT_FOUND = { code: "NOT_FOUND", message: "Store not found" };
const refused = (code: string, details?: object) => ({
  status: 409,
  body: { code, ...(details ? { details } : {}) },
});

describe.skipIf(!baseUrl && !process.env.CI)("store management API (spec 0015)", () => {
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

  const path = (clientId: string, storeId?: string) =>
    `/api/v1/clients/${clientId}/stores${storeId === undefined ? "" : `/${storeId}`}`;
  const shop = () => `shop-${++n}.myshopify.com`;
  const add = (cookie: string, clientId: string, body: object = {}) =>
    api(h, cookie).post(path(clientId), {
      channel: "shopify",
      name: "Acme shop",
      shopDomain: shop(),
      ...body,
    }) as unknown as Promise<Res>;
  const rename = (cookie: string, clientId: string, storeId: string, body: object) =>
    request(h.app.getHttpServer())
      .patch(path(clientId, storeId))
      .set({ origin: ORIGIN, "sec-fetch-site": "same-origin", ...(cookie ? { cookie } : {}) })
      .send(body) as unknown as Promise<Res>;
  const command = (
    cookie: string,
    clientId: string,
    storeId: string,
    name: StoreCommand,
    body: object = {},
  ) => api(h, cookie).post(`${path(clientId, storeId)}/${name}`, body) as unknown as Promise<Res>;
  const ok = (res: Res, status = 200): ClientDetail => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return clientDetailSchema.parse(res.body);
  };
  const storeOf = (client: ClientDetail, id: string): Store =>
    client.stores.find((store) => store.id === id)!;

  /** An active client made over the API, so it has its manual store. */
  const makeClient = async (name = "Managed"): Promise<ClientDetail> => {
    const res = (await api(h, cookies.admin).post("/api/v1/clients", {
      name,
      code: `S${++n}`,
    })) as unknown as Res;
    const client = ok(res, 201);
    await rows("update clients set status = 'active' where id = $1", [client.id]);
    return client;
  };
  /** By the owner login: no endpoint connects a store yet, and no audit row is left. */
  const setStatus = (storeId: string, status: StoreStatus) =>
    rows(
      `update stores set status = $2::text,
              archived_at = case when $2 = 'archived' then now() end where id = $1`,
      [storeId, status],
    );
  /** A client with one shop in `status`. */
  const make = async (status: StoreStatus = "active") => {
    const client = await makeClient();
    const store = ok(await add(cookies.admin, client.id), 201).stores.at(-1)!;
    await setStatus(store.id, status);
    return { client, store, manual: client.stores[0]! };
  };
  const allScope = (): TenantScope => ({ orgId: a.org.id, clientIds: "all", userId: null });
  /** An order of the store, put in `status` by the owner login. */
  const addOrder = async (store: Store, status: OrderStatus) => {
    const from =
      store.channel === "manual"
        ? {}
        : { source: store.channel, sourceId: `gid-${++n}`, number: `#${n}`, channelPaid: true };
    const order = await app.withScope(allScope(), (tx) =>
      createTestOrder(tx, dp, { storeId: store.id, order: from }),
    );
    await rows(
      `update orders set status = $2::text,
              hold_reason = case when $2 = 'ON_HOLD' then 'address_problem' end,
              held_at = case when $2 = 'ON_HOLD' then now() end,
              readiness_blockers = case $2 when 'AWAITING_STOCK' then array['stock_short']
                                           when 'READY_TO_SHIP' then '{}' else readiness_blockers end
        where id = $1`,
      [order.id, status],
    );
  };
  /** Every row a store write could leave for one client, so "writes nothing" is one comparison. */
  const written = async (clientId: string) => ({
    client: await rows("select * from clients where id = $1", [clientId]),
    stores: await rows("select * from stores where client_id = $1 order by id", [clientId]),
    audit: await count("audit_log where client_id = $1", [clientId]),
    events: await count("outbox where client_id = $1", [clientId]),
  });
  const auditOf = (clientId: string, action: string) =>
    rows(
      `select org_id, client_id, actor_user_id, target_type, target_id, changed_fields, details
         from audit_log where client_id = $1 and action = $2 order by occurred_at, id`,
      [clientId, action],
    );
  const eventsOf = (clientId: string, type: string) =>
    rows(
      `select org_id, client_id, payload from outbox
        where client_id = $1 and type = $2 order by created_at, id`,
      [clientId, type],
    );

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    a = await makeOrg(h, "str-a");
    b = await makeOrg(h, "str-b");
    app = new Database({ connectionString: h.tdb.appUrl, poolMax: 2, applicationName: "t" });
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    ({ cookies, ids } = await makeRoles(h, await makeAdmin(h, a.org.id, "admin@str-a.test"), {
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

  describe("AC-14: the role table", () => {
    /** A shop of each client of the fixture, put in by the owner login. */
    const shops: Record<"c1" | "c2" | "x", string> = { c1: "", c2: "", x: "" };
    beforeAll(async () => {
      for (const [key, org, client] of [
        ["c1", a, a.c1],
        ["c2", a, a.c2],
        ["x", b, b.c1],
      ] as const) {
        const [row] = await rows<{ id: string }>(
          `insert into stores (org_id, client_id, channel, name, shop_domain, status)
           values ($1, $2, 'shopify', 'Fixture shop', $3, 'active') returning id`,
          [org.org.id, client.id, shop()],
        );
        shops[key] = row!.id;
      }
    });

    /** Every write of slice 2, with a body it would accept. */
    const writes = (
      cookie: string,
      clientId: string,
      storeId: string,
    ): [string, () => Promise<Res>][] => [
      ["POST /api/v1/clients/:id/stores", () => add(cookie, clientId)],
      [
        "PATCH /api/v1/clients/:id/stores/:storeId",
        () => rename(cookie, clientId, storeId, { name: "Nope" }),
      ],
      ...STORE_COMMANDS.map((c): [string, () => Promise<Res>] => [
        `POST /api/v1/clients/:id/stores/:storeId/${c}`,
        () => command(cookie, clientId, storeId, c),
      ]),
    ];

    it("the five other roles get 403 and one authz.denied row per route, for any client", async () => {
      for (const role of ROLES) {
        if (role === "admin") continue;
        for (const [clientId, storeId] of [
          [a.c1.id, shops.c1],
          [a.c2.id, shops.c2],
          [b.c1.id, shops.x],
        ] as const) {
          const before = await written(clientId);
          for (const [route, send] of writes(cookies[role], clientId, storeId)) {
            const res = await send();
            expect([res.status, res.body.code], `${role} ${route}`).toEqual([403, "FORBIDDEN"]);
            const [row] = await rows(
              `select client_id, details from audit_log
                where action = 'authz.denied' and actor_user_id = $1 and details->>'route' = $2`,
              [ids[role], route],
            );
            expect(row).toEqual({ client_id: null, details: { action: "clients.manage", route } });
          }
          expect(await written(clientId), role).toEqual(before);
        }
        // One row per route: the guard writes a repeat within its window once.
        expect(
          await count("audit_log where action = 'authz.denied' and actor_user_id = $1", [
            ids[role],
          ]),
          role,
        ).toBe(6);
      }
    });

    it("the admin gets 404 for another org, a missing id and another client's store", async () => {
      const all = async () => [
        await written(a.c1.id),
        await written(a.c2.id),
        await written(b.c1.id),
        await count("audit_log"),
      ];
      const before = await all();
      const nobody = crypto.randomUUID();
      for (const [clientId, storeId, body] of [
        [b.c1.id, shops.x, CLIENT_NOT_FOUND],
        [nobody, shops.c1, CLIENT_NOT_FOUND],
        [a.c1.id, shops.c2, STORE_NOT_FOUND],
        [a.c1.id, shops.x, STORE_NOT_FOUND],
        [a.c1.id, nobody, STORE_NOT_FOUND],
      ] as const) {
        for (const [route, send] of writes(cookies.admin, clientId, storeId)) {
          // Adding names no store, so only the client can be missing.
          if (route.endsWith("/stores") && body === STORE_NOT_FOUND) continue;
          const res = await send();
          expect([res.status, res.body], route).toEqual([404, body]);
        }
      }
      expect(await all()).toEqual(before);
    });

    it("signed out 401, an admin without two factor 403, an id that is no UUID 400", async () => {
      for (const [route, send] of writes("", a.c1.id, shops.c1)) {
        expect((await send()).status, route).toBe(401);
      }
      for (const [route, send] of writes(unenrolledAdmin, a.c1.id, shops.c1)) {
        expect((await send()).body.code, route).toBe("MFA_ENROLLMENT_REQUIRED");
      }
      for (const [clientId, storeId] of [
        ["nope", shops.c1],
        [a.c1.id, "nope"],
      ] as const) {
        for (const [route, send] of writes(cookies.admin, clientId, storeId)) {
          if (route.endsWith("/stores") && storeId === "nope") continue;
          expect((await send()).status, route).toBe(400);
        }
      }
    });

    it("a forged key in a body is 422 and writes nothing", async () => {
      const before = await written(a.c1.id);
      for (const extra of [
        { orgId: b.org.id },
        { clientId: a.c2.id },
        { status: "active" },
        { lastSyncedAt: "2026-12-01T10:00:00Z" },
      ]) {
        const sent = [
          () => add(cookies.admin, a.c1.id, extra),
          () => rename(cookies.admin, a.c1.id, shops.c1, { name: "Forged", ...extra }),
          ...STORE_COMMANDS.map((c) => () => command(cookies.admin, a.c1.id, shops.c1, c, extra)),
        ];
        for (const send of sent) {
          const res = await send();
          expect([res.status, res.body.code]).toEqual([422, "VALIDATION_FAILED"]);
        }
      }
      // The channel and the domain never change.
      for (const extra of [{ channel: "manual" }, { shopDomain: shop() }]) {
        const body = { name: "Forged", ...extra };
        expect((await rename(cookies.admin, a.c1.id, shops.c1, body)).status).toBe(422);
      }
      expect(await written(a.c1.id)).toEqual(before);
    });

    it("AC-16: every role reads the stores of a client in its scope, and only of those", async () => {
      const seen: Record<Role, [boolean, boolean]> = {
        admin: [true, true],
        finance: [true, true],
        supervisor: [true, false],
        operator: [true, false],
        client_admin: [true, false],
        client_viewer: [false, true],
      };
      for (const role of ROLES) {
        for (const [i, clientId] of [a.c1.id, a.c2.id].entries()) {
          const res = (await api(h, cookies[role]).get(
            `/api/v1/clients/${clientId}`,
          )) as unknown as Res;
          expect(res.status, `${role} ${i}`).toBe(seen[role][i] ? 200 : 404);
          if (res.status === 200) {
            const [store] = ok(res).stores.filter((x) => x.channel !== "manual");
            expect(store, role).toMatchObject({
              name: "Fixture shop",
              shopDomain: expect.stringMatching(/\.myshopify\.com$/) as string,
              lastSyncedAt: null,
            });
          }
        }
      }
    });
  });

  describe("AC-10: adding a store", () => {
    it("keeps the domain of a pasted address, with one audit row and one event", async () => {
      const client = await makeClient();
      const domain = shop();
      const res = await add(cookies.admin, client.id, {
        name: "  Acme shop ",
        shopDomain: `https://${domain.toUpperCase()}/admin`,
      });
      const saved = ok(res, 201);
      expect(saved.stores).toHaveLength(2);
      const store = saved.stores[1]!;
      expect(store).toEqual({
        id: store.id,
        channel: "shopify",
        name: "Acme shop",
        status: "disconnected",
        shopDomain: domain,
        lastSyncedAt: null,
      });
      const who = { org_id: a.org.id, client_id: client.id };
      expect(await auditOf(client.id, "store.created")).toEqual([
        {
          ...who,
          actor_user_id: ids.admin,
          target_type: "store",
          target_id: store.id,
          changed_fields: [],
          details: { channel: "shopify" },
        },
      ]);
      expect(await eventsOf(client.id, "store.created")).toEqual([
        { ...who, payload: { storeId: store.id, channel: "shopify" } },
      ]);
    });

    it("a bad value is 422 naming the field, and nothing is saved", async () => {
      const client = await makeClient();
      const before = await written(client.id);
      const cases: [object, string][] = [
        [{ channel: "manual" }, "channel"],
        [{ channel: undefined }, "channel"],
        [{ channel: "amazon" }, "channel"],
        [{ name: "" }, "name"],
        [{ name: "x".repeat(121) }, "name"],
        [{ name: "a\u0000b" }, "name"],
        [{ shopDomain: undefined }, "shopDomain"],
        [{ shopDomain: "acme.com" }, "shopDomain"],
        [{ shopDomain: "-a.myshopify.com" }, "shopDomain"],
        [{ shopDomain: "a.myshopify.com.evil.example" }, "shopDomain"],
      ];
      for (const [body, field] of cases) {
        const res = await add(cookies.admin, client.id, body);
        expect([res.status, res.body.code], JSON.stringify(body)).toEqual([
          422,
          "VALIDATION_FAILED",
        ]);
        const { issues } = res.body.details as { issues: { path: string }[] };
        expect(issues.map((i) => i.path)).toEqual([field]);
      }
      expect(await written(client.id)).toEqual(before);
    });

    it("a domain is taken for good: by this client, another one, another org, or an archived store", async () => {
      const { client, store } = await make("archived");
      const other = await makeClient();
      const [foreign] = await rows<{ shop_domain: string }>(
        `insert into stores (org_id, client_id, channel, name, shop_domain, status)
         values ($1, $2, 'shopify', 'Theirs', $3, 'active') returning shop_domain`,
        [b.org.id, b.c1.id, shop()],
      );
      const tries = async (clientId: string, shopDomain: string, sameClient: boolean) => {
        const before = await written(clientId);
        const res = await add(cookies.admin, clientId, { shopDomain });
        expect(res).toMatchObject(refused("SHOP_DOMAIN_TAKEN"));
        expect(res.body.details).toEqual({ field: "shopDomain", sameClient });
        expect(res.body.message).toBe(
          sameClient
            ? "This shop is already on this client. Restore it from the list if it is archived."
            : "This shop is already linked to another client.",
        );
        expect(await written(clientId)).toEqual(before);
      };
      await tries(client.id, store.shopDomain!, true);
      await tries(client.id, `HTTPS://${store.shopDomain!.toUpperCase()}/x`, true);
      await tries(other.id, store.shopDomain!, false);
      await tries(client.id, foreign!.shop_domain, false);
    });

    it("two of one domain at once: one 201, one 409, one store", async () => {
      const [one, two] = [await makeClient(), await makeClient()];
      for (const pair of [
        [one, one],
        [one, two],
      ] as const) {
        const shopDomain = shop();
        const both = await Promise.all(pair.map((c) => add(cookies.admin, c.id, { shopDomain })));
        expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
        expect(both.find((r) => r.status === 409)!.body.details).toEqual({
          field: "shopDomain",
          sameClient: pair[0] === pair[1],
        });
        expect(await count("stores where shop_domain = $1", [shopDomain])).toBe(1);
      }
    });

    it("a client has at most 100 stores, archived ones too, also when two are added at once", async () => {
      const client = await makeClient();
      await rows(
        `insert into stores (org_id, client_id, channel, name, shop_domain, status, archived_at)
         select $1, $2, 'shopify', 'Many', 'many-' || i || '.myshopify.com', 'archived', now()
           from generate_series(1, $3::int) i`,
        [a.org.id, client.id, CLIENT_STORES_MAX - 2],
      );
      const both = await Promise.all([
        add(cookies.admin, client.id),
        add(cookies.admin, client.id),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(both.find((r) => r.status === 409)).toMatchObject(refused("STORE_LIMIT_REACHED"));
      const before = await written(client.id);
      expect(before.stores).toHaveLength(CLIENT_STORES_MAX);
      expect(await add(cookies.admin, client.id)).toMatchObject(refused("STORE_LIMIT_REACHED"));
      expect(await written(client.id)).toEqual(before);
      const read = (await api(h, cookies.admin).get(
        `/api/v1/clients/${client.id}`,
      )) as unknown as Res;
      expect(ok(read).storesTruncated).toBe(false);
    });
  });

  describe("AC-11: rename and the status commands", () => {
    it("renames any store that is not archived, the manual one too; the same name writes nothing", async () => {
      const { client, store, manual } = await make("disconnected");
      for (const id of [store.id, manual.id]) {
        const saved = ok(await rename(cookies.admin, client.id, id, { name: "  New name " }));
        expect(storeOf(saved, id).name).toBe("New name");
      }
      const audit = await auditOf(client.id, "store.updated");
      expect(audit).toEqual(
        [store.id, manual.id].map((target_id) => ({
          org_id: a.org.id,
          client_id: client.id,
          actor_user_id: ids.admin,
          target_type: "store",
          target_id,
          changed_fields: ["name"],
          details: {},
        })),
      );
      const before = await written(client.id);
      ok(await rename(cookies.admin, client.id, store.id, { name: "New name" }));
      expect(await written(client.id)).toEqual(before);
      // No event for a rename.
      expect(await eventsOf(client.id, "store.updated")).toEqual([]);

      await setStatus(store.id, "archived");
      expect(await rename(cookies.admin, client.id, store.id, { name: "Other" })).toMatchObject(
        refused("STORE_ARCHIVED"),
      );
    });

    it("every command from every status follows the domain's table", async () => {
      for (const from of STORE_STATUSES) {
        for (const name of STORE_COMMANDS) {
          const { client, store } = await make(from);
          const before = await written(client.id);
          const res = await command(cookies.admin, client.id, store.id, name);
          const to = nextStoreStatus(name, from);
          const what = `${name} from ${from}`;
          if (!to) {
            expect(res, what).toMatchObject(refused("STORE_STATUS_CONFLICT", { status: from }));
            expect(await written(client.id), what).toEqual(before);
            continue;
          }
          expect(storeOf(ok(res), store.id).status, what).toBe(to);
          expect(
            await rows("select status, archived_at from stores where id = $1", [store.id]),
            what,
          ).toEqual([{ status: to, archived_at: to === "archived" ? expect.any(Date) : null }]);
          expect(await auditOf(client.id, "store.status_changed"), what).toMatchObject([
            {
              actor_user_id: ids.admin,
              target_type: "store",
              target_id: store.id,
              changed_fields: [],
              details: { from, to },
            },
          ]);
          expect(await eventsOf(client.id, "store.status_changed"), what).toEqual([
            { org_id: a.org.id, client_id: client.id, payload: { storeId: store.id, from, to } },
          ]);
        }
      }
    });

    it("the manual store takes no command", async () => {
      const { client, manual } = await make();
      const before = await written(client.id);
      for (const name of STORE_COMMANDS) {
        expect(await command(cookies.admin, client.id, manual.id, name)).toMatchObject(
          refused("MANUAL_STORE_FIXED"),
        );
      }
      expect(await written(client.id)).toEqual(before);
    });

    it("an archived client refuses every store write, before anything about the store", async () => {
      const { client, store, manual } = await make("archived");
      await rows("update clients set status = 'archived', archived_at = now() where id = $1", [
        client.id,
      ]);
      const before = await written(client.id);
      for (const id of [store.id, manual.id]) {
        for (const res of [
          await add(cookies.admin, client.id),
          await rename(cookies.admin, client.id, id, { name: "Other" }),
          ...(await Promise.all(
            STORE_COMMANDS.map((c) => command(cookies.admin, client.id, id, c)),
          )),
        ]) {
          expect(res).toMatchObject(refused("CLIENT_ARCHIVED"));
        }
      }
      expect(await written(client.id)).toEqual(before);
    });

    it("archive counts this store's open orders only, and touches none", async () => {
      const { client, store, manual } = await make();
      for (const status of ORDER_STATUSES) await addOrder(store, status);
      await addOrder(manual, "NEW");
      const orders = () =>
        rows("select * from orders where client_id = $1 order by id", [client.id]);
      const before = [await written(client.id), await orders()];
      const res = await command(cookies.admin, client.id, store.id, "archive");
      expect(res).toMatchObject(
        refused("STORE_HAS_OPEN_ORDERS", { count: OPEN_ORDER_STATUSES.length }),
      );
      expect(res.body.message).toContain("7 open orders.");
      expect([await written(client.id), await orders()]).toEqual(before);
      // A pause and a resume leave them alone as well, and wait for none.
      ok(await command(cookies.admin, client.id, store.id, "pause"));
      ok(await command(cookies.admin, client.id, store.id, "resume"));
      expect(await orders()).toEqual(before[1]);

      await rows(
        `update orders set status = 'CANCELLED', hold_reason = null, held_at = null
          where store_id = $1 and status not in ('SHIPPED', 'DELIVERED')`,
        [store.id],
      );
      // The manual store's order is still open.
      ok(await command(cookies.admin, client.id, store.id, "archive"));
    });

    it("two pauses at once: one 200, one 409, one audit row and one event", async () => {
      const { client, store } = await make();
      const both = await Promise.all(
        [1, 2].map(() => command(cookies.admin, client.id, store.id, "pause")),
      );
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await auditOf(client.id, "store.status_changed")).toHaveLength(1);
      expect(await eventsOf(client.id, "store.status_changed")).toHaveLength(1);
    });

    it("a failure at the event leaves the store, the audit log and the outbox", async () => {
      const { client, store } = await make();
      const before = await written(client.id);
      await rows(`
        create function test_fail_store() returns trigger language plpgsql as $f$
        begin raise exception 'forced failure'; end $f$;
        create trigger test_fail_store before insert on outbox
          for each row when (new.type like 'store.%') execute function test_fail_store();`);
      try {
        expect((await command(cookies.admin, client.id, store.id, "pause")).status).toBe(500);
        expect((await add(cookies.admin, client.id)).status).toBe(500);
        expect(await written(client.id)).toEqual(before);
      } finally {
        await rows("drop trigger test_fail_store on outbox; drop function test_fail_store();");
      }
    });
  });

  it("AC-18: the rows and log lines of a whole thread hold no name or shop domain", async () => {
    const lines = vi.spyOn(Logger.prototype, "log");
    const client = await makeClient("Secretive Brand");
    const shopDomain = "secretive-shop.myshopify.com";
    const added = ok(await add(cookies.admin, client.id, { name: "Hidden Shop", shopDomain }), 201);
    const { id } = added.stores[1]!;
    ok(await rename(cookies.admin, client.id, id, { name: "Hidden Renamed" }));
    ok(await command(cookies.admin, client.id, id, "archive"));
    ok(await command(cookies.admin, client.id, id, "restore"));
    const logged = lines.mock.calls.map(([line]) => line as unknown);
    lines.mockRestore();
    const ofStore = { orgId: a.org.id, clientId: client.id, storeId: id };
    // Whole lines, so nothing more can slip into one.
    expect(logged.filter((l) => (l as { storeId?: string } | null)?.storeId === id)).toEqual([
      { event: "store.created", ...ofStore },
      { event: "store.updated", ...ofStore },
      { event: "store.status_changed", ...ofStore, from: "disconnected", to: "archived" },
      { event: "store.status_changed", ...ofStore, from: "archived", to: "disconnected" },
    ]);
    expect(JSON.stringify(logged)).not.toMatch(/secretive|hidden|myshopify/i);
    const left = JSON.stringify([
      await rows("select * from audit_log where client_id = $1", [client.id]),
      await rows("select * from outbox where client_id = $1", [client.id]),
    ]);
    for (const action of ["store.created", "store.updated", "store.status_changed"]) {
      expect(left).toContain(action);
    }
    expect(left).not.toMatch(/secretive|hidden|myshopify/i);
  });

  describe("AC-19: a store command against the real import", () => {
    /** An order from the shop, or a manual one; `whileOpen` runs before its commit. */
    const importInto = (
      storeId: string,
      source: "shopify" | "manual",
      whileOpen?: () => Promise<void>,
    ) =>
      app
        .withScope(allScope(), async (tx) => {
          const key = crypto.randomUUID();
          await importOrder(tx, dp, {
            storeId,
            source,
            placedAt: new Date(),
            shipTo: {
              name: "Pat Example",
              address1: "1 Main St",
              city: "Austin",
              region: "TX",
              postalCode: "78701",
            },
            lines: [{ title: "Tee", quantity: 1 }],
            ...(source === "manual"
              ? { sourceId: manualSourceId(key) }
              : { sourceId: `gid-${key}`, number: "#1001", channelPaid: true }),
          });
          await whileOpen?.();
        })
        .then(
          () => "imported",
          (error: unknown) => {
            const e = error as { code?: string; cause?: { code?: string } };
            return e.cause?.code ?? e.code ?? String(error);
          },
        );
    const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    /** What is stored agrees with both answers; anything else fails. */
    const check = async (
      storeId: string,
      name: "archive" | "pause",
      imported: string,
      res: Res,
    ) => {
      const [stored] = await rows(
        `select status, (select count(*)::int from orders o where o.store_id = s.id) as orders
           from stores s where id = $1`,
        [storeId],
      );
      const to = name === "archive" ? "archived" : "paused";
      if (imported === "imported") {
        if (name === "archive") {
          expect(res).toMatchObject(refused("STORE_HAS_OPEN_ORDERS", { count: 1 }));
          expect(stored).toEqual({ status: "active", orders: 1 });
        } else {
          expect(res.status).toBe(200);
          expect(stored).toEqual({ status: to, orders: 1 });
        }
        return "kept" as const;
      }
      expect(imported).toBe("STORE_NOT_ACTIVE");
      expect(res.status).toBe(200);
      expect(stored).toEqual({ status: to, orders: 0 });
      return "refused" as const;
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

    it.each(["archive", "pause"] as const)(
      "an import in flight: the %s waits for it",
      async (name) => {
        const { client, store } = await make();
        let sent!: Promise<Res>;
        const imported = await importInto(store.id, "shopify", async () => {
          sent = Promise.resolve(command(cookies.admin, client.id, store.id, name));
          await waiting(1);
        });
        expect(await check(store.id, name, imported, await sent)).toBe("kept");
      },
    );

    it.each(["archive", "pause"] as const)(
      "the %s in flight: an import waits for it, then is refused and leaves nothing",
      async (name) => {
        const { client, store } = await make();
        // Holds the command at its audit row: the store is changed, not committed.
        const gate = new Client({ connectionString: h.tdb.url });
        await gate.connect();
        try {
          await gate.query("begin; lock table audit_log in share row exclusive mode");
          const sent = Promise.resolve(command(cookies.admin, client.id, store.id, name));
          await waiting(1);
          const imported = importInto(store.id, "shopify");
          await waiting(2);
          await gate.query("commit");
          expect(await check(store.id, name, await imported, await sent)).toBe("refused");
        } finally {
          await gate.end();
        }
      },
    );

    it("a store command does not wait for an import into another store of the client", async () => {
      const { client, store, manual } = await make();
      const imported = await importInto(manual.id, "manual", async () => {
        // Answered while the import is still open: it holds its own store and the client only
        // as every order does.
        ok(await command(cookies.admin, client.id, store.id, "pause"));
        ok(await add(cookies.admin, client.id), 201);
      });
      expect(imported).toBe("imported");
    });

    it.each(["archive", "pause"] as const)(
      "the %s and an import, 60 times at the same moment: always one of the two, never a deadlock",
      async (name) => {
        const seen = { kept: 0, refused: 0 };
        for (let i = 0; i < 60; i++) {
          const { client, store } = await make();
          // The head start moves from one side to the other, over the length of an import.
          const lead = (i % 12) - 4;
          const [imported, res] = await Promise.all([
            after(Math.max(0, lead)).then(() => importInto(store.id, "shopify")),
            after(Math.max(0, -lead)).then(() => command(cookies.admin, client.id, store.id, name)),
          ]);
          seen[await check(store.id, name, imported, res)]++;
        }
        expect(seen.kept + seen.refused).toBe(60);
      },
      60_000,
    );
  });

  it("AC-12: as pns_app, a store's client, channel and domain cannot be updated", async () => {
    const { store } = await make();
    for (const set of [
      { clientId: a.c2.id },
      { channel: "manual" as const },
      { shopDomain: shop() },
    ]) {
      const error = await app
        .withScope(allScope(), (tx) =>
          tx.update(s.stores).set(set).where(eq(s.stores.id, store.id)),
        )
        .then(
          () => null,
          (e: unknown) => (e as { cause: { code: string } }).cause.code,
        );
      expect(error, JSON.stringify(set)).toBe("42501");
    }
  });
});
