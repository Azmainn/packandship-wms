import { describe, expect, it } from "vitest";
import { validateApiEnv } from "./env";

describe("validateApiEnv", () => {
  const ok = { DATABASE_URL: "postgres://u:p@localhost/db", WEB_ORIGIN: "http://localhost:3000" };

  it("applies defaults (worker runs as its own service)", () => {
    const env = validateApiEnv(ok);
    expect(env).toMatchObject({ PORT: 4000, TRUST_PROXY: 0, WORKER_IN_PROCESS: false });
  });

  it("refuses to boot without WEB_ORIGIN", () => {
    expect(() => validateApiEnv({ DATABASE_URL: ok.DATABASE_URL })).toThrow(/WEB_ORIGIN: missing/);
  });
});
