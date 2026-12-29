import { randomUUID } from "node:crypto";
import { guessImportMapping } from "@pns/domain";
import { eq } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Database, MigratorDatabase, type TenantScope } from "../database";
import { createDataProtection } from "../protection";
import * as s from "../schema";
import { createTestDatabase, testBaseUrl, testKey } from "../testing";
import { decryptImportCells } from "./cells";
import { changeImportMapping, createImport, listImportRows, readImport } from "./index";

// Integration (spec 0025): the stored files as the app login sees them, and the list of the
// purge job. Made up people only.
const baseUrl = testBaseUrl();
const HEADER = ["Order", "Name", "SKU", "Qty"];

describe.skipIf(!baseUrl && !process.env.CI)("stored order files", () => {
  const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
  let tdb: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: MigratorDatabase;
  let app: Database;
  let pg: Client;
  let a: Awaited<ReturnType<typeof makeOrg>>;
  let b: Awaited<ReturnType<typeof makeOrg>>;

  const makeOrg = (label: string) =>
    owner.transaction(async (tx) => {
      const [org] = await tx
        .insert(s.organizations)
        .values({ slug: `${label}-${randomUUID().slice(0, 8)}`, name: label })
        .returning();
      const orgId = org!.id;
      const [wh] = await tx
        .insert(s.warehouses)
        .values({ orgId, code: "W1", name: "W1", isDefault: true })
        .returning();
      const [user] = await tx
        .insert(s.users)
        .values({ orgId, email: `${randomUUID()}@example.com`, name: "Admin", role: "admin" })
        .returning();
      const client = async (code: string) => {
        const [row] = await tx
          .insert(s.clients)
          .values({ orgId, warehouseId: wh!.id, code, name: code, status: "active" })
          .returning();
        await tx
          .insert(s.stores)
          .values({ orgId, clientId: row!.id, channel: "manual", name: "Manual and CSV" });
        return row!.id;
      };
      return { orgId, userId: user!.id, c1: await client("C1"), c2: await client("C2") };
    });
  type Org = typeof a;

  const scope = (org: Org, clientIds: TenantScope["clientIds"] = "all"): TenantScope => ({
    orgId: org.orgId,
    clientIds,
    userId: org.userId,
  });
  const storeFile = (org: Org, clientId: string, fileSha256: string) =>
    app.withScope(scope(org), (tx) =>
      createImport(tx, dp, {
        clientId,
        userId: org.userId,
        fileName: "orders.csv",
        fileSha256,
        header: HEADER,
        rows: [{ rowNo: 2, cells: ["1001", "Jane Smith", "TEE", "1"] }],
      }),
    );
  const store = async (org: Org, clientId: string) =>
    (await storeFile(org, clientId, randomUUID())).job;
  const codeOf = async (work: Promise<unknown>) => {
    try {
      await work;
    } catch (error) {
      const e = error as { code?: string; cause?: { code?: string } };
      return e.cause?.code ?? e.code;
    }
    return "none";
  };

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 2, applicationName: "t" });
    app = new Database({ connectionString: tdb.appUrl, poolMax: 2, applicationName: "t" });
    pg = new Client({ connectionString: tdb.url });
    await pg.connect();
    a = await makeOrg("a");
    b = await makeOrg("b");
  }, 60_000);

  afterAll(async () => {
    await pg?.end();
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  it("row level security: only the clients of the scope, in both tables", async () => {
    const [one, two, foreign] = [await store(a, a.c1), await store(a, a.c2), await store(b, b.c1)];
    const seen = (as: TenantScope) =>
      app.withScope(as, async (tx) => ({
        jobs: (await tx.select({ id: s.importJobs.id }).from(s.importJobs)).map((r) => r.id).sort(),
        rows: (await tx.select({ id: s.importRows.jobId }).from(s.importRows))
          .map((r) => r.id)
          .sort(),
      }));
    const both = (...ids: string[]) => ({ jobs: ids.sort(), rows: ids });
    expect(await seen(scope(a))).toEqual(both(one.id, two.id));
    expect(await seen(scope(a, [a.c1]))).toEqual(both(one.id));
    expect(await seen(scope(a, []))).toEqual(both());
    expect(await seen(scope(b))).toEqual(both(foreign.id));
    // A client of another org in the list opens nothing.
    expect(await seen(scope(b, [a.c1]))).toEqual(both());
  });

  it("row level security: no write outside the scope, no delete, and the file stays", async () => {
    const job = await store(a, a.c2);
    const only = scope(a, [a.c1]);
    const [row] = await owner.transaction((tx) =>
      tx.select().from(s.importRows).where(eq(s.importRows.jobId, job.id)),
    );
    const { purgeAfter: _purge, ...copy } = { ...job, id: randomUUID() };
    expect(await codeOf(app.withScope(only, (tx) => tx.insert(s.importJobs).values(copy)))).toBe(
      "42501",
    );
    expect(
      await codeOf(
        app.withScope(only, (tx) => tx.insert(s.importRows).values({ ...row!, rowNo: 9 })),
      ),
    ).toBe("42501");
    // A row can't be put under a client its file is not of.
    expect(
      await codeOf(
        app.withScope(scope(a), (tx) =>
          tx.insert(s.importRows).values({ ...row!, rowNo: 9, clientId: a.c1 }),
        ),
      ),
    ).toBe("23503");
    const changed = await app.withScope(only, async (tx) => [
      await tx.update(s.importJobs).set({ status: "done" }).returning({ id: s.importJobs.id }),
      await tx.update(s.importRows).set({ cellsEnc: null }).returning({ id: s.importRows.jobId }),
      await changeImportMapping(tx, dp, job.id, {}),
      await readImport(tx, job.id),
    ]);
    expect((changed[0] as { id: string }[]).map((r) => r.id)).not.toContain(job.id);
    expect((changed[1] as { id: string }[]).map((r) => r.id)).not.toContain(job.id);
    expect(changed.slice(2)).toEqual([undefined, undefined]);
    for (const table of [s.importJobs, s.importRows]) {
      expect(await codeOf(app.withScope(scope(a), (tx) => tx.delete(table)))).toBe("42501");
    }
    for (const set of [{ fileSha256: "x" }, { purgeAfter: new Date() }, { clientId: a.c1 }]) {
      expect(await codeOf(app.withScope(scope(a), (tx) => tx.update(s.importJobs).set(set)))).toBe(
        "42501",
      );
    }
  });

  it("the same file is one import, also at once, until it is purged", async () => {
    const sha = randomUUID();
    const both = await Promise.all([storeFile(a, a.c1, sha), storeFile(a, a.c1, sha)]);
    expect(both.map((r) => r.created).sort()).toEqual([false, true]);
    expect(both[0].job).toEqual(both[1].job);
    const { job } = both[0];
    const other = await storeFile(a, a.c2, sha);
    expect(other.created).toBe(true);
    expect(other.job.id).not.toBe(job.id);
    // The purge empties all that is plain text too, as the app login.
    await app.withScope(scope(a), async (tx) => {
      await tx
        .update(s.importJobs)
        .set({ fileName: "", header: [], purgedAt: new Date() })
        .where(eq(s.importJobs.id, job.id));
      await tx
        .update(s.importRows)
        .set({ cellsEnc: null, orderRef: null })
        .where(eq(s.importRows.jobId, job.id));
    });
    const again = await storeFile(a, a.c1, sha);
    expect(again.created).toBe(true);
    expect(again.job.id).not.toBe(job.id);
  });

  it("a row's cells decrypt in their own place only", async () => {
    const job = await store(a, a.c1);
    const [row] = await owner.transaction((tx) =>
      tx.select().from(s.importRows).where(eq(s.importRows.jobId, job.id)),
    );
    const place = { orgId: a.orgId, jobId: job.id, rowNo: 2 };
    expect(decryptImportCells(dp, place, row!.cellsEnc!)[1]).toBe("Jane Smith");
    for (const other of [{ rowNo: 3 }, { jobId: randomUUID() }, { orgId: b.orgId }]) {
      expect(() => decryptImportCells(dp, { ...place, ...other }, row!.cellsEnc!)).toThrow();
    }
  });

  it("works a row out anew when a product was added since", async () => {
    const job = await store(a, a.c1);
    const reasons = () =>
      app.withScope(scope(a), async (tx) => {
        const now = await readImport(tx, job.id);
        return (await listImportRows(tx, now!, { limit: 5 })).map((r) => r.reasons);
      });
    expect(await reasons()).toEqual([["address_incomplete", "sku_unmapped"]]);
    await owner.transaction((tx) =>
      tx.insert(s.skus).values({ orgId: a.orgId, clientId: a.c1, sku: "tee", name: "Tee" }),
    );
    await app.withScope(scope(a), (tx) =>
      changeImportMapping(tx, dp, job.id, guessImportMapping(HEADER)),
    );
    expect(await reasons()).toEqual([["address_incomplete"]]);
  });

  it("imports_to_purge lists what is due over every org, after an id, 1,000 at most", async () => {
    await pg.query("delete from import_rows");
    await pg.query("delete from import_jobs");
    const due = [await store(a, a.c1), await store(b, b.c1)].map((job) => job.id).sort();
    const later = await store(a, a.c1);
    const done = await store(a, a.c1);
    await pg.query("update import_jobs set purge_after = now() - interval '1 day' where id <> $1", [
      later.id,
    ]);
    await pg.query("update import_jobs set purged_at = now() where id = $1", [done.id]);
    const relay = new Client({ connectionString: tdb.relayUrl });
    await relay.connect();
    const list = async (after: string | null, limit: number | null) =>
      (
        await relay.query<{ org_id: string; client_id: string; job_id: string }>(
          "select * from app.imports_to_purge(now(), $1, $2)",
          [after, limit],
        )
      ).rows;
    try {
      const all = await list(null, null);
      expect(all.map((r) => r.job_id)).toEqual(due);
      expect(all).toContainEqual({
        org_id: b.orgId,
        client_id: b.c1,
        job_id: expect.any(String) as string,
      });
      expect((await list(null, 1)).map((r) => r.job_id)).toEqual([due[0]]);
      expect((await list(due[0]!, 10)).map((r) => r.job_id)).toEqual([due[1]]);
      await pg.query(
        `insert into import_jobs (org_id, client_id, store_id, file_name, file_sha256, row_count,
                                  header, mapping, created_by, purge_after)
         select org_id, client_id, store_id, 'f', 'x', 0, '[]', '{}', created_by, now() - interval '1 day'
           from import_jobs, generate_series(1, 1100) where id = $1`,
        [later.id],
      );
      expect(await list(null, 5_000)).toHaveLength(1_000);
      expect(await list(null, null)).toHaveLength(100);
      // Only this login may ask, and it reads neither table.
      expect(await codeOf(relay.query("select 1 from import_jobs"))).toBe("42501");
      const asApp = new Client({ connectionString: tdb.appUrl });
      await asApp.connect();
      expect(await codeOf(asApp.query("select * from app.imports_to_purge(now(), null, 1)"))).toBe(
        "42501",
      );
      await asApp.end();
    } finally {
      await relay.end();
    }
  });
});
