import { PgBoss } from "pg-boss";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, testBaseUrl, type TestDatabase } from "@pns/db/testing";
import { jobs } from "@pns/shared";
import { runAuthCleanup } from "./auth-cleanup";
import { setupQueues } from "./setup";

// Integration (spec 0004, ADR 0005): the daily sweep runs as the auth login and
// removes only rows that are past their use; the app login can't run it. Skipped locally without a database URL, never in CI.
const baseUrl = testBaseUrl();

describe.skipIf(!baseUrl && !process.env.CI)("auth cleanup", () => {
  let tdb: TestDatabase;
  let owner: Client;
  let app: Client;
  let auth: Client;

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    await setupQueues(tdb.url);
    owner = new Client({ connectionString: tdb.url });
    app = new Client({ connectionString: tdb.appUrl });
    auth = new Client({ connectionString: tdb.authUrl });
    await owner.connect();
    await app.connect();
    await auth.connect();
  }, 30_000);
  afterAll(async () => {
    await auth?.end();
    await app?.end();
    await owner?.end();
    await tdb?.drop();
  });

  it("is scheduled daily in UTC by db:migrate", async () => {
    const boss = new PgBoss({
      connectionString: tdb.url,
      max: 1,
      supervise: false,
      schedule: false,
    });
    boss.on("error", () => undefined);
    await boss.start();
    try {
      const schedules = await boss.getSchedules();
      expect(schedules).toContainEqual(
        expect.objectContaining({
          name: jobs.authCleanup.name,
          cron: "17 8 * * *",
          timezone: "UTC",
        }),
      );
    } finally {
      await boss.stop({ graceful: false });
    }
  });

  it("removes stale verifications, lockouts and rate limits, and keeps live ones", async () => {
    const now = Date.now();
    await owner.query(`
      with o as (insert into organizations (slug, name) values ('sweep', 'Sweep') returning id),
           u as (insert into users (org_id, email, name, role)
                 select id, 'sweep@example.com', 'Sweep', 'operator' from o returning id, org_id)
      insert into auth."user" (id, org_id, email, name) select id, org_id, 'sweep@example.com', 'Sweep' from u;
      insert into auth.session (token, user_id, expires_at, created_at)
        select t.token, u.id, t.expires_at, t.created_at from auth."user" u,
        (values ('expired', now() - interval '1 minute', now() - interval '2 days'),
                ('over-cap', now() + interval '1 day', now() - interval '31 days'),
                ('live', now() + interval '1 day', now() - interval '1 day'))
          as t(token, expires_at, created_at);
    `);
    await owner.query(`
      insert into auth.verification (identifier, value, expires_at) values
        ('old', 'x', now() - interval '1 minute'), ('live', 'x', now() + interval '1 hour');
      insert into auth.sign_in_lockouts (email_key, failures, window_started_at, locked_until) values
        ('idle', 3, now() - interval '2 days', null),
        ('lock-over', 10, now() - interval '2 days', now() - interval '1 hour'),
        ('still-locked', 10, now() - interval '2 days', now() + interval '1 hour'),
        ('recent', 2, now(), null);
      insert into auth.rate_limit (key, count, last_request) values
        ('old', 5, ${now - 2 * 86_400_000}), ('live', 5, ${now});
    `);

    // pns_app reaches no auth table any more (ADR 0005).
    await expect(runAuthCleanup({ executeSql: (text) => app.query(text) })).rejects.toMatchObject({
      code: "42501",
    });
    const removed = await runAuthCleanup({ executeSql: (text) => auth.query(text) });
    expect(removed).toEqual([2, 1, 2, 1]);

    const left = async (table: string, col: string): Promise<string[]> =>
      (
        await owner.query<{ k: string }>(`select ${col} as k from auth.${table} order by 1`)
      ).rows.map((r) => r.k);
    expect(await left("session", "token")).toEqual(["live"]);
    expect(await left("verification", "identifier")).toEqual(["live"]);
    expect(await left("sign_in_lockouts", "email_key")).toEqual(["recent", "still-locked"]);
    expect(await left("rate_limit", "key")).toEqual(["live"]);

    expect(await runAuthCleanup({ executeSql: (text) => auth.query(text) })).toEqual([0, 0, 0, 0]);
  });
});
