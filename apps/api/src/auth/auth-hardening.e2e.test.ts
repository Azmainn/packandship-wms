import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { schema as s } from "@pns/db";
import { testBaseUrl } from "@pns/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TRUST_DEVICE_COOKIE } from "./auth";
import {
  acceptLink,
  api,
  cookiesFrom,
  enrollTwoFactor,
  GOOD_PASSWORD,
  type Harness,
  lastLink,
  makeOrg,
  nextTotpCode,
  signIn,
  startHarness,
  tokenFromLink,
  totpCode,
} from "../testing/harness";

// Integration: the security audit of 22 Dec 2026 (docs/reviews/2026-12-22-security-app.md).
const baseUrl = testBaseUrl();

describe.skipIf(!baseUrl && !process.env.CI)("sign in hardening (security audit)", () => {
  let h: Harness;
  let o: Awaited<ReturnType<typeof makeOrg>>;
  let adminCookie: string;
  let n = 0;
  const VERIFY = "/api/auth/two-factor/verify-totp";

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    o = await makeOrg(h, "hard");
    const link = await h.invites.issueFirstAdmin(o.org.id, "boss@example.com", "Boss");
    const { cookie } = await acceptLink(h, link);
    adminCookie = (await enrollTwoFactor(h, cookie)).cookie;
  }, 60_000);

  afterAll(async () => {
    await h?.close();
  });

  async function join(role: string) {
    const email = `${role}.${++n}@example.com`;
    const scopes =
      role === "client_admin"
        ? { clientIds: [o.c1.id] }
        : role === "finance"
          ? {}
          : { warehouseIds: [o.w1.id] };
    await api(h, adminCookie)
      .post("/api/v1/invites", { name: "Person", email, role, ...scopes })
      .expect(201);
    const { cookie, body } = await acceptLink(h, lastLink(h, email));
    return { email, cookie, userId: body.userId };
  }
  const owner = <T extends Record<string, unknown>>(q: ReturnType<typeof sql>) =>
    h.owner.transaction(async (tx) => (await tx.execute<T>(q)).rows);
  const actionsOf = async (userId: string) =>
    (
      await owner<{ action: string }>(
        sql`select action from audit_log where target_id = ${userId} order by occurred_at, id`,
      )
    ).map((r) => r.action);
  /** Asks for a reset and returns the token that was mailed. */
  async function resetToken(email: string): Promise<string> {
    const before = h.mailer.sent.length;
    await api(h).post("/api/auth/request-password-reset", { email }).expect(200);
    const mailed = () =>
      h.mailer.sent.slice(before).some((m) => m.kind === "reset_password" && m.to === email);
    await expect.poll(mailed).toBe(true); // sent after the answer
    return tokenFromLink(lastLink(h, email));
  }

  describe("S-1: no device is trusted to skip two factor", () => {
    it("asking for it gives no trust cookie, by code or by backup code", async () => {
      const { email, cookie } = await join("finance");
      const { totpURI, backupCodes } = await enrollTwoFactor(h, cookie);
      for (const [path, code] of [
        [VERIFY, nextTotpCode(totpURI)],
        ["/api/auth/two-factor/verify-backup-code", backupCodes[0]!],
      ] as const) {
        const { cookie: pending } = await signIn(h, email);
        const res = await api(h, pending).post(path, { code, trustDevice: true }).expect(200);
        expect(cookiesFrom(res)).not.toContain("trust_device");
        // Everything the browser now holds, minus the session: the code is asked again.
        const again = await api(h, cookiesFrom(res)).post("/api/auth/sign-in/email", {
          email,
          password: GOOD_PASSWORD,
        });
        expect(again.body.twoFactorRedirect).toBe(true);
      }
    });

    it("a trust cookie from anywhere else is not honoured", async () => {
      const { email, cookie, userId } = await join("finance");
      await enrollTwoFactor(h, cookie);
      // A cookie signed with our own secret, as an older release would have set it.
      const { serializeSignedCookie } = await import("better-call");
      const ctx = await h.auth.$context;
      const id = "trust-device-forged";
      const proof = createHmac("sha256", ctx.secret).update(`${userId}!${id}`).digest("base64url");
      await ctx.internalAdapter.createVerificationValue({
        value: userId,
        identifier: id,
        expiresAt: new Date(Date.now() + 86_400_000),
      });
      const name = ctx.createAuthCookie("trust_device").name;
      expect(name).toBe(TRUST_DEVICE_COOKIE);
      const signed = (await serializeSignedCookie(name, `${proof}!${id}`, ctx.secret)).split(
        ";",
      )[0]!;
      const res = await api(h, signed).post("/api/auth/sign-in/email", {
        email,
        password: GOOD_PASSWORD,
      });
      expect(res.body.twoFactorRedirect).toBe(true);
    });
  });

  it("S-2: a mailed reset token is not in the database", async () => {
    const { email } = await join("operator");
    const token = await resetToken(email);
    const rows = await owner<{ identifier: string }>(sql`select identifier from auth.verification`);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((r) => r.identifier.includes(token))).toEqual([]);
    await api(h)
      .post("/api/auth/reset-password", { token, newPassword: "the second long passphrase" })
      .expect(200);
  });

  describe("S-3: the auth routes cap the request body", () => {
    const big = JSON.stringify({ email: "a@example.com", pad: "x".repeat(200_000) });

    it("refuses a large body with 413", async () => {
      const res = await api(h).post("/api/auth/sign-in/email", JSON.parse(big) as object);
      expect(res.status).toBe(413);
      expect(res.body.code).toBe("PAYLOAD_TOO_LARGE");
    });

    it("counts a body sent without a length, whatever its type says", async () => {
      const server = h.app.getHttpServer();
      if (!server.listening) await new Promise<void>((r) => server.listen(0, r));
      const { port } = server.address() as AddressInfo;
      for (const type of ["application/json", "text/plain"]) {
        const status = await new Promise<number | undefined>((resolve, reject) => {
          const req = http.request(
            {
              port,
              method: "POST",
              path: "/api/auth/sign-out",
              headers: { "content-type": type, "transfer-encoding": "chunked" },
            },
            (res) => {
              res.resume();
              resolve(res.statusCode);
            },
          );
          req.on("error", reject);
          req.end(big);
        });
        expect(status, type).toBe(413);
      }
    });
  });

  it("a POST without a body still works", async () => {
    const { cookie } = await join("operator");
    await api(h, cookie).post("/api/auth/sign-out").expect(200);
    await api(h, cookie).get("/api/v1/me").expect(401);
  });

  describe("S-4: a code works once", () => {
    it("a second sign in with the same code is refused, also when both arrive together", async () => {
      const { email, cookie } = await join("operator");
      const { totpURI, backupCodes } = await enrollTwoFactor(h, cookie);
      const code = nextTotpCode(totpURI);
      const steps = [(await signIn(h, email)).cookie, (await signIn(h, email)).cookie];
      const tries = await Promise.all(steps.map((c) => api(h, c).post(VERIFY, { code })));
      expect(tries.map((r) => r.status).sort()).toEqual([200, 409]);
      // A repeat is no new guess: it never locks the account.
      const { cookie: pending } = await signIn(h, email);
      for (let i = 0; i < 6; i++) {
        const res = await api(h, pending).post(VERIFY, { code }).expect(409);
        expect(res.body.code).toBe("CODE_ALREADY_TRIED");
      }
      await api(h, pending)
        .post("/api/auth/two-factor/verify-backup-code", { code: backupCodes[0] })
        .expect(200);
    });

    it("the code that turned two factor on can't be used to sign in", async () => {
      const { email, cookie } = await join("operator");
      const res = await api(h, cookie)
        .post("/api/auth/two-factor/enable", { password: GOOD_PASSWORD })
        .expect(200);
      const code = totpCode(res.body.totpURI as string);
      await api(h, cookie).post(VERIFY, { code }).expect(200);
      const { cookie: pending } = await signIn(h, email);
      await api(h, pending).post(VERIFY, { code }).expect(409);
    });
  });

  describe("S-7: links end when they should", () => {
    it("a completed reset ends the user's other reset links and an open recovery link", async () => {
      const { email, userId } = await join("operator");
      const [first, second] = [await resetToken(email), await resetToken(email)];
      const { rows } = await h.owner.transaction((tx) =>
        tx.execute<{ id: string }>(sql`
          insert into invites (org_id, kind, user_id, client_ids, token_hash, expires_at)
          values (${o.org.id}, 'recovery', ${userId}, '{}', ${"h".repeat(43)}, now() + interval '7 days')
          returning id`),
      );
      const reset = (token: string) =>
        api(h).post("/api/auth/reset-password", { token, newPassword: "another long passphrase" });
      expect((await reset(first)).status).toBe(200);
      expect((await reset(second)).status).toBe(400);
      const [link] = await h.owner.transaction((tx) =>
        tx.select().from(s.invites).where(eq(s.invites.id, rows[0]!.id)),
      );
      expect(link?.revokedAt).not.toBeNull();
      expect(await actionsOf(userId)).toContain("user.password_reset");
    });

    it("a link gives no session to a user who has two factor on", async () => {
      const { email, cookie, userId } = await join("finance");
      await enrollTwoFactor(h, cookie);
      const token = "recovery-token-for-a-user-with-two-factor-on";
      const { hashToken } = await import("../invites/tokens.js");
      await h.owner.transaction((tx) =>
        tx.insert(s.invites).values({
          orgId: o.org.id,
          kind: "recovery",
          userId,
          clientIds: [],
          tokenHash: hashToken(token),
          expiresAt: new Date(Date.now() + 60_000),
        }),
      );
      const { cookie: given } = await acceptLink(h, `x#t=${token}`, "a replaced long passphrase");
      expect(given).toBe("");
      const { res } = await signIn(h, email, "a replaced long passphrase");
      expect(res.body.twoFactorRedirect).toBe(true);
    });
  });

  describe("S-8: invites can't be used to flood or to phish", () => {
    const send = (cookie: string, email: string, name = "Person") =>
      api(h, cookie).post("/api/v1/invites", {
        name,
        email,
        role: "client_viewer",
        clientIds: [o.c1.id],
      });

    it("one address gets at most 5 invite mails an hour, resends included", async () => {
      const { cookie } = await join("client_admin");
      const session = (await enrollTwoFactor(h, cookie)).cookie;
      const email = "often@example.com";
      for (let i = 0; i < 4; i++) await send(session, email).expect(201);
      const list = await api(h, session).get("/api/v1/invites").expect(200);
      const open = (list.body.items as { id: string; email: string; status: string }[]).find(
        (i) => i.email === email && i.status === "sent",
      )!;
      await api(h, session).post(`/api/v1/invites/${open.id}/resend`).expect(200);
      const before = h.mailer.sent.length;
      const refused = await send(session, email.toUpperCase());
      expect(refused.status).toBe(429);
      expect(refused.body.code).toBe("TOO_MANY_INVITES");
      expect(h.mailer.sent.length).toBe(before);
      // Nobody else is held up, or told that others invited this person.
      for (let i = 0; i < 5; i++) await send(adminCookie, email).expect(201);
      expect((await send(adminCookie, email)).status).toBe(429);
    });

    it("admins who share a client share its count for an address", async () => {
      const wide = "wide.admin@example.com";
      await api(h, adminCookie)
        .post("/api/v1/invites", {
          name: "Person",
          email: wide,
          role: "client_admin",
          clientIds: [o.c1.id, o.c2.id],
        })
        .expect(201);
      const { cookie } = await acceptLink(h, lastLink(h, wide));
      const both = (await enrollTwoFactor(h, cookie)).cookie;
      const one = (await enrollTwoFactor(h, (await join("client_admin")).cookie)).cookie;
      for (let i = 0; i < 5; i++) await send(i % 2 ? both : one, "shared@example.com").expect(201);
      expect((await send(both, "shared@example.com")).status).toBe(429);
      expect((await send(one, "shared@example.com")).status).toBe(429);
    });

    it("a client admin sends at most 30 invites an hour; staff are not held up by it", async () => {
      const { cookie } = await join("client_admin");
      const session = (await enrollTwoFactor(h, cookie)).cookie;
      const codes = [];
      for (let i = 0; i < 31; i++)
        codes.push((await send(session, `many.${i}@example.com`)).status);
      expect(codes.filter((c) => c === 201)).toHaveLength(30);
      expect(codes.at(-1)).toBe(429);
      await send(adminCookie, "someone.else@example.com").expect(201);
    });

    it("a client admin can leave at most 50 invites open", async () => {
      const { cookie } = await join("client_admin");
      const session = (await enrollTwoFactor(h, cookie)).cookie;
      await owner(sql`update invites set revoked_at = now()
        where accepted_at is null and revoked_at is null`);
      await owner(sql`
        with people as (
          insert into users (org_id, email, name, role, status)
          select ${o.org.id}, 'open' || i || '@example.com', 'Open', 'client_viewer', 'invited'
          from generate_series(1, 50) i returning id)
        insert into invites (org_id, kind, user_id, client_ids, token_hash, expires_at)
        select ${o.org.id}, 'invite', id, array[${o.c1.id}]::uuid[], 'open-' || id, now() + interval '1 day' from people`);
      await owner(sql`insert into auth."user" (id, org_id, email, name, email_verified)
        select id, org_id, email, name, false from users where email like 'open%@example.com'`);
      const res = await send(session, "one.more@example.com");
      expect(res.status).toBe(429);
      expect(res.body.message).toContain("Revoke");
      // The same answer for an address with an account, so it tells nothing.
      expect((await send(session, "boss@example.com")).status).toBe(429);
      // Replacing an open one is fine; a new link for one that ran out is a 51st.
      const [ranOut] = await owner<{ id: string }>(sql`
        update invites set expires_at = now()
         where user_id = (select id from users where email = 'open1@example.com') returning id`);
      await send(session, "open2@example.com").expect(201);
      const last = ["last.a@example.com", "last.b@example.com"].map((e) => send(session, e));
      expect((await Promise.all(last)).map((r) => r.status).sort()).toEqual([201, 429]);
      await api(h, session).post(`/api/v1/invites/${ranOut!.id}/resend`).expect(429);
      await send(adminCookie, "one.more@example.com").expect(201);
      // A link that ran out no longer counts.
      await owner(sql`update invites set expires_at = now() where token_hash like 'open-%'`);
      await send(session, "one.more.again@example.com").expect(201);
    });

    it("a name holds a name, not a message with a link or a phone number", async () => {
      for (const name of [
        "there. Open http://evil.example/unlock",
        "evil.example",
        "Call +1 555 0100",
        "Call 555 0100 now",
        "there. Your account is locked. Reply with your password to unlock it",
        "a b c d e f g h",
        "a@b.example",
        "Ann\nLee",
      ]) {
        expect((await send(adminCookie, "named@example.com", name)).status, name).toBe(422);
      }
      for (const name of [
        "Zoë O'Brien-Núñez",
        "J. R. Smith Jr.",
        "李小龍",
        "Dock 12 Bay 34",
        "Jean–Luc",
        "علی‌رضا کریمی",
        "山田・太郎",
      ]) {
        await send(adminCookie, `ok.${++n}@example.com`, name).expect(201);
      }
    });
  });

  it("S-9: turning two factor off and making new backup codes are audited", async () => {
    const { cookie, userId } = await join("operator");
    const session = (await enrollTwoFactor(h, cookie)).cookie;
    const made = await api(h, session)
      .post("/api/auth/two-factor/generate-backup-codes", { password: GOOD_PASSWORD })
      .expect(200);
    // A refused attempt writes nothing.
    await api(h, session).post("/api/auth/two-factor/disable", { password: "not it" }).expect(400);
    await api(h, cookiesFrom(made, session))
      .post("/api/auth/two-factor/disable", { password: GOOD_PASSWORD })
      .expect(200);
    const actions = await actionsOf(userId);
    expect(actions.filter((a) => a.startsWith("user.")).slice(-3)).toEqual([
      "user.two_factor_enabled",
      "user.backup_codes_regenerated",
      "user.two_factor_disabled",
    ]);
  });

  it("S-10: Better Auth's own origin check is on, tests included", async () => {
    expect((await h.auth.$context).skipOriginCheck).toBe(false);
  });

  it("answers are never stored by a browser or a proxy", async () => {
    const me = await api(h, adminCookie).get("/api/v1/me").expect(200);
    expect(me.headers["cache-control"]).toBe("no-store");
    const session = await api(h, adminCookie).get("/api/auth/get-session").expect(200);
    expect(session.headers["cache-control"]).toBe("no-store");
  });
});
