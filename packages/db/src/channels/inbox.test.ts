import { randomUUID } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDataProtection,
  Database,
  findWebhookStore,
  finishWebhook,
  giveUpWebhook,
  MigratorDatabase,
  purgeWebhook,
  type ReceivedWebhook,
  readWaitingWebhook,
  receiveWebhook,
  removeUninstalledStore,
  reportUnreadable,
  schema as s,
  type StoreRef,
  type TenantScope,
  type Tx,
} from "../index";
import { createTestDatabase, testBaseUrl, testKey } from "../testing";

// Integration (spec 0026 AC-1 to AC-3, AC-9, AC-16): the messages of a store, and the three
// functions of migration 0020 that look past row level security. Made up shops. Skipped locally
// without a database URL, never in CI.
const baseUrl = testBaseUrl();
const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
const CONNECTED = new Date("2026-12-10T12:00:00Z");

describe.skipIf(!baseUrl && !process.env.CI)("the messages of a store (spec 0026)", () => {
  let tdb: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: MigratorDatabase;
  let app: Database;

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 4, applicationName: "t" });
    app = new Database({ connectionString: tdb.appUrl, poolMax: 6, applicationName: "t" });
  }, 30_000);
  afterAll(async () => {
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  /** An org with an active, shipping only client, a product and a connected Shopify store. */
  async function makeTenant({ shippingOnly = true } = {}) {
    return owner.transaction(async (tx) => {
      const [org] = await tx
        .insert(s.organizations)
        .values({ slug: `b-${randomUUID()}`, name: "O" })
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
          shippingOnly,
        })
        .returning();
      const clientId = client!.id;
      const [store] = await tx
        .insert(s.stores)
        .values({
          orgId,
          clientId,
          channel: "shopify",
          name: "Shop",
          shopDomain: `${randomUUID()}.myshopify.com`,
        })
        .returning();
      const storeId = store!.id;
      const later = new Date(Date.now() + 3_600_000);
      await tx.insert(s.storeConnections).values({
        orgId,
        clientId,
        storeId,
        appClientId: "id",
        appSecretEnc: dp.encryptField(
          "made-up",
          `${orgId}:store_connections:${storeId}:app_secret`,
        ),
        accessTokenEnc: "x",
        accessTokenExpiresAt: later,
        refreshTokenEnc: "x",
        refreshTokenExpiresAt: later,
        connectedAt: CONNECTED,
      });
      const [sku] = await tx
        .insert(s.skus)
        .values({ orgId, clientId, sku: "TEE", name: "Tee" })
        .returning();
      const ref: StoreRef = { orgId, clientId, storeId };
      return { ref, userId: user!.id, skuId: sku!.id };
    });
  }
  type Tenant = Awaited<ReturnType<typeof makeTenant>>;

  const as = <T>(t: Tenant, fn: (tx: Tx) => Promise<T>, userId: string | null = t.userId) =>
    app.withScope({ orgId: t.ref.orgId, clientIds: "all", userId }, fn);
  /** As the job imports an order: its own client only, and nobody in person. */
  const asJob = <T>(t: Tenant, fn: (tx: Tx) => Promise<T>) => {
    const scope: TenantScope = {
      orgId: t.ref.orgId,
      clientIds: [t.ref.clientId],
      userId: null,
    };
    return app.withScope(scope, fn);
  };
  const own = async <T extends Record<string, unknown>>(text: ReturnType<typeof sql>) =>
    (await owner.transaction((tx) => tx.execute<T>(text))).rows;

  const message = (over: Partial<ReceivedWebhook> = {}): ReceivedWebhook => ({
    webhookId: randomUUID(),
    eventId: "e-1",
    topic: "orders/create",
    triggeredAt: new Date("2026-12-20T10:00:00Z"),
    apiVersion: "2026-10",
    payload: '{"id":1,"note":"Zelda Quillfeather"}',
    ...over,
  });
  const receive = (t: Tenant, input: ReceivedWebhook) =>
    asJob(t, (tx) => receiveWebhook(tx, dp, t.ref, input));
  const inboxOf = (t: Tenant) =>
    owner.transaction((tx) =>
      tx
        .select()
        .from(s.webhookInbox)
        .where(eq(s.webhookInbox.storeId, t.ref.storeId))
        .orderBy(asc(s.webhookInbox.receivedAt)),
    );
  const exceptionsOf = (t: Tenant) =>
    owner.transaction((tx) =>
      tx.select().from(s.exceptions).where(eq(s.exceptions.storeId, t.ref.storeId)),
    );
  const domainOf = async (t: Tenant) =>
    (
      await own<{ d: string }>(
        sql`select shop_domain::text as d from stores where id = ${t.ref.storeId}`,
      )
    )[0]!.d;

  it("AC-1: finds a store by its exact domain, in any case, and nothing else", async () => {
    const [t, other] = [await makeTenant(), await makeTenant()];
    const domain = await domainOf(t);
    const found = { ref: t.ref, appSecret: "made-up" };
    expect(await findWebhookStore(app, dp, domain)).toEqual(found);
    expect(await findWebhookStore(app, dp, domain.toUpperCase())).toEqual(found);
    for (const wrong of [
      "",
      "%",
      domain.slice(1),
      domain.replace("myshopify.com", "%"),
      `${domain} `,
      "unknown.myshopify.com",
      "' or 1=1 --",
    ]) {
      expect(await findWebhookStore(app, dp, wrong), wrong).toBeUndefined();
    }
    await own(sql`delete from store_connections where store_id = ${other.ref.storeId}`);
    expect(await findWebhookStore(app, dp, await domainOf(other))).toBeUndefined();
  });

  it("AC-2: the same message five times, also at once, is one row and one event", async () => {
    const t = await makeTenant();
    const input = message();
    const stored = await Promise.all(Array.from({ length: 5 }, () => receive(t, input)));
    expect(stored.filter(Boolean)).toHaveLength(1);
    const rows = await inboxOf(t);
    expect(rows).toMatchObject([
      {
        ...t.ref,
        webhookId: input.webhookId,
        eventId: "e-1",
        topic: "orders/create",
        apiVersion: "2026-10",
        triggeredAt: input.triggeredAt,
        status: "received",
        attempts: 0,
      },
    ]);
    expect(rows[0]!.payloadEnc).not.toContain("Quillfeather");
    const events = await owner.transaction((tx) =>
      tx.select().from(s.outbox).where(eq(s.outbox.orgId, t.ref.orgId)),
    );
    expect(events.map(({ type, payload }) => ({ type, payload }))).toEqual([
      { type: "webhook.received", payload: { storeId: t.ref.storeId, inboxId: rows[0]!.id } },
    ]);
    // The id is unique per store: another store may send the same one.
    const other = await makeTenant();
    expect(await receive(other, input)).toBe(true);
  });

  it("AC-9: a try that failed may come again, and what is over stays over", async () => {
    const t = await makeTenant();
    await receive(t, message());
    const { id } = (await inboxOf(t))[0]!;
    const read = () => asJob(t, (tx) => readWaitingWebhook(tx, dp, id));
    expect(await read()).toMatchObject({
      topic: "orders/create",
      payload: '{"id":1,"note":"Zelda Quillfeather"}',
    });
    await asJob(t, (tx) => finishWebhook(tx, id, { status: "failed", errorCode: "UNAVAILABLE" }));
    expect(await inboxOf(t)).toMatchObject([
      { status: "failed", attempts: 1, lastErrorCode: "UNAVAILABLE", processedAt: null },
    ]);
    expect(await read()).toBeDefined();
    await asJob(t, (tx) => finishWebhook(tx, id, { status: "done" }));
    const done = await inboxOf(t);
    expect(done).toMatchObject([{ status: "done", attempts: 2, lastErrorCode: null }]);
    expect(done[0]!.processedAt).not.toBeNull();
    expect(await read()).toBeUndefined();
    await asJob(t, (tx) => finishWebhook(tx, id, { status: "failed", errorCode: "X" }));
    expect(await inboxOf(t)).toEqual(done);
  });

  it("AC-9: what we give up on is one open row per order", async () => {
    const t = await makeTenant();
    for (let i = 0; i < 2; i++) await receive(t, message());
    for (const { id } of await inboxOf(t)) {
      const over = { inboxId: id, sourceRef: "77", errorCode: "BLOCKED" };
      await asJob(t, (tx) => giveUpWebhook(tx, t.ref, over));
    }
    await asJob(t, (tx) => reportUnreadable(tx, t.ref, "78"));
    expect((await inboxOf(t)).map((r) => [r.status, r.lastErrorCode])).toEqual([
      ["dead", "BLOCKED"],
      ["dead", "BLOCKED"],
    ]);
    expect(
      (await exceptionsOf(t)).map((e) => [e.kind, e.sourceRef, e.timesSeen, e.details]).sort(),
    ).toEqual([
      ["order_unreadable", "78", 1, { errorCode: "BAD_INPUT" }],
      ["webhook_dead", "77", 2, { errorCode: "BLOCKED" }],
    ]);
  });

  it("AC-3: an uninstall wipes the tokens, unless it is from before the last connect", async () => {
    const t = await makeTenant();
    const state = async () =>
      (
        await own<Record<string, unknown>>(
          sql`select s.status, c.access_token_enc is null as wiped, c.last_error_code as code
              from stores s join store_connections c on c.store_id = s.id
             where s.id = ${t.ref.storeId}`,
        )
      )[0];
    const remove = (triggeredAt: Date | null) =>
      as(t, (tx) => removeUninstalledStore(tx, t.ref, triggeredAt), null);
    expect(await remove(new Date(CONNECTED.getTime() - 1))).toBe(false);
    expect(await state()).toEqual({ status: "active", wiped: false, code: null });
    expect(await remove(new Date(CONNECTED.getTime() + 1))).toBe(true);
    expect(await state()).toEqual({
      status: "disconnected",
      wiped: true,
      code: "APP_UNINSTALLED",
    });
    expect(await exceptionsOf(t)).toMatchObject([
      { kind: "store_disconnected", details: { errorCode: "APP_UNINSTALLED" }, resolvedAt: null },
    ]);
    const audit = await owner.transaction((tx) =>
      tx.select().from(s.auditLog).where(eq(s.auditLog.orgId, t.ref.orgId)),
    );
    expect(audit).toMatchObject([
      { action: "store.status_changed", details: { from: "active", to: "disconnected" } },
    ]);
  });

  describe("AC-16 and the finders", () => {
    const asLogin = async <T>(role: "relay" | "app", fn: (c: Client) => Promise<T>) => {
      const c = new Client({ connectionString: role === "relay" ? tdb.relayUrl : tdb.appUrl });
      await c.connect();
      try {
        return await fn(c);
      } finally {
        await c.end();
      }
    };

    it("lists the payloads received before a time, over every org, and empties each once", async () => {
      const [t, other] = [await makeTenant(), await makeTenant()];
      for (const tenant of [t, t, other]) await receive(tenant, message());
      const inbox = await inboxOf(t);
      const [old, young] = [inbox[0]!, inbox[1]!];
      const foreign = (await inboxOf(other))[0]!;
      await own(
        sql`update webhook_inbox set received_at = '2026-01-01Z' where id in (${old.id}, ${foreign.id})`,
      );
      const before = new Date("2026-02-01Z");
      const due = (after: string | null, limit: number) =>
        asLogin(
          "relay",
          async (c) =>
            (
              await c.query<{ org_id: string; client_id: string; webhook_id: string }>(
                "select * from app.webhooks_to_purge($1, $2::uuid, $3)",
                [before, after, limit],
              )
            ).rows,
        );
      const ids = [old.id, foreign.id].sort();
      expect((await due(null, 100)).map((r) => r.webhook_id)).toEqual(ids);
      expect((await due(ids[0]!, 100)).map((r) => r.webhook_id)).toEqual([ids[1]]);
      expect(await due(null, 1)).toHaveLength(1);

      const purge = (id: string) => asJob(t, (tx) => purgeWebhook(tx, id, before));
      expect([await purge(old.id), await purge(old.id), await purge(young.id)]).toEqual([
        true,
        false,
        false,
      ]);
      // Another org's is not there for this scope.
      expect(await purge(foreign.id)).toBe(false);
      expect((await inboxOf(t)).map((r) => r.payloadEnc === null)).toEqual([true, false]);
      expect((await inboxOf(t))[0]).toMatchObject({ topic: "orders/create", status: "received" });
      expect((await due(null, 100)).map((r) => r.webhook_id)).toEqual([foreign.id]);
    });

    it("AC-12: only active stores with a token and a client that is not archived are polled", async () => {
      const stores = [];
      for (let i = 0; i < 6; i++) stores.push(await makeTenant());
      const [a, b, paused, off, noToken, archived] = stores as [
        Tenant,
        Tenant,
        Tenant,
        Tenant,
        Tenant,
        Tenant,
      ];
      await own(sql`update stores set status = 'paused' where id = ${paused.ref.storeId}`);
      await own(sql`update stores set status = 'disconnected' where id = ${off.ref.storeId}`);
      await own(
        sql`update store_connections set access_token_enc = null, access_token_expires_at = null,
                   refresh_token_enc = null, refresh_token_expires_at = null
             where store_id = ${noToken.ref.storeId}`,
      );
      await own(
        sql`update clients set status = 'archived', archived_at = now()
             where id = ${archived.ref.clientId}`,
      );
      const mine = new Set(stores.map((t) => t.ref.storeId));
      const rows = await asLogin("relay", async (c) =>
        (
          await c.query<{ org_id: string; client_id: string; store_id: string }>(
            "select * from app.stores_to_poll(null, 1000)",
          )
        ).rows.filter((r) => mine.has(r.store_id)),
      );
      expect(rows).toEqual(
        [a, b]
          .map(({ ref }) => ({
            org_id: ref.orgId,
            client_id: ref.clientId,
            store_id: ref.storeId,
          }))
          .sort((x, y) => (x.store_id < y.store_id ? -1 : 1)),
      );
    });

    it("each login runs only its own function", async () => {
      const refused = (c: Client, text: string) =>
        c.query(text).then(
          () => "no error",
          (error: { code?: string }) => error.code,
        );
      await asLogin("app", async (c) => {
        expect(await refused(c, "select * from app.stores_to_poll(null, 1)")).toBe("42501");
        expect(await refused(c, "select * from app.webhooks_to_purge(now(), null, 1)")).toBe(
          "42501",
        );
      });
      await asLogin("relay", async (c) => {
        expect(await refused(c, "select * from app.webhook_store('x')")).toBe("42501");
      });
    });
  });

  it("AC-17: another org and a client user see no message; nobody changes what one said", async () => {
    const [t, other] = [await makeTenant(), await makeTenant()];
    await receive(t, message());
    const [viewer] = await own<{ id: string }>(
      sql`insert into users (org_id, email, name, role)
          values (${t.ref.orgId}, ${`${randomUUID()}@a.test`}, 'V', 'client_admin') returning id`,
    );
    const seen = (scope: TenantScope) =>
      app.withScope(scope, (tx) => tx.select().from(s.webhookInbox));
    const { orgId, clientId } = t.ref;
    expect(await seen({ orgId, clientIds: [clientId], userId: t.userId })).toHaveLength(1);
    expect(await seen({ orgId, clientIds: [clientId], userId: viewer!.id })).toEqual([]);
    expect(await seen({ orgId, clientIds: [], userId: t.userId })).toEqual([]);
    expect(await seen({ orgId: other.ref.orgId, clientIds: "all", userId: other.userId })).toEqual(
      [],
    );
    await expect(
      asJob(t, (tx) => tx.update(s.webhookInbox).set({ topic: "x" })),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    await expect(asJob(t, (tx) => tx.delete(s.webhookInbox))).rejects.toMatchObject({
      cause: { code: "42501" },
    });
  });
});
