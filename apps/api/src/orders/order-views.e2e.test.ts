import { testBaseUrl } from "@pns/db/testing";
import { ROLES, type Role } from "@pns/domain";
import { SAVED_VIEWS_MAX, savedViewListSchema, savedViewResultSchema } from "@pns/shared";
import { Client } from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  api,
  type Harness,
  makeAdmin,
  makeOrg,
  makeRoles,
  ORIGIN,
  startHarness,
} from "../testing/harness";

// Integration (spec 0020 AC-17, AC-18, AC-22): saved views over HTTP, for all six roles over two
// orgs. A view is its owner's alone.
const baseUrl = testBaseUrl();
type Res = { status: number; body: Record<string, unknown> };

describe.skipIf(!baseUrl && !process.env.CI)("saved views over HTTP (spec 0020)", () => {
  let h: Harness;
  let pg: Client; // the owner login, unfiltered, for checks and fixtures
  let cookies: Record<Role, string>;
  let ids: Record<Role, string>;
  let orgId: string;
  let clientId: string;
  let adminB: string;

  const sql1 = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await pg.query<T>(text, params)).rows;
  const path = "/api/v1/orders/views";
  const get = (cookie: string) => api(h, cookie).get(path) as unknown as Promise<Res>;
  const create = (cookie: string, body: object) =>
    api(h, cookie).post(path, body) as unknown as Promise<Res>;
  const change = (cookie: string, id: string, body: object) =>
    request(h.app.getHttpServer())
      .patch(`${path}/${id}`)
      .set({ origin: ORIGIN, "sec-fetch-site": "same-origin", ...(cookie ? { cookie } : {}) })
      .send(body) as unknown as Promise<Res>;
  const remove = (cookie: string, id: string, body?: object) =>
    api(h, cookie).post(`${path}/${id}/delete`, body) as unknown as Promise<Res>;

  const plain = { tab: "ready", clientId: null };
  const listed = async (cookie: string) => {
    const res = await get(cookie);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return savedViewListSchema.parse(res.body).items;
  };
  const names = async (cookie: string) => (await listed(cookie)).map((view) => view.name);
  const save = async (cookie: string, name: string, params: object = plain) => {
    const res = await create(cookie, { name, params });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return savedViewResultSchema.parse(res.body).view;
  };
  const refusal = (res: Res) => [
    res.status,
    res.body.code,
    (res.body.details as { issues: { path: string }[] } | undefined)?.issues.map((i) => i.path),
  ];
  /** `count` views of a person, put there by the owner login. */
  const fill = (role: Role, count: number) =>
    sql1(
      `insert into saved_views (org_id, user_id, surface, name, params)
       select $1, $2, 'orders', 'View ' || n, '{"tab":"ready","clientId":null}'
         from generate_series(1, $3::int) n`,
      [orgId, ids[role], count],
    );

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    const a = await makeOrg(h, "vie-a");
    const b = await makeOrg(h, "vie-b");
    orgId = a.org.id;
    clientId = a.c1.id;
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    ({ cookies, ids } = await makeRoles(h, await makeAdmin(h, a.org.id, "admin@vie-a.test"), {
      supervisor: { warehouseIds: [a.w1.id] },
      operator: { warehouseIds: [a.w1.id] },
      client_admin: { clientIds: [a.c1.id] },
      client_viewer: { clientIds: [a.c2.id] },
    }));
    adminB = (await makeAdmin(h, b.org.id, "admin@vie-b.test")).cookie;
  }, 180_000);

  beforeEach(() => sql1("delete from saved_views"));

  afterAll(async () => {
    await pg?.end();
    await h?.close();
  });

  it("AC-22: every role keeps its own views, and nobody reads or changes another's", async () => {
    const mine = {} as Record<Role, string>;
    for (const role of ROLES) mine[role] = (await save(cookies[role], `Of ${role}`)).id;
    const other = await save(adminB, "Of admin");
    for (const role of ROLES) {
      expect(await names(cookies[role]), role).toEqual([`Of ${role}`]);
      const strangers = [...ROLES.filter((r) => r !== role).map((r) => mine[r]), other.id];
      for (const id of [...strangers, crypto.randomUUID()]) {
        const renamed = await change(cookies[role], id, { name: "Taken over" });
        expect(refusal(renamed), role).toEqual([404, "NOT_FOUND", undefined]);
        expect(refusal(await remove(cookies[role], id))).toEqual([404, "NOT_FOUND", undefined]);
      }
    }
    expect(await names(adminB)).toEqual(["Of admin"]);
    expect(await sql1("select name from saved_views order by name")).toEqual(
      [...ROLES, "admin"].sort().map((role) => ({ name: `Of ${role}` })),
    );
  });

  it("AC-22: signed out is 401 on every route", async () => {
    const id = crypto.randomUUID();
    for (const res of [
      await get(""),
      await create("", { name: "Mine", params: plain }),
      await change("", id, { name: "Mine" }),
      await remove("", id),
    ]) {
      expect(res.status).toBe(401);
    }
  });

  it("AC-17: saves, lists by name, renames, updates and deletes a view, and writes nothing else", async () => {
    const written = () =>
      sql1(`select (select count(*) from orders) as orders, (select count(*) from outbox) as outbox,
                   (select count(*) from order_events) as events,
                   (select count(*) from audit_log) as audit`);
    const before = await written();
    const cookie = cookies.operator;
    const params = {
      tab: "all",
      clientId,
      storeId: crypto.randomUUID(),
      range: "week",
      status: ["ON_HOLD", "NEW"],
      skuId: crypto.randomUUID(),
      onlySku: true,
    };
    const view = await save(cookie, "  beta ", params);
    expect(view).toMatchObject({ name: "beta", params: { ...params, status: ["NEW", "ON_HOLD"] } });
    await save(cookie, "Alpha");
    await save(cookie, "Gamma");
    expect(await names(cookie)).toEqual(["Alpha", "beta", "Gamma"]);

    const renamed = await change(cookie, view.id, { name: "Zeta" });
    expect(renamed.status).toBe(200);
    expect(savedViewResultSchema.parse(renamed.body).view).toMatchObject({
      name: "Zeta",
      params: view.params,
    });
    const updated = await change(cookie, view.id, { params: { tab: "hold", clientId: null } });
    // The new filters replace the old ones: nothing of those stays.
    expect((await listed(cookie)).at(-1)).toEqual(savedViewResultSchema.parse(updated.body).view);
    expect(savedViewResultSchema.parse(updated.body).view.params).toEqual({
      tab: "hold",
      clientId: null,
    });
    // Its own name in other letters is not taken.
    expect((await change(cookie, view.id, { name: "ZETA", params: plain })).status).toBe(200);

    const gone = await remove(cookie, view.id);
    expect([gone.status, gone.body]).toEqual([204, {}]);
    expect((await remove(cookie, view.id)).status).toBe(404);
    expect(await names(cookie)).toEqual(["Alpha", "Gamma"]);
    expect(await written()).toEqual(before);
  });

  it("AC-17: a name is taken in any letter case, for its own person only", async () => {
    await save(cookies.admin, "Morning");
    const second = await save(cookies.admin, "Evening");
    const taken = [409, "VIEW_NAME_TAKEN", undefined];
    expect(refusal(await create(cookies.admin, { name: "mORNING", params: plain }))).toEqual(taken);
    expect(refusal(await change(cookies.admin, second.id, { name: "MORNING" }))).toEqual(taken);
    await save(cookies.finance, "Morning");
  });

  it("AC-17: holds 20 views, also when two saves arrive at once", async () => {
    await fill("supervisor", SAVED_VIEWS_MAX - 1);
    const both = await Promise.all(
      ["One", "Two"].map((name) => create(cookies.supervisor, { name, params: plain })),
    );
    expect(both.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(both.find((res) => res.status === 409)!.body.code).toBe("VIEW_LIMIT_REACHED");
    expect(await names(cookies.supervisor)).toHaveLength(SAVED_VIEWS_MAX);
    // The others are not counted with it, and a full list can still be changed.
    await save(cookies.operator, "Mine");
    const [first] = await listed(cookies.supervisor);
    expect((await change(cookies.supervisor, first!.id, { name: "Renamed" })).status).toBe(200);
    await remove(cookies.supervisor, first!.id);
    await save(cookies.supervisor, "Room again");
  });

  it("AC-17, AC-18: refuses a wrong body at its field, also one with the words of a search", async () => {
    const id = (await save(cookies.admin, "Kept")).id;
    const invalid = (at: string) => [422, "VALIDATION_FAILED", [at]];
    for (const [name, params, at] of [
      ["", plain, "name"],
      ["   ", plain, "name"],
      ["x".repeat(41), plain, "name"],
      ["two\nlines", plain, "name"],
      ["zero\u200bwidth", plain, "name"],
      ["nul\u0000", plain, "name"],
      ["Words", { ...plain, text: "marked" }, "params"],
      ["Words", { tab: "ready" }, "params.clientId"],
      ["Words", { clientId: null }, "params.tab"],
      ["Words", { ...plain, tab: "new" }, "params.tab"],
      ["Words", { ...plain, storeId: "x" }, "params.storeId"],
      ["Words", { ...plain, skuId: "x" }, "params.skuId"],
      ["Words", { ...plain, onlySku: true }, "params.onlySku"],
      ["Words", { ...plain, skuId: clientId, onlySku: false }, "params.onlySku"],
      ["Words", { ...plain, skuId: clientId, onlySku: "true" }, "params.onlySku"],
      ["Words", { ...plain, range: "lifetime" }, "params.range"],
      ["Words", { ...plain, status: ["NEW"] }, "params.status"],
      ["Words", { ...plain, tab: "all", status: ["PAID"] }, "params.status"],
      ["Words", { ...plain, tab: "all", status: [] }, "params.status"],
      ["Words", { ...plain, reason: "outside_area" }, "params.reason"],
      ["Words", { ...plain, tab: "all", reason: "abroad" }, "params.reason"],
    ] as const) {
      const said = JSON.stringify([name, params]);
      expect(refusal(await create(cookies.admin, { name, params })), said).toEqual(invalid(at));
      const edit = at === "name" ? { name } : { params };
      expect(refusal(await change(cookies.admin, id, edit)), said).toEqual(invalid(at));
    }
    for (const body of [{}, { userId: ids.finance, name: "x" }, { surface: "orders", name: "x" }]) {
      expect(refusal(await change(cookies.admin, id, body))).toEqual(invalid(""));
    }
    // Whose it is never comes from the body.
    const forged = { name: "Forged", params: plain, userId: ids.finance };
    expect(refusal(await create(cookies.admin, forged))).toEqual(invalid(""));
    expect((await remove(cookies.admin, id, { name: "x" })).status).toBe(422);
    // Exactly at the limit, and an id of nobody: both are fine.
    await save(cookies.admin, "y".repeat(40), { ...plain, storeId: crypto.randomUUID() });
    expect(await names(cookies.admin)).toEqual(["Kept", "y".repeat(40)]);
    // Spec 0022 AC-6: a view keeps the reason.
    const abroad = { ...plain, tab: "all", reason: "outside_area" };
    expect((await change(cookies.admin, id, { params: abroad })).status).toBe(200);
    expect((await listed(cookies.admin)).find((view) => view.id === id)!.params).toEqual(abroad);
  });

  it("AC-18: drops a stored part that no longer parses, and keeps the rest", async () => {
    const store = crypto.randomUUID();
    for (const [name, params] of [
      ["1", { tab: "packed", clientId: "x", storeId: store, range: "year", text: "marked" }],
      ["2", { tab: "all", clientId, status: ["PAID"], skuId: 5 }],
      ["3", { tab: "hold", clientId: null, status: ["NEW"] }],
      ["4", {}],
      ["5", { tab: "ready", clientId: null, reason: "outside_area" }],
      ["6", { tab: "all", clientId: null, reason: "abroad" }],
      ["7", { ...plain, onlySku: true }],
      ["8", { ...plain, skuId: "x", onlySku: true }],
      ["9", { ...plain, skuId: store, onlySku: "yes" }],
    ] as const) {
      await sql1(
        `insert into saved_views (org_id, user_id, surface, name, params)
         values ($1, $2, 'orders', $3, $4)`,
        [orgId, ids.client_admin, name, JSON.stringify(params)],
      );
    }
    const res = await get(cookies.client_admin);
    expect(res.status).toBe(200);
    expect((res.body.items as { params: object }[]).map((view) => view.params)).toEqual([
      { tab: "ready", clientId: null, storeId: store },
      { tab: "all", clientId },
      { tab: "hold", clientId: null },
      plain,
      plain,
      { ...plain, tab: "all" },
      plain,
      plain,
      { ...plain, skuId: store },
    ]);
  });
});
