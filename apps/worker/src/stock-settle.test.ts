import { randomUUID } from "node:crypto";
import {
  applyOrderCommand,
  createDataProtection,
  Database,
  emitEvent,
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
import { type EventJob, type EventPayload, type EventType, jobs } from "@pns/shared";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { queueDefinitions } from "./queues";
import { setupQueues } from "./setup";
import { settleOrders, settleSku } from "./stock-settle";
import { startWorker } from "./worker";

// Integration (spec 0021): the two settle jobs as pns_app, and the whole way from an event in
// the outbox. Skipped locally without a database URL, never in CI.
const baseUrl = testBaseUrl();
const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
const [READY, AWAITING] = ["READY_TO_SHIP", "AWAITING_STOCK"];

it("both queues outlast a short outage, and end in the dead letters", () => {
  for (const { name } of [jobs.stockSettleOrder, jobs.stockSettleSku]) {
    expect(queueDefinitions.find((q) => q.name === name)?.options, name).toMatchObject({
      retryLimit: 12,
      retryBackoff: true,
      retryDelayMax: 900,
      deadLetter: "system.dead-letter",
    });
  }
});

describe.skipIf(!baseUrl && !process.env.CI)("the stock settle jobs (spec 0021)", () => {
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

  const event = <T extends EventType>(t: Tenant, type: T, payload: EventPayload<T>): EventJob => ({
    eventId: randomUUID(),
    queue: "q",
    orgId: t.orgId,
    clientId: t.clientId,
    type,
    payload,
  });
  const { signal } = new AbortController();
  const settleJobs = (...events: unknown[]) =>
    settleOrders(
      app,
      events.map((data) => ({ data, signal })),
      logger,
    );
  const asks = (t: Tenant, orderId: string) => event(t, "order.stock_needed", { orderId });
  const settleProduct = (ev: EventJob) => settleSku(app, ev, logger, reporter);
  const changed = (t: Tenant, skuId = t.x) => settleProduct(event(t, "stock.changed", { skuId }));
  const marked = async (ev: EventJob) =>
    (await pg.query("select 1 from processed_events where event_id = $1", [ev.eventId]))
      .rowCount === 1;
  const countOf = async (table: "order_events" | "reservations" | "outbox", t: Tenant) =>
    (
      await pg.query<{ n: number }>(`select count(*)::int as n from ${table} where org_id = $1`, [
        t.orgId,
      ])
    ).rows[0]!.n;
  const summary = () => logs.find((l) => l.message === "product stock settled")?.meta;

  describe("stock.settle-order", () => {
    it("AC-10: one event delivered 5 times gives one set of rows and one order event", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 5);
      const id = await order(t, [t.x, 2]);
      const ev = event(t, "order.imported", { orderId: id, storeId: t.storeId, source: "manual" });
      for (let i = 0; i < 5; i++) await settleJobs(ev);
      expect(await statuses([id])).toEqual([READY]);
      expect(await countOf("reservations", t)).toBe(1);
      expect(await countOf("order_events", t)).toBe(2);
      expect(logs.map((l) => l.meta)).toEqual([
        { orderId: id, outcome: "reserved" },
        ...Array<unknown>(4).fill({ orderId: id, outcome: "repeated" }),
      ]);
    });

    it("AC-11: a cancel delivered 5 times gives the stock back once", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 2);
      const id = await order(t, [t.x, 2]);
      await settleJobs(asks(t, id));
      await cancel(t, id);
      const before = await countOf("outbox", t);
      const ev = event(t, "order.cancelled", { orderId: id });
      for (let i = 0; i < 5; i++) await settleJobs(ev);
      expect(await reserved(t.x)).toBe(0);
      expect(await countOf("outbox", t)).toBe(before + 1);
    });

    it("AC-17: the first of five fails; the others are settled, and a repeat ends well", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 5);
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) ids.push(await order(t, [t.x, 1]));
      const batch = ids.map((id) => asks(t, id));
      const repair = await breakOrder(ids[0]!);
      try {
        await expect(settleJobs(...batch)).rejects.toThrow("1 orders could not be settled");
        expect(await statuses(ids)).toEqual(["NEW", READY, READY, READY, READY]);
        expect(await reserved(t.x)).toBe(4); // the failed one left no row behind
        expect(await marked(batch[0]!)).toBe(false);
        expect(logs[0]).toEqual({
          message: "order stock could not be settled",
          meta: { orderId: ids[0], error: expect.any(String) as string, code: "P0001" },
        });
      } finally {
        await repair();
      }
      await settleJobs(...batch);
      expect(await statuses(ids)).toEqual(Array(5).fill(READY));
      expect(await countOf("reservations", t)).toBe(5);
    });

    it("AC-17: a locked order fails after 3 seconds and blocks nothing", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 5);
      const [locked, free] = [await order(t, [t.x, 1]), await order(t, [t.x, 1])];
      await pg.query("begin");
      try {
        await pg.query("select 1 from orders where id = $1 for update", [locked]);
        await expect(settleJobs(asks(t, locked), asks(t, free))).rejects.toThrow("1 orders");
        expect(logs[0]?.meta).toMatchObject({ orderId: locked, code: "55P03" });
      } finally {
        await pg.query("rollback");
      }
      expect(await statuses([locked, free])).toEqual(["NEW", READY]);
      await settleJobs(asks(t, locked));
    }, 20_000);

    it("a job that can't be read, or names no client, fails alone", async () => {
      const t = await makeTenant();
      const id = await order(t, [t.x, 1]);
      await expect(
        settleJobs({ hello: "Jane" }, { ...asks(t, id), clientId: null }, asks(t, id)),
      ).rejects.toThrow("2 orders");
      expect(await statuses([id])).toEqual([AWAITING]);
    });

    it("AC-26: an event of one org reaches no order of another", async () => {
      const [t, other] = [await makeTenant(), await makeTenant()];
      await stock(other, other.x, 1);
      const id = await order(other, [other.x, 1]);
      await settleJobs({ ...asks(other, id), orgId: t.orgId, clientId: t.clientId });
      await settleJobs({ ...asks(other, id), clientId: t.clientId });
      expect(await statuses([id])).toEqual(["NEW"]);
      expect(await countOf("reservations", other)).toBe(0);
      expect(logs.map((l) => l.meta?.outcome)).toEqual(["skipped", "skipped"]);
    });

    it("ends between two orders at a shutdown", async () => {
      const t = await makeTenant();
      const id = await order(t, [t.x, 1]);
      const over = AbortSignal.abort(new Error("over"));
      await expect(
        settleOrders(app, [{ data: asks(t, id), signal: over }], logger),
      ).rejects.toThrow("over");
      expect(await statuses([id])).toEqual(["NEW"]);
    });
  });

  describe("stock.settle-sku fills waiting orders (AC-14)", () => {
    const waiting = async (t: Tenant, ...quantities: number[]) => {
      const ids: string[] = [];
      for (const quantity of quantities) {
        ids.push(await order(t, [t.x, quantity]));
        await settled(t, ids.at(-1)!);
      }
      return ids;
    };

    it("5 units for orders of 8, 3 and 3: the second is filled, 2 stay free", async () => {
      const t = await makeTenant();
      const ids = await waiting(t, 8, 3, 3);
      await stock(t, t.x, 5);
      await changed(t);
      expect(await statuses(ids)).toEqual([AWAITING, READY, AWAITING]);
      expect(await reserved(t.x)).toBe(3);
      expect(summary()).toEqual({ skuId: t.x, takenBack: 0, filled: 1, skipped: 2, failed: 0 });
    });

    it("stops when no unit is free, and leaves the later orders alone", async () => {
      const t = await makeTenant();
      const ids = await waiting(t, 1, 1, 1);
      await stock(t, t.x, 1);
      await changed(t);
      expect(await statuses(ids)).toEqual([READY, AWAITING, AWAITING]);
      expect(summary()).toMatchObject({ filled: 1, skipped: 0 });
    });

    it("250 waiting orders and 250 units give 250 Ready orders", async () => {
      const t = await makeTenant();
      const ids = await waiting(t, ...Array<number>(250).fill(1));
      await stock(t, t.x, 250);
      await changed(t);
      expect(new Set(await statuses(ids))).toEqual(new Set([READY]));
      expect(await reserved(t.x)).toBe(250);
    }, 60_000);

    it("a waiting order of a paused client becomes Ready", async () => {
      const t = await makeTenant();
      const ids = await waiting(t, 1);
      await pg.query("update clients set status = 'paused' where id = $1", [t.clientId]);
      await stock(t, t.x, 1);
      await changed(t);
      expect(await statuses(ids)).toEqual([READY]);
    });

    it("a lowered safety stock fills them; a change of another field does nothing", async () => {
      const t = await makeTenant();
      await pg.query("update skus set safety_stock = 5 where id = $1", [t.x]);
      await stock(t, t.x, 5);
      const ids = await waiting(t, 2);
      await pg.query("update skus set safety_stock = 3 where id = $1", [t.x]);
      const about = (...changedFields: ("name" | "safety_stock")[]) =>
        event(t, "sku.updated", { skuId: t.x, changedFields });
      const other = about("name");
      await settleProduct(other);
      expect(await statuses(ids)).toEqual([AWAITING]);
      expect(await marked(other)).toBe(true);
      expect(logs).toEqual([]);
      await settleProduct(about("name", "safety_stock"));
      expect(await statuses(ids)).toEqual([READY]);
    });

    it("AC-12: an order on hold gets nothing when stock arrives", async () => {
      const t = await makeTenant();
      const [id] = await waiting(t, 1);
      await command(t, { orderId: id!, command: { type: "hold", reason: "customer_request" } });
      await stock(t, t.x, 1);
      await changed(t);
      expect(await statuses([id!])).toEqual(["ON_HOLD"]);
      expect(await reserved(t.x)).toBe(0);
    });

    it("AC-17: one failing order among five; four are filled, the job fails unmarked", async () => {
      const t = await makeTenant();
      const ids = await waiting(t, 1, 1, 1, 1, 1);
      await stock(t, t.x, 5);
      const ev = event(t, "stock.changed", { skuId: t.x });
      const repair = await breakOrder(ids[1]!);
      try {
        await expect(settleProduct(ev)).rejects.toThrow("1 orders of the product");
        expect(await statuses(ids)).toEqual([READY, AWAITING, READY, READY, READY]);
        expect(await marked(ev)).toBe(false);
      } finally {
        await repair();
      }
      await settleProduct(ev);
      expect(await statuses(ids)).toEqual(Array(5).fill(READY));
      expect(await marked(ev)).toBe(true);
    });

    it("AC-26: an event that names another client's product touches nothing", async () => {
      const [t, other] = [await makeTenant(), await makeTenant()];
      const ids = await waiting(other, 1);
      await stock(other, other.x, 1);
      await settleProduct({
        ...event(other, "stock.changed", { skuId: other.x }),
        orgId: t.orgId,
      });
      await changed(t, other.x);
      expect(await statuses(ids)).toEqual([AWAITING]);
    });
  });

  describe("stock.settle-sku takes stock back (AC-15)", () => {
    it("6 on hand, 3 and 3 promised, 2 damaged: the newer order waits again", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 6);
      const ids = [await order(t, [t.x, 3]), await order(t, [t.x, 3])];
      for (const id of ids) await settled(t, id);
      await stock(t, t.x, -2);
      await changed(t);
      expect(await statuses(ids)).toEqual([READY, AWAITING]);
      expect(await reserved(t.x)).toBe(3);
      // One unit is free, which the order that gave back can't use.
      expect(summary()).toEqual({ skuId: t.x, takenBack: 1, filled: 0, skipped: 1, failed: 0 });
      expect(reports).toEqual([]);
    });

    it("goes on, newest first, until the rest fits; an order on hold stays on hold", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 4);
      await stock(t, t.y, 1);
      const ids = [
        await order(t, [t.x, 1]),
        await order(t, [t.x, 2]),
        await order(t, [t.x, 1], [t.y, 1]),
      ];
      for (const id of ids) await settled(t, id);
      await command(t, {
        orderId: ids[2]!,
        command: { type: "hold", reason: "customer_request" },
      });
      await stock(t, t.x, -3);
      await changed(t);
      expect(await statuses(ids)).toEqual([READY, AWAITING, "ON_HOLD"]);
      expect(await reserved(t.x)).toBe(1);
      const { rows } = await pg.query(
        "select payload->>'skuId' as sku from outbox where org_id = $1 and type = 'stock.released'",
        [t.orgId],
      );
      expect(rows).toEqual([{ sku: t.y }]);
    });

    it("AC-17: when the newest is locked, no older order gives back in its place", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 6);
      const ids = [await order(t, [t.x, 3]), await order(t, [t.x, 3])];
      for (const id of ids) await settled(t, id);
      await stock(t, t.x, -2);
      const ev = event(t, "stock.changed", { skuId: t.x });
      await pg.query("begin");
      try {
        await pg.query("select 1 from orders where id = $1 for update", [ids[1]]);
        await expect(settleProduct(ev)).rejects.toThrow("1 orders of the product");
      } finally {
        await pg.query("rollback");
      }
      expect(await statuses(ids)).toEqual([READY, READY]);
      expect(logs[0]?.meta).toMatchObject({ orderId: ids[1], code: "55P03" });
      expect(summary()).toEqual({ skuId: t.x, takenBack: 0, filled: 0, skipped: 0, failed: 1 });
      // Somebody can give the units back, only not now.
      expect(reports).toEqual([]);
      expect(await marked(ev)).toBe(false);
      await settleProduct(ev);
      expect(await statuses(ids)).toEqual([READY, AWAITING]);
      expect(await marked(ev)).toBe(true);
    }, 20_000);

    it("a cancelled order that still holds units gives them back first", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 2);
      const ids = [await order(t, [t.x, 1]), await order(t, [t.x, 1])];
      for (const id of ids) await settled(t, id);
      await cancel(t, ids[1]!);
      await stock(t, t.x, -1);
      await changed(t);
      expect(await statuses(ids)).toEqual([READY, "CANCELLED"]);
      expect(await reserved(t.x)).toBe(1);
    });

    it("says so when nobody can give the units back", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 1);
      const id = await order(t, [t.x, 1]);
      await settled(t, id);
      await stock(t, t.x, -1);
      const setStatus = (status: string) =>
        pg.query("update orders set status = $2 where id = $1", [id, status]);
      await setStatus("PROCESSING"); // in work: Phase 2 decides what a shortage does to it
      await changed(t);
      expect(reports).toEqual([
        { message: "stock reserved above the shelf", meta: { skuId: t.x } },
      ]);
      expect(await reserved(t.x)).toBe(1);
      await setStatus(READY);
      await changed(t);
      expect(await statuses([id])).toEqual([AWAITING]);
    });
  });

  /** What the tests before left in the outbox would run first. */
  const clearOutbox = () => pg.query("update outbox set sent_at = now() where sent_at is null");
  const runWorker = (consume = true) =>
    startWorker({
      consume,
      connectionString: tdb.appUrl,
      poolMax: 4,
      relayConnectionString: tdb.relayUrl,
      authConnectionString: tdb.authUrl,
      logger,
      reporter,
    });

  it("a backlog of products is worked off back to back, not one a second", async () => {
    const t = await makeTenant();
    await clearOutbox();
    // In the queue before anybody works on it, so the relay's pace plays no part.
    const sender = await runWorker(false);
    const count = 12;
    try {
      for (let i = 0; i < count; i++) {
        const ev = event(t, "stock.changed", { skuId: t.x });
        await sender.queue.send(jobs.stockSettleSku, { ...ev, queue: jobs.stockSettleSku.name });
      }
    } finally {
      await sender.stop();
    }
    const worker = await runWorker();
    try {
      await expect
        .poll(() => logs.filter((l) => l.message === "product stock settled").length, {
          timeout: 60_000,
          interval: 50,
        })
        .toBe(count);
    } finally {
      await worker.stop();
    }
    const { rows } = await pg.query<{ gap: number | null }>(
      `select extract(epoch from started_on - lag(started_on) over (order by started_on))::float8
                as gap
         from pgboss.job where name = $1 and data->>'orgId' = $2`,
      [jobs.stockSettleSku.name, t.orgId],
    );
    const gaps = rows.flatMap(({ gap }) => (gap === null ? [] : [gap]));
    expect(gaps).toHaveLength(count - 1);
    // A pause of a second would lie between every two of them, however fast or slow the machine
    // is. So one pair without it proves the point, and a slow runner can't fail this.
    expect(Math.min(...gaps)).toBeLessThan(0.8);
  }, 90_000);

  it("from the outbox to the orders: reserve, cancel, hand on, take back, dead letter", async () => {
    const t = await makeTenant();
    await clearOutbox();
    const worker = await runWorker();
    const becomes = (ids: string[], expected: unknown[]) =>
      expect.poll(() => statuses(ids), { timeout: 20_000, interval: 200 }).toEqual(expected);
    try {
      await stock(t, t.x, 3);
      const first = await order(t, [t.x, 3]);
      await becomes([first], [READY]);
      const [second, third] = [await order(t, [t.x, 2]), await order(t, [t.x, 1])];
      await becomes([second, third], [AWAITING, AWAITING]);
      await cancel(t, first); // its units go to the oldest that wait
      await becomes([second, third], [READY, READY]);
      await stock(t, t.x, -1);
      await becomes([second, third], [READY, AWAITING]);
      await stock(t, t.x, 1);
      await becomes([second, third], [READY, READY]);

      // A job out of retries names its queue.
      const { name } = jobs.stockSettleSku;
      await pg.query("update pgboss.queue set retry_limit = 0 where name = $1", [name]);
      const eventId = await app.withScope(t.scope, (tx) =>
        emitEvent(tx, { type: "stock.released", orgId: t.orgId, payload: { skuId: t.x } }),
      );
      await expect
        .poll(() => reports.find((r) => r.message === "job dead lettered")?.meta, {
          timeout: 20_000,
          interval: 200,
        })
        .toMatchObject({ queue: name, eventId });
    } finally {
      await worker.stop();
      await setupQueues(tdb.url);
    }
  }, 90_000);
});
