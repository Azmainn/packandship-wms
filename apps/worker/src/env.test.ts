import { describe, expect, it } from "vitest";
import { workerEnvSchema } from "./env";

// Spec 0007, AC-11: a deployed worker must run as NODE_ENV=production.
describe("worker env", () => {
  const base = {
    DATABASE_URL: "postgres://u:p@localhost:5432/db",
    // Any text: the key set itself is built, and checked, at the start (spec 0022).
    DATA_ENCRYPTION_KEYS: "k1:x",
    DATA_INDEX_KEY: "x",
    WEB_ORIGIN: "https://app.example.com",
  };

  it.each(["staging", "production"])("refuses %s with NODE_ENV=development", (deployEnv) => {
    const result = workerEnvSchema.safeParse({
      ...base,
      NODE_ENV: "development",
      DEPLOY_ENV: deployEnv,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["NODE_ENV"]);
  });

  it.each(["staging", "production"])("accepts %s with NODE_ENV=production", (deployEnv) => {
    const result = workerEnvSchema.safeParse({
      ...base,
      NODE_ENV: "production",
      DEPLOY_ENV: deployEnv,
    });
    expect(result.success).toBe(true);
  });

  it("needs the address of the web, for the messages of the stores (spec 0026)", () => {
    const result = workerEnvSchema.safeParse({ ...base, WEB_ORIGIN: undefined });
    expect(result.error?.issues[0]?.path).toEqual(["WEB_ORIGIN"]);
  });

  it("accepts local development", () => {
    expect(workerEnvSchema.safeParse({ ...base, NODE_ENV: "development" }).success).toBe(true);
  });
});
