import { testKey } from "@pns/db/testing";
import { describe, expect, it } from "vitest";
import { badDataKeys } from "../testing/data-keys";
import { validateApiEnv } from "./env";

describe("validateApiEnv", () => {
  const ok = {
    DATA_ENCRYPTION_KEYS: `k1:${testKey()}`,
    DATA_INDEX_KEY: testKey(),
    DATABASE_URL: "postgres://u:p@localhost/db",
    DATABASE_AUTH_URL: "postgres://pns_auth:p@localhost/db",
    WEB_ORIGIN: "http://localhost:3000",
    BETTER_AUTH_SECRET: "s".repeat(32),
  };

  it("applies defaults (worker runs inside the API)", () => {
    const env = validateApiEnv(ok);
    expect(env).toMatchObject({ PORT: 4000, TRUST_PROXY: 0, WORKER_IN_PROCESS: true });
  });

  it("refuses to boot without the auth login's URL (ADR 0005, spec 0009 AC-17)", () => {
    expect(() => validateApiEnv({ ...ok, DATABASE_AUTH_URL: undefined })).toThrow(
      /DATABASE_AUTH_URL: missing/,
    );
    expect(() => validateApiEnv({ ...ok, DATABASE_AUTH_URL: "http://x/db" })).toThrow(
      /DATABASE_AUTH_URL/,
    );
  });

  describe.each(["development", "staging", "production"])("data keys in %s", (DEPLOY_ENV) => {
    const env =
      DEPLOY_ENV === "development"
        ? ok
        : {
            ...ok,
            DEPLOY_ENV,
            NODE_ENV: "production",
            TRUST_PROXY: "1",
            WEB_ORIGIN: "https://app.example.com",
            MAIL_TRANSPORT: "resend",
            EMAIL_FROM: "Pack and Ship <no-reply@mail.example.com>",
            RESEND_API_KEY: "re_x",
          };

    it("starts with two good keys, also with an older key in the ring", () => {
      expect(validateApiEnv(env).DATA_INDEX_KEY).toBe(ok.DATA_INDEX_KEY);
      const DATA_ENCRYPTION_KEYS = `k2:${testKey()},${ok.DATA_ENCRYPTION_KEYS}`;
      expect(validateApiEnv({ ...env, DATA_ENCRYPTION_KEYS }).DATA_ENCRYPTION_KEYS).toBe(
        DATA_ENCRYPTION_KEYS,
      );
    });

    it.each(badDataKeys())(
      "refuses to boot with $name, naming the variable and no value (spec 0016 AC-1)",
      ({ env: bad, message, secrets }) => {
        try {
          validateApiEnv({ ...env, ...bad });
          expect.unreachable();
        } catch (e) {
          expect(String(e)).toContain(message);
          for (const part of secrets) expect(String(e)).not.toContain(part);
        }
      },
    );
  });

  it("refuses to boot without WEB_ORIGIN", () => {
    expect(() => validateApiEnv({ ...ok, WEB_ORIGIN: undefined })).toThrow(/WEB_ORIGIN: missing/);
  });

  it("mail: log by default, refused with real customer data; resend needs a sender and key", () => {
    expect(validateApiEnv(ok).MAIL_TRANSPORT).toBe("log");
    expect(() => validateApiEnv({ ...ok, REAL_CUSTOMER_DATA: "true" })).toThrow(/MAIL_TRANSPORT/);
    expect(() => validateApiEnv({ ...ok, MAIL_TRANSPORT: "resend" })).toThrow(
      /EMAIL_FROM: missing[\s\S]*RESEND_API_KEY: missing/,
    );
    expect(() => validateApiEnv({ ...ok, MAIL_TRANSPORT: "memory" })).toThrow(/MAIL_TRANSPORT/);
    expect(
      validateApiEnv({
        ...ok,
        MAIL_TRANSPORT: "resend",
        EMAIL_FROM: "Pack and Ship <no-reply@mail.example.com>",
        RESEND_API_KEY: "re_x",
        REAL_CUSTOMER_DATA: "true",
      }).MAIL_TRANSPORT,
    ).toBe("resend");
  });

  it("production needs TRUST_PROXY, or every request shares one rate limit bucket", () => {
    expect(() => validateApiEnv({ ...ok, NODE_ENV: "production" })).toThrow(/TRUST_PROXY/);
    expect(
      validateApiEnv({
        ...ok,
        NODE_ENV: "production",
        DEPLOY_ENV: "development",
        TRUST_PROXY: "1",
      }).TRUST_PROXY,
    ).toBe(1);
  });

  it("lets only a test stack raise the public rate limit", () => {
    expect(validateApiEnv({ ...ok, PUBLIC_RATE_LIMIT_MAX: "100" }).PUBLIC_RATE_LIMIT_MAX).toBe(100);
    expect(validateApiEnv(ok).PUBLIC_RATE_LIMIT_MAX).toBeUndefined();
    for (const DEPLOY_ENV of ["staging", "production"]) {
      expect(() => validateApiEnv({ ...ok, DEPLOY_ENV, PUBLIC_RATE_LIMIT_MAX: "100" })).toThrow(
        /PUBLIC_RATE_LIMIT_MAX: tests only/,
      );
    }
  });

  it("needs a 32 character auth secret", () => {
    expect(() => validateApiEnv({ ...ok, BETTER_AUTH_SECRET: "short" })).toThrow(
      /BETTER_AUTH_SECRET: must be at least 32/,
    );
  });

  it("deploy env: staging and production run as NODE_ENV=production (spec 0007, AC-11)", () => {
    const prod = { ...ok, NODE_ENV: "production", TRUST_PROXY: "1" };
    expect(validateApiEnv(ok).DEPLOY_ENV).toBe("development");
    expect(() => validateApiEnv({ ...ok, DEPLOY_ENV: "staging" })).toThrow(/NODE_ENV/);
    expect(validateApiEnv({ ...prod, DEPLOY_ENV: "staging" }).DEPLOY_ENV).toBe("staging");
    expect(() => validateApiEnv({ ...prod, DEPLOY_ENV: "qa" })).toThrow(
      /DEPLOY_ENV: must be one of/,
    );
  });

  it("a production start must say which DEPLOY_ENV it is", () => {
    expect(() => validateApiEnv({ ...ok, NODE_ENV: "production", TRUST_PROXY: "1" })).toThrow(
      /DEPLOY_ENV: missing/,
    );
  });

  it("staging refuses real customer data; production refuses log mail (AC-11)", () => {
    const prod = {
      ...ok,
      NODE_ENV: "production",
      TRUST_PROXY: "1",
      WEB_ORIGIN: "https://app.example.com",
    };
    const resend = {
      MAIL_TRANSPORT: "resend",
      EMAIL_FROM: "Pack and Ship <no-reply@mail.example.com>",
      RESEND_API_KEY: "re_x",
    };
    expect(() =>
      validateApiEnv({ ...prod, ...resend, DEPLOY_ENV: "staging", REAL_CUSTOMER_DATA: "true" }),
    ).toThrow(/REAL_CUSTOMER_DATA: not on staging/);
    expect(() => validateApiEnv({ ...prod, DEPLOY_ENV: "production" })).toThrow(/MAIL_TRANSPORT/);
    expect(validateApiEnv({ ...prod, ...resend, DEPLOY_ENV: "production" }).DEPLOY_ENV).toBe(
      "production",
    );
  });

  describe("staging and production", () => {
    const deployed = {
      ...ok,
      NODE_ENV: "production",
      TRUST_PROXY: "1",
      WEB_ORIGIN: "https://app.example.com",
      MAIL_TRANSPORT: "resend",
      EMAIL_FROM: "Pack and Ship <no-reply@mail.example.com>",
      RESEND_API_KEY: "re_x",
    };

    it.each(["staging", "production"])("%s refuses weaker sign in checks", (DEPLOY_ENV) => {
      const env = { ...deployed, DEPLOY_ENV };
      expect(validateApiEnv({ ...env, AUTH_RATE_LIMIT: "true" }).AUTH_RATE_LIMIT).toBe(true);
      expect(() => validateApiEnv({ ...env, AUTH_RATE_LIMIT: "false" })).toThrow(/AUTH_RATE_LIMIT/);
      expect(() => validateApiEnv({ ...env, TEST: "1" })).toThrow(/TEST: must not be set/);
      expect(() => validateApiEnv({ ...env, TRUST_PROXY: "2" })).toThrow(/TRUST_PROXY: must be 1/);
    });

    it.each(["staging", "production"])("%s counts Cloudflare's address only", (DEPLOY_ENV) => {
      const env = { ...deployed, DEPLOY_ENV };
      expect(validateApiEnv(env).CLIENT_IP_SOURCE).toBe("cloudflare");
      expect(() => validateApiEnv({ ...env, CLIENT_IP_SOURCE: "forwarded" })).toThrow(
        /CLIENT_IP_SOURCE: must be cloudflare when deployed/,
      );
    });

    it("development counts the forwarded address unless told otherwise", () => {
      expect(validateApiEnv(ok).CLIENT_IP_SOURCE).toBe("forwarded");
      expect(validateApiEnv({ ...ok, CLIENT_IP_SOURCE: "cloudflare" }).CLIENT_IP_SOURCE).toBe(
        "cloudflare",
      );
      expect(() => validateApiEnv({ ...ok, CLIENT_IP_SOURCE: "x" })).toThrow(/CLIENT_IP_SOURCE/);
    });

    it.each(["staging", "production"])("%s needs https addresses", (DEPLOY_ENV) => {
      const env = { ...deployed, DEPLOY_ENV };
      expect(() => validateApiEnv({ ...env, WEB_ORIGIN: "http://app.example.com" })).toThrow(
        /WEB_ORIGIN: must be https/,
      );
      expect(() =>
        validateApiEnv({ ...env, BETTER_AUTH_URL: "http://localhost.evil.test" }),
      ).toThrow(/BETTER_AUTH_URL: must be https/);
    });

    it("only staging may run on this machine without https (CI)", () => {
      const env = { ...deployed, WEB_ORIGIN: "http://localhost:10000" };
      expect(validateApiEnv({ ...env, DEPLOY_ENV: "staging" }).WEB_ORIGIN).toBe(env.WEB_ORIGIN);
      expect(() => validateApiEnv({ ...env, DEPLOY_ENV: "production" })).toThrow(/WEB_ORIGIN/);
    });

    it("development keeps its freedom, but an origin is always http or https", () => {
      expect(validateApiEnv({ ...ok, AUTH_RATE_LIMIT: "false" }).AUTH_RATE_LIMIT).toBe(false);
      expect(() => validateApiEnv({ ...ok, WEB_ORIGIN: "ftp://x.example" })).toThrow(/WEB_ORIGIN/);
    });
  });

  it("commit must look like a git sha; a DSN must be a URL", () => {
    expect(validateApiEnv({ ...ok, RENDER_GIT_COMMIT: "abc1234" }).RENDER_GIT_COMMIT).toBe(
      "abc1234",
    );
    expect(() => validateApiEnv({ ...ok, RENDER_GIT_COMMIT: "main; rm" })).toThrow(
      /RENDER_GIT_COMMIT/,
    );
    expect(() => validateApiEnv({ ...ok, SENTRY_DSN: "not a url" })).toThrow(/SENTRY_DSN/);
  });
});
