import { randomUUID } from "node:crypto";
import { createDataProtection, MigratorDatabase, schema as s } from "@pns/db";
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
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { queueDefinitions, scheduleDefinitions } from "./queues";
import { setupQueues } from "./setup";
import { runStockCheck, STOCK_CHECK_TIMEOUT_MS } from "./stock-check";
import { type RunningWorker, startWorker } from "./worker";

// Integration (spec 0017 AC-17): the nightly check of the ledger against the balances, as the
// worker runs it. Skipped locally without a database URL, never in CI.
const baseUrl = testBaseUrl();

type Line = [message: string, meta: Record<string, unknown> | undefined];

it("runs every day at 08:37 UTC, on a queue with the retries of the auth cleanup", () => {
  const { name } = jobs.stockCheckLedger;
  expect(scheduleDefinitions).toContainEqual({ name, cron: "37 8 * * *" });
  const options = (queue: string) => queueDefinitions.find((q) => q.name === queue)?.options;
  expect(options(name)).toEqual(options(jobs.authCleanup.name));
});

it("a check gives up long before the queue gives the job up", () => {
  // pg-boss' own default, which no queue of ours changes.
  const expiry = 15 * 60_000;
  expect(queueDefinitions.some((q) => "expireInSeconds" in q.options)).toBe(false);
  expect(STOCK_CHECK_TIMEOUT_MS).toBeLessThanOrEqual(expiry / 2);
});

