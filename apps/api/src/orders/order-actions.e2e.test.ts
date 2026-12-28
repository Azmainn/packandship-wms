import { inspect } from "node:util";
import { Logger } from "@nestjs/common";
import type { Database, DataProtection } from "@pns/db";
import { createTestOrder, ensureTestStockLocation, testBaseUrl } from "@pns/db/testing";
import { can, type HoldReason, ROLES, type Role } from "@pns/domain";
import {
  DECLINE_REASON_MAX,
  ORDER_BULK_MAX,
  orderBulkResultSchema,
  orderCountsSchema,
  orderDetailSchema,
  orderListSchema,
  orderNotesClientPageSchema,
  orderNotesPageSchema,
  PICKED_HOLD_REASONS,
} from "@pns/shared";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RequestAuth } from "../auth/request-auth";
import {
  api,
  enrollTwoFactor,
  type Harness,
  invitePerson,
  makeAdmin,
  makeOrg,
  makeRoles,
  startHarness,
} from "../testing/harness";

// Integration (spec 0023, PR 1): the seven routes that stop an order and end the stop, for all
// six roles and across the wall between clients. How a declined request puts a hold back is
// tested in `@pns/db`. Every made up word a person types holds PRIVATE, so a leak is easy to find.
const baseUrl = testBaseUrl();

type Org = Awaited<ReturnType<typeof makeOrg>>;
type Res = { status: number; body: Record<string, unknown> };
type Fixture = Parameters<typeof createTestOrder>[2];

const NOT_FOUND = { code: "NOT_FOUND", message: "Order not found" };
const WORDS = "Zebulon asked us to stop";
const PRIVATE = /zebulon/i;

