import { describe, expect, it } from "vitest";
import { predeployEnvSchema } from "./predeploy";
import {
  assertNoDeployVars,
  handOverEnv,
  replaceProcessEnv,
  runtimeDatabaseEnv,
} from "./runtime-env";

// Spec 0007, AC-5: the API process never holds the migrator login.
describe("runtimeDatabaseEnv", () => {
  // From the pre deploy step's own schema, so a new backup variable is covered too.
  const backupVars = Object.keys(predeployEnvSchema.shape).filter((k) => k.startsWith("BACKUP_"));
  const deployed = {
    DATABASE_MIGRATOR_URL: "postgresql://owner:ownerpw@dpg-abc-a:5432/pns_staging",
    DATABASE_APP_PASSWORD: "app-password-0123456789",
    DATABASE_RELAY_PASSWORD: "relay-password-0123456789",
    DATABASE_AUTH_PASSWORD: "auth-password-0123456789",
    ...Object.fromEntries(backupVars.map((name) => [name, "backup-value"])),
    WEB_ORIGIN: "https://web.example",
  };

  it("derives pns_app, pns_relay and pns_auth URLs on the same host and drops every deploy only value", () => {
    const env = runtimeDatabaseEnv(deployed);
    expect(new URL(env.DATABASE_URL ?? "").username).toBe("pns_app");
    expect(new URL(env.DATABASE_URL ?? "").host).toBe("dpg-abc-a:5432");
    expect(new URL(env.DATABASE_URL ?? "").pathname).toBe("/pns_staging");
    expect(new URL(env.DATABASE_RELAY_URL ?? "").username).toBe("pns_relay");
    // ADR 0005: Better Auth's login, derived the same way (spec 0009 AC-17).
    const auth = new URL(env.DATABASE_AUTH_URL ?? "");
    expect(auth.username).toBe("pns_auth");
    expect(auth.password).toBe("auth-password-0123456789");
    expect(auth.host).toBe("dpg-abc-a:5432");
    expect(auth.pathname).toBe("/pns_staging");
    expect(env).not.toHaveProperty("DATABASE_MIGRATOR_URL");
    expect(env).not.toHaveProperty("DATABASE_APP_PASSWORD");
    expect(env).not.toHaveProperty("DATABASE_RELAY_PASSWORD");
    expect(env).not.toHaveProperty("DATABASE_AUTH_PASSWORD");
    // The backup bucket is for the pre deploy step only.
    expect(backupVars.length).toBeGreaterThan(0);
    expect(Object.keys(env).filter((k) => k.startsWith("BACKUP_"))).toEqual([]);
    expect(JSON.stringify(env)).not.toContain("ownerpw");
    expect(env.WEB_ORIGIN).toBe("https://web.example");
  });

  it("keeps URLs set explicitly (local dev, tests) and never mutates its input", () => {
    const input = { ...deployed, DATABASE_URL: "postgres://pns_app:x@localhost/dev" };
    const env = runtimeDatabaseEnv(input);
    expect(env.DATABASE_URL).toBe("postgres://pns_app:x@localhost/dev");
    expect(input.DATABASE_MIGRATOR_URL).toBeDefined();
  });

  it("without a migrator URL derives nothing (the env check then names DATABASE_URL)", () => {
    expect(runtimeDatabaseEnv({ WEB_ORIGIN: "x" })).toEqual({ WEB_ORIGIN: "x" });
  });

  it("a generated base64 password survives the URL (Render's generateValue)", async () => {
    const { Client } = await import("pg");
    const password = "aB3+/x=Zq9/+==";
    const env = runtimeDatabaseEnv({ ...deployed, DATABASE_APP_PASSWORD: password });
    // pg's own parsing, as the pool will read it.
    const client = new Client({ connectionString: env.DATABASE_URL }) as unknown as {
      user: string;
      password: string;
    };
    expect(client.password).toBe(password);
    expect(client.user).toBe("pns_app");
  });

  it("owner tools may keep the migrator while still getting the app URL", () => {
    const env = runtimeDatabaseEnv(deployed, { keepDeployVars: true });
    expect(new URL(env.DATABASE_URL ?? "").username).toBe("pns_app");
    expect(new URL(env.DATABASE_AUTH_URL ?? "").username).toBe("pns_auth"); // auth CLI
    expect(env.DATABASE_MIGRATOR_URL).toBe(deployed.DATABASE_MIGRATOR_URL);
  });

  it("replaceProcessEnv swaps the contents in place", () => {
    const target: NodeJS.ProcessEnv = { A: "1", DATABASE_MIGRATOR_URL: "secret" };
    replaceProcessEnv({ A: "2", B: "3" }, target);
    expect(target).toEqual({ A: "2", B: "3" });
  });
});

describe("assertNoDeployVars", () => {
  const env = { DEPLOY_ENV: "staging", DATABASE_MIGRATOR_URL: "postgresql://o:HIDE@db/pns" };

  it("a deployed API that still holds the owner login refuses to start", () => {
    expect(() => assertNoDeployVars(env)).toThrow(/^(?!.*HIDE).*DATABASE_MIGRATOR_URL/);
    expect(() => assertNoDeployVars(handOverEnv(env))).not.toThrow();
    expect(() => assertNoDeployVars({ ...env, DEPLOY_ENV: "development" })).not.toThrow();
  });
});
