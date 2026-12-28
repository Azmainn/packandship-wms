import { randomUUID } from "node:crypto";
import {
  applyOrderCommand,
  createDataProtection,
  Database,
  MigratorDatabase,
  postStock,
  requestScanId,
  schema as s,
  settleOrderStock,
} from "@pns/db";
import {
  createTestDatabase,
  createTestOrder,
  ensureTestStockLocation,
  expectLedgerMatches,
  expectReservationsMatch,
  testBaseUrl,
  type TestDatabase,
  testKey,
} from "@pns/db/testing";
import { jobs } from "@pns/shared";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { queueDefinitions, scheduleDefinitions } from "./queues";
import { setupQueues } from "./setup";
import { sweepStock } from "./stock-sweep";
import { startWorker } from "./worker";

// Integration (spec 0021 AC-18): the sweeps that repeat what a lost message would have caused.
// Skipped locally without a database URL, never in CI.
const baseUrl = testBaseUrl();
const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
const [READY, AWAITING] = ["READY_TO_SHIP", "AWAITING_STOCK"];

it("one sweep every 5 minutes, one at 08:07 UTC, half an hour before the check", () => {
  expect(scheduleDefinitions).toContainEqual({
    name: jobs.stockSweepPending.name,
    cron: "*/5 * * * *",
  });
  expect(scheduleDefinitions).toContainEqual({
    name: jobs.stockSweepNightly.name,
    cron: "7 8 * * *",
  });
  for (const { name } of [jobs.stockSweepPending, jobs.stockSweepNightly]) {
    expect(queueDefinitions.find((q) => q.name === name)?.options).toMatchObject({
      retryLimit: 1,
      retryDelay: 60,
    });
  }
});

