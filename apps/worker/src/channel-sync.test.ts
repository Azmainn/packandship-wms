import { randomUUID } from "node:crypto";
import {
  acceptReturn,
  connectStore,
  createDataProtection,
  Database,
  MigratorDatabase,
  receiveWebhook,
  saveStoreKeys,
  schema as s,
  startSyncRun,
  type StoreRef,
  type Tx,
} from "@pns/db";
import { createTestDatabase, testBaseUrl, testKey } from "@pns/db/testing";
import { ConnectorError, type StoreOrder } from "@pns/integrations-shopify";
import { FakeShopify } from "@pns/integrations-shopify/fake";
import { events, jobs } from "@pns/shared";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { webhookAddress } from "./channel-connection";
import { purgePayloads } from "./channel-purge";
import { pollStores, syncStore } from "./channel-sync";
import { processWebhook } from "./channel-webhook";
import { queueDefinitions, scheduleDefinitions } from "./queues";
import { setupQueues } from "./setup";
import { startWorker } from "./worker";

// Integration (spec 0026 AC-3, AC-4, AC-9 to AC-12, AC-14, AC-16): the jobs behind a store's
// messages, the poll and the purge, against a made up store. Skipped locally without a database
// URL, never in CI.
const baseUrl = testBaseUrl();
const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
const MINUTE = 60_000;
const DAY = 86_400_000;
const ADDRESS = "https://wms.example.com/api/hooks/shopify";

it("a message is tried five times more with growing pauses, and the stores every 15 minutes", () => {
  const optionsOf = (name: string) => queueDefinitions.find((q) => q.name === name)?.options;
  expect(optionsOf(jobs.channelsProcessWebhook.name)).toMatchObject({
    retryLimit: 5,
    retryBackoff: true,
  });
  // Together less than the 15 minutes to the next round.
  expect(optionsOf(jobs.channelsSyncStore.name)).toMatchObject({ retryLimit: 3, retryDelay: 30 });
  expect(scheduleDefinitions).toContainEqual({
    name: jobs.channelsPollStores.name,
    cron: "*/15 * * * *",
  });
  expect(scheduleDefinitions).toContainEqual({
    name: jobs.channelsPurgePayloads.name,
    cron: "7 9 * * *",
  });
});

it("AC-11: our route is named only on an https address", () => {
  expect(webhookAddress("https://wms.example.com")).toBe(ADDRESS);
  expect(webhookAddress("https://wms.example.com/")).toBe(ADDRESS);
  expect(webhookAddress("http://localhost:3000")).toBeUndefined();
});

