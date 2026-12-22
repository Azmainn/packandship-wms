import { schema as s } from "@pns/db";
import { testBaseUrl } from "@pns/db/testing";
import { and, eq, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  acceptLink,
  api,
  cookiesFrom,
  enrollTwoFactor,
  GOOD_PASSWORD,
  type Harness,
  lastLink,
  makeOrg,
  signIn,
  startHarness,
  nextTotpCode,
} from "../testing/harness";

// Integration (spec 0004): the real API, Better Auth and Postgres as pns_app.
const baseUrl = testBaseUrl();

describe.skipIf(!baseUrl && !process.env.CI)("authentication and two factor (spec 0004)", () => {
  let h: Harness;
  let o: Awaited<ReturnType<typeof makeOrg>>;
  let admin: { email: string; cookie: string; totpURI: string; backupCodes: string[] };

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    o = await makeOrg(h, "auth");
    const email = "first.admin@example.com";
    const link = await h.invites.issueFirstAdmin(o.org.id, email, "First Admin");
    const { cookie, body } = await acceptLink(h, link);
    expect(body.mfaSetupRequired).toBe(true);
    const enrolled = await enrollTwoFactor(h, cookie);
    admin = { email, ...enrolled };
  }, 60_000);

  afterAll(async () => {
    await h?.close();
  });

  /** Admin invites someone over HTTP; returns their accepted session cookie. */
  async function invite(
    body: {
      email: string;
      name?: string;
      role: string;
      clientIds?: string[];
      warehouseIds?: string[];
    },
    asCookie = admin.cookie,
  ) {
    await api(h, asCookie)
      .post("/api/v1/invites", { name: body.email.split("@")[0], ...body })
      .expect(201);
    return acceptLink(h, lastLink(h, body.email));
  }

  describe("AC-1, AC-3: invite, accept, sign in and out", () => {
    it("an invited operator sets a password, signs in, signs out; the old cookie is refused", async () => {
      const { cookie } = await invite({
        email: "op1@example.com",
        role: "operator",
        warehouseIds: [o.w1.id],
      });
      const me = await api(h, cookie).get("/api/v1/me").expect(200);
      expect(me.body).toMatchObject({
        email: "op1@example.com",
        role: "operator",
        orgId: o.org.id,
        clientIds: [o.c1.id],
        mfa: { required: false, enabled: false },
      });

      const { res, cookie: fresh } = await signIn(h, "op1@example.com");
      expect(res.status).toBe(200);
      await api(h, fresh).get("/api/v1/me").expect(200);
      await api(h, fresh).post("/api/auth/sign-out").expect(200);
      const after = await api(h, fresh).get("/api/v1/me").expect(401);
      expect(after.body.code).toBe("SESSION_EXPIRED");
      // The accept session is separate and still valid.
      await api(h, cookie).get("/api/v1/me").expect(200);
    });

    it("no cookie is UNAUTHENTICATED", async () => {
      const res = await api(h).get("/api/v1/me").expect(401);
      expect(res.body).toEqual({ code: "UNAUTHENTICATED", message: "Sign in to continue" });
    });

    it("a link works once; reuse, revoke and expiry give INVITE_INVALID", async () => {
      await api(h, admin.cookie)
        .post("/api/v1/invites", { email: "once@example.com", name: "Once", role: "finance" })
        .expect(201);
      const link = lastLink(h, "once@example.com");
      await acceptLink(h, link);
      const again = await api(h)
        .post("/api/v1/invites/accept", { token: link.split("#t=")[1], password: GOOD_PASSWORD })
        .expect(410);
      expect(again.body.code).toBe("INVITE_INVALID");

      // Expired: move the clock back on the row.
      await api(h, admin.cookie)
        .post("/api/v1/invites", { email: "late@example.com", name: "Late", role: "finance" })
        .expect(201);
      const late = lastLink(h, "late@example.com");
      await h.owner.transaction((tx) =>
        tx.execute(sql`update invites set expires_at = now() - interval '1 minute'
                        where user_id = (select id from users where email = 'late@example.com')`),
      );
      await api(h)
        .post("/api/v1/invites/preview", { token: late.split("#t=")[1] })
        .expect(410);
    });

    it("two accepts of the same link at once: exactly one wins", async () => {
      await api(h, admin.cookie)
        .post("/api/v1/invites", { email: "race@example.com", name: "Race", role: "finance" })
        .expect(201);
      const token = lastLink(h, "race@example.com").split("#t=")[1];
      const results = await Promise.all(
        [0, 1, 2].map(() =>
          api(h).post("/api/v1/invites/accept", { token, password: GOOD_PASSWORD }),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 410, 410]);
      const rows = await h.owner.transaction((tx) =>
        tx
          .select({ id: s.authAccount.id })
          .from(s.authAccount)
          .innerJoin(s.users, eq(s.users.id, s.authAccount.userId))
          .where(eq(s.users.email, "race@example.com")),
      );
      expect(rows).toHaveLength(1);
    });

    it("two invites for one new email at once: both answer sent, one user (spec 0009 AC-16)", async () => {
      for (let i = 0; i < 5; i++) {
        const e = `twin${i}@example.com`;
        const results = await Promise.all(
          [0, 1].map((n) =>
            api(h, admin.cookie).post("/api/v1/invites", {
              email: e,
              name: `Twin ${n}`,
              role: "finance",
            }),
          ),
        );
        expect(results.map((r) => [r.status, r.body as unknown])).toEqual([
          [201, { status: "sent" }],
          [201, { status: "sent" }],
        ]);
        const [people, open] = await h.owner.transaction(async (tx) => {
          const u = await tx.select({ id: s.users.id }).from(s.users).where(eq(s.users.email, e));
          const a = await tx
            .select({ id: s.authUser.id })
            .from(s.authUser)
            .where(eq(s.authUser.email, e));
          const inv = await tx
            .select({ id: s.invites.id })
            .from(s.invites)
            .where(
              and(
                eq(s.invites.userId, u[0]!.id),
                isNull(s.invites.acceptedAt),
                isNull(s.invites.revokedAt),
              ),
            );
          return [{ users: u.length, authUsers: a.length, same: a[0]?.id === u[0]?.id }, inv];
        });
        expect(people).toEqual({ users: 1, authUsers: 1, same: true });
        expect(open).toHaveLength(1);
      }
    });

    it("an accept and a revoke at once: a refused accept leaves no password (spec 0009 AC-16)", async () => {
      for (let i = 0; i < 5; i++) {
        const e = `revoke-race${i}@example.com`;
        await api(h, admin.cookie)
          .post("/api/v1/invites", { email: e, name: "Revoke Race", role: "finance" })
          .expect(201);
        const token = lastLink(h, e).split("#t=")[1];
        const [inv] = await h.owner.transaction((tx) =>
          tx
            .select({ id: s.invites.id, userId: s.invites.userId })
            .from(s.invites)
            .innerJoin(s.users, eq(s.users.id, s.invites.userId))
            .where(and(eq(s.users.email, e), isNull(s.invites.revokedAt))),
        );
        const [accept] = await Promise.all([
          api(h).post("/api/v1/invites/accept", { token, password: GOOD_PASSWORD }),
          api(h, admin.cookie).post(`/api/v1/invites/${inv!.id}/revoke`, {}),
        ]);
        const credentials = await h.owner.transaction((tx) =>
          tx
            .select({ id: s.authAccount.id })
            .from(s.authAccount)
            .where(
              and(
                eq(s.authAccount.userId, inv!.userId),
                eq(s.authAccount.providerId, "credential"),
              ),
            ),
        );
        // Whichever won, the password exists exactly when the accept succeeded.
        expect([accept.status, credentials.length]).toEqual(
          accept.status === 200 ? [200, 1] : [410, 0],
        );
      }
    });

    it("a credential reset from a client scope is refused as not found, and changes nothing", async () => {
      const e = "scoped-reset@example.com";
      await api(h, admin.cookie)
        .post("/api/v1/invites", {
          email: e,
          name: "Scoped",
          role: "client_viewer",
          clientIds: [o.c1.id],
        })
        .expect(201);
      await acceptLink(h, lastLink(h, e));
      const [u] = await h.owner.transaction((tx) =>
        tx.select({ id: s.users.id }).from(s.users).where(eq(s.users.email, e)),
      );
      // Only an admin (all clients) reaches the reset over HTTP; the function's own
      // refusal (PA001) must still answer 404, never a 500.
      const refused = await h.invites
        .resetTwoFactor(
          { userId: null, scope: { orgId: o.org.id, clientIds: [o.c1.id], userId: null } },
          u!.id,
        )
        .then(
          () => null,
          (e: { getStatus(): number; getResponse(): unknown }) => [e.getStatus(), e.getResponse()],
        );
      expect(refused).toEqual([404, { code: "NOT_FOUND", message: "User not found" }]);
      const left = await h.owner.transaction((tx) =>
        tx
          .select({ id: s.authAccount.id })
          .from(s.authAccount)
          .where(and(eq(s.authAccount.userId, u!.id), eq(s.authAccount.providerId, "credential"))),
      );
      expect(left).toHaveLength(1);
    });

    it("an accept and a replacing invite at once never leave the user changed after joining", async () => {
      for (let i = 0; i < 5; i++) {
        const e = `swap${i}@example.com`;
        await api(h, admin.cookie)
          .post("/api/v1/invites", { email: e, name: "Swap", role: "finance" })
          .expect(201);
        const token = lastLink(h, e).split("#t=")[1];
        const [accept, replace] = await Promise.all([
          api(h).post("/api/v1/invites/accept", { token, password: GOOD_PASSWORD }),
          api(h, admin.cookie).post("/api/v1/invites", {
            email: e,
            name: "Swapped",
            role: "admin",
          }),
        ]);
        expect(replace.status).toBe(201); // the same answer either way
        const [u] = await h.owner.transaction((tx) =>
          tx.select().from(s.users).where(eq(s.users.email, e)),
        );
        if (accept.status === 200) {
          // The accept won: the replacement must not touch the now active user.
          expect(u).toMatchObject({ status: "active", role: "finance", name: "Swap" });
        } else {
          // The replacement won: the old link is dead and the user is still invited.
          expect(accept.status).toBe(410);
          expect(u).toMatchObject({ status: "invited", role: "admin", name: "Swapped" });
        }
        const open = await h.owner.transaction((tx) =>
          tx
            .select({ id: s.invites.id })
            .from(s.invites)
            .where(
              and(
                eq(s.invites.userId, u!.id),
                isNull(s.invites.acceptedAt),
                isNull(s.invites.revokedAt),
              ),
            ),
        );
        expect(open).toHaveLength(accept.status === 200 ? 0 : 1);
      }
    });

    it("preview shows the email and org, and sends no referrer", async () => {
      await api(h, admin.cookie)
        .post("/api/v1/invites", { email: "peek@example.com", name: "Peek", role: "finance" })
        .expect(201);
      const res = await api(h)
        .post("/api/v1/invites/preview", { token: lastLink(h, "peek@example.com").split("#t=")[1] })
        .expect(200);
      expect(res.body).toEqual({ email: "peek@example.com", orgName: o.org.name, kind: "invite" });
      expect(res.headers["referrer-policy"]).toBe("no-referrer");
    });
  });

  describe("AC-4, AC-5: two factor", () => {
    it("the admin's next sign in asks for a code, and the code completes it", async () => {
      const { res, cookie } = await signIn(h, admin.email);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ twoFactorRedirect: true });
      // No session yet: only the pending two factor cookie.
      await api(h, cookie).get("/api/v1/me").expect(401);
      const code = nextTotpCode(admin.totpURI);
      const done = await api(h, cookie)
        .post("/api/auth/two-factor/verify-totp", { code })
        .expect(200);
      const session = cookiesFrom(done, cookie);
      await api(h, session).get("/api/v1/users").expect(200);
    });

    it("a finance user without two factor reaches only /me", async () => {
      const { cookie } = await invite({ email: "fin@example.com", role: "finance" });
      await api(h, cookie).get("/api/v1/me").expect(200);
      const blocked = await api(h, cookie).get("/api/v1/invites").expect(403);
      expect(blocked.body.code).toBe("MFA_ENROLLMENT_REQUIRED");
    });
  });
});
