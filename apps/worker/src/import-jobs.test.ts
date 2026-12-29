import { randomUUID } from "node:crypto";
import {
  createDataProtection,
  createImport,
  Database,
  MigratorDatabase,
  readImport,
  readImportOutcomes,
  schema as s,
  startImport,
} from "@pns/db";
import { createTestDatabase, testBaseUrl, testKey } from "@pns/db/testing";
import { FakeShopify } from "@pns/integrations-shopify/fake";
import { type EventJob, jobs } from "@pns/shared";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { importFile } from "./import-file";
import { purgeImports } from "./import-purge";
import { queueDefinitions, scheduleDefinitions } from "./queues";
import { setupQueues } from "./setup";
import { startWorker } from "./worker";

// Integration (spec 0025 PR 2): a started order file and the daily purge, as the app login on a
// real database. Made up people only.
const baseUrl = testBaseUrl();
const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });

const HEADER = "Order,Name,Address 1,City,State,ZIP,Country,SKU,Quantity".split(",");
const row = (
  reference: string,
  change: { [K in "address" | "country" | "sku" | "qty"]?: string },
) =>
  [
    reference,
    "Jane Smith",
    change.address ?? "1 Main St",
    "Austin",
    "TX",
    "78701",
    change.country ?? "",
    change.sku ?? "TEE",
    change.qty ?? "2",
  ] as string[];

it("the import outlasts a short outage, and the purge runs once a day", () => {
  const optionsOf = (name: string) => queueDefinitions.find((q) => q.name === name)?.options;
  expect(optionsOf(jobs.ordersImportFile.name)).toMatchObject({
    retryLimit: 12,
    retryDelayMax: 900,
  });
  expect(optionsOf(jobs.importsPurge.name)).toMatchObject({ retryLimit: 2 });
  expect(scheduleDefinitions).toContainEqual({ name: jobs.importsPurge.name, cron: "57 8 * * *" });
});

