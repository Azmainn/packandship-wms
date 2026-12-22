import { schema as s } from "@pns/db";
import { testBaseUrl } from "@pns/db/testing";
import { and, eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BackgroundWork } from "../common/background";
import { ALLOWED_AUTH_PATHS, SESSION_COOKIE } from "./auth";
import {
  acceptLink,
  api,
  cookiesFrom,
  enrollTwoFactor,
  GOOD_PASSWORD,
  type Harness,
  invitePerson,
  lastLink,
  makeAdmin,
  makeOrg,
  nextTotpCode,
  ORIGIN,
  signIn,
  startHarness,
  tokenFromLink,
} from "../testing/harness";

// Integration (spec 0004): the rules around sign in. One database for the file.
const baseUrl = testBaseUrl();

describe.skipIf(!baseUrl && !process.env.CI)("sign in rules (spec 0004)", () => {
  let h: Harness;
  let o: Awaited<ReturnType<typeof makeOrg>>;
  let adminCookie: string;
  let n = 0;
  const email = (label: string) => `${label}.${++n}@example.com`;

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    o = await makeOrg(h, "rules");
    adminCookie = (await makeAdmin(h, o.org.id, "boss@example.com")).cookie;
  }, 60_000);

  afterAll(async () => {
    await h?.close();
  });

  const invite = (person: Parameters<typeof invitePerson>[2], as = adminCookie) =>
    invitePerson(h, as, person);

  const ageSession = (cookie: string, interval: string) => {
    const token = decodeURIComponent(
      cookie
        .split("; ")
        .find((c) => c.startsWith(`${SESSION_COOKIE}=`))!
        .split("=")[1]!,
    ).split(".")[0]!;
    return h.owner.transaction((tx) =>
      tx.execute(
        sql`update auth.session set created_at = now() - ${interval}::interval where token = ${token}`,
      ),
    );
  };

  it("AC-2: every Better Auth route outside the allow list answers 404, sign up included", async () => {
    const paths = Object.values(h.auth.api as Record<string, { path?: string }>)
      .map((e) => e.path)
      .filter((p): p is string => typeof p === "string");
    for (const allowed of ALLOWED_AUTH_PATHS) expect(paths, allowed).toContain(allowed);
    const closed = paths.filter((p) => !(ALLOWED_AUTH_PATHS as readonly string[]).includes(p));
    expect(closed).toContain("/sign-up/email");
    for (const p of closed) {
      const url = `/api/auth${p.replace(/:(\w+)/g, "x")}`;
      const post = await api(h, adminCookie).post(url, {});
      const get = await api(h, adminCookie).get(url);
      expect([post.status, get.status], p).toEqual([404, 404]);
    }
  });

  it("a malformed forwarded header is refused, never an unhandled rejection", async () => {
    // Better Auth builds a URL from it and throws; unhandled, that ends the API process.
    const res = await api(h).get("/api/auth/get-session").set("x-forwarded-proto", "a b");
    expect([res.status, res.body.code]).toEqual([400, "BAD_REQUEST"]);
    await api(h).get("/api/auth/get-session").set("x-forwarded-proto", "https").expect(200);
    await api(h).get("/api/health").expect(200);
  });

  it("every error has our shape, also those of the framework", async () => {
    const as = api(h, adminCookie);
    const server = h.app.getHttpServer();
    const json = (body: string) =>
      request(server)
        .post("/api/v1/invites/preview")
        .set("origin", ORIGIN)
        .set("sec-fetch-site", "same-origin")
        .set("content-type", "application/json")
        .send(body);
    for (const [res, status, code] of [
      [await as.get("/api/v1/nothing-here"), 404, "NOT_FOUND"],
      [await as.get("/api/v1/clients/not-an-id"), 400, "BAD_REQUEST"],
      [await as.get("/api/v1/clients/%E0"), 400, "BAD_REQUEST"],
      [await json('{"token":'), 400, "BAD_REQUEST"],
      [await json(JSON.stringify({ token: "x".repeat(1_100_000) })), 413, "PAYLOAD_TOO_LARGE"],
    ] as const) {
      expect([res.status, res.body.code]).toEqual([status, code]);
      expect(Object.keys(res.body as object).sort()).toEqual(["code", "message"]);
    }
  });

  it("AC-10: a reset or a failed sign in doesn't wait for work only a known email needs", async () => {
    const { email } = await invite({ role: "operator", warehouseIds: [o.w1.id] });
    const before = h.mailer.sent.length;
    // Everything extra reads or writes one of these two tables: held, it can't finish.
    await h.owner.transaction(async (tx) => {
      await tx.execute(sql`lock table users, audit_log in access exclusive mode`);
      const reset = await api(h).post("/api/auth/request-password-reset", { email });
      expect(reset.status).toBe(200);
      expect((await signIn(h, email, "a wrong password")).res.status).toBe(401);
      expect(h.mailer.sent.length).toBe(before);
    });
    await expect.poll(() => h.mailer.sent.length).toBe(before + 1);
  }, 10_000);

  it("AC-14: cross origin and headerless writes are refused; the cookie is exactly as specified", async () => {
    const server = h.app.getHttpServer();
    const body = { email: email("x"), name: "X", role: "finance" };
    const cross = await request(server)
      .post("/api/v1/invites")
      .set("cookie", adminCookie)
      .set("origin", "https://evil.example")
      .send(body)
      .expect(403);
    expect(cross.body.code).toBe("CSRF_ORIGIN_REJECTED");
    await request(server)
      .post("/api/v1/invites")
      .set("cookie", adminCookie)
      .set("sec-fetch-site", "cross-site")
      .set("origin", ORIGIN)
      .send(body)
      .expect(403);
    await request(server).post("/api/v1/invites").set("cookie", adminCookie).send(body).expect(403);
    // Origin alone (no Fetch Metadata) from the web origin passes.
    await request(server)
      .post("/api/v1/invites")
      .set("cookie", adminCookie)
      .set("origin", ORIGIN)
      .send(body)
      .expect(201);

    const { res } = await signIn(h, "boss@example.com");
    expect(res.body.twoFactorRedirect).toBe(true);
    const e = email("cookie");
    await invite({ email: e, role: "operator", warehouseIds: [o.w1.id] });
    const signed = await signIn(h, e);
    const raw = (signed.res.headers["set-cookie"] as unknown as string[]).find((c) =>
      c.startsWith(`${SESSION_COOKIE}=`),
    )!;
    const attrs = raw.split(";").map((a) => a.trim().toLowerCase());
    expect(attrs).toEqual(expect.arrayContaining(["secure", "httponly", "samesite=lax", "path=/"]));
    expect(attrs.some((a) => a.startsWith("domain="))).toBe(false);
  });

  describe("two factor", () => {
    it("AC-6: an operator signs in with a password alone, then turns two factor on and is asked for a code", async () => {
      const e = email("op");
      const { cookie } = await invite({ email: e, role: "operator", warehouseIds: [o.w1.id] });
      const me = await api(h, cookie).get("/api/v1/me").expect(200);
      expect(me.body.mfa).toEqual({ required: false, enabled: false });
      const { totpURI, backupCodes } = await enrollTwoFactor(h, cookie);
      const { res, cookie: pending } = await signIn(h, e);
      expect(res.body.twoFactorRedirect).toBe(true);
      await api(h, pending)
        .post("/api/auth/two-factor/verify-totp", { code: nextTotpCode(totpURI) })
        .expect(200);
      // An operator may turn it off again.
      const { cookie: s2 } = await signIn(h, e).then(async ({ cookie: p }) => {
        const r = await api(h, p).post("/api/auth/two-factor/verify-backup-code", {
          code: backupCodes[0],
        });
        return { cookie: cookiesFrom(r, p) };
      });
      await api(h, s2)
        .post("/api/auth/two-factor/disable", { password: GOOD_PASSWORD })
        .expect(200);
    });

    it("AC-4: a backup code works once; enabling again can't swap the secret; required roles can't disable", async () => {
      const e = email("fin");
      const { cookie } = await invite({ email: e, role: "finance" });
      const { backupCodes } = await enrollTwoFactor(h, cookie);
      const useBackup = async (code: string) => {
        const { cookie: p } = await signIn(h, e);
        return api(h, p).post("/api/auth/two-factor/verify-backup-code", { code });
      };
      const first = await useBackup(backupCodes[0]!);
      expect(first.status).toBe(200);
      const session = cookiesFrom(first);
      expect((await useBackup(backupCodes[0]!)).status).toBe(409);
      // Also once the two minutes memory of tried codes is gone.
      await h.owner.transaction((tx) =>
        tx.execute(sql`delete from auth.rate_limit where key like 'pns-code:%'`),
      );
      expect((await useBackup(backupCodes[0]!)).status).toBe(401);

      const again = await api(h, session)
        .post("/api/auth/two-factor/enable", { password: GOOD_PASSWORD })
        .expect(409);
      expect(again.body.code).toBe("TWO_FACTOR_ALREADY_ENABLED");
      const off = await api(h, session)
        .post("/api/auth/two-factor/disable", { password: GOOD_PASSWORD })
        .expect(403);
      expect(off.body.code).toBe("MFA_REQUIRED_FOR_ROLE");
    });

    it("AC-13: an admin resets a client admin's two factor; the recovery link leads back to setup", async () => {
      const e = email("cadmin");
      const { cookie, body } = await invite({
        email: e,
        role: "client_admin",
        clientIds: [o.c1.id],
      });
      expect(body.mfaSetupRequired).toBe(true);
      const enrolled = await enrollTwoFactor(h, cookie);
      await api(h, enrolled.cookie).get("/api/v1/me").expect(200);

      await api(h, adminCookie).post(`/api/v1/users/${body.userId}/two-factor/reset`).expect(200);
      await api(h, enrolled.cookie).get("/api/v1/me").expect(401);
      expect((await signIn(h, e)).res.status).toBe(401); // the old password is gone

      const m = h.mailer.lastTo(e)!;
      expect(m.kind).toBe("recovery");
      const { cookie: fresh, body: accepted } = await acceptLink(
        h,
        lastLink(h, e),
        "a brand new passphrase 99",
      );
      expect(accepted.mfaSetupRequired).toBe(true);
      const me = await api(h, fresh).get("/api/v1/me").expect(200);
      expect(me.body.mfa).toEqual({ required: true, enabled: false });
      await api(h, fresh).get("/api/v1/invites").expect(403);
      // The client scope survived the reset.
      expect(me.body.clientIds).toEqual([o.c1.id]);
    });
  });

  describe("AC-7: session limits by role", () => {
    it("staff: refused 12 hours after sign in, renewals or not", async () => {
      const e = email("shift");
      const { cookie } = await invite({ email: e, role: "operator", warehouseIds: [o.w1.id] });
      await ageSession(cookie, "11 hours 59 minutes");
      await api(h, cookie).get("/api/v1/me").expect(200);
      await ageSession(cookie, "12 hours 1 minute");
      const res = await api(h, cookie).get("/api/v1/me").expect(401);
      expect(res.body.code).toBe("SESSION_EXPIRED");
      await api(h, cookie).get("/api/v1/me").expect(401); // deleted, not just refused
    });

    it("staff: Better Auth's own signed in routes refuse an over limit session too", async () => {
      const e = email("late-shift");
      const { cookie } = await invite({ email: e, role: "operator", warehouseIds: [o.w1.id] });
      await ageSession(cookie, "12 hours 1 minute");
      const res = await api(h, cookie).post("/api/auth/change-password", {
        currentPassword: GOOD_PASSWORD,
        newPassword: "a fresh long passphrase 44",
      });
      expect(res.status).toBe(401);
      expect(res.body.code).toBe("SESSION_EXPIRED");
      const after = await api(h, cookie).get("/api/auth/get-session").expect(200);
      expect(after.body).toBeNull(); // the session is gone
    });

    it("client: lives on past 12 hours, renews, and stops at 30 days; a role change applies at once", async () => {
      const e = email("viewer");
      const { cookie, body } = await invite({
        email: e,
        role: "client_viewer",
        clientIds: [o.c2.id],
      });
      await ageSession(cookie, "8 days");
      const renewed = await api(h, cookie).get("/api/v1/me").expect(200);
      expect(renewed.body.clientIds).toEqual([o.c2.id]);
      await ageSession(cookie, "30 days 1 minute");
      await api(h, cookie).get("/api/v1/me").expect(401);

      const second = (await signIn(h, e)).cookie;
      await ageSession(second, "13 hours");
      await api(h, second).get("/api/v1/me").expect(200);
      await h.owner.transaction((tx) =>
        tx.update(s.users).set({ role: "operator" }).where(eq(s.users.id, body.userId)),
      );
      await api(h, second).get("/api/v1/me").expect(401);
    });
  });

  it("users and invites lists page through rows that share a created_at, none skipped or repeated", async () => {
    for (let i = 0; i < 3; i++) {
      await invite({ email: email("page"), role: "operator", warehouseIds: [o.w1.id] });
    }
    await h.owner.transaction(async (tx) => {
      await tx.execute(sql`update public.users set created_at = '2026-01-01T00:00:00.123456Z'`);
      await tx.execute(sql`update public.invites set created_at = '2026-01-01T00:00:00.123456Z'`);
    });
    for (const path of ["/api/v1/users", "/api/v1/invites"]) {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const q: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
        const res = await api(h, adminCookie).get(`${path}?limit=1${q}`).expect(200);
        const body = res.body as { items: { id: string }[]; nextCursor: string | null };
        seen.push(...body.items.map((r) => r.id));
        cursor = body.nextCursor;
      } while (cursor && seen.length < 500);
      const all = (await api(h, adminCookie).get(`${path}?limit=100`).expect(200)).body as {
        items: { id: string }[];
      };
      expect(seen.length, path).toBeGreaterThanOrEqual(4);
      expect(new Set(seen).size, path).toBe(seen.length);
      expect([...seen].sort(), path).toEqual(all.items.map((r) => r.id).sort());
    }
    await api(h, adminCookie).get("/api/v1/users?cursor=bad").expect(422);
  });

  describe("AC-8: lockout", () => {
    it("five wrong passwords lock the email; the right one then gets 429; unknown emails answer the same", async () => {
      const e = email("lock");
      await invite({ email: e, role: "operator", warehouseIds: [o.w1.id] });
      const ghost = email("ghost");
      for (const who of [e, ghost]) {
        for (let i = 0; i < 5; i++) {
          expect((await signIn(h, who, "wrong password here")).res.status, who).toBe(401);
        }
        const locked = await signIn(h, who, GOOD_PASSWORD);
        expect(locked.res.status, who).toBe(429);
        expect(locked.res.body.code).toBe("TOO_MANY_ATTEMPTS");
      }
      // The lock lifts 15 minutes after the fifth failure.
      await h.owner.transaction((tx) =>
        tx.execute(sql`update auth.sign_in_lockouts
                         set locked_until = now() - interval '1 second',
                             window_started_at = now() - interval '16 minutes'`),
      );
      expect((await signIn(h, e)).res.status).toBe(200);
    });

    it("wrong codes at the two factor step count; a right password alone doesn't clear the count", async () => {
      const e = email("lock2fa");
      const { cookie } = await invite({ email: e, role: "operator", warehouseIds: [o.w1.id] });
      const { totpURI } = await enrollTwoFactor(h, cookie);
      for (let i = 0; i < 2; i++) {
        expect((await signIn(h, e, "wrong password here")).res.status).toBe(401);
      }
      let guess = 0;
      const wrongCode = async () => {
        const { res, cookie: pending } = await signIn(h, e); // right password: not a clear
        expect(res.body.twoFactorRedirect).toBe(true);
        const bad = await api(h, pending).post("/api/auth/two-factor/verify-totp", {
          code: `00000${guess++}`, // each try is a new guess: a repeat isn't counted
        });
        expect(bad.status).toBe(401);
      };
      await wrongCode();
      await wrongCode(); // 4 failures so far
      const held = (await signIn(h, e)).cookie; // a pending step opened before the lock
      await wrongCode(); // the fifth failure locks the email
      expect((await signIn(h, e)).res.status).toBe(429);
      const step = await api(h, held).post("/api/auth/two-factor/verify-totp", {
        code: nextTotpCode(totpURI),
      });
      expect(step.status).toBe(429); // locked: even the right code is refused
      expect(step.body.code).toBe("TOO_MANY_ATTEMPTS");
    });

    it("a completed two factor sign in clears the count", async () => {
      const e = email("clear2fa");
      const { cookie } = await invite({ email: e, role: "operator", warehouseIds: [o.w1.id] });
      const { totpURI } = await enrollTwoFactor(h, cookie);
      const failures = () =>
        h.owner.transaction(async (tx) => {
          const { rows } = await tx.execute<{ n: number }>(
            sql`select count(*)::int as n from auth.sign_in_lockouts where email_key = ${h.lockout.keyFor(e)}`,
          );
          return rows[0]!.n;
        });
      for (let i = 0; i < 4; i++) {
        expect((await signIn(h, e, "wrong password here")).res.status).toBe(401);
      }
      expect(await failures()).toBe(1);
      const { cookie: pending } = await signIn(h, e);
      const ok = await api(h, pending).post("/api/auth/two-factor/verify-totp", {
        code: nextTotpCode(totpURI),
      });
      expect(ok.status).toBe(200);
      expect(await failures()).toBe(0);
      // Four more failures don't lock: the earlier four were cleared.
      for (let i = 0; i < 4; i++) {
        expect((await signIn(h, e, "wrong password here")).res.status).toBe(401);
      }
      expect((await signIn(h, e)).res.status).toBe(200);
    });
  });

  describe("AC-9, AC-10: passwords and resets", () => {
    it("refuses short, long and breached passwords at accept; a slow breach service fails open", async () => {
      const e = email("pw");
      await api(h, adminCookie)
        .post("/api/v1/invites", { email: e, name: "Pw", role: "finance" })
        .expect(201);
      const token = tokenFromLink(lastLink(h, e));
      for (const [password, reason] of [
        ["password1234", "breached"],
        ["a".repeat(11), "too_short"],
        ["a".repeat(129), "too_long"],
      ] as const) {
        const res = await api(h).post("/api/v1/invites/accept", { token, password }).expect(422);
        expect(res.body).toMatchObject({ code: "PASSWORD_REJECTED", details: { reason } });
      }
      h.breach.down = true;
      try {
        await api(h).post("/api/v1/invites/accept", { token, password: GOOD_PASSWORD }).expect(200);
      } finally {
        h.breach.down = false;
      }
    });

    it("reset requests answer the same for every email; only an active user with a password gets mail", async () => {
      const active = email("active");
      const { cookie: other } = await invite({
        email: active,
        role: "operator",
        warehouseIds: [o.w1.id],
      });
      const invited = email("invited");
      await api(h, adminCookie)
        .post("/api/v1/invites", { email: invited, name: "I", role: "finance" })
        .expect(201);
      const disabled = email("disabled");
      const { body } = await invite({ email: disabled, role: "operator", warehouseIds: [o.w1.id] });
      await h.owner.transaction((tx) =>
        tx.update(s.users).set({ status: "disabled" }).where(eq(s.users.id, body.userId)),
      );
      const before = h.mailer.sent.length;
      const answers = [];
      for (const who of [active, invited, disabled, email("nobody")]) {
        const r = await api(h).post("/api/auth/request-password-reset", { email: who });
        answers.push([r.status, r.body]);
      }
      expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
      await new Promise((r) => setTimeout(r, 300)); // the email is sent after the answer
      const resetMails = h.mailer.sent.slice(before).filter((m) => m.kind === "reset_password");
      expect(resetMails.map((m) => m.to)).toEqual([active]);

      const token = tokenFromLink(lastLink(h, active));
      const weak = await api(h).post("/api/auth/reset-password", {
        token,
        newPassword: "password1234",
      });
      expect(weak.status).toBe(422);
      await api(h)
        .post("/api/auth/reset-password", { token, newPassword: "the second long passphrase" })
        .expect(200);
      await api(h, other).get("/api/v1/me").expect(401); // all sessions ended
      expect(
        (
          await api(h).post("/api/auth/reset-password", {
            token,
            newPassword: "third long passphrase x",
          })
        ).status,
      ).toBe(400);
      expect((await signIn(h, active, "the second long passphrase")).res.status).toBe(200);
    });

    it("the breach check runs only for a caller who could change the password", async () => {
      const before = h.breach.calls;
      expect(
        (
          await api(h).post("/api/auth/change-password", {
            currentPassword: "x",
            newPassword: "some new long passphrase",
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await api(h).post("/api/auth/reset-password", {
            token: "not-a-live-token",
            newPassword: "some new long passphrase",
          })
        ).status,
      ).toBe(400);
      expect(h.breach.calls).toBe(before);

      // A real link that ran out is no better than a made up one.
      const e = email("late");
      const { body } = await invite({ email: e, role: "operator", warehouseIds: [o.w1.id] });
      const checks = h.breach.calls;
      await api(h).post("/api/auth/request-password-reset", { email: e }).expect(200);
      await h.app.get(BackgroundWork).finish();
      const token = tokenFromLink(lastLink(h, e));
      await h.owner.transaction((tx) =>
        tx
          .update(s.authVerification)
          .set({ expiresAt: new Date(Date.now() - 1000) })
          .where(eq(s.authVerification.value, body.userId)),
      );
      await api(h)
        .post("/api/auth/reset-password", { token, newPassword: "some new long passphrase" })
        .expect(400);
      expect(h.breach.calls).toBe(checks);
    });

    it("an account gets at most 3 reset mails an hour, whatever the IP", async () => {
      const e = email("flood");
      await invite({ email: e, role: "operator", warehouseIds: [o.w1.id] });
      const before = h.mailer.sent.length;
      for (let i = 0; i < 5; i++) {
        await api(h).post("/api/auth/request-password-reset", { email: e }).expect(200);
      }
      await new Promise((r) => setTimeout(r, 300));
      const mails = h.mailer.sent.slice(before).filter((m) => m.kind === "reset_password");
      expect(mails).toHaveLength(3);
    });

    it("a password change refuses breached passwords and ends the other sessions", async () => {
      const e = email("change");
      await invite({ email: e, role: "operator", warehouseIds: [o.w1.id] });
      const a = (await signIn(h, e)).cookie;
      const b = (await signIn(h, e)).cookie;
      const weak = await api(h, a).post("/api/auth/change-password", {
        currentPassword: GOOD_PASSWORD,
        newPassword: "correcthorsebatterystaple",
      });
      expect(weak.status).toBe(422);
      const ok = await api(h, a)
        .post("/api/auth/change-password", {
          currentPassword: GOOD_PASSWORD,
          newPassword: "changed passphrase number 3",
          revokeOtherSessions: false,
        })
        .expect(200);
      await api(h, cookiesFrom(ok, a)).get("/api/v1/me").expect(200);
      await api(h, b).get("/api/v1/me").expect(401);
    });

    it("stores an Argon2id hash with our cost after accept, change and reset", async () => {
      const e = email("hash");
      const { body, cookie } = await invite({
        email: e,
        role: "operator",
        warehouseIds: [o.w1.id],
      });
      const storedHash = async () => {
        const rows = await h.owner.transaction((tx) =>
          tx
            .select({ password: s.authAccount.password })
            .from(s.authAccount)
            .where(
              and(
                eq(s.authAccount.userId, body.userId),
                eq(s.authAccount.providerId, "credential"),
              ),
            ),
        );
        expect(rows).toHaveLength(1);
        return rows[0]!.password;
      };
      const ours = /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/;
      const accepted = await storedHash();
      expect(accepted).toMatch(ours);

      await api(h, cookie)
        .post("/api/auth/change-password", {
          currentPassword: GOOD_PASSWORD,
          newPassword: "changed passphrase number 4",
        })
        .expect(200);
      const changed = await storedHash();
      expect(changed).toMatch(ours);
      expect(changed).not.toBe(accepted);

      await api(h).post("/api/auth/request-password-reset", { email: e }).expect(200);
      const isReset = (m: { kind: string; to: string }) =>
        m.kind === "reset_password" && m.to === e;
      await expect.poll(() => h.mailer.sent.some(isReset)).toBe(true);
      await api(h)
        .post("/api/auth/reset-password", {
          token: tokenFromLink(lastLink(h, e)),
          newPassword: "reset passphrase number 5",
        })
        .expect(200);
      const reset = await storedHash();
      expect(reset).toMatch(ours);
      expect(reset).not.toBe(changed);
    });
  });

  it("AC-11: a disabled user's session is refused and ended; the scope is the user's own", async () => {
    const e = email("gone");
    const { cookie, body } = await invite({ email: e, role: "operator", warehouseIds: [o.w2.id] });
    const me = await api(h, cookie).get("/api/v1/me").expect(200);
    expect(me.body.clientIds).toEqual([o.c2.id]);
    await h.owner.transaction((tx) =>
      tx.update(s.users).set({ status: "disabled" }).where(eq(s.users.id, body.userId)),
    );
    await api(h, cookie).get("/api/v1/me").expect(401);
    const left = await h.owner.transaction((tx) =>
      tx.select().from(s.authSession).where(eq(s.authSession.userId, body.userId)),
    );
    expect(left).toEqual([]);
    expect((await signIn(h, e)).res.status).toBe(401); // and can't sign in again
  });

  it("AC-11: a disabled user can't use an old session on Better Auth's routes either", async () => {
    const e = email("gone-auth");
    const { cookie, body } = await invite({ email: e, role: "operator", warehouseIds: [o.w1.id] });
    await h.owner.transaction((tx) =>
      tx.update(s.users).set({ status: "disabled" }).where(eq(s.users.id, body.userId)),
    );
    const res = await api(h, cookie).post("/api/auth/change-password", {
      currentPassword: GOOD_PASSWORD,
      newPassword: "a fresh long passphrase 55",
    });
    expect(res.status).toBe(401);
    const left = await h.owner.transaction((tx) =>
      tx.select().from(s.authSession).where(eq(s.authSession.userId, body.userId)),
    );
    expect(left).toEqual([]);
  });

  it("AC-5: before two factor setup a required role can't change password or make backup codes", async () => {
    const { cookie } = await invite({ email: email("fin-early"), role: "finance" });
    for (const path of [
      "/api/auth/change-password",
      "/api/auth/two-factor/generate-backup-codes",
    ]) {
      const res = await api(h, cookie).post(path, {
        password: GOOD_PASSWORD,
        currentPassword: GOOD_PASSWORD,
        newPassword: "a fresh long passphrase 66",
      });
      expect(res.status, path).toBe(403);
      expect(res.body.code, path).toBe("MFA_ENROLLMENT_REQUIRED");
    }
    await api(h, cookie).get("/api/auth/get-session").expect(200);
    await enrollTwoFactor(h, cookie); // setup itself still works
  });

  describe("AC-12: who may invite whom", () => {
    let clientAdmin: string;

    beforeAll(async () => {
      const e = email("ca");
      const { cookie } = await invite({ email: e, role: "client_admin", clientIds: [o.c1.id] });
      clientAdmin = (await enrollTwoFactor(h, cookie)).cookie;
    });

    it("a client admin invites into their own clients only, and only client roles", async () => {
      const ok = email("teammate");
      await api(h, clientAdmin)
        .post("/api/v1/invites", {
          email: ok,
          name: "T",
          role: "client_viewer",
          clientIds: [o.c1.id],
        })
        .expect(201);
      for (const body of [
        { role: "client_viewer", clientIds: [o.c1.id, o.c2.id] },
        { role: "client_viewer", clientIds: [o.c2.id] },
        { role: "admin" },
        { role: "operator", warehouseIds: [o.w1.id] },
      ]) {
        const res = await api(h, clientAdmin)
          .post("/api/v1/invites", { email: email("nope"), name: "N", ...body })
          .expect(403);
        expect(res.body.code, JSON.stringify(body)).toBe("INVITE_NOT_ALLOWED");
      }
      // Wrong shape for the role: 422.
      const noWarehouse = await api(h, adminCookie)
        .post("/api/v1/invites", { email: email("shape"), name: "S", role: "operator" })
        .expect(422);
      expect(noWarehouse.body.code).toBe("INVITE_SCOPE_INVALID");
      const financeWithClient = await api(h, adminCookie)
        .post("/api/v1/invites", {
          email: email("shape"),
          name: "S",
          role: "finance",
          clientIds: [o.c1.id],
        })
        .expect(422);
      expect(financeWithClient.body.code).toBe("INVITE_SCOPE_INVALID");
    });

    it("the invite form options show only what the caller may grant", async () => {
      const all = await api(h, adminCookie).get("/api/v1/invites/options").expect(200);
      const body = all.body as { clients: { id: string }[]; warehouses: { id: string }[] };
      expect(body.clients.map((c) => c.id).sort()).toEqual([o.c1.id, o.c2.id].sort());
      expect(body.warehouses.map((w) => w.id).sort()).toEqual([o.w1.id, o.w2.id].sort());
      const mine = await api(h, clientAdmin).get("/api/v1/invites/options").expect(200);
      expect(mine.body).toEqual({
        clients: [expect.objectContaining({ id: o.c1.id })],
        warehouses: [],
      });
      const op = await invite({
        email: email("op-options"),
        role: "operator",
        warehouseIds: [o.w1.id],
      });
      await api(h, op.cookie).get("/api/v1/invites/options").expect(403);
    });

    it("a client admin sees only invites whose clients are all theirs", async () => {
      const list = await api(h, clientAdmin).get("/api/v1/invites").expect(200);
      const items = list.body.items as { clientIds: string[]; role: string }[];
      expect(items.length).toBeGreaterThan(0);
      for (const i of items) expect(i.clientIds).toEqual([o.c1.id]);
      const all = await api(h, adminCookie).get("/api/v1/invites?limit=100").expect(200);
      expect((all.body.items as unknown[]).length).toBeGreaterThan(items.length);
    });

    it("an operator can't invite; an existing email gets the normal answer and a notice", async () => {
      const e = email("opx");
      const { cookie } = await invite({ email: e, role: "operator", warehouseIds: [o.w1.id] });
      await api(h, cookie)
        .post("/api/v1/invites", {
          email: email("x"),
          name: "X",
          role: "client_viewer",
          clientIds: [o.c1.id],
        })
        .expect(403);
      const res = await api(h, adminCookie)
        .post("/api/v1/invites", { email: e, name: "Again", role: "admin" })
        .expect(201);
      expect(res.body).toEqual({ status: "sent" });
      await h.app.get(BackgroundWork).finish(); // the notice goes out after the answer
      expect(h.mailer.lastTo(e)!.kind).toBe("existing_account");
      const me = await api(h, cookie).get("/api/v1/me").expect(200);
      expect(me.body.role).toBe("operator"); // nothing changed
    });

    it("resend makes the old link stop working; revoke works, also on an expired invite", async () => {
      const e = email("resend");
      await api(h, adminCookie)
        .post("/api/v1/invites", { email: e, name: "R", role: "finance" })
        .expect(201);
      const oldLink = lastLink(h, e);
      const list = await api(h, adminCookie).get("/api/v1/invites?limit=100").expect(200);
      const id = (list.body.items as { id: string; email: string; status: string }[]).find(
        (i) => i.email === e && i.status === "sent",
      )!.id;
      await api(h, adminCookie).post(`/api/v1/invites/${id}/resend`).expect(200);
      const newLink = lastLink(h, e);
      expect(newLink).not.toBe(oldLink);
      await api(h)
        .post("/api/v1/invites/preview", { token: tokenFromLink(oldLink) })
        .expect(410);
      await api(h)
        .post("/api/v1/invites/preview", { token: tokenFromLink(newLink) })
        .expect(200);

      const list2 = await api(h, adminCookie).get("/api/v1/invites?limit=100").expect(200);
      const id2 = (list2.body.items as { id: string; email: string; status: string }[]).find(
        (i) => i.email === e && i.status === "sent",
      )!.id;
      await h.owner.transaction((tx) =>
        tx.execute(sql`update invites set expires_at = now() - interval '1 day' where id = ${id2}`),
      );
      await api(h, adminCookie).post(`/api/v1/invites/${id2}/revoke`).expect(200);
      await api(h, adminCookie).post(`/api/v1/invites/${id2}/revoke`).expect(410);
    });
  });

  it("AC-15: the first admin link can be reissued (also once expired), and is refused once an admin is active", async () => {
    const o2 = await makeOrg(h, "fresh");
    const first = await h.invites.issueFirstAdmin(o2.org.id, "owner2@example.com", "Owner");
    const second = await h.invites.issueFirstAdmin(o2.org.id, "owner2@example.com", "Owner");
    await api(h)
      .post("/api/v1/invites/preview", { token: tokenFromLink(first) })
      .expect(410);
    await h.owner.transaction((tx) =>
      tx.execute(
        sql`update invites set expires_at = now() - interval '1 day' where org_id = ${o2.org.id}`,
      ),
    );
    const third = await h.invites.issueFirstAdmin(o2.org.id, "owner2@example.com", "Owner");
    await api(h)
      .post("/api/v1/invites/preview", { token: tokenFromLink(second) })
      .expect(410);
    await acceptLink(h, third);
    await expect(
      h.invites.issueFirstAdmin(o2.org.id, "owner3@example.com", "Other"),
    ).rejects.toThrow(/already has an active admin/);
  });
});
