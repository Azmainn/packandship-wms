import { Logger } from "@nestjs/common";
import { createDataProtection, Database } from "@pns/db";
import { createTestOrder, testBaseUrl, testKey } from "@pns/db/testing";
import { Client } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  api,
  type Harness,
  invitePerson,
  makeAdmin,
  makeOrg,
  ORIGIN,
  startHarness,
} from "../testing/harness";

// Integration: `x-signed-in-as`, the person a page was drawn for. All tabs of a browser share
// one session, so a page can outlive its person. The header can only refuse.
const baseUrl = testBaseUrl();
const ANOTHER = { status: 409, body: { code: "SIGNED_IN_AS_ANOTHER" } };
type Res = { status: number; body: Record<string, unknown> };

describe.skipIf(!baseUrl && !process.env.CI)("the person a page was drawn for", () => {
  let h: Harness;
  let o: Awaited<ReturnType<typeof makeOrg>>;
  let admin: { cookie: string; userId: string };
  let operator: { cookie: string; userId: string };
  let orderId: string;
  let pg: Client;

  /** A call of any kind as `cookie`, from a page drawn for `drawnFor`. */
  const send = (
    method: "get" | "post" | "patch",
    path: string,
    { cookie, drawnFor, body }: { cookie: string; drawnFor?: string; body?: object },
  ) => {
    const call = request(h.app.getHttpServer())
      [method](path)
      .set({
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "idempotency-key": crypto.randomUUID(),
        ...(cookie ? { cookie } : {}),
        ...(drawnFor === undefined ? {} : { "x-signed-in-as": drawnFor }),
      });
    return (method === "get" ? call : call.send(body ?? {})) as unknown as Promise<Res>;
  };
  /** How many rows every table of the app holds: a refusal leaves none. */
  const rows = async () => {
    const { rows: tables } = await pg.query<{ name: string }>(
      `select format('%I.%I', schemaname, tablename) as name from pg_tables
        where schemaname = 'public' order by 1`,
    );
    const counts: Record<string, number> = {};
    for (const { name } of tables) {
      const { rows: found } = await pg.query<{ n: number }>(
        `select count(*)::int as n from ${name}`,
      );
      counts[name] = found[0]!.n;
    }
    return counts;
  };

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    o = await makeOrg(h, "drawn");
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    admin = await makeAdmin(h, o.org.id, "admin@drawn.test");
    const person = await invitePerson(h, admin.cookie, {
      role: "operator",
      warehouseIds: [o.w1.id],
    });
    operator = { cookie: person.cookie, userId: person.body.userId };
    const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
    const db = new Database({ connectionString: h.tdb.appUrl, poolMax: 1, applicationName: "t" });
    const { rows: stores } = await pg.query<{ id: string }>(
      `insert into stores (org_id, client_id, channel, name, status)
       values ($1, $2, 'manual', 'Manual and CSV', 'active') returning id`,
      [o.org.id, o.c1.id],
    );
    const order = await db.withScope({ orgId: o.org.id, clientIds: "all", userId: null }, (tx) =>
      createTestOrder(tx, dp, { storeId: stores[0]!.id }),
    );
    await db.close();
    orderId = order.id;
  }, 120_000);
  afterAll(async () => {
    await pg?.end();
    await h?.close();
  });

  const calls = (): ["get" | "post" | "patch", string, object?][] => [
    ["get", "/api/v1/me"],
    ["get", "/api/v1/clients"],
    ["get", `/api/v1/orders/${orderId}/notes`],
    ["patch", `/api/v1/clients/${o.c1.id}`, { name: "Nope" }],
    [
      "post",
      `/api/v1/orders/${orderId}/notes`,
      { type: "internal", body: "Nope", visibleToClient: false },
    ],
    ["post", "/api/v1/clients", { name: "Nope", code: "NOPE" }],
    // One the operator may not do: refused before the policy asks, so no row blames them.
    ["get", "/api/v1/audit"],
  ];

  it("another person: every read and write is refused before anything else, and leaves no row", async () => {
    const before = await rows();
    for (const [now, drawnFor] of [
      [admin, operator.userId],
      [operator, admin.userId],
    ] as const) {
      for (const [method, path, body] of calls()) {
        const res = await send(method, path, {
          cookie: now.cookie,
          drawnFor,
          ...(body ? { body } : {}),
        });
        expect(res, `${method} ${path}`).toMatchObject(ANOTHER);
        expect(Object.keys(res.body).sort()).toEqual(["code", "message"]);
      }
    }
    expect(await rows()).toEqual(before);
  });

  it("a value that is no person at all is refused the same, and is never logged", async () => {
    const spies = (["log", "warn", "error"] as const).map((level) =>
      vi.spyOn(Logger.prototype, level),
    );
    const before = await rows();
    for (const drawnFor of [
      "",
      "zebulonquill",
      crypto.randomUUID(),
      admin.userId.toUpperCase(),
      `${admin.userId}, ${admin.userId}`,
      `${admin.userId}x`,
    ]) {
      for (const [method, path, body] of calls()) {
        const res = await send(method, path, {
          cookie: admin.cookie,
          drawnFor,
          ...(body ? { body } : {}),
        });
        expect(res, `${JSON.stringify(drawnFor)} ${path}`).toMatchObject(ANOTHER);
        expect(JSON.stringify(res.body)).not.toContain("zebulonquill");
      }
    }
    expect(await rows()).toEqual(before);
    expect(JSON.stringify(spies.map((spy) => spy.mock.calls))).not.toContain("zebulonquill");
    for (const spy of spies) spy.mockRestore();
  });

  it("the same person, and a page that says nothing, go on as before", async () => {
    for (const drawnFor of [admin.userId, undefined]) {
      const page = { cookie: admin.cookie, ...(drawnFor ? { drawnFor } : {}) };
      expect(await send("get", "/api/v1/me", page)).toMatchObject({
        status: 200,
        body: { id: admin.userId },
      });
      const saved = await send("patch", `/api/v1/clients/${o.c1.id}`, {
        ...page,
        body: { name: `Kept ${drawnFor ? 1 : 2}` },
      });
      expect(saved.status).toBe(200);
    }
    // It gives nothing either: what the role may not do stays forbidden.
    const mine = { cookie: operator.cookie, drawnFor: operator.userId };
    expect(await send("get", "/api/v1/audit", mine)).toMatchObject({ status: 403 });
  });

  it("without a session it is no way in, and public routes do not look at it", async () => {
    expect(await send("get", "/api/v1/me", { cookie: "", drawnFor: admin.userId })).toMatchObject({
      status: 401,
      body: { code: "UNAUTHENTICATED" },
    });
    const preview = await api(h, admin.cookie)
      .post("/api/v1/invites/preview", { token: "x" })
      .set("x-signed-in-as", "nobody");
    expect(preview.body).not.toMatchObject({ code: "SIGNED_IN_AS_ANOTHER" });
  });
});
