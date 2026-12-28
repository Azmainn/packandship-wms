import { schema as s } from "@pns/db";
import { testBaseUrl } from "@pns/db/testing";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BackgroundWork } from "../common/background";
import {
  acceptLink,
  api,
  enrollTwoFactor,
  GOOD_PASSWORD,
  type Harness,
  invitePerson,
  lastLink,
  makeAdmin,
  makeOrg,
  nextTotpCode,
  signIn,
  startHarness,
  tokenFromLink,
} from "../testing/harness";

// Integration (spec 0006): business changes and security events write audit rows.
const baseUrl = testBaseUrl();

describe.skipIf(!baseUrl && !process.env.CI)("audit log (spec 0006)", () => {
  let h: Harness;
  let o: Awaited<ReturnType<typeof makeOrg>>;
  let admin: string;
  let adminId: string;
  let n = 0;
  const email = (label: string) => `${label}${++n}@audit.test`;

  const rows = (where?: { action?: string; targetId?: string }) =>
    h.owner.transaction((tx) =>
      tx
        .select()
        .from(s.auditLog)
        .where(
          and(
            eq(s.auditLog.orgId, o.org.id),
            where?.action ? eq(s.auditLog.action, where.action) : undefined,
            where?.targetId ? eq(s.auditLog.targetId, where.targetId) : undefined,
          ),
        )
        .orderBy(asc(s.auditLog.occurredAt)),
    );

  /** A failed sign in is written after the answer (spec 0004 AC-10), so wait for its rows. */
  const failures = async (targetId: string, n: number) => {
    const read = () => rows({ action: "auth.sign_in_failed", targetId });
    await expect.poll(async () => (await read()).length).toBe(n);
    return read();
  };

  /** No row anywhere in the log holds an email (AC-3). */
  const noEmailInLog = async () => {
    const { rows: hits } = await h.owner.transaction((tx) =>
      tx.execute(sql`select id from audit_log where row_to_json(audit_log)::text like '%@%'`),
    );
    expect(hits).toEqual([]);
  };

  const invite = async (person: Parameters<typeof invitePerson>[2]) => {
    const { email: e, ...rest } = await invitePerson(h, admin, {
      ...person,
      email: person.email ?? email("u"),
    });
    return { e, ...rest };
  };

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    o = await makeOrg(h, "audit");
    ({ cookie: admin, userId: adminId } = await makeAdmin(h, o.org.id, "admin@audit.test"));
  }, 120_000);

  afterAll(async () => {
    await h?.close();
  });

  it("AC-4: the first admin's invite and accept are written by the system", async () => {
    const created = await rows({ action: "invite.created" });
    expect(created[0]).toMatchObject({ actorKind: "system", actorUserId: null });
    const accepted = await rows({ action: "invite.accepted", targetId: adminId });
    expect(accepted).toHaveLength(1);
    expect(accepted[0]).toMatchObject({
      actorKind: "system",
      targetType: "user",
      details: { role: "admin" },
    });
    const enabled = await rows({ action: "user.two_factor_enabled", targetId: adminId });
    expect(enabled).toHaveLength(1);
    expect(enabled[0]).toMatchObject({ actorKind: "user", actorUserId: adminId });
  });

  it("AC-4: invite created, accepted and scopes granted: one row each, ids and no names", async () => {
    const { body } = await invite({ role: "client_viewer", clientIds: [o.c1.id, o.c2.id] });
    const [inv] = await h.owner.transaction((tx) =>
      tx.select().from(s.invites).where(eq(s.invites.userId, body.userId)),
    );
    const created = await rows({ action: "invite.created", targetId: inv!.id });
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      actorKind: "user",
      actorUserId: adminId,
      targetType: "invite",
      details: { role: "client_viewer", clientCount: 2, warehouseCount: 0 },
    });
    const scopes = await rows({ action: "user.scopes_changed", targetId: body.userId });
    expect(scopes).toHaveLength(1);
    expect(scopes[0]).toMatchObject({
      actorKind: "system",
      changedFields: ["user_scopes"],
      details: { clientCount: 2, warehouseCount: 0, warehousesAdded: [] },
    });
    // Spec 0024 AC-9: which clients, by id.
    const { clientsAdded } = scopes[0]!.details as { clientsAdded: string[] };
    expect([...clientsAdded].sort()).toEqual([o.c1.id, o.c2.id].sort());
    expect(await rows({ action: "invite.accepted", targetId: body.userId })).toHaveLength(1);
    await noEmailInLog();
  });

  it("AC-4: resend and revoke are written against the invite the admin acted on", async () => {
    const e = email("open");
    await api(h, admin)
      .post("/api/v1/invites", { name: "P", email: e, role: "finance" })
      .expect(201);
    const list = await api(h, admin).get("/api/v1/invites").expect(200);
    const id = (list.body.items as { id: string; email: string }[]).find((i) => i.email === e)!.id;
    await api(h, admin).post(`/api/v1/invites/${id}/resend`).expect(200);
    expect(await rows({ action: "invite.resent", targetId: id })).toHaveLength(1);
    const again = await api(h, admin).get("/api/v1/invites").expect(200);
    const newId = (again.body.items as { id: string; email: string; status: string }[]).find(
      (i) => i.email === e && i.status === "sent",
    )!.id;
    await api(h, admin).post(`/api/v1/invites/${newId}/revoke`).expect(200);
    const revoked = await rows({ action: "invite.revoked", targetId: newId });
    expect(revoked).toHaveLength(1);
    expect(revoked[0]).toMatchObject({ actorUserId: adminId, details: {} });
  });

  it("AC-5: sign in, a failed password and a failed code; nothing for an unknown email", async () => {
    const { e, body, cookie } = await invite({ role: "operator", warehouseIds: [o.w1.id] });
    const { totpURI } = await enrollTwoFactor(h, cookie);
    const before = (await rows()).length;

    expect((await signIn(h, e, "wrong password here")).res.status).toBe(401);
    const failed = await failures(body.userId, 1);
    expect(failed[0]).toMatchObject({
      actorKind: "system",
      details: { reason: "password", locked: false },
    });

    const { cookie: pending } = await signIn(h, e);
    await api(h, pending).post("/api/auth/two-factor/verify-totp", { code: "000000" }).expect(401);
    const codeFail = (await failures(body.userId, 2)).at(-1);
    expect(codeFail?.details).toEqual({ reason: "code", locked: false });

    const { cookie: again } = await signIn(h, e);
    await api(h, again)
      .post("/api/auth/two-factor/verify-totp", { code: nextTotpCode(totpURI) })
      .expect(200);
    const ok = await rows({ action: "auth.sign_in", targetId: body.userId });
    expect(ok).toHaveLength(1);
    expect(ok[0]).toMatchObject({ actorKind: "user", actorUserId: body.userId });

    const count = (await rows()).length;
    expect(count - before).toBe(3);
    expect((await signIn(h, email("nobody"), "wrong password here")).res.status).toBe(401);
    expect((await rows()).length).toBe(count); // unknown email: no row
    await noEmailInLog();
  });

  it("a failed audit write changes no answer", async () => {
    const { e, cookie, body } = await invite({ role: "client_viewer", clientIds: [o.c1.id] });
    const deny = () => api(h, cookie).get("/api/v1/audit");
    const tell = (sqlText: string) => h.owner.transaction((tx) => tx.execute(sql.raw(sqlText)));
    await tell("revoke insert on audit_log from pns_app");
    try {
      expect((await deny()).status).toBe(403);
      expect((await signIn(h, e)).res.status).toBe(200);
      expect((await signIn(h, e, "wrong password here")).res.status).toBe(401);
      await h.app.get(BackgroundWork).finish(); // the failed sign in is recorded after its answer
    } finally {
      await tell("grant insert on audit_log to pns_app");
    }
    expect(await rows({ action: "auth.sign_in", targetId: body.userId })).toEqual([]);
    expect(await rows({ action: "auth.sign_in_failed", targetId: body.userId })).toEqual([]);
  });

  it("AC-5: the failure that locks the email says so", async () => {
    const { e, body } = await invite({ role: "operator", warehouseIds: [o.w1.id] });
    for (let i = 0; i < 5; i++) await signIn(h, e, "wrong password here");
    const failed = await failures(body.userId, 5);
    expect(failed.map((r) => (r.details as { locked: boolean }).locked)).toEqual([
      false,
      false,
      false,
      false,
      true,
    ]);
  });

  it("AC-5: repeats of one refusal within a minute write one row", async () => {
    const { body, cookie } = await invite({ role: "operator", warehouseIds: [o.w1.id] });
    for (let i = 0; i < 3; i++) await api(h, cookie).get("/api/v1/invites/options").expect(403);
    const denied = (await rows({ action: "authz.denied" })).filter(
      (r) => r.actorUserId === body.userId,
    );
    expect(denied).toHaveLength(1);
  });

  it("AC-4: a signed in user checking a code is not a sign in", async () => {
    const { body, cookie } = await invite({ role: "operator", warehouseIds: [o.w1.id] });
    const enrolled = await enrollTwoFactor(h, cookie);
    const before = await rows({ targetId: body.userId });
    await api(h, enrolled.cookie)
      .post("/api/auth/two-factor/verify-totp", { code: nextTotpCode(enrolled.totpURI) })
      .catch(() => undefined);
    const after = await rows({ targetId: body.userId });
    expect(after.map((r) => r.action)).toEqual(before.map((r) => r.action));
    expect(after.filter((r) => r.action === "user.two_factor_enabled")).toHaveLength(1);
  });

  it("AC-5: a sign in without two factor writes auth.sign_in", async () => {
    const { e, body } = await invite({ role: "operator", warehouseIds: [o.w1.id] });
    expect((await signIn(h, e)).res.status).toBe(200);
    expect(await rows({ action: "auth.sign_in", targetId: body.userId })).toHaveLength(1);
  });

  it("AC-4: password change, reset and two factor reset", async () => {
    const { e, body, cookie } = await invite({ role: "operator", warehouseIds: [o.w1.id] });
    await api(h, cookie)
      .post("/api/auth/change-password", {
        currentPassword: GOOD_PASSWORD,
        newPassword: "a fresh long passphrase 44",
      })
      .expect(200);
    const changed = await rows({ action: "user.password_changed", targetId: body.userId });
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({ actorKind: "user", actorUserId: body.userId });

    await api(h).post("/api/auth/request-password-reset", { email: e }).expect(200);
    await new Promise((r) => setTimeout(r, 300)); // the email is sent after the answer
    await api(h)
      .post("/api/auth/reset-password", {
        token: tokenFromLink(lastLink(h, e)),
        newPassword: "the second long passphrase",
      })
      .expect(200);
    const reset = await rows({ action: "user.password_reset", targetId: body.userId });
    expect(reset).toHaveLength(1);
    expect(reset[0]).toMatchObject({ actorKind: "system" });

    await api(h, admin).post(`/api/v1/users/${body.userId}/two-factor/reset`).expect(200);
    const tf = await rows({ action: "user.two_factor_reset", targetId: body.userId });
    expect(tf).toHaveLength(1);
    expect(tf[0]).toMatchObject({ actorUserId: adminId });
    await noEmailInLog();
  });

  it("AC-5: a refused request writes authz.denied with the route pattern, not ids", async () => {
    const { body, cookie } = await invite({ role: "operator", warehouseIds: [o.w1.id] });
    await api(h, cookie).get("/api/v1/audit").expect(403);
    await api(h, cookie).post(`/api/v1/users/${adminId}/two-factor/reset`).expect(403);
    const denied = (await rows({ action: "authz.denied" })).filter(
      (r) => r.actorUserId === body.userId,
    );
    expect(denied.map((r) => r.details)).toEqual([
      { action: "audit.read", route: "GET /api/v1/audit" },
      { action: "users.reset_two_factor", route: "POST /api/v1/users/:id/two-factor/reset" },
    ]);
    expect(denied.every((r) => r.targetType === null && r.targetId === null)).toBe(true);
  });

  // AC-1 (no UPDATE or DELETE for the app login) is proven in packages/db audit.test.ts.

  describe("AC-6: GET /api/v1/audit", () => {
    it("only admins read it", async () => {
      for (const role of ["finance", "supervisor", "operator", "client_admin", "client_viewer"]) {
        const scopes =
          role === "supervisor" || role === "operator"
            ? { warehouseIds: [o.w1.id] }
            : role.startsWith("client")
              ? { clientIds: [o.c1.id] }
              : {};
        const { cookie, body } = await invite({ role, ...scopes });
        const c = body.mfaSetupRequired ? (await enrollTwoFactor(h, cookie)).cookie : cookie;
        const res = await api(h, c).get("/api/v1/audit");
        expect([role, res.status]).toEqual([role, 403]);
      }
      const ok = await api(h, admin).get("/api/v1/audit").expect(200);
      expect(ok.body.items.length).toBeGreaterThan(0);
    }, 60_000);

    it("pages newest first with a cursor, no repeats and no gaps", async () => {
      const all = await rows();
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const q: string = cursor ? `?limit=7&cursor=${cursor}` : "?limit=7";
        const res = await api(h, admin).get(`/api/v1/audit${q}`).expect(200);
        seen.push(...(res.body.items as { id: string }[]).map((i) => i.id));
        cursor = res.body.nextCursor as string | null;
      } while (cursor);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen.length).toBeGreaterThanOrEqual(all.length);
      const res = await api(h, admin).get("/api/v1/audit?limit=2").expect(200);
      const [a, b] = res.body.items as { occurredAt: string }[];
      expect(a!.occurredAt >= b!.occurredAt).toBe(true);
    });

    it("filters by action, target, actor and time", async () => {
      const byAction = await api(h, admin).get("/api/v1/audit?action=invite.revoked").expect(200);
      expect(byAction.body.items.length).toBeGreaterThan(0);
      expect(
        (byAction.body.items as { action: string }[]).every((i) => i.action === "invite.revoked"),
      ).toBe(true);
      const byTarget = await api(h, admin)
        .get(`/api/v1/audit?targetType=user&targetId=${adminId}`)
        .expect(200);
      expect(
        (byTarget.body.items as { targetId: string }[]).every((i) => i.targetId === adminId),
      ).toBe(true);
      const byActor = await api(h, admin).get(`/api/v1/audit?actorUserId=${adminId}`).expect(200);
      expect(
        (byActor.body.items as { actorUserId: string }[]).every((i) => i.actorUserId === adminId),
      ).toBe(true);
      const future = new Date(Date.now() + 3_600_000).toISOString();
      const none = await api(h, admin).get(`/api/v1/audit?from=${future}`).expect(200);
      expect(none.body.items).toEqual([]);
      const past = await api(h, admin).get(`/api/v1/audit?to=2000-01-01T00:00:00Z`).expect(200);
      expect(past.body.items).toEqual([]);
    });

    it("refuses a bad cursor, an unknown action and a limit over 100", async () => {
      for (const q of ["cursor=nope", "action=not.real", "limit=101", "targetId=123"]) {
        const res = await api(h, admin).get(`/api/v1/audit?${q}`);
        expect([q, res.status]).toEqual([q, 422]);
      }
    });

    it("shows only the caller's org", async () => {
      const other = await makeOrg(h, "audit-other");
      const link = await h.invites.issueFirstAdmin(other.org.id, "admin@other.test", "Other");
      await acceptLink(h, link);
      const res = await api(h, admin).get("/api/v1/audit?limit=100").expect(200);
      const ids = (res.body.items as { id: string }[]).map((i) => i.id);
      const theirs = await h.owner.transaction((tx) =>
        tx.select({ id: s.auditLog.id }).from(s.auditLog).where(eq(s.auditLog.orgId, other.org.id)),
      );
      expect(theirs.length).toBeGreaterThan(0);
      expect(ids.some((id) => theirs.some((t) => t.id === id))).toBe(false);
    });
  });
});