describe.skipIf(!baseUrl && !process.env.CI)("stock.check-ledger", () => {
  const infos: string[] = [];
  const errors: Line[] = [];
  const reports: Line[] = [];
  let tdb: TestDatabase;
  let owner: MigratorDatabase;
  let pg: Client;
  let worker: RunningWorker;
  let ids: { orgId: string; skuId: string; locationId: string };

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    await setupQueues(tdb.url);
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 1, applicationName: "t" });
    pg = new Client({ connectionString: tdb.url });
    await pg.connect();
    ids = await owner.transaction(async (tx) => {
      const [org] = await tx
        .insert(s.organizations)
        .values({ slug: `ck-${randomUUID()}`, name: "O" })
        .returning();
      const orgId = org!.id;
      const [wh] = await tx
        .insert(s.warehouses)
        .values({ orgId, code: "W1", name: "W1" })
        .returning();
      const locationId = await ensureTestStockLocation(tx, wh!);
      const [client] = await tx
        .insert(s.clients)
        .values({ orgId, warehouseId: wh!.id, code: "C1", name: "C1", status: "active" })
        .returning();
      const [sku] = await tx
        .insert(s.skus)
        .values({ orgId, clientId: client!.id, sku: "TEE", name: "Tee" })
        .returning();
      await tx.insert(s.stockMovements).values({
        orgId,
        clientId: client!.id,
        skuId: sku!.id,
        type: "opening",
        toLocationId: locationId,
        qty: 5,
        scanId: `request:${randomUUID()}`,
        createdAt: new Date(),
      });
      return { orgId, skuId: sku!.id, locationId };
    });
    worker = await startWorker({
      connectionString: tdb.appUrl,
      poolMax: 3,
      relayConnectionString: tdb.relayUrl,
      authConnectionString: tdb.authUrl,
      logger: {
        info: (message) => infos.push(message),
        error: (message, meta) => errors.push([message, meta]),
      },
      reporter: { report: (message, context) => reports.push([message, context]) },
    });
  }, 30_000);

  afterAll(async () => {
    await worker?.stop();
    await pg?.end();
    await owner?.close();
    await tdb?.drop();
  });

  /** One check outside the queue, with what it said. */
  const check = async (limits: { signal?: AbortSignal; timeoutMs?: number } = {}) => {
    const out = { infos: [] as string[], errors: [] as Line[], reports: [] as Line[] };
    await runStockCheck(
      tdb.relayUrl,
      {
        info: (message) => out.infos.push(message),
        error: (message, meta) => out.errors.push([message, meta]),
      },
      { report: (message, context) => out.reports.push([message, context]) },
      limits,
    );
    return out;
  };
  const run = () => worker.queue.send(jobs.stockCheckLedger, {});
  const setOnHand = (onHand: number) =>
    pg.query("update stock_balances set on_hand = $1", [onHand]);

  it("says it checked when all is well, and reports nothing", async () => {
    await run();
    await expect
      .poll(() => infos.includes("stock ledger checked"), { timeout: 15_000, interval: 250 })
      .toBe(true);
    expect([errors, reports]).toEqual([[], []]);
  });

  it("reports a balance changed outside the ledger, repairs nothing, and ends normally", async () => {
    await setOnHand(9);
    try {
      const id = await run();
      await expect.poll(() => reports.length, { timeout: 15_000, interval: 250 }).toBe(1);
      const report: Line = ["stock ledger differs from balances", { rows: 1, orgs: 1 }];
      expect(reports).toEqual([report]);
      // The log line of the report, then the ids. No code, name or number.
      expect(errors).toEqual([report, ["stock ledger difference", ids]]);
      await expect
        .poll(
          async () =>
            (await pg.query("select state from pgboss.job where id = $1", [id])).rows as unknown,
          { timeout: 15_000, interval: 250 },
        )
        .toEqual([{ state: "completed" }]);
      expect((await pg.query("select on_hand from stock_balances")).rows).toEqual([{ on_hand: 9 }]);
    } finally {
      await setOnHand(5);
    }
    await expectLedgerMatches(owner);
  });

  it("counts every difference, and names 20 of them by id only", async () => {
    // Made up balances with no movement, in two more orgs.
    await pg.query(`
      with o as (insert into organizations (slug, name)
                 select 'more-' || g || gen_random_uuid(), 'O' from generate_series(1, 2) g
                 returning id),
           w as (insert into warehouses (org_id, code, name) select id, 'W', 'W' from o
                 returning id, org_id),
           l as (insert into locations (org_id, warehouse_id, code, name, type)
                 select org_id, id, 'X', 'X', 'sellable' from w returning id, org_id),
           c as (insert into clients (org_id, warehouse_id, code, name)
                 select org_id, id, 'CX', 'C' from w returning id, org_id),
           k as (insert into skus (org_id, client_id, sku, name)
                 select org_id, id, 'S' || g, 'Secret name' from c, generate_series(1, 13) g
                 returning id, org_id, client_id)
      select 1`);
    await pg.query(`
      insert into stock_balances (org_id, client_id, sku_id, location_id, on_hand)
      select k.org_id, k.client_id, k.id, l.id, 7 from skus k join locations l using (org_id)
       where k.name = 'Secret name'`);
    try {
      const out = await check();
      expect(out.reports).toEqual([["stock ledger differs from balances", { rows: 26, orgs: 2 }]]);
      expect(out.errors).toHaveLength(20);
      const uuid = /^[0-9a-f-]{36}$/;
      for (const [message, meta] of out.errors) {
        expect(message).toBe("stock ledger difference");
        expect(meta).toEqual({
          orgId: expect.stringMatching(uuid) as string,
          skuId: expect.stringMatching(uuid) as string,
          locationId: expect.stringMatching(uuid) as string,
        });
      }
      expect(new Set(out.errors.map(([, meta]) => meta!.skuId)).size).toBe(20);
    } finally {
      await pg.query("delete from stock_balances where on_hand = 7");
    }
  });

  it("spec 0021 AC-19: reports reservations that differ from their orders, by kind and id", async () => {
    const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
    const { orgId, skuId } = ids;
    const { rows: made } = await pg.query<{ id: string }>(
      `insert into stores (org_id, client_id, channel, name)
       select org_id, id, 'manual', 'Manual and CSV' from clients where org_id = $1 returning id`,
      [orgId],
    );
    const order = (status: "READY_TO_SHIP" | "NEW", quantity: number) =>
      owner.transaction(async (tx) => {
        const { id } = await createTestOrder(tx, dp, {
          storeId: made[0]!.id,
          status,
          order: { lines: [{ title: "Tee", quantity, skuId }] },
        });
        return id;
      });
    const run = (statement: string, id: string) => pg.query(statement, [id]);
    await pg.query("alter table orders disable trigger orders_set_updated_at");
    await pg.query("alter table stock_balances disable trigger stock_balances_set_updated_at");
    const old = "updated_at = now() - interval '16 minutes'";

    const empty = await order("NEW", 1);
    await run(`update orders set stock_state = 'reserved', ${old} where id = $1`, empty);
    const lost = await order("READY_TO_SHIP", 2);
    await run(
      `update orders set stock_state = 'pending', status = 'NEW', ${old} where id = $1`,
      lost,
    );
    const fits = await order("READY_TO_SHIP", 1);
    await run(`update orders set ${old} where id = $1`, fits);
    await run(`update stock_balances set on_hand = 2, ${old} where sku_id = $1`, skuId);
    const row = { orgId, orderId: null, skuId: null };
    const wrong = "stock reservation difference";
    const found = await check();
    expect(found.reports[1]).toEqual([
      "stock reservations differ from orders",
      { orderWithoutStock: 1, stockWithoutOrder: 1, reservedAboveShelf: 1, orgs: 1 },
    ]);
    expect(found.errors.slice(1)).toEqual([
      [wrong, { ...row, kind: "order_without_stock", orderId: empty }],
      [wrong, { ...row, kind: "reserved_above_shelf", skuId }],
      [wrong, { ...row, kind: "stock_without_order", orderId: lost, skuId }],
    ]);

    // Put right again, but for one row whose quantity is not its line's.
    await run("update orders set stock_state = 'pending' where id = $1", empty);
    await run(
      "update orders set stock_state = 'reserved', status = 'READY_TO_SHIP' where id = $1",
      lost,
    );
    await run("update stock_balances set on_hand = 8 where sku_id = $1", skuId);
    await run("update reservations set qty = 2 where order_id = $1", fits);
    expect((await check()).reports).toMatchObject([
      [expect.any(String), { orderWithoutStock: 1, stockWithoutOrder: 0, reservedAboveShelf: 0 }],
    ]);
    // What changed just now is not judged yet; the tests' own helper never waits.
    await run("update orders set updated_at = now() where id = $1", fits);
    expect((await check()).infos).toEqual(["stock ledger checked", "stock reservations checked"]);
    await expect(expectReservationsMatch(owner)).rejects.toThrow("order_without_stock");
    await run("update reservations set qty = 1 where order_id = $1", fits);
    await pg.query("alter table orders enable trigger orders_set_updated_at");
    await pg.query("alter table stock_balances enable trigger stock_balances_set_updated_at");
    await expectReservationsMatch(owner);
    await expectLedgerMatches(owner);
  });

  describe("a check that can't go on", () => {
    /** Holds the ledger, so the check waits for as long as `fn` runs. */
    const whileLocked = async (fn: () => Promise<void>) => {
      const holder = new Client({ connectionString: tdb.url });
      await holder.connect();
      try {
        await holder.query("begin; lock table stock_movements in access exclusive mode");
        await fn();
      } finally {
        await holder.query("rollback");
        await holder.end();
      }
    };
    /** Checks that are still running or connected on the server. */
    const left = async () =>
      (
        await pg.query<{ n: number }>(
          `select count(*)::int as n from pg_stat_activity
            where datname = current_database() and application_name = 'pns-stock-check'`,
        )
      ).rows[0]!.n;

    it("ends with one error at its time limit, and leaves nothing running", async () => {
      await whileLocked(async () => {
        await expect(check({ timeoutMs: 300 })).rejects.toMatchObject({ code: "57014" });
        await expect.poll(left).toBe(0);
      });
      expect((await check()).infos).toEqual(["stock ledger checked", "stock reservations checked"]);
    });

    it("ends on the server when the queue gives the job up, so two never overlap", async () => {
      await whileLocked(async () => {
        const job = new AbortController();
        const running = check({ signal: job.signal }).catch((error: unknown) => error);
        await expect.poll(left).toBe(1);
        job.abort();
        expect(await running).toMatchObject({ code: "57014" });
        // The lock is still held: without the cancel the query would wait on, unseen.
        await expect.poll(left).toBe(0);
      });
    });

    it("never starts for a job that is over", async () => {
      const over = AbortSignal.abort(new Error("over"));
      await expect(check({ signal: over })).rejects.toThrow("over");
      expect(await left()).toBe(0);
    });
  });

  it("closes its connection after each run", async () => {
    const { rows } = await pg.query(
      `select count(*)::int as n from pg_stat_activity
        where datname = current_database() and application_name = 'pns-stock-check'`,
    );
    expect(rows).toEqual([{ n: 0 }]);
  });
});
