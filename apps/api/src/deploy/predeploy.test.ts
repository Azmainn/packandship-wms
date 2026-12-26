import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupRoles } from "@pns/db";
import { testBaseUrl, testKey, testPasswords, withRolesLock } from "@pns/db/testing";
import { EnvError, parseEnv } from "@pns/shared";
import { badDataKeys } from "../testing/data-keys";
import { generateBackupKeyPair } from "./backup-crypto";
import {
  defaultSteps,
  predeployEnvSchema,
  runPredeploy,
  type PredeployEnv,
  type PredeploySteps,
} from "./predeploy";

const base = {
  NODE_ENV: "production",
  DATABASE_MIGRATOR_URL: "postgresql://owner:pw@dpg-x:5432/pns",
  DATABASE_APP_PASSWORD: "a".repeat(20),
  DATABASE_RELAY_PASSWORD: "r".repeat(20),
  DATABASE_AUTH_PASSWORD: "t".repeat(20),
  DATA_ENCRYPTION_KEYS: `k1:${testKey()}`,
  DATA_INDEX_KEY: testKey(),
};
const backupVars = {
  BACKUP_PUBLIC_KEY: generateBackupKeyPair().publicKeyEnv,
  BACKUP_S3_ENDPOINT: "https://acct.r2.cloudflarestorage.com",
  BACKUP_S3_BUCKET: "pns-backups",
  BACKUP_S3_ACCESS_KEY_ID: "id",
  BACKUP_S3_SECRET_ACCESS_KEY: "secret",
};
const parse = (env: Record<string, string>) => parseEnv(predeployEnvSchema, env);

// Spec 0007, AC-6: production can't migrate without a backup.
describe("predeploy env", () => {
  it("staging needs no backup; production refuses to run without one", () => {
    expect(parse({ ...base, DEPLOY_ENV: "staging" }).BACKUP_BEFORE_MIGRATE).toBe(false);
    expect(() => parse({ ...base, DEPLOY_ENV: "production" })).toThrow(EnvError);
    expect(() =>
      parse({ ...base, DEPLOY_ENV: "production", BACKUP_BEFORE_MIGRATE: "false", ...backupVars }),
    ).toThrow(/BACKUP_BEFORE_MIGRATE/);
    expect(
      parse({ ...base, DEPLOY_ENV: "production", BACKUP_BEFORE_MIGRATE: "true", ...backupVars })
        .BACKUP_BEFORE_MIGRATE,
    ).toBe(true);
  });

  it("refuses a production image that doesn't say where it runs, so no backup is skipped", () => {
    expect(() => parse(base)).toThrow(/DEPLOY_ENV: missing/);
    expect(() => parse({ ...base, DEPLOY_ENV: "development", RENDER: "true" })).toThrow(
      /DEPLOY_ENV: must be staging or production/,
    );
  });

  // The entry point parses before `runPredeploy`, so before the backup and any migration.
  it.each(badDataKeys())(
    "refuses $name, naming the variable and no value (spec 0016 AC-2)",
    ({ env, message, secrets }) => {
      try {
        parse({ ...base, DEPLOY_ENV: "staging", ...env });
        expect.unreachable();
      } catch (e) {
        expect(String(e)).toContain(message);
        for (const part of secrets) expect(String(e)).not.toContain(part);
      }
    },
  );

  it("names every missing backup setting, never a value", () => {
    try {
      parse({
        ...base,
        DEPLOY_ENV: "staging",
        BACKUP_BEFORE_MIGRATE: "true",
        BACKUP_S3_BUCKET: "pns-b",
      });
      expect.unreachable();
    } catch (e) {
      const msg = (e as Error).message;
      for (const n of [
        "BACKUP_PUBLIC_KEY",
        "BACKUP_S3_ENDPOINT",
        "BACKUP_S3_ACCESS_KEY_ID",
        "BACKUP_S3_SECRET_ACCESS_KEY",
      ]) {
        expect(msg).toContain(n);
      }
      expect(msg).not.toContain("BACKUP_S3_BUCKET");
      expect(msg).not.toContain("owner:pw");
    }
  });
});

function recorder(failAt?: keyof PredeploySteps) {
  const calls: string[] = [];
  const step = (name: keyof PredeploySteps) => (): Promise<never> => {
    calls.push(name);
    if (name === failAt) return Promise.reject(new Error(`${name} broke`));
    return Promise.resolve({ key: "k", size: 1, sha256: "s" } as never);
  };
  const steps: PredeploySteps = {
    lock: (_url, fn) => fn(),
    backup: step("backup"),
    migrate: step("migrate"),
    queues: step("queues"),
    roles: step("roles"),
    seed: step("seed"),
  };
  return { calls, steps };
}

