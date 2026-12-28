import { randomUUID } from "node:crypto";
import {
  acceptReturn,
  connectStore,
  createDataProtection,
  Database,
  disconnectStore,
  MigratorDatabase,
  saveStoreKeys,
  schema as s,
  setMapping,
  startProductsRun,
  type StoreRef,
  type Tx,
} from "@pns/db";
import { createTestDatabase, createTestOrder, testBaseUrl, testKey } from "@pns/db/testing";
import { ConnectorError, type StoreVariant } from "@pns/integrations-shopify";
import { FakeShopify } from "@pns/integrations-shopify/fake";
import { jobs } from "@pns/shared";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMapping, refreshProducts } from "./channel-products";
import { renewStoreTokens } from "./channel-tokens";
import { queueDefinitions, scheduleDefinitions } from "./queues";
import { setupQueues } from "./setup";
import { startWorker } from "./worker";

// Integration (spec 0022 AC-10, AC-12, AC-13): the jobs that read a store, apply a match and
// renew tokens, against a made up store. Skipped locally without a database URL, never in CI.
const baseUrl = testBaseUrl();
const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
const DAY = 86_400_000;

it("the store jobs outlast a short outage, and the tokens are looked at once a day", () => {
  const optionsOf = (name: string) => queueDefinitions.find((q) => q.name === name)?.options;
  for (const { name } of [jobs.channelsRefreshProducts, jobs.channelsApplyMapping]) {
    expect(optionsOf(name)).toMatchObject({ retryLimit: 12, retryBackoff: true });
  }
  expect(optionsOf(jobs.channelsRenewTokens.name)).toMatchObject({ retryLimit: 2 });
  expect(scheduleDefinitions).toContainEqual({
    name: jobs.channelsRenewTokens.name,
    cron: "47 8 * * *",
  });
});

