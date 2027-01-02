import { randomUUID } from "node:crypto";
import { createDataProtection, Database } from "@pns/db";
import { createTestOrder, testBaseUrl, testKey } from "@pns/db/testing";
import { type Role, ROLES } from "@pns/domain";
import {
  exceptionSchema,
  exceptionsSchema,
  RESOLVABLE_EXCEPTION_KINDS,
  storeSyncStatusSchema,
} from "@pns/shared";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  api,
  type Harness,
  invitePerson,
  makeAdmin,
  makeOrg,
  makeRoles,
  startHarness,
} from "../testing/harness";

// Integration (spec 0026 AC-13, AC-15, AC-17): "Sync orders" and "Needs attention" over HTTP, as
// every role, in and out of scope. Made up shops only.
const baseUrl = testBaseUrl();
type Org = Awaited<ReturnType<typeof makeOrg>>;
type Res = { status: number; body: Record<string, unknown> };

const SYNC = "/api/v1/stores/sync";
const EXCEPTIONS = "/api/v1/exceptions";

describe.skipIf(!baseUrl && !process.env.CI)("syncing stores by hand (spec 0026)", () => {
  const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
  let app: Database;
  let h: Harness;
  let a: Org;
  let b: Org;
  let pg: Client;
  let cookies: Record<Role, string>;
  let ids: Record<Role, string>;
  let unenrolledAdmin: string;
  let n = 0;

  const rows = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await pg.query<T>(text, params)).rows;

  beforeAll(async () => {
    // A run stays as it was asked for.
    vi.stubEnv("WORKER_IN_PROCESS", "false");
    h = await startHarness(baseUrl ?? "");
    a = await makeOrg(h, "syn-a");
    b = await makeOrg(h, "syn-b");
    app = new Database({ connectionString: h.tdb.appUrl, poolMax: 1, applicationName: "t" });
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    await rows("update clients set status = 'active', shipping_only = true");
    ({ cookies, ids } = await makeRoles(h, await makeAdmin(h, a.org.id, "admin@syn-a.test"), {
      supervisor: { warehouseIds: [a.w1.id] },
      operator: { warehouseIds: [a.w1.id] },
      client_admin: { clientIds: [a.c1.id] },
      client_viewer: { clientIds: [a.c1.id] },
    }));
    unenrolledAdmin = (await invitePerson(h, cookies.admin, { role: "admin" })).cookie;
  }, 180_000);

  // Every test says which stores there are.
  beforeEach(async () => {
    await rows(
      "update stores set status = 'archived', archived_at = now() where channel = 'shopify'",
    );
    await rows("delete from exceptions");
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await pg?.end();
    await app?.close();
    await h?.close();
  });

  interface Store {
    orgId: string;
    clientId: string;
    storeId: string;
    name: string;
  }
  /** A store with a token, as far as the database can tell, or one without (`connected: false`). */
  async function makeStore(
    org = a,
    client = org.c1,
    { status = "active", connected = true, synced = null as string | null } = {},
  ): Promise<Store> {
    const name = `Shop ${String(++n).padStart(3, "0")}`;
    const [row] = await rows<{ id: string }>(
      `insert into stores (org_id, client_id, channel, name, shop_domain, status, last_synced_at)
       values ($1, $2, 'shopify', $3, $4, $5, $6) returning id`,
      [org.org.id, client.id, name, `syn-${n}.myshopify.com`, status, synced],
    );
    const storeId = row!.id;
    await rows(
      `insert into store_connections (store_id, org_id, client_id, app_client_id, app_secret_enc,
         access_token_enc, access_token_expires_at, refresh_token_enc, refresh_token_expires_at,
         connected_at)
       select $1, $2, $3, 'key', 'x', t.token, t.ends, t.token, t.ends, t.ends
         from (select case when $4 then 'x' end as token, case when $4 then now() end as ends) t`,
      [storeId, org.org.id, client.id, connected],
    );
    return { orgId: org.org.id, clientId: client.id, storeId, name };
  }
  const sync = (body: object = {}, cookie = cookies.admin) =>
    api(h, cookie).post(SYNC, body) as unknown as Promise<Res>;
  const status = async (query = "", cookie = cookies.admin) => {
    const res = await api(h, cookie).get(`${SYNC}${query}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return storeSyncStatusSchema.parse(res.body);
  };
  const answer = ({ storeId, clientId, name }: Store, result: string) => ({
    storeId,
    clientId,
    name,
    result,
  });
  const runsOf = (t: Store) =>
    rows("select kind, status, started_by from sync_runs where store_id = $1 order by started_at", [
      t.storeId,
    ]);
  const end = (t: Store) =>
    rows("update sync_runs set status = 'done', finished_at = now() where store_id = $1", [
      t.storeId,
    ]);
  const aged = (t: Store) =>
    rows(
      "update store_connections set last_poll_at = now() - interval '61 seconds' where store_id = $1",
      [t.storeId],
    );

  /** One exception, seen `ago` minutes ago. */
  async function report(
    t: Store,
    { kind = "order_unreadable", ref = "77", ago = 1, orderId = null as string | null } = {},
  ) {
    const [row] = await rows<{ id: string }>(
      `insert into exceptions (org_id, client_id, store_id, kind, source_ref, details, order_id,
                               first_seen_at, last_seen_at, times_seen)
       values ($1, $2, $3, $4, $5, '{"errorCode":"BAD_INPUT"}', $6, now() - interval '1 day',
               now() - $7 * interval '1 minute', 3) returning id`,
      [t.orgId, t.clientId, t.storeId, kind, ref, orderId, ago],
    );
    return row!.id;
  }
  const list = async (query = "", cookie = cookies.admin) => {
    const res = await api(h, cookie).get(`${EXCEPTIONS}${query}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return exceptionsSchema.parse(res.body);
  };
  const idsOf = async (cookie = cookies.admin) => (await list("", cookie)).items.map((i) => i.id);
  const resolve = (id: string, cookie = cookies.admin, body: object = {}) =>
    api(h, cookie).post(`${EXCEPTIONS}/${id}/resolve`, body) as unknown as Promise<Res>;
  const writtenAbout = async (t: Store) => ({
    runs: await runsOf(t),
    exceptions: await rows("select * from exceptions where store_id = $1 order by id", [t.storeId]),
    audit: await rows("select id from audit_log where client_id = $1 order by id", [t.clientId]),
    events: await rows("select id from outbox where client_id = $1 order by id", [t.clientId]),
  });

  describe("AC-17: who may do it", () => {
    it("admins and supervisors; signed out is 401, every other role 403", async () => {
      const t = await makeStore();
      const id = await report(t);
      const calls: [string, (cookie: string) => Promise<Res>][] = [
        ["sync", (c) => sync({}, c)],
        ["status", (c) => api(h, c).get(SYNC)],
        ["list", (c) => api(h, c).get(EXCEPTIONS)],
        ["resolve", (c) => resolve(id, c)],
      ];
      const before = await writtenAbout(t);
      for (const [name, call] of calls) {
        expect((await call("")).status, name).toBe(401);
        expect((await call(unenrolledAdmin)).status, name).toBe(403);
        for (const role of ROLES) {
          if (role === "admin" || role === "supervisor") continue;
          expect((await call(cookies[role])).status, `${name} ${role}`).toBe(403);
        }
      }
      expect(await writtenAbout(t)).toEqual(before);
      for (const role of ["admin", "supervisor"] as const) {
        for (const [name, call] of calls) {
          expect((await call(cookies[role])).status, `${name} ${role}`).toBe(200);
        }
      }
    });

    it("another org's, and what is outside a supervisor's clients, does not exist", async () => {
      const [own, far, foreign] = [await makeStore(), await makeStore(a, a.c2), await makeStore(b)];
      const [ownId, farId, foreignId] = [
        await report(own),
        await report(far),
        await report(foreign),
      ];
      const before = [await writtenAbout(far), await writtenAbout(foreign)];

      for (const [t, id, cookie] of [
        [foreign, foreignId, cookies.admin],
        [far, farId, cookies.supervisor],
      ] as const) {
        expect(await sync({ clientId: t.clientId }, cookie)).toMatchObject({
          status: 404,
          body: { code: "NOT_FOUND", message: "Client not found" },
        });
        expect(await sync({ storeId: t.storeId }, cookie)).toMatchObject({
          status: 404,
          body: { code: "NOT_FOUND", message: "Store not found" },
        });
        expect(await sync({ clientId: own.clientId, storeId: t.storeId }, cookie)).toMatchObject({
          status: 404,
        });
        expect(await status(`?clientId=${t.clientId}`, cookie)).toMatchObject({
          connectedStores: 0,
        });
        expect((await resolve(id, cookie)).status).toBe(404);
      }
      expect((await resolve(randomUUID())).status).toBe(404);
      expect(await idsOf(cookies.supervisor)).toEqual([ownId]);
      expect((await idsOf()).sort()).toEqual([ownId, farId].sort());
      expect(await status("", cookies.supervisor)).toMatchObject({ connectedStores: 1 });
      expect(await status()).toMatchObject({ connectedStores: 2 });
      // "All" is all of the supervisor's own clients.
      expect((await sync({}, cookies.supervisor)).body).toEqual({
        stores: [answer(own, "started")],
      });
      expect([await writtenAbout(far), await writtenAbout(foreign)]).toEqual(before);
    });

    it("refuses an unknown field and a wrong id", async () => {
      const t = await makeStore();
      const id = await report(t);
      expect((await sync({ orgId: b.org.id })).status).toBe(422);
      expect((await sync({ storeId: "x" })).status).toBe(422);
      expect((await api(h, cookies.admin).get(`${SYNC}?clientId=x`)).status).toBe(422);
      expect((await resolve("x")).status).toBe(400);
      expect((await resolve(id, cookies.admin, { note: "x" })).status).toBe(422);
      expect((await api(h, cookies.admin).get(`${EXCEPTIONS}?limit=101`)).status).toBe(422);
      expect((await api(h, cookies.admin).get(`${EXCEPTIONS}?cursor=x`)).status).toBe(422);
      expect(await runsOf(t)).toEqual([]);
    });
  });

  describe("AC-13: Sync orders", () => {
    it("starts a run per connected store in scope, with who asked and the event", async () => {
      const [one, two] = [await makeStore(), await makeStore(a, a.c2)];
      await makeStore(a, a.c1, { status: "paused" });
      await makeStore(a, a.c1, { status: "disconnected", connected: false });
      const res = await sync();
      expect(res).toMatchObject({ status: 200 });
      expect(res.body).toEqual({ stores: [answer(one, "started"), answer(two, "started")] });
      expect(await runsOf(one)).toEqual([
        { kind: "manual", status: "running", started_by: ids.admin },
      ]);
      expect(
        await rows("select action, actor_user_id, details from audit_log where target_id = $1", [
          one.storeId,
        ]),
      ).toEqual([{ action: "store.sync_requested", actor_user_id: ids.admin, details: {} }]);
      expect(
        await rows("select type, payload from outbox where payload->>'storeId' = $1", [
          one.storeId,
        ]),
      ).toEqual([
        {
          type: "store.sync_requested",
          payload: { storeId: one.storeId, runId: expect.any(String) as string, kind: "manual" },
        },
      ]);
    });

    it("only the picked client or store; one that is not connected gives an empty list", async () => {
      const [one, two] = [await makeStore(), await makeStore()];
      const far = await makeStore(a, a.c2);
      const paused = await makeStore(a, a.c1, { status: "paused" });
      expect((await sync({ storeId: one.storeId })).body).toEqual({
        stores: [answer(one, "started")],
      });
      expect((await sync({ storeId: paused.storeId })).body).toEqual({ stores: [] });
      expect(await runsOf(paused)).toEqual([]);
      expect((await sync({ clientId: a.c1.id })).body).toEqual({
        stores: [answer(one, "busy"), answer(two, "started")],
      });
      expect(await runsOf(far)).toEqual([]);
    });

    it("leaves out a store that is read now or was asked in the last minute, and says so", async () => {
      const t = await makeStore();
      const result = async (cookie?: string) =>
        ((await sync({}, cookie)).body.stores as { result: string }[])[0]!.result;
      const both = await Promise.all([result(), result(cookies.supervisor)]);
      expect(both.sort()).toEqual(["busy", "started"]);
      expect(await result()).toBe("busy");
      await end(t);
      expect(await result()).toBe("recently_synced");
      expect(await runsOf(t)).toHaveLength(1);
      await aged(t);
      expect(await result(cookies.supervisor)).toBe("started");
      expect(await runsOf(t)).toHaveLength(2);
    });

    it("says how many stores are connected and which sync is the oldest", async () => {
      expect(await status()).toEqual({ connectedStores: 0, neverSynced: 0, lastSyncedAt: null });
      const old = "2026-12-01T10:00:00.000Z";
      await makeStore(a, a.c1, { synced: old });
      await makeStore(a, a.c1, { synced: "2026-12-02T10:00:00Z" });
      await makeStore(a, a.c1, { status: "paused", synced: "2026-11-01T10:00:00Z" });
      expect(await status()).toEqual({ connectedStores: 2, neverSynced: 0, lastSyncedAt: old });
      await makeStore(a, a.c2);
      expect(await status()).toEqual({ connectedStores: 3, neverSynced: 1, lastSyncedAt: old });
      expect(await status(`?clientId=${a.c2.id}`)).toEqual({
        connectedStores: 1,
        neverSynced: 1,
        lastSyncedAt: null,
      });
    });
  });

  it("AC-13: an archived client's store is not asked and not counted, as in the poll", async () => {
    const t = await makeStore(a, a.c2, { synced: "2026-01-01T10:00:00Z" });
    await rows("update clients set status = 'archived', archived_at = now() where id = $1", [
      a.c2.id,
    ]);
    try {
      expect(await status()).toEqual({ connectedStores: 0, neverSynced: 0, lastSyncedAt: null });
      expect((await sync()).body).toEqual({ stores: [] });
      expect((await sync({ storeId: t.storeId })).body).toEqual({ stores: [] });
      expect(await runsOf(t)).toEqual([]);
    } finally {
      await rows("update clients set status = 'active', archived_at = null where id = $1", [
        a.c2.id,
      ]);
    }
  });

  describe("AC-15: Needs attention", () => {
    it("lists the open ones, last seen first, with the store, the client and our order", async () => {
      const synced = "2026-12-30T08:00:00.000Z";
      const t = await makeStore(a, a.c1, { synced });
      const order = await app.withScope({ orgId: a.org.id, clientIds: "all", userId: null }, (tx) =>
        createTestOrder(tx, dp, {
          storeId: t.storeId,
          order: { source: "shopify", sourceId: "9", number: "#9", channelPaid: true },
        }),
      );
      const older = await report(t, { kind: "store_sync_failed", ref: "sync", ago: 30 });
      const newer = await report(t, {
        kind: "items_changed_in_store",
        ref: "9",
        orderId: order.id,
      });
      const { items, nextCursor } = await list();
      expect(nextCursor).toBeNull();
      expect(items.map((i) => i.id)).toEqual([newer, older]);
      expect(items[0]).toEqual({
        id: newer,
        kind: "items_changed_in_store",
        errorCode: "BAD_INPUT",
        sourceRef: "9",
        client: { id: a.c1.id, name: a.c1.name },
        store: { id: t.storeId, name: t.name, lastSyncedAt: synced },
        order: { id: order.id, number: order.number },
        firstSeenAt: expect.any(String) as string,
        lastSeenAt: expect.any(String) as string,
        timesSeen: 3,
        resolvable: true,
        resolvedAt: null,
      });
      expect(items[1]).toMatchObject({ order: null, resolvable: false });
    });

    it("pages without skipping or repeating", async () => {
      const t = await makeStore();
      const made: string[] = [];
      for (let i = 0; i < 5; i++) made.push(await report(t, { ref: String(i), ago: i + 1 }));
      const seen: string[] = [];
      let cursor: string | null = "";
      while (cursor !== null) {
        const page = await list(`?limit=2${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
        seen.push(...page.items.map((i) => i.id));
        cursor = page.nextCursor;
      }
      expect(seen).toEqual(made);
    });

    it("a person marks it as done once; what the store ends itself is refused", async () => {
      const t = await makeStore();
      for (const kind of RESOLVABLE_EXCEPTION_KINDS) {
        const id = await report(t, { kind });
        const first = exceptionSchema.parse((await resolve(id, cookies.supervisor)).body);
        expect(first).toMatchObject({ id, kind });
        expect(first.resolvedAt).not.toBeNull();
        // Again, also by someone else: the same answer, and no second audit row.
        expect((await resolve(id)).body).toEqual(first);
        expect(
          await rows("select action, actor_user_id, details from audit_log where target_id = $1", [
            id,
          ]),
        ).toEqual([
          {
            action: "exception.resolved",
            actor_user_id: ids.supervisor,
            details: { kind, storeId: t.storeId },
          },
        ]);
      }
      expect(await idsOf()).toEqual([]);
      for (const kind of ["store_sync_failed", "store_disconnected"]) {
        const id = await report(t, { kind });
        expect(await resolve(id)).toMatchObject({ status: 409, body: { code: "RESOLVES_ITSELF" } });
        expect(await idsOf()).toContain(id);
      }
    });

    it("once the store is archived or disconnected, every kind can be marked as done (M6)", async () => {
      for (const status of ["archived", "disconnected"]) {
        const t = await makeStore();
        const id = await report(t, { kind: "store_sync_failed" });
        await rows(
          "update stores set status = $1, archived_at = case when $1 = 'archived' then now() end where id = $2",
          [status, t.storeId],
        );
        const item = (await list()).items.find((i) => i.id === id);
        expect(item, status).toMatchObject({ resolvable: true });
        const done = await resolve(id);
        expect(done.status, JSON.stringify(done.body)).toBe(200);
        expect(await idsOf()).not.toContain(id);
      }
    });
  });
});
