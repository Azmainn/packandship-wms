import { afterAll, describe, expect, it } from "vitest";
import { Database } from "./index";
import { testBaseUrl } from "./testing";

// Integration: needs a real Postgres 16. Uses DATABASE_URL (cloud sessions have no
// Docker); skipped locally without it, never in CI; Testcontainers support arrives with the first schema (feature 4).
const url = testBaseUrl();

describe.skipIf(!url && !process.env.CI)("Database", () => {
  const db = new Database({ connectionString: url ?? "", poolMax: 2, applicationName: "pns-test" });
  afterAll(() => db.close());

  it("pings Postgres 16 or newer", async () => {
    expect(await db.ping()).toBeGreaterThanOrEqual(160000);
  });
});
