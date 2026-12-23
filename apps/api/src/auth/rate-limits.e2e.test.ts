import { testBaseUrl } from "@pns/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, type Harness, makeOrg, startHarness } from "../testing/harness";

// Integration (spec 0004): rate limits run for real here, behind one trusted proxy hop,
// so the client IP comes from X-Forwarded-For, as in development. The deployed way is in
// client-address.e2e.test.ts (spec 0012).
const baseUrl = testBaseUrl();

describe.skipIf(!baseUrl && !process.env.CI)("rate limits (spec 0004)", () => {
  let h: Harness;

  beforeAll(async () => {
    // Read when AppModule is imported, inside startHarness.
    process.env.AUTH_RATE_LIMIT = "true";
    process.env.TRUST_PROXY = "1";
    h = await startHarness(baseUrl ?? "", { publicLimit: { max: 3, windowMs: 900_000 } });
    await makeOrg(h, "limits");
  }, 60_000);

  afterAll(async () => {
    await h?.close();
  });

  const from = (ip: string) => ({
    reset: (extra: Record<string, string> = {}) => {
      let t = api(h)
        .post("/api/auth/request-password-reset", { email: "nobody@example.com" })
        .set("x-forwarded-for", ip);
      for (const [k, v] of Object.entries(extra)) t = t.set(k, v);
      return t;
    },
    preview: () =>
      api(h)
        .post("/api/v1/invites/preview", { token: "not-a-real-token" })
        .set("x-forwarded-for", ip),
  });

  it("password reset mail: 5 an hour per IP, then 429; another IP has its own budget", async () => {
    const a = from("198.51.100.1");
    for (let i = 0; i < 5; i++) expect((await a.reset()).status, `try ${i + 1}`).toBe(200);
    expect((await a.reset()).status).toBe(429);
    expect((await from("198.51.100.2").reset()).status).toBe(200);
  });

  it("a client can't pick its own bucket by sending our internal IP header", async () => {
    const c = from("198.51.100.3");
    for (let i = 0; i < 5; i++) {
      // Each try claims a new IP; the API replaces the header with req.ip.
      expect((await c.reset({ "x-pns-client-ip": `203.0.113.${i}` })).status).toBe(200);
    }
    expect((await c.reset({ "x-pns-client-ip": "203.0.113.99" })).status).toBe(429);
  });

  it("Cloudflare's header is ignored here, where nothing vouches for it (spec 0012 AC-5)", async () => {
    const e = from("198.51.100.6");
    for (let i = 0; i < 5; i++) {
      expect((await e.reset({ "cf-connecting-ip": `203.0.113.${i}` })).status).toBe(200);
    }
    expect((await e.reset({ "cf-connecting-ip": "203.0.113.99" })).status).toBe(429);
  });

  it("invite preview and accept share our own per IP limit (takeRateLimit)", async () => {
    const d = from("198.51.100.4");
    for (let i = 0; i < 3; i++) expect((await d.preview()).status).not.toBe(429);
    const blocked = await d.preview();
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe("TOO_MANY_REQUESTS");
    const accept = await api(h)
      .post("/api/v1/invites/accept", { token: "x", password: "a long and unusual passphrase 7" })
      .set("x-forwarded-for", "198.51.100.4");
    expect(accept.status).toBe(429);
    expect((await from("198.51.100.5").preview()).status).not.toBe(429);
  });
});
