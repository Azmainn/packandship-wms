import { Logger } from "@nestjs/common";
import { type Database, schema as s, type TenantScope } from "@pns/db";
import { testBaseUrl } from "@pns/db/testing";
import { can, type Role, ROLES } from "@pns/domain";
import { type User, userListSchema, userSchema } from "@pns/shared";
import { eq } from "drizzle-orm";
import { Client } from "pg";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DATABASE } from "../infra.module";
import {
  api,
  cookiesFrom,
  enrollTwoFactor,
  type Harness,
  invitePerson,
  makeAdmin,
  makeOrg,
  makeRoles,
  nextTotpCode,
  ORIGIN,
  signIn,
  startHarness,
} from "../testing/harness";

// Integration (spec 0024): deactivate, reactivate, change role and access, and who may.
const baseUrl = testBaseUrl();
type Org = Awaited<ReturnType<typeof makeOrg>>;
type Res = { status: number; body: Record<string, unknown> };
const NOT_FOUND = { status: 404, body: { code: "NOT_FOUND", message: "User not found" } };
const FORBIDDEN = { status: 403, body: { code: "FORBIDDEN" } };
const refused = (status: number, code: string) => ({ status, body: { code } });

describe.skipIf(!baseUrl && !process.env.CI)("user management API (spec 0024)", () => {
  let h: Harness;
  let a: Org;
  let b: Org;
  let cookies: Record<Role, string>;
  let ids: Record<Role, string>;
  let orgBViewer: string;
  let pg: Client;
  const rows = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await pg.query<T>(text, params)).rows;

  const act = (cookie: string, id: string, command: "deactivate" | "reactivate", body = {}) =>
    api(h, cookie).post(`/api/v1/users/${id}/${command}`, body) as unknown as Promise<Res>;
  const change = (cookie: string, id: string, body: object) =>
    request(h.app.getHttpServer())
      .patch(`/api/v1/users/${id}`)
      .set({ origin: ORIGIN, "sec-fetch-site": "same-origin", ...(cookie ? { cookie } : {}) })
      .send(body) as unknown as Promise<Res>;
  const me = (cookie: string) => api(h, cookie).get("/api/v1/me") as unknown as Promise<Res>;
  const listed = async (cookie: string): Promise<User[]> => {
    const res = await api(h, cookie).get("/api/v1/users?limit=100").expect(200);
    return userListSchema.parse(res.body).items;
  };
  const ok = (res: Res): User => {
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return userSchema.parse(res.body);
  };
  const invite = (person: Parameters<typeof invitePerson>[2]) =>
    invitePerson(h, cookies.admin, person);
  const viewer = (...clientIds: string[]) => invite({ role: "client_viewer", clientIds });
  const audits = (targetId: string) =>
    rows<{ action: string; details: unknown; changed_fields: string[]; actor_user_id: string }>(
      `select action, details, changed_fields, actor_user_id from audit_log
        where target_id = $1 and action like 'user.%' and actor_kind = 'user' order by occurred_at, id`,
      [targetId],
    );
  const statusOf = async (id: string) =>
    (await rows<{ status: string }>("select status from users where id = $1", [id]))[0]!.status;
  const newClient = async (org: Org, code: string, archived = false) => {
    const [c] = await h.owner.transaction((tx) =>
      tx
        .insert(s.clients)
        .values({
          orgId: org.org.id,
          warehouseId: org.w1.id,
          code,
          name: code,
          status: archived ? "archived" : "active",
          archivedAt: archived ? new Date() : null,
        })
        .returning(),
    );
    return c!.id;
  };
  /** A scope row by hand: over the API nobody is given an archived client. */
  const grant = (org: Org, userId: string, clientId: string) =>
    h.owner.transaction((tx) =>
      tx.insert(s.userScopes).values({ orgId: org.org.id, userId, clientId }),
    );
  /** Everything the commands could touch, to prove that a refusal changed nothing. */
  const snapshot = async () => [
    await rows("select id, role, status, name, email from users order by id"),
    await rows("select id, user_id, client_id, warehouse_id from user_scopes order by id"),
    await rows("select id, status, archived_at from clients order by id"),
    await rows("select id from audit_log where action <> 'authz.denied' order by id"),
  ];

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    a = await makeOrg(h, "users-a");
    b = await makeOrg(h, "users-b");
    ({ cookies, ids } = await makeRoles(h, await makeAdmin(h, a.org.id, "admin@users-a.test"), {
      supervisor: { warehouseIds: [a.w1.id] },
      operator: { warehouseIds: [a.w1.id] },
      client_admin: { clientIds: [a.c1.id] },
      client_viewer: { clientIds: [a.c1.id] },
    }));
    const adminB = await makeAdmin(h, b.org.id, "admin@users-b.test");
    orgBViewer = (
      await invitePerson(h, adminB.cookie, { role: "client_viewer", clientIds: [b.c1.id] })
    ).body.userId;
  }, 120_000);

  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await pg?.end();
    await h?.close();
  });

  describe("deactivate and reactivate", () => {
    it("AC-2, AC-3, AC-9: the old cookie dies at once and stays dead; afterwards they sign in again", async () => {
      const p = await viewer(a.c1.id);
      expect((await me(p.cookie)).status).toBe(200);
      const off = ok(await act(cookies.admin, p.body.userId, "deactivate"));
      expect(off).toMatchObject({ id: p.body.userId, status: "disabled", role: "client_viewer" });
      expect(await me(p.cookie)).toMatchObject({ status: 401 });
      expect(await rows("select id from auth.session where user_id = $1", [p.body.userId])).toEqual(
        [],
      );
      // Signing in again gives nothing that works.
      const again = await signIn(h, p.email);
      expect((await me(again.cookie)).status).toBe(401);

      const on = ok(await act(cookies.admin, p.body.userId, "reactivate"));
      expect(on.status).toBe("active");
      expect((await me(p.cookie)).status).toBe(401);
      const back = await signIn(h, p.email);
      expect((await me(back.cookie)).status).toBe(200);

      expect(await audits(p.body.userId)).toEqual([
        expect.objectContaining({
          action: "user.deactivated",
          details: {},
          changed_fields: ["status"],
          actor_user_id: ids.admin,
        }),
        expect.objectContaining({ action: "user.reactivated", actor_user_id: ids.admin }),
      ]);
    });

    it("AC-3: after a reactivation the old second factor is still asked for and works", async () => {
      const p = await invite({ role: "supervisor", warehouseIds: [a.w1.id] });
      const { totpURI } = await enrollTwoFactor(h, p.cookie);
      ok(await act(cookies.admin, p.body.userId, "deactivate"));
      expect(ok(await act(cookies.admin, p.body.userId, "reactivate")).mfaEnabled).toBe(true);
      const { res, cookie } = await signIn(h, p.email);
      expect(res.body).toMatchObject({ twoFactorRedirect: true });
      expect((await me(cookie)).status).toBe(401);
      const verified = await api(h, cookie)
        .post("/api/auth/two-factor/verify-totp", { code: nextTotpCode(totpURI) })
        .expect(200);
      expect((await me(cookiesFrom(verified, cookie))).status).toBe(200);
    });

    const sessions = (userId: string) =>
      rows("select id from auth.session where user_id = $1", [userId]);

    it("AC-2, AC-3: a session nobody used while deactivated is dead after the reactivation", async () => {
      const p = await viewer(a.c1.id);
      ok(await act(cookies.admin, p.body.userId, "deactivate"));
      // Gone with the command, before the person asks for anything.
      expect(await sessions(p.body.userId)).toEqual([]);
      ok(await act(cookies.admin, p.body.userId, "reactivate"));
      expect((await me(p.cookie)).status).toBe(401);
      expect((await me((await signIn(h, p.email)).cookie)).status).toBe(200);
    });

    it("AC-2, AC-3: a session the deactivation could not delete dies with the reactivation", async () => {
      const p = await viewer(a.c1.id);
      const { authDb } = h.app.get<Database>(DATABASE);
      const log = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      vi.spyOn(authDb, "delete").mockImplementationOnce(() => {
        throw new Error("auth pool is busy");
      });
      ok(await act(cookies.admin, p.body.userId, "deactivate"));
      expect(await sessions(p.body.userId)).toHaveLength(1);
      expect(log).toHaveBeenCalledWith({
        event: "user.sessions_not_ended",
        orgId: a.org.id,
        userId: p.body.userId,
        code: undefined,
      });
      ok(await act(cookies.admin, p.body.userId, "reactivate"));
      expect(await sessions(p.body.userId)).toEqual([]);
      expect((await me(p.cookie)).status).toBe(401);
    });

    it("AC-3: when the sessions can't be deleted the person stays deactivated", async () => {
      const p = await viewer(a.c1.id);
      ok(await act(cookies.admin, p.body.userId, "deactivate"));
      const before = await snapshot();
      const { authDb } = h.app.get<Database>(DATABASE);
      vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      vi.spyOn(authDb, "delete").mockImplementationOnce(() => {
        throw new Error("auth pool is busy");
      });
      expect((await act(cookies.admin, p.body.userId, "reactivate")).status).toBe(500);
      expect(await statusOf(p.body.userId)).toBe("disabled");
      expect(await snapshot()).toEqual(before);
      expect(ok(await act(cookies.admin, p.body.userId, "reactivate")).status).toBe("active");
    });

    it("AC-3: waiting for the sessions holds no tenant transaction, and a change meanwhile is noticed", async () => {
      const p = await viewer(a.c1.id);
      const id = p.body.userId;
      await rows("update users set status = 'disabled' where id = $1", [id]);
      const other = new Client({ connectionString: h.tdb.url });
      await other.connect();
      try {
        await other.query("begin");
        await other.query("select id from auth.session where user_id = $1 for update", [id]);
        const answer = act(cookies.admin, id, "reactivate").then((r) => r);
        await waiting(1);
        const open = await rows(
          `select state from pg_stat_activity where datname = current_database()
             and usename = 'pns_app' and application_name = 'pns-api' and state <> 'idle'`,
        );
        expect(open).toEqual([]);
        // Someone reactivates and deactivates them again before the delete is done.
        await rows("update users set status = 'active' where id = $1", [id]);
        await rows("update users set status = 'disabled' where id = $1", [id]);
        await other.query("commit");
        expect(await answer).toMatchObject(refused(409, "USER_CHANGED"));
        expect(await statusOf(id)).toBe("disabled");
      } finally {
        await other.end();
      }
    });

    it("a reactivation that is refused ends nobody's session", async () => {
      const theirs = await viewer(a.c2.id);
      expect(await act(cookies.client_admin, theirs.body.userId, "reactivate")).toMatchObject(
        NOT_FOUND,
      );
      expect(await act(cookies.admin, theirs.body.userId, "reactivate")).toMatchObject(
        refused(409, "USER_NOT_DISABLED"),
      );
      expect((await me(theirs.cookie)).status).toBe(200);
    });

    it("AC-2: a password reset asked for a deactivated person sends no mail", async () => {
      const p = await viewer(a.c1.id);
      const ask = () =>
        api(h).post("/api/auth/request-password-reset", { email: p.email }).expect(200);
      ok(await act(cookies.admin, p.body.userId, "deactivate"));
      const mail = h.mailer.lastTo(p.email);
      await ask();
      await new Promise((r) => setTimeout(r, 300));
      expect(h.mailer.lastTo(p.email)).toBe(mail);
      ok(await act(cookies.admin, p.body.userId, "reactivate"));
      await ask();
      await vi.waitFor(() => expect(h.mailer.lastTo(p.email)).not.toBe(mail));
    });

    it("AC-4: each status takes its own command, and a refusal writes nothing", async () => {
      const p = await viewer(a.c1.id);
      const id = p.body.userId;
      const setStatus = (status: string) =>
        rows("update users set status = $2 where id = $1", [id, status]);
      const edit = { role: "client_viewer", clientIds: [a.c1.id], warehouseIds: [] };
      const all = async () => [
        await act(cookies.admin, id, "deactivate"),
        await act(cookies.admin, id, "reactivate"),
        await change(cookies.admin, id, edit),
      ];
      const invited = {
        status: 409,
        body: { code: "USER_NOT_ACTIVE", message: "Revoke the invite instead" },
      };
      for (const [status, answers] of [
        ["invited", [invited, invited, invited]],
        ["archived", [NOT_FOUND, NOT_FOUND, NOT_FOUND]],
      ] as const) {
        await setStatus(status);
        const before = await snapshot();
        expect(await all(), status).toMatchObject(answers);
        expect(await snapshot(), status).toEqual(before);
      }
      await setStatus("active");
      expect(await act(cookies.admin, id, "reactivate")).toMatchObject(
        refused(409, "USER_NOT_DISABLED"),
      );
      ok(await act(cookies.admin, id, "deactivate"));
      expect(await act(cookies.admin, id, "deactivate")).toMatchObject(
        refused(409, "USER_NOT_ACTIVE"),
      );
    });

    it("takes an id in capitals, in the address and in the body", async () => {
      const p = await viewer(a.c1.id);
      const upper = p.body.userId.toUpperCase();
      ok(await act(cookies.admin, upper, "deactivate"));
      ok(await act(cookies.admin, upper, "reactivate"));
      const before = await snapshot();
      ok(
        await change(cookies.admin, upper, {
          role: "client_viewer",
          clientIds: [a.c1.id.toUpperCase()],
          warehouseIds: [],
        }),
      );
      expect(await snapshot()).toEqual(before);
      expect(await act(cookies.admin, ids.admin.toUpperCase(), "deactivate")).toMatchObject(
        refused(409, "CANNOT_CHANGE_SELF"),
      );
    });

    it("refuses a body and an id that is no id", async () => {
      const { client_viewer: id } = ids;
      expect((await act(cookies.admin, id, "deactivate", { orgId: b.org.id })).status).toBe(422);
      expect((await act(cookies.admin, "nobody", "deactivate")).status).toBe(400);
      expect(await statusOf(id)).toBe("active");
    });
  });

  describe("change role and access", () => {
    it("AC-5, AC-9: a new role and access apply from the next request, one audit row each", async () => {
      const p = await viewer(a.c1.id, a.c2.id);
      const id = p.body.userId;
      const saved = ok(
        await change(cookies.admin, id, {
          role: "client_viewer",
          clientIds: [a.c2.id, a.c2.id],
          warehouseIds: [],
        }),
      );
      expect(saved).toMatchObject({
        role: "client_viewer",
        clientIds: [a.c2.id],
        warehouseIds: [],
      });
      // The same session, not signed out, now sees the one client that is left.
      const clients = await api(h, p.cookie).get("/api/v1/clients").expect(200);
      expect((clients.body.items as { id: string }[]).map((c) => c.id)).toEqual([a.c2.id]);
      expect(await audits(id)).toEqual([
        expect.objectContaining({
          action: "user.scopes_changed",
          changed_fields: ["user_scopes"],
          details: {
            clientCount: 1,
            warehouseCount: 0,
            clientCountBefore: 2,
            warehouseCountBefore: 0,
            clientsAdded: [],
            clientsRemoved: [a.c1.id],
            warehousesAdded: [],
            warehousesRemoved: [],
          },
        }),
      ]);

      // A role only: the access stays, so only the role is written.
      ok(
        await change(cookies.admin, id, {
          role: "client_admin",
          clientIds: [a.c2.id],
          warehouseIds: [],
        }),
      );
      const last = (await audits(id)).slice(1);
      expect(last).toEqual([
        expect.objectContaining({
          action: "user.role_changed",
          changed_fields: ["role"],
          details: { from: "client_viewer", to: "client_admin" },
        }),
      ]);
      // The same save again changes nothing and writes nothing.
      const before = await snapshot();
      ok(
        await change(cookies.admin, id, {
          role: "client_admin",
          clientIds: [a.c2.id],
          warehouseIds: [],
        }),
      );
      expect(await snapshot()).toEqual(before);
    });

    it("AC-5: a supervisor moved to finance keeps no warehouse and must set up two factor", async () => {
      const p = await invite({ role: "supervisor", warehouseIds: [a.w1.id, a.w2.id] });
      expect((await api(h, p.cookie).get("/api/v1/clients")).status).toBe(200);
      const saved = ok(
        await change(cookies.admin, p.body.userId, {
          role: "finance",
          clientIds: [],
          warehouseIds: [],
        }),
      );
      expect(saved).toMatchObject({ role: "finance", clientIds: [], warehouseIds: [] });
      expect(await rows("select id from user_scopes where user_id = $1", [p.body.userId])).toEqual(
        [],
      );
      expect(await api(h, p.cookie).get("/api/v1/clients")).toMatchObject(
        refused(403, "MFA_ENROLLMENT_REQUIRED"),
      );
      const { cookie } = await enrollTwoFactor(h, p.cookie);
      expect((await me(cookie)).body).toMatchObject({ role: "finance", clientIds: "all" });
    });

    it("a deactivated person can be corrected first, and stays deactivated", async () => {
      const p = await viewer(a.c1.id);
      ok(await act(cookies.admin, p.body.userId, "deactivate"));
      expect(
        ok(
          await change(cookies.admin, p.body.userId, {
            role: "client_viewer",
            clientIds: [a.c2.id],
            warehouseIds: [],
          }),
        ),
      ).toMatchObject({ status: "disabled", clientIds: [a.c2.id] });
    });

    it("AC-5: refusals name the field and leave everything as it was", async () => {
      const p = await viewer(a.c1.id);
      const archived = await newClient(a, "AR1", true);
      const before = await snapshot();
      const cases: [object, number, string, string][] = [
        [
          { role: "operator", clientIds: [], warehouseIds: [a.w1.id] },
          422,
          "ROLE_KIND_CHANGE",
          "role",
        ],
        [
          { role: "client_admin", clientIds: [], warehouseIds: [] },
          422,
          "SCOPE_INVALID",
          "clientIds",
        ],
        [
          { role: "client_admin", clientIds: [a.c1.id], warehouseIds: [a.w1.id] },
          422,
          "SCOPE_INVALID",
          "warehouseIds",
        ],
        [
          { role: "client_admin", clientIds: [archived], warehouseIds: [] },
          422,
          "CLIENT_ARCHIVED",
          "clientIds",
        ],
        // Another org's client is unknown here, and the role is not saved without it.
        [
          { role: "client_admin", clientIds: [a.c1.id, b.c1.id], warehouseIds: [] },
          422,
          "SCOPE_INVALID",
          "clientIds",
        ],
      ];
      for (const [body, status, code, field] of cases)
        expect(await change(cookies.admin, p.body.userId, body), code).toMatchObject({
          status,
          body: { code, details: { field } },
        });
      expect(
        await change(cookies.admin, ids.operator, {
          role: "operator",
          clientIds: [],
          warehouseIds: [b.w1.id],
        }),
      ).toMatchObject({
        status: 422,
        body: { code: "SCOPE_INVALID", details: { field: "warehouseIds" } },
      });
      expect(
        await change(cookies.admin, ids.operator, {
          role: "client_viewer",
          clientIds: [a.c1.id],
          warehouseIds: [],
        }),
      ).toMatchObject(refused(422, "ROLE_KIND_CHANGE"));
      for (const body of [
        {},
        { role: "client_admin" },
        { role: "owner", clientIds: [], warehouseIds: [] },
        { role: "client_admin", clientIds: ["x"], warehouseIds: [] },
        { role: "client_admin", clientIds: [a.c1.id], warehouseIds: [], orgId: b.org.id },
      ])
        expect(await change(cookies.admin, p.body.userId, body)).toMatchObject(
          refused(422, "VALIDATION_FAILED"),
        );
      expect(await snapshot()).toEqual(before);
    });

    it("waits for an archive of the client in flight, and then refuses it", async () => {
      const p = await viewer(a.c1.id);
      const client = await newClient(a, "AR2");
      const other = new Client({ connectionString: h.tdb.url });
      await other.connect();
      try {
        await other.query("begin");
        await other.query(
          "update clients set status = 'archived', archived_at = now() where id = $1",
          [client],
        );
        const answer = change(cookies.admin, p.body.userId, {
          role: "client_viewer",
          clientIds: [client],
          warehouseIds: [],
        }).then((r) => r);
        await waiting(1);
        await other.query("commit");
        expect(await answer).toMatchObject(refused(422, "CLIENT_ARCHIVED"));
      } finally {
        await other.end();
      }
    });
  });

  const waiting = (atLeast: number) =>
    vi.waitFor(
      async () => {
        const [row] = await rows<{ n: number }>(
          `select count(*)::int as n from pg_stat_activity
            where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`,
        );
        expect(row!.n).toBeGreaterThanOrEqual(atLeast);
      },
      { timeout: 10_000, interval: 20 },
    );

  /** Holds rows on a connection of its own while `start` runs into them, then lets go. */
  const whileHeld = async (
    hold: [string, unknown[]],
    start: () => Promise<Res>[] | Promise<Promise<Res>[]>,
    meanwhile: [string, unknown[]][] = [],
  ): Promise<Res[]> => {
    const other = new Client({ connectionString: h.tdb.url });
    await other.connect();
    try {
      await other.query("begin");
      await other.query(...hold);
      const answers = await start();
      await waiting(answers.length);
      for (const statement of meanwhile) await other.query(...statement);
      await other.query("commit");
      return await Promise.all(answers);
    } finally {
      await other.end();
    }
  };

  it("deactivating the user of a client while that client is archived: both go through", async () => {
    const client = await newClient(a, "BOTH");
    const p = await viewer(client);
    const answers = await whileHeld(
      ["select id from clients where id = $1 for update", [client]],
      async () => {
        // The archive is first in line for the client; the deactivate then holds its people
        // and wants the client for its audit row, as the archive wants its actor for its own.
        const archive = (
          api(h, cookies.admin).post(`/api/v1/clients/${client}/archive`) as unknown as Promise<Res>
        ).then((r) => r);
        await waiting(1);
        return [archive, act(cookies.admin, p.body.userId, "deactivate").then((r) => r)];
      },
    );
    expect(answers.map((r) => r.status)).toEqual([200, 200]);
    expect(await statusOf(p.body.userId)).toBe("disabled");
    const [row] = await rows("select status from clients where id = $1", [client]);
    expect(row).toEqual({ status: "archived" });
  });

  describe("a client admin whose access changes while the command waits", () => {
    let n = 0;
    const setUp = async () => {
      const client = await newClient(a, `WT${++n}`);
      const boss = await invite({ role: "client_admin", clientIds: [client] });
      const { cookie } = await enrollTwoFactor(h, boss.cookie);
      const target = (await viewer(client)).body.userId;
      return { client, cookie, bossId: boss.body.userId, target };
    };
    it.each([
      [
        "loses the client: 404",
        404,
        "delete from user_scopes where user_id = $1 and client_id = $2",
      ],
      [
        "the client is archived: 404",
        404,
        "update clients set status = 'archived', archived_at = now() where id = $2 and $1::uuid is not null",
      ],
      [
        "is deactivated: 401",
        401,
        "update users set status = 'disabled' where id = $1 and $2::uuid is not null",
      ],
      [
        "becomes client viewer: 403",
        403,
        "update users set role = 'client_viewer' where id = $1 and $2::uuid is not null",
      ],
    ])("%s, and nothing is written", async (_name, status, statement) => {
      const { client, cookie, bossId, target } = await setUp();
      const [answer] = await whileHeld(
        ["select id from users where id = any($1) order by id for update", [[bossId, target]]],
        () => [act(cookie, target, "deactivate").then((r) => r)],
        [[statement, [bossId, client]]],
      );
      expect(answer!.status).toBe(status);
      expect(await statusOf(target)).toBe("active");
      expect(await audits(target)).toEqual([]);
    });

    it("is given another client after the guard: still signed in, and the command goes through", async () => {
      const { client, cookie, bossId, target } = await setUp();
      const db = h.app.get<Database>(DATABASE);
      const withScope = db.withScope.bind(db);
      let given = false;
      vi.spyOn(db, "withScope").mockImplementation(async (scope, fn) => {
        // The command's own transaction is the first one with this scope.
        if (!given && scope.clientIds !== "all" && scope.clientIds.includes(client)) {
          given = true;
          await grant(a, bossId, a.c2.id);
        }
        return withScope(scope, fn);
      });
      expect(ok(await act(cookie, target, "deactivate")).status).toBe("disabled");
      expect(given).toBe(true);
    });
  });

  describe("guards", () => {
    it("AC-6: nobody deactivates, reactivates or changes themselves", async () => {
      const before = await snapshot();
      const self = refused(409, "CANNOT_CHANGE_SELF");
      expect(await act(cookies.admin, ids.admin, "deactivate")).toMatchObject(self);
      expect(await act(cookies.admin, ids.admin, "reactivate")).toMatchObject(self);
      expect(
        await change(cookies.admin, ids.admin, {
          role: "finance",
          clientIds: [],
          warehouseIds: [],
        }),
      ).toMatchObject(self);
      expect(await act(cookies.client_admin, ids.client_admin, "deactivate")).toMatchObject(self);
      expect(await snapshot()).toEqual(before);
    });

    /** An org with `n` admins, all signed in. */
    const admins = async (label: string, n: number) => {
      const org = await makeOrg(h, label);
      const first = await makeAdmin(h, org.org.id, `first@${label}.test`);
      const all = [{ id: first.userId, cookie: first.cookie }];
      while (all.length < n) {
        const p = await invitePerson(h, first.cookie, { role: "admin" });
        all.push({ id: p.body.userId, cookie: (await enrollTwoFactor(h, p.cookie)).cookie });
      }
      return { org, all };
    };
    const activeAdmins = (org: Org) =>
      rows<{ id: string }>(
        "select id from users where org_id = $1 and role = 'admin' and status = 'active'",
        [org.org.id],
      );
    /**
     * Holds the org's admins, starts the calls one after the other so that both are past every
     * guard and waiting, and lets them go.
     */
    const together = async (org: Org, calls: (() => Promise<Res>)[]): Promise<Res[]> => {
      const other = new Client({ connectionString: h.tdb.url });
      await other.connect();
      try {
        await other.query("begin");
        await other.query(
          "select id from users where org_id = $1 and role = 'admin' order by id for update",
          [org.org.id],
        );
        const answers: Promise<Res>[] = [];
        for (const call of calls) {
          answers.push(call().then((r) => r));
          await waiting(answers.length);
        }
        await other.query("commit");
        return await Promise.all(answers);
      } finally {
        await other.end();
      }
    };

    const take = {
      deactivate: (cookie: string, id: string) => act(cookie, id, "deactivate"),
      demote: (cookie: string, id: string) =>
        change(cookie, id, { role: "finance", clientIds: [], warehouseIds: [] }),
    };
    it.each([
      ["both deactivate", "deactivate", "deactivate"],
      ["both change the role", "demote", "demote"],
      ["one of each", "deactivate", "demote"],
    ] as const)(
      "AC-6: of two admins acting on each other at once, one stays (%s)",
      async (label, x, y) => {
        const { org, all } = await admins(`race-${label.replaceAll(" ", "-")}`, 2);
        const [one, two] = all;
        const answers = await together(org, [
          () => take[x](one!.cookie, two!.id),
          () => take[y](two!.cookie, one!.id),
        ]);
        expect(answers[0]!.status).toBe(200);
        expect(answers[1]).toMatchObject(refused(409, "LAST_ADMIN"));
        expect(await activeAdmins(org)).toEqual([{ id: one!.id }]);
      },
    );

    it("AC-6: with no lock held, many rounds of the race also leave one admin", async () => {
      const { org, all } = await admins("race-free", 2);
      const [one, two] = all;
      for (let i = 0; i < 8; i++) {
        const answers = await Promise.all([
          act(one!.cookie, two!.id, "deactivate"),
          act(two!.cookie, one!.id, "deactivate"),
        ]);
        expect(answers.filter((r) => r.status === 200)).toHaveLength(1);
        expect(await activeAdmins(org)).toHaveLength(1);
        // Everyone back for the next round; the guard ended the loser's sessions, maybe.
        await rows("update users set status = 'active' where org_id = $1", [org.org.id]);
        for (const p of [one!, two!]) if ((await me(p.cookie)).status !== 200) return; // a session ended: enough rounds
      }
    });

    it("a caller who was deactivated while waiting changes nobody", async () => {
      const { org, all } = await admins("race-three", 3);
      const [one, two, three] = all;
      const answers = await together(org, [
        () => act(one!.cookie, two!.id, "deactivate"),
        () => act(two!.cookie, three!.id, "deactivate"),
      ]);
      expect(answers[0]!.status).toBe(200);
      expect(answers[1]).toMatchObject(refused(401, "UNAUTHENTICATED"));
      expect(await statusOf(three!.id)).toBe("active");
    });

    it("a caller who lost the role while waiting changes nobody", async () => {
      const { org, all } = await admins("race-role", 3);
      const [one, two, three] = all;
      const answers = await together(org, [
        () => take.demote(one!.cookie, two!.id),
        () => act(two!.cookie, three!.id, "deactivate"),
      ]);
      expect(answers[0]!.status).toBe(200);
      expect(answers[1]).toMatchObject(FORBIDDEN);
      expect(await statusOf(three!.id)).toBe("active");
    });
  });

  describe("who may, and on whom", () => {
    it("AC-1, AC-11: every role without users.manage gets 403; signed out 401", async () => {
      const target = (await viewer(a.c1.id)).body.userId;
      const edit = { role: "client_admin", clientIds: [a.c1.id], warehouseIds: [] };
      const before = await snapshot();
      const without = ROLES.filter((r) => !can(r, "users.manage"));
      expect(without).toEqual(["finance", "supervisor", "operator", "client_viewer"]);
      for (const role of without) {
        for (const command of ["deactivate", "reactivate"] as const)
          expect(await act(cookies[role], target, command), role).toMatchObject(FORBIDDEN);
        expect(await change(cookies[role], target, edit), role).toMatchObject(FORBIDDEN);
      }
      expect((await act("", target, "deactivate")).status).toBe(401);
      expect((await change("", target, edit)).status).toBe(401);
      expect(await snapshot()).toEqual(before);
    });

    it("AC-11: a user of another org is not found, by an admin and by a client admin", async () => {
      const before = await snapshot();
      const missing = "00000000-0000-4000-8000-000000000000";
      for (const id of [orgBViewer, missing]) {
        for (const cookie of [cookies.admin, cookies.client_admin])
          for (const command of ["deactivate", "reactivate"] as const)
            expect(await act(cookie, id, command)).toMatchObject(NOT_FOUND);
        expect(
          await change(cookies.admin, id, {
            role: "client_viewer",
            clientIds: [a.c1.id],
            warehouseIds: [],
          }),
        ).toMatchObject(NOT_FOUND);
      }
      expect(await snapshot()).toEqual(before);
    });

    it("AC-7: a client admin deactivates and reactivates a colleague", async () => {
      const p = await viewer(a.c1.id);
      const off = ok(await act(cookies.client_admin, p.body.userId, "deactivate"));
      expect(off.status).toBe("disabled");
      expect((await me(p.cookie)).status).toBe(401);
      expect(ok(await act(cookies.client_admin, p.body.userId, "reactivate")).status).toBe(
        "active",
      );
      const log = await audits(p.body.userId);
      expect(log.map((r) => [r.action, r.actor_user_id])).toEqual([
        ["user.deactivated", ids.client_admin],
        ["user.reactivated", ids.client_admin],
      ]);
      // Another client admin of the same client is a colleague too.
      const boss = await invite({ role: "client_admin", clientIds: [a.c1.id] });
      ok(await act(cookies.client_admin, boss.body.userId, "deactivate"));
    });

    it("AC-7: staff, another client's user and one who also holds another client are not found", async () => {
      const theirs = (await viewer(a.c2.id)).body.userId;
      const both = (await viewer(a.c1.id, a.c2.id)).body.userId;
      const before = await snapshot();
      const hidden = {
        theirs,
        both,
        admin: ids.admin,
        finance: ids.finance,
        operator: ids.operator,
      };
      for (const [who, id] of Object.entries({ ...hidden, supervisor: ids.supervisor }))
        for (const command of ["deactivate", "reactivate"] as const)
          expect(await act(cookies.client_admin, id, command), who).toMatchObject(NOT_FOUND);
      expect(await snapshot()).toEqual(before);
      // Exactly the people their list leaves out.
      const seen = (await listed(cookies.client_admin)).map((u) => u.id);
      for (const id of Object.values(hidden)) expect(seen).not.toContain(id);
    });

    it("AC-7: any change by a client admin is 403, for a colleague, a stranger and a bad body", async () => {
      const p = await viewer(a.c1.id);
      const before = await snapshot();
      const edit = { role: "client_admin", clientIds: [a.c1.id], warehouseIds: [] };
      for (const id of [p.body.userId, ids.admin, ids.client_admin, orgBViewer])
        for (const body of [edit, {}])
          expect(await change(cookies.client_admin, id, body)).toMatchObject(FORBIDDEN);
      expect(await snapshot()).toEqual(before);
    });

    it("only a caller with every client who manages users reads whom a person may see", async () => {
      const mine = await viewer(a.c1.id);
      const all = await listed(cookies.admin);
      expect(all.find((u) => u.id === mine.body.userId)).toMatchObject({
        clientIds: [a.c1.id],
        warehouseIds: [],
      });
      expect(all.find((u) => u.id === ids.operator)).toMatchObject({
        clientIds: [],
        warehouseIds: [a.w1.id],
      });
      const raw = await api(h, cookies.client_admin).get("/api/v1/users?limit=100").expect(200);
      expect((raw.body.items as object[]).length).toBeGreaterThan(1);
      const acted = await act(cookies.client_admin, mine.body.userId, "deactivate");
      for (const u of [...(raw.body.items as object[]), acted.body]) {
        expect(u).not.toHaveProperty("clientIds");
        expect(u).not.toHaveProperty("warehouseIds");
      }
    });
  });

  describe("a colleague who also holds an archived client", () => {
    /** A client admin of c1 and of a client that is archived now. */
    const setUp = async (code: string) => {
      const archived = await newClient(a, code, true);
      const boss = await invite({ role: "client_admin", clientIds: [a.c1.id] });
      await grant(a, boss.body.userId, archived);
      return {
        archived,
        boss: (await enrollTwoFactor(h, boss.cookie)).cookie,
        bossId: boss.body.userId,
      };
    };

    it("AC-7: is reached when the archived client is the caller's own", async () => {
      const { archived, boss } = await setUp("OWN");
      const p = await viewer(a.c1.id);
      await grant(a, p.body.userId, archived);
      expect((await listed(boss)).map((u) => u.id)).toContain(p.body.userId);
      ok(await act(boss, p.body.userId, "deactivate"));
      ok(await act(boss, p.body.userId, "reactivate"));
      // The caller of the same client who does not hold the archived one: not listed, not found.
      expect((await listed(cookies.client_admin)).map((u) => u.id)).not.toContain(p.body.userId);
      expect(await act(cookies.client_admin, p.body.userId, "deactivate")).toMatchObject(NOT_FOUND);
    });

    it("AC-7: is not found when the caller does not hold that archived client, or holds only it", async () => {
      const { archived, boss } = await setUp("HELD");
      const foreign = await newClient(a, "FRGN", true);
      const p = await viewer(a.c1.id);
      await grant(a, p.body.userId, foreign);
      const only = await viewer(a.c1.id);
      await grant(a, only.body.userId, archived);
      await rows("delete from user_scopes where user_id = $1 and client_id = $2", [
        only.body.userId,
        a.c1.id,
      ]);
      const before = await snapshot();
      for (const id of [p.body.userId, only.body.userId]) {
        expect(await act(boss, id, "deactivate")).toMatchObject(NOT_FOUND);
        expect((await listed(boss)).map((u) => u.id)).not.toContain(id);
      }
      expect(await snapshot()).toEqual(before);
    });

    it("only the command's own transaction is widened, by nothing but the caller's archived clients", async () => {
      const { archived, boss, bossId } = await setUp("WIDE");
      const p = await viewer(a.c1.id);
      await grant(a, p.body.userId, archived);
      const db = h.app.get<Database>(DATABASE);
      const spy = vi.spyOn(db, "withScope");
      const scopes = () => {
        const used = spy.mock.calls.map(([scope]) => scope.clientIds);
        spy.mockClear();
        return used;
      };
      const wide = (c: TenantScope["clientIds"]) => c !== "all" && c.includes(archived);
      const [before, , , log] = await snapshot();
      scopes();
      // An id in the body or the URL adds nothing: the clients come from the caller's rows.
      expect((await act(boss, p.body.userId, "deactivate", { clientIds: [a.c2.id] })).status).toBe(
        422,
      );
      expect(scopes().filter(wide)).toEqual([]);
      ok(await act(boss, p.body.userId, "deactivate"));
      expect(scopes().filter(wide)).toEqual([[a.c1.id, archived]]);

      // One status and one audit row; every other person is as before.
      const [after, , , logAfter] = await snapshot();
      expect(after).toEqual(
        before!.map((u) => (u.id === p.body.userId ? { ...u, status: "disabled" } : u)),
      );
      expect(logAfter).toHaveLength(log!.length + 1);

      // No other call of the same person sees the archived client.
      await listed(boss);
      const clients = await api(h, boss).get("/api/v1/clients").expect(200);
      expect((clients.body.items as { id: string }[]).map((c) => c.id)).toEqual([a.c1.id]);
      await api(h, boss).get(`/api/v1/clients/${archived}`).expect(404);
      expect(scopes().filter(wide)).toEqual([]);
      expect(await rows("select id from user_scopes where user_id = $1", [bossId])).toHaveLength(2);
    });
  });

  describe("AC-8: archived clients and invites", () => {
    const send = (cookie: string, email: string, clientIds: string[]) =>
      api(h, cookie).post("/api/v1/invites", {
        email,
        name: "New",
        role: "client_viewer",
        clientIds,
      }) as unknown as Promise<Res>;
    const archivedError = {
      status: 422,
      body: { code: "CLIENT_ARCHIVED", details: { field: "clientIds" } },
    };
    const known = (email: string) => rows("select id from users where email = $1", [email]);

    it("the options leave them out, by either mark, and an invite that names one is refused", async () => {
      const archived = await newClient(a, "OPT", true);
      const res = await api(h, cookies.admin).get("/api/v1/invites/options").expect(200);
      const offered = (res.body.clients as { id: string }[]).map((c) => c.id);
      expect(offered).toContain(a.c1.id);
      expect(offered).not.toContain(archived);
      for (const clientIds of [[archived], [a.c1.id, archived]])
        expect(await send(cookies.admin, "opt@users-a.test", clientIds)).toMatchObject(
          archivedError,
        );
      expect(await known("opt@users-a.test")).toEqual([]);
    });

    it("an open invite whose client was archived since can't be sent again", async () => {
      const client = await newClient(a, "LATE");
      expect((await send(cookies.admin, "late@users-a.test", [client])).status).toBe(201);
      await rows("update clients set status = 'archived', archived_at = now() where id = $1", [
        client,
      ]);
      const [open] = await rows<{ id: string }>(
        "select i.id from invites i join users u on u.id = i.user_id where u.email = $1",
        ["late@users-a.test"],
      );
      expect(await api(h, cookies.admin).post(`/api/v1/invites/${open!.id}/resend`)).toMatchObject(
        archivedError,
      );
    });

    it("a client admin hears it about their own archived client only", async () => {
      const own = await newClient(a, "MINE", true);
      const foreign = await newClient(a, "NOT", true);
      const boss = await invite({ role: "client_admin", clientIds: [a.c1.id] });
      await grant(a, boss.body.userId, own);
      const cookie = (await enrollTwoFactor(h, boss.cookie)).cookie;
      const plain = refused(403, "INVITE_NOT_ALLOWED");
      expect(await send(cookie, "x1@users-a.test", [a.c1.id, own])).toMatchObject(archivedError);
      expect(await send(cookie, "x1@users-a.test", [own])).toMatchObject(archivedError);
      for (const clientIds of [[foreign], [own, foreign], [a.c2.id], [own, a.c2.id], [b.c1.id]])
        expect(await send(cookie, "x1@users-a.test", clientIds)).toMatchObject(plain);
      expect(await known("x1@users-a.test")).toEqual([]);
    });
  });

  it("AC-9: the audit API shows an admin the new rows", async () => {
    const res = await api(h, cookies.admin).get("/api/v1/audit?limit=100").expect(200);
    const actions = (res.body.items as { action: string }[]).map((i) => i.action);
    for (const action of ["user.deactivated", "user.reactivated"])
      expect(actions).toContain(action);
    const people = await h.owner.transaction((tx) =>
      tx.select({ email: s.users.email }).from(s.users).where(eq(s.users.orgId, a.org.id)),
    );
    for (const { email } of people) expect(JSON.stringify(res.body)).not.toContain(email);
  });
});
