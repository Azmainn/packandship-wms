import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  baseEnvSchema,
  databaseEnvSchema,
  deployEnvSchema,
  EnvError,
  envFlag,
  parseEnv,
  rolePasswordSchema,
} from "./env";

describe("parseEnv", () => {
  const schema = databaseEnvSchema.extend({ FLAG: envFlag.default(false) });

  it("parses and applies defaults", () => {
    const env = parseEnv(schema, { DATABASE_URL: "postgres://u:p@localhost:5432/db" });
    expect(env.DATABASE_POOL_MAX).toBe(10);
    expect(env.FLAG).toBe(false);
  });

  it("treats an empty value as unset (Render blank variables, Docker build args)", () => {
    const opt = z.object({ SENTRY_DSN: z.url().optional(), N: z.coerce.number().default(3) });
    expect(parseEnv(opt, { SENTRY_DSN: "", N: "" })).toEqual({ N: 3 });
    expect(() => parseEnv(schema, { DATABASE_URL: "" })).toThrowError(/DATABASE_URL: missing/);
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

describe("DEPLOY_ENV", () => {
  const schema = baseEnvSchema.extend(deployEnvSchema.shape);
  const parse = (env: Record<string, string>) => parseEnv(schema, env).DEPLOY_ENV;

  it("must be given when NODE_ENV is production; local development needs nothing", () => {
    expect(parse({})).toBe("development");
    expect(() => parse({ NODE_ENV: "production" })).toThrow(/DEPLOY_ENV: missing/);
    expect(() => parse({ NODE_ENV: "production", DEPLOY_ENV: "" })).toThrow(/DEPLOY_ENV: missing/);
    expect(parse({ NODE_ENV: "production", DEPLOY_ENV: "development" })).toBe("development");
  });

  it("can't be development on Render, given or not", () => {
    expect(() => parse({ RENDER: "true" })).toThrow(/DEPLOY_ENV: must be staging or production/);
    expect(() =>
      parse({ RENDER: "true", NODE_ENV: "production", DEPLOY_ENV: "development" }),
    ).toThrow(/DEPLOY_ENV: must be staging or production/);
    expect(parse({ RENDER: "true", NODE_ENV: "production", DEPLOY_ENV: "staging" })).toBe(
      "staging",
    );
  });

  it("asks nothing of a schema that doesn't read DEPLOY_ENV", () => {
    expect(parseEnv(baseEnvSchema, { NODE_ENV: "production" }).NODE_ENV).toBe("production");
  });
});

describe("rolePasswordSchema", () => {
  it("takes 16 or more ASCII characters", () => {
    expect(rolePasswordSchema.safeParse("aB3+/x=Zq9/+==~ !").success).toBe(true);
    expect(rolePasswordSchema.safeParse("too-short").success).toBe(false);
    expect(() =>
      parseEnv(z.object({ P: rolePasswordSchema }), { P: "pässwörd-0123456789" }),
    ).toThrow(/P: must hold plain ASCII characters only/);
  });
});
