import { Logger } from "@nestjs/common";
import { ACTIONS, can, permissionsFor, ROLES, type Action, type Role } from "@pns/domain";
import { schema as s } from "@pns/db";
import { testBaseUrl } from "@pns/db/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  acceptLink,
  api,
  enrollTwoFactor,
  type Harness,
  lastLink,
  makeOrg,
  startHarness,
} from "../testing/harness";
import { RoutePolicyCheck } from "./route-policy.check";

// Integration (spec 0005): every role against every route that exists today.
const baseUrl = testBaseUrl();

describe("roles have one source", () => {
  it("the policy's roles are the database's roles", () => {
    expect([...ROLES]).toEqual([...s.USER_ROLES]);
  });
});

describe.skipIf(!baseUrl && !process.env.CI)("central policy (spec 0005)", () => {
  let h: Harness;
  let o: Awaited<ReturnType<typeof makeOrg>>;
  const cookies = {} as Record<Role, string>;
  const ids = {} as Record<Role, string>;
  let otherClientAdmin: string;
  let n = 0;

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    o = await makeOrg(h, "policy");
    const first = await acceptLink(
      h,
      await h.invites.issueFirstAdmin(o.org.id, "admin@policy.test", "Admin"),
    );
    cookies.admin = (await enrollTwoFactor(h, first.cookie)).cookie;
    ids.admin = first.body.userId;
    const invite = async (body: Record<string, unknown>, as = cookies.admin) => {
      const email = `u${++n}@policy.test`;
      await api(h, as)
        .post("/api/v1/invites", { name: "Person", email, ...body })
        .expect(201);
      return acceptLink(h, lastLink(h, email));
    };
    const roles: [Role, Record<string, unknown>][] = [
      ["finance", {}],
      ["supervisor", { warehouseIds: [o.w1.id] }],
      ["operator", { warehouseIds: [o.w1.id] }],
      ["client_admin", { clientIds: [o.c1.id] }],
      ["client_viewer", { clientIds: [o.c1.id] }],
    ];
    for (const [role, scopes] of roles) {
      const { cookie, body } = await invite({ role, ...scopes });
      ids[role] = body.userId;
      cookies[role] = body.mfaSetupRequired ? (await enrollTwoFactor(h, cookie)).cookie : cookie;
    }
    const other = await invite({ role: "client_admin", clientIds: [o.c2.id] });
    otherClientAdmin = (await enrollTwoFactor(h, other.cookie)).cookie;
  }, 120_000);

  afterAll(async () => {
    await h?.close();
  });

  it("AC-2: every Nest route has exactly one of @Can or @Public", () => {
    expect(h.app.get(RoutePolicyCheck).problems()).toEqual([]);
  });

  it("AC-8: /me lists the role's permissions and visibility", async () => {
    for (const role of ROLES) {
      const me = await api(h, cookies[role]).get("/api/v1/me").expect(200);
      expect(me.body.role).toBe(role);
      expect(me.body.permissions, role).toEqual(permissionsFor(role));
      expect(me.body.permissions.length).toBeLessThan(ACTIONS.length + 1);
    }
    const fin = await api(h, cookies.finance).get("/api/v1/me").expect(200);
    expect(fin.body.visibility).toEqual({ money: "full", customer: "masked" });
    const op = await api(h, cookies.operator).get("/api/v1/me").expect(200);
    expect(op.body.visibility).toEqual({ money: "none", customer: "full" });
  });

  it("AC-3, AC-7, AC-11: a role outside the action gets 403 FORBIDDEN, nothing written, one log line", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn");
    const routes: {
      action: Action;
      call: (c: string) => Promise<{ status: number; body: { code?: string } }>;
    }[] = [
      { action: "users.read", call: (c) => api(h, c).get("/api/v1/users") },
      { action: "invites.read", call: (c) => api(h, c).get("/api/v1/invites") },
      { action: "invites.read", call: (c) => api(h, c).get("/api/v1/invites/options") },
      {
        action: "invites.manage",
        call: (c) =>
          api(h, c).post("/api/v1/invites", {
            email: `denied${++n}@policy.test`,
            name: "D",
            role: "client_viewer",
            clientIds: [o.c1.id],
          }),
      },
      {
        action: "users.reset_two_factor",
        call: (c) => api(h, c).post(`/api/v1/users/${ids.operator}/two-factor/reset`),
      },
    ];
    const before = await h.owner.transaction((tx) =>
      tx.select({ id: s.invites.id }).from(s.invites),
    );
    for (const r of routes) {
      for (const role of ROLES) {
        if (can(role, r.action)) continue;
        warn.mockClear();
        const res = await r.call(cookies[role]);
        expect([res.status, res.body.code], `${role} ${r.action}`).toEqual([403, "FORBIDDEN"]);
        const lines = warn.mock.calls.map(
          (c) => c[0] as { event?: string; route?: string; action?: string },
        );
        const denied = lines.filter((l) => l.event === "authz.denied");
        expect(denied, `${role} ${r.action}`).toHaveLength(1);
        expect(denied[0]).toMatchObject({ role, action: r.action, userId: ids[role] });
        expect(denied[0]!.route).toMatch(/^(GET|POST) \/api\/v1\//);
        // The matched pattern, never the URL's ids; no email or body.
        expect(denied[0]!.route).not.toContain(ids.operator);
        expect(JSON.stringify(denied[0])).not.toContain("policy.test");
      }
    }
    const after = await h.owner.transaction((tx) =>
      tx.select({ id: s.invites.id }).from(s.invites),
    );
    expect(after.length).toBe(before.length);
    warn.mockRestore();
  });

  it("AC-7: a client admin sees only users wholly inside their clients", async () => {
    const all = await api(h, cookies.admin).get("/api/v1/users?limit=100").expect(200);
    expect((all.body.items as unknown[]).length).toBeGreaterThanOrEqual(7);
    const mine = await api(h, cookies.client_admin).get("/api/v1/users?limit=100").expect(200);
    const seen = (mine.body.items as { id: string }[]).map((u) => u.id).sort();
    expect(seen).toEqual([ids.client_admin, ids.client_viewer].sort());
    // Paging is done after the filter: one per page still reaches both.
    const p1 = await api(h, cookies.client_admin).get("/api/v1/users?limit=1").expect(200);
    expect(p1.body.items).toHaveLength(1);
    expect(p1.body.nextCursor).not.toBeNull();
  });

  it("AC-4: another client's invite answers 404, not 403", async () => {
    await api(h, otherClientAdmin)
      .post("/api/v1/invites", {
        email: `c2-${++n}@policy.test`,
        name: "C2",
        role: "client_viewer",
        clientIds: [o.c2.id],
      })
      .expect(201);
    const theirs = (await api(h, cookies.admin).get("/api/v1/invites?limit=100").expect(200)).body
      .items as { id: string; clientIds: string[] }[];
    const target = theirs.find((i) => i.clientIds.includes(o.c2.id))!;
    for (const path of ["resend", "revoke"]) {
      const res = await api(h, cookies.client_admin).post(`/api/v1/invites/${target.id}/${path}`);
      expect([res.status, res.body.code]).toEqual([404, "NOT_FOUND"]);
    }
  });
});
