import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";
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
  const thrownBy = (thrown: unknown) =>
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    cleanHandler(() => Promise.reject(thrown))([]).then(
      () => undefined,
      (e: unknown) => e as Error,
    );

  it("passes the batch on and stores no result, and throws any other error as it is", async () => {
    const batch = [{ id: "1" }] as never[];
    const got: unknown[] = [];
    const handler = cleanHandler((b) => Promise.resolve(void got.push(b)));
    await expect(handler(batch)).resolves.toBeUndefined();
    expect(got[0]).toBe(batch);
    const error = new Error("3 orders of the client could not be rechecked");
    expect(await thrownBy(error)).toBe(error);
    const thrown = () => {
      throw error;
    };
    await expect(cleanHandler(thrown)(batch)).rejects.toBe(error);
  });

  const query = () =>
    Object.assign(new Error("Failed query: select $1\nparams: HIDE"), {
      query: "select $1",
      params: ["HIDE"],
    });
  const plain = { query: "select $1", params: ["HIDE"] };
  it.each<[string, () => unknown]>([
    ["a list of errors", () => new AggregateError([query(), plain, "HIDE"], "outer")],
    ["another property", () => Object.assign(new Error("outer"), { failed: query(), at: [plain] })],
    ["a cause that is no error", () => new Error("outer", { cause: plain })],
    ["a list behind a cause", () => new Error("outer", { cause: new AggregateError([query()]) })],
    ["its own way to be written", () => Object.assign(new Error("outer"), { toJSON: () => plain })],
    ["a plain object", () => plain],
    ["an error that can't be changed", () => Object.freeze(new AggregateError([query()], "outer"))],
  ])("stores no value from %s", async (_name, make) => {
    // `inspect` shows what pg-boss would write out: every own property, `cause` and `errors`.
    const error = await thrownBy(make());
    expect(error).toBeInstanceOf(Error);
    expect(inspect(error, { depth: 10, showHidden: true })).not.toContain("HIDE");
  });

  it("keeps the errors of a list, and does not hang on one that points back", async () => {
    const list = new AggregateError([new Error("connect ECONNREFUSED"), query()]);
    list.cause = list;
    const { errors } = (await thrownBy(list)) as AggregateError;
    expect(errors.map((e: Error) => e.message)).toEqual([
      "connect ECONNREFUSED",
      "Failed query: select $1\n(values removed)",
    ]);
  });

  it("wraps the handler of every `work` call in the worker", () => {
    const files = readdirSync(__dirname, { recursive: true, encoding: "utf8" }).filter(
      (f) => f.endsWith(".ts") && !f.endsWith(".test.ts"),
    );
    const sources = files.map((file) => ({
      file,
      // Code only: a comment may name `boss.work`.
      text: readFileSync(join(__dirname, file), "utf8").replace(
        /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm,
        "",
      ),
    }));
    const calls = sources.flatMap(({ file, text }) =>
      text
        .split(/\.work\s*(?:<[^(]*>)?\(/)
        .slice(1)
        .map((rest) => ({ file, wrapped: /^[^()]*,\s*cleanHandler\(/.test(rest) })),
    );
    expect(calls.length).toBeGreaterThanOrEqual(6);
    expect(calls.filter((c) => !c.wrapped)).toEqual([]);
    // Other ways to the same place, which the scan above can't follow. `fail` stores its argument.
    const around =
      /\.work\b(?!\s*[(<])|\[\s*["'`]work["'`]|\{[^{}=]*\bwork\b[^{}=]*\}\s*=|\.fail\s*\(/;
    expect(sources.filter(({ text }) => around.test(text)).map(({ file }) => file)).toEqual([]);
  });
});
