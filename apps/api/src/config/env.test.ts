import { describe, expect, it } from "vitest";
import { validateApiEnv } from "./env";

describe("validateApiEnv", () => {
  const ok = {
    DATABASE_URL: "postgres://u:p@localhost/db",
    WEB_ORIGIN: "http://localhost:3000",
    BETTER_AUTH_SECRET: "s".repeat(32),
  };

  it("applies defaults (worker runs inside the API)", () => {
    const env = validateApiEnv(ok);
    expect(env).toMatchObject({ PORT: 4000, TRUST_PROXY: 0, WORKER_IN_PROCESS: true });
  });

  it("refuses to boot without WEB_ORIGIN", () => {
    expect(() => validateApiEnv({ ...ok, WEB_ORIGIN: undefined })).toThrow(/WEB_ORIGIN: missing/);
  });

  it("mail: log by default, refused with real customer data; resend needs a sender and key", () => {
    expect(validateApiEnv(ok).MAIL_TRANSPORT).toBe("log");
    expect(() => validateApiEnv({ ...ok, REAL_CUSTOMER_DATA: "true" })).toThrow(/MAIL_TRANSPORT/);
    expect(() => validateApiEnv({ ...ok, MAIL_TRANSPORT: "resend" })).toThrow(
      /EMAIL_FROM: invalid value[\s\S]*RESEND_API_KEY/,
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
    expect(validateApiEnv({ ...ok, NODE_ENV: "production", TRUST_PROXY: "1" }).TRUST_PROXY).toBe(1);
  });

  it("needs a 32 character auth secret", () => {
    expect(() => validateApiEnv({ ...ok, BETTER_AUTH_SECRET: "short" })).toThrow(
      /BETTER_AUTH_SECRET: must be at least 32/,
    );
  });
});
