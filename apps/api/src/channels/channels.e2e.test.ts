import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import {
  createDataProtection,
  Database,
  finishProductsRun,
  matchOrderToStore,
  saveVariantPage,
  type TenantScope,
} from "@pns/db";
import { createTestOrder, testBaseUrl, testKey } from "@pns/db/testing";
import { type Role, ROLES } from "@pns/domain";
import type { FakeShop, FakeShopify } from "@pns/integrations-shopify/fake";
import {
  clientStoreSchema,
  storeConnectionSchema,
  storeMappingSchema,
  storeMappingsSchema,
  syncRunSchema,
  syncRunsSchema,
} from "@pns/shared";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CHANNEL_CONNECTOR } from "../infra.module";
import {
  api,
  enrollTwoFactor,
  type Harness,
  invitePerson,
  makeAdmin,
  makeOrg,
  makeRoles,
  ORIGIN,
  startHarness,
} from "../testing/harness";

// Integration (spec 0022 AC-8 to AC-14): connecting a client's store, matching its products and
// asking for its open orders over HTTP, against a made up store in memory. Made up shops, keys and people only.
const baseUrl = testBaseUrl();
type Org = Awaited<ReturnType<typeof makeOrg>>;
type Res = { status: number; body: Record<string, unknown>; headers: Record<string, string> };

const STORE_NOT_FOUND = { code: "NOT_FOUND", message: "Store not found" };
const CLIENT_NOT_FOUND = { code: "NOT_FOUND", message: "Client not found" };
const CALLBACK = "/api/v1/channels/shopify/callback";

