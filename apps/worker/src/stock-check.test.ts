import { randomUUID } from "node:crypto";
import { MigratorDatabase, schema as s } from "@pns/db";
import {
  createTestDatabase,
  ensureTestStockLocation,
  expectLedgerMatches,
  testBaseUrl,
  type TestDatabase,
} from "@pns/db/testing";
import { jobs } from "@pns/shared";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { queueDefinitions, scheduleDefinitions } from "./queues";
import { setupQueues } from "./setup";
import { checkStockLedger } from "./stock-check";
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

it("counts every difference and names at most 20, by ids only", async () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({
    org_id: `org-${i % 3}`,
    client_id: "client",
    sku_id: `sku-${i}`,
    location_id: "location",
    on_hand: "7",
    ledger: "5",
  }));
  const infos: Line[] = [];
  const errors: Line[] = [];
  const reports: Line[] = [];
  await checkStockLedger(
    { executeSql: () => Promise.resolve({ rows }) },
    { info: (m, meta) => infos.push([m, meta]), error: (m, meta) => errors.push([m, meta]) },
    { report: (m, context) => reports.push([m, context]) },
  );
  expect(infos).toEqual([]);
  expect(reports).toEqual([["stock ledger differs from balances", { rows: 25, orgs: 3 }]]);
  expect(errors).toHaveLength(20);
  expect(errors[1]).toEqual([
    "stock ledger difference",
    { orgId: "org-1", skuId: "sku-1", locationId: "location" },
  ]);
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

  it("closes its connection after each run", async () => {
    const { rows } = await pg.query(
      `select count(*)::int as n from pg_stat_activity
        where datname = current_database() and application_name = 'pns-stock-check'`,
    );
    expect(rows).toEqual([{ n: 0 }]);
  });
});