describe.skipIf(!baseUrl && !process.env.CI)("the jobs of an order file (spec 0025)", () => {
  let tdb: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: MigratorDatabase;
  let app: Database;
  let pg: Client;
  let logs: { message: string; meta: Record<string, unknown> | undefined }[] = [];
  const log = (message: string, meta?: Record<string, unknown>) =>
    void logs.push({ message, meta });
  const logger = { info: log, error: log };

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    await setupQueues(tdb.url);
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 1, applicationName: "t" });
    app = new Database({ connectionString: tdb.appUrl, poolMax: 4, applicationName: "t" });
    pg = new Client({ connectionString: tdb.url });
    await pg.connect();
  }, 60_000);
  beforeEach(() => {
    logs = [];
  });
  afterAll(async () => {
    await pg?.end();
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  const all = async <T extends object>(text: string, params: unknown[] = []) =>
    (await pg.query<T>(text, params)).rows;

  /** An org with one active shipping only client, an active product and an archived one. */
  async function makeTenant() {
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
        .values({
          orgId,
          warehouseId: wh!.id,
          code: "C1",
          name: "C1",
          shippingOnly: true,
          status: "active",
        })
        .returning();
      const clientId = client!.id;
      await tx
        .insert(s.stores)
        .values({ orgId, clientId, channel: "manual", name: "Manual and CSV" });
      const [sku] = await tx
        .insert(s.skus)
        .values([
          { orgId, clientId, sku: "TEE", name: "Black tee" },
          {
            orgId,
            clientId,
            sku: "OLD",
            name: "Old mug",
            status: "archived",
            archivedAt: new Date(),
          },
        ])
        .returning();
      const [second] = await tx
        .insert(s.clients)
        .values({ orgId, warehouseId: wh!.id, code: "C2", name: "C2", status: "active" })
        .returning();
      const userId = user!.id;
      return {
        secondClientId: second!.id,
        orgId,
        clientId,
        userId,
        skuId: sku!.id,
        scope: { orgId, clientIds: [clientId], userId },
      };
    });
  }
  type Tenant = Awaited<ReturnType<typeof makeTenant>>;

  /** Stores a file of these rows; the first row of data is row 2. */
  const store = async (t: Tenant, lines: string[][]) => {
    const { job } = await app.withScope(t.scope, (tx) =>
      createImport(tx, dp, {
        clientId: t.clientId,
        userId: t.userId,
        fileName: "orders.csv",
        fileSha256: randomUUID(),
        header: HEADER,
        rows: lines.map((cells, i) => ({ rowNo: i + 2, cells })),
      }),
    );
    return job.id;
  };
  const start = (t: Tenant, importId: string) =>
    app.withScope(t.scope, (tx) => startImport(tx, importId));
  const started = async (t: Tenant, lines: string[][]) => {
    const importId = await store(t, lines);
    await start(t, importId);
    return importId;
  };
  const event = (t: Pick<Tenant, "orgId" | "clientId">, importId: string): EventJob => ({
    eventId: randomUUID(),
    queue: jobs.ordersImportFile.name,
    orgId: t.orgId,
    clientId: t.clientId,
    type: "import.started",
    payload: { importId },
  });
  const run = (
    t: Pick<Tenant, "orgId" | "clientId">,
    importId: string,
    { signal, lastTry = false }: { signal?: AbortSignal; lastTry?: boolean } = {},
  ) => importFile({ db: app, protection: dp }, event(t, importId), logger, { signal, lastTry });
  const read = (t: Tenant, importId: string) =>
    app.withScope(t.scope, async (tx) => {
      const { status, errorCode, finishedAt } = (await readImport(tx, importId))!;
      return {
        status,
        errorCode,
        ended: finishedAt !== null,
        ...(await readImportOutcomes(tx, importId)),
      };
    });
  const ordersOf = (t: Tenant) =>
    all<{ source_id: string; status: string; readiness_blockers: string[] }>(
      "select source_id, status, readiness_blockers from orders where client_id = $1 order by source_id",
      [t.clientId],
    );
  const archive = (t: Tenant, archived: boolean) =>
    pg.query(
      `update clients set status = case when $2 then 'archived' else 'active' end,
              archived_at = case when $2 then now() end where id = $1`,
      [t.clientId, archived],
    );
  const DONE = { status: "done", errorCode: null, ended: true };
  const NONE = { pending: 0, created: 0, already_imported: 0, error: 0 };

  it("AC-6: every readable order is made through the pipeline, and each row says what came of it", async () => {
    const t = await makeTenant();
    const here = await started(t, [row("HERE", {})]);
    await run(t, here);
    const importId = await store(t, [
      row("OK", {}), // 2
      row("GAP", { address: "" }), // 3
      row("OK", { sku: "tee", qty: "3" }), // 4, the same order
      row("CODE", { sku: "NOPE" }), // 5
      row("OLD", { sku: "OLD" }), // 6
      row("CA", { country: "Canada" }), // 7
      row("HERE", {}), // 8
      row("BAD", { qty: "" }), // 9
      row("BAD", {}), // 10
    ]);
    const { startedAt } = (await start(t, importId))!.job;
    expect(startedAt).not.toBeNull();
    const errors =
      "select row_no, reason_codes from import_rows where job_id = $1 and preview = 'error' order by 1";
    const before = await all(errors, [importId]);
    await run(t, importId);
    expect(await read(t, importId)).toEqual({
      ...DONE,
      pending: 0,
      created: 6,
      already_imported: 1,
      error: 2,
    });

    expect(await ordersOf(t)).toEqual([
      {
        source_id: "csv:CA",
        status: "NEW",
        readiness_blockers: ["outside_area"],
      },
      { source_id: "csv:CODE", status: "NEW", readiness_blockers: ["sku_unmapped"] },
      { source_id: "csv:GAP", status: "NEW", readiness_blockers: ["address_incomplete"] },
      { source_id: "csv:HERE", status: "READY_TO_SHIP", readiness_blockers: [] },
      { source_id: "csv:OK", status: "READY_TO_SHIP", readiness_blockers: [] },
      { source_id: "csv:OLD", status: "NEW", readiness_blockers: ["sku_unmapped"] },
    ]);
    const lines = await all(
      `select o.source_id, l.line_no, l.title, l.quantity, l.external_sku, l.sku_id
         from order_lines l join orders o on o.id = l.order_id
        where o.client_id = $1 and o.source_id in ('csv:OK', 'csv:CODE', 'csv:OLD') order by 1, 2`,
      [t.clientId],
    );
    const line = (
      id: string,
      no: number,
      title: string,
      quantity: number,
      code: string,
      skuId: string | null,
    ) => ({
      source_id: `csv:${id}`,
      line_no: no,
      title,
      quantity,
      external_sku: code,
      sku_id: skuId,
    });
    expect(lines).toEqual([
      line("CODE", 1, "NOPE", 2, "NOPE", null),
      line("OK", 1, "Black tee", 2, "TEE", t.skuId),
      line("OK", 2, "Black tee", 3, "tee", t.skuId),
      // Archived: stored without its product, so a person can match the line to another.
      line("OLD", 1, "Old mug", 2, "OLD", null),
    ]);
    const linked = await all<{ row_no: number; outcome: string; source_id: string | null }>(
      `select r.row_no, r.outcome, o.source_id from import_rows r left join orders o on o.id = r.order_id
        where r.job_id = $1 order by 1`,
      [importId],
    );
    expect(linked.map((r) => [r.row_no, r.outcome, r.source_id])).toEqual([
      [2, "created", "csv:OK"],
      [3, "created", "csv:GAP"],
      [4, "created", "csv:OK"],
      [5, "created", "csv:CODE"],
      [6, "created", "csv:OLD"],
      [7, "created", "csv:CA"],
      [8, "already_imported", "csv:HERE"],
      [9, "error", null],
      [10, "error", null],
    ]);
    // The reasons of the error file stay as the preview gave them.
    expect(await all(errors, [importId])).toEqual(before);

    // One `order.imported` for each order that was made, and the person is in the start's row.
    const [events] = await all<{ n: number }>(
      "select count(*)::int as n from outbox where client_id = $1 and type = 'order.imported'",
      [t.clientId],
    );
    expect(events!.n).toBe(6);
    const audit = await all<{ action: string; actor_user_id: string | null; details: object }>(
      `select action, actor_user_id, details from audit_log
        where target_id = $1 or (client_id = $2 and action = 'order.imported')`,
      [importId, t.clientId],
    );
    expect(audit.filter((a) => a.action === "import.started")).toEqual([
      { action: "import.started", actor_user_id: t.userId, details: { rowCount: 9 } },
    ]);
    const made = audit.filter((a) => a.action === "order.imported");
    expect(made).toHaveLength(6);
    expect(made.every((a) => a.actor_user_id === null)).toBe(true);
    // No date in the file: the order was placed when the file came.
    const [same] = await all<{ same: boolean }>(
      `select bool_and(o.placed_at = date_trunc('milliseconds', j.created_at)) as same from import_jobs j
         join import_rows r on r.job_id = j.id join orders o on o.id = r.order_id
        where j.id = $1 and r.outcome = 'created'`,
      [importId],
    );
    expect(same!.same).toBe(true);
    expect(JSON.stringify(logs)).not.toMatch(/Jane|Main St|HERE|GAP/);
  });

  it("AC-7: started five times and twice at once, each order is made once", async () => {
    const t = await makeTenant();
    const lines = ["1", "2", "3"].map((reference) => row(reference, {}));
    const importId = await store(t, lines);
    const both = await Promise.allSettled([start(t, importId), start(t, importId)]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(both.find((r) => r.status === "rejected")!.reason).toMatchObject({
      code: "IMPORT_RUNNING",
    });
    // The job twice at once, as a repeated delivery would.
    await Promise.all([run(t, importId), run(t, importId)]);
    for (let i = 0; i < 4; i++) {
      expect((await start(t, importId))!.started).toBe(false);
      await run(t, importId);
    }
    expect(await read(t, importId)).toEqual({ ...DONE, ...NONE, created: 3 });
    // The same orders in other files, both at once and in another order.
    const more = [await started(t, [...lines].reverse()), await started(t, lines)];
    await Promise.all(
      more.map((id) =>
        expect
          .poll(
            () =>
              run(t, id).then(
                () => "ok",
                () => "again",
              ),
            { timeout: 15_000 },
          )
          .toBe("ok"),
      ),
    );
    for (const id of more) {
      expect(await read(t, id)).toEqual({ ...DONE, ...NONE, already_imported: 3 });
    }
    expect(await ordersOf(t)).toHaveLength(3);
    const [starts] = await all<{ n: number }>(
      "select count(*)::int as n from audit_log where target_id = $1 and action = 'import.started'",
      [importId],
    );
    expect(starts!.n).toBe(1);
  });

  it("AC-6, AC-10: goes 100 orders at a time, and a stop between two is taken up again", async () => {
    const t = await makeTenant();
    // The rows of one order may lie far apart.
    const lines = Array.from({ length: 250 }, (_, i) => row(`N-${i}`, {}));
    const importId = await started(t, [...lines, ...lines.slice(0, 2)]);
    const stop = new AbortController();
    let looks = 0;
    const signal = {
      throwIfAborted: () => {
        if (++looks > 2) stop.abort();
        stop.signal.throwIfAborted();
      },
    } as AbortSignal;
    await expect(run(t, importId, { signal })).rejects.toThrow();
    // The two orders with a second row at the end are among the first 200.
    expect(await read(t, importId)).toMatchObject({
      status: "importing",
      created: 202,
      pending: 50,
    });
    await run(t, importId);
    expect(await read(t, importId)).toEqual({ ...DONE, ...NONE, created: 252 });
    // Every order of one transaction has its time.
    const batches = await all<{ n: number }>(
      "select count(*)::int as n from orders where client_id = $1 group by created_at order by 1",
      [t.clientId],
    );
    expect(batches.map((b) => b.n)).toEqual([50, 100, 100]);
  }, 60_000);

  it("AC-10: an archived client stops the import; it goes on after a new start", async () => {
    const t = await makeTenant();
    const importId = await started(t, [row("1", {}), row("2", {}), row("", {})]);
    await archive(t, true);
    await run(t, importId);
    expect(await read(t, importId)).toEqual({
      status: "failed",
      errorCode: "CLIENT_ARCHIVED",
      ended: true,
      ...NONE,
      pending: 2,
      error: 1,
    });
    expect(await ordersOf(t)).toEqual([]);
    // A late delivery does not take it up by itself.
    await archive(t, false);
    await run(t, importId);
    expect(await ordersOf(t)).toEqual([]);
    expect((await start(t, importId))!.job).toMatchObject({
      status: "importing",
      errorCode: null,
      finishedAt: null,
    });
    await run(t, importId);
    expect(await read(t, importId)).toEqual({ ...DONE, ...NONE, created: 2, error: 1 });
  });

  it("AC-10: one order that fails stops no other, and the last try ends the import", async () => {
    const t = await makeTenant();
    const importId = await started(
      t,
      ["1", "POISON", "3"].map((reference) => row(reference, {})),
    );
    await pg.query(`
      create function public.refuse_poison() returns trigger language plpgsql as
        $$ begin raise exception 'Jane Smith is refused' using errcode = 'XX001'; end $$;
      create trigger refuse_poison before insert on orders for each row
        when (new.source_id = 'csv:POISON') execute function public.refuse_poison()`);
    try {
      await expect(run(t, importId)).rejects.toThrow("1 orders of the file could not be imported");
      expect(await read(t, importId)).toEqual({
        status: "importing",
        errorCode: null,
        ended: false,
        ...NONE,
        created: 2,
        pending: 1,
      });
      expect(logs).toEqual([
        {
          message: "order of a file not imported",
          meta: { importId, error: expect.any(String) as string, code: "XX001" },
        },
      ]);
      await expect(run(t, importId, { lastTry: true })).rejects.toThrow();
      expect(await read(t, importId)).toMatchObject({
        status: "failed",
        errorCode: "INTERNAL_ERROR",
        pending: 1,
      });
    } finally {
      await pg.query("drop function public.refuse_poison() cascade");
    }
    await start(t, importId);
    await run(t, importId);
    expect(await read(t, importId)).toEqual({ ...DONE, ...NONE, created: 3 });
    expect(await ordersOf(t)).toHaveLength(3);
  });

  it("a job that ends while rows are left says so as an error", async () => {
    const t = await makeTenant();
    const importId = await started(t, [row("1", {}), row("2", {})]);
    let calls = 0;
    // After the only batch one row is `pending` again, as if another job had left it.
    const db = {
      withScope: async (...args: Parameters<Database["withScope"]>) => {
        const result = await app.withScope(...args);
        if (++calls === 1) {
          await pg.query(
            "update import_rows set outcome = 'pending', order_id = null where job_id = $1 and row_no = 3",
            [importId],
          );
        }
        return result;
      },
    } as unknown as Database;
    await importFile({ db, protection: dp }, event(t, importId), logger, {
      signal: undefined,
      lastTry: false,
    });
    expect(logs).toEqual([
      { message: "order file left unfinished", meta: { importId, created: 2 } },
    ]);
    expect(await read(t, importId)).toMatchObject({ status: "importing", pending: 1 });
  });

  it("a row the import can't read after all becomes an error with its reason", async () => {
    const t = await makeTenant();
    const importId = await started(t, [row("1", {}), row("2", { qty: "0" })]);
    // As if our rules had become stricter after the preview.
    await pg.query(
      "update import_rows set preview = 'ready', reason_codes = '{}' where job_id = $1",
      [importId],
    );
    await run(t, importId);
    expect(await read(t, importId)).toEqual({ ...DONE, ...NONE, created: 1, error: 1 });
    expect(
      await all("select reason_codes from import_rows where job_id = $1 and row_no = 3", [
        importId,
      ]),
    ).toEqual([{ reason_codes: ["QUANTITY_INVALID"] }]);
  });

  it("tenant isolation: a job reaches only the import of its own org and client", async () => {
    const [t, other] = [await makeTenant(), await makeTenant()];
    const importId = await started(t, [row("1", {})]);
    await run(other, importId, { lastTry: true });
    await run({ orgId: t.orgId, clientId: other.clientId }, importId, { lastTry: true });
    // Another client of the same org.
    const second = { orgId: t.orgId, clientId: t.secondClientId };
    await run(second, importId, { lastTry: true });
    const secondScope = { orgId: t.orgId, clientIds: [t.secondClientId], userId: t.userId };
    expect(await app.withScope(secondScope, (tx) => startImport(tx, importId))).toBeUndefined();
    expect(await read(t, importId)).toMatchObject({ status: "importing", pending: 1 });
    expect(
      await all("select 1 from orders where org_id = any($1)", [[t.orgId, other.orgId]]),
    ).toEqual([]);
    expect(await app.withScope(other.scope, (tx) => startImport(tx, importId))).toBeUndefined();
  });

  it("AC-9: the purge empties what is due over every org, and only that", async () => {
    const [t, other] = [await makeTenant(), await makeTenant()];
    const done = await started(t, [row("P-1", {}), row("", {})]);
    await run(t, done);
    const running = await started(other, [row("P-1", {})]);
    const later = await store(t, [row("P-2", {})]);
    await pg.query(
      "update import_jobs set purge_after = now() - interval '1 minute' where id = any($1)",
      [[done, running]],
    );
    // The details of an archived client go too.
    await archive(other, true);
    const kept =
      "select row_no, preview, outcome, reason_codes, order_id from import_rows where job_id = $1 order by 1";
    const before = await all(kept, [done]);
    logs = [];
    await purgeImports(app, tdb.relayUrl, logger);
    expect(logs).toEqual([
      { message: "order files purged", meta: { due: 2, purged: 2, failed: 0 } },
    ]);
    const plain = (id: string) =>
      all(
        `select j.file_name, j.header, j.purged_at is not null as purged, j.row_count,
                (select count(*)::int from import_rows r where r.job_id = j.id
                    and (r.cells_enc is not null or r.order_ref is not null)) as held
           from import_jobs j where j.id = $1`,
        [id],
      );
    expect(await plain(done)).toEqual([
      { file_name: "", header: [], purged: true, row_count: 2, held: 0 },
    ]);
    expect(await plain(running)).toMatchObject([{ purged: true, held: 0 }]);
    expect(await plain(later)).toMatchObject([{ file_name: "orders.csv", purged: false, held: 1 }]);
    expect(await all(kept, [done])).toEqual(before);
    expect(await read(t, done)).toEqual({ ...DONE, ...NONE, created: 1, error: 1 });
    expect(
      await all(
        "select target_id, actor_user_id, details from audit_log where action = 'import.purged' and target_id = $1",
        [done],
      ),
    ).toEqual([{ target_id: done, actor_user_id: null, details: {} }]);
    // Nothing is left to do, and nothing can be started or goes on.
    await purgeImports(app, tdb.relayUrl, logger);
    expect(logs.at(-1)!.meta).toEqual({ due: 0, purged: 0, failed: 0 });
    await expect(start(t, done)).rejects.toMatchObject({ code: "ROWS_PURGED" });
    // The purge ended the one that still ran, with no job alive; a late one changes nothing.
    const ended = {
      status: "failed",
      errorCode: "ROWS_PURGED",
      ended: true,
      ...NONE,
      pending: 1,
    };
    expect(await read(other, running)).toEqual(ended);
    await run(other, running);
    expect(await read(other, running)).toEqual(ended);
    expect(await ordersOf(other)).toEqual([]);
  });

  it("AC-9: an import that has tried every row but was not ended is done after the purge", async () => {
    const t = await makeTenant();
    const importId = await started(t, [row("1", {})]);
    await run(t, importId);
    await pg.query(
      `update import_jobs set status = 'importing', finished_at = null,
              purge_after = now() - interval '1 minute' where id = $1`,
      [importId],
    );
    await purgeImports(app, tdb.relayUrl, logger);
    expect(await read(t, importId)).toEqual({ ...DONE, ...NONE, created: 1 });
  });

  it("AC-9: the purge goes past its first 100, and one that fails stops no other", async () => {
    const t = await makeTenant();
    const first = await store(t, [row("1", {})]);
    await pg.query(
      `insert into import_jobs (org_id, client_id, store_id, file_name, file_sha256, row_count,
                                header, mapping, ready_count, created_by)
       select org_id, client_id, store_id, file_name, 'copy ' || n, row_count, header, mapping,
              ready_count, created_by
         from import_jobs, generate_series(1, 204) n where id = $1`,
      [first],
    );
    await pg.query(
      `insert into import_rows (job_id, row_no, org_id, client_id, order_ref, cells_enc, preview)
       select j.id, r.row_no, r.org_id, r.client_id, r.order_ref, r.cells_enc, r.preview
         from import_rows r join import_jobs j on j.client_id = r.client_id and j.id <> r.job_id
        where r.job_id = $1`,
      [first],
    );
    await pg.query(
      "update import_jobs set purge_after = now() - interval '1 minute' where client_id = $1",
      [t.clientId],
    );
    // The first in the purge's order, so all the others come after the one that fails.
    const [bad] = await all<{ id: string }>(
      "select id from import_jobs where client_id = $1 order by id limit 1",
      [t.clientId],
    );
    const held = () =>
      all<{ id: string }>(
        `select j.id from import_jobs j join import_rows r on r.job_id = j.id
          where j.client_id = $1 and j.purged_at is null and j.file_name = 'orders.csv'
            and r.cells_enc is not null and r.order_ref is not null`,
        [t.clientId],
      );
    expect(await held()).toHaveLength(205);
    await pg.query(`
      create function public.refuse_purge() returns trigger language plpgsql as
        $$ begin raise exception 'Jane Smith is refused' using errcode = 'XX001'; end $$;
      create trigger refuse_purge before update on import_jobs for each row
        when (new.id = '${bad!.id}') execute function public.refuse_purge()`);
    try {
      await expect(purgeImports(app, tdb.relayUrl, logger)).rejects.toThrow(
        "1 order files could not be purged",
      );
    } finally {
      await pg.query("drop function public.refuse_purge() cascade");
    }
    expect(logs).toEqual([
      {
        message: "order file not purged",
        meta: { importId: bad!.id, error: expect.any(String) as string },
      },
      { message: "order files purged", meta: { due: 205, purged: 204, failed: 1 } },
    ]);
    // It left nothing half done, and the next try takes it.
    expect(await held()).toEqual([bad]);
    await purgeImports(app, tdb.relayUrl, logger);
    expect(await held()).toEqual([]);
  }, 60_000);

  it("the whole way: a start reaches the orders through the queues, and the purge its rows", async () => {
    await pg.query("update outbox set sent_at = now() where sent_at is null");
    const t = await makeTenant();
    const importId = await store(t, [row("Q-1", {}), row("Q-2", { address: "" })]);
    const worker = await startWorker({
      connectionString: tdb.appUrl,
      poolMax: 4,
      relayConnectionString: tdb.relayUrl,
      authConnectionString: tdb.authUrl,
      channels: { protection: dp, connector: new FakeShopify() },
      logger,
    });
    const wait = { timeout: 30_000, interval: 200 };
    try {
      await start(t, importId);
      await expect.poll(() => read(t, importId), wait).toEqual({ ...DONE, ...NONE, created: 2 });
      await pg.query(
        "update import_jobs set purge_after = now() - interval '1 day' where id = $1",
        [importId],
      );
      await worker.queue.send(jobs.importsPurge, {});
      await expect
        .poll(() => logs.some((l) => l.message === "order files purged"), wait)
        .toBe(true);
      expect(
        await all("select 1 from import_rows where job_id = $1 and cells_enc is not null", [
          importId,
        ]),
      ).toEqual([]);
    } finally {
      await worker.stop();
    }
  }, 90_000);
});
