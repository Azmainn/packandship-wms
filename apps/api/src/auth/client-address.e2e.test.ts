import { Logger } from "@nestjs/common";
import { testBaseUrl } from "@pns/db/testing";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import * as sentry from "../observability/sentry";
import { api, type Harness, makeOrg, startHarness } from "../testing/harness";

// Integration (spec 0012): the limits as they run when deployed. X-Forwarded-For ends in
// one of Render's own addresses, shared by everyone; Cloudflare's header has the visitor's.
const baseUrl = testBaseUrl();
const RENDER = "10.226.252.196";

type Headers = Record<string, string | string[]>;

describe.skipIf(!baseUrl && !process.env.CI)("visitor address when deployed (spec 0012)", () => {
  let h: Harness;
  let warn: MockInstance<Logger["warn"]>;
  let report: MockInstance<typeof sentry.reportToSentry>;

  beforeAll(async () => {
    warn = vi.spyOn(Logger.prototype, "warn");
    report = vi.spyOn(sentry, "reportToSentry");
    // Read when AppModule is imported, inside startHarness.
    process.env.AUTH_RATE_LIMIT = "true";
    process.env.TRUST_PROXY = "1";
    process.env.CLIENT_IP_SOURCE = "cloudflare";
    h = await startHarness(baseUrl ?? "", { publicLimit: { max: 3, windowMs: 900_000 } });
    await makeOrg(h, "visitors");
  }, 60_000);

  // Every fallback counts under the same address, so each test starts from zero.
  beforeEach(() => h.owner.transaction((tx) => tx.execute("delete from auth.rate_limit")));

  afterAll(async () => {
    vi.restoreAllMocks();
    await h?.close();
  });

  const send = async (path: string, body: object, headers: Headers) => {
    const t = api(h)
      .post(path, body)
      .set("x-forwarded-for", `198.51.100.1, 172.71.195.88, ${RENDER}`);
    for (const [k, v] of Object.entries(headers)) t.set(k, v as string);
    return (await t).status;
  };
  const reset = (headers: Headers) =>
    send("/api/auth/request-password-reset", { email: "nobody@example.com" }, headers);
  const preview = (headers: Headers) =>
    send("/api/v1/invites/preview", { token: "not-a-real-token" }, headers);
  const times = async (n: number, one: (i: number) => Promise<number>) => {
    const got: number[] = [];
    for (let i = 0; i < n; i++) got.push(await one(i));
    return got;
  };
  const fallbacks = () =>
    warn.mock.calls
      .map(([line]) => line as { event?: string; reason?: string })
      .filter((line) => line.event === "auth.client_address_fallback");

  it("AC-1: each visitor has their own budget, though Render's address is the same", async () => {
    const a = { "cf-connecting-ip": "203.0.113.1" };
    expect(await times(6, () => reset(a))).toEqual([200, 200, 200, 200, 200, 429]);
    expect(await reset({ "cf-connecting-ip": "203.0.113.2" })).toBe(200);
    expect(await times(4, () => preview(a))).toEqual([422, 422, 422, 429]);
    expect(await preview({ "cf-connecting-ip": "203.0.113.2" })).toBe(422);
  });

  it("AC-1: no header a visitor can write moves them to another budget", async () => {
    const got = await times(6, (i) =>
      reset({
        "cf-connecting-ip": "203.0.113.3",
        "x-forwarded-for": `198.51.100.${i}`,
        "true-client-ip": `198.51.100.${i}`,
        "x-pns-client-ip": `198.51.100.${i}`,
      }),
    );
    expect(got).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it("AC-2, AC-3: without one valid address all share Render's, and it is said once", async () => {
    warn.mockClear();
    report.mockClear();
    const odd: Headers[] = [
      {},
      { "cf-connecting-ip": ["203.0.113.10", "203.0.113.11"] },
      { "cf-connecting-ip": "203.0.113.12, 203.0.113.13" },
      { "cf-connecting-ip": "junk-from-a-visitor" },
      {},
    ];
    expect(await times(5, (i) => reset(odd[i]!))).toEqual([200, 200, 200, 200, 200]);
    expect(await reset({ "cf-connecting-ip": "more-junk" })).toBe(429);
    const { rows } = await h.owner.transaction((tx) =>
      tx.execute<{ key: string }>("select key from auth.rate_limit"),
    );
    expect(rows.map((r) => r.key)).toEqual([`${RENDER}|/request-password-reset`]);
    await times(14, () => preview({}));
    // Twenty fallbacks, two reasons: one line and one report each, with nothing else in them.
    const event = "auth.client_address_fallback";
    expect(fallbacks()).toEqual([
      { event, reason: "missing" },
      { event, reason: "invalid" },
    ]);
    expect(report.mock.calls).toEqual([
      [event, { reason: "missing" }],
      [event, { reason: "invalid" }],
    ]);
  });

  it("AC-3: a minute later it is logged again, but not reported again", async () => {
    await reset({}); // the first one, when this test runs alone
    warn.mockClear();
    report.mockClear();
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61_000);
    await reset({});
    clock.mockRestore();
    expect(fallbacks()).toHaveLength(1);
    expect(report).not.toHaveBeenCalled();
  });

  it("AC-7: one IPv6 /64 is one visitor in both limits, another is not", async () => {
    const at = (n: string) => ({ "cf-connecting-ip": `2001:db8:1:${n}` });
    expect(await times(6, (i) => reset(at(`1::${i + 1}`)))).toEqual([200, 200, 200, 200, 200, 429]);
    expect(await reset(at("2::1"))).toBe(200);
    expect(await times(4, (i) => preview(at(`1::${i + 1}`)))).toEqual([422, 422, 422, 429]);
    expect(await preview(at("2::1"))).toBe(422);
  });

  it("AC-7: an IPv4 address written as IPv6 is the same visitor", async () => {
    await times(3, () => preview({ "cf-connecting-ip": "203.0.113.20" }));
    expect(await preview({ "cf-connecting-ip": "::ffff:203.0.113.20" })).toBe(429);
  });
});