describe.skipIf(!baseUrl && !process.env.CI)("the store jobs (spec 0022)", () => {
  let tdb: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: MigratorDatabase;
  let app: Database;
  let pg: Client;
  let shopify: FakeShopify;
  let logs: { message: string; meta: Record<string, unknown> | undefined }[] = [];
  const say = (message: string, meta?: Record<string, unknown>) =>
    void logs.push({ message, meta });
  const logger = { info: say, error: say };
  const context = () => ({ db: app, protection: dp, connector: shopify });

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
    expect(JSON.stringify(logs)).not.toMatch(/token-|app-secret|myshopify|Secret|Jane|Austin/);
  });
  afterAll(async () => {
    await pg?.end();
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  /** An org with one shipping only client, a product `A` and a store connected to the fake. */
  async function makeStore(variants: StoreVariant[] = [], tokens: { refreshMs?: number } = {}) {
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
      variants,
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

  const variant = (n: number, sku: string | null = null): StoreVariant => ({
    productId: `p${n}`,
    variantId: String(n),
    sku,
    title: `Secret tee ${n}`,
    imageUrl: null,
  });
  const order = async (t: Store, variantId: string) =>
    (
      await t.as((tx) =>
        createTestOrder(tx, dp, {
          storeId: t.ref.storeId,
          order: {
            source: "shopify",
            sourceId: `gid-${randomUUID()}`,
            number: "#1",
            channelPaid: true,
            lines: [{ title: "Tee", quantity: 1, externalVariantId: variantId }],
          },
        }),
      )
    ).id;
  const one = async <T extends Record<string, unknown>>(text: string, params: unknown[]) =>
    (await pg.query<T>(text, params)).rows[0]!;
  const statusOf = async (table: "orders" | "stores" | "sync_runs", id: string) =>
    (await one<{ status: string }>(`select status from ${table} where id = $1`, [id])).status;
  const mapped = async (t: Store) =>
    (
      await pg.query<{ v: string; sku_id: string | null }>(
        `select external_variant_id as v, sku_id from sku_mappings
          where store_id = $1 order by external_variant_id::int`,
        [t.ref.storeId],
      )
    ).rows.map((row) => [row.v, row.sku_id]);
  /** The newest event of a type as the relay hands it to the queue. */
  const delivered = async (t: Store, type: string) => ({
    queue:
      type === "sku_mapping.matched"
        ? jobs.channelsApplyMapping.name
        : jobs.channelsRefreshProducts.name,
    ...(await one(
      `select id as "eventId", type, org_id as "orgId", client_id as "clientId", payload
         from outbox where org_id = $1 and type = $2 order by created_at desc limit 1`,
      [t.ref.orgId, type],
    )),
  });
  /** Asks for the products; answers with the run and one try of its job. */
  async function ask(t: Store) {
    const runId = await t.as((tx) => startProductsRun(tx, t.ref, t.userId));
    const event = await delivered(t, "store.products_requested");
    return {
      runId,
      run: (lastTry = false, signal?: AbortSignal) =>
        refreshProducts(context(), event, logger, { lastTry, signal }),
    };
  }

  it("AC-12: reads every page, matches by code and gives waiting orders their product", async () => {
    shopify.pageSize = 2;
    const t = await makeStore([
      variant(1, "A"),
      variant(2, "a"),
      variant(3),
      variant(4),
      variant(5),
    ]);
    const [waits, other] = [await order(t, "1"), await order(t, "3")];
    const { runId, run } = await ask(t);
    await run();
    expect(t.shop.calls.variants).toBe(3);
    expect(await mapped(t)).toEqual([
      ["1", t.skuId],
      ["2", null],
      ["3", null],
      ["4", null],
      ["5", null],
    ]);
    expect(await statusOf("sync_runs", runId)).toBe("done");
    expect([await statusOf("orders", waits), await statusOf("orders", other)]).toEqual([
      "READY_TO_SHIP",
      "NEW",
    ]);
    // The same message again calls nobody and writes nothing.
    await run();
    expect(t.shop.calls.variants).toBe(3);
  });

  it("AC-12: a store without products ends as read", async () => {
    const t = await makeStore();
    const { runId, run } = await ask(t);
    await run();
    expect(await statusOf("sync_runs", runId)).toBe("done");
  });

  it("goes on from the page where an earlier try stopped", async () => {
    shopify.pageSize = 2;
    const t = await makeStore([1, 2, 3, 4, 5].map((n) => variant(n)));
    const { runId, run } = await ask(t);
    const list = shopify.listVariants.bind(shopify);
    let calls = 0;
    shopify.listVariants = (access, after) => {
      if (++calls === 2) t.shop.failNext = "UNAVAILABLE";
      return list(access, after);
    };
    await expect(run()).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(await statusOf("sync_runs", runId)).toBe("running");
    expect(await mapped(t)).toHaveLength(2);
    await run();
    expect(calls).toBe(4);
    expect(await one("select status, seen, created from sync_runs where id = $1", [runId])).toEqual(
      { status: "done", seen: 5, created: 5 },
    );
  });

  it("the last try, and an answer that will not change, end the run with a reason", async () => {
    const t = await makeStore([variant(1)]);
    const reason = (runId: string) =>
      one<{ status: string; error_code: string }>(
        "select status, error_code from sync_runs where id = $1",
        [runId],
      );
    const first = await ask(t);
    t.shop.failNext = "UNAVAILABLE";
    await expect(first.run(true)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(await reason(first.runId)).toEqual({ status: "failed", error_code: "UNAVAILABLE" });
    for (const code of ["ACCESS_MISSING", "BAD_ANSWER", "BLOCKED"] as const) {
      const next = await ask(t);
      t.shop.failNext = code;
      await next.run();
      expect(await reason(next.runId)).toEqual({ status: "failed", error_code: code });
    }
    expect(
      await one("select kind, times_seen from exceptions where store_id = $1", [t.ref.storeId]),
    ).toEqual({ kind: "store_sync_failed", times_seen: 4 });
    expect(await statusOf("stores", t.ref.storeId)).toBe("active");
  });

  it("a token the store refuses is renewed once, and the reading goes on", async () => {
    const t = await makeStore([variant(1)]);
    const { runId, run } = await ask(t);
    t.shop.accessTokens.clear();
    await run();
    expect(await statusOf("sync_runs", runId)).toBe("done");
    expect(t.shop.calls).toMatchObject({ renew: 1, variants: 2 });
  });

  it("a store that refuses the new token too ends the run, and keeps its tokens", async () => {
    const t = await makeStore([variant(1)]);
    const { runId, run } = await ask(t);
    shopify.listVariants = () => Promise.reject(new ConnectorError("REFUSED"));
    await run();
    expect(t.shop.calls.renew).toBe(1);
    expect(await one("select status, error_code from sync_runs where id = $1", [runId])).toEqual({
      status: "failed",
      error_code: "REFUSED",
    });
    expect(await statusOf("stores", t.ref.storeId)).toBe("active");
    expect(
      await one("select kind, details from exceptions where store_id = $1", [t.ref.storeId]),
    ).toEqual({ kind: "store_sync_failed", details: { errorCode: "REFUSED" } });
  });

  it("a token and a renewal that are both refused disconnect the store and end the run", async () => {
    const t = await makeStore([variant(1)]);
    const { runId, run } = await ask(t);
    t.shop.accessTokens.clear();
    t.shop.refreshToken = "another";
    await run();
    expect(await statusOf("stores", t.ref.storeId)).toBe("disconnected");
    expect(await statusOf("sync_runs", runId)).toBe("failed");
    expect(
      await one("select kind, details from exceptions where store_id = $1", [t.ref.storeId]),
    ).toEqual({ kind: "store_disconnected", details: { errorCode: "TOKEN_REFUSED" } });
  });

  it("a store disconnected before its job ran is not called", async () => {
    const t = await makeStore([variant(1)]);
    const { run } = await ask(t);
    await t.as((tx) => disconnectStore(tx, t.ref));
    await run();
    expect(t.shop.calls.variants).toBe(0);
  });

  it("stops between two pages at a shutdown, and the run goes on later", async () => {
    const t = await makeStore([variant(1)]);
    const { runId, run } = await ask(t);
    await expect(run(false, AbortSignal.abort(new Error("over")))).rejects.toThrow("over");
    expect(await statusOf("sync_runs", runId)).toBe("running");
    await run();
    expect(await statusOf("sync_runs", runId)).toBe("done");
  });

  it("AC-13: a match by hand reaches the open orders; one that fails is tried again", async () => {
    const t = await makeStore([variant(1)]);
    await (await ask(t)).run();
    const [bad, good] = [await order(t, "1"), await order(t, "1")];
    const { id: mappingId } = await one<{ id: string }>(
      "select id from sku_mappings where store_id = $1",
      [t.ref.storeId],
    );
    await t.as((tx) => setMapping(tx, t.ref, { mappingId, skuId: t.skuId, userId: t.userId }));
    const event = await delivered(t, "sku_mapping.matched");
    await pg.query(
      `create function break_one() returns trigger language plpgsql as
         $$ begin raise exception 'broken on purpose'; end $$`,
    );
    await pg.query(
      `create trigger break_one before insert on order_events for each row
         when (new.order_id = '${bad}') execute function break_one()`,
    );
    try {
      await expect(applyMapping(context(), event, logger)).rejects.toThrow("1 orders");
    } finally {
      await pg.query("drop function break_one() cascade");
    }
    expect([await statusOf("orders", bad), await statusOf("orders", good)]).toEqual([
      "NEW",
      "READY_TO_SHIP",
    ]);
    await applyMapping(context(), event, logger);
    expect(await statusOf("orders", bad)).toBe("READY_TO_SHIP");
  });

  it("AC-10: the daily job renews what ends within 30 days, over every org", async () => {
    const soon = await makeStore([], { refreshMs: 29 * DAY });
    const paused = await makeStore([], { refreshMs: 5 * DAY });
    await pg.query("update stores set status = 'paused' where id = $1", [paused.ref.storeId]);
    const late = await makeStore([], { refreshMs: 31 * DAY });
    const refused = await makeStore([], { refreshMs: 2 * DAY });
    refused.shop.refreshToken = "another";
    const left = await makeStore([], { refreshMs: 2 * DAY });
    await pg.query("update clients set status = 'archived', archived_at = now() where id = $1", [
      left.ref.clientId,
    ]);
    const down = await makeStore([], { refreshMs: 2 * DAY });
    down.shop.failNext = "UNAVAILABLE";
    for (const t of [soon, paused]) t.shop.refreshTokenMs = 90 * DAY;
    await renewStoreTokens(context(), tdb.relayUrl, logger);
    expect([soon, paused, late, refused, down].map((t) => t.shop.calls.renew)).toEqual([
      1, 1, 0, 1, 1,
    ]);
    expect(logs.at(-1)).toEqual({
      message: "store tokens renewed",
      meta: { due: 4, renewed: 2, refused: 1, failed: 1 },
    });
    // Of a client that left, nothing is renewed: its access ends by itself.
    expect(left.shop.calls.renew).toBe(0);
    expect(await statusOf("stores", refused.ref.storeId)).toBe("disconnected");
    expect(await statusOf("stores", down.ref.storeId)).toBe("active");
    // Tomorrow only the one that could not be reached is left.
    await renewStoreTokens(context(), tdb.relayUrl, logger);
    expect(logs.at(-1)!.meta).toEqual({ due: 1, renewed: 1, refused: 0, failed: 0 });
  });

  it("the whole way: a request and a match reach the orders through the queues", async () => {
    // The events of the tests above are not this one's: their stores are gone from the fake.
    await pg.query("update outbox set sent_at = now() where sent_at is null");
    const t = await makeStore([variant(1, "A"), variant(2)]);
    const [first, second] = [await order(t, "1"), await order(t, "2")];
    const worker = await startWorker({
      connectionString: tdb.appUrl,
      poolMax: 4,
      relayConnectionString: tdb.relayUrl,
      authConnectionString: tdb.authUrl,
      channels: { protection: dp, connector: shopify },
      logger,
    });
    const wait = { timeout: 20_000, interval: 200 };
    try {
      await t.as((tx) => startProductsRun(tx, t.ref, t.userId));
      await expect.poll(() => statusOf("orders", first), wait).toBe("READY_TO_SHIP");
      const { id: mappingId } = await one<{ id: string }>(
        "select id from sku_mappings where store_id = $1 and external_variant_id = '2'",
        [t.ref.storeId],
      );
      await t.as((tx) => setMapping(tx, t.ref, { mappingId, skuId: t.skuId, userId: t.userId }));
      await expect.poll(() => statusOf("orders", second), wait).toBe("READY_TO_SHIP");
      await worker.queue.send(jobs.channelsRenewTokens, {});
      await expect
        .poll(() => logs.some((l) => l.message === "store tokens renewed"), wait)
        .toBe(true);
    } finally {
      await worker.stop();
    }
  }, 60_000);
});
