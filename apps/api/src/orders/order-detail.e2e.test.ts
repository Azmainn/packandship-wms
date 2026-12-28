import { Logger } from "@nestjs/common";
import {
  applyOrderCommand,
  createDataProtection,
  type DataProtection,
  type TenantScope,
} from "@pns/db";
import {
  createTestOrder,
  ensureTestStockLocation,
  expectLedgerMatches,
  expectReservationsMatch,
  testBaseUrl,
  testKey,
} from "@pns/db/testing";
import { ORDER_NOTE_TYPES, type OrderNoteType, ROLES, type Role } from "@pns/domain";
import {
  type OrderDetail,
  orderDetailSchema,
  orderHistoryPageSchema,
  type OrderListItem,
  orderListSchema,
  orderNoteClientSchema,
  orderNotesClientPageSchema,
  orderNotesPageSchema,
  orderNoteSchema,
} from "@pns/shared";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  api,
  type Harness,
  invitePerson,
  makeAdmin,
  makeOrg,
  makeRoles,
  startHarness,
} from "../testing/harness";
import { isWorkerLine } from "../testing/worker-lines";
import * as sentry from "../observability/sentry";

// Integration (spec 0018, slice 1): the two notes routes for all six roles, and the wall
// between clients. Every person has a name of their own, so a leaked name is easy to find.
const baseUrl = testBaseUrl();

type Org = Awaited<ReturnType<typeof makeOrg>>;
type Res = { status: number; body: Record<string, unknown> };

const NOT_FOUND = { code: "NOT_FOUND", message: "Order not found" };
const WRITERS = ["admin", "finance", "supervisor", "operator", "client_admin"] as const;
const STAFF = ["admin", "finance", "supervisor", "operator"] as const;
const CLIENTS = ["client_admin", "client_viewer"] as const;