describe.skipIf(!baseUrl && !process.env.CI)("the stock sweeps (spec 0021)", () => {
  let tdb: TestDatabase;
  let owner: MigratorDatabase;
  let app: Database;
  let pg: Client;
  type Line = { message: string; meta: Record<string, unknown> | undefined };
  let logs: Line[] = [];
  let reports: Line[] = [];
  const say = (to: () => Line[]) => (message: string, meta?: Record<string, unknown>) =>
    void to().push({ message, meta });
  const logger = { info: say(() => logs), error: say(() => logs) };
  const reporter = { report: say(() => reports) };

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    await setupQueues(tdb.url);
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 2, applicationName: "t" });
    app = new Database({ connectionString: tdb.appUrl, poolMax: 6, applicationName: "t" });
    pg = new Client({ connectionString: tdb.url });
    await pg.connect();
  }, 30_000);
  beforeEach(() => {
    [logs, reports] = [[], []];
  });
  // Spec 0021 AC-19: after every test the orders, their rows and the shelf agree. Nothing this
  // feature logs or reports names a product or a customer.
  afterEach(async () => {
    expect(JSON.stringify([logs, reports])).not.toMatch(/Secret|Jane|Austin/);
    await expectLedgerMatches(owner);
    await expectReservationsMatch(owner);
  });
  afterAll(async () => {
    await pg?.end();
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  /** An org with one active client with stock control, its manual store and two products. */
  async function makeTenant() {
    return owner.transaction(async (tx) => {
      const [org] = await tx
        .insert(s.organizations)
        .values({ slug: `w-${randomUUID()}`, name: "O" })
        .returning();
      const orgId = org!.id;
      const [wh] = await tx
        .insert(s.warehouses)
        .values({ orgId, code: "W1", name: "W1" })
        .returning();
      const locationId = await ensureTestStockLocation(tx, wh!);
      const [user] = await tx
        .insert(s.users)
        .values({ orgId, email: `${randomUUID()}@a.test`, name: "U", role: "admin" })
        .returning();
      const [client] = await tx
        .insert(s.clients)
        .values({ orgId, warehouseId: wh!.id, code: "C1", name: "C1", status: "active" })
        .returning();
      const clientId = client!.id;
      const [store] = await tx
        .insert(s.stores)
        .values({ orgId, clientId, channel: "manual", name: "Manual and CSV" })
        .returning();
      const skus = await tx
        .insert(s.skus)
        .values(["A", "B"].map((sku) => ({ orgId, clientId, sku, name: "Secret name" })))
        .returning();
      const [x, y] = skus.map((k) => k.id) as [string, string];
      const scope = { orgId, clientIds: [clientId], userId: user!.id };
      return { orgId, clientId, storeId: store!.id, locationId, x, y, scope };
    });
  }
  type Tenant = Awaited<ReturnType<typeof makeTenant>>;

  /** Units onto the shelf, or off it when below zero. */
  const stock = (t: Tenant, skuId: string, units: number) =>
    app.withScope(t.scope, (tx) =>
      postStock(tx, {
        clientId: t.clientId,
        scanId: requestScanId(randomUUID()),
        lines: [
          {
            skuId,
            type: "adjustment",
            reasonCode: "count_correction",
            quantity: Math.abs(units),
            ...(units > 0 ? { toLocationId: t.locationId } : { fromLocationId: t.locationId }),
          },
        ],
      }),
    );
  let minute = 0;
  /** An order saved through the real import, a minute after the one before. */
  const order = async (t: Tenant, ...lines: [skuId: string, quantity: number][]) =>
    (
      await app.withScope(t.scope, (tx) =>
        createTestOrder(tx, dp, {
          storeId: t.storeId,
          order: {
            placedAt: new Date(Date.UTC(2026, 11, 1) + 60_000 * minute++),
            lines: lines.map(([skuId, quantity]) => ({ title: "Tee", quantity, skuId })),
          },
        }),
      )
    ).id;
  const command = (t: Tenant, input: Parameters<typeof applyOrderCommand>[1]) =>
    app.withScope(t.scope, (tx) => applyOrderCommand(tx, input, dp));
  const cancel = (t: Tenant, orderId: string) =>
    command(t, { orderId, command: { type: "cancel" }, note: { body: "Test cancel" } });
  const settled = (t: Tenant, orderId: string) =>
    app.withScope({ ...t.scope, userId: null }, (tx) => settleOrderStock(tx, orderId));
  const statuses = async (ids: string[]) => {
    const { rows } = await pg.query<{ id: string; status: string }>(
      "select id, status from orders where id = any($1)",
      [ids],
    );
    return ids.map((id) => rows.find((row) => row.id === id)?.status);
  };
  /** Units the product's active rows hold. */
  const reserved = async (skuId: string) =>
    (
      await pg.query<{ n: number }>(
        `select coalesce(sum(qty), 0)::int as n from reservations
          where sku_id = $1 and status = 'active'`,
        [skuId],
      )
    ).rows[0]!.n;
  /** Makes every write to one order's history fail, until the returned function runs. */
  async function breakOrder(orderId: string): Promise<() => Promise<unknown>> {
    const name = `break_${randomUUID().replaceAll("-", "")}`;
    await pg.query(
      `create function ${name}() returns trigger language plpgsql as
         $$ begin raise exception 'broken on purpose'; end $$`,
    );
    await pg.query(
      `create trigger ${name} before insert on order_events for each row
         when (new.order_id = '${orderId}') execute function ${name}()`,
    );
    return () => pg.query(`drop function ${name}() cascade`);
  }

  /** What an old relay leaves behind: every event marked sent, and no job for it. */
  const loseMessages = () => pg.query("update outbox set sent_at = now() where sent_at is null");
  /** Makes these orders look untouched since then: the sweeps leave alone what just changed. */
  const age = async (ids: string[], since = "1 hour") => {
    await pg.query("alter table orders disable trigger orders_set_updated_at");
    await pg.query("update orders set updated_at = now() - $2::interval where id = any($1)", [
      ids,
      since,
    ]);
    await pg.query("alter table orders enable trigger orders_set_updated_at");
  };
  const pending = (max?: number) =>
    sweepStock(app, tdb.relayUrl, ["pending"], { logger, ...(max && { max }) });
  const nightly = () => sweepStock(app, tdb.relayUrl, ["stale", "awaiting"], { logger });
  const done = () => logs.filter((l) => l.message === "stock sweep done").map((l) => l.meta);

  it("the first deploy, or a deploy with two versions: events marked sent without a job", async () => {
    const [t, other] = [await makeTenant(), await makeTenant()];
    await stock(t, t.x, 2);
    await stock(other, other.x, 1);
    const ids = [await order(t, [t.x, 1]), await order(t, [t.x, 1]), await order(t, [t.x, 1])];
    const foreign = await order(other, [other.x, 1]);
    // Oldest first by the time the order was placed, not by the time it came in.
    await pg.query("update orders set placed_at = '2026-11-01Z' where id = $1", [ids[2]]);
    await loseMessages();
    await age([...ids, foreign]);
    await pending();
    expect(await statuses(ids)).toEqual([READY, AWAITING, READY]);
    expect(await statuses([foreign])).toEqual([READY]);
    expect(done()).toEqual([
      { kind: "pending", seen: 4, reserved: 3, short: 1, released: 0, failed: 0 },
    ]);
  });

  it("leaves alone an order that changed under 2 minutes ago or has another gap, and stops at max", async () => {
    const t = await makeTenant();
    await stock(t, t.x, 9);
    const fresh = await order(t, [t.x, 1]);
    const ids = [await order(t, [t.x, 1]), await order(t, [t.x, 1])];
    const gap = await app.withScope(t.scope, (tx) =>
      createTestOrder(tx, dp, { storeId: t.storeId }),
    );
    await age([...ids, gap.id], "3 minutes");
    await pending(1);
    expect(await statuses([fresh, ...ids, gap.id])).toEqual(["NEW", READY, "NEW", "NEW"]);
    await pending();
    expect(await statuses([fresh, ...ids, gap.id])).toEqual(["NEW", READY, READY, "NEW"]);
  });

  it("a failing order is logged and left for the next run, and the rest go on", async () => {
    const t = await makeTenant();
    await stock(t, t.x, 3);
    const ids = [await order(t, [t.x, 1]), await order(t, [t.x, 1]), await order(t, [t.x, 1])];
    await age(ids);
    const repair = await breakOrder(ids[0]!);
    try {
      await pending();
      expect(await statuses(ids)).toEqual(["NEW", READY, READY]);
      expect(done()[0]).toMatchObject({ seen: 3, reserved: 2, failed: 1 });
      expect(logs[0]?.meta).toMatchObject({ orderId: ids[0], code: "P0001" });
    } finally {
      await repair();
    }
    await pending();
    expect(await statuses(ids)).toEqual(Array(3).fill(READY));
  });

  it("more orders than one page holds are all answered", async () => {
    const t = await makeTenant();
    await stock(t, t.x, 230);
    const ids: string[] = [];
    for (let i = 0; i < 230; i++) ids.push(await order(t, [t.x, 1]));
    // All placed at one moment, so the place in the list needs the id too.
    await pg.query("update orders set placed_at = '2026-11-01Z' where id = any($1)", [ids]);
    await age(ids);
    await pending();
    expect(new Set(await statuses(ids))).toEqual(new Set([READY]));
  }, 60_000);

  it("the nightly sweep heals a lost cancel, a wrong answer and lost arrivals", async () => {
    const t = await makeTenant();
    await stock(t, t.x, 2);
    await stock(t, t.y, 1);
    // A cancel whose message was lost still holds 2 units.
    const cancelled = await order(t, [t.x, 2]);
    await settled(t, cancelled);
    await cancel(t, cancelled);
    // An order that says reserved and holds nothing.
    const wrong = await order(t, [t.y, 1]);
    await command(t, { orderId: wrong, command: { type: "stock_reserved" } });
    // One that waits beside those units.
    const waits = await order(t, [t.x, 1]);
    await settled(t, waits);
    expect(await statuses([waits])).toEqual([AWAITING]);
    await loseMessages();
    await expect(expectReservationsMatch(owner)).rejects.toThrow("differ from the orders");
    await nightly();
    expect(await reserved(t.x)).toBe(2); // too young to be called stale
    await age([cancelled, wrong, waits]);
    logs = [];
    await nightly();
    expect(await statuses([cancelled, wrong, waits])).toEqual(["CANCELLED", READY, READY]);
    expect([await reserved(t.x), await reserved(t.y)]).toEqual([1, 1]);
    expect(done()).toMatchObject([
      { kind: "stale", seen: 2, reserved: 1, released: 1, failed: 0 },
      { kind: "awaiting", reserved: 1, failed: 0 },
    ]);
  });

  it("the app login can't list orders over every org, and an unknown kind is refused", async () => {
    const t = await makeTenant();
    for (const statement of [
      "select * from app.orders_to_settle('pending', null, null, 10)",
      "select * from app.stock_reservation_differences()",
    ]) {
      await expect(app.withScope(t.scope, (tx) => tx.execute(statement))).rejects.toMatchObject({
        cause: { message: expect.stringMatching(/permission denied for function/) as string },
      });
    }
    await expect(sweepStock(app, tdb.relayUrl, ["other" as "stale"], { logger })).rejects.toThrow(
      "unknown kind",
    );
  });

  it("ends between two orders at a shutdown, and leaves no connection open", async () => {
    const t = await makeTenant();
    const id = await order(t, [t.x, 1]);
    await age([id]);
    const signal = AbortSignal.abort(new Error("over"));
    await expect(sweepStock(app, tdb.relayUrl, ["pending"], { logger, signal })).rejects.toThrow(
      "over",
    );
    expect(await statuses([id])).toEqual(["NEW"]);
    await expect
      .poll(
        async () =>
          (
            await pg.query(
              `select 1 from pg_stat_activity
                where datname = current_database() and application_name = 'pns-stock-sweep'`,
            )
          ).rowCount,
      )
      .toBe(0);
  });

  it("both run from their queues", async () => {
    const t = await makeTenant();
    await stock(t, t.x, 2);
    const [lost, waits] = [await order(t, [t.x, 1]), await order(t, [t.x, 1])];
    await command(t, { orderId: waits, command: { type: "stock_short" } });
    await loseMessages();
    await age([lost]);
    const worker = await startWorker({
      connectionString: tdb.appUrl,
      poolMax: 4,
      relayConnectionString: tdb.relayUrl,
      authConnectionString: tdb.authUrl,
      logger,
      reporter,
    });
    try {
      await worker.queue.send(jobs.stockSweepPending, {});
      await worker.queue.send(jobs.stockSweepNightly, {});
      await expect
        .poll(() => statuses([lost, waits]), { timeout: 20_000, interval: 200 })
        .toEqual([READY, READY]);
    } finally {
      await worker.stop();
    }
  }, 60_000);
});
