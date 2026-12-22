import { ROLES, type Role } from "@pns/domain";
import { schema as s } from "@pns/db";
import { testBaseUrl } from "@pns/db/testing";
import { meContextSchema, type MeContext } from "@pns/shared";
import { count, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  acceptLink,
  api,
  enrollTwoFactor,
  type Harness,
  lastLink,
  makeOrg,
  startHarness,
} from "../testing/harness";

// Integration (spec 0008 AC-18, AC-19): GET /api/v1/me/context for each role, two orgs.
const baseUrl = testBaseUrl();

type Row = { id: string; code: string; name: string };
const pick = ({ id, code, name }: Row): Row => ({ id, code, name });

describe.skipIf(!baseUrl && !process.env.CI)("GET /api/v1/me/context (spec 0008)", () => {
  let h: Harness;
  let a: Awaited<ReturnType<typeof makeOrg>>;
  let b: Awaited<ReturnType<typeof makeOrg>>;
  /** Org A extras: an empty warehouse, an archived warehouse, more clients. */
  let w3: Row; // no clients
  let w4: Row; // archived_at set
  let w5: Row; // status archived
  let c5: Row; // live, at W1, sorts first by name
  let c3: Row; // archived_at set
  let c4: Row; // status archived
  const cookies = {} as Record<Role, string>;
  let unenrolledAdmin: string;
  let bAdmin: string;
  let n = 0;

  const context = async (cookie: string): Promise<MeContext> => {
    const res = await api(h, cookie).get("/api/v1/me/context").expect(200);
    return meContextSchema.parse(res.body);
  };

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    a = await makeOrg(h, "ctxa");
    b = await makeOrg(h, "ctxb");
    const extra = await h.owner.transaction(async (tx) => {
      const orgId = a.org.id;
      const [w3, w4, w5] = await tx
        .insert(s.warehouses)
        .values([
          { orgId, code: "W3", name: "Empty" },
          { orgId, code: "W4", name: "Gone", status: "archived", archivedAt: new Date() },
          { orgId, code: "W5", name: "Half gone", status: "archived" },
        ])
        .returning();
      const [c5, c3, c4] = await tx
        .insert(s.clients)
        .values([
          { orgId, warehouseId: a.w1.id, code: "C5", name: "Aardvark", status: "active" },
          // archived_at set but status left active: still archived.
          { orgId, warehouseId: a.w1.id, code: "C3", name: "Archived at", archivedAt: new Date() },
          // status archived but no archived_at: still archived.
          { orgId, warehouseId: a.w1.id, code: "C4", name: "Archived status", status: "archived" },
        ])
        .returning();
      return { w3: w3!, w4: w4!, w5: w5!, c5: c5!, c3: c3!, c4: c4! };
    });
    ({ w3, w4, w5, c5, c3, c4 } = extra);

    const first = await acceptLink(
      h,
      await h.invites.issueFirstAdmin(a.org.id, "admin@ctxa.test", "Admin"),
    );
    cookies.admin = (await enrollTwoFactor(h, first.cookie)).cookie;
    const invite = async (body: Record<string, unknown>) => {
      const email = `u${++n}@ctxa.test`;
      await api(h, cookies.admin)
        .post("/api/v1/invites", { name: "Person", email, ...body })
        .expect(201);
      return acceptLink(h, lastLink(h, email));
    };
    const roles: [Role, Record<string, unknown>][] = [
      ["finance", {}],
      // W3 has no clients: it still shows for the supervisor.
      ["supervisor", { warehouseIds: [a.w1.id, w3.id] }],
      ["operator", { warehouseIds: [a.w2.id] }],
      ["client_admin", { clientIds: [a.c1.id] }],
      ["client_viewer", { clientIds: [a.c2.id] }],
    ];
    for (const [role, scopes] of roles) {
      const { cookie, body } = await invite({ role, ...scopes });
      cookies[role] = body.mfaSetupRequired ? (await enrollTwoFactor(h, cookie)).cookie : cookie;
    }
    unenrolledAdmin = (await invite({ role: "admin" })).cookie;

    const bFirst = await acceptLink(
      h,
      await h.invites.issueFirstAdmin(b.org.id, "admin@ctxb.test", "Admin B"),
    );
    bAdmin = (await enrollTwoFactor(h, bFirst.cookie)).cookie;
  }, 180_000);

  afterAll(async () => {
    await h?.close();
  });

  it("AC-19: org A admin and finance get every live org A client and warehouse, nothing of org B", async () => {
    for (const role of ["admin", "finance"] as const) {
      const ctx = await context(cookies[role]);
      // Ordered by name then code; archived rows (either mark) left out.
      expect(ctx.clients, role).toEqual([pick(c5), pick(a.c1), pick(a.c2)]);
      expect(ctx.clientsTruncated, role).toBe(false);
      // Ordered by code; W4 (archived_at) and W5 (status archived) left out; W3 (empty) in.
      expect(ctx.warehouses, role).toEqual([pick(a.w1), pick(a.w2), pick(w3)]);
      const ids = JSON.stringify(ctx);
      for (const row of [b.w1, b.w2, b.c1, b.c2, c3, c4, w4, w5]) {
        expect(ids, role).not.toContain(row.id);
      }
    }
  });

  it("AC-19: org B admin gets only org B", async () => {
    const ctx = await context(bAdmin);
    expect(ctx.clients).toEqual([pick(b.c1), pick(b.c2)]);
    expect(ctx.warehouses).toEqual([pick(b.w1), pick(b.w2)]);
  });

  it("AC-19: supervisor and operator get only their warehouses and those warehouses' clients", async () => {
    const sup = await context(cookies.supervisor);
    expect(sup.clients).toEqual([pick(c5), pick(a.c1)]);
    // W3 holds no client and still shows.
    expect(sup.warehouses).toEqual([pick(a.w1), pick(w3)]);
    expect(sup.clientsTruncated).toBe(false);

    const op = await context(cookies.operator);
    expect(op.clients).toEqual([pick(a.c2)]);
    expect(op.warehouses).toEqual([pick(a.w2)]);
  });

  it("AC-19: client admin and client viewer get only their own clients and those clients' warehouses", async () => {
    const ca = await context(cookies.client_admin);
    expect(ca.clients).toEqual([pick(a.c1)]);
    expect(ca.warehouses).toEqual([pick(a.w1)]);

    const cv = await context(cookies.client_viewer);
    expect(cv.clients).toEqual([pick(a.c2)]);
    expect(cv.warehouses).toEqual([pick(a.w2)]);
  });

  it("AC-19: no response field carries money or customer details", async () => {
    for (const role of ROLES) {
      const res = await api(h, cookies[role]).get("/api/v1/me/context").expect(200);
      const body = res.body as { clients: object[]; warehouses: object[] };
      // Strict schema: only clients, clientsTruncated, warehouses; rows only id, code, name.
      expect(meContextSchema.safeParse(res.body).success, role).toBe(true);
      expect(Object.keys(body).sort(), role).toEqual(["clients", "clientsTruncated", "warehouses"]);
      for (const row of [...body.clients, ...body.warehouses]) {
        expect(Object.keys(row).sort(), role).toEqual(["code", "id", "name"]);
      }
      expect(JSON.stringify(body), role).not.toMatch(/cents|price|cost|email|phone|address/i);
    }
  });

  it("AC-19: signed out gets 401; an admin without two factor gets 403 MFA_ENROLLMENT_REQUIRED", async () => {
    await api(h).get("/api/v1/me/context").expect(401);
    const res = await api(h, unenrolledAdmin).get("/api/v1/me/context").expect(403);
    expect(res.body.code).toBe("MFA_ENROLLMENT_REQUIRED");
  });

  it("AC-19: a pns_client cookie naming an org B client changes neither /me nor /me/context", async () => {
    for (const role of ["admin", "supervisor", "client_admin"] as const) {
      const plain = cookies[role];
      const forged = `${plain}; pns_client=${b.c1.id}`;
      const me = await api(h, plain).get("/api/v1/me").expect(200);
      const meForged = await api(h, forged).get("/api/v1/me").expect(200);
      expect(meForged.body, role).toEqual(me.body);
      const ctx = await api(h, plain).get("/api/v1/me/context").expect(200);
      const ctxForged = await api(h, forged).get("/api/v1/me/context").expect(200);
      expect(ctxForged.body, role).toEqual(ctx.body);
      expect(JSON.stringify(ctxForged.body), role).not.toContain(b.c1.id);
    }
  });

  it("AC-18: a read writes no audit row and no event", async () => {
    const counts = () =>
      h.owner.transaction(async (tx) => {
        const [audit] = await tx.select({ n: count() }).from(s.auditLog);
        const [outbox] = await tx.select({ n: count() }).from(s.outbox);
        return { audit: audit!.n, outbox: outbox!.n };
      });
    const before = await counts();
    for (const role of ROLES) await context(cookies[role]);
    expect(await counts()).toEqual(before);
  });

  // Keep this test last: it adds 498 clients to org A, which every test after it
  // would see.
  it("AC-18: at most 500 clients; clientsTruncated only when more exist", async () => {
    // Org A has 3 live clients; add 497 to reach exactly 500.
    const add = (from: number, to: number) =>
      h.owner.transaction((tx) =>
        tx.insert(s.clients).values(
          Array.from({ length: to - from }, (_, i) => ({
            orgId: a.org.id,
            warehouseId: a.w2.id,
            code: `BULK${String(from + i).padStart(4, "0")}`,
            name: `Bulk ${String(from + i).padStart(4, "0")}`,
          })),
        ),
      );
    await add(0, 497);
    const full = await context(cookies.admin);
    expect(full.clients).toHaveLength(500);
    expect(full.clientsTruncated).toBe(false);

    await add(497, 498);
    const over = await context(cookies.admin);
    expect(over.clients).toHaveLength(500);
    expect(over.clientsTruncated).toBe(true);
    // Name order: "Aardvark", "Bulk 0000".."Bulk 0497", "C1" fill the 500; "C2" is cut.
    expect(over.clients[0]).toEqual(pick(c5));
    expect(over.clients.at(-1)).toEqual(pick(a.c1));
    expect(over.clients.map((c) => c.id)).not.toContain(a.c2.id);
    // Archived rows still never count toward the list.
    const total = await h.owner.transaction(async (tx) => {
      const [r] = await tx
        .select({ n: count() })
        .from(s.clients)
        .where(sql`org_id = ${a.org.id} and archived_at is null and status <> 'archived'`);
      return r!.n;
    });
    expect(total).toBe(501);
  });
});
