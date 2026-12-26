import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  applyOrderCommand,
  createDataProtection,
  Database,
  emitEvent,
  MigratorDatabase,
  schema as s,
} from "@pns/db";
import { createTestDatabase, createTestOrder, testBaseUrl, testKey } from "@pns/db/testing";
import { jobs, type EventJob } from "@pns/shared";
import { recheckClientOrders } from "./orders-recheck";
import { setupQueues } from "./setup";
import { startWorker } from "./worker";

// Integration (spec 0013 AC-19): the recheck of a client's waiting orders, as pns_app.
const baseUrl = testBaseUrl();
const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
const QUEUE = jobs.ordersRecheckClient.name;

describe.skipIf(!baseUrl && !process.env.CI)("orders.recheck-client (spec 0013)", () => {
  let tdb: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: MigratorDatabase;
  let app: Database;
  let pg: Client;
  let logs: { message: string; meta: Record<string, unknown> | undefined }[] = [];
  const logger = {
    info: (message: string, meta?: Record<string, unknown>) => void logs.push({ message, meta }),
    error: (message: string, meta?: Record<string, unknown>) => void logs.push({ message, meta }),
  };

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    await setupQueues(tdb.url);
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 1, applicationName: "t" });
    app = new Database({ connectionString: tdb.appUrl, poolMax: 3, applicationName: "t" });
    pg = new Client({ connectionString: tdb.url });
    await pg.connect();
  }, 30_000);
  beforeEach(() => {
    logs = [];
  });
  afterAll(async () => {
    await pg?.end();
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  /** An org with one onboarding client, its manual store, a SKU and a staff user. */
  async function makeTenant(shippingOnly: boolean) {
    return owner.transaction(async (tx) => {
      const [org] = await tx
        .insert(s.organizations)
        .values({ slug: `o-${randomUUID()}`, name: "O" })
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
        .values({ orgId, warehouseId: wh!.id, code: "C1", name: "C1", shippingOnly })
        .returning();
      const clientId = client!.id;
      const [store] = await tx
        .insert(s.stores)
        .values({ orgId, clientId, channel: "manual", name: "Manual and CSV" })
        .returning();
      const [sku] = await tx
        .insert(s.skus)
        .values({ orgId, clientId, sku: "TEE", name: "Tee" })
        .returning();
      return {
        orgId,
        clientId,
        storeId: store!.id,
        skuId: sku!.id,
        scope: { orgId, clientIds: [clientId], userId: user!.id },
      };
    });
  }
  type Tenant = Awaited<ReturnType<typeof makeTenant>>;

  /** `count` waiting orders; the first in the answer is the newest. */
  const waiting = (t: Tenant, count: number) =>
    app.withScope(t.scope, async (tx) => {
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        const order = await createTestOrder(tx, dp, {
          storeId: t.storeId,
          order: {
            placedAt: new Date(Date.UTC(2026, 11, 1) - i * 60_000),
            lines: [{ title: "Tee", quantity: 1, skuId: t.skuId }],
          },
        });
        ids.push(order.id);
      }
      return ids;
    });
  const setStatus = (t: Tenant, status: string) =>
    pg.query("update clients set status = $2 where id = $1", [t.clientId, status]);
  const event = (t: Tenant, to: "active" | "paused" = "active"): EventJob => ({
    eventId: randomUUID(),
    queue: QUEUE,
    orgId: t.orgId,
    clientId: t.clientId,
    type: "client.status_changed",
    payload: { clientId: t.clientId, from: "onboarding", to },
  });
  const statuses = async (ids: string[]) => {
    const { rows } = await pg.query<{ id: string; status: string }>(
      "select id, status from orders where id = any($1)",
      [ids],
    );
    return ids.map((id) => rows.find((row) => row.id === id)?.status);
  };
  const eventCount = async (t: Tenant) =>
    (
      await pg.query<{ n: number }>(
        "select count(*)::int as n from order_events where org_id = $1",
        [t.orgId],
      )
    ).rows[0]!.n;
  const marked = async (ev: EventJob) =>
    (
      await pg.query("select 1 from processed_events where consumer = $1 and event_id = $2", [
        QUEUE,
        ev.eventId,
      ])
    ).rowCount === 1;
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

  it("a shipping only client's waiting orders become Ready, once", async () => {
    const t = await makeTenant(true);
    const ids = await waiting(t, 3);
    expect(await statuses(ids)).toEqual(["NEW", "NEW", "NEW"]);
    await setStatus(t, "active");
    const ev = event(t);
    await recheckClientOrders(app, ev, logger);
    expect(await statuses(ids)).toEqual(Array(3).fill("READY_TO_SHIP"));
    expect(await marked(ev)).toBe(true);
    expect(logs).toEqual([
      {
        message: "client orders rechecked",
        meta: { clientId: t.clientId, moved: 3, failed: 0 },
      },
    ]);
    const { rows } = await pg.query(
      `select distinct command, cause, actor_kind from order_events
        where org_id = $1 and order_version = 2`,
      [t.orgId],
    );
    expect(rows).toEqual([{ command: "recheck", cause: "client_change", actor_kind: "system" }]);

    const before = await eventCount(t);
    await recheckClientOrders(app, ev, logger); // the same event delivered again
    expect(await eventCount(t)).toBe(before);
  });

  it("a stock control client's orders each ask for stock, oldest first", async () => {
    const t = await makeTenant(false);
    const newestFirst = await waiting(t, 3);
    await setStatus(t, "active");
    const ev = event(t);
    const asked = async () =>
      (
        await pg.query<{ id: string }>(
          `select payload->>'orderId' as id from outbox
            where org_id = $1 and type = 'order.stock_needed' order by occurred_at, id`,
          [t.orgId],
        )
      ).rows.map((row) => row.id);
    await recheckClientOrders(app, ev, logger);
    expect(await statuses(newestFirst)).toEqual(["NEW", "NEW", "NEW"]);
    expect(await asked()).toEqual([...newestFirst].reverse());
    // Delivered again: they still want stock, and have already asked.
    await recheckClientOrders(app, ev, logger);
    expect(await asked()).toEqual([...newestFirst].reverse());
  });

  it("a held order stays held and loses the reason Client not active", async () => {
    const t = await makeTenant(true);
    const [id] = await waiting(t, 1);
    await app.withScope(t.scope, (tx) =>
      applyOrderCommand(tx, {
        orderId: id!,
        command: { type: "hold", reason: "customer_request" },
      }),
    );
    await setStatus(t, "active");
    await recheckClientOrders(app, event(t), logger);
    const { rows } = await pg.query(
      "select status, hold_reason, readiness_blockers from orders where id = $1",
      [id],
    );
    expect(rows).toEqual([
      { status: "ON_HOLD", hold_reason: "customer_request", readiness_blockers: [] },
    ]);
  });

  it("a release that overlaps the activation is not missed", async () => {
    const t = await makeTenant(true);
    const [id] = await waiting(t, 1);
    await app.withScope(t.scope, (tx) =>
      applyOrderCommand(tx, {
        orderId: id!,
        command: { type: "hold", reason: "customer_request" },
      }),
    );
    let job: Promise<void> | undefined;
    await app.withScope(t.scope, async (tx) => {
      // Decided while the client is still inactive, and not committed yet.
      const released = await applyOrderCommand(tx, {
        orderId: id!,
        command: { type: "release" },
        expectedVersion: 2,
      });
      expect(released.order.status).toBe("NEW");
      await setStatus(t, "active");
      job = recheckClientOrders(app, event(t), logger);
      await expect
        .poll(
          async () =>
            (
              await pg.query(
                `select 1 from pg_stat_activity
                  where datname = current_database() and wait_event_type = 'Lock'`,
              )
            ).rowCount,
          { timeout: 5_000 },
        )
        .toBe(1);
    });
    await job;
    expect(await statuses([id!])).toEqual(["READY_TO_SHIP"]);
  });

  it("any other status changes nothing and is marked handled", async () => {
    const t = await makeTenant(true);
    const ids = await waiting(t, 1);
    await setStatus(t, "active"); // so a recheck would show
    const ev = event(t, "paused");
    await recheckClientOrders(app, ev, logger);
    expect(await statuses(ids)).toEqual(["NEW"]);
    expect(await marked(ev)).toBe(true);
  });

  it("another client's orders are left alone", async () => {
    const [t, other] = [await makeTenant(true), await makeTenant(true)];
    const ids = await waiting(other, 1);
    await setStatus(t, "active");
    await setStatus(other, "active");
    await recheckClientOrders(app, event(t), logger);
    expect(await statuses(ids)).toEqual(["NEW"]);
    // Nor does an event that names a client of another org reach it.
    await recheckClientOrders(app, { ...event(other), orgId: t.orgId }, logger);
    expect(await statuses(ids)).toEqual(["NEW"]);
  });

  it("one failing order among five: four move, the job fails unmarked, a repeat is harmless", async () => {
    const t = await makeTenant(true);
    const ids = await waiting(t, 5);
    await setStatus(t, "active");
    const repair = await breakOrder(ids[2]!);
    const ev = event(t);
    const [ready, stuck] = ["READY_TO_SHIP", "NEW"];
    try {
      await expect(recheckClientOrders(app, ev, logger)).rejects.toThrow(/^1 orders/);
      expect(await statuses(ids)).toEqual([ready, ready, stuck, ready, ready]);
      expect(await marked(ev)).toBe(false);
      const line = logs.find((l) => l.message === "order recheck failed");
      expect(line?.meta).toEqual({
        orderId: ids[2],
        error: expect.any(String) as string,
        code: "P0001",
      });

      const before = await eventCount(t);
      await expect(recheckClientOrders(app, ev, logger)).rejects.toThrow(/^1 orders/);
      expect(await eventCount(t)).toBe(before);
    } finally {
      await repair();
    }
    await recheckClientOrders(app, ev, logger);
    expect(await statuses(ids)).toEqual(Array(5).fill(ready));
    expect(await marked(ev)).toBe(true);
  });

  it("a locked order counts as failed after a few seconds and the rest go on", async () => {
    const t = await makeTenant(true);
    const ids = await waiting(t, 3);
    await setStatus(t, "active");
    const ev = event(t);
    await pg.query("begin");
    try {
      await pg.query("select 1 from orders where id = $1 for update", [ids[1]]);
      await expect(recheckClientOrders(app, ev, logger)).rejects.toThrow(/^1 orders/);
      expect(await statuses(ids)).toEqual(["READY_TO_SHIP", "NEW", "READY_TO_SHIP"]);
      const line = logs.find((l) => l.message === "order recheck failed");
      expect(line?.meta).toMatchObject({ orderId: ids[1], code: "55P03" });
      expect(await marked(ev)).toBe(false);
    } finally {
      await pg.query("rollback");
    }
    await recheckClientOrders(app, ev, logger);
    expect(await statuses(ids)).toEqual(Array(3).fill("READY_TO_SHIP"));
  }, 20_000);

  it("a shutdown ends the job between two orders, unmarked", async () => {
    const t = await makeTenant(true);
    const ids = await waiting(t, 3);
    await setStatus(t, "active");
    const ev = event(t);
    const stop = new AbortController();
    stop.abort();
    await expect(recheckClientOrders(app, ev, logger, stop.signal)).rejects.toThrow(/abort/i);
    expect(await statuses(ids)).toEqual(["NEW", "NEW", "NEW"]);
    expect(await marked(ev)).toBe(false);
  });

  it("an event that names two clients is refused", async () => {
    const t = await makeTenant(true);
    await expect(
      recheckClientOrders(app, { ...event(t), clientId: randomUUID() }, logger),
    ).rejects.toThrow("the event names two clients");
  });

  it("250 waiting orders are all rechecked, page after page", async () => {
    const t = await makeTenant(true);
    const ids = await waiting(t, 250);
    // More held orders than a page holds: those stay in the list, the others leave it.
    await app.withScope(t.scope, async (tx) => {
      for (const orderId of ids.slice(0, 150)) {
        await applyOrderCommand(tx, {
          orderId,
          command: { type: "hold", reason: "customer_request" },
        });
      }
    });
    // All within one millisecond, 10 at each microsecond, so the cursor needs the whole
    // time and the id: without them the held orders fill the same page again and again.
    await pg.query(
      `update orders o set placed_at = '2026-12-01Z'::timestamptz + (x.n / 10) * interval '1 microsecond'
         from (select id, row_number() over (order by id) as n from orders where org_id = $1) x
        where o.id = x.id`,
      [t.orgId],
    );
    await setStatus(t, "active");
    await recheckClientOrders(app, event(t), logger);
    expect(new Set(await statuses(ids.slice(150)))).toEqual(new Set(["READY_TO_SHIP"]));
    const { rows } = await pg.query(
      `select status, readiness_blockers as blockers, count(*)::int as n from orders
        where org_id = $1 group by 1, 2 order by 1`,
      [t.orgId],
    );
    expect(rows).toEqual([
      { status: "ON_HOLD", blockers: [], n: 150 },
      { status: "READY_TO_SHIP", blockers: [], n: 100 },
    ]);
    expect(logs[0]?.meta).toMatchObject({ moved: 100, failed: 0 });
    // Each order once: its import, its hold if any, and one recheck.
    expect(await eventCount(t)).toBe(250 + 150 + 250);
  }, 60_000);

  it("runs from the outbox to the orders, and a failed job is retried by the queue", async () => {
    const [good, bad] = [await makeTenant(true), await makeTenant(true)];
    const goodIds = await waiting(good, 2);
    const badIds = await waiting(bad, 1);
    const repair = await breakOrder(badIds[0]!);
    const worker = await startWorker({
      connectionString: tdb.appUrl,
      poolMax: 3,
      relayConnectionString: tdb.relayUrl,
      authConnectionString: tdb.authUrl,
      logger,
    });
    try {
      for (const t of [bad, good]) {
        await setStatus(t, "active");
        await app.withScope(t.scope, (tx) =>
          emitEvent(tx, {
            type: "client.status_changed",
            orgId: t.orgId,
            clientId: t.clientId,
            payload: { clientId: t.clientId, from: "onboarding", to: "active" },
          }),
        );
      }
      await expect
        .poll(() => statuses(goodIds), { timeout: 20_000, interval: 250 })
        .toEqual(["READY_TO_SHIP", "READY_TO_SHIP"]);
      // Enough retries for a short outage: 12, at most 15 minutes apart.
      const { rows: settings } = await pg.query(
        "select retry_limit, retry_backoff, retry_delay_max from pgboss.queue where name = $1",
        [QUEUE],
      );
      expect(settings).toEqual([{ retry_limit: 12, retry_backoff: true, retry_delay_max: 900 }]);
      const state = async () =>
        (
          await pg.query<{ state: string }>(
            "select state from pgboss.job where name = $1 and data->>'clientId' = $2",
            [QUEUE, bad.clientId],
          )
        ).rows[0]?.state;
      await expect.poll(state, { timeout: 10_000, interval: 100 }).toBe("retry");
      await repair();
      await expect
        .poll(() => statuses(badIds), { timeout: 30_000, interval: 250 })
        .toEqual(["READY_TO_SHIP"]);
    } finally {
      await worker.stop();
    }
  }, 60_000);
});
