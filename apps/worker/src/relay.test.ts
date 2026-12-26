import { randomUUID } from "node:crypto";
import { Client, Pool } from "pg";
import { PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Database, emitEvent, MigratorDatabase, schema as s } from "@pns/db";
import { createTestDatabase, testBaseUrl, type TestDatabase } from "@pns/db/testing";
import { events, jobs } from "@pns/shared";
import { DEAD_LETTER_QUEUE, PGBOSS_SCHEMA, queueDefinitions } from "./queues";
import { jobIdFor, ParkedRows, relayOnce, startRelay } from "./relay";
import { setupQueues } from "./setup";
import { startWorker, type RunningWorker } from "./worker";

// Integration (spec 0006): outbox to queue, at least once, handled once, dead letters.
const baseUrl = testBaseUrl();
const quiet = { info: () => undefined, error: () => undefined };

const bossFor = (connectionString: string) =>
  new PgBoss({
    connectionString,
    max: 2,
    schema: PGBOSS_SCHEMA,
    migrate: false,
    createSchema: false,
    reindex: false,
    supervise: false,
    schedule: false,
  });

describe.skipIf(!baseUrl && !process.env.CI)("outbox relay (spec 0006)", () => {
  let tdb: TestDatabase;
  let app: Database;
  let orgId: string;

  async function sql<T extends Record<string, unknown>>(q: string, v: unknown[] = []) {
    const c = new Client({ connectionString: tdb.url });
    await c.connect();
    try {
      return (await c.query<T>(q, v)).rows;
    } finally {
      await c.end();
    }
  }
  const emit = (note: string) =>
    app.withScope({ orgId, clientIds: "all", userId: null }, (tx) =>
      emitEvent(tx, { type: "system.noop", orgId, payload: { note } }),
    );
  const jobCount = async (ids: string[]) =>
    (
      await sql<{ n: number }>(
        `select count(*)::int as n from pgboss.job where name = $1 and data->>'eventId' = any($2)`,
        [jobs.eventProbe.name, ids],
      )
    )[0]!.n;

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    await setupQueues(tdb.url);
    app = new Database({ connectionString: tdb.appUrl, poolMax: 2, applicationName: "t" });
    const owner = new MigratorDatabase({
      connectionString: tdb.url,
      poolMax: 1,
      applicationName: "t",
    });
    const [org] = await owner.transaction((tx) =>
      tx
        .insert(s.organizations)
        .values({ slug: `relay-${randomUUID().slice(0, 8)}`, name: "R" })
        .returning(),
    );
    orgId = org!.id;
    await owner.close();
  }, 30_000);
  afterAll(async () => {
    await app?.close();
    await tdb?.drop();
  });

  it("job ids are stable per event and queue", () => {
    const e = randomUUID();
    expect(jobIdFor(e, "a")).toBe(jobIdFor(e, "a"));
    expect(jobIdFor(e, "a")).not.toBe(jobIdFor(e, "b"));
    expect(jobIdFor(e, "a")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  describe("event routes", () => {
    it("every route in the event registry is a queue the worker creates", () => {
      const defined = new Set<string>(queueDefinitions.map((q) => q.name));
      for (const [type, spec] of Object.entries(events)) {
        for (const queue of spec.routes) expect([type, defined.has(queue)]).toEqual([type, true]);
      }
    });
  });

  it("keeps relaying after its database connections are cut", async () => {
    const boss = bossFor(tdb.relayUrl);
    boss.on("error", () => undefined);
    await boss.start();
    const errors: string[] = [];
    const relay = startRelay(
      tdb.relayUrl,
      boss,
      { info: () => undefined, error: (m) => void errors.push(m) },
      50,
    );
    try {
      const first = await emit("before the cut");
      await expect.poll(() => jobCount([first]), { timeout: 5_000 }).toBe(1);
      const cut = await sql(
        "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'pns-relay' and datname = current_database()",
      );
      expect(cut.length).toBeGreaterThan(0);
      const second = await emit("after the cut");
      await expect.poll(() => jobCount([second]), { timeout: 5_000 }).toBe(1);
      expect(errors.length).toBeGreaterThan(0);
    } finally {
      await relay.stop();
      await boss.stop({ graceful: false });
      // The worker below takes one job every two seconds: leave it no backlog.
      await sql("delete from pgboss.job where name = $1", [jobs.eventProbe.name]);
    }
  }, 15_000);

  describe("relayOnce, no worker running", () => {
    let boss: PgBoss;
    let pool: Pool;
    const errors: string[] = [];
    const log = { info: () => undefined, error: (m: string) => void errors.push(m) };
    beforeAll(async () => {
      boss = bossFor(tdb.relayUrl);
      boss.on("error", () => undefined);
      await boss.start();
      pool = new Pool({ connectionString: tdb.relayUrl, max: 3 });
    });
    afterAll(async () => {
      await boss?.stop({ graceful: false });
      await pool?.end();
    });

    it("AC-8: two relays at once deliver each event once, a resend adds no job", async () => {
      const ids = await Promise.all(["a", "b", "c"].map((n) => emit(n)));
      const [x, y] = await Promise.all([
        relayOnce(pool, boss, log, new ParkedRows()),
        relayOnce(pool, boss, log, new ParkedRows()),
      ]);
      expect(x + y).toBe(3);
      expect(await jobCount(ids)).toBe(3);
      const sent = await sql<{ n: number }>(
        "select count(*)::int as n from outbox where id = any($1) and sent_at is not null",
        [ids],
      );
      expect(sent[0]!.n).toBe(3);
      // As if a crash lost the mark: the next pass sends again, and nothing doubles.
      await sql("update outbox set sent_at = null where id = any($1)", [ids]);
      expect(await relayOnce(pool, boss, log, new ParkedRows())).toBe(3);
      expect(await jobCount(ids)).toBe(3);
    });

    it("AC-8: an event type this worker doesn't know stays unsent, and is logged", async () => {
      const [row] = await sql<{ id: string }>(
        "insert into outbox (org_id, type, payload) values ($1, 'test.unknown', '{}') returning id",
        [orgId],
      );
      await relayOnce(pool, boss, log, new ParkedRows());
      const [after] = await sql<{ sent: boolean }>(
        "select sent_at is not null as sent from outbox where id = $1",
        [row!.id],
      );
      expect(after!.sent).toBe(false); // kept for a worker that knows the type
      expect(errors).toContain("outbox event type not in the registry");
      await sql("update outbox set sent_at = now() where id = $1", [row!.id]); // tidy up
    });

    it("AC-8: a row whose send fails stays unsent; the rest of the batch goes out", async () => {
      const ids = await Promise.all(["d", "e", "f"].map((n) => emit(n)));
      const bad = ids[1]!;
      const flaky = {
        send: (queue: string, data: { eventId: string }, opts: object) =>
          data.eventId === bad
            ? Promise.reject(new Error("queue missing"))
            : boss.send(queue, data, opts),
      } as unknown as PgBoss;
      const parked = new ParkedRows(0); // retry at once, for this test
      expect(await relayOnce(pool, flaky, log, parked)).toBe(2);
      const unsent = await sql<{ id: string }>(
        "select id from outbox where id = any($1) and sent_at is null",
        [ids],
      );
      expect(unsent.map((r) => r.id)).toEqual([bad]);
      expect(await jobCount(ids)).toBe(2);
      expect(errors).toContain("outbox event could not be sent");
      expect(await relayOnce(pool, boss, log, parked)).toBe(1); // the next pass sends it
      expect(await jobCount(ids)).toBe(3);
    });

    it("AC-8: a full batch of stuck rows never hides the newer rows behind it", async () => {
      const stuck: string[] = [];
      for (let i = 0; i < 100; i++) stuck.push(await emit(`stuck ${i}`));
      const good = await emit("behind the stuck ones");
      const failing = new Set(stuck);
      const flaky = {
        send: (queue: string, data: { eventId: string }, opts: object) =>
          failing.has(data.eventId)
            ? Promise.reject(new Error("queue missing"))
            : boss.send(queue, data, opts),
      } as unknown as PgBoss;
      const parked = new ParkedRows();
      expect(await relayOnce(pool, flaky, log, parked)).toBe(0); // all 100 fail and park
      expect(await relayOnce(pool, flaky, log, parked)).toBe(1); // the newer row goes out
      expect(await jobCount([good])).toBe(1);
      failing.clear();
      expect(await relayOnce(pool, boss, log, new ParkedRows())).toBe(100); // a fresh relay retries them
      // Tidy up: 101 probe jobs would only slow the running worker tests below.
      await sql("delete from pgboss.job where data->>'eventId' = any($1)", [[...stuck, good]]);
    });

    it("AC-8: the relay login reads nothing outside the outbox", async () => {
      const c = new Client({ connectionString: tdb.relayUrl });
      await c.connect();
      try {
        await expect(c.query("select * from audit_log")).rejects.toThrow(/permission denied/);
        await expect(c.query("select * from users")).rejects.toThrow(/permission denied/);
      } finally {
        await c.end();
      }
    });
  });

  describe("the running worker", () => {
    let worker: RunningWorker;
    let failing: PgBoss;
    const reports: Record<string, unknown>[] = [];

    beforeAll(async () => {
      // A queue whose handler always throws, out of retries at once (as the migrator).
      const admin = bossFor(tdb.url);
      admin.on("error", () => undefined);
      await admin.start();
      await admin.createQueue("test.always-fails", {
        retryLimit: 0,
        deadLetter: DEAD_LETTER_QUEUE,
      });
      await admin.stop({ graceful: false });

      await sql("update outbox set sent_at = now() where sent_at is null");
      worker = await startWorker({
        connectionString: tdb.appUrl,
        poolMax: 3,
        relayConnectionString: tdb.relayUrl,
        authConnectionString: tdb.authUrl,
        logger: quiet,
        reporter: { report: (message, context) => void reports.push({ message, ...context }) },
      });
      failing = bossFor(tdb.appUrl);
      failing.on("error", () => undefined);
      await failing.start();
      await failing.work("test.always-fails", () => Promise.reject(new Error("always")));
    }, 30_000);
    afterAll(async () => {
      await failing?.stop({ graceful: false });
      await worker?.stop();
    });

    it("AC-11: an emitted event is relayed and handled once", async () => {
      const id = await emit("end to end");
      const handled = async () =>
        (
          await sql<{ n: number }>(
            "select count(*)::int as n from processed_events where event_id = $1",
            [id],
          )
        )[0]!.n;
      await expect.poll(handled, { timeout: 15_000, interval: 250 }).toBe(1);
      // A second delivery of the same event (a fresh job id) changes nothing.
      await failing.send(jobs.eventProbe.name, {
        eventId: id,
        queue: jobs.eventProbe.name,
        orgId,
        clientId: null,
        type: "system.noop",
        payload: { note: "end to end" },
      });
      await new Promise((r) => setTimeout(r, 2000));
      expect(await handled()).toBe(1);
    }, 30_000);

    it("AC-10, AC-11: a job out of retries reaches the dead letter queue and is reported", async () => {
      const eventId = randomUUID();
      await failing.send("test.always-fails", { eventId, queue: "test.always-fails" });
      await expect
        .poll(() => reports.find((r) => r.eventId === eventId), { timeout: 20_000, interval: 250 })
        .toMatchObject({ message: "job dead lettered", queue: "test.always-fails", eventId });
      // Ids and names only: nothing from the payload beyond them.
      expect(Object.keys(reports.find((r) => r.eventId === eventId)!).sort()).toEqual([
        "eventId",
        "jobId",
        "message",
        "queue",
      ]);
    });

    it("AC-10: a job with no data still reports its queue and its own id", async () => {
      const jobId = await failing.send("test.always-fails", {});
      await expect
        .poll(() => reports.find((r) => r.jobId === jobId), { timeout: 20_000, interval: 250 })
        .toMatchObject({ queue: "test.always-fails", eventId: null });
    }, 30_000);
  });
});
