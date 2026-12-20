import { describe, expect, it } from "vitest";
import { z } from "zod";
import { EnvError, databaseEnvSchema, envFlag, parseEnv } from "./env";

describe("parseEnv", () => {
  const schema = databaseEnvSchema.extend({ FLAG: envFlag.default(false) });

  it("parses and applies defaults", () => {
    const env = parseEnv(schema, { DATABASE_URL: "postgres://u:p@localhost:5432/db" });
    expect(env.DATABASE_POOL_MAX).toBe(10);
    expect(env.FLAG).toBe(false);
  });

  it("names missing variables", () => {
    expect(() => parseEnv(schema, {})).toThrowError(/DATABASE_URL: missing/);
  });

  it("never prints a secret value", () => {
    const secret = "mysql://admin:hunter2-secret@db.internal/prod";
    try {
      parseEnv(schema, { DATABASE_URL: secret, DATABASE_POOL_MAX: "9999" });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(EnvError);
      const message = (err as Error).message;
      expect(message).toContain("DATABASE_URL");
      expect(message).toContain("DATABASE_POOL_MAX: must be at most 100");
      expect(message).not.toContain("hunter2");
      expect(message).not.toContain("9999");
    }
  });

  it("parses flags", () => {
    expect(parseEnv(z.object({ F: envFlag }), { F: "1" }).F).toBe(true);
    expect(parseEnv(z.object({ F: envFlag }), { F: "false" }).F).toBe(false);
  });
});
