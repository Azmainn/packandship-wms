import { Logger } from "@nestjs/common";
import { schema as s } from "@pns/db";
import { testBaseUrl } from "@pns/db/testing";
import type { BlockingInvites } from "@pns/shared";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BackgroundWork } from "../common/background";
import { NOTHING_CREATED_MS } from "./invite-sender";
import {
  acceptLink,
  api,
  enrollTwoFactor,
  type Harness,
  invitePerson,
  lastLink,
  makeAdmin,
  makeOrg,
  startHarness,
} from "../testing/harness";

// Integration (spec 0010): client A invites someone client B already invited. A must
// learn nothing; the admin sees it.
const baseUrl = testBaseUrl();

describe.skipIf(!baseUrl && !process.env.CI)("blocked invites (spec 0010)", () => {
  let h: Harness;
  let o: Awaited<ReturnType<typeof makeOrg>>;
  let c3: string;
  let admin: string;
  let otherOrgAdmin: string;
  /** Client admin of c1 and c3: the one who gets blocked. */
  let blocked: string;
  let blockedId: string;
  /** Client admin of c2: the one whose invite is open. */
  let holder: string;
  let n = 0;

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    o = await makeOrg(h, "blocked");
    c3 = await h.owner.transaction(async (tx) => {
      const [c] = await tx
        .insert(s.clients)
        .values({ orgId: o.org.id, warehouseId: o.w1.id, code: "C3", name: "C3" })
        .returning();
      return c!.id;
    });
    ({ cookie: admin } = await makeAdmin(h, o.org.id, "admin@blocked.test"));
    const other = await makeOrg(h, "blocked-other");
    ({ cookie: otherOrgAdmin } = await makeAdmin(h, other.org.id, "admin@blocked-other.test"));
    const a = await invitePerson(h, admin, { role: "client_admin", clientIds: [o.c1.id, c3] });
    blocked = (await enrollTwoFactor(h, a.cookie)).cookie;
    blockedId = a.body.userId;
    const b = await invitePerson(h, admin, { role: "client_admin", clientIds: [o.c2.id] });
    holder = (await enrollTwoFactor(h, b.cookie)).cookie;
  }, 120_000);

  afterEach(() => void vi.restoreAllMocks());
  afterAll(async () => {
    await h?.close();
  });

  const invite = (cookie: string, email: string, clientIds: string[], role = "client_viewer") =>
    api(h, cookie).post("/api/v1/invites", { email, name: "Sam", role, clientIds });
  const settled = () => h.app.get(BackgroundWork).finish();
  const userOf = async (email: string) => {
    const [u] = await h.owner.transaction((tx) =>
      tx.select().from(s.users).where(eq(s.users.email, email)),
    );
    return u!;
  };
  const invitesOf = (userId: string) =>
    h.owner.transaction((tx) => tx.select().from(s.invites).where(eq(s.invites.userId, userId)));
  const rowsFor = (userId: string) =>
    h.owner.transaction((tx) =>
      tx
        .select()
        .from(s.auditLog)
        .where(and(eq(s.auditLog.action, "invite.blocked"), eq(s.auditLog.targetId, userId))),
    );
  const notice = async (email: string, cookie = admin) => {
    const res = await api(h, cookie).get("/api/v1/invites/blocking").expect(200);
    return (res.body as BlockingInvites).items.find((i) => i.email === email);
  };
  /** An email with an open invite of c2, and its user id. */
  const held = async () => {
    const email = `sam-${++n}@blocked.test`;
    await invite(holder, email, [o.c2.id]).expect(201);
    return { email, userId: (await userOf(email)).id };
  };

  it("AC-1: answers as usual, changes nothing, and records each client the try named", async () => {
    const { email, userId } = await held();
    const before = { user: await userOf(email), invites: await invitesOf(userId) };
    const mails = h.mailer.sent.length;
    // C1 named twice is still one try.
    const res = await invite(blocked, email, [o.c1.id, o.c1.id, c3], "client_admin");
    expect([res.status, res.body]).toEqual([201, { status: "sent" }]);
    await settled();
    expect(h.mailer.sent.length).toBe(mails);
    expect({ user: await userOf(email), invites: await invitesOf(userId) }).toEqual(before);
    const rows = await rowsFor(userId);
    expect(rows.map((r) => r.clientId).sort()).toEqual([o.c1.id, c3].sort());
    for (const r of rows) {
      expect(r).toMatchObject({
        orgId: o.org.id,
        actorUserId: blockedId,
        targetType: "user",
        details: { role: "client_admin" },
      });
      expect(JSON.stringify(r)).not.toMatch(/blocked\.test|Sam/);
    }
  });

  it("AC-2: the answer never waits for the record, and a failed one is only logged", async () => {
    const { email, userId } = await held();
    // Every audit write now waits for this transaction; the answer must not.
    await h.owner.transaction(async (tx) => {
      await tx.execute(sql`lock table audit_log in share mode`);
      await invite(blocked, email, [o.c1.id]).expect(201);
    });
    await settled();
    expect(await rowsFor(userId)).toHaveLength(1);

    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    await h.owner.transaction(async (tx) => {
      await tx.execute(sql`create function refuse_blocked() returns trigger language plpgsql as
        $$ begin if new.action = 'invite.blocked' then raise 'no'; end if; return new; end $$`);
      await tx.execute(sql`create trigger refuse_blocked before insert on audit_log
        for each row execute function refuse_blocked()`);
    });
    try {
      const res = await invite(blocked, email, [o.c1.id]);
      expect([res.status, res.body]).toEqual([201, { status: "sent" }]);
      await settled();
    } finally {
      await h.owner.transaction((tx) =>
        tx.execute(sql`drop trigger refuse_blocked on audit_log; drop function refuse_blocked()`),
      );
    }
    const lines = error.mock.calls.map((c) => c[0] as { event?: string });
    const failed = lines.filter((l) => l.event === "audit.write_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ action: "invite.blocked", code: "P0001" });
    expect(JSON.stringify(failed)).not.toContain(email);
    expect(await rowsFor(userId)).toHaveLength(1);
  });

  it("AC-3, AC-5, AC-7: the admin sees who holds the email and who tried, how often and when", async () => {
    const { email, userId } = await held();
    for (let i = 0; i < 5; i++) await invite(blocked, email, [o.c1.id]).expect(201);
    // The limit of 5 mails an hour per address and client stops the sixth before it is a try.
    await invite(blocked, email, [o.c1.id]).expect(429);
    await settled();
    expect(await rowsFor(userId)).toHaveLength(5);

    const [open] = await invitesOf(userId);
    const item = await notice(email);
    const actor = await h.owner.transaction((tx) =>
      tx.select().from(s.users).where(eq(s.users.id, blockedId)),
    );
    expect(item).toEqual({
      id: open!.id,
      email,
      name: "Sam",
      role: "client_viewer",
      status: "sent",
      clients: [{ id: o.c2.id, name: "C2" }],
      attempts: [
        {
          clientId: o.c1.id,
          clientName: "C1",
          count: 5,
          lastAt: expect.any(String) as string,
          lastRole: "client_viewer",
          lastBy: { name: actor[0]!.name, email: actor[0]!.email },
        },
      ],
    });
    // A second client that tries later comes first, with its own count.
    await invite(blocked, email, [c3], "client_admin").expect(201);
    await settled();
    const again = (await notice(email))!.attempts;
    expect(again.map((a) => [a.clientName, a.count, a.lastRole])).toEqual([
      ["C3", 1, "client_admin"],
      ["C1", 5, "client_viewer"],
    ]);
    expect(await notice(email, otherOrgAdmin)).toBeUndefined();
  });

  it("AC-5: the newest try comes first, and past 50 the answer says so", async () => {
    const { email, userId } = await held();
    await invite(blocked, email, [o.c1.id]).expect(201);
    await settled();
    // 50 more, older, written straight into the tables.
    await h.owner.transaction(async (tx) => {
      for (let i = 0; i < 50; i++) {
        const [u] = await tx
          .insert(s.users)
          .values({
            orgId: o.org.id,
            email: `many-${i}@blocked.test`,
            name: "Many",
            role: "client_viewer",
            status: "invited",
          })
          .returning();
        await tx.insert(s.invites).values({
          orgId: o.org.id,
          kind: "invite",
          userId: u!.id,
          clientIds: [o.c2.id],
          tokenHash: `many-${i}`,
          expiresAt: new Date(Date.now() + 60_000),
        });
        await tx.insert(s.auditLog).values({
          orgId: o.org.id,
          clientId: o.c1.id,
          actorKind: "user",
          actorUserId: blockedId,
          action: "invite.blocked",
          targetType: "user",
          targetId: u!.id,
          details: { role: "client_viewer" },
          occurredAt: new Date(Date.now() - 86_400_000 - i * 1000),
        });
      }
    });
    const res = await api(h, admin).get("/api/v1/invites/blocking").expect(200);
    const body = res.body as BlockingInvites;
    expect(body.truncated).toBe(true);
    expect(body.items).toHaveLength(50);
    expect(body.items[0]!.email).toBe(email);
    const times = body.items.map((i) => Date.parse(i.attempts[0]!.lastAt));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    // Out of the way of the other tests.
    await h.owner.transaction((tx) =>
      tx
        .update(s.invites)
        .set({ revokedAt: new Date() })
        .where(sql`${s.invites.tokenHash} like 'many-%'`),
    );
    expect((await invitesOf(userId))[0]!.revokedAt).toBeNull();
    const after = await api(h, admin).get("/api/v1/invites/blocking").expect(200);
    expect((after.body as BlockingInvites).truncated).toBe(false);
  });

  it("AC-6: it stays after a resend and when expired, and ends on accept or revoke", async () => {
    const { email, userId } = await held();
    await invite(blocked, email, [o.c1.id]).expect(201);
    await settled();
    const first = (await notice(email))!;
    await api(h, holder).post(`/api/v1/invites/${first.id}/resend`).expect(200);
    const second = (await notice(email))!;
    expect(second.id).not.toBe(first.id);
    expect(second.attempts).toEqual(first.attempts);

    const expire = (at: Date) =>
      h.owner.transaction((tx) =>
        tx.update(s.invites).set({ expiresAt: at }).where(eq(s.invites.id, second.id)),
      );
    await expire(new Date(Date.now() - 1000));
    expect((await notice(email))!.status).toBe("expired");
    await expire(new Date(Date.now() + 60_000));
    await acceptLink(h, lastLink(h, email));
    expect(await notice(email)).toBeUndefined();
    expect(await rowsFor(userId)).toHaveLength(1);

    const other = await held();
    await invite(blocked, other.email, [o.c1.id]).expect(201);
    await settled();
    const { id } = (await notice(other.email))!;
    await api(h, admin).post(`/api/v1/invites/${id}/revoke`).expect(200);
    expect(await notice(other.email)).toBeUndefined();
    // The email is free: the client that was blocked can now invite them for real.
    await invite(blocked, other.email, [o.c1.id]).expect(201);
    expect(h.mailer.lastTo(other.email)?.kind).toBe("invite");
  });

  it("AC-3, AC-5, AC-6: an admin is never blocked, and their invite ends the tries it covers", async () => {
    const { email, userId } = await held();
    await invite(blocked, email, [o.c1.id, c3]).expect(201);
    await settled();
    const link = lastLink(h, email);
    await invite(admin, email, [o.c1.id, o.c2.id]).expect(201);
    expect(lastLink(h, email)).not.toBe(link);
    await settled();
    expect(await rowsFor(userId)).toHaveLength(2); // none for the admin
    expect((await notice(email))!.attempts.map((a) => a.clientName)).toEqual(["C3"]);
    expect((await notice(email))!.clients.map((c) => c.name)).toEqual(["C1", "C2"]);
    await invite(admin, email, [o.c1.id, o.c2.id, c3]).expect(201);
    expect(await notice(email)).toBeUndefined();

    // Taken over as staff: that invite names no client, so there is nothing to show.
    const staff = await held();
    await invite(blocked, staff.email, [o.c1.id]).expect(201);
    await settled();
    await api(h, admin)
      .post("/api/v1/invites", { email: staff.email, name: "Sam", role: "finance" })
      .expect(201);
    expect(await notice(staff.email)).toBeUndefined();
  });

  it("AC-3: a resend that another client's invite blocks is recorded the same way", async () => {
    const email = `sam-${++n}@blocked.test`;
    await invite(blocked, email, [o.c1.id]).expect(201);
    const { id: userId } = await userOf(email);
    const [mine] = await invitesOf(userId);
    // An admin replaces the invite between the two steps of the resend: simulated by
    // reopening ours for the first step's read only.
    await invite(admin, email, [o.c2.id]).expect(201);
    const [theirs] = (await invitesOf(userId)).filter((i) => !i.revokedAt);
    const setRevoked = (id: string, revokedAt: Date | null) =>
      h.owner.transaction((tx) =>
        tx.update(s.invites).set({ revokedAt }).where(eq(s.invites.id, id)),
      );
    await setRevoked(theirs!.id, new Date());
    await setRevoked(mine!.id, null);
    const { InviteSender } = await import("./invite-sender.js");
    const sender = h.app.get(InviteSender);
    const send = sender.send.bind(sender);
    vi.spyOn(sender, "send").mockImplementationOnce(async (...args) => {
      await setRevoked(mine!.id, new Date());
      await setRevoked(theirs!.id, null);
      return send(...args);
    });
    const res = await api(h, blocked).post(`/api/v1/invites/${mine!.id}/resend`);
    expect([res.status, Object.keys(res.body as object)]).toEqual([200, ["status", "expiresAt"]]);
    await settled();
    expect((await rowsFor(userId)).map((r) => r.clientId)).toEqual([o.c1.id]);
  });

  it("AC-4: an email with an account gets its notice after the answer", async () => {
    const p = await invitePerson(h, admin, { role: "client_viewer", clientIds: [o.c2.id] });
    const [user] = await h.owner.transaction((tx) =>
      tx.select().from(s.users).where(eq(s.users.id, p.body.userId)),
    );
    const { email } = user!;
    let deliver!: () => void;
    const send = vi
      .spyOn(h.mailer, "send")
      .mockImplementationOnce(() => new Promise<void>((done) => (deliver = done)));
    const res = await invite(blocked, email, [o.c1.id]);
    expect([res.status, res.body]).toEqual([201, { status: "sent" }]);
    expect(send).toHaveBeenCalledWith({ kind: "existing_account", to: email, name: user!.name });
    deliver();

    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    send.mockImplementationOnce(() => Promise.reject(new Error("down")));
    const failed = await invite(blocked, email, [o.c1.id]);
    expect([failed.status, failed.body]).toEqual([201, { status: "sent" }]);
    await settled();
    expect(warn).toHaveBeenCalledWith({ event: "invite.notice_failed" });
  });

  it("AC-4: an account and a blocked invite answer after the same time", async () => {
    const { email } = await held();
    const p = await invitePerson(h, admin, { role: "client_viewer", clientIds: [o.c2.id] });
    const timed = async (cookie: string, to: string) => {
      const start = performance.now();
      await invite(cookie, to, [o.c1.id]).expect(201);
      return performance.now() - start;
    };
    expect(await timed(blocked, email)).toBeGreaterThanOrEqual(NOTHING_CREATED_MS - 2);
    expect(await timed(blocked, p.email)).toBeGreaterThanOrEqual(NOTHING_CREATED_MS - 2);
  });

  it("AC-6: a client that tries again shows, though the open invite names it", async () => {
    const { email } = await held();
    // The admin follows the notice's advice. C1's admin still can't see that invite.
    await invite(admin, email, [o.c1.id, o.c2.id]).expect(201);
    expect(await notice(email)).toBeUndefined();
    await invite(blocked, email, [o.c1.id]).expect(201);
    await settled();
    const item = (await notice(email))!;
    expect(item.attempts.map((a) => [a.clientName, a.count])).toEqual([["C1", 1]]);
    // Resending it answers that try: the person has a fresh mail, for both clients.
    await api(h, admin).post(`/api/v1/invites/${item.id}/resend`).expect(200);
    expect(await notice(email)).toBeUndefined();
  });

  it("AC-6: a try made while the admin's invite is on its way counts as answered", async () => {
    const { email, userId } = await held();
    const send = h.mailer.send.bind(h.mailer);
    vi.spyOn(h.mailer, "send").mockImplementationOnce(async (message) => {
      // The invite is saved and its mail is not out yet.
      await invite(blocked, email, [o.c1.id]).expect(201);
      await settled();
      await send(message);
    });
    await invite(admin, email, [o.c1.id, o.c2.id]).expect(201);
    expect(await rowsFor(userId)).toHaveLength(1);
    expect(await notice(email)).toBeUndefined();
  });

  it("AC-7, AC-8: the two clients read the same before and after, and never the notice", async () => {
    const { email } = await held();
    const paths = [
      "/api/v1/invites?limit=100",
      "/api/v1/users?limit=100",
      "/api/v1/invites/options",
    ];
    const read = async () => {
      const all = [];
      for (const cookie of [holder, blocked])
        for (const path of paths) all.push((await api(h, cookie).get(path).expect(200)).body);
      return all as unknown[];
    };
    const before = await read();
    await invite(blocked, email, [o.c1.id]).expect(201);
    await settled();
    expect(await read()).toEqual(before);
    for (const cookie of [holder, blocked])
      for (const path of ["/api/v1/invites/blocking", "/api/v1/audit"])
        await api(h, cookie).get(path).expect(403);
  });
});