describe.skipIf(!baseUrl && !process.env.CI)("order actions over the API (spec 0023)", () => {
  let h: Harness;
  let a: Org;
  let b: Org;
  let pg: Client; // the owner login, unfiltered, for checks and fixtures
  let dp: DataProtection;
  let cookies: Record<Role, string>;
  let ids: Record<Role, string>;
  let adminB: string;
  const stores: Record<string, string> = {};

  const sql1 = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await pg.query<T>(text, params)).rows;
  const post = (
    cookie: string,
    path: string,
    body: object,
    key: string | null = crypto.randomUUID(),
  ) => {
    const req = api(h, cookie).post(`/api/v1/orders/${path}`, body);
    return (key === null ? req : req.set("idempotency-key", key)) as unknown as Promise<Res>;
  };
  const get = (cookie: string, path: string) =>
    api(h, cookie).get(`/api/v1/orders/${path}`) as unknown as Promise<Res>;
  const make = async (options: Partial<Fixture> = {}, clientId = a.c1.id) => {
    const { id, orderVersion } = await h.owner.transaction((tx) =>
      createTestOrder(tx, dp, { storeId: stores[clientId]!, ...options }),
    );
    return { id, expectedVersion: orderVersion };
  };
  const requested = (clientId = a.c1.id) =>
    make({ status: "ON_HOLD", holdReason: "cancellation_requested", noteBody: WORDS }, clientId);
  const cancelled = async () => {
    const order = await make({ status: "READY_TO_SHIP" });
    const { expectedVersion } = order;
    const res = await post(cookies.admin, `${order.id}/cancel`, { expectedVersion, reason: WORDS });
    expect(res.status).toBe(200);
    return { id: order.id, expectedVersion: orderDetailSchema.parse(res.body).orderVersion };
  };

  /** Everything an action could touch, so "writes nothing" is one comparison. */
  const written = async (orderId: string) => ({
    order: await sql1("select * from orders where id = $1", [orderId]),
    events: await sql1("select * from order_events where order_id = $1 order by id", [orderId]),
    notes: await sql1("select * from order_notes where order_id = $1 order by id", [orderId]),
    audit: await sql1("select * from audit_log where target_id = $1 order by id", [orderId]),
    outbox: await sql1("select id from outbox where payload->>'orderId' = $1 order by id", [
      orderId,
    ]),
  });
  /** An order's notes as this role reads them, newest first. */
  const notesOf = async (role: Role, orderId: string) => {
    const { body } = await get(cookies[role], `${orderId}/notes`);
    const schema = role.startsWith("client") ? orderNotesClientPageSchema : orderNotesPageSchema;
    return schema.parse(body).items.map(({ type, text }) => [type, text]);
  };
  const issues = (res: Res) =>
    (res.body.details as { issues: { path: string; code: string }[] }).issues;
  const ok = (res: Res) => {
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return orderDetailSchema.parse(res.body);
  };
  const results = (res: Res) => {
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return orderBulkResultSchema.parse(res.body).results;
  };

  /** Every route: who may call it, and an order it works on with the body that does. */
  type Target = { id: string; expectedVersion: number };
  const ROUTES: {
    name: string;
    action: Parameters<typeof can>[1];
    make: (clientId?: string) => Promise<Target>;
    send: (cookie: string, order: Target, key?: string | null) => Promise<Res>;
    status: string;
  }[] = [
    {
      name: "hold",
      action: "orders.hold",
      make: (clientId) => make({ status: "NEW" }, clientId),
      send: (cookie, { id }, key) =>
        post(cookie, `${id}/hold`, { reason: "address_problem", note: WORDS }, key),
      status: "ON_HOLD",
    },
    {
      name: "release",
      action: "orders.release",
      make: (clientId) => make({ status: "ON_HOLD" }, clientId),
      send: (cookie, { id, expectedVersion }, key) =>
        post(cookie, `${id}/release`, { expectedVersion, note: WORDS }, key),
      status: "NEW",
    },
    {
      name: "cancel",
      action: "orders.cancel",
      make: (clientId) => make({}, clientId),
      send: (cookie, { id, expectedVersion }, key) =>
        post(cookie, `${id}/cancel`, { expectedVersion, reason: WORDS }, key),
      status: "CANCELLED",
    },
    {
      name: "request",
      action: "orders.request_cancel",
      make: (clientId) => make({}, clientId),
      send: (cookie, { id }, key) =>
        post(cookie, `${id}/cancellation-request`, { message: WORDS }, key),
      status: "ON_HOLD",
    },
    {
      name: "decline",
      action: "orders.cancel",
      make: (clientId) => requested(clientId),
      send: (cookie, { id, expectedVersion }, key) =>
        post(cookie, `${id}/cancellation-request/decline`, { expectedVersion, reason: WORDS }, key),
      status: "NEW",
    },
  ];
  const BULK: Pick<(typeof ROUTES)[number], "name" | "action" | "make" | "send">[] = [
    {
      name: "bulk hold",
      action: "orders.hold",
      make: (clientId) => make({}, clientId),
      send: (cookie, { id }, key) =>
        post(cookie, "bulk/hold", { orderIds: [id], reason: "other", note: WORDS }, key),
    },
    {
      name: "bulk release",
      action: "orders.release",
      make: (clientId) => make({ status: "ON_HOLD" }, clientId),
      send: (cookie, order, key) => post(cookie, "bulk/release", { orders: [order] }, key),
    },
  ];

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    a = await makeOrg(h, "act-a");
    b = await makeOrg(h, "act-b");
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    const { DATA_PROTECTION } = await import("../infra.module.js");
    dp = h.app.get<DataProtection>(DATA_PROTECTION);
    for (const [org, client] of [
      [a, a.c1],
      [a, a.c2],
      [b, b.c1],
    ] as const) {
      await sql1("update clients set status = 'active', shipping_only = true where id = $1", [
        client.id,
      ]);
      const [store] = await sql1<{ id: string }>(
        `insert into stores (org_id, client_id, channel, name)
         values ($1, $2, 'manual', 'Manual and CSV') returning id`,
        [org.org.id, client.id],
      );
      stores[client.id] = store!.id;
      await sql1("insert into skus (org_id, client_id, sku, name) values ($1, $2, 'TEE', 'Tee')", [
        org.org.id,
        client.id,
      ]);
    }
    ({ cookies, ids } = await makeRoles(h, await makeAdmin(h, a.org.id, "admin@act-a.test"), {
      supervisor: { warehouseIds: [a.w1.id] },
      operator: { warehouseIds: [a.w1.id] },
      client_admin: { clientIds: [a.c1.id] },
      client_viewer: { clientIds: [a.c1.id] },
    }));
    adminB = (await makeAdmin(h, b.org.id, "admin@act-b.test")).cookie;
  }, 180_000);

  afterAll(async () => {
    await pg?.end();
    await h?.close();
  });

  describe("AC-1, AC-13: roles and isolation", () => {
    it("each route works for exactly the roles that hold its action", async () => {
      const allowed: Record<string, Role[]> = {};
      for (const route of ROUTES) {
        for (const role of ROLES.filter((r) => can(r, route.action))) {
          const order = await route.make();
          const detail = ok(await route.send(cookies[role], order));
          expect(detail, `${route.name} ${role}`).toMatchObject({
            id: order.id,
            status: route.status,
          });
          const [event] = await sql1(
            `select actor_user_id, client_id from order_events
             where order_id = $1 order by order_version desc limit 1`,
            [order.id],
          );
          expect(event).toEqual({ actor_user_id: ids[role], client_id: a.c1.id });
          (allowed[route.name] ??= []).push(role);
        }
      }
      for (const route of BULK) {
        for (const role of ROLES.filter((r) => can(r, route.action))) {
          const order = await route.make();
          expect(results(await route.send(cookies[role], order))).toEqual([
            { orderId: order.id, result: "ok" },
          ]);
          (allowed[route.name] ??= []).push(role);
        }
      }
      expect(allowed).toEqual({
        hold: ["admin", "supervisor", "operator"],
        release: ["admin", "supervisor"],
        cancel: ["admin", "supervisor"],
        request: ["client_admin"],
        decline: ["admin", "supervisor"],
        "bulk hold": ["admin", "supervisor", "operator"],
        "bulk release": ["admin", "supervisor"],
      });
    });

    it("every other role gets 403 and an authz.denied row, before anything is said", async () => {
      for (const { name, action, make: target, send } of [...ROUTES, ...BULK]) {
        const order = await target();
        const before = await written(order.id);
        for (const role of ROLES.filter((r) => !can(r, action))) {
          for (const res of [
            await send(cookies[role], order),
            await send(cookies[role], { id: crypto.randomUUID(), expectedVersion: 0 }, null),
          ]) {
            expect([res.status, res.body.code], `${name} ${role}`).toEqual([403, "FORBIDDEN"]);
          }
          const denied = await sql1(
            `select 1 from audit_log where action = 'authz.denied' and actor_user_id = $1
             and details->>'action' = $2`,
            [ids[role], action],
          );
          expect(denied.length, `${name} ${role}`).toBeGreaterThan(0);
        }
        expect(await written(order.id)).toEqual(before);
      }
    });

    it("an order outside the caller's scope is the same 404 as one that does not exist", async () => {
      for (const { name, action, make: target, send } of [...ROUTES, ...BULK]) {
        const [own, second, foreign] = [
          await target(),
          await target(a.c2.id),
          await target(b.c1.id),
        ];
        const orders = [own, second, foreign];
        const before = [];
        for (const { id } of orders) before.push(await written(id));
        const nobody = { id: crypto.randomUUID(), expectedVersion: 1 };
        const callers: [string, Role, Target[]][] = [
          [cookies.admin, "admin", [foreign, nobody]],
          [adminB, "admin", [own, second, nobody]],
          ...(["supervisor", "operator", "client_admin"] as const).map(
            (role): [string, Role, Target[]] => [cookies[role], role, [second, foreign, nobody]],
          ),
        ];
        for (const [cookie, role, hidden] of callers) {
          if (!can(role, action)) continue;
          for (const order of hidden) {
            const res = await send(cookie, order);
            if (name.startsWith("bulk")) {
              expect(results(res)).toEqual([{ orderId: order.id, result: "NOT_FOUND" }]);
            } else {
              expect([res.status, res.body], `${name} ${role}`).toEqual([404, NOT_FOUND]);
            }
          }
        }
        const after = [];
        for (const { id } of orders) after.push(await written(id));
        expect(after, name).toEqual(before);
      }
    });

    it("signed out is 401; an admin without two factor is 403", async () => {
      const { cookie } = await invitePerson(h, cookies.admin, { role: "admin" });
      for (const { make: target, send } of [...ROUTES, ...BULK]) {
        const order = await target();
        const before = await written(order.id);
        expect((await send("", order)).status).toBe(401);
        expect((await send(cookie, order)).body.code).toBe("MFA_ENROLLMENT_REQUIRED");
        expect(await written(order.id)).toEqual(before);
      }
    });
  });

  describe("what the caller sends", () => {
    it("AC-11: every route needs its idempotency key", async () => {
      for (const { action, make: target, send } of [...ROUTES, ...BULK]) {
        const order = await target();
        const before = await written(order.id);
        const role = can("admin", action) ? "admin" : "client_admin";
        for (const key of [null, "", "not-a-uuid"]) {
          const res = await send(cookies[role], order, key);
          expect([res.status, issues(res)[0]!.path]).toEqual([422, "idempotency-key"]);
        }
        expect(await written(order.id)).toEqual(before);
      }
    });

    it("a wrong or unknown field is a 422 at its path, without its value", async () => {
      const order = await requested();
      const { id, expectedVersion } = order;
      const before = await written(id);
      const long = "Zebulon".repeat(300);
      const some = { id, expectedVersion };
      const cases: [string, object, string][] = [
        [`${id}/hold`, {}, "reason"],
        [`${id}/hold`, { reason: "cancellation_requested" }, "reason"],
        [`${id}/hold`, { reason: "Zebulon" }, "reason"],
        [`${id}/hold`, { reason: "other", note: long }, "note"],
        [`${id}/hold`, { reason: "other", note: "Zebulon\u0000" }, "note"],
        [`${id}/hold`, { reason: "other", note: WORDS, showToClient: "yes" }, "showToClient"],
        [`${id}/hold`, { reason: "stock_problem", expectedVersion: 0 }, "expectedVersion"],
        [`${id}/hold`, { reason: "stock_problem", status: "NEW" }, ""],
        [`${id}/release`, {}, "expectedVersion"],
        [`${id}/release`, { expectedVersion, note: long }, "note"],
        [`${id}/cancel`, { reason: WORDS }, "expectedVersion"],
        [`${id}/cancel`, { expectedVersion, reason: long }, "reason"],
        [`${id}/cancellation-request/decline`, { reason: WORDS }, "expectedVersion"],
        [`${id}/cancellation-request/decline`, { expectedVersion }, "reason"],
        [`${id}/cancellation-request/decline`, { expectedVersion, reason: " \n" }, "reason"],
        [
          `${id}/cancellation-request/decline`,
          { expectedVersion, reason: "x".repeat(DECLINE_REASON_MAX + 1) },
          "reason",
        ],
        ["bulk/hold", { orderIds: [], reason: "stock_problem" }, "orderIds"],
        ["bulk/hold", { orderIds: [id, id.toUpperCase()], reason: "stock_problem" }, "orderIds"],
        ["bulk/hold", { orderIds: ["Zebulon"], reason: "stock_problem" }, "orderIds.0"],
        [
          "bulk/hold",
          {
            orderIds: Array.from({ length: ORDER_BULK_MAX + 1 }, () => crypto.randomUUID()),
            reason: "stock_problem",
          },
          "orderIds",
        ],
        ["bulk/release", { orders: [] }, "orders"],
        ["bulk/release", { orders: [some, some] }, "orders"],
        ["bulk/release", { orders: [{ id }] }, "orders.0.expectedVersion"],
        ["bulk/release", { orders: [some], note: WORDS }, ""],
      ];
      for (const [path, body, at] of cases) {
        const res = await post(cookies.admin, path, body);
        expect([res.status, res.body.code], `${path} ${at}`).toEqual([422, "VALIDATION_FAILED"]);
        expect(issues(res).map((i) => i.path)).toEqual([at]);
        expect(JSON.stringify(res.body)).not.toMatch(PRIVATE);
      }
      const free = await make();
      for (const message of [undefined, "", "  ", "\u200b", long]) {
        const res = await post(cookies.client_admin, `${free.id}/cancellation-request`, {
          message,
        });
        expect([res.status, issues(res)[0]!.path]).toEqual([422, "message"]);
      }
      expect(await written(id)).toEqual(before);
      expect((await post(cookies.admin, "nope/hold", { reason: "other" })).status).toBe(400);
    });
  });

  describe("AC-2: hold", () => {
    it("takes every reason a person can pick; the client reads the note only when shown", async () => {
      expect(PICKED_HOLD_REASONS).toHaveLength(6);
      for (const reason of PICKED_HOLD_REASONS) {
        for (const showToClient of [undefined, true]) {
          const { id } = await make({ status: "READY_TO_SHIP" });
          const body = { reason, note: WORDS, showToClient };
          const order = ok(await post(cookies.operator, `${id}/hold`, body));
          expect(order).toMatchObject({
            status: "ON_HOLD",
            hold: { reason, by: { kind: "staff", name: "Person" } },
          });
          expect(await notesOf("operator", id)).toEqual([["hold_reason", WORDS]]);
          expect(await notesOf("client_viewer", id)).toEqual(
            showToClient ? [["hold_reason", WORDS]] : [],
          );
          const { events, audit } = await written(id);
          expect(events.filter((e) => e.command === "hold")).toHaveLength(1);
          expect(audit.filter((row) => row.action === "order.held")).toMatchObject([
            { actor_user_id: ids.operator, details: { reason } },
          ]);
        }
      }
    });

    it("works without words, except for `other`", async () => {
      const { id } = await make();
      const before = await written(id);
      for (const note of [undefined, "", " \n ", "\u200b"]) {
        for (const [path, body] of [
          [`${id}/hold`, {}],
          ["bulk/hold", { orderIds: [id] }],
        ] as const) {
          const res = await post(cookies.admin, path, { ...body, reason: "other", note });
          expect([res.status, res.body.code]).toEqual([422, "NOTE_REQUIRED"]);
        }
      }
      expect(await written(id)).toEqual(before);
      ok(await post(cookies.admin, `${id}/hold`, { reason: "stock_problem", note: "  " }));
      expect(await notesOf("admin", id)).toEqual([["hold_reason", null]]);
    });

    it("AC-2, AC-4, AC-5: Awaiting stock works too; a hold may name the version the person saw", async () => {
      await sql1("update clients set shipping_only = false where id = $1", [a.c2.id]);
      await h.owner.transaction((tx) =>
        ensureTestStockLocation(tx, { id: a.w2.id, orgId: a.org.id }),
      );
      const { id, expectedVersion } = await make({ status: "AWAITING_STOCK" }, a.c2.id);
      const hold = (version: number) =>
        post(cookies.admin, `${id}/hold`, {
          reason: "other",
          note: WORDS,
          expectedVersion: version,
        });
      const stale = await hold(expectedVersion + 5);
      expect([stale.status, stale.body.code]).toEqual([409, "ORDER_VERSION_CONFLICT"]);
      expect(ok(await hold(expectedVersion)).status).toBe("ON_HOLD");
      const again = await post(cookies.admin, `${id}/hold`, { reason: "stock_problem" });
      expect([again.status, again.body.code]).toEqual([409, "ILLEGAL_TRANSITION"]);

      const other = await make({ status: "AWAITING_STOCK" }, a.c2.id);
      const body = { expectedVersion: other.expectedVersion, reason: WORDS };
      expect(ok(await post(cookies.admin, `${other.id}/cancel`, body)).status).toBe("CANCELLED");
      const third = await make({ status: "AWAITING_STOCK" }, a.c2.id);
      const { cookie } = await enrollTwoFactor(
        h,
        (await invitePerson(h, cookies.admin, { role: "client_admin", clientIds: [a.c2.id] }))
          .cookie,
      );
      const asked = await post(cookie, `${third.id}/cancellation-request`, { message: WORDS });
      expect(ok(asked).hold!.reason).toBe("cancellation_requested");
      await sql1("update clients set shipping_only = true where id = $1", [a.c2.id]);
    });
  });

  describe("AC-3: release", () => {
    it("sends the order where its checks say, with an OK to dispatch note when there are words", async () => {
      const ready = await make({ status: "READY_TO_SHIP" });
      const held = ok(
        await post(cookies.admin, `${ready.id}/hold`, { reason: "payment_or_fraud_check" }),
      );
      const { orderVersion: expectedVersion } = held;
      const res = await post(cookies.supervisor, `${ready.id}/release`, {
        expectedVersion,
        note: WORDS,
        showToClient: true,
      });
      expect(ok(res)).toMatchObject({ status: "READY_TO_SHIP", hold: null });
      expect((await notesOf("client_admin", ready.id))[0]).toEqual(["ok_to_dispatch", WORDS]);
      const { audit } = await written(ready.id);
      expect(audit.filter((row) => row.action === "order.released")).toHaveLength(1);

      const fresh = await make({ status: "ON_HOLD" });
      const body = { expectedVersion: fresh.expectedVersion, note: " ", showToClient: true };
      expect(ok(await post(cookies.admin, `${fresh.id}/release`, body)).status).toBe("NEW");
      expect(await notesOf("admin", fresh.id)).toHaveLength(1);
      const twice = await post(cookies.admin, `${fresh.id}/release`, {
        expectedVersion: fresh.expectedVersion + 1,
      });
      expect([twice.status, twice.body.code]).toEqual([409, "ILLEGAL_TRANSITION"]);
    });

    it("never clears a request that arrived after the person looked", async () => {
      const { id, expectedVersion } = await make({ status: "ON_HOLD" });
      ok(await post(cookies.client_admin, `${id}/cancellation-request`, { message: WORDS }));
      const before = await written(id);
      const res = await post(cookies.admin, `${id}/release`, { expectedVersion });
      expect([res.status, res.body.code, res.body.details]).toEqual([
        409,
        "ORDER_VERSION_CONFLICT",
        { currentVersion: expectedVersion + 1 },
      ]);
      const [bulk] = results(
        await post(cookies.admin, "bulk/release", { orders: [{ id, expectedVersion }] }),
      );
      expect(bulk!.result).toBe("ORDER_VERSION_CONFLICT");
      expect(await written(id)).toEqual(before);
    });
  });

  it("AC-3: an open request is confirmed or declined, never released", async () => {
    const [order, plain] = [await requested(), await make({ status: "ON_HOLD" })];
    const before = await written(order.id);
    const { expectedVersion } = order;
    const res = await post(cookies.admin, `${order.id}/release`, { expectedVersion, note: WORDS });
    expect([res.status, res.body.code]).toEqual([409, "ORDER_CANCELLATION_PENDING"]);
    expect(
      results(await post(cookies.supervisor, "bulk/release", { orders: [order, plain] })),
    ).toEqual([
      { orderId: order.id, result: "ORDER_CANCELLATION_PENDING" },
      { orderId: plain.id, result: "ok" },
    ]);
    expect(await written(order.id)).toEqual(before);
  });

  describe("AC-4: cancel", () => {
    it("needs a reason in words, tells the stock module once, and is final", async () => {
      for (const status of ["NEW", "READY_TO_SHIP", "ON_HOLD"] as const) {
        const { id, expectedVersion } = await make({ status });
        for (const reason of [undefined, "", "  "]) {
          const res = await post(cookies.admin, `${id}/cancel`, { expectedVersion, reason });
          expect([res.status, res.body.code]).toEqual([422, "REASON_REQUIRED"]);
        }
        const stale = { expectedVersion: expectedVersion + 1, reason: WORDS };
        expect((await post(cookies.admin, `${id}/cancel`, stale)).body.code).toBe(
          "ORDER_VERSION_CONFLICT",
        );
        const body = { expectedVersion, reason: WORDS };
        expect(ok(await post(cookies.supervisor, `${id}/cancel`, body)).status).toBe("CANCELLED");
        expect((await notesOf("admin", id))[0]).toEqual(["cancellation", WORDS]);
        const events = await sql1(
          "select 1 from outbox where type = 'order.cancelled' and payload->>'orderId' = $1",
          [id],
        );
        expect(events).toHaveLength(1);
        const { audit } = await written(id);
        expect(audit.filter((row) => row.action === "order.cancelled")).toMatchObject([
          { actor_user_id: ids.supervisor, details: { fromStatus: status } },
        ]);
      }
    });

    it("no route opens a cancelled order again", async () => {
      const order = await cancelled();
      const before = await written(order.id);
      for (const { name, action, send } of ROUTES) {
        const cookie = cookies[can("admin", action) ? "admin" : "client_admin"];
        const res = await send(cookie, order);
        expect([res.status, res.body.code], name).toEqual([
          409,
          name === "decline" ? "NO_OPEN_REQUEST" : "ILLEGAL_TRANSITION",
        ]);
      }
      for (const { name, send } of BULK) {
        const [row] = results(await send(cookies.admin, order));
        expect(row!.result, name).toBe("ILLEGAL_TRANSITION");
      }
      expect(await written(order.id)).toEqual(before);
    });
  });

  describe("AC-5 to AC-7: a client's request and its answer", () => {
    const ask = (id: string, key?: string) =>
      post(cookies.client_admin, `${id}/cancellation-request`, { message: WORDS }, key);

    it("AC-5: puts the order on hold with the client's words, once", async () => {
      for (const status of ["NEW", "READY_TO_SHIP", "ON_HOLD"] as const) {
        const { id } = await make({ status });
        const order = ok(await ask(id));
        expect(order).toMatchObject({
          status: "ON_HOLD",
          hold: { reason: "cancellation_requested", by: { kind: "client" } },
        });
        for (const role of ["operator", "client_viewer"] as const) {
          expect((await notesOf(role, id))[0]).toEqual(["cancellation_request", WORDS]);
        }
        const before = await written(id);
        const again = await ask(id);
        expect([again.status, again.body.code]).toEqual([409, "ALREADY_REQUESTED"]);
        expect(await written(id)).toEqual(before);
      }
    });

    it("AC-7: staff see which hold a decline puts back; a client never does", async () => {
      const seen = async (role: Role, id: string) =>
        ok(await get(cookies[role], id)).hold!.replaced;
      const { id } = await make({ status: "ON_HOLD", holdReason: "payment_or_fraud_check" });
      expect(await seen("admin", id)).toBeUndefined(); // Not a request yet.
      const asked = await ask(id);
      expect(ok(asked).hold!.replaced).toBeUndefined();
      // The raw answer: not even an empty field tells a client that there is something.
      const raw = await get(cookies.client_admin, id);
      expect(raw.body.hold).not.toHaveProperty("replaced");
      for (const role of ROLES) {
        expect(await seen(role, id), role).toBe(
          role.startsWith("client") ? undefined : "payment_or_fraud_check",
        );
      }
      const { orderVersion: expectedVersion } = ok(asked);
      const path = `${id}/cancellation-request/decline`;
      const back = ok(await post(cookies.admin, path, { expectedVersion, reason: WORDS }));
      expect(back.hold!.reason).toBe("payment_or_fraud_check");
      expect(back.hold).not.toHaveProperty("replaced");
      // An order that was not on hold before has none.
      const free = await make();
      ok(await ask(free.id));
      expect(await seen("admin", free.id)).toBeUndefined();
    });

    it("AC-6: a cancel without a reason takes the client's words, also when it is repeated", async () => {
      const { id, expectedVersion } = await make({ status: "ON_HOLD" });
      ok(await ask(id));
      const key = crypto.randomUUID();
      const confirm = () =>
        post(cookies.supervisor, `${id}/cancel`, { expectedVersion: expectedVersion + 1 }, key);
      const first = await confirm();
      expect(ok(first).status).toBe("CANCELLED");
      expect((await notesOf("admin", id))[0]).toEqual(["cancellation", WORDS]);
      const before = await written(id);
      expect((await confirm()).body).toEqual(first.body);
      expect(await written(id)).toEqual(before);
    });

    it("AC-7: a declined request brings the earlier hold back, and the client reads why", async () => {
      const cases: [Partial<Fixture>, string, HoldReason | null][] = [
        [
          { status: "ON_HOLD", holdReason: "payment_or_fraud_check" },
          "ON_HOLD",
          "payment_or_fraud_check",
        ],
        [{ status: "READY_TO_SHIP" }, "READY_TO_SHIP", null],
      ];
      for (const [options, status, reason] of cases) {
        const { id } = await make(options);
        const { orderVersion: expectedVersion } = ok(await ask(id));
        const path = `${id}/cancellation-request/decline`;
        const body = { expectedVersion, reason: "Zebulon already packed it" };
        const stale = await post(cookies.admin, path, { ...body, expectedVersion: 1 });
        expect([stale.status, stale.body.code]).toEqual([409, "ORDER_VERSION_CONFLICT"]);
        const order = ok(await post(cookies.supervisor, path, body));
        expect([order.status, order.hold?.reason ?? null]).toEqual([status, reason]);
        expect(await notesOf("client_viewer", id)).toEqual(
          expect.arrayContaining([
            ["customer_issue", "Cancellation declined: Zebulon already packed it"],
            ["cancellation_request", WORDS],
          ]),
        );
        const { orderVersion } = order;
        const none = await post(cookies.admin, path, { ...body, expectedVersion: orderVersion });
        expect([none.status, none.body.code]).toEqual([409, "NO_OPEN_REQUEST"]);
        // The client may ask again.
        expect(ok(await ask(id)).hold!.reason).toBe("cancellation_requested");
      }
      const { id, expectedVersion } = await requested();
      const longest = { expectedVersion, reason: "x".repeat(DECLINE_REASON_MAX) };
      ok(await post(cookies.admin, `${id}/cancellation-request/decline`, longest));
    });
  });

  it("AC-11: the same key answers the first result and changes nothing; keys are per action", async () => {
    for (const { name, action, make: target, send } of [...ROUTES, ...BULK]) {
      const cookie = cookies[can("admin", action) ? "admin" : "client_admin"];
      const order = await target();
      const key = crypto.randomUUID();
      const answers = await Promise.all([1, 2, 3].map(() => send(cookie, order, key)));
      const before = await written(order.id);
      answers.push(await send(cookie, order, key.toUpperCase()));
      for (const res of answers) {
        expect([res.status, res.body], name).toEqual([200, answers[0]!.body]);
      }
      expect(await written(order.id)).toEqual(before);
      const [stored] = await sql1<{ request_key: string }>(
        `select request_key from order_events where order_id = $1 and request_key is not null
         order by order_version desc limit 1`,
        [order.id],
      );
      const prefix = name === "request" ? "cancellation-request" : name.replace("bulk ", "");
      const own = name.startsWith("bulk") ? `:${order.id}` : "";
      expect(stored!.request_key).toBe(`${prefix}:${key}${own}`);
    }
    // One key for two actions is two intents; for another body of one action it is a mistake.
    const { id } = await make();
    const key = crypto.randomUUID();
    const held = ok(await post(cookies.admin, `${id}/hold`, { reason: "stock_problem" }, key));
    const other = await post(cookies.admin, `${id}/hold`, { reason: "address_problem" }, key);
    expect([other.status, other.body.code]).toEqual([409, "ORDER_REQUEST_KEY_CONFLICT"]);
    const body = { expectedVersion: held.orderVersion };
    expect(ok(await post(cookies.admin, `${id}/release`, body, key)).status).toBe("NEW");
    const ask = await requested();
    const decline = (reason: string) =>
      post(
        cookies.admin,
        `${ask.id}/cancellation-request/decline`,
        { expectedVersion: ask.expectedVersion, reason },
        key,
      );
    ok(await decline("One"));
    expect((await decline("Two")).body.code).toBe("ORDER_REQUEST_KEY_CONFLICT");
  });

  describe("AC-10: bulk", () => {
    it("holds 97 of 100, says which 3 it could not, and the bulk path is not an order id", async () => {
      const orders: Target[] = [];
      for (let i = 0; i < 97; i++) orders.push(await make());
      const held = await make({ status: "ON_HOLD" });
      const gone = await cancelled();
      const hidden = await make({}, b.c1.id);
      orders.splice(40, 0, held, gone, hidden);
      const orderIds = orders.map(({ id }) => id);
      const key = crypto.randomUUID();
      const send = () =>
        post(cookies.operator, "bulk/hold", { orderIds, reason: "other", note: WORDS }, key);
      const rows = results(await send());
      expect(rows.map(({ orderId }) => orderId)).toEqual(orderIds);
      expect(rows.filter(({ result }) => result === "ok")).toHaveLength(97);
      expect(rows.slice(40, 43).map(({ result }) => result)).toEqual([
        "ILLEGAL_TRANSITION",
        "ILLEGAL_TRANSITION",
        "NOT_FOUND",
      ]);
      const count = () =>
        sql1<{ status: string; n: number }>(
          "select status, count(*)::int as n from orders where id = any($1) group by 1 order by 1",
          [orderIds],
        );
      const statuses = await count();
      expect(statuses).toEqual([
        { status: "CANCELLED", n: 1 },
        { status: "NEW", n: 1 },
        { status: "ON_HOLD", n: 98 },
      ]);
      // Sent again after an unclear answer, it says the same and holds nothing twice.
      expect(results(await send())).toEqual(rows);
      const [events] = await sql1(
        "select count(*)::int as n from order_events where command = 'hold' and order_id = any($1)",
        [orderIds],
      );
      expect(events).toEqual({ n: 98 });
    }, 60_000);

    it("releases each order on the version the person saw", async () => {
      const [one, two] = [await make({ status: "ON_HOLD" }), await make({ status: "ON_HOLD" })];
      const orders = [{ ...one, expectedVersion: 9 }, two];
      expect(results(await post(cookies.supervisor, "bulk/release", { orders }))).toEqual([
        { orderId: one.id, result: "ORDER_VERSION_CONFLICT" },
        { orderId: two.id, result: "ok" },
      ]);
    });

    /** Makes the database refuse the note of these orders while `during` runs. */
    const refusing = async (orderIds: string[], during: () => Promise<void>) => {
      await sql1(`create function public.refuse_some() returns trigger language plpgsql as
        $$ begin raise exception 'made up failure'; end $$`);
      await sql1(`create trigger refuse_some before insert on order_notes for each row
        when (new.order_id in ('${orderIds.join("','")}')) execute function public.refuse_some()`);
      try {
        await during();
      } finally {
        await sql1("drop trigger refuse_some on order_notes");
        await sql1("drop function public.refuse_some()");
      }
    };

    it("one order the database refuses takes no other with it, and its log line has no value", async () => {
      const orders = [await make(), await make(), await make()];
      const orderIds = orders.map(({ id }) => id).sort();
      const bad = orderIds[1]!;
      const log = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      const encrypt = vi.spyOn(dp, "encryptField");
      const key = crypto.randomUUID();
      const send = () =>
        post(cookies.admin, "bulk/hold", { orderIds, reason: "other", note: WORDS }, key);
      try {
        await refusing([bad], async () => {
          expect(results(await send()).map(({ result }) => result)).toEqual([
            "ok",
            "INTERNAL_ERROR",
            "ok",
          ]);
        });
        expect(log.mock.calls).toEqual([
          [
            {
              event: "order.bulk_failed",
              orgId: a.org.id,
              orderId: bad,
              sqlState: "P0001",
              err: expect.any(Error) as Error,
            },
          ],
        ]);
        const logged = inspect(log.mock.calls, { depth: null });
        expect(logged).toContain("order_notes"); // The query that carried the note.
        expect(logged).not.toMatch(PRIVATE);
        const texts = encrypt.mock.results.map(({ value }) => value as string);
        expect(texts).toHaveLength(3);
        for (const text of texts) expect(logged).not.toContain(text);
      } finally {
        log.mockRestore();
        encrypt.mockRestore();
      }
      // The same request finishes the job.
      expect(results(await send()).map(({ result }) => result)).toEqual(["ok", "ok", "ok"]);
    });

    it("stops after three failures in a row; the same request finishes the job", async () => {
      const orders: Target[] = [];
      for (let i = 0; i < 7; i++) orders.push(await make());
      const orderIds = orders.map(({ id }) => id).sort();
      const log = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      const key = crypto.randomUUID();
      const send = () =>
        post(cookies.admin, "bulk/hold", { orderIds, reason: "stock_problem" }, key);
      try {
        // Two failures, one that works, then three in a row.
        const [, , works, , , , last] = orderIds;
        await refusing(
          orderIds.filter((id) => id !== works && id !== last),
          async () => {
            const failed = "INTERNAL_ERROR";
            expect(results(await send()).map(({ result }) => result)).toEqual([
              failed,
              failed,
              "ok",
              failed,
              failed,
              failed,
              "NOT_TRIED",
            ]);
          },
        );
        expect(log).toHaveBeenCalledTimes(5);
        expect((await written(last!)).events).toHaveLength(1);
      } finally {
        log.mockRestore();
      }
      expect(results(await send()).every(({ result }) => result === "ok")).toBe(true);
    });

    it("fails as a whole when the database is gone; the same request finishes the job", async () => {
      const orders = [await make(), await make(), await make()];
      const orderIds = orders.map(({ id }) => id).sort();
      const { DATABASE } = await import("../infra.module.js");
      const { OrderActionsService } = await import("./order-actions.service.js");
      const db = h.app.get<Database>(DATABASE);
      const auth = {
        role: "admin",
        scope: { orgId: a.org.id, clientIds: "all", userId: ids.admin },
      } as unknown as RequestAuth;
      const key = crypto.randomUUID();
      const input = { orderIds, reason: "stock_problem" } as const;
      const real = db.withScope.bind(db);
      const spy = vi
        .spyOn(db, "withScope")
        .mockImplementationOnce(real)
        .mockRejectedValueOnce(new Error("Connection terminated"));
      try {
        await expect(h.app.get(OrderActionsService).bulkHold(auth, key, input)).rejects.toThrow(
          "Connection terminated",
        );
      } finally {
        spy.mockRestore();
      }
      const held = await sql1("select id from orders where id = any($1) and status = 'ON_HOLD'", [
        orderIds,
      ]);
      expect(held).toEqual([{ id: orderIds[0] }]);
      expect(results(await post(cookies.admin, "bulk/hold", input, key))).toEqual(
        orderIds.map((orderId) => ({ orderId, result: "ok" })),
      );
    });
  });

  /** The raw rows of a tab, before a schema could drop a field. */
  const tabOf = async (cookie: string, tab: "ready" | "hold") => {
    const res = await get(cookie, `?limit=100&tab=${tab}&clientId=${a.c1.id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    orderListSchema.parse(res.body);
    return res.body.items as Record<string, unknown>[];
  };

  describe("AC-9: the queue's list item", () => {
    /** The order's row on the On hold tab, or undefined for one that is not in it. */
    const rowOf = async (cookie: string, id: string) =>
      (await tabOf(cookie, "hold")).find((row) => row.id === id);

    beforeAll(async () => {
      // The orders of the tests above would fill the page.
      await sql1(
        "update orders set placed_at = now() + interval '1 day' where hold_reason is not null",
      );
    });

    it("says who placed the hold: staff by name to staff, as the organization to a client", async () => {
      const { id } = await make({ status: "READY_TO_SHIP" });
      ok(await post(cookies.operator, `${id}/hold`, { reason: "stock_problem" }));
      const [stored] = await sql1<{ version: number; at: Date }>(
        "select order_version as version, held_at as at from orders where id = $1",
        [id],
      );
      const people = await sql1<{ id: string }>("select id from users");
      for (const role of ROLES) {
        const client = role.startsWith("client");
        const row = await rowOf(cookies[role], id);
        expect(row, role).toMatchObject({ orderVersion: stored!.version });
        expect(row!.hold, role).toEqual({
          reason: "stock_problem",
          heldAt: stored!.at.toISOString(),
          by: client
            ? { kind: "organization", name: a.org.name }
            : { kind: "staff", name: "Person" },
        });
        // Never an id of a person, for any role.
        const raw = JSON.stringify(row);
        for (const person of people) expect(raw, role).not.toContain(person.id);
      }
    });

    it("a client's request is the client's own hold, by name to both sides", async () => {
      const { id } = await make();
      ok(await post(cookies.client_admin, `${id}/cancellation-request`, { message: WORDS }));
      for (const role of ["operator", "client_admin", "client_viewer"] as const) {
        expect((await rowOf(cookies[role], id))!.hold, role).toMatchObject({
          reason: "cancellation_requested",
          by: { kind: "client", name: "Person" },
        });
      }
    });

    it("a hold with no person is the system's, for both sides", async () => {
      const { id } = await make({ status: "ON_HOLD" });
      for (const role of ["admin", "client_viewer"] as const) {
        expect((await rowOf(cookies[role], id))!.hold, role).toMatchObject({
          by: { kind: "system", name: null },
        });
      }
    });

    it("another client's and another org's held orders are in nobody else's list", async () => {
      const second = await make({ status: "ON_HOLD" }, a.c2.id);
      const foreign = await make({ status: "ON_HOLD" }, b.c1.id);
      const seenBy = async (cookie: string) =>
        orderListSchema
          .parse((await get(cookie, "?limit=100&tab=hold")).body)
          .items.map(({ id }) => id);
      for (const role of ["supervisor", "operator", "client_admin", "client_viewer"] as const) {
        const seen = await seenBy(cookies[role]);
        expect(seen, role).not.toContain(second.id);
        expect(seen, role).not.toContain(foreign.id);
      }
      expect(await seenBy(cookies.admin)).not.toContain(foreign.id);
      const seenByB = await seenBy(adminB);
      expect(seenByB).toContain(foreign.id);
      expect(seenByB).not.toContain(second.id);
    });

    it("AC-10: the row's version is the one a bulk release takes", async () => {
      const { id } = await make({ status: "ON_HOLD" });
      const row = (await rowOf(cookies.supervisor, id))!;
      const orders = [{ id, expectedVersion: row.orderVersion }];
      expect(results(await post(cookies.supervisor, "bulk/release", { orders }))).toEqual([
        { orderId: id, result: "ok" },
      ]);
    });
  });

  describe("AC-8: an order on hold can't ship", () => {
    it("is never on Ready to ship nor in its count, however it came to be held", async () => {
      const readyCount = async () =>
        orderCountsSchema.parse((await get(cookies.admin, `counts?clientId=${a.c1.id}`)).body)
          .ready;
      const holds: [string, (id: string) => Promise<Res>][] = [
        ["hold", (id) => post(cookies.operator, `${id}/hold`, { reason: "address_problem" })],
        [
          "request",
          (id) => post(cookies.client_admin, `${id}/cancellation-request`, { message: WORDS }),
        ],
        [
          "bulk hold",
          (id) =>
            post(cookies.operator, "bulk/hold", { orderIds: [id], reason: "customer_request" }),
        ],
      ];
      for (const [name, hold] of holds) {
        const { id } = await make({ status: "READY_TO_SHIP" });
        const before = await readyCount();
        const onReady = async () => (await tabOf(cookies.admin, "ready")).some((o) => o.id === id);
        expect(await onReady(), name).toBe(true);
        expect((await hold(id)).status, name).toBe(200);
        expect(await onReady(), name).toBe(false);
        expect(await readyCount(), name).toBe(before - 1);
        expect(ok(await get(cookies.admin, id)).status, name).toBe("ON_HOLD");
      }
    });

    // Phase 2 builds the label purchase. By SKU leaves a held order out in spec 0027's own test.
    it.todo("a label purchase refuses an order on hold (Phase 2)");
  });

  it("what a person typed is in no log line, audit row or event", async () => {
    const lines: unknown[] = [];
    const spies = (["log", "warn", "error"] as const).map((level) =>
      vi.spyOn(Logger.prototype, level).mockImplementation((...args) => void lines.push(args)),
    );
    const orders: string[] = [];
    try {
      for (const { action, make: target, send } of [...ROUTES, ...BULK]) {
        const order = await target();
        orders.push(order.id);
        const res = await send(cookies[can("admin", action) ? "admin" : "client_admin"], order);
        expect(res.status).toBe(200);
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    for (const id of orders) expect(JSON.stringify(await written(id))).not.toMatch(PRIVATE);
    expect(JSON.stringify(lines)).not.toMatch(PRIVATE);
    expect(JSON.stringify(await sql1("select payload from outbox"))).not.toMatch(PRIVATE);
  });
});