describe.skipIf(!baseUrl && !process.env.CI)("a client's store at its channel (spec 0022)", () => {
  const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
  let h: Harness;
  let a: Org;
  let b: Org;
  let app: Database;
  let pg: Client;
  let shopify: FakeShopify;
  let cookies: Record<Role, string>;
  let ids: Record<Role, string>;
  let unenrolledAdmin: string;
  let otherAdmin: string;
  let n = 0;
  /** Every argument of every log call of the whole file, for the check at the end. */
  const logged: unknown[] = [];

  const rows = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await pg.query<T>(text, params)).rows;

  beforeAll(async () => {
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(args);
      });
    }
    h = await startHarness(baseUrl ?? "");
    a = await makeOrg(h, "chn-a");
    b = await makeOrg(h, "chn-b");
    shopify = h.app.get<FakeShopify>(CHANNEL_CONNECTOR);
    app = new Database({ connectionString: h.tdb.appUrl, poolMax: 2, applicationName: "t" });
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    await rows("update clients set status = 'active', shipping_only = true");
    ({ cookies, ids } = await makeRoles(h, await makeAdmin(h, a.org.id, "admin@chn-a.test"), {
      supervisor: { warehouseIds: [a.w1.id] },
      operator: { warehouseIds: [a.w1.id] },
      client_admin: { clientIds: [a.c1.id] },
      client_viewer: { clientIds: [a.c1.id] },
    }));
    unenrolledAdmin = (await invitePerson(h, cookies.admin, { role: "admin" })).cookie;
    otherAdmin = (await makeAdmin(h, b.org.id, "admin@chn-b.test")).cookie;
  }, 180_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await pg?.end();
    await app?.close();
    await h?.close();
  });

  interface Store {
    orgId: string;
    clientId: string;
    storeId: string;
    domain: string;
    shop: FakeShop;
    secret: string;
  }
  /** A store that is not connected, put in by the owner login, and its made up shop. */
  async function makeStore(org = a, client = org.c1): Promise<Store> {
    const domain = `chn-${++n}.myshopify.com`;
    const secret = `shpss-secret-${n}`;
    const [row] = await rows<{ id: string }>(
      `insert into stores (org_id, client_id, channel, name, shop_domain, status)
       values ($1, $2, 'shopify', 'Fixture shop', $3, 'disconnected') returning id`,
      [org.org.id, client.id, domain],
    );
    const shop = shopify.addShop(domain, { appClientId: `key-${n}`, appSecret: secret });
    return { orgId: org.org.id, clientId: client.id, storeId: row!.id, domain, shop, secret };
  }
  const path = (t: Pick<Store, "clientId" | "storeId">, rest = "connection") =>
    `/api/v1/clients/${t.clientId}/stores/${t.storeId}/${rest}`;
  const keysOf = (t: Store) => ({
    appClientId: t.shop.appClientId,
    appClientSecret: t.secret,
  });
  const save = (t: Store, cookie = cookies.admin, body: object = keysOf(t)) =>
    api(h, cookie).put(path(t), body) as unknown as Promise<Res>;
  const read = (t: Store, cookie = cookies.admin) =>
    api(h, cookie).get(path(t)) as unknown as Promise<Res>;
  const disconnect = (t: Store, cookie = cookies.admin) =>
    api(h, cookie).del(path(t)) as unknown as Promise<Res>;
  const back = (query: Record<string, string>, cookie = cookies.admin) =>
    api(h, cookie).get(
      `${CALLBACK}?${new URLSearchParams(query).toString()}`,
    ) as unknown as Promise<Res>;
  const authorizeUrl = async (t: Store) => {
    const res = await save(t);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.authorizeUrl as string;
  };
  async function connect(t: Store) {
    const res = await back(shopify.approve(await authorizeUrl(t)));
    expect(res.status, JSON.stringify(res.body)).toBe(302);
    return res;
  }
  /** Back to the web with the reason, and to the client's stores when the state named one. */
  const refused = (reason: string, t?: Store) => ({
    status: 302,
    headers: {
      location: `${ORIGIN}/stores?${t ? `client=${t.clientId}&` : ""}connect=${reason}`,
    },
  });
  /** All a channel command could leave behind, so "stores nothing" is one comparison. */
  const written = async (t: Store) => ({
    store: await rows("select * from stores where id = $1", [t.storeId]),
    connection: await rows("select * from store_connections where store_id = $1", [t.storeId]),
    mappings: await rows("select * from sku_mappings where store_id = $1 order by id", [t.storeId]),
    runs: await rows("select * from sync_runs where store_id = $1 order by id", [t.storeId]),
    audit: await rows("select id from audit_log where client_id = $1 order by id", [t.clientId]),
    events: await rows("select id from outbox where client_id = $1 order by id", [t.clientId]),
  });
  const lastAudit = async (targetId: string) =>
    (
      await rows(
        `select action, actor_user_id, details from audit_log
          where target_id = $1 order by occurred_at desc limit 1`,
        [targetId],
      )
    )[0];
  const all = (orgId: string): TenantScope => ({ orgId, clientIds: "all", userId: null });

  /** What the job would have stored: the variants, as code and title. */
  async function readProducts(t: Store, variants: [sku: string | null, title: string][]) {
    const [run] = await rows<{ id: string }>(
      "select id from sync_runs where store_id = $1 and status = 'running'",
      [t.storeId],
    );
    await app.withScope(all(t.orgId), async (tx) => {
      await saveVariantPage(tx, t, run!.id, {
        shopId: "gid://1",
        next: null,
        variants: variants.map(([sku, title], i) => ({
          productId: "p",
          variantId: String(i + 1),
          sku,
          title,
          imageUrl: `https://img.test/${i + 1}.png`,
        })),
      });
      await finishProductsRun(tx, t, run!.id);
    });
  }
  const addSku = async (t: Store, sku: string, archived = false) =>
    (
      await rows<{ id: string }>(
        `insert into skus (org_id, client_id, sku, name, status, archived_at)
         values ($1, $2, $3::text, $3::text, $4::text,
                 case when $4 = 'archived' then now() end) returning id`,
        [t.orgId, t.clientId, sku, archived ? "archived" : "active"],
      )
    )[0]!.id;
  const place = (t: Store, variantId: string) =>
    app.withScope(all(t.orgId), (tx) =>
      createTestOrder(tx, dp, {
        storeId: t.storeId,
        order: {
          source: "shopify",
          sourceId: `gid-${randomUUID()}`,
          number: `#${++n}`,
          channelPaid: true,
          lines: [{ title: "Tee", quantity: 1, externalVariantId: variantId }],
        },
      }),
    );
  const list = async (t: Store, query = "", cookie = cookies.admin) => {
    const res = (await api(h, cookie).get(path(t, `mappings${query}`))) as unknown as Res;
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return storeMappingsSchema.parse(res.body);
  };
  const match = (t: Store, mappingId: string, skuId: string | null, cookie = cookies.admin) =>
    api(h, cookie).put(path(t, `mappings/${mappingId}`), { skuId }) as unknown as Promise<Res>;
  const refresh = (t: Store, cookie = cookies.admin) =>
    api(h, cookie).post(path(t, "mappings/refresh")) as unknown as Promise<Res>;

  const today = (daysBack = 0) =>
    new Date(Date.now() - daysBack * 86_400_000).toISOString().slice(0, 10);
  const backfill = (t: Store, cookie = cookies.admin, body: object = { from: today(5) }) =>
    api(h, cookie).post(path(t, "backfill"), body) as unknown as Promise<Res>;
  const runs = (t: Store, cookie = cookies.admin, query = "") =>
    api(h, cookie).get(path(t, `sync-runs${query}`)) as unknown as Promise<Res>;

  describe("who may do it", () => {
    const connection = (t: Store): [string, (cookie: string) => Promise<Res>][] => [
      ["save", (c) => save(t, c)],
      ["read", (c) => read(t, c)],
      ["disconnect", (c) => disconnect(t, c)],
      ["return", (c) => back({ code: "x" }, c)],
      ["backfill", (c) => backfill(t, c)],
      ["runs", (c) => runs(t, c)],
    ];
    const matching = (t: Store): [string, (cookie: string) => Promise<Res>][] => [
      ["list", (c) => api(h, c).get(path(t, "mappings"))],
      ["refresh", (c) => refresh(t, c)],
      ["match", (c) => match(t, randomUUID(), null, c)],
    ];

    it("signed out is 401, an admin without two factor and every other role 403", async () => {
      const t = await makeStore();
      const before = await written(t);
      for (const [name, call] of [...connection(t), ...matching(t)]) {
        expect((await call("")).status, name).toBe(401);
        expect((await call(unenrolledAdmin)).status, name).toBe(403);
      }
      for (const role of ROLES) {
        for (const [name, call] of connection(t)) {
          if (role !== "admin")
            expect((await call(cookies[role])).status, `${name} ${role}`).toBe(403);
        }
        for (const [name, call] of matching(t)) {
          if (role !== "admin" && role !== "supervisor") {
            expect((await call(cookies[role])).status, `${name} ${role}`).toBe(403);
          }
        }
      }
      expect(await written(t)).toEqual(before);
    });

    it("another org's store, and one outside a supervisor's clients, does not exist", async () => {
      const [own, foreign] = [await makeStore(), await makeStore(b)];
      const before = [await written(own), await written(foreign)];
      for (const call of [save, read, disconnect, backfill, runs]) {
        const res = await call(foreign);
        expect(res.status).toBe(404);
        // The store of our own org under a client of the other org, and the other way round.
        const crossed = await call({ ...own, clientId: foreign.clientId });
        expect(crossed.status).toBe(404);
        expect((await call({ ...foreign, clientId: own.clientId })).body).toEqual(STORE_NOT_FOUND);
      }
      expect((await save(foreign)).body).toEqual(CLIENT_NOT_FOUND);
      const far = await makeStore(a, a.c2);
      for (const [t, cookie] of [
        [foreign, cookies.admin],
        [far, cookies.supervisor],
        [{ ...own, clientId: far.clientId }, cookies.admin],
      ] as const) {
        expect((await api(h, cookie).get(path(t, "mappings"))).body).toEqual(STORE_NOT_FOUND);
        expect((await refresh(t, cookie)).body).toEqual(STORE_NOT_FOUND);
        expect((await match(t, randomUUID(), null, cookie)).status).toBe(404);
      }
      expect([await written(own), await written(foreign)]).toEqual(before);
    });

    it("a wrong id, an unknown field and an empty key are refused", async () => {
      const t = await makeStore();
      const bad = [
        {},
        { appClientId: "a" },
        { ...keysOf(t), appClientId: " " },
        { ...keysOf(t), appClientSecret: "two words" },
        { ...keysOf(t), scopes: "write_orders" },
      ];
      for (const body of bad) expect((await save(t, cookies.admin, body)).status).toBe(422);
      expect((await read({ ...t, storeId: "x" })).status).toBe(400);
      expect(
        (await api(h, cookies.admin).post(path(t, "mappings/refresh"), { all: true })).status,
      ).toBe(422);
      expect((await api(h, cookies.admin).get(path(t, "mappings?limit=101"))).status).toBe(422);
      expect((await api(h, cookies.admin).get(path(t, "mappings?cursor=x"))).status).toBe(422);
      expect((await written(t)).connection).toEqual([]);
    });
  });

  describe("AC-8: the keys", () => {
    it("answers with the approval page, and no route gives the secret back", async () => {
      const t = await makeStore();
      expect((await read(t)).body).toEqual({
        connected: false,
        connectedAt: null,
        grantedScopes: [],
        missingScopes: [],
        appClientId: null,
        lastErrorCode: null,
      });
      const res = await save(t);
      expect(Object.keys(res.body)).toEqual(["authorizeUrl"]);
      const url = new URL(res.body.authorizeUrl as string);
      expect(url.origin + url.pathname).toBe(`https://${t.domain}/admin/oauth/authorize`);
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        client_id: t.shop.appClientId,
        scope: "read_orders,read_products",
        redirect_uri: `${ORIGIN}${CALLBACK}`,
      });
      const seen = await read(t);
      expect(storeConnectionSchema.parse(seen.body)).toMatchObject({
        connected: false,
        appClientId: t.shop.appClientId,
      });
      expect(JSON.stringify([res.body, seen.body])).not.toContain(t.secret);
      const [row] = (await written(t)).connection;
      expect(JSON.stringify(row)).not.toContain(t.secret);
      expect(await lastAudit(t.storeId)).toEqual({
        action: "store.keys_saved",
        actor_user_id: ids.admin,
        details: {},
      });
    });

    it("a connected store takes no keys", async () => {
      const t = await makeStore();
      await connect(t);
      expect(await save(t)).toMatchObject({
        status: 409,
        body: { code: "STORE_NOT_DISCONNECTED" },
      });
    });
  });

  describe("AC-9: the return from the approval page", () => {
    it("connects the store and starts reading its products", async () => {
      const t = await makeStore();
      const res = await connect(t);
      expect(res.headers.location).toBe(`${ORIGIN}/stores?client=${t.clientId}`);
      expect(storeConnectionSchema.parse((await read(t)).body)).toMatchObject({
        connected: true,
        grantedScopes: ["read_orders", "read_products"],
        missingScopes: [],
        lastErrorCode: null,
      });
      const after = await written(t);
      expect(after.store[0]).toMatchObject({ status: "active" });
      expect(JSON.stringify(after.connection)).not.toMatch(/access-token-|refresh-token-|shpss/);
      expect(after.runs).toMatchObject([
        { kind: "products", status: "running", started_by: ids.admin },
      ]);
      const audit = await rows(
        "select action from audit_log where target_id = $1 order by occurred_at",
        [t.storeId],
      );
      expect(audit.map((row) => row.action).sort()).toEqual([
        "store.keys_saved",
        "store.products_requested",
        "store.status_changed",
      ]);
    });

    it("a wrong state, signature, shop or person is refused and stores nothing", async () => {
      const [t, other] = [await makeStore(), await makeStore()];
      const query = shopify.approve(await authorizeUrl(t));
      const theirs = shopify.approve(await authorizeUrl(other));
      const second = await invitePerson(h, cookies.admin, { role: "admin" });
      const colleague = (await enrollTwoFactor(h, second.cookie)).cookie;
      const before = [await written(t), await written(other)];
      const { hmac: _hmac, ...unsigned } = query;
      for (const [sent, reason] of [
        [{ ...query, state: "made-up" }, "STATE_INVALID"],
        [{ ...query, hmac: "0".repeat(64) }, "SIGNATURE_INVALID"],
        [{ ...query, code: "changed" }, "SIGNATURE_INVALID"],
        [{ ...query, extra: "1" }, "SIGNATURE_INVALID"],
        [{ ...theirs, state: query.state! }, "SIGNATURE_INVALID"],
        [unsigned, "QUERY_INVALID"],
      ] as const) {
        const known = reason === "SIGNATURE_INVALID" ? t : undefined;
        expect(await back(sent), reason).toMatchObject(refused(reason, known));
      }
      expect(await back(query, colleague)).toMatchObject(refused("STATE_INVALID"));
      expect(await back(query, otherAdmin)).toMatchObject(refused("STATE_INVALID"));
      const twice = `${CALLBACK}?${new URLSearchParams(query).toString()}&shop=${other.domain}`;
      expect(await api(h, cookies.admin).get(twice)).toMatchObject(refused("QUERY_INVALID"));
      expect([await written(t), await written(other)]).toEqual(before);
      expect(t.shop.calls.exchange).toBe(0);
      // None of these used the state up.
      expect((await back(query)).status).toBe(302);
      expect((await read(t)).body.connected).toBe(true);
    });

    it("another shop signed with this store's own secret is refused too", async () => {
      const t = await makeStore();
      const url = new URL(await authorizeUrl(t));
      const twin = `chn-twin-${++n}.myshopify.com`;
      shopify.addShop(twin, { appClientId: t.shop.appClientId, appSecret: t.secret });
      url.hostname = twin;
      expect(await back(shopify.approve(url.toString()))).toMatchObject(
        refused("SHOP_MISMATCH", t),
      );
      expect((await read(t)).body.connected).toBe(false);
    });

    it("is good once and for 10 minutes", async () => {
      const t = await makeStore();
      const query = shopify.approve(await authorizeUrl(t));
      await rows(
        `update store_connections set connect_state_expires_at = now() - interval '1 second'
          where store_id = $1`,
        [t.storeId],
      );
      expect(await back(query)).toMatchObject(refused("STATE_EXPIRED", t));
      const next = shopify.approve(await authorizeUrl(t));
      expect((await back(next)).status).toBe(302);
      expect(await back(next)).toMatchObject(refused("STATE_INVALID"));
      expect(t.shop.calls.exchange).toBe(1);
    });

    it("missing access leaves the store disconnected and says which", async () => {
      const t = await makeStore();
      t.shop.scopes = ["read_products"];
      const res = await back(shopify.approve(await authorizeUrl(t)));
      expect(res.headers.location).toBe(`${ORIGIN}/stores?client=${t.clientId}`);
      expect((await read(t)).body).toMatchObject({
        connected: false,
        grantedScopes: ["read_products"],
        missingScopes: ["read_orders"],
        lastErrorCode: "SCOPES_MISSING",
      });
      const after = await written(t);
      expect(after.store[0]).toMatchObject({ status: "disconnected" });
      expect(after.connection[0]).toMatchObject({ access_token_enc: null });
      expect(after.runs).toEqual([]);
    });

    it("a failed exchange leaves the store disconnected and says why", async () => {
      for (const [failure, code] of [
        ["REFUSED", "CODE_REFUSED"],
        ["BLOCKED", "BLOCKED"],
        ["UNAVAILABLE", "UNAVAILABLE"],
      ] as const) {
        const t = await makeStore();
        const url = await authorizeUrl(t);
        t.shop.failNext = failure;
        expect((await back(shopify.approve(url))).status).toBe(302);
        expect((await read(t)).body).toMatchObject({ connected: false, lastErrorCode: code });
        // New keys start clean.
        await save(t);
        expect((await read(t)).body).toMatchObject({ lastErrorCode: null, grantedScopes: [] });
      }
    });

    it("connects the store also when a reading of it still runs", async () => {
      const t = await makeStore();
      const url = await authorizeUrl(t);
      await rows(
        `insert into sync_runs (org_id, client_id, store_id, kind, from_date)
         values ($1, $2, $3, 'backfill', '2026-12-01')`,
        [t.orgId, t.clientId, t.storeId],
      );
      const res = await back(shopify.approve(url));
      expect(res.headers.location).toBe(`${ORIGIN}/stores?client=${t.clientId}`);
      expect((await read(t)).body.connected).toBe(true);
    });
  });

  it("AC-11: an admin disconnects a store; its orders stay, a repeat changes nothing", async () => {
    const t = await makeStore();
    await connect(t);
    const order = await place(t, "1");
    const res = await disconnect(t);
    expect(res.status).toBe(200);
    expect(clientStoreSchema.parse(res.body)).toMatchObject({
      id: t.storeId,
      status: "disconnected",
    });
    const after = await written(t);
    expect(after.connection[0]).toMatchObject({ access_token_enc: null, refresh_token_enc: null });
    expect((await disconnect(t)).status).toBe(200);
    const again = await written(t);
    expect([again.audit, again.events, again.store]).toEqual([
      after.audit,
      after.events,
      after.store,
    ]);
    expect(await rows("select status from orders where id = $1", [order.id])).toEqual([
      { status: "NEW" },
    ]);
    const [manual] = await rows<{ id: string }>(
      `insert into stores (org_id, client_id, channel, name) values ($1, $2, 'manual', 'M')
       returning id`,
      [t.orgId, a.c2.id],
    );
    expect(await disconnect({ ...t, clientId: a.c2.id, storeId: manual!.id })).toMatchObject({
      status: 409,
      body: { code: "MANUAL_STORE_FIXED" },
    });
  });

  it("archiving a connected store ends our access to the shop; restored, it is not connected", async () => {
    const t = await makeStore();
    await connect(t);
    const command = (name: string) =>
      api(h, cookies.admin).post(`/api/v1/clients/${t.clientId}/stores/${t.storeId}/${name}`);
    expect((await command("archive")).status).toBe(200);
    const after = await written(t);
    expect(after.store[0]).toMatchObject({ status: "archived" });
    expect(after.connection[0]).toMatchObject({ access_token_enc: null, refresh_token_enc: null });
    expect(after.runs).toMatchObject([{ status: "failed", error_code: "STORE_DISCONNECTED" }]);
    expect((await command("restore")).status).toBe(200);
    expect(await refresh(t)).toMatchObject({ status: 409, body: { code: "STORE_NOT_CONNECTED" } });
  });

  describe("AC-12: Refresh products", () => {
    it("one at a time, by admins and supervisors, for a connected store", async () => {
      const t = await makeStore();
      expect(await refresh(t)).toMatchObject({
        status: 409,
        body: { code: "STORE_NOT_CONNECTED" },
      });
      await connect(t);
      expect(await refresh(t, cookies.supervisor)).toMatchObject({
        status: 409,
        body: { code: "SYNC_RUNNING" },
      });
      expect((await list(t)).lastRead).toMatchObject({ status: "running", finishedAt: null });
      await readProducts(t, [["A", "Tee"]]);
      expect((await list(t)).lastRead).toMatchObject({ status: "done", seen: 1 });
      const res = await refresh(t, cookies.supervisor);
      expect([res.status, res.body]).toEqual([202, {}]);
      expect(await lastAudit(t.storeId)).toMatchObject({
        action: "store.products_requested",
        actor_user_id: ids.supervisor,
      });
    });
  });

  describe("AC-13: matching", () => {
    it("lists what open orders wait for first, page by page, for a supervisor too", async () => {
      const t = await makeStore();
      await connect(t);
      const tag = `L${++n}`;
      await addSku(t, tag);
      await readProducts(t, [
        [null, "Apron"],
        [null, "Belt"],
        [tag, "Cap"],
        [null, "Dress"],
        [null, "Dress"],
      ]);
      await place(t, "4");
      await place(t, "4");
      await place(t, "3");
      const { items, nextCursor } = await list(t, "", cookies.supervisor);
      expect(items.map((m) => [m.title, m.neededByOrders, m.product])).toEqual([
        ["Dress", 2, null],
        ["Apron", 0, null],
        ["Belt", 0, null],
        ["Dress", 0, null],
      ]);
      expect(nextCursor).toBeNull();
      const everything = await list(t, "?state=all");
      expect(everything.items).toHaveLength(5);
      expect(everything.items.find((m) => m.title === "Cap")).toMatchObject({
        externalSku: tag,
        product: { sku: tag, status: "active" },
        matchedByHand: false,
      });
      const paged: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await list(
          t,
          `?state=all&limit=2${cursor === null ? "" : `&cursor=${cursor}`}`,
        );
        paged.push(...page.items.map((m) => m.id));
        cursor = page.nextCursor;
      } while (cursor !== null);
      expect(paged).toEqual(everything.items.map((m) => m.id));
    });

    it("matches and unmatches by hand, with who did it", async () => {
      const t = await makeStore();
      await connect(t);
      const [skuId, archived] = [await addSku(t, `M${++n}`), await addSku(t, `M${++n}`, true)];
      await readProducts(t, [[null, "Tee"]]);
      const order = await place(t, "1");
      const mappingId = (await list(t)).items[0]!.id;
      const res = await match(t, mappingId, skuId, cookies.supervisor);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(storeMappingSchema.parse(res.body)).toMatchObject({
        product: { id: skuId },
        matchedByHand: true,
      });
      expect(await lastAudit(mappingId)).toEqual({
        action: "sku_mapping.matched",
        actor_user_id: ids.supervisor,
        details: { storeId: t.storeId, skuId },
      });
      expect(await rows("select image_url from skus where id = $1", [skuId])).toEqual([
        { image_url: "https://img.test/1.png" },
      ]);
      const sent = await rows(
        "select payload from outbox where client_id = $1 and type = 'sku_mapping.matched'",
        [t.clientId],
      );
      expect(sent).toEqual([{ payload: { mappingId, storeId: t.storeId, skuId } }]);
      // What the job of that event does; then the unmatch leaves the order alone.
      await app.withScope(all(t.orgId), (tx) => matchOrderToStore(tx, order.id, mappingId));
      const line = () =>
        rows(
          `select l.sku_id, o.status, o.order_version from order_lines l
             join orders o on o.id = l.order_id where o.id = $1`,
          [order.id],
        );
      const given = await line();
      expect(given).toMatchObject([{ sku_id: skuId, status: "READY_TO_SHIP" }]);
      expect(await match(t, mappingId, archived)).toMatchObject({
        status: 409,
        body: { code: "SKU_NOT_ACTIVE" },
      });
      expect((await match(t, mappingId, null)).body).toMatchObject({
        product: null,
        matchedByHand: false,
      });
      expect(await line()).toEqual(given);
    });

    it("another client's product and another store's row are not found", async () => {
      const [t, sibling] = [await makeStore(), await makeStore()];
      await connect(t);
      await readProducts(t, [[null, "Tee"]]);
      const mappingId = (await list(t)).items[0]!.id;
      const theirs = await addSku({ ...t, clientId: a.c2.id }, `T${++n}`);
      const before = await written(t);
      expect(await match(t, mappingId, theirs)).toMatchObject({
        status: 404,
        body: { message: "Product not found" },
      });
      expect(await match(sibling, mappingId, null)).toMatchObject({
        status: 404,
        body: { message: "Store product not found" },
      });
      expect(await match({ ...t, clientId: a.c2.id }, mappingId, null)).toMatchObject({
        status: 404,
      });
      expect(await written(t)).toEqual(before);
    });
  });

  describe("AC-14: the store's open orders", () => {
    /** Connected, and its first reading of the products is over. */
    async function ready() {
      const t = await makeStore();
      await connect(t);
      await readProducts(t, []);
      return t;
    }

    it("starts a run, with who asked and the event for the job, and lists it", async () => {
      const t = await ready();
      const from = today(5);
      const res = await backfill(t, cookies.admin, { from });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const run = syncRunSchema.parse(res.body);
      expect(res.body).toEqual({
        id: run.id,
        kind: "backfill",
        status: "running",
        from,
        seen: 0,
        created: 0,
        alreadyThere: 0,
        skipped: 0,
        refused: 0,
        unreadable: 0,
        startedAt: run.startedAt,
        finishedAt: null,
        errorCode: null,
      });
      expect(await lastAudit(t.storeId)).toEqual({
        action: "store.backfill_requested",
        actor_user_id: ids.admin,
        details: { resumed: false },
      });
      expect(
        await rows(
          "select payload from outbox where client_id = $1 and type = 'store.backfill_requested' and payload->>'storeId' = $2",
          [t.clientId, t.storeId],
        ),
      ).toEqual([{ payload: { storeId: t.storeId, runId: run.id } }]);
      const { items } = syncRunsSchema.parse((await runs(t)).body);
      expect(items.map((item) => item.kind)).toEqual(["backfill", "products"]);
      expect(items[0]).toEqual(res.body);
      expect((await runs(t, cookies.admin, "?limit=1")).body.items).toEqual([res.body]);
    });

    it("shows the counts, and carries on from the same day after a failure", async () => {
      const t = await ready();
      const from = today(9);
      const first = (await backfill(t, cookies.admin, { from })).body;
      await rows(
        `update sync_runs set status = 'failed', error_code = 'STORE_NOT_ACTIVE', cursor = '41',
                seen = 6, created = 2, already_there = 1, skipped = 1, refused = 1,
                unreadable = 1, finished_at = now() where id = $1`,
        [first.id],
      );
      const listed = await runs(t);
      expect((listed.body.items as object[])[0]).toMatchObject({
        status: "failed",
        errorCode: "STORE_NOT_ACTIVE",
        seen: 6,
        created: 2,
        alreadyThere: 1,
        skipped: 1,
        refused: 1,
        unreadable: 1,
      });
      // Where it stopped is ours alone.
      expect(JSON.stringify(listed.body)).not.toMatch(/cursor|"41"/);
      const next = await backfill(t, cookies.admin, { from });
      expect(next.status).toBe(201);
      expect(await rows("select cursor from sync_runs where id = $1", [next.body.id])).toEqual([
        { cursor: "41" },
      ]);
      expect((await lastAudit(t.storeId))!.details).toEqual({ resumed: true });
    });

    it("a run without progress for 2 hours is shown as failed, and the next one starts", async () => {
      const t = await ready();
      const from = today(3);
      const add = (kind: string, day: string | null, cursor: string | null) =>
        rows(
          `insert into sync_runs (org_id, client_id, store_id, kind, from_date, cursor, updated_at)
           values ($1, $2, $3, $4, $5, $6, now() - interval '3 hours')`,
          [t.orgId, t.clientId, t.storeId, kind, day, cursor],
        );
      await add("products", null, null);
      expect((await list(t)).lastRead).toMatchObject({ status: "failed", errorCode: "RUN_LOST" });
      expect((await refresh(t)).status).toBe(202);
      await rows(
        "update sync_runs set status = 'done', finished_at = now() where store_id = $1 and status = 'running'",
        [t.storeId],
      );
      await add("backfill", from, "7");
      const lost = syncRunsSchema.parse((await runs(t)).body).items[0]!;
      expect(lost).toMatchObject({ kind: "backfill", status: "failed", errorCode: "RUN_LOST" });
      expect(lost.finishedAt).not.toBeNull();
      const next = await backfill(t, cookies.admin, { from });
      expect(next.status, JSON.stringify(next.body)).toBe(201);
      expect((await lastAudit(t.storeId))!.details).toEqual({ resumed: true });
    });

    it("refuses a second run, a store that is not connected and a day out of range", async () => {
      const t = await ready();
      const bad = [{}, { from: "yesterday" }, { from: "2026-02-31" }, { from: today(), all: true }];
      const before = await written(t);
      for (const body of bad) {
        expect((await backfill(t, cookies.admin, body)).status, JSON.stringify(body)).toBe(422);
      }
      expect(await backfill(t, cookies.admin, { from: today(61) })).toMatchObject({
        status: 422,
        body: { code: "FROM_TOO_OLD" },
      });
      expect(await backfill(t, cookies.admin, { from: today(-2) })).toMatchObject({
        status: 422,
        body: { code: "FROM_IN_FUTURE" },
      });
      expect((await runs(t, cookies.admin, "?limit=51")).status).toBe(422);
      expect(await written(t)).toEqual(before);

      const both = await Promise.all([backfill(t), backfill(t)]);
      expect(both.map((res) => res.status).sort()).toEqual([201, 409]);
      expect(both.find((res) => res.status === 409)!.body).toMatchObject({ code: "SYNC_RUNNING" });
      // One reading at a time, whatever it reads.
      expect(await refresh(t)).toMatchObject({ status: 409, body: { code: "SYNC_RUNNING" } });

      expect(await backfill(await makeStore())).toMatchObject({
        status: 409,
        body: { code: "STORE_NOT_CONNECTED" },
      });
    });
  });

  // Last on purpose: it reads what every test above logged.
  it("AC-8: no key, token, code, state or shop reached a log line", () => {
    const text = JSON.stringify(logged);
    expect(text).toContain("store.connected");
    expect(text).toContain("store.connect_refused");
    expect(text).toContain("store.backfill_requested");
    expect(text).not.toMatch(/shpss|key-\d|access-token|refresh-token|code-\d|myshopify|hmac/);
  });
});
