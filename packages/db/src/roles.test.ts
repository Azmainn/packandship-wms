import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { APP_ROLE, AUTH_ROLE, RELAY_ROLE } from "./database";
import { setupRoles, urlForRole } from "./roles";
import {
  createTestDatabase,
  testBaseUrl,
  testPasswords,
  withRolesLock,
  type TestDatabase,
} from "./testing";

describe("urlForRole", () => {
  it("hands pg exactly the password the role was given", () => {
    const password = "percent%41 /@:?#'\"\\-16";
    const url = urlForRole("postgresql://owner:pw@db/pns", APP_ROLE, password);
    expect(new Client({ connectionString: url }).password).toBe(password);
  });

  it("never puts a malformed owner URL, or its password, in the error", () => {
    let caught: unknown;
    try {
      urlForRole("postgresql://owner:OWNER-PW@bad host/pns", APP_ROLE, "x");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(JSON.stringify(caught, Object.getOwnPropertyNames(caught))).not.toContain("OWNER-PW");
  });
});

const baseUrl = testBaseUrl();
describe.skipIf(!baseUrl && !process.env.CI)("setupRoles", () => {
  let tdb: TestDatabase;

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
  }, 60_000);
  afterAll(async () => {
    await tdb?.drop();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("never sends a password to Postgres, and every login works with it", async () => {
    const passwords = testPasswords();
    const query = vi.spyOn(Client.prototype, "query");
    await withRolesLock(baseUrl ?? "", () => setupRoles(tdb.url, passwords));
    const sent = JSON.stringify(query.mock.calls.map((call) => call.slice(0, 2)));
    expect(sent.match(/ALTER ROLE \w+ LOGIN PASSWORD 'SCRAM-SHA-256\$4096:/g)).toHaveLength(3);
    for (const password of Object.values(passwords)) expect(sent).not.toContain(password);

    for (const [role, password] of [
      [APP_ROLE, passwords.appPassword],
      [RELAY_ROLE, passwords.relayPassword],
      [AUTH_ROLE, passwords.authPassword],
    ] as const) {
      const client = new Client({ connectionString: urlForRole(tdb.url, role, password) });
      await client.connect();
      const { rows } = await client.query<{ u: string }>("select current_user u");
      await client.end();
      expect(rows[0]?.u).toBe(role);
    }
    // The server really checks it here (a local setup can trust every connection).
    const wrong = new Client({ connectionString: urlForRole(tdb.url, APP_ROLE, "wrong-password") });
    await expect(wrong.connect()).rejects.toThrow(/password authentication failed/);
  });
});