describe("runPredeploy order (AC-4, AC-6)", () => {
  const quiet = () => undefined;
  const env = (over: Record<string, string> = {}): PredeployEnv =>
    parse({ ...base, DEPLOY_ENV: "staging", ...over });

  it("without backup: migrate, queues, roles, seed", async () => {
    const { calls, steps } = recorder();
    await runPredeploy(env(), steps, quiet);
    expect(calls).toEqual(["migrate", "queues", "roles", "seed"]);
  });

  it("with backup: backup first", async () => {
    const { calls, steps } = recorder();
    await runPredeploy(env({ BACKUP_BEFORE_MIGRATE: "true", ...backupVars }), steps, quiet);
    expect(calls).toEqual(["backup", "migrate", "queues", "roles", "seed"]);
  });

  it("a failed backup stops before any migration", async () => {
    const { calls, steps } = recorder("backup");
    await expect(
      runPredeploy(env({ BACKUP_BEFORE_MIGRATE: "true", ...backupVars }), steps, quiet),
    ).rejects.toThrow(/backup broke/);
    expect(calls).toEqual(["backup"]);
  });

  it("a failed migration stops the rest", async () => {
    const { calls, steps } = recorder("migrate");
    await expect(runPredeploy(env(), steps, quiet)).rejects.toThrow(/migrate broke/);
    expect(calls).toEqual(["migrate"]);
  });

  it("logs no secret", async () => {
    const lines: string[] = [];
    const { steps } = recorder();
    await runPredeploy(env({ RENDER_GIT_COMMIT: "abcdef0123456" }), steps, (l) => lines.push(l));
    const all = lines.join("\n");
    expect(all).toContain("abcdef0");
    expect(all).not.toContain("owner:pw");
    expect(all).not.toContain("a".repeat(20));
  });
});

// Integration (AC-4): the real steps on an empty database, twice. Skipped locally
// without a database, never in CI.
const baseUrl = testBaseUrl();
describe.skipIf(!baseUrl && !process.env.CI)("runPredeploy on a fresh database", () => {
  const name = `pns_test_predeploy_${randomBytes(4).toString("hex")}`;
  let url: string;

  beforeAll(async () => {
    const admin = new Client({ connectionString: baseUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    const u = new URL(baseUrl ?? "");
    u.pathname = `/${name}`;
    url = u.toString();
  });
  afterAll(async () => {
    const admin = new Client({ connectionString: baseUrl });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  });

  it("two runs at once on an empty database take turns and both succeed (AC-17)", async () => {
    const passwords = testPasswords();
    const env = parse({
      ...base,
      DEPLOY_ENV: "staging",
      DATABASE_MIGRATOR_URL: url,
      DATABASE_APP_PASSWORD: passwords.appPassword,
      DATABASE_RELAY_PASSWORD: passwords.relayPassword,
      DATABASE_AUTH_PASSWORD: passwords.authPassword,
    });
    const order: string[] = [];
    const run = (name: string) =>
      runPredeploy(
        env,
        {
          ...defaultSteps,
          migrate: async (u) => {
            order.push(`${name} starts`);
            await defaultSteps.migrate(u);
          },
          roles: (u, p) => withRolesLock(baseUrl ?? "", () => setupRoles(u, p)),
          seed: async (u) => {
            await defaultSteps.seed(u);
            order.push(`${name} ends`);
          },
        },
        () => undefined,
      );
    await Promise.all([run("a"), run("b")]);
    const first = order[0]!.slice(0, 1);
    const second = first === "a" ? "b" : "a";
    expect(order).toEqual([
      `${first} starts`,
      `${first} ends`,
      `${second} starts`,
      `${second} ends`,
    ]);
  });

  it("runs twice; the second run changes nothing; pns_app and pns_auth can then log in", async () => {
    const passwords = testPasswords();
    const env = parse({
      ...base,
      DEPLOY_ENV: "staging",
      DATABASE_MIGRATOR_URL: url,
      DATABASE_APP_PASSWORD: passwords.appPassword,
      DATABASE_RELAY_PASSWORD: passwords.relayPassword,
      DATABASE_AUTH_PASSWORD: passwords.authPassword,
    });
    const steps: PredeploySteps = {
      ...defaultSteps,
      roles: (u, p) => withRolesLock(baseUrl ?? "", () => setupRoles(u, p)),
    };
    const quiet = () => undefined;
    await runPredeploy(env, steps, quiet);

    const count = async () => {
      const c = new Client({ connectionString: url });
      await c.connect();
      const r = await c.query<{ m: string; o: string; w: string }>(
        `select (select count(*) from drizzle.__drizzle_migrations) m,
                (select count(*) from organizations) o,
                (select count(*) from warehouses) w`,
      );
      await c.end();
      return r.rows[0];
    };
    const first = await count();
    await runPredeploy(env, steps, quiet);
    expect(await count()).toEqual(first);
    expect(Number(first?.o)).toBe(1);

    const app = new URL(url);
    app.username = "pns_app";
    app.password = passwords.appPassword;
    const c = new Client({ connectionString: app.toString() });
    await c.connect();
    const { rows } = await c.query<{ u: string }>("select current_user u");
    await c.end();
    expect(rows[0]?.u).toBe("pns_app");

    const auth = new URL(url);
    auth.username = "pns_auth";
    auth.password = passwords.authPassword;
    const a = new Client({ connectionString: auth.toString() });
    await a.connect();
    const { rows: authRows } = await a.query<{ u: string }>("select current_user u");
    await a.end();
    expect(authRows[0]?.u).toBe("pns_auth");
  });
});