describe.skipIf(!baseUrl && !process.env.CI)("order notes API and isolation (spec 0018)", () => {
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

  const url = (orderId: string) => `/api/v1/orders/${orderId}/notes`;
  const post = (
    cookie: string,
    orderId: string,
    body: object,
    key: string | null = crypto.randomUUID(),
  ) => {
    const req = api(h, cookie).post(url(orderId), body);
    return (key === null ? req : req.set("idempotency-key", key)) as unknown as Promise<Res>;
  };
  const get = (cookie: string, orderId: string, query = "") =>
    api(h, cookie).get(`${url(orderId)}${query}`) as unknown as Promise<Res>;
  const note = (over: object = {}) => ({ type: "customer_issue", body: "Wrong size", ...over });
  const made = async (cookie: string, orderId: string, over: object = {}) => {
    const res = await post(cookie, orderId, note(over));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as { id: string };
  };
  const paths = (res: Res) =>
    (res.body.details as { issues: { path: string }[] }).issues.map((i) => i.path);

  const newOrder = (
    org: Org,
    clientId: string,
    options: Partial<Parameters<typeof createTestOrder>[2]> = {},
  ) =>
    h.owner.transaction((tx) =>
      createTestOrder(tx, dp, { storeId: stores[clientId]!, ...options }),
    );
  /** Everything a note could touch, so "writes nothing" is one comparison. */
  const written = async (orderId: string) => ({
    order: await sql1("select * from orders where id = $1", [orderId]),
    notes: await sql1("select * from order_notes where order_id = $1 order by id", [orderId]),
    events: await sql1("select id from order_events where order_id = $1 order by id", [orderId]),
    audit: await sql1(
      "select action, details, client_id, actor_user_id from audit_log where target_id = $1 order by id",
      [orderId],
    ),
    outbox: (await sql1("select count(*)::int as n from outbox"))[0],
  });

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    a = await makeOrg(h, "note-a");
    b = await makeOrg(h, "note-b");
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    const { DATA_PROTECTION } = await import("../infra.module.js");
    dp = h.app.get<DataProtection>(DATA_PROTECTION);
    for (const [org, client] of [
      [a, a.c1],
      [a, a.c2],
      [b, b.c1],
    ] as const) {
      const [store] = await sql1<{ id: string }>(
        `insert into stores (org_id, client_id, channel, name)
         values ($1, $2, 'manual', 'Manual and CSV') returning id`,
        [org.org.id, client.id],
      );
      stores[client.id] = store!.id;
    }
    ({ cookies, ids } = await makeRoles(h, await makeAdmin(h, a.org.id, "admin@note-a.test"), {
      supervisor: { warehouseIds: [a.w1.id] },
      operator: { warehouseIds: [a.w1.id] },
      client_admin: { clientIds: [a.c1.id] },
      client_viewer: { clientIds: [a.c1.id] },
    }));
    for (const role of ROLES) {
      await sql1("update users set name = $2 where id = $1", [ids[role], `Person ${role}`]);
    }
    adminB = (await makeAdmin(h, b.org.id, "admin@note-b.test")).cookie;
  }, 180_000);

  afterAll(async () => {
    await pg?.end();
    await h?.close();
  });

  describe("AC-6, AC-24: the role table", () => {
    const BY_HAND: OrderNoteType[] = ["internal", "customer_issue", "ok_to_dispatch"];

    it("every role against every type", async () => {
      const order = await newOrder(a, a.c1.id);
      const answers: Record<string, string[]> = {};
      for (const role of ROLES) {
        answers[role] = [];
        for (const type of ORDER_NOTE_TYPES) {
          const before = await written(order.id);
          const res = await post(cookies[role], order.id, note({ type }));
          if (res.status === 201) {
            answers[role].push(type);
          } else {
            expect([res.status, res.body.code], `${role} ${type}`).toEqual(
              role === "client_viewer" ? [403, "FORBIDDEN"] : [422, "NOTE_TYPE_NOT_ALLOWED"],
            );
            expect(await written(order.id), `${role} ${type}`).toEqual(before);
          }
        }
      }
      expect(answers).toEqual({
        admin: BY_HAND,
        finance: BY_HAND,
        supervisor: BY_HAND,
        operator: BY_HAND,
        client_admin: ["customer_issue", "ok_to_dispatch"],
        client_viewer: [],
      });
    });

    it("a client viewer's refusal is an authz.denied row that names the route, not the order", async () => {
      const order = await newOrder(a, a.c1.id);
      for (let i = 0; i < 2; i++) {
        expect((await post(cookies.client_viewer, order.id, note())).status).toBe(403);
      }
      // One row for a while, however often they try (spec 0006).
      expect(
        await sql1(
          "select details from audit_log where action = 'authz.denied' and actor_user_id = $1",
          [ids.client_viewer],
        ),
      ).toEqual([{ details: { action: "orders.notes", route: "POST /api/v1/orders/:id/notes" } }]);
    });

    it("who reads what: staff, warehouse and finance all of it, a client what is shared", async () => {
      const order = await newOrder(a, a.c1.id);
      await made(cookies.operator, order.id, { type: "internal", body: "Internal words" });
      await made(cookies.operator, order.id, { body: "Shared", visibleToClient: true });
      await made(cookies.client_admin, order.id, { type: "ok_to_dispatch", body: "Please ship" });
      for (const role of STAFF) {
        const { items } = orderNotesPageSchema.parse((await get(cookies[role], order.id)).body);
        expect(
          items.map((n) => [n.type, n.text, n.visibleToClient]),
          role,
        ).toEqual([
          ["ok_to_dispatch", "Please ship", true],
          ["customer_issue", "Shared", true],
          ["internal", "Internal words", false],
        ]);
      }
      for (const role of CLIENTS) {
        const res = await get(cookies[role], order.id);
        const { items } = orderNotesClientPageSchema.strict().parse(res.body);
        expect(
          items.map((n) => [n.type, n.text]),
          role,
        ).toEqual([
          ["ok_to_dispatch", "Please ship"],
          ["customer_issue", "Shared"],
        ]);
        expect(JSON.stringify(res.body), role).not.toMatch(/visibleToClient|Internal/i);
      }
    });

    it("an order outside the scope is the same 404 on both routes, and nothing is written", async () => {
      const near = await newOrder(a, a.c1.id);
      const far = await newOrder(a, a.c2.id);
      const foreign = await newOrder(b, b.c1.id);
      await made(adminB, foreign.id, { visibleToClient: true });
      await made(cookies.admin, far.id, { visibleToClient: true });
      const before = [await written(far.id), await written(foreign.id)];
      const hidden: Record<Role, string[]> = {
        admin: [foreign.id],
        finance: [foreign.id],
        supervisor: [far.id, foreign.id],
        operator: [far.id, foreign.id],
        client_admin: [far.id, foreign.id],
        client_viewer: [far.id, foreign.id],
      };
      for (const role of ROLES) {
        for (const id of [...hidden[role], crypto.randomUUID()]) {
          const res = await get(cookies[role], id);
          expect([res.status, res.body], role).toEqual([404, NOT_FOUND]);
        }
        expect((await get(cookies[role], near.id)).status, role).toBe(200);
      }
      for (const role of WRITERS) {
        for (const id of [...hidden[role], crypto.randomUUID()]) {
          const res = await post(cookies[role], id, note());
          expect([res.status, res.body], role).toEqual([404, NOT_FOUND]);
        }
      }
      expect([await written(far.id), await written(foreign.id)]).toEqual(before);
      expect((await get(adminB, near.id)).status).toBe(404);
    });

    it("signed out gets 401, an admin without two factor 403, an id that is no UUID 400", async () => {
      const order = await newOrder(a, a.c1.id);
      expect([(await get("", order.id)).status, (await post("", order.id, note())).status]).toEqual(
        [401, 401],
      );
      const { cookie } = await invitePerson(h, cookies.admin, { role: "admin" });
      for (const res of [await get(cookie, order.id), await post(cookie, order.id, note())]) {
        expect(res.body.code).toBe("MFA_ENROLLMENT_REQUIRED");
      }
      for (const res of [
        await get(cookies.admin, "nope"),
        await post(cookies.admin, "nope", note()),
      ]) {
        expect(res.status).toBe(400);
      }
    });
  });

  describe("AC-5: adding a note", () => {
    it("answers 201 with the note, writes one row and one audit row, and leaves the order alone", async () => {
      const order = await newOrder(a, a.c1.id);
      const before = await written(order.id);
      const res = await post(
        cookies.operator,
        order.id,
        note({ body: "  Line one\r\nLine two\n", visibleToClient: true }),
      );
      expect(res.status).toBe(201);
      const body = orderNoteSchema.strict().parse(res.body);
      expect(body).toMatchObject({
        type: "customer_issue",
        text: "Line one\nLine two",
        unreadable: false,
        holdReason: null,
        visibleToClient: true,
        author: { kind: "staff", name: "Person operator" },
      });
      const after = await written(order.id);
      expect(after.order).toEqual(before.order);
      expect([after.events, after.outbox]).toEqual([before.events, before.outbox]);
      expect(after.notes).toMatchObject([
        {
          id: body.id,
          org_id: a.org.id,
          client_id: a.c1.id,
          author_user_id: ids.operator,
          order_event_id: null,
        },
      ]);
      expect(after.audit.filter((row) => row.action === "order.note_added")).toEqual([
        {
          action: "order.note_added",
          details: { type: "customer_issue", visibleToClient: true },
          client_id: a.c1.id,
          actor_user_id: ids.operator,
        },
      ]);
      // The read gives the same note.
      const page = orderNotesPageSchema.parse((await get(cookies.admin, order.id)).body);
      expect(page).toEqual({ items: [body], nextCursor: null });
    });

    it("works in every status, and when the client or the store is not active", async () => {
      const order = await newOrder(a, a.c2.id);
      // The manual store is always active, so the order moves to a paused one.
      await sql1(
        `with st as (insert into stores (org_id, client_id, channel, name, shop_domain, status)
                     values ($1, $2, 'shopify', 'Shop', 'note-a.myshopify.com', 'paused')
                     returning id)
         update orders set store_id = st.id, source = 'shopify' from st where orders.id = $3`,
        [a.org.id, a.c2.id, order.id],
      );
      await sql1("update clients set status = 'archived', archived_at = now() where id = $1", [
        a.c2.id,
      ]);
      try {
        for (const status of ["SHIPPED", "CANCELLED", "DELIVERED", "PROCESSING"]) {
          await sql1("update orders set status = $2 where id = $1", [order.id, status]);
          await made(cookies.admin, order.id, { body: status });
        }
      } finally {
        await sql1("update clients set status = 'active', archived_at = null where id = $1", [
          a.c2.id,
        ]);
      }
      const page = orderNotesPageSchema.parse((await get(cookies.admin, order.id)).body);
      expect(page.items).toHaveLength(4);
    });

    it("a body that breaks a rule is a 422 naming the field, and writes nothing", async () => {
      const order = await newOrder(a, a.c1.id);
      const before = await written(order.id);
      const cases: [Record<string, unknown>, string][] = [
        [{ type: "general" }, "type"],
        [{ type: undefined }, "type"],
        [{ body: undefined }, "body"],
        [{ body: " \r\n " }, "body"],
        [{ body: "x".repeat(2_001) }, "body"],
        [{ body: "SECRET\u0000" }, "body"],
        [{ visibleToClient: "yes" }, "visibleToClient"],
        [{ visibleToClient: null }, "visibleToClient"],
      ];
      for (const [over, path] of cases) {
        const res = await post(cookies.admin, order.id, note(over));
        expect([res.status, res.body.code], path).toEqual([422, "VALIDATION_FAILED"]);
        expect(paths(res)).toEqual([path]);
        expect(JSON.stringify(res.body)).not.toContain("SECRET");
      }
      // No org, client, author or time is taken from the caller.
      for (const extra of ["clientId", "orgId", "authorUserId", "authorKind", "createdAt"]) {
        const res = await post(cookies.admin, order.id, note({ [extra]: b.c1.id }));
        expect([res.status, res.body.code], extra).toEqual([422, "VALIDATION_FAILED"]);
      }
      expect(await written(order.id)).toEqual(before);
      await made(cookies.admin, order.id, { body: `${"x".repeat(2_000)}\r\n` });
    });
  });

  it("AC-7: hidden unless staff say so; internal never shown, a client's note never hidden", async () => {
    const order = await newOrder(a, a.c1.id);
    const shown = async (role: Role, over: object) => {
      const { id } = await made(cookies[role], order.id, over);
      return (await sql1("select visible_to_client as v from order_notes where id = $1", [id]))[0]!
        .v;
    };
    for (const role of STAFF) {
      expect(await shown(role, {}), role).toBe(false);
      expect(await shown(role, { visibleToClient: true }), role).toBe(true);
      expect(await shown(role, { type: "internal", visibleToClient: false }), role).toBe(false);
    }
    expect(await shown("client_admin", {})).toBe(true);
    expect(await shown("client_admin", { visibleToClient: true })).toBe(true);
    const before = await written(order.id);
    for (const [role, over] of [
      ["operator", { type: "internal", visibleToClient: true }],
      ["client_admin", { visibleToClient: false }],
    ] as const) {
      const res = await post(cookies[role], order.id, note(over));
      expect([res.status, res.body.code, paths(res)]).toEqual([
        422,
        "VALIDATION_FAILED",
        ["visibleToClient"],
      ]);
    }
    expect(await written(order.id)).toEqual(before);
  });

  describe("AC-8: a repeat", () => {
    it.each(["in a row", "at once"])("the same note 5 times %s is one note", async (how) => {
      const order = await newOrder(a, a.c1.id);
      const key = crypto.randomUUID();
      const send = (i: number) =>
        post(cookies.operator, order.id, note(), i % 2 ? key.toUpperCase() : key);
      const answers: Res[] = [];
      if (how === "at once") answers.push(...(await Promise.all([0, 1, 2, 3, 4].map(send))));
      else for (let i = 0; i < 5; i++) answers.push(await send(i));
      expect(answers.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
      for (const { body } of answers) expect(body).toEqual(answers[0]!.body);
      const after = await written(order.id);
      expect(after.notes).toHaveLength(1);
      expect(after.audit.filter((row) => row.action === "order.note_added")).toHaveLength(1);
    });

    it("the same key for another note, or for one the caller can't read, is a 409", async () => {
      const order = await newOrder(a, a.c1.id);
      const key = crypto.randomUUID();
      expect((await post(cookies.operator, order.id, note(), key)).status).toBe(201);
      const before = await written(order.id);
      for (const [role, over] of [
        ["operator", { body: "Other words" }],
        ["operator", { type: "internal" }],
        ["operator", { visibleToClient: true }],
        ["admin", {}],
        ["client_admin", {}],
      ] as const) {
        const res = await post(cookies[role], order.id, note(over), key);
        expect([res.status, res.body.code], role).toEqual([409, "NOTE_REQUEST_KEY_CONFLICT"]);
        expect(JSON.stringify(res.body)).not.toMatch(/words|size/);
      }
      expect(await written(order.id)).toEqual(before);
    });

    it("a missing or malformed key is a 422 at idempotency-key", async () => {
      const order = await newOrder(a, a.c1.id);
      for (const key of [null, "", "not-a-uuid"]) {
        const res = await post(cookies.admin, order.id, note(), key);
        expect([res.status, paths(res)]).toEqual([422, ["idempotency-key"]]);
      }
      expect((await written(order.id)).notes).toEqual([]);
    });
  });

  describe("AC-9: reading", () => {
    it("pages newest first with no gap, for each side", async () => {
      const order = await newOrder(a, a.c1.id);
      const all: string[] = [];
      const shared: string[] = [];
      for (let i = 0; i < 7; i++) {
        const { id } = await made(cookies.admin, order.id, { visibleToClient: i % 2 === 0 });
        all.unshift(id);
        if (i % 2 === 0) shared.unshift(id);
      }
      for (const [role, expected] of [
        ["operator", all],
        ["client_viewer", shared],
      ] as const) {
        const seen: string[] = [];
        let cursor: string | null = "";
        while (cursor !== null) {
          const res = await get(
            cookies[role],
            order.id,
            `?limit=2${cursor ? `&cursor=${cursor}` : ""}`,
          );
          const page = orderNotesClientPageSchema.parse(res.body);
          seen.push(...page.items.map((n) => n.id));
          cursor = page.nextCursor;
        }
        expect(seen, role).toEqual(expected);
      }
    });

    it.each(["limit=0", "limit=101", "cursor=junk"])("?%s is 422", async (query) => {
      const order = await newOrder(a, a.c1.id);
      const res = await get(cookies.admin, order.id, `?${query}`);
      expect([res.status, res.body.code]).toEqual([422, "VALIDATION_FAILED"]);
      expect(paths(res)).toEqual([query.split("=")[0]]);
    });

    it("an order with no notes is an empty page", async () => {
      const order = await newOrder(a, a.c1.id);
      const res = await get(cookies.client_viewer, order.id);
      expect([res.status, res.body]).toEqual([200, { items: [], nextCursor: null }]);
    });

    it("a hold's note carries its reason and its words, for both sides", async () => {
      const order = await newOrder(a, a.c1.id);
      const { DATABASE } = await import("../infra.module.js");
      const db = h.app.get<import("@pns/db").Database>(DATABASE);
      const scope = (userId: string | null): TenantScope => ({
        orgId: a.org.id,
        clientIds: "all",
        userId,
      });
      await db.withScope(scope(ids.supervisor), (tx) =>
        applyOrderCommand(
          tx,
          {
            orderId: order.id,
            command: { type: "hold", reason: "stock_problem" },
            note: { body: "One is broken", visibleToClient: true },
          },
          dp,
        ),
      );
      await db.withScope(scope(null), (tx) =>
        applyOrderCommand(tx, {
          orderId: order.id,
          command: { type: "hold", reason: "cancellation_requested" },
        }),
      );
      const expected = (staff: object) => [
        {
          type: "cancellation_request",
          text: null,
          unreadable: false,
          holdReason: null,
          author: { kind: "system", name: null },
        },
        {
          type: "hold_reason",
          text: "One is broken",
          unreadable: false,
          holdReason: "stock_problem",
          author: staff,
        },
      ];
      expect((await get(cookies.finance, order.id)).body.items).toMatchObject(
        expected({ kind: "staff", name: "Person supervisor" }),
      );
      expect((await get(cookies.client_viewer, order.id)).body.items).toMatchObject(
        expected({ kind: "organization", name: "Org note-a" }),
      );
    });
  });

  it("AC-18: a client reads the organization's name for every staff member, and no staff id", async () => {
    const order = await newOrder(a, a.c1.id);
    for (const role of STAFF) await made(cookies[role], order.id, { visibleToClient: true });
    const own = await post(cookies.client_admin, order.id, note());
    expect(orderNoteClientSchema.strict().parse(own.body).author).toEqual({
      kind: "client",
      name: "Person client_admin",
    });
    for (const role of CLIENTS) {
      const res = await get(cookies[role], order.id);
      const { items } = orderNotesClientPageSchema.parse(res.body);
      expect(items.map((n) => n.author)).toEqual([
        { kind: "client", name: "Person client_admin" },
        ...STAFF.map(() => ({ kind: "organization", name: "Org note-a" })),
      ]);
      const text = JSON.stringify(res.body);
      for (const staff of STAFF) {
        expect(text).not.toContain(`Person ${staff}`);
        expect(text).not.toContain(ids[staff]);
      }
    }
    const { items } = orderNotesPageSchema.parse((await get(cookies.operator, order.id)).body);
    expect(items.map((n) => n.author)).toEqual([
      { kind: "client", name: "Person client_admin" },
      ...[...STAFF].reverse().map((role) => ({ kind: "staff", name: `Person ${role}` })),
    ]);
  });

  /** The app's own connection, for commands no route sends yet, as `role` or as the system. */
  async function command(
    orderId: string,
    role: Role | null,
    input: Omit<Parameters<typeof applyOrderCommand>[1], "orderId">,
  ) {
    const { DATABASE } = await import("../infra.module.js");
    const db = h.app.get<import("@pns/db").Database>(DATABASE);
    const scope: TenantScope = {
      orgId: a.org.id,
      clientIds: "all",
      userId: role && ids[role],
    };
    return db.withScope(scope, (tx) =>
      applyOrderCommand(tx, { ...input, orderId } as Parameters<typeof applyOrderCommand>[1], dp),
    );
  }
  const at = (path: string, cookie: string) =>
    api(h, cookie).get(`/api/v1/orders/${path}`) as unknown as Promise<Res>;
  const detail = async (cookie: string, orderId: string): Promise<OrderDetail> => {
    const res = await at(orderId, cookie);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return orderDetailSchema.strict().parse(res.body);
  };
  const blankAddress = (orderId: string) =>
    sql1(
      `update orders set ship_to_name_enc = null, ship_to_company_enc = null,
              ship_to_address1_enc = null, ship_to_address2_enc = null, ship_to_city_enc = null,
              ship_to_region_enc = null, ship_to_postal_code_enc = null,
              ship_to_email_enc = null, ship_to_phone_enc = null where id = $1`,
      [orderId],
    );
  const FULL = {
    name: "Jane Quillfeather",
    company: "Quillfeather Works",
    address1: "1 Zebulon St",
    address2: "Dock 4",
    city: "Austin",
    region: "TX",
    postalCode: "78701",
    phone: "512-555-0142",
    email: "jane@quillfeather.example",
  };

  describe("AC-15: one order", () => {
    it("every field of a complete order from a sales channel", async () => {
      const [sku] = await sql1<{ id: string }>(
        `insert into skus (org_id, client_id, sku, name, image_url)
         values ($1, $2, 'DET-TEE', 'Detail tee', 'https://img.example/tee.webp') returning id`,
        [a.org.id, a.c1.id],
      );
      const [shop] = await sql1<{ id: string }>(
        `insert into stores (org_id, client_id, channel, name, shop_domain)
         values ($1, $2, 'shopify', 'Detail shop', 'detail-a.myshopify.com') returning id`,
        [a.org.id, a.c1.id],
      );
      const order = await newOrder(a, a.c1.id, {
        storeId: shop!.id,
        order: {
          source: "shopify",
          number: "#1001",
          sourceId: "gid-1001",
          channelPaid: true,
          placedAt: new Date("2026-12-01T10:00:00Z"),
          servicePromise: "2 day",
          tags: ["vip", "gift"],
          shipTo: FULL,
          lines: [
            { title: "Tee as the store calls it", quantity: 2, skuId: sku!.id },
            { title: "Sticker", quantity: 1, externalSku: "STK-1" },
          ],
        },
      });
      expect(await detail(cookies.operator, order.id)).toEqual({
        id: order.id,
        number: "#1001",
        status: "NEW",
        orderVersion: 1,
        source: "shopify",
        placedAt: "2026-12-01T10:00:00.000Z",
        servicePromise: "2 day",
        tags: ["vip", "gift"],
        client: { id: a.c1.id, code: "C1", name: "C1" },
        store: { id: shop!.id, name: "Detail shop", channel: "shopify" },
        payment: { gated: true, paid: true },
        shippingOnly: false,
        stockState: "pending",
        blockers: ["sku_unmapped", "client_inactive", "stock_pending"],
        addressProblems: [],
        hold: null,
        shipTo: { ...FULL, country: "US", unreadable: false },
        lines: [
          {
            id: expect.any(String) as string,
            lineNo: 1,
            title: "Tee as the store calls it",
            quantity: 2,
            externalSku: null,
            sku: {
              id: sku!.id,
              sku: "DET-TEE",
              name: "Detail tee",
              imageUrl: "https://img.example/tee.webp",
              status: "active",
            },
            stock: { reserved: 0, needed: 2, available: 0 },
          },
          {
            id: expect.any(String) as string,
            lineNo: 2,
            title: "Sticker",
            quantity: 1,
            externalSku: "STK-1",
            sku: null,
            stock: null,
          },
        ],
      });
    });

    it("an incomplete manual order names what is missing", async () => {
      const order = await newOrder(a, a.c1.id, { order: { shipTo: { name: "Jane" } } });
      expect(await detail(cookies.client_viewer, order.id)).toMatchObject({
        payment: { gated: false, paid: false },
        addressProblems: [
          "address1_missing",
          "city_missing",
          "region_missing",
          "postal_code_missing",
        ],
        shipTo: { name: "Jane", address1: null, city: null, unreadable: false },
        lines: [{ sku: null }],
      });
    });

    it("finance gets the address masked, the others in full, and nobody a money field", async () => {
      const order = await newOrder(a, a.c1.id, { order: { shipTo: FULL } });
      for (const role of ROLES) {
        const { shipTo } = await detail(cookies[role], order.id);
        expect(shipTo, role).toEqual(
          role === "finance"
            ? {
                name: "J. Q***",
                company: null,
                address1: null,
                address2: null,
                city: "Austin",
                region: "TX",
                postalCode: "787**",
                country: "US",
                phone: null,
                email: null,
                unreadable: false,
              }
            : { ...FULL, country: "US", unreadable: false },
        );
        const raw = JSON.stringify((await at(order.id, cookies[role])).body);
        expect(raw, role).not.toMatch(/cents|cost|price|markup|margin|amount/i);
        if (role === "finance") expect(raw).not.toMatch(/Quillfeather|Zebulon|0142/);
      }
    });

    it("a hold says why, since when and by whom, each side in its own words", async () => {
      const order = await newOrder(a, a.c1.id);
      const held = await command(order.id, "supervisor", {
        command: { type: "hold", reason: "stock_problem" },
      });
      const holdOf = async (role: Role) => (await detail(cookies[role], order.id)).hold;
      const hold = { reason: "stock_problem", at: held.order.heldAt!.toISOString() };
      expect(await holdOf("operator")).toEqual({
        ...hold,
        by: { kind: "staff", name: "Person supervisor" },
      });
      expect(await holdOf("client_admin")).toEqual({
        ...hold,
        by: { kind: "organization", name: "Org note-a" },
      });
      await command(order.id, null, {
        command: { type: "hold", reason: "cancellation_requested" },
      });
      expect((await holdOf("client_viewer"))!.by).toEqual({ kind: "system", name: null });
    });

    it("an address that can't be read is marked, and the rest of the order opens", async () => {
      const damaged = await newOrder(a, a.c1.id, { order: { shipTo: FULL } });
      const [stored] = await sql1<{ city: string }>(
        "select ship_to_city_enc as city from orders where id = $1",
        [damaged.id],
      );
      // An order written whole with another key under the API's own key id.
      const wrong = createDataProtection({
        encryptionKeys: `test:${testKey()}`,
        indexKey: testKey(),
      });
      const other = await h.owner.transaction((tx) =>
        createTestOrder(tx, wrong, { storeId: stores[a.c1.id]!, order: { shipTo: FULL } }),
      );
      const report = vi.spyOn(sentry, "reportToSentry").mockImplementation(() => undefined);
      const log = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      try {
        for (const [value, code, event, from] of [
          ["TX", "NOT_ENCRYPTED", "order.address_unreadable"],
          [`v1:gone-key:${"A".repeat(60)}`, "UNKNOWN_KEY_ID", "order.address_keys"],
          // One field that does not decrypt is damage; none that does is the key.
          [stored!.city, "DECRYPTION_FAILED", "order.address_unreadable"],
          [null, "DECRYPTION_FAILED", "order.address_keys", other],
        ] as const) {
          const order = from ?? damaged;
          if (value !== null) {
            await sql1("update orders set ship_to_region_enc = $2 where id = $1", [
              order.id,
              value,
            ]);
          }
          report.mockClear();
          log.mockClear();
          const seen = await detail(cookies.operator, order.id);
          expect(seen).toMatchObject({ number: order.number, lines: [{ title: "Tee" }] });
          // Not the fields that could still be read either: half an address misleads.
          const { country, unreadable, ...rest } = seen.shipTo;
          expect([country, unreadable]).toEqual(["US", true]);
          expect(new Set(Object.values(rest))).toEqual(new Set([null]));
          expect(report.mock.calls).toEqual([[event, { count: 1, code, orderId: order.id }]]);
          expect(log.mock.calls).toEqual([
            [{ event: "order.address_unreadable", count: 1, orders: [{ id: order.id, code }] }],
          ]);
        }
      } finally {
        report.mockRestore();
        log.mockRestore();
        // Out of the lists of the tests after this one.
        await blankAddress(damaged.id);
        await blankAddress(other.id);
      }
    });
  });

  describe("AC-16, AC-17: the history", () => {
    const page = async (cookie: string, orderId: string, query = "") => {
      const res = await at(`${orderId}/history${query}`, cookie);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return orderHistoryPageSchema.parse(res.body);
    };

    it("staff read every event, a client the moves and the holds, paged with no gap", async () => {
      const order = await newOrder(a, a.c1.id);
      const recheck = { type: "recheck", cause: "client_change" } as const;
      await sql1("update clients set status = 'active' where id = $1", [a.c1.id]);
      try {
        await command(order.id, null, { command: recheck }); // moves nothing, changes a reason
      } finally {
        await sql1("update clients set status = 'onboarding' where id = $1", [a.c1.id]);
      }
      await command(order.id, "supervisor", {
        command: { type: "hold", reason: "address_problem" },
      });
      await command(order.id, "client_admin", {
        command: { type: "hold", reason: "cancellation_requested" },
      });
      await command(order.id, "admin", { command: { type: "release" }, expectedVersion: 4 });
      await command(order.id, "admin", {
        command: { type: "cancel" },
        note: { body: "Not wanted any more" },
      });

      const staff = (await page(cookies.operator, order.id)).items;
      expect(staff.map((e) => [e.version, e.toStatus, e.actor.name, e.text])).toEqual([
        [6, "CANCELLED", "Person admin", "Cancelled."],
        [
          5,
          "NEW",
          "Person admin",
          "Released from hold. New. Can't ship yet: Product not matched, Client not active, Waiting for stock check.",
        ],
        [4, "ON_HOLD", "Person client_admin", "Cancellation requested."],
        [3, "ON_HOLD", "Person supervisor", "Put on hold: Address problem."],
        [
          2,
          "NEW",
          null,
          "Checked again (client status changed). Can't ship yet: Product not matched, Waiting for stock check.",
        ],
        [1, "NEW", null, "Order received (Manual entry)."],
      ]);
      expect(staff.map((e) => e.actor.kind)).toEqual([
        "staff",
        "staff",
        "client",
        "staff",
        "system",
        "system",
      ]);

      for (const role of CLIENTS) {
        const { items } = await page(cookies[role], order.id);
        expect(items.map((e) => [e.version, e.actor.name, e.text])).toEqual([
          [6, "Org note-a", "Cancelled."],
          [5, "Org note-a", "Released from hold. New."],
          [4, "Person client_admin", "Cancellation requested."],
          [3, "Org note-a", "On hold: Address problem."],
          [1, null, "Order received."],
        ]);
        const raw = JSON.stringify((await at(`${order.id}/history`, cookies[role])).body);
        for (const staffRole of STAFF) {
          expect(raw).not.toContain(`Person ${staffRole}`);
          expect(raw).not.toContain(ids[staffRole]);
        }
        const seen: number[] = [];
        let cursor: string | null = "";
        while (cursor !== null) {
          const next: Awaited<ReturnType<typeof page>> = await page(
            cookies[role],
            order.id,
            `?limit=2${cursor ? `&cursor=${cursor}` : ""}`,
          );
          seen.push(...next.items.map((e) => e.version));
          cursor = next.nextCursor;
        }
        expect(seen).toEqual([6, 5, 4, 3, 1]);
      }
      // The order itself, as the client's drawer shows it: no staff name either.
      expect(JSON.stringify(await detail(cookies.client_admin, order.id))).not.toMatch(/Person/);
    });

    it.each(["limit=0", "cursor=junk", "cursor=WyIxIl0"])("?%s is 422", async (query) => {
      const order = await newOrder(a, a.c1.id);
      const res = await at(`${order.id}/history?${query}`, cookies.admin);
      expect([res.status, res.body.code, paths(res)]).toEqual([
        422,
        "VALIDATION_FAILED",
        [query.split("=")[0]],
      ]);
    });
  });

  it("AC-24: the order and its history are the same 404 outside the scope, for every role", async () => {
    const near = await newOrder(a, a.c1.id);
    const far = await newOrder(a, a.c2.id);
    const foreign = await newOrder(b, b.c1.id);
    for (const role of ROLES) {
      const all = role === "admin" || role === "finance";
      for (const path of ["", "/history"]) {
        for (const id of [...(all ? [] : [far.id]), foreign.id, crypto.randomUUID()]) {
          const res = await at(`${id}${path}`, cookies[role]);
          expect([res.status, res.body], `${role} ${path}`).toEqual([404, NOT_FOUND]);
        }
        expect((await at(`${near.id}${path}`, cookies[role])).status, role).toBe(200);
        // Nothing in a query widens it.
        const wider = `${foreign.id}${path}?clientId=${b.c1.id}&orgId=${b.org.id}`;
        expect((await at(wider, cookies[role])).status).toBe(404);
      }
    }
    for (const path of ["", "/history"]) {
      expect((await at(`${near.id}${path}`, "")).status).toBe(401);
      expect((await at(`nope${path}`, cookies.admin)).status).toBe(400);
      expect((await at(`${near.id}${path}`, adminB)).status).toBe(404);
    }
  });

  it("AC-24: the role table of the spec, on all four routes", async () => {
    const own = await newOrder(a, a.c1.id, { order: { shipTo: FULL } });
    await made(cookies.operator, own.id, { type: "internal", body: "Only ours" });
    await made(cookies.operator, own.id, { body: "For both", visibleToClient: true });
    const table: Record<string, unknown> = {};
    for (const role of ROLES) {
      const cookie = cookies[role];
      const reads = [];
      for (const path of ["", "/notes", "/history"]) {
        reads.push((await at(`${own.id}${path}`, cookie)).status);
      }
      const write = await post(cookie, own.id, note({ type: "ok_to_dispatch", body: "Go" }));
      const internal = await post(cookie, own.id, note({ type: "internal", body: "Ours" }));
      const { items } = (await get(cookie, own.id)).body as { items: { text: string }[] };
      table[role] = [
        reads.join(" "),
        items.some((n) => n.text === "Only ours") ? "all notes" : "visible notes",
        write.status,
        internal.status,
        (await detail(cookie, own.id)).shipTo.address1 === null ? "masked" : "full",
      ];
    }
    const staff = ["200 200 200", "all notes", 201, 201, "full"];
    expect(table).toEqual({
      admin: staff,
      finance: ["200 200 200", "all notes", 201, 201, "masked"],
      supervisor: staff,
      operator: staff,
      client_admin: ["200 200 200", "visible notes", 201, 422, "full"],
      client_viewer: ["200 200 200", "visible notes", 403, 403, "full"],
    });
    // A warehouse user of another warehouse, and one signed out, reach none of the four.
    const { cookie: elsewhere } = await invitePerson(h, cookies.admin, {
      role: "operator",
      warehouseIds: [a.w2.id],
    });
    for (const [cookie, status] of [
      [elsewhere, 404],
      ["", 401],
    ] as const) {
      const answers = [(await post(cookie, own.id, note())).status];
      for (const path of ["", "/notes", "/history"]) {
        answers.push((await at(`${own.id}${path}`, cookie)).status);
      }
      expect(answers).toEqual([status, status, status, status]);
    }
  });

  describe("AC-22: the latest note on the list", () => {
    const latest = async (role: Role, orderId: string): Promise<OrderListItem["latestNote"]> => {
      const res = (await api(h, cookies[role]).get(
        `/api/v1/orders?tab=all&limit=100&clientId=${a.c1.id}`,
      )) as unknown as Res;
      return orderListSchema.parse(res.body).items.find((o) => o.id === orderId)!.latestNote;
    };

    it("is the newest one each side may read, on one short line", async () => {
      const order = await newOrder(a, a.c1.id);
      expect(await latest("operator", order.id)).toBeNull();
      await made(cookies.operator, order.id, {
        body: `Shared\n\nwith you ${"x".repeat(200)}`,
        visibleToClient: true,
      });
      await made(cookies.operator, order.id, { type: "internal", body: "For us" });
      for (const role of STAFF) {
        expect(await latest(role, order.id), role).toEqual({
          type: "internal",
          holdReason: null,
          text: "For us",
          createdAt: expect.any(String) as string,
        });
      }
      for (const role of CLIENTS) {
        const note = await latest(role, order.id);
        expect(note, role).toMatchObject({ type: "customer_issue" });
        expect(note!.text).toBe(`Shared with you ${"x".repeat(124)}`);
      }
    });

    it("a hold without words has its reason, and one that can't be read has no text", async () => {
      const held = await newOrder(a, a.c1.id);
      await command(held.id, "admin", { command: { type: "hold", reason: "stock_problem" } });
      expect(await latest("operator", held.id)).toMatchObject({
        type: "hold_reason",
        holdReason: "stock_problem",
        text: null,
      });
      const order = await newOrder(a, a.c1.id);
      const { id } = await made(cookies.operator, order.id);
      await sql1("update order_notes set body_enc = 'nonsense' where id = $1", [id]);
      const report = vi.spyOn(sentry, "reportToSentry").mockImplementation(() => undefined);
      try {
        for (let i = 0; i < 2; i++) {
          expect(await latest("operator", order.id)).toMatchObject({ text: null });
        }
        await get(cookies.operator, order.id);
        // Once for the note, whichever screen reads it.
        expect(report.mock.calls).toEqual([
          [
            "order.note_unreadable",
            { count: 1, code: "NOT_ENCRYPTED", noteId: id, orderId: order.id },
          ],
        ]);
      } finally {
        report.mockRestore();
      }
    });
  });

  describe("logs", () => {
    /** Runs `fn` and returns every line Nest logged meanwhile. */
    async function logged(fn: () => Promise<void>): Promise<unknown[]> {
      const lines: unknown[] = [];
      const spies = (["log", "warn", "error", "debug", "verbose", "fatal"] as const).map((level) =>
        vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
          lines.push([level, ...args]);
        }),
      );
      try {
        await fn();
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      return lines;
    }

    /** Without the lines the worker, which runs in this process, writes in its own time. */
    const requestLines = (lines: unknown[]) =>
      lines.filter((line) => {
        const [level, entry, ...rest] = line as [string, unknown, ...unknown[]];
        return !(level === "log" && isWorkerLine(entry) && rest.length === 0);
      });

    it("AC-10: a note that can't be decrypted is marked, logged once and reported once", async () => {
      const order = await newOrder(a, a.c1.id);
      const { id } = await made(cookies.admin, order.id, { body: "Broken" });
      await made(cookies.admin, order.id, { body: "Whole" });
      await sql1("update order_notes set body_enc = 'v1:k9:AAAA' where id = $1", [id]);
      const report = vi.spyOn(sentry, "reportToSentry").mockImplementation(() => undefined);
      try {
        const lines = await logged(async () => {
          const res = await get(cookies.operator, order.id);
          expect(res.status).toBe(200);
          expect(res.body.items).toMatchObject([
            { text: "Whole", unreadable: false },
            { id, text: null, unreadable: true },
          ]);
        });
        const code = "UNKNOWN_KEY_ID";
        const written = requestLines(lines);
        expect(written).toEqual([
          [
            "error",
            { event: "order.note_unreadable", count: 1, notes: [{ id, code, orderId: order.id }] },
          ],
        ]);
        // A key id that is gone is about the keys, whatever the note.
        expect(report.mock.calls).toEqual([
          ["order.note_keys", { count: 1, code, noteId: id, orderId: order.id }],
        ]);
        // Read again it is logged again, and not reported again.
        report.mockClear();
        const again = await logged(async () => void (await get(cookies.finance, order.id)));
        expect(requestLines(again)).toEqual(written);
        expect(report).not.toHaveBeenCalled();
        // On the page where it is not shown yet, it is not logged either.
        const notShown = await logged(
          async () => void (await get(cookies.operator, order.id, "?limit=1")),
        );
        expect(requestLines(notShown)).toEqual([]);
        expect(report).not.toHaveBeenCalled();
      } finally {
        report.mockRestore();
      }
    });

    it("AC-10: many that can't be read are one line and one report, about the keys", async () => {
      const order = await newOrder(a, a.c1.id);
      const made3 = [];
      for (let i = 0; i < 3; i++) made3.push((await made(cookies.admin, order.id)).id);
      const second = await newOrder(a, a.c1.id, { order: { shipTo: FULL } });
      const lone = (await made(cookies.admin, second.id)).id;
      // Another note's text: the right key id, and it does not decrypt.
      await sql1(
        `update order_notes set body_enc = (select body_enc from order_notes where id = $1)
          where order_id = $2`,
        [lone, order.id],
      );
      const report = vi.spyOn(sentry, "reportToSentry").mockImplementation(() => undefined);
      const code = "DECRYPTION_FAILED";
      try {
        const lines = await logged(async () => void (await get(cookies.operator, order.id)));
        expect(requestLines(lines)).toEqual([
          [
            "error",
            {
              event: "order.note_unreadable",
              count: 3,
              notes: [...made3].reverse().map((id) => ({ id, code, orderId: order.id })),
            },
          ],
        ]);
        expect(report.mock.calls).toEqual([["order.note_keys", { count: 3, code }]]);
        // One damaged note is a note: on its page alone, and on the list.
        await sql1("update order_notes set body_enc = left(body_enc, -8) where id = $1", [lone]);
        report.mockClear();
        await get(cookies.operator, second.id);
        expect(report.mock.calls).toEqual([
          ["order.note_unreadable", { count: 1, code, noteId: lone, orderId: second.id }],
        ]);
        // The list: two latest notes and an address of one request are still one of each.
        await sql1("update orders set ship_to_city_enc = 'x' where id = $1", [second.id]);
        report.mockClear();
        const listed = await logged(async () => {
          await api(h, cookies.operator).get(`/api/v1/orders?tab=all&limit=2&clientId=${a.c1.id}`);
        });
        expect(requestLines(listed)).toHaveLength(1);
        expect(report.mock.calls).toEqual([
          ["order.address_keys", { count: 3, code: `NOT_ENCRYPTED, ${code}` }],
        ]);
      } finally {
        report.mockRestore();
        await blankAddress(second.id);
      }
    });

    it("AC-23: no word of a note reaches a log line, an error answer, the audit log or an event", async () => {
      const order = await newOrder(a, a.c1.id);
      const word = "Zebulonquill";
      const key = crypto.randomUUID();
      const refusals: Res[] = [];
      const reads: Res[] = [];
      const lines = await logged(async () => {
        expect((await post(cookies.admin, order.id, note({ body: word }), key)).status).toBe(201);
        await get(cookies.admin, order.id);
        // The other routes of the drawer, the list, and a refusal of each.
        for (const path of ["", "/history", "/notes?cursor=junk", "/history?cursor=junk"]) {
          reads.push(await at(`${order.id}${path}`, cookies.admin));
          reads.push(await at(`${order.id}${path}`, adminB));
        }
        await api(h, cookies.admin).get("/api/v1/orders?tab=all");
        for (const [cookie, over, k] of [
          [cookies.admin, { body: `${word} 2` }, key],
          [cookies.admin, { body: word.repeat(500) }],
          [cookies.admin, { body: `${word}\u0000` }],
          [cookies.admin, { body: word, [word]: word }],
          [cookies.admin, { body: word, type: word }],
          [cookies.admin, { body: word, type: "internal", visibleToClient: true }],
          [cookies.admin, { body: word, type: "cancellation" }],
          [cookies.client_viewer, { body: word }],
          [adminB, { body: word }],
        ] as [string, object, string?][]) {
          refusals.push(await post(cookie, order.id, note(over), k));
        }
      });
      expect(refusals.map((r) => r.status)).toEqual([409, 422, 422, 422, 422, 422, 422, 403, 404]);
      const refusedReads = reads.filter((r) => r.status !== 200);
      expect(refusedReads.map((r) => r.status)).toEqual([404, 404, 422, 422, 422, 422]);
      expect(JSON.stringify(refusedReads.map((r) => r.body))).not.toContain(word);
      expect(JSON.stringify(lines)).toContain("order.note_added");
      expect(JSON.stringify(lines)).not.toContain(word);
      expect(JSON.stringify(refusals.map((r) => r.body))).not.toContain(word);
      for (const table of ["audit_log", "outbox", "order_events", "order_notes"]) {
        expect(JSON.stringify(await sql1(`select * from ${table}`)), table).not.toContain(word);
      }
    });
  });

  describe("spec 0021 AC-22 and AC-26: the stock of each line", () => {
    const product = async (org: Org, clientId: string, sku: string) =>
      (
        await sql1<{ id: string }>(
          "insert into skus (org_id, client_id, sku, name) values ($1, $2, $3, 'Tee') returning id",
          [org.org.id, clientId, sku],
        )
      )[0]!.id;
    const count = async (cookie: string, clientId: string, skuId: string, quantity: number) => {
      const body = { clientId, lines: [{ skuId, quantity }] };
      const req = api(h, cookie).post("/api/v1/stock/opening", body);
      expect((await req.set("idempotency-key", crypto.randomUUID())).status).toBe(201);
    };
    const stockOf = async (cookie: string, orderId: string) =>
      (await detail(cookie, orderId)).lines.map((line) => line.stock);

    beforeAll(async () => {
      await h.owner.transaction(async (tx) => {
        for (const wh of [a.w1, a.w2, b.w1]) await ensureTestStockLocation(tx, wh);
      });
      await sql1("update clients set status = 'active' where id = any($1)", [
        [a.c1.id, a.c2.id, b.c1.id],
      ]);
    });

    it("every role reads what a line holds, what the order needs and what is available", async () => {
      const skuId = await product(a, a.c1.id, "HELD-TEE");
      await count(cookies.admin, a.c1.id, skuId, 5);
      // One product on two lines: each holds its own units, and the order needs the sum.
      const ready = await newOrder(a, a.c1.id, {
        status: "READY_TO_SHIP",
        order: {
          lines: [
            { title: "Tee", quantity: 2, skuId },
            { title: "Tee again", quantity: 1, skuId },
          ],
        },
      });
      const short = await newOrder(a, a.c1.id, {
        status: "AWAITING_STOCK",
        order: { lines: [{ title: "Tee", quantity: 8, skuId }] },
      });
      for (const role of ROLES) {
        expect(await stockOf(cookies[role], ready.id), role).toEqual([
          { reserved: 2, needed: 3, available: 5 },
          { reserved: 1, needed: 3, available: 5 },
        ]);
        expect(await stockOf(cookies[role], short.id), role).toEqual([
          { reserved: 0, needed: 8, available: 5 },
        ]);
      }
      // Another client's and another org's order, with stock of their own, stay a 404.
      for (const [org, client, cookie] of [
        [a, a.c2, cookies.admin],
        [b, b.c1, adminB],
      ] as const) {
        const other = await product(org, client.id, "FAR-TEE");
        await count(cookie, client.id, other, 1);
        const far = await newOrder(org, client.id, {
          status: "READY_TO_SHIP",
          order: { lines: [{ title: "Tee", quantity: 1, skuId: other }] },
        });
        for (const role of ROLES) {
          if (org === a && (role === "admin" || role === "finance")) continue;
          const res = await at(far.id, cookies[role]);
          expect([res.status, res.body], role).toEqual([404, NOT_FOUND]);
        }
      }
    });

    it("no product or no stock control is null, also in the answer of a match", async () => {
      const skuId = await product(a, a.c1.id, "MATCH-TEE");
      const order = await newOrder(a, a.c1.id, {
        order: {
          lines: [
            { title: "Blue shirt", quantity: 2 },
            { title: "Sticker", quantity: 1 },
          ],
        },
      });
      const { lines, orderVersion } = await detail(cookies.operator, order.id);
      expect(lines.map((line) => line.stock)).toEqual([null, null]);
      const res = await api(h, cookies.admin)
        .put(`/api/v1/orders/${order.id}/lines/${lines[0]!.id}/sku`, {
          expectedVersion: orderVersion,
          skuId,
        })
        .set("idempotency-key", crypto.randomUUID());
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(orderDetailSchema.parse(res.body).lines.map((line) => line.stock)).toEqual([
        { reserved: 0, needed: 2, available: 0 },
        null,
      ]);
      await sql1("update clients set shipping_only = true where id = $1", [a.c1.id]);
      try {
        expect(await stockOf(cookies.client_viewer, order.id)).toEqual([null, null]);
      } finally {
        await sql1("update clients set shipping_only = false where id = $1", [a.c1.id]);
      }
    });

    afterAll(async () => {
      await expectLedgerMatches(h.owner);
      await expectReservationsMatch(h.owner);
    });
  });
});