describe.skipIf(!baseUrl && !process.env.CI)("a store's messages and the poll (spec 0026)", () => {
  let tdb: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: MigratorDatabase;
  let app: Database;
  let pg: Client;
  let shopify: FakeShopify;
  let logs: { message: string; meta: Record<string, unknown> | undefined }[] = [];
  const say = (message: string, meta?: Record<string, unknown>) =>
    void logs.push({ message, meta });
  const logger = { info: say, error: say };
  const context = (webhookAddress?: string) => ({
    db: app,
    protection: dp,
    connector: shopify,
    webhookAddress,
  });

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    await setupQueues(tdb.url);
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 2, applicationName: "t" });
    app = new Database({ connectionString: tdb.appUrl, poolMax: 6, applicationName: "t" });
    pg = new Client({ connectionString: tdb.url });
    await pg.connect();
  }, 30_000);
  beforeEach(() => {
    logs = [];
    shopify = new FakeShopify();
  });
  // Rule 12: no key, token, shop, person or product name in what a job logs.
  afterEach(() => {
    expect(JSON.stringify(logs)).not.toMatch(
      /token-|app-secret|myshopify|Secret|Jane|Austin|orders\/|uninstalled/,
    );
  });
  afterAll(async () => {
    await pg?.end();
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  /** An org with one shipping only client, a product `A` and a store connected to the fake. */
  async function makeStore(tokens: { refreshMs?: number } = {}) {
    const made = await owner.transaction(async (tx) => {
      const [org] = await tx
        .insert(s.organizations)
        .values({ slug: `w-${randomUUID()}`, name: "O" })
        .returning();
      const orgId = org!.id;
      const [wh] = await tx
        .insert(s.warehouses)
        .values({ orgId, code: "W1", name: "W1" })
        .returning();
      const [user] = await tx
        .insert(s.users)
        .values({ orgId, email: `${randomUUID()}@a.test`, name: "U", role: "admin" })
        .returning();
      const [client] = await tx
        .insert(s.clients)
        .values({
          orgId,
          warehouseId: wh!.id,
          code: "C1",
          name: "C1",
          status: "active",
          shippingOnly: true,
        })
        .returning();
      const clientId = client!.id;
      const shopDomain = `shop-${randomUUID().slice(0, 8)}.myshopify.com`;
      const [store] = await tx
        .insert(s.stores)
        .values({
          orgId,
          clientId,
          channel: "shopify",
          name: "Shop",
          shopDomain,
          status: "disconnected",
        })
        .returning();
      const [sku] = await tx
        .insert(s.skus)
        .values({ orgId, clientId, sku: "A", name: "Secret name" })
        .returning();
      const ref: StoreRef = { orgId, clientId, storeId: store!.id };
      return { ref, userId: user!.id, skuId: sku!.id, shopDomain };
    });
    const { ref, userId, shopDomain } = made;
    const shop = shopify.addShop(shopDomain, {
      ...(tokens.refreshMs !== undefined && { refreshTokenMs: tokens.refreshMs }),
    });
    const as = <T>(fn: (tx: Tx) => Promise<T>) =>
      app.withScope({ orgId: ref.orgId, clientIds: "all", userId }, fn);
    const connect = async () => {
      const keys = { appClientId: shop.appClientId, appSecret: shop.appSecret };
      const { state } = await as((tx) => saveStoreKeys(tx, dp, ref, { userId, ...keys }));
      const accepted = await as((tx) =>
        acceptReturn(tx, dp, { userId, state, shopDomain, isSigned: () => true }),
      );
      shop.codes.add("code");
      const pair = await shopify.exchangeCode({ shopDomain, ...keys, code: "code" });
      await as((tx) =>
        connectStore(tx, dp, accepted, { userId, tokens: pair, apiVersion: "fake" }),
      );
    };
    await connect();
    return { ...made, shop, as, connect };
  }
  type Store = Awaited<ReturnType<typeof makeStore>>;

  const one = async <T extends Record<string, unknown>>(text: string, params: unknown[]) =>
    (await pg.query<T>(text, params)).rows[0]!;
  /** A change so long ago, in whole seconds as Shopify writes them. */
  const ago = (ms: number) => new Date(Math.floor((Date.now() - ms) / 1000) * 1000);
  const storeOrder = (n: number, over: Partial<StoreOrder> = {}): StoreOrder => ({
    id: String(n),
    number: `#${1000 + n}`,
    placedAt: ago(DAY),
    updatedAt: ago(30 * MINUTE - n * 1000),
    cancelled: false,
    paid: true,
    paymentStatus: "PAID",
    held: false,
    service: "Ground",
    tags: [],
    note: null,
    shipTo: {
      name: "Jane Smith",
      company: null,
      address1: "1 Main St",
      address2: null,
      city: "Austin",
      region: "TX",
      postalCode: "78701",
      country: "US",
      phone: null,
    },
    lines: [{ id: `line-${n}`, title: "Secret tee", quantity: 2, sku: "A", variantId: "1" }],
    ...over,
  });
  /** As if the store was connected an hour ago, so the changes above are after it. */
  const connectedLongAgo = (t: Store) =>
    pg.query(
      "update store_connections set connected_at = now() - interval '1 hour' where store_id = $1",
      [t.ref.storeId],
    );
  const numbersOf = async (t: Store) =>
    (
      await pg.query<{ number: string }>(
        "select number from orders where store_id = $1 order by source_id::bigint",
        [t.ref.storeId],
      )
    ).rows.map((row) => row.number);
  const exceptionsOf = async (t: Store) =>
    (
      await pg.query<Record<string, unknown>>(
        `select kind, source_ref as ref, details->>'errorCode' as code, times_seen as times,
                resolved_at is null as open
           from exceptions where store_id = $1 order by kind, source_ref`,
        [t.ref.storeId],
      )
    ).rows;
  /** The newest event of a type as the relay hands it to the queue. */
  const delivered = async (t: Store, type: "webhook.received" | "store.sync_requested") => ({
    queue: events[type].routes[0],
    ...(await one(
      `select id as "eventId", type, org_id as "orgId", client_id as "clientId", payload
         from outbox where org_id = $1 and type = $2 order by created_at desc limit 1`,
      [t.ref.orgId, type],
    )),
  });

  describe("AC-3, AC-4, AC-9: a message", () => {
    /** A message of the store in the inbox; answers with one try of its job and its row. */
    async function arrives(
      t: Store,
      topic: string,
      payload: string,
      over: { triggeredAt?: Date | null } = {},
    ) {
      const webhookId = randomUUID();
      const message = { eventId: null, triggeredAt: new Date(), apiVersion: "2026-10", ...over };
      await t.as((tx) => receiveWebhook(tx, dp, t.ref, { ...message, webhookId, topic, payload }));
      const event = await delivered(t, "webhook.received");
      return {
        webhookId,
        run: (lastTry = false) => processWebhook(context(), event, logger, { lastTry }),
        row: () =>
          one(
            `select status, attempts, last_error_code as code from webhook_inbox
              where webhook_id = $1`,
            [webhookId],
          ),
      };
    }

    it.each(["orders/create", "orders/updated", "orders/paid", "orders/cancelled"])(
      "%s reads the order fresh, whatever the message says of it",
      async (topic) => {
        const t = await makeStore();
        t.shop.orders = [storeOrder(1)];
        const { run, row } = await arrives(t, topic, '{"id":1,"name":"#made-up","total":5}');
        await run();
        expect(await row()).toEqual({ status: "done", attempts: 1, code: null });
        expect(await numbersOf(t)).toEqual(["#1001"]);
        expect(t.shop.calls.order).toBe(1);
        // The same job again asks nobody.
        await run();
        expect(t.shop.calls.order).toBe(1);
        expect(await row()).toMatchObject({ attempts: 1 });
      },
    );

    it("orders/edited names its order inside the edit", async () => {
      const t = await makeStore();
      t.shop.orders = [storeOrder(1)];
      const { run, row } = await arrives(
        t,
        "orders/edited",
        '{"order_edit":{"id":9,"order_id":1}}',
      );
      await run();
      expect(await row()).toMatchObject({ status: "done" });
      expect(await numbersOf(t)).toEqual(["#1001"]);
    });

    it("messages that come late and in any order leave the newest state", async () => {
      const t = await makeStore();
      const order = storeOrder(1, { paid: false, paymentStatus: "PENDING" });
      t.shop.orders = [order];
      const created = await arrives(t, "orders/create", '{"id":1}');
      const paid = await arrives(t, "orders/paid", '{"id":1}');
      Object.assign(order, { paid: true, paymentStatus: "PAID", updatedAt: ago(MINUTE) });
      await paid.run();
      await created.run();
      expect(
        await one("select channel_paid as paid from orders where store_id = $1", [t.ref.storeId]),
      ).toEqual({ paid: true });
      expect(await numbersOf(t)).toHaveLength(1);
    });

    it("another topic, an order that is gone and bad input are skipped", async () => {
      const t = await makeStore();
      t.shop.orders = [
        storeOrder(2, { lines: [{ ...storeOrder(2).lines[0]!, quantity: 1_000_000_000 }] }),
      ];
      const other = await arrives(t, "products/update", '{"id":1}');
      const gone = await arrives(t, "orders/updated", '{"id":1}');
      const bad = await arrives(t, "orders/updated", '{"id":2}');
      const nameless = await arrives(t, "orders/updated", "{}");
      for (const { run, row } of [other, gone, bad, nameless]) {
        await run();
        expect(await row()).toMatchObject({ status: "skipped", code: null });
      }
      expect(t.shop.calls.order).toBe(2);
      expect(await numbersOf(t)).toEqual([]);
      const refs = [
        { ref: "2", code: "BAD_INPUT" },
        { ref: nameless.webhookId, code: "BAD_INPUT" },
      ];
      expect(await exceptionsOf(t)).toEqual(
        refs.map((x) => ({ kind: "order_unreadable", times: 1, open: true, ...x })),
      );
      // The order reads again: nobody has to look at it.
      t.shop.orders = [storeOrder(2)];
      await (await arrives(t, "orders/updated", '{"id":2}')).run();
      expect((await exceptionsOf(t)).map((e) => (e as { open: boolean }).open)).toEqual([
        false,
        true,
      ]);
    });

    it.each(["paused", "disconnected"])("a %s store is not asked", async (status) => {
      const t = await makeStore();
      t.shop.orders = [storeOrder(1)];
      await pg.query("update stores set status = $2 where id = $1", [t.ref.storeId, status]);
      for (const topic of ["orders/create", "app/uninstalled"]) {
        const { run, row } = await arrives(t, topic, '{"id":1}');
        await run();
        expect(await row()).toMatchObject({ status: "skipped" });
      }
      expect(t.shop.calls.order).toBe(0);
      expect(await exceptionsOf(t)).toEqual([]);
      expect(await one("select status from stores where id = $1", [t.ref.storeId])).toEqual({
        status,
      });
    });

    it("app/uninstalled disconnects the store, one from before the last connect does not", async () => {
      const t = await makeStore();
      const state = () =>
        one(
          `select s.status, c.access_token_enc is null as wiped from stores s
             join store_connections c on c.store_id = s.id where s.id = $1`,
          [t.ref.storeId],
        );
      const body = JSON.stringify({ id: 7, myshopify_domain: t.shopDomain });
      const old = await arrives(t, "app/uninstalled", body, { triggeredAt: ago(DAY) });
      await old.run();
      expect(await old.row()).toMatchObject({ status: "skipped" });
      expect(await state()).toEqual({ status: "active", wiped: false });
      const now = await arrives(t, "app/uninstalled", body);
      await now.run();
      expect(await now.row()).toMatchObject({ status: "done" });
      expect(await state()).toEqual({ status: "disconnected", wiped: true });
      expect(await exceptionsOf(t)).toMatchObject([
        { kind: "store_disconnected", code: "APP_UNINSTALLED", open: true },
      ]);
    });

    it("a message sent again under the topic app/uninstalled disconnects nothing", async () => {
      const t = await makeStore();
      // The signature is of the payload alone, so the topic may be another one than the store sent.
      const others = ['{"id":1,"name":"#1001"}', '{"myshopify_domain":"other.myshopify.com"}', "{"];
      const refs: string[] = [];
      for (const payload of others) {
        const { webhookId, run, row } = await arrives(t, "app/uninstalled", payload);
        await run();
        expect(await row()).toEqual({ status: "skipped", attempts: 1, code: null });
        refs.push(webhookId);
      }
      expect(
        await one(
          `select s.status, c.access_token_enc is null as wiped from stores s
             join store_connections c on c.store_id = s.id where s.id = $1`,
          [t.ref.storeId],
        ),
      ).toEqual({ status: "active", wiped: false });
      expect(await exceptionsOf(t)).toEqual(
        refs.sort().map((ref) => ({
          kind: "order_unreadable",
          ref,
          code: "BAD_INPUT",
          times: 1,
          open: true,
        })),
      );
    });

    it("a message that can't be opened is tried again, and the last try gives up", async () => {
      const t = await makeStore();
      const { webhookId, run, row } = await arrives(t, "orders/create", '{"id":1}');
      await pg.query("update webhook_inbox set payload_enc = 'v1:k9:x' where webhook_id = $1", [
        webhookId,
      ]);
      await expect(run()).rejects.toThrow();
      expect(await row()).toEqual({ status: "failed", attempts: 1, code: "INTERNAL" });
      expect(await exceptionsOf(t)).toEqual([]);
      await expect(run(true)).rejects.toThrow();
      expect(await row()).toEqual({ status: "dead", attempts: 2, code: "INTERNAL" });
      const { id } = await one<{ id: string }>(
        "select id from webhook_inbox where webhook_id = $1",
        [webhookId],
      );
      expect(await exceptionsOf(t)).toEqual([
        { kind: "webhook_dead", ref: id, code: "INTERNAL", times: 1, open: true },
      ]);
    });

    it("a store that does not answer is asked again, and the last try gives up", async () => {
      const t = await makeStore();
      t.shop.orders = [storeOrder(1)];
      const { run, row } = await arrives(t, "orders/create", '{"id":1}');
      for (let n = 1; n <= 5; n++) {
        t.shop.failNext = "UNAVAILABLE";
        await expect(run()).rejects.toMatchObject({ code: "UNAVAILABLE" });
        expect(await row()).toEqual({ status: "failed", attempts: n, code: "UNAVAILABLE" });
      }
      expect(await exceptionsOf(t)).toEqual([]);
      t.shop.failNext = "UNAVAILABLE";
      await expect(run(true)).rejects.toMatchObject({ code: "UNAVAILABLE" });
      expect(await row()).toEqual({ status: "dead", attempts: 6, code: "UNAVAILABLE" });
      expect(await exceptionsOf(t)).toEqual([
        { kind: "webhook_dead", ref: "1", code: "UNAVAILABLE", times: 1, open: true },
      ]);
      // A failure that a later try gets over is none.
      const next = await arrives(t, "orders/create", '{"id":1}');
      t.shop.failNext = "UNAVAILABLE";
      await expect(next.run()).rejects.toThrow();
      await next.run();
      expect(await next.row()).toEqual({ status: "done", attempts: 2, code: null });
    });

    it.each(["BLOCKED", "ACCESS_MISSING", "BAD_ANSWER"] as const)(
      "%s will not change: given up at once, one row per order",
      async (code) => {
        const t = await makeStore();
        for (let i = 0; i < 2; i++) {
          const { run, row } = await arrives(t, "orders/updated", '{"id":1}');
          t.shop.failNext = code;
          await run();
          expect(await row()).toEqual({ status: "dead", attempts: 1, code });
        }
        expect(await exceptionsOf(t)).toEqual([
          { kind: "webhook_dead", ref: "1", code, times: 2, open: true },
        ]);
        expect(await one("select status from stores where id = $1", [t.ref.storeId])).toEqual({
          status: "active",
        });
      },
    );
  });

  describe("AC-10, AC-12, AC-14: the poll", () => {
    /** Starts a run; answers with one try of its job. */
    async function ask(t: Store, kind: "poll" | "manual" = "poll") {
      const { id: runId } = await t.as((tx) =>
        startSyncRun(tx, t.ref, { kind, startedBy: kind === "manual" ? t.userId : null }),
      );
      const event = await delivered(t, "store.sync_requested");
      return {
        runId,
        run: (
          lastTry = false,
          { address, signal }: { address?: string; signal?: AbortSignal } = {},
        ) => syncStore(context(address), event, logger, { lastTry, signal }),
      };
    }
    const runOf = (runId: string) =>
      one(
        `select status, seen, created, already_there as "there", skipped, refused, unreadable,
                error_code as code from sync_runs where id = $1`,
        [runId],
      );
    const placeOf = async (t: Store) =>
      (
        await one<{ at: Date | null }>(
          "select synced_through as at from store_connections where store_id = $1",
          [t.ref.storeId],
        )
      ).at;
    const syncedAt = async (t: Store) =>
      (
        await one<{ at: Date | null }>("select last_synced_at as at from stores where id = $1", [
          t.ref.storeId,
        ])
      ).at;
    const NONE = { there: 0, skipped: 0, refused: 0, unreadable: 0, code: null };

    it("brings in what no message told, every page of it, and then only what is newer", async () => {
      shopify.pageSize = 2;
      const t = await makeStore();
      await connectedLongAgo(t);
      t.shop.orders = [
        storeOrder(5),
        storeOrder(1),
        storeOrder(3, { cancelled: true }),
        storeOrder(4),
        storeOrder(2),
        // From before the store was connected, and not changed since.
        storeOrder(6, { updatedAt: ago(2 * DAY) }),
      ];
      const first = await ask(t);
      await first.run();
      expect(await numbersOf(t)).toEqual(["#1001", "#1002", "#1004", "#1005"]);
      expect(t.shop.calls).toMatchObject({ changed: 3, order: 0, subscriptions: 0 });
      expect(await runOf(first.runId)).toEqual({
        ...NONE,
        status: "done",
        seen: 5,
        created: 4,
        skipped: 1,
      });
      expect(await placeOf(t)).toEqual(t.shop.orders[0]!.updatedAt);
      expect(await syncedAt(t)).not.toBeNull();
      // The same job again does nothing.
      await first.run();
      expect(t.shop.calls.changed).toBe(3);

      t.shop.orders[1] = storeOrder(1, { updatedAt: ago(MINUTE), paid: false });
      const second = await ask(t, "manual");
      await second.run();
      expect(await runOf(second.runId)).toMatchObject({ status: "done", created: 0 });
      expect(
        await one(
          "select channel_paid as paid from orders where store_id = $1 and source_id = '1'",
          [t.ref.storeId],
        ),
      ).toEqual({ paid: false });
      expect(await placeOf(t)).toEqual(t.shop.orders[1].updatedAt);
    });

    it("the place waits for the pages that are left when an order jumped ahead", async () => {
      shopify.pageSize = 1;
      const t = await makeStore();
      await connectedLongAgo(t);
      const fresh = ago(0);
      const first = storeOrder(1);
      const pages = [
        { orders: [first], next: "1" },
        { orders: [storeOrder(2, { updatedAt: fresh })], next: "2" },
      ];
      shopify.listChangedOrders = () => {
        const page = pages.shift();
        return page ? Promise.resolve(page) : Promise.reject(new ConnectorError("UNAVAILABLE"));
      };
      const { run } = await ask(t);
      await expect(run()).rejects.toMatchObject({ code: "UNAVAILABLE" });
      expect(await placeOf(t)).toEqual(first.updatedAt);
    });

    it("an unreadable order is listed and passed; a refused one stops the run where it is", async () => {
      const t = await makeStore();
      await connectedLongAgo(t);
      const bad = storeOrder(2, { number: "" });
      t.shop.orders = [storeOrder(1), bad, storeOrder(3)];
      const first = await ask(t);
      await first.run();
      expect(await runOf(first.runId)).toMatchObject({ status: "done", created: 2, unreadable: 1 });
      expect(await exceptionsOf(t)).toMatchObject([{ kind: "order_unreadable", ref: "2" }]);

      // Paused in the middle of a run.
      const before = await placeOf(t);
      t.shop.orders = [4, 5, 6].map((n) => storeOrder(n, { updatedAt: ago((10 - n) * MINUTE) }));
      const list = shopify.listChangedOrders.bind(shopify);
      shopify.listChangedOrders = async (...args) => {
        const page = await list(...args);
        await pg.query("update stores set status = 'paused' where id = $1", [t.ref.storeId]);
        return page;
      };
      const stopped = await ask(t);
      await stopped.run();
      expect(await runOf(stopped.runId)).toMatchObject({
        status: "failed",
        code: "STORE_NOT_ACTIVE",
        refused: 1,
        created: 0,
      });
      expect(await placeOf(t)).toEqual(before);
      // A person paused it, so there is nothing to look at.
      expect(await exceptionsOf(t)).toHaveLength(1);
      // AC-12: resumed, and the orders placed meanwhile arrive.
      shopify.listChangedOrders = list;
      await pg.query("update stores set status = 'active' where id = $1", [t.ref.storeId]);
      await (await ask(t)).run();
      expect(await numbersOf(t)).toEqual(["#1001", "#1003", "#1004", "#1005", "#1006"]);
    });

    it("a failed run is one open row until the next good one; the last good time stays", async () => {
      const t = await makeStore();
      await (await ask(t)).run();
      const good = await syncedAt(t);
      const down = await ask(t);
      t.shop.failNext = "UNAVAILABLE";
      await expect(down.run()).rejects.toThrow();
      expect(await runOf(down.runId)).toMatchObject({ status: "running" });
      t.shop.failNext = "UNAVAILABLE";
      await expect(down.run(true)).rejects.toThrow();
      expect(await runOf(down.runId)).toMatchObject({ status: "failed", code: "UNAVAILABLE" });
      for (const code of ["BLOCKED", "ACCESS_MISSING", "BAD_ANSWER"] as const) {
        const next = await ask(t, "manual");
        t.shop.failNext = code;
        await next.run();
        expect(await runOf(next.runId)).toMatchObject({ status: "failed", code });
      }
      expect(await exceptionsOf(t)).toEqual([
        { kind: "store_sync_failed", ref: "sync", code: "BAD_ANSWER", times: 4, open: true },
      ]);
      expect(await syncedAt(t)).toEqual(good);
      expect(await one("select status from stores where id = $1", [t.ref.storeId])).toEqual({
        status: "active",
      });
      await (await ask(t)).run();
      expect(await exceptionsOf(t)).toMatchObject([{ open: false }]);
    });

    it("only a refused renewal disconnects the store", async () => {
      const t = await makeStore();
      t.shop.accessTokens.clear();
      const renewed = await ask(t);
      await renewed.run();
      expect(await runOf(renewed.runId)).toMatchObject({ status: "done" });
      t.shop.accessTokens.clear();
      t.shop.refreshToken = "another";
      const refused = await ask(t);
      await refused.run();
      expect(await runOf(refused.runId)).toMatchObject({ status: "failed" });
      expect(await one("select status from stores where id = $1", [t.ref.storeId])).toEqual({
        status: "disconnected",
      });
      expect(await exceptionsOf(t)).toMatchObject([
        { kind: "store_disconnected", code: "TOKEN_REFUSED", open: true },
      ]);
    });

    it("stops at a shutdown, and the next try goes on", async () => {
      const t = await makeStore();
      const { runId, run } = await ask(t);
      const signal = AbortSignal.abort(new Error("over"));
      await expect(run(false, { signal })).rejects.toThrow("over");
      expect(await runOf(runId)).toMatchObject({ status: "running" });
      await run();
      expect(await runOf(runId)).toMatchObject({ status: "done" });
    });

    it("AC-11: the poll makes the subscriptions that are missing, and only with an address", async () => {
      const t = await makeStore();
      await (await ask(t)).run();
      await (await ask(t, "manual")).run(false, { address: ADDRESS });
      expect(t.shop.calls.subscriptions).toBe(0);
      await (await ask(t)).run(false, { address: ADDRESS });
      expect(t.shop.subscriptions).toHaveLength(6);
      // Shopify deleted one after failures.
      t.shop.subscriptions.splice(2, 1);
      await (await ask(t)).run(false, { address: ADDRESS });
      expect(t.shop.subscriptions).toHaveLength(6);
      expect(new Set(t.shop.subscriptions.map((x) => x.uri))).toEqual(new Set([ADDRESS]));
      const checked = await one<{ at: Date }>(
        "select webhooks_checked_at as at from store_connections where store_id = $1",
        [t.ref.storeId],
      );
      expect(checked.at).not.toBeNull();
      // One that can't be made does not keep the orders away.
      const { runId, run } = await ask(t);
      t.shop.failNext = "BAD_ANSWER";
      await run(false, { address: ADDRESS });
      expect(await runOf(runId)).toMatchObject({ status: "done" });
      expect(logs).toContainEqual({
        message: "store subscriptions not checked",
        meta: { storeId: t.ref.storeId, code: "BAD_ANSWER" },
      });
    });

    it("AC-10: a round starts one run per store that is active, and leaves a busy one", async () => {
      // The stores of the tests above are not this one's.
      await pg.query("update stores set status = 'paused' where status = 'active'");
      const [a, b, busy, paused] = [
        await makeStore(),
        await makeStore(),
        await makeStore(),
        await makeStore(),
      ];
      await ask(busy, "manual");
      await pg.query("update stores set status = 'paused' where id = $1", [paused.ref.storeId]);
      await pollStores(context(), tdb.relayUrl, logger);
      expect(logs.at(-1)).toEqual({
        message: "store polls started",
        meta: { stores: 3, started: 2, busy: 1, failed: 0 },
      });
      const { rows } = await pg.query(
        `select store_id as id, kind from sync_runs where store_id = any($1) order by kind, store_id`,
        [[a, b, busy, paused].map((t) => t.ref.storeId)],
      );
      expect(rows).toEqual([
        { id: busy.ref.storeId, kind: "manual" },
        ...[a, b]
          .map((t) => ({ id: t.ref.storeId, kind: "poll" }))
          .sort((x, y) => (x.id < y.id ? -1 : 1)),
      ]);
    });
  });

  it("AC-16: a payload is emptied after 30 days, and the rest of the message stays", async () => {
    const t = await makeStore();
    for (const [webhookId, days] of [
      ["old", 31],
      ["young", 29],
    ] as const) {
      const message = { eventId: null, triggeredAt: null, apiVersion: null, topic: "orders/paid" };
      await t.as((tx) =>
        receiveWebhook(tx, dp, t.ref, { ...message, webhookId, payload: '{"id":1}' }),
      );
      await pg.query(
        `update webhook_inbox set received_at = now() - make_interval(days => $3)
          where store_id = $1 and webhook_id = $2`,
        [t.ref.storeId, webhookId, days],
      );
    }
    await purgePayloads(app, tdb.relayUrl, logger);
    expect(logs.at(-1)).toEqual({
      message: "store messages purged",
      meta: { due: 1, purged: 1, failed: 0 },
    });
    const { rows } = await pg.query(
      `select webhook_id as id, payload_enc is null as empty, topic from webhook_inbox
        where store_id = $1 order by webhook_id`,
      [t.ref.storeId],
    );
    expect(rows).toEqual([
      { id: "old", empty: true, topic: "orders/paid" },
      { id: "young", empty: false, topic: "orders/paid" },
    ]);
    await purgePayloads(app, tdb.relayUrl, logger);
    expect(logs.at(-1)!.meta).toEqual({ due: 0, purged: 0, failed: 0 });
  });

  it("the whole way: a message and a run reach the orders through the queues", async () => {
    await pg.query("update outbox set sent_at = now() where sent_at is null");
    const t = await makeStore();
    await connectedLongAgo(t);
    t.shop.orders = [storeOrder(1)];
    const worker = await startWorker({
      connectionString: tdb.appUrl,
      poolMax: 4,
      relayConnectionString: tdb.relayUrl,
      authConnectionString: tdb.authUrl,
      channels: { protection: dp, connector: shopify },
      logger,
    });
    const wait = { timeout: 30_000, interval: 200 };
    try {
      await t.as((tx) =>
        receiveWebhook(tx, dp, t.ref, {
          webhookId: "w",
          eventId: null,
          topic: "orders/create",
          triggeredAt: null,
          apiVersion: null,
          payload: '{"id":1}',
        }),
      );
      await expect.poll(() => numbersOf(t), wait).toEqual(["#1001"]);
      t.shop.orders.push(storeOrder(2));
      await worker.queue.send(jobs.channelsPollStores, {});
      await expect.poll(() => numbersOf(t), wait).toEqual(["#1001", "#1002"]);
    } finally {
      await worker.stop();
    }
  }, 90_000);
});
