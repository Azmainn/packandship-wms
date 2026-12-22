import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { Database, MIGRATIONS_FOLDER } from "./index";
import { testBaseUrl } from "./testing";

describe("the migration journal", () => {
  it("is in time order, or Drizzle would silently skip the older migration", () => {
    // The migrator applies only entries newer than the last one applied. Two branches
    // merged in the wrong order pass on an empty database and are skipped on a live one.
    const journal = JSON.parse(
      readFileSync(join(MIGRATIONS_FOLDER, "meta/_journal.json"), "utf8"),
    ) as { entries: { idx: number; when: number }[] };
    const times = journal.entries.map((e) => e.when);
    expect(times).toEqual([...new Set(times)].sort((a, b) => a - b));
    expect(journal.entries.map((e) => e.idx)).toEqual(times.map((_, i) => i));
  });
});

// Integration: needs a real Postgres 16. Skipped locally without a database URL,
// never in CI.
const url = testBaseUrl();

describe.skipIf(!url && !process.env.CI)("Database", () => {
  const lost: Error[] = [];
  const db = new Database({
    connectionString: url ?? "",
    poolMax: 2,
    applicationName: "pns-test",
    onConnectionLost: (error) => lost.push(error),
  });
  afterAll(() => db.close());

  it("pings Postgres 16 or newer", async () => {
    expect(await db.ping()).toBeGreaterThanOrEqual(160000);
  });

  it("a connection lost inside a transaction fails that call, not the process", async () => {
    const scope = { orgId: crypto.randomUUID(), clientIds: "all", userId: null } as const;
    const killed = db.withScope(scope, async (tx) => {
      const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      // Another connection of the same login ends this one while no query is running:
      // the client emits "error", which ends the process when nobody listens.
      await db.withScope(scope, (other) =>
        other.execute(sql`select pg_terminate_backend(${rows[0]!.pid})`),
      );
      await new Promise((done) => setTimeout(done, 200));
      return tx.execute(sql`select 1`);
    });
    await expect(killed).rejects.toThrow();
    expect(await db.ping()).toBeGreaterThanOrEqual(160000);
    expect(lost.length).toBeGreaterThan(0);
  });
});
