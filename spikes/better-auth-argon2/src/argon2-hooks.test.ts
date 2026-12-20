import { hash, verify } from "@node-rs/argon2";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { twoFactor } from "better-auth/plugins";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * Spike (spec 0001, feature 1 scaffold boundary): does Better Auth route every
 * password check through our Argon2id hooks? Covers sign up, sign in, the 2FA
 * password prompt (enable two factor) and password change. Not production code:
 * feature 6 builds the real auth module on the answer.
 */
// Owner login: the spike creates and drops its own schema (the app login cannot).
const url = process.env.DATABASE_MIGRATOR_URL ?? process.env.DATABASE_URL;
const SCHEMA = "spike_better_auth";
// Small test parameters; production values come from ARGON2_* env (spec 0001).
// algorithm 2 = Argon2id (a const enum in @node-rs/argon2, so not importable here).
const params = { algorithm: 2, memoryCost: 19_456, timeCost: 2, parallelism: 1 };

const calls = { hash: 0, verify: 0 };

describe.skipIf(!url && !process.env.CI)("Better Auth with Argon2id hooks", () => {
  let pool: Pool;
  let auth: ReturnType<typeof makeAuth>;

  function makeAuth(db: Pool) {
    return betterAuth({
      database: db,
      secret: "spike-only-secret-at-least-32-characters-long",
      baseURL: "http://localhost:4000",
      telemetry: { enabled: false },
      emailAndPassword: {
        enabled: true,
        password: {
          hash: async (password) => {
            calls.hash++;
            return hash(password, params);
          },
          verify: async ({ hash: stored, password }) => {
            calls.verify++;
            return verify(stored, password);
          },
        },
      },
      plugins: [twoFactor({ issuer: "Pack and Ship (spike)" })],
    });
  }

  beforeAll(async () => {
    const admin = new Pool({ connectionString: url, max: 1 });
    await admin.query(`drop schema if exists ${SCHEMA} cascade; create schema ${SCHEMA}`);
    await admin.end();
    pool = new Pool({ connectionString: url, max: 3, options: `-c search_path=${SCHEMA}` });
    auth = makeAuth(pool);
    const { runMigrations } = await getMigrations(auth.options);
    await runMigrations();
  });
  afterAll(() => pool?.end());
  beforeEach(() => {
    calls.hash = 0;
    calls.verify = 0;
  });

  const email = "spike@example.com";
  const password = "correct horse battery staple";
  const newPassword = "another long passphrase 42";
  let cookie = "";

  async function storedHash(): Promise<string> {
    const res = await pool.query<{ password: string }>(
      `select a.password from account a join "user" u on u.id = a."userId" where u.email = $1 and a."providerId" = 'credential'`,
      [email],
    );
    return res.rows[0]?.password ?? "";
  }

  it("sign up stores an Argon2id hash through the hash hook", async () => {
    await auth.api.signUpEmail({ body: { email, password, name: "Spike" } });
    expect(calls.hash).toBe(1);
    expect(await storedHash()).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  });

  it("sign in checks the password through the verify hook", async () => {
    const res = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
    expect(res.status).toBe(200);
    expect(calls.verify).toBe(1);
    cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    expect(cookie).toContain("session_token");
  });

  it("sign in with a wrong password is rejected by the verify hook", async () => {
    const res = await auth.api.signInEmail({
      body: { email, password: "wrong password here" },
      asResponse: true,
    });
    expect(res.status).toBe(401);
    expect(calls.verify).toBe(1);
  });

  it("the 2FA password prompt (enable two factor) uses the verify hook", async () => {
    const headers = new Headers({ cookie });
    await expect(
      auth.api.enableTwoFactor({ body: { password: "wrong password here" }, headers }),
    ).rejects.toThrow();
    expect(calls.verify).toBe(1);

    const enabled = await auth.api.enableTwoFactor({ body: { password }, headers });
    expect(enabled.method).toBe("totp");
    expect("totpURI" in enabled ? enabled.totpURI : "").toMatch(/^otpauth:\/\/totp\//);
    expect(calls.verify).toBe(2);
  });

  it("password change verifies the old one and hashes the new one with the hooks", async () => {
    const headers = new Headers({ cookie });
    await auth.api.changePassword({ body: { currentPassword: password, newPassword }, headers });
    expect(calls.verify).toBe(1);
    expect(calls.hash).toBe(1);
    expect(await storedHash()).toMatch(/^\$argon2id\$/);

    const res = await auth.api.signInEmail({
      body: { email, password: newPassword },
      asResponse: true,
    });
    expect(res.status).toBe(200);
  });
});
