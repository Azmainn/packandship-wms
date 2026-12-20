import { afterAll, describe, expect, it } from "vitest";
import { Database } from "./index";

// Integration: needs a real Postgres 16. Uses DATABASE_URL when set (cloud sessions
// have no Docker); Testcontainers support arrives with the first schema (feature 4).
const url = process.env.DATABASE_URL;

describe.skipIf(!url)("Database", () => {
  const db = new Database({ connectionString: url ?? "", poolMax: 2, applicationName: "pns-test" });
  afterAll(() => db.close());

  it("pings Postgres 16 or newer", async () => {
    expect(await db.ping()).toBeGreaterThanOrEqual(160000);
  });
});
