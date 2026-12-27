import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MigratorDatabase, schema as s } from "@pns/db";
import { createTestDatabase, testBaseUrl, type TestDatabase } from "@pns/db/testing";
import { jobs } from "@pns/shared";
import { cleanHandler } from "./clean-handler";
import { PGBOSS_SCHEMA } from "./queues";
import { setupQueues } from "./setup";

// Integration (spec 0021 AC-1): what pg-boss keeps of a failed job, on a real queue.
const baseUrl = testBaseUrl();

/** A note Postgres refuses, so its error's `detail` holds the whole row. */
const badNote = () => ({
  id: randomUUID(),
  orgId: randomUUID(),
  clientId: randomUUID(),
  orderId: randomUUID(),
  type: "internal" as const,
  bodyEnc: "HIDE Smith\n    at HIDE Street 5, back door",
  visibleToClient: false,
  authorKind: "HIDE" as never,
});

describe.skipIf(!baseUrl && !process.env.CI)("cleanHandler on a real queue", () => {
  let tdb: TestDatabase;
  let owner: MigratorDatabase;
  let pg: Client;
  let boss: PgBoss;

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    await setupQueues(tdb.url);
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 1, applicationName: "t" });
    pg = new Client({ connectionString: tdb.url });
    await pg.connect();
    boss = new PgBoss({
      connectionString: tdb.appUrl,
      max: 2,
      schema: PGBOSS_SCHEMA,
      migrate: false,
      createSchema: false,
      reindex: false,
    });
    boss.on("error", () => undefined);
    await boss.start();
  }, 30_000);
  afterAll(async () => {
    await boss?.stop({ graceful: false });
    await pg?.end();
    await owner?.close();
    await tdb?.drop();
  });

  /** Runs one job that fails this way, and returns what pg-boss stored of its error. */
  async function storedError(fail: () => Promise<unknown>, wrap = cleanHandler) {
    const queue = jobs.noop.name;
    const id = await boss.send(queue, { note: "x" }, { retryLimit: 0 });
    await boss.work(
      queue,
      { pollingIntervalSeconds: 0.5 },
      wrap(async () => {
        await fail();
      }),
    );
    try {
      const read = async () => {
        const { rows } = await pg.query<{ state: string; output: string | null }>(
          "select state, output::text from pgboss.job where id = $1",
          [id],
        );
        return rows[0];
      };
      await expect
        .poll(async () => (await read())?.state, { timeout: 15_000, interval: 100 })
        .toBe("failed");
      return (await read())!.output!;
    } finally {
      await boss.offWork(queue);
    }
  }

  const failedQuery = () => owner.transaction((tx) => tx.insert(s.orderNotes).values(badNote()));
  const failedPostgres = () => {
    const n = badNote();
    return pg.query(
      `insert into order_notes
         (id, org_id, client_id, order_id, type, body_enc, visible_to_client, author_kind)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [n.id, n.orgId, n.clientId, n.orderId, n.type, n.bodyEnc, n.visibleToClient, n.authorKind],
    );
  };

  it("stores a failed query without its values, with its SQL, SQLSTATE and constraint", async () => {
    const output = await storedError(failedQuery);
    expect(output).not.toContain("HIDE");
    expect(output).not.toContain("Failing row");
    expect(output).toContain("(values removed)");
    expect(output).toMatch(/insert into \\"order_notes\\"/);
    expect(output).toContain('"23514"');
    expect(output).toMatch(/"constraint": "order_notes_\w+"/);
  }, 20_000);

  it("stores an error of Postgres without its detail", async () => {
    const output = await storedError(failedPostgres);
    expect(output).not.toContain("HIDE");
    expect(output).not.toContain("Failing row");
    expect(output).toContain('"23514"');
    expect(output).toMatch(/"constraint": "order_notes_\w+"/);
  }, 20_000);

  it("is what keeps them out: without it pg-boss stores both", async () => {
    const bare = ((handler) => handler) as typeof cleanHandler;
    expect(await storedError(failedQuery, bare)).toContain("HIDE Smith");
    expect(await storedError(failedPostgres, bare)).toContain("Failing row");
  }, 40_000);
});

describe("cleanHandler", () => {
  it("passes the batch and the result through, and any other error as it is", async () => {
    const batch = [{ id: "1" }] as never[];
    await expect(cleanHandler((b) => Promise.resolve(b))(batch)).resolves.toBe(batch);
    const error = new Error("3 orders of the client could not be rechecked");
    await expect(cleanHandler(() => Promise.reject(error))(batch)).rejects.toBe(error);
    const thrown = () => {
      throw error;
    };
    await expect(cleanHandler(thrown)(batch)).rejects.toBe(error);
  });

  it("wraps the handler of every `work` call in the worker", () => {
    const files = readdirSync(__dirname, { recursive: true, encoding: "utf8" }).filter(
      (f) => f.endsWith(".ts") && !f.endsWith(".test.ts"),
    );
    const calls = files.flatMap((file) =>
      readFileSync(join(__dirname, file), "utf8")
        .split(/\.work\s*(?:<[^(]*>)?\(/)
        .slice(1)
        .map((rest) => ({ file, wrapped: /^[^()]*,\s*cleanHandler\(/.test(rest) })),
    );
    expect(calls.length).toBeGreaterThanOrEqual(6);
    expect(calls.filter((c) => !c.wrapped)).toEqual([]);
  });
});
