import { PgBoss } from "pg-boss";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, testBaseUrl, type TestDatabase } from "@pns/db/testing";
import { jobs } from "@pns/shared";
import { allQueueNames, setupQueues } from "./setup";
import { MissingQueueError, startWorker, type RunningWorker } from "./worker";

// Integration (spec 0003, AC-11): the worker runs as the app login on a queue the
// migrator set up. Own database per file. Skipped locally without a database URL,
// never in CI.
const baseUrl = testBaseUrl();
const quiet = { info: () => undefined, error: () => undefined };

describe.skipIf(!baseUrl && !process.env.CI)("startWorker", () => {
  const handled: unknown[] = [];
  const cleanups: unknown[] = [];
  let tdb: TestDatabase;
  let worker: RunningWorker;

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    await setupQueues(tdb.url);
    await setupQueues(tdb.url); // safe to run again
    worker = await startWorker({
      connectionString: tdb.appUrl,
      poolMax: 3,
      relayConnectionString: tdb.relayUrl,
      authConnectionString: tdb.authUrl,
      logger: {
        info: (message, meta) => {
          if (message === "noop job handled") handled.push(meta?.note);
          if (message === "auth cleanup done") cleanups.push(meta);
        },
        error: () => undefined,
      },
    });
  }, 30_000);
  afterAll(async () => {
    await worker?.stop();
    await tdb?.drop();
  });

  it("reports healthy once started", async () => {
    expect(await worker.queue.isHealthy()).toBe(true);
  });

  it("sends a job as pns_app and the noop handler processes it", async () => {
    const note = `scaffold-${Date.now()}`;
    const id = await worker.queue.send(jobs.noop, { note });
    expect(id).toBeTypeOf("string");
    await expect.poll(() => handled.includes(note), { timeout: 15_000, interval: 250 }).toBe(true);
  });

  it("runs the auth sweep on its own pns_auth connection (ADR 0005)", async () => {
    await worker.queue.send(jobs.authCleanup, {});
    await expect.poll(() => cleanups.length, { timeout: 15_000, interval: 250 }).toBe(1);
    expect(cleanups[0]).toEqual({ sessions: 0, verifications: 0, lockouts: 0, rateLimits: 0 });
  });

  it("the auth login reaches nothing in pgboss (ADR 0005)", async () => {
    const auth = new Client({ connectionString: tdb.authUrl });
    await auth.connect();
    try {
      for (const q of ["select count(*) from pgboss.job", "select count(*) from pgboss.queue"]) {
        await expect(auth.query(q), q).rejects.toMatchObject({ code: "42501" });
      }
    } finally {
      await auth.end();
    }
  });

  it("rejects a payload that fails its Zod schema", async () => {
    await expect(worker.queue.send(jobs.noop, { note: 42 } as never)).rejects.toThrow();
  });

  it("the migrator owns every pg-boss table and the app can create or drop nothing", async () => {
    const c = new Client({ connectionString: tdb.url });
    await c.connect();
    try {
      const { rows } = await c.query(
        "select distinct tableowner from pg_tables where schemaname = 'pgboss'",
      );
      expect(rows).toEqual([{ tableowner: new URL(tdb.url).username }]);
    } finally {
      await c.end();
    }
    const app = new Client({ connectionString: tdb.appUrl });
    await app.connect();
    try {
      for (const q of [
        "create table pgboss.x (id int)",
        "drop table pgboss.job",
        "create schema y",
        "create table public.x (id int)",
      ]) {
        await expect(app.query(q), q).rejects.toThrow(/permission denied|must be owner/);
      }
    } finally {
      await app.end();
    }
  });

  it("fails at start, naming the queue, when a queue is missing", async () => {
    const missing = allQueueNames()[1]!;
    const owner = new PgBoss({ connectionString: tdb.url, max: 1, supervise: false });
    owner.on("error", () => undefined);
    await owner.start();
    await owner.deleteQueue(missing);
    await owner.stop({ graceful: false });

    const err = await startWorker({
      connectionString: tdb.appUrl,
      poolMax: 1,
      relayConnectionString: tdb.relayUrl,
      authConnectionString: tdb.authUrl,
      logger: quiet,
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(MissingQueueError);
    expect((err as Error).message).toContain(missing);
    await setupQueues(tdb.url); // put it back
  });
});

describe("startWorker without a relay login", () => {
  it("refuses to consume", async () => {
    if (!baseUrl && !process.env.CI) return;
    const tdb = await createTestDatabase(baseUrl ?? "");
    try {
      await setupQueues(tdb.url);
      await expect(
        startWorker({ connectionString: tdb.appUrl, poolMax: 1, logger: quiet }),
      ).rejects.toThrow(/DATABASE_RELAY_URL/);
    } finally {
      await tdb.drop();
    }
  }, 30_000);
});

describe("startWorker without an auth login", () => {
  it("refuses to consume (the daily auth sweep runs as pns_auth, ADR 0005)", async () => {
    if (!baseUrl && !process.env.CI) return;
    const tdb = await createTestDatabase(baseUrl ?? "");
    try {
      await setupQueues(tdb.url);
      await expect(
        startWorker({
          connectionString: tdb.appUrl,
          poolMax: 1,
          relayConnectionString: tdb.relayUrl,
          logger: quiet,
        }),
      ).rejects.toThrow(/DATABASE_AUTH_URL/);
      // A send only client (the API with WORKER_IN_PROCESS=false) needs neither.
      const sender = await startWorker({
        connectionString: tdb.appUrl,
        poolMax: 1,
        consume: false,
        logger: quiet,
      });
      await sender.stop();
    } finally {
      await tdb.drop();
    }
  }, 30_000);
});
