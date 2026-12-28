import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  acceptReturn,
  type AcceptedReturn,
  connectStore,
  createDataProtection,
  Database,
  disconnectStore,
  failRun,
  finishProductsRun,
  listOrdersToMatch,
  lockRunningRun,
  matchOrderToStore,
  MigratorDatabase,
  readStoreConnection,
  recordConnectFailure,
  saveStoreKeys,
  saveVariantPage,
  schema as s,
  setMapping,
  startProductsRun,
  storeAccess,
  StoreTokenRefusedError,
  type StoreRef,
  type TenantScope,
  type TokenRenewal,
  type Tx,
} from "../index";
import { encryptTokens } from "./connection";
import { createTestDatabase, createTestOrder, testBaseUrl, testKey } from "../testing";

// Integration (spec 0022 AC-8 to AC-13): a store's keys, tokens, runs and matching, as `pns_app`
// under real scopes. Made up shops, keys and people. Skipped locally without a
// database URL, never in CI.
const baseUrl = testBaseUrl();
const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const KEYS = { appClientId: "app-id", appSecret: "app-secret-plain" };
const ALL_ORG = (orgId: string): TenantScope => ({ orgId, clientIds: "all", userId: null });

describe.skipIf(!baseUrl && !process.env.CI)("a store at its sales channel (spec 0022)", () => {
  let tdb: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: MigratorDatabase;
  let app: Database;

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 4, applicationName: "t" });
    app = new Database({ connectionString: tdb.appUrl, poolMax: 8, applicationName: "t" });
  }, 30_000);
  afterAll(async () => {
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  /** An org, two admins, one shipping only client, a Shopify store that is not connected. */
  async function makeTenant() {
    return owner.transaction(async (tx) => {
      const [org] = await tx
        .insert(s.organizations)
        .values({ slug: `c-${randomUUID()}`, name: "O" })
        .returning();
      const orgId = org!.id;
      const [wh] = await tx
        .insert(s.warehouses)
        .values({ orgId, code: "W1", name: "W1" })
        .returning();
      const users = await tx
        .insert(s.users)
        .values(
          ["U", "V"].map((name) => ({
            orgId,
            email: `${randomUUID()}@a.test`,
            name,
            role: "admin" as const,
          })),
        )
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
      const [manual, shop] = await tx
        .insert(s.stores)
        .values([
          { orgId, clientId, channel: "manual", name: "Manual and CSV" },
          {
            orgId,
            clientId,
            channel: "shopify",
            name: "Shop",
            shopDomain,
            status: "disconnected",
          },
        ])
        .returning();
      const [userId, otherId] = users.map((u) => u.id) as [string, string];
      const ref: StoreRef = { orgId, clientId, storeId: shop!.id };
      const scope: TenantScope = { orgId, clientIds: "all", userId };
      return { ...ref, ref, scope, userId, otherId, shopDomain, manualId: manual!.id };
    });
  }
  type Tenant = Awaited<ReturnType<typeof makeTenant>>;

  const as = <T>(t: Tenant, fn: (tx: Tx) => Promise<T>) => app.withScope(t.scope, fn);
  const save = (t: Tenant, ref: StoreRef = t.ref) =>
    as(t, (tx) => saveStoreKeys(tx, dp, ref, { userId: t.userId, ...KEYS }));
  const accept = (t: Tenant, over: Partial<Parameters<typeof acceptReturn>[2]> = {}) =>
    app.withScope({ ...t.scope, userId: over.userId ?? t.userId }, (tx) =>
      acceptReturn(tx, dp, {
        userId: t.userId,
        state: "",
        shopDomain: t.shopDomain,
        isSigned: (secret) => secret === KEYS.appSecret,
        ...over,
      }),
    );
  let made = 0;
  const pair = (accessMs = HOUR, refreshMs = 90 * DAY) => {
    const n = ++made;
    return {
      accessToken: `plain-access-${n}`,
      accessTokenExpiresAt: new Date(Date.now() + accessMs),
      refreshToken: `plain-refresh-${n}`,
      refreshTokenExpiresAt: new Date(Date.now() + refreshMs),
      scopes: ["read_orders", "read_products"],
    };
  };
  const finish = (t: Tenant, accepted: AcceptedReturn, tokens = pair()) =>
    as(t, (tx) =>
      connectStore(tx, dp, accepted, { userId: t.userId, tokens, apiVersion: "2026-10" }),
    );
  /** The whole way to a connected store; answers with its token pair. */
  async function connect(t: Tenant, tokens = pair()) {
    const { state } = await save(t);
    await finish(t, await accept(t, { state }), tokens);
    return tokens;
  }
  /** Everything the channel code wrote for a tenant, read as the owner. */
  const kept = (t: Tenant) =>
    owner.transaction(async (tx) => ({
      store: (await tx.select().from(s.stores).where(eq(s.stores.id, t.storeId)))[0]!,
      connection: (
        await tx.select().from(s.storeConnections).where(eq(s.storeConnections.storeId, t.storeId))
      )[0],
      audit: (
        await tx
          .select({
            action: s.auditLog.action,
            details: s.auditLog.details,
            actor: s.auditLog.actorUserId,
          })
          .from(s.auditLog)
          .where(eq(s.auditLog.orgId, t.orgId))
          .orderBy(asc(s.auditLog.occurredAt))
      ).filter(({ action }) => !action.startsWith("order.")),
      events: (
        await tx
          .select({ type: s.outbox.type, payload: s.outbox.payload })
          .from(s.outbox)
          .where(eq(s.outbox.orgId, t.orgId))
      ).filter(({ type }) => type.startsWith("store.") || type.startsWith("sku_mapping.")),
      runs: await tx.select().from(s.syncRuns).where(eq(s.syncRuns.storeId, t.storeId)),
      exceptions: await tx.select().from(s.exceptions).where(eq(s.exceptions.storeId, t.storeId)),
      mappings: await tx
        .select()
        .from(s.skuMappings)
        .where(eq(s.skuMappings.storeId, t.storeId))
        .orderBy(asc(s.skuMappings.externalVariantId)),
    }));
  const setConnection = (t: Tenant, set: Partial<typeof s.storeConnections.$inferInsert>) =>
    owner.transaction((tx) =>
      tx.update(s.storeConnections).set(set).where(eq(s.storeConnections.storeId, t.storeId)),
    );
  const setStore = (t: Tenant, status: "active" | "paused" | "archived") =>
    owner.transaction((tx) =>
      tx
        .update(s.stores)
        .set({ status, archivedAt: status === "archived" ? new Date() : null })
        .where(eq(s.stores.id, t.storeId)),
    );

  describe("AC-8: the keys", () => {
    it("are kept encrypted, with an audit row and a state that is stored only as a hash", async () => {
      const t = await makeTenant();
      const { state, shopDomain } = await save(t);
      expect(shopDomain).toBe(t.shopDomain);
      expect(state).toMatch(/^[\w-]{43}$/);
      const { connection, audit, store, events } = await kept(t);
      expect(connection).toMatchObject({ appClientId: "app-id", accessTokenEnc: null });
      expect(connection!.appSecretEnc).toMatch(/^v1:/);
      const stored = JSON.stringify([connection, audit]);
      expect(stored).not.toContain(KEYS.appSecret);
      expect(stored).not.toContain(state);
      const left = connection!.connectStateExpiresAt!.getTime() - Date.now();
      expect(left).toBeGreaterThan(9 * 60_000);
      expect(left).toBeLessThanOrEqual(10 * 60_000 + 5_000);
      expect(audit).toEqual([{ action: "store.keys_saved", details: {}, actor: t.userId }]);
      expect([store.status, events]).toEqual(["disconnected", []]);
    });

    it("only a store that is disconnected, of a client that is not archived, takes them", async () => {
      const t = await makeTenant();
      for (const status of ["active", "paused", "archived"] as const) {
        await setStore(t, status);
        await expect(save(t)).rejects.toMatchObject({ code: "STORE_NOT_DISCONNECTED" });
      }
      await expect(save(t, { ...t.ref, storeId: t.manualId })).rejects.toMatchObject({
        code: "STORE_NOT_DISCONNECTED",
      });
      await expect(save(t, { ...t.ref, storeId: randomUUID() })).rejects.toMatchObject({
        code: "STORE_NOT_FOUND",
      });
      const other = await makeTenant();
      await expect(save(t, { ...other.ref, orgId: t.orgId })).rejects.toMatchObject({
        code: "CLIENT_NOT_FOUND",
      });
      await owner.transaction((tx) =>
        tx
          .update(s.clients)
          .set({ status: "archived", archivedAt: new Date() })
          .where(eq(s.clients.id, t.clientId)),
      );
      await expect(save(t)).rejects.toMatchObject({ code: "CLIENT_ARCHIVED" });
      expect(await kept(t)).toMatchObject({ connection: undefined, audit: [] });
    });
  });

  describe("AC-9: the return from the approval page", () => {
    it("connects the store: tokens encrypted, status, audit and event", async () => {
      const t = await makeTenant();
      const tokens = await connect(t);
      const { connection, store, audit, events } = await kept(t);
      expect(store.status).toBe("active");
      expect(connection).toMatchObject({
        grantedScopes: ["read_orders", "read_products"],
        apiVersion: "2026-10",
        connectedBy: t.userId,
        connectStateHash: null,
        connectStateExpiresAt: null,
        lastErrorCode: null,
      });
      expect(JSON.stringify(connection)).not.toMatch(/plain-/);
      expect(connection!.accessTokenExpiresAt).toEqual(tokens.accessTokenExpiresAt);
      expect(audit.map((a) => a.action)).toEqual(["store.keys_saved", "store.status_changed"]);
      expect(audit[1]).toMatchObject({
        details: { from: "disconnected", to: "active" },
        actor: t.userId,
      });
      expect(events).toEqual([
        {
          type: "store.status_changed",
          payload: { storeId: t.storeId, from: "disconnected", to: "active" },
        },
      ]);
      const seen = await as(t, (tx) => readStoreConnection(tx, t.ref));
      expect(seen).toMatchObject({ connected: true, appClientId: "app-id" });
      expect(JSON.stringify(seen)).not.toMatch(/plain|v1:/);
    });

    it("refuses another state, person, secret or shop, and changes nothing", async () => {
      const t = await makeTenant();
      const { state } = await save(t);
      const before = await kept(t);
      for (const [over, reason] of [
        [{ state: "other" }, "STATE_INVALID"],
        [{ state, userId: t.otherId }, "STATE_INVALID"],
        [{ state, isSigned: () => false }, "SIGNATURE_INVALID"],
        [{ state, shopDomain: "other.myshopify.com" }, "SHOP_MISMATCH"],
      ] as const) {
        await expect(accept(t, over)).rejects.toMatchObject({ reason });
      }
      expect(await kept(t)).toEqual(before);
      // The right one still works after all of these.
      await expect(accept(t, { state })).resolves.toMatchObject({ ref: t.ref });
    });

    it("a state is good for 10 minutes, once, and only the last one made", async () => {
      const t = await makeTenant();
      const first = await save(t);
      const second = await save(t);
      await expect(accept(t, { state: first.state })).rejects.toMatchObject({
        reason: "STATE_INVALID",
      });
      await setConnection(t, { connectStateExpiresAt: new Date(Date.now() - 1_000) });
      await expect(accept(t, { state: second.state })).rejects.toMatchObject({
        reason: "STATE_EXPIRED",
      });
      const { state } = await save(t);
      const both = await Promise.allSettled([accept(t, { state }), accept(t, { state })]);
      expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
      await expect(accept(t, { state })).rejects.toMatchObject({ reason: "STATE_INVALID" });
    });

    it("keeps no token when the store or its keys changed during the exchange", async () => {
      const t = await makeTenant();
      const old = await accept(t, { state: (await save(t)).state });
      await save(t); // new keys, saved while the first exchange ran
      await expect(finish(t, old)).rejects.toMatchObject({ reason: "STORE_CHANGED" });
      const next = await accept(t, { state: (await save(t)).state });
      await setStore(t, "archived");
      await expect(finish(t, next)).rejects.toMatchObject({ reason: "STORE_CHANGED" });
      expect((await kept(t)).connection!.accessTokenEnc).toBeNull();
    });

    it("too little access is kept as the reason, and the store stays disconnected", async () => {
      const t = await makeTenant();
      const accepted = await accept(t, { state: (await save(t)).state });
      await as(t, (tx) =>
        recordConnectFailure(tx, accepted, {
          errorCode: "SCOPES_MISSING",
          grantedScopes: ["read_products"],
        }),
      );
      const { store, connection, events } = await kept(t);
      expect([store.status, events]).toEqual(["disconnected", []]);
      expect(connection).toMatchObject({
        accessTokenEnc: null,
        lastErrorCode: "SCOPES_MISSING",
        grantedScopes: ["read_products"],
      });
    });
  });

  describe("AC-10: the tokens", () => {
    class Refusal extends Error {}
    const renewal = (renew: () => Promise<ReturnType<typeof pair>>) => {
      const spy = vi.fn<TokenRenewal["renew"]>(renew);
      return { spy, renewal: { renew: spy, isRefusal: (e: unknown) => e instanceof Refusal } };
    };

    it("a token with more than 5 minutes left is used as it is", async () => {
      const t = await makeTenant();
      const tokens = await connect(t, pair(6 * 60_000));
      const r = renewal(() => Promise.resolve(pair()));
      const access = await storeAccess(app, dp, t.ref, r.renewal);
      expect(access).toMatchObject({
        accessToken: tokens.accessToken,
        shopDomain: t.shopDomain,
      });
      expect(r.spy).not.toHaveBeenCalled();
    });

    it("two workers that need a new one at once make one renewal, and both get it", async () => {
      const t = await makeTenant();
      const old = await connect(t, pair(4 * 60_000));
      const next = pair();
      const r = renewal(async () => {
        await new Promise((done) => setTimeout(done, 150));
        return next;
      });
      const got = await Promise.all([1, 2, 3].map(() => storeAccess(app, dp, t.ref, r.renewal)));
      expect(got.map((a) => a.accessToken)).toEqual(Array(3).fill(next.accessToken));
      expect(r.spy).toHaveBeenCalledTimes(1);
      expect(r.spy).toHaveBeenCalledWith({
        shopDomain: t.shopDomain,
        ...KEYS,
        refreshToken: old.refreshToken,
      });
      // The new pair was saved: the next call needs no renewal.
      await storeAccess(app, dp, t.ref, r.renewal);
      expect(r.spy).toHaveBeenCalledTimes(1);
    });

    it("is also renewed when its refresh token ends before the given day", async () => {
      const t = await makeTenant();
      await connect(t, pair(HOUR, 29 * DAY));
      const next = pair();
      const r = renewal(() => Promise.resolve(next));
      const options = { refreshEndsBefore: new Date(Date.now() + 30 * DAY) };
      await storeAccess(app, dp, t.ref, r.renewal, options);
      await storeAccess(app, dp, t.ref, r.renewal, options);
      expect(r.spy).toHaveBeenCalledTimes(1);
      expect((await kept(t)).connection!.refreshTokenExpiresAt).toEqual(next.refreshTokenExpiresAt);
    });

    it("a refused renewal disconnects the store, says why and leaves an exception", async () => {
      const t = await makeTenant();
      await connect(t, pair(1_000));
      const runId = await as(t, (tx) => startProductsRun(tx, t.ref, t.userId));
      const r = renewal(() => Promise.reject(new Refusal()));
      await expect(storeAccess(app, dp, t.ref, r.renewal)).rejects.toThrow(StoreTokenRefusedError);
      const after = await kept(t);
      expect(after.store.status).toBe("disconnected");
      expect(after.connection).toMatchObject({
        accessTokenEnc: null,
        refreshTokenEnc: null,
        lastErrorCode: "TOKEN_REFUSED",
      });
      expect(after.audit.at(-1)).toEqual({
        action: "store.status_changed",
        details: { from: "active", to: "disconnected" },
        actor: null,
      });
      expect(after.exceptions).toMatchObject([
        {
          kind: "store_disconnected",
          sourceRef: t.storeId,
          details: { errorCode: "TOKEN_REFUSED" },
          timesSeen: 1,
          resolvedAt: null,
        },
      ]);
      expect(after.runs).toMatchObject([
        { id: runId, status: "failed", errorCode: "STORE_DISCONNECTED" },
      ]);
      // No token any more, so the next job stops before it calls anybody.
      await expect(storeAccess(app, dp, t.ref, r.renewal)).rejects.toMatchObject({
        code: "STORE_NOT_CONNECTED",
      });
      // Connecting it again closes the exception.
      await connect(t);
      expect((await kept(t)).exceptions[0]!.resolvedAt).not.toBeNull();
    });

    it("a store that can't be reached keeps its tokens for the next try", async () => {
      const t = await makeTenant();
      await connect(t, pair(1_000));
      const before = await kept(t);
      const r = renewal(() => Promise.reject(new Error("no answer")));
      await expect(storeAccess(app, dp, t.ref, r.renewal)).rejects.toThrow("no answer");
      expect(await kept(t)).toEqual(before);
    });

    it("a refusal of an old token does not disconnect a store that has a new one", async () => {
      const t = await makeTenant();
      await connect(t);
      const r = renewal(() => Promise.resolve(pair()));
      const { accessToken: rejected } = await storeAccess(app, dp, t.ref, r.renewal);
      // The first refusal of the token renews the pair, a later one of the same token finds it.
      const [first, second] = [
        await storeAccess(app, dp, t.ref, r.renewal, { rejected }),
        await storeAccess(app, dp, t.ref, r.renewal, { rejected }),
      ];
      expect(first.accessToken).not.toBe(rejected);
      expect(second).toEqual(first);
      expect(r.spy).toHaveBeenCalledTimes(1);
      expect((await kept(t)).store.status).toBe("active");
      // Only a renewal that is refused as well ends the connection.
      const no = renewal(() => Promise.reject(new Refusal()));
      const options = { rejected: first.accessToken };
      await expect(storeAccess(app, dp, t.ref, no.renewal, options)).rejects.toThrow(
        StoreTokenRefusedError,
      );
      expect((await kept(t)).store.status).toBe("disconnected");
    });

    it("a refused renewal takes the pair that was saved meanwhile", async () => {
      const t = await makeTenant();
      await connect(t, pair(1_000));
      const next = pair();
      let late: Promise<unknown> = Promise.resolve();
      const r = renewal(() => {
        // Waits for the row lock of this renewal, and is saved before the disconnect looks.
        late = setConnection(t, encryptTokens(dp, t.ref, next));
        return new Promise((_, reject) => setTimeout(() => reject(new Refusal()), 100));
      });
      const access = await storeAccess(app, dp, t.ref, r.renewal);
      await late;
      expect(access.accessToken).toBe(next.accessToken);
      expect((await kept(t)).store.status).toBe("active");
    });
  });

  describe("AC-11: disconnecting", () => {
    it("wipes the tokens, keeps the orders, and a repeat writes nothing more", async () => {
      const t = await makeTenant();
      await connect(t);
      const order = await as(t, (tx) => createTestOrder(tx, dp, channelOrder(t, "1")));
      for (let i = 0; i < 2; i++) {
        await expect(as(t, (tx) => disconnectStore(tx, t.ref))).resolves.toBe(true);
      }
      const after = await kept(t);
      expect(after.store.status).toBe("disconnected");
      expect(after.connection).toMatchObject({
        accessTokenEnc: null,
        refreshTokenEnc: null,
        connectStateHash: null,
        lastErrorCode: null,
      });
      expect(after.audit.filter((a) => a.action === "store.status_changed")).toHaveLength(2);
      expect(after.exceptions).toEqual([]);
      const [row] = await owner.transaction((tx) =>
        tx.select().from(s.orders).where(eq(s.orders.id, order.id)),
      );
      expect(row).toEqual(order);
    });

    it("also ends an approval in progress, a paused store and an archived one with tokens", async () => {
      const t = await makeTenant();
      const { state } = await save(t);
      await as(t, (tx) => disconnectStore(tx, t.ref));
      await expect(accept(t, { state })).rejects.toMatchObject({ reason: "STATE_INVALID" });
      await connect(t);
      await setStore(t, "paused");
      await as(t, (tx) => disconnectStore(tx, t.ref));
      expect((await kept(t)).store.status).toBe("disconnected");
      await connect(t);
      await setStore(t, "archived");
      await as(t, (tx) => disconnectStore(tx, t.ref));
      const { store, connection, audit } = await kept(t);
      expect([store.status, connection!.accessTokenEnc]).toEqual(["archived", null]);
      expect(audit.at(-1)!.action).toBe("store.tokens_wiped");
    });

    it("the manual store has no connection to end", async () => {
      const t = await makeTenant();
      await expect(
        as(t, (tx) => disconnectStore(tx, { ...t.ref, storeId: t.manualId })),
      ).rejects.toMatchObject({ code: "MANUAL_STORE_FIXED" });
    });
  });

  /** An order of the store's variants, paid, with an address in the US. */
  const channelOrder = (t: Tenant, ...variants: string[]) => ({
    storeId: t.storeId,
    order: {
      source: "shopify" as const,
      sourceId: `gid-${randomUUID()}`,
      number: `#${++made}`,
      channelPaid: true,
      lines: variants.map((externalVariantId) => ({
        title: "Tee",
        quantity: 1,
        externalVariantId,
      })),
    },
  });
  const variant = (variantId: string, sku: string | null, imageUrl: string | null = null) => ({
    productId: `p${variantId}`,
    variantId,
    sku,
    title: `Tee ${variantId}`,
    imageUrl,
  });
  const addSku = (t: Tenant, sku: string, set: Partial<typeof s.skus.$inferInsert> = {}) =>
    owner.transaction(async (tx) => {
      const [row] = await tx
        .insert(s.skus)
        .values({ orgId: t.orgId, clientId: t.clientId, sku, name: sku, ...set })
        .returning();
      return row!.id;
    });
  const imageOf = async (skuId: string) =>
    (
      await owner.transaction((tx) =>
        tx.select({ url: s.skus.imageUrl }).from(s.skus).where(eq(s.skus.id, skuId)),
      )
    )[0]!.url;
  const start = (t: Tenant) => as(t, (tx) => startProductsRun(tx, t.ref, t.userId));
  const page = (
    t: Tenant,
    runId: string,
    variants: ReturnType<typeof variant>[],
    next: string | null = null,
  ) => as(t, (tx) => saveVariantPage(tx, t.ref, runId, { shopId: "gid://shop/1", variants, next }));
  /** One whole reading of a store that has these variants. */
  async function readStore(t: Tenant, variants: ReturnType<typeof variant>[]) {
    const runId = await start(t);
    await page(t, runId, variants);
    await as(t, (tx) => finishProductsRun(tx, t.ref, runId));
    return kept(t);
  }

  describe("AC-12: reading the products", () => {
    it("one run at a time, with its audit row and event; only for a connected store", async () => {
      const t = await makeTenant();
      await expect(start(t)).rejects.toMatchObject({ code: "STORE_NOT_CONNECTED" });
      await connect(t);
      const both = await Promise.allSettled([start(t), start(t)]);
      expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(both.find((r) => r.status === "rejected")).toMatchObject({
        reason: { code: "SYNC_RUNNING" },
      });
      const { runs, audit, events } = await kept(t);
      expect(runs).toMatchObject([{ kind: "products", status: "running", startedBy: t.userId }]);
      expect(audit.at(-1)!.action).toBe("store.products_requested");
      expect(events.at(-1)).toEqual({
        type: "store.products_requested",
        payload: { storeId: t.storeId, runId: runs[0]!.id },
      });
    });

    it("a run without progress for 2 hours does not block the next one", async () => {
      const t = await makeTenant();
      await connect(t);
      const lost = await start(t);
      const age = (interval: string) =>
        owner.transaction(async (tx) => {
          await tx.execute(sql`alter table sync_runs disable trigger user`);
          await tx.execute(
            sql`update sync_runs set updated_at = now() - ${interval}::interval where id = ${lost}`,
          );
          await tx.execute(sql`alter table sync_runs enable trigger user`);
        });
      await age("119 minutes");
      await expect(start(t)).rejects.toMatchObject({ code: "SYNC_RUNNING" });
      await age("121 minutes");
      const next = await start(t);
      const { runs } = await kept(t);
      expect(runs.find((r) => r.id === lost)).toMatchObject({
        status: "failed",
        errorCode: "RUN_LOST",
      });
      expect(runs.find((r) => r.id === next)).toMatchObject({ status: "running" });
    });

    it("keeps one row per variant, page by page, and matches only an exact active code", async () => {
      const t = await makeTenant();
      await connect(t);
      const exact = await addSku(t, "TEE-1");
      await addSku(t, "Tee-Case");
      await addSku(t, "TEE-OLD", { status: "archived", archivedAt: new Date() });
      const other = await makeTenant();
      await addSku(other, "TEE-FOREIGN");
      const products = () =>
        owner.transaction((tx) => tx.$count(s.skus, eq(s.skus.clientId, t.clientId)));
      const before = await products();
      const runId = await start(t);
      const first = [variant("1", "TEE-1"), variant("2", "TEE-CASE"), variant("3", "TEE-OLD")];
      await expect(page(t, runId, first, "3")).resolves.toBe(true);
      expect((await kept(t)).runs[0]).toMatchObject({ cursor: "3", seen: 3, created: 3 });
      await page(t, runId, [
        variant("4", "TEE-FOREIGN"),
        variant("5", null),
        variant("1", "TEE-1"),
      ]);
      await as(t, (tx) => finishProductsRun(tx, t.ref, runId));
      const { mappings, runs, audit, connection } = await kept(t);
      expect(mappings.map((m) => [m.externalVariantId, m.skuId, m.matchedBy])).toEqual([
        ["1", exact, null],
        ["2", null, null],
        ["3", null, null],
        ["4", null, null],
        ["5", null, null],
      ]);
      expect(runs[0]).toMatchObject({
        status: "done",
        seen: 6,
        created: 5,
        alreadyThere: 1,
        cursor: null,
      });
      expect(connection!.externalShopId).toBe("gid://shop/1");
      expect(audit.at(-1)).toMatchObject({
        action: "store.products_read",
        details: { seen: 6, added: 5, unmatched: 4 },
      });
      expect(await products()).toBe(before);
      // The run has ended: a page that comes late is not kept.
      await expect(page(t, runId, [variant("9", "X")])).resolves.toBe(false);
    });

    it("a second reading updates the variants and keeps a match by hand", async () => {
      const t = await makeTenant();
      await connect(t);
      await addSku(t, "TEE-1");
      const byHand = await addSku(t, "HAND");
      const { mappings } = await readStore(t, [variant("1", "NONE")]);
      await as(t, (tx) =>
        setMapping(tx, t.ref, { mappingId: mappings[0]!.id, skuId: byHand, userId: t.userId }),
      );
      const again = await readStore(t, [{ ...variant("1", "TEE-1"), title: "New title" }]);
      expect(again.mappings).toMatchObject([
        { externalSku: "TEE-1", title: "New title", skuId: byHand, matchedBy: t.userId },
      ]);
    });

    it("a failed run says why, once on the list of exceptions, until a reading works", async () => {
      const t = await makeTenant();
      await connect(t);
      for (let i = 0; i < 2; i++) {
        const runId = await start(t);
        const failure = { runId, kind: "products", errorCode: "BAD_ANSWER" } as const;
        await as(t, (tx) => failRun(tx, t.ref, failure));
        await as(t, (tx) => failRun(tx, t.ref, failure)); // the run has ended: no effect
      }
      const { exceptions, runs } = await kept(t);
      expect(runs.map((r) => [r.status, r.errorCode])).toEqual(
        Array(2).fill(["failed", "BAD_ANSWER"]),
      );
      expect(exceptions).toMatchObject([
        { kind: "store_sync_failed", sourceRef: "products", timesSeen: 2, resolvedAt: null },
      ]);
      expect((await readStore(t, [])).exceptions[0]!.resolvedAt).not.toBeNull();
    });

    it("a store that is archived is not read, whatever is left of its tokens", async () => {
      const t = await makeTenant();
      await connect(t);
      await setStore(t, "archived");
      await expect(start(t)).rejects.toMatchObject({ code: "STORE_NOT_CONNECTED" });
    });

    it("a disconnect during a page waits for it, and neither gets in the other's way", async () => {
      const t = await makeTenant();
      await connect(t);
      const runId = await start(t);
      let ending: Promise<boolean> | undefined;
      const saved = await as(t, async (tx) => {
        await lockRunningRun(tx, t.ref, runId, "products");
        ending = as(t, (other) => disconnectStore(other, t.ref));
        // The disconnect now holds what it could lock, and waits.
        await vi.waitFor(async () => {
          const waiting = await owner.transaction((o) =>
            o.execute<{ n: number }>(
              sql`select count(*)::int as n from pg_stat_activity
                   where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`,
            ),
          );
          expect(waiting.rows[0]!.n).toBe(1);
        });
        return saveVariantPage(tx, t.ref, runId, {
          shopId: "gid://shop/1",
          variants: [variant("1", null)],
          next: "1",
        });
      });
      expect([saved, await ending]).toEqual([true, true]);
      const after = await kept(t);
      expect(after.mappings).toHaveLength(1);
      expect(after.runs).toMatchObject([{ status: "failed", errorCode: "STORE_DISCONNECTED" }]);
      await expect(page(t, runId, [variant("2", null)])).resolves.toBe(false);
    });

    it("another store, kind or org does not see the run", async () => {
      const [t, other] = [await makeTenant(), await makeTenant()];
      await connect(t);
      const runId = await start(t);
      const lock = (on: Tenant, ref: StoreRef, kind: "products" | "poll") =>
        as(on, (tx) => lockRunningRun(tx, ref, runId, kind));
      expect(await lock(t, t.ref, "products")).toBeDefined();
      expect(await lock(t, t.ref, "poll")).toBeUndefined();
      expect(await lock(t, { ...t.ref, storeId: t.manualId }, "products")).toBeUndefined();
      expect(await lock(other, t.ref, "products")).toBeUndefined();
    });
  });

  describe("AC-13: pictures", () => {
    it("a match gives a picture to a product without one, never over another", async () => {
      const t = await makeTenant();
      await connect(t);
      const plain = await addSku(t, "PLAIN");
      const own = await addSku(t, "OWN", { imageUrl: "https://img.test/own.png" });
      const url = "https://img.test/a.png";
      await readStore(t, [variant("1", "PLAIN", url), variant("2", "OWN", url)]);
      expect([await imageOf(plain), await imageOf(own)]).toEqual([url, "https://img.test/own.png"]);
      // The store replaced its picture: ours follows, a picture from elsewhere does not.
      const next = "https://img.test/b.png";
      await readStore(t, [variant("1", "PLAIN", next), variant("2", "OWN", next)]);
      expect([await imageOf(plain), await imageOf(own)]).toEqual([
        next,
        "https://img.test/own.png",
      ]);
      await readStore(t, [variant("1", "PLAIN")]);
      expect(await imageOf(plain)).toBeNull();
    });
  });

  describe("AC-13: matching by hand and the open orders", () => {
    const orderOf = async (id: string) =>
      owner.transaction(async (tx) => ({
        order: (await tx.select().from(s.orders).where(eq(s.orders.id, id)))[0]!,
        lines: (
          await tx
            .select({ skuId: s.orderLines.skuId, variant: s.orderLines.externalVariantId })
            .from(s.orderLines)
            .where(eq(s.orderLines.orderId, id))
            .orderBy(asc(s.orderLines.lineNo))
        ).map((line) => [line.variant, line.skuId]),
        events: await tx.$count(s.orderEvents, eq(s.orderEvents.orderId, id)),
      }));
    const match = (t: Tenant, mappingId: string, skuId: string | null) =>
      as(t, (tx) => setMapping(tx, t.ref, { mappingId, skuId, userId: t.userId }));
    const place = (t: Tenant, ...variants: string[]) =>
      as(t, (tx) => createTestOrder(tx, dp, channelOrder(t, ...variants)));

    it("writes who matched what, and an event only for a match", async () => {
      const t = await makeTenant();
      await connect(t);
      const skuId = await addSku(t, "A");
      const { mappings } = await readStore(t, [variant("1", null, "https://img.test/a.png")]);
      const mappingId = mappings[0]!.id;
      expect(await match(t, mappingId, skuId)).toBe(true);
      expect(await match(t, mappingId, skuId)).toBe(false);
      expect(await imageOf(skuId)).toBe("https://img.test/a.png");
      expect(await match(t, mappingId, null)).toBe(true);
      const { audit, events, mappings: after } = await kept(t);
      expect(audit.slice(-2)).toEqual([
        { action: "sku_mapping.matched", details: { storeId: t.storeId, skuId }, actor: t.userId },
        {
          action: "sku_mapping.unmatched",
          details: { storeId: t.storeId, skuId },
          actor: t.userId,
        },
      ]);
      expect(events.filter((e) => e.type === "sku_mapping.matched")).toHaveLength(1);
      expect(after[0]).toMatchObject({ skuId: null, matchedBy: null, matchedAt: null });
    });

    it("an unmatch stays through every later reading, until a person matches again", async () => {
      const t = await makeTenant();
      await connect(t);
      const skuId = await addSku(t, "TEE-1");
      const variants = [variant("1", "TEE-1")];
      const { mappings } = await readStore(t, variants);
      const mappingId = mappings[0]!.id;
      expect(mappings[0]).toMatchObject({ skuId, matchedBy: null, autoMatch: true });
      await match(t, mappingId, null);
      for (let i = 0; i < 2; i++) {
        expect((await readStore(t, variants)).mappings).toMatchObject([
          { skuId: null, autoMatch: false },
        ]);
      }
      await match(t, mappingId, skuId);
      expect((await readStore(t, variants)).mappings).toMatchObject([
        { skuId, matchedBy: t.userId, autoMatch: true },
      ]);
    });

    it("refuses an archived product, another client's and an unknown one", async () => {
      const [t, other] = [await makeTenant(), await makeTenant()];
      await connect(t);
      const { mappings } = await readStore(t, [variant("1", null)]);
      const mappingId = mappings[0]!.id;
      const archived = await addSku(t, "OLD", { status: "archived", archivedAt: new Date() });
      const foreign = await addSku(other, "THEIRS");
      await expect(match(t, mappingId, archived)).rejects.toMatchObject({ code: "SKU_NOT_ACTIVE" });
      await expect(match(t, mappingId, foreign)).rejects.toMatchObject({ code: "SKU_NOT_FOUND" });
      await expect(match(t, randomUUID(), foreign)).rejects.toMatchObject({
        code: "MAPPING_NOT_FOUND",
      });
      expect((await kept(t)).mappings).toEqual(mappings);
    });

    it("gives the product to the open lines of that variant, once, and to no other order", async () => {
      const t = await makeTenant();
      await connect(t);
      const [a, b] = [await addSku(t, "A"), await addSku(t, "B")];
      const { mappings } = await readStore(t, [variant("1", null), variant("2", null)]);
      const [one, two] = mappings.map((m) => m.id) as [string, string];
      const waits = await place(t, "1", "2");
      const untouched = await place(t, "2");
      const cancelled = await as(t, (tx) =>
        createTestOrder(tx, dp, { ...channelOrder(t, "1"), status: "CANCELLED" }),
      );
      expect(waits.readinessBlockers).toEqual(["sku_unmapped"]);
      await match(t, one, a);
      const list = (mappingId?: string) =>
        as(t, (tx) =>
          listOrdersToMatch(tx, t.ref, { ...(mappingId && { mappingId }), after: null, limit: 9 }),
        );
      expect(await list(one)).toEqual([waits.id]);
      const apply = (orderId: string, mappingId?: string) =>
        as(t, (tx) => matchOrderToStore(tx, orderId, mappingId));
      expect(await apply(waits.id, one)).toBe(true);
      const matched = await orderOf(waits.id);
      expect(matched.lines).toEqual([
        ["1", a],
        ["2", null],
      ]);
      expect(matched.order.readinessBlockers).toEqual(["sku_unmapped"]);
      // A repeat, an order without that variant and a cancelled one change nothing.
      const quiet = [await orderOf(untouched.id), await orderOf(cancelled.id)];
      for (const id of [waits.id, untouched.id, cancelled.id])
        expect(await apply(id, one)).toBe(false);
      expect(await orderOf(waits.id)).toEqual(matched);
      expect([await orderOf(untouched.id), await orderOf(cancelled.id)]).toEqual(quiet);
      // The second product completes the order.
      await match(t, two, b);
      expect((await list(two)).sort()).toEqual([waits.id, untouched.id].sort());
      await apply(waits.id, two);
      expect((await orderOf(waits.id)).order).toMatchObject({
        status: "READY_TO_SHIP",
        readinessBlockers: [],
      });
      const [event] = await owner.transaction((tx) =>
        tx
          .select({ command: s.orderEvents.command, cause: s.orderEvents.cause })
          .from(s.orderEvents)
          .where(
            and(eq(s.orderEvents.orderId, waits.id), eq(s.orderEvents.toStatus, "READY_TO_SHIP")),
          ),
      );
      expect(event).toEqual({ command: "recheck", cause: "sku_mapping" });
    });

    it("another match replaces the product on the open lines, and an unmatch changes no order", async () => {
      const t = await makeTenant();
      await connect(t);
      const [a, b] = [await addSku(t, "A"), await addSku(t, "B")];
      const { mappings } = await readStore(t, [variant("1", "A")]);
      const mappingId = mappings[0]!.id;
      const order = await place(t, "1");
      await as(t, (tx) => matchOrderToStore(tx, order.id));
      expect((await orderOf(order.id)).lines).toEqual([["1", a]]);
      await match(t, mappingId, b);
      // The job of a whole reading leaves a line that has a product; the one of this match does not.
      expect(await as(t, (tx) => matchOrderToStore(tx, order.id))).toBe(false);
      expect(await as(t, (tx) => matchOrderToStore(tx, order.id, mappingId))).toBe(true);
      const now = await orderOf(order.id);
      expect(now.lines).toEqual([["1", b]]);
      await match(t, mappingId, null);
      expect(await as(t, (tx) => matchOrderToStore(tx, order.id, mappingId))).toBe(false);
      expect(await orderOf(order.id)).toEqual(now);
    });

    it("pages through the orders by id", async () => {
      const t = await makeTenant();
      await connect(t);
      await addSku(t, "A");
      await readStore(t, [variant("1", "A")]);
      const ids = [];
      for (let i = 0; i < 3; i++) ids.push((await place(t, "1", "1")).id);
      const next = (after: string | null) =>
        as(t, (tx) => listOrdersToMatch(tx, t.ref, { after, limit: 2 }));
      const first = await next(null);
      const rest = await next(first.at(-1)!);
      expect([...first, ...rest]).toEqual(ids.sort());
    });
  });

  it("a client user's scope sees no connection, and no scope sees another org's rows", async () => {
    const [t, other] = [await makeTenant(), await makeTenant()];
    await connect(t);
    await readStore(t, [variant("1", null)]);
    const [viewer] = await owner.transaction((tx) =>
      tx
        .insert(s.users)
        .values({
          orgId: t.orgId,
          email: `${randomUUID()}@a.test`,
          name: "W",
          role: "client_admin",
        })
        .returning(),
    );
    const counts = (scope: TenantScope) =>
      app.withScope(scope, async (tx) => [
        await tx.$count(s.storeConnections, inArray(s.storeConnections.storeId, [t.storeId])),
        await tx.$count(s.skuMappings, eq(s.skuMappings.storeId, t.storeId)),
      ]);
    expect(await counts(ALL_ORG(t.orgId))).toEqual([1, 1]);
    expect(await counts({ ...ALL_ORG(t.orgId), userId: viewer!.id })).toEqual([0, 1]);
    expect(await counts(ALL_ORG(other.orgId))).toEqual([0, 0]);
  });
});
