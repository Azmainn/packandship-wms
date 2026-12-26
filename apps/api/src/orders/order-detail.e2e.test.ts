import { Logger } from "@nestjs/common";
import { applyOrderCommand, type DataProtection, type TenantScope } from "@pns/db";
import { createTestOrder, testBaseUrl } from "@pns/db/testing";
import { ORDER_NOTE_TYPES, type OrderNoteType, ROLES, type Role } from "@pns/domain";
import {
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
        expect(lines).toEqual([
          ["error", { event: "order.note_unreadable", noteId: id, orderId: order.id }],
        ]);
        expect(report.mock.calls).toEqual([
          ["order note unreadable", { noteId: id, orderId: order.id }],
        ]);
        // Read again it is logged again, and not reported again.
        report.mockClear();
        expect(await logged(async () => void (await get(cookies.finance, order.id)))).toEqual(
          lines,
        );
        expect(report).not.toHaveBeenCalled();
        // On the page where it is not shown yet, it is not logged either.
        expect(
          await logged(async () => void (await get(cookies.operator, order.id, "?limit=1"))),
        ).toEqual([]);
        expect(report).not.toHaveBeenCalled();
      } finally {
        report.mockRestore();
      }
    });

    it("AC-23: no word of a note reaches a log line, an error answer, the audit log or an event", async () => {
      const order = await newOrder(a, a.c1.id);
      const word = "Zebulonquill";
      const key = crypto.randomUUID();
      const refusals: Res[] = [];
      const lines = await logged(async () => {
        expect((await post(cookies.admin, order.id, note({ body: word }), key)).status).toBe(201);
        await get(cookies.admin, order.id);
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
      expect(JSON.stringify(lines)).toContain("order.note_added");
      expect(JSON.stringify(lines)).not.toContain(word);
      expect(JSON.stringify(refusals.map((r) => r.body))).not.toContain(word);
      for (const table of ["audit_log", "outbox", "order_events", "order_notes"]) {
        expect(JSON.stringify(await sql1(`select * from ${table}`)), table).not.toContain(word);
      }
    });
  });
});
