import { Logger } from "@nestjs/common";
import { createDataProtection, type DataProtection, decryptShipTo, schema as s } from "@pns/db";
import { createTestOrder, ensureTestStockLocation, testBaseUrl, testKey } from "@pns/db/testing";
import { ROLES, type Role } from "@pns/domain";
import { orderCreateResultSchema, type OrderListItem, orderListSchema } from "@pns/shared";
import { eq } from "drizzle-orm";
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

// Integration (spec 0016 AC-3 to AC-12, AC-21): entering an order by
// hand, the Ready to ship list, and the wall between clients for all six roles. Every made up
// customer detail below holds one of these words, so a leak is easy to find.
const baseUrl = testBaseUrl();

type Org = Awaited<ReturnType<typeof makeOrg>>;
type Res = { status: number; body: Record<string, unknown> };

const NOT_FOUND = { code: "NOT_FOUND", message: "Client not found" };
const JANE = {
  name: "Jane Quillfeather",
  company: "Quillfeather Works",
  address1: "1 Zebulon St",
  city: "Austin",
  region: "TX",
  postalCode: "78701",
  phone: "512-555-0142",
  email: "jane@quillfeather.example",
};
const PRIVATE = /quillfeather|zebulon|555-0142/i;

describe.skipIf(!baseUrl && !process.env.CI)("orders API and isolation (spec 0016)", () => {
  let h: Harness;
  let a: Org;
  let b: Org;
  let pg: Client; // the owner login, unfiltered, for checks and fixtures
  let dp: DataProtection;
  let cookies: Record<Role, string>;
  let ids: Record<Role, string>;
  let adminB: string;
  const stores: Record<string, string> = {};
  /** One active product per client, 5.25 oz. */
  const products: Record<string, string> = {};
  let n = 0;

  const sql1 = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await pg.query<T>(text, params)).rows;
  const count = async (text: string, params: unknown[] = []) =>
    Number((await sql1<{ n: number }>(`select count(*)::int as n from ${text}`, params))[0]!.n);

  const post = (cookie: string, body: object, key: string | null = crypto.randomUUID()) => {
    const req = api(h, cookie).post("/api/v1/orders", body);
    return (key === null ? req : req.set("idempotency-key", key)) as unknown as Promise<Res>;
  };
  const list = (cookie: string, query = "") =>
    api(h, cookie).get(`/api/v1/orders${query}`) as unknown as Promise<Res>;
  const listed = async (cookie: string, query = ""): Promise<OrderListItem[]> => {
    const res = await list(cookie, `?limit=100${query}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return orderListSchema.parse(res.body).items;
  };
  const bodyFor = (clientId: string, over: object = {}) => ({
    clientId,
    shipTo: JANE,
    lines: [{ skuId: products[clientId]!, quantity: 1 }],
    ...over,
  });
  const make = async (over: object = {}, clientId = a.c1.id) => {
    const res = await post(cookies.admin, bodyFor(clientId, over));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return orderCreateResultSchema.parse(res.body).order;
  };
  /**
   * The worker runs in this process and answers an order that waits for a stock check in its own
   * time, with a row of history (spec 0021). An earlier test's order must not be answered between
   * two counts.
   */
  const stockAnswered = () =>
    expect
      .poll(
        () =>
          sql1(
            `select number from orders
              where status = 'NEW' and readiness_blockers = array['stock_pending'] order by 1`,
          ),
        {
          timeout: 10_000,
          interval: 50,
          message: "the worker never answered these orders for stock",
        },
      )
      .toEqual([]);
  /** Everything a create could leave behind, so "writes nothing" is one comparison. */
  const written = async () => {
    await stockAnswered();
    return {
      orders: await count("orders"),
      lines: await count("order_lines"),
      history: await count("order_events"),
      audit: await count("audit_log"),
      events: await count("outbox"),
      numbers: (await sql1(
        "select org_id, name, value from org_counters order by 1, 2",
      )) as unknown,
    };
  };
  const paths = (res: Res) =>
    (res.body.details as { issues: { path: string }[] }).issues.map((i) => i.path);

  const newProduct = async (org: Org, clientId: string, over: Record<string, unknown> = {}) => {
    const row = { name: "Black tee", status: "active", weight: 5.25, image: null, ...over };
    const [sku] = await sql1<{ id: string }>(
      `insert into skus (org_id, client_id, sku, name, status, weight_oz, image_url, archived_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [
        org.org.id,
        clientId,
        `SKU-${++n}`,
        row.name,
        row.status,
        row.weight,
        row.image,
        row.status === "archived" ? new Date() : null,
      ],
    );
    return sku!.id;
  };
  /** A client that can take orders: active and shipping only unless told otherwise. */
  const setUp = async (org: Org, clientId: string, status = "active", shippingOnly = true) => {
    await sql1(
      "update clients set status = $2, shipping_only = $3, archived_at = $4 where id = $1",
      [clientId, status, shippingOnly, status === "archived" ? new Date() : null],
    );
    const [store] = await sql1<{ id: string }>(
      `insert into stores (org_id, client_id, channel, name, status)
       values ($1, $2, 'manual', 'Manual and CSV', 'active') returning id`,
      [org.org.id, clientId],
    );
    stores[clientId] = store!.id;
    products[clientId] = await newProduct(org, clientId);
  };
  const newClient = async (status: string, shippingOnly = true) => {
    const [row] = await sql1<{ id: string }>(
      `insert into clients (org_id, warehouse_id, code, name)
       values ($1, $2, $3, 'Extra') returning id`,
      [a.org.id, a.w1.id, `X${++n}`],
    );
    await setUp(a, row!.id, status, shippingOnly);
    return row!.id;
  };

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    a = await makeOrg(h, "ord-a");
    b = await makeOrg(h, "ord-b");
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    const { DATA_PROTECTION } = await import("../infra.module.js");
    dp = h.app.get<DataProtection>(DATA_PROTECTION);
    for (const [org, client] of [
      [a, a.c1],
      [a, a.c2],
      [b, b.c1],
    ] as const) {
      await setUp(org, client.id);
    }
    // An order of a client with stock control is Ready only with real stock (spec 0021).
    await h.owner.transaction((tx) => ensureTestStockLocation(tx, a.w1));
    ({ cookies, ids } = await makeRoles(h, await makeAdmin(h, a.org.id, "admin@ord-a.test"), {
      supervisor: { warehouseIds: [a.w1.id] },
      operator: { warehouseIds: [a.w1.id] },
      client_admin: { clientIds: [a.c1.id] },
      client_viewer: { clientIds: [a.c2.id] },
    }));
    adminB = (await makeAdmin(h, b.org.id, "admin@ord-b.test")).cookie;
  }, 180_000);

  afterAll(async () => {
    await pg?.end();
    await h?.close();
  });

  // The role table in spec 0016. Runs first, on exactly three orders.
  describe("AC-21: the role table", () => {
    let o1: OrderListItem;
    let o2: OrderListItem;
    let oB: OrderListItem;
    /** One order of each client that cannot ship: on All orders only. */
    let w1: OrderListItem;
    let w2: OrderListItem;
    let wB: OrderListItem;
    const waiting = { shipTo: { ...JANE, postalCode: "" }, allowIncomplete: true };
    const visible = (): Record<Role, string[]> => ({
      admin: [o1.id, o2.id],
      finance: [o1.id, o2.id],
      supervisor: [o1.id],
      operator: [o1.id],
      client_admin: [o1.id],
      client_viewer: [o2.id],
    });

    beforeAll(async () => {
      o1 = await make();
      o2 = await make({}, a.c2.id);
      const res = await post(adminB, bodyFor(b.c1.id));
      oB = orderCreateResultSchema.parse(res.body).order;
      w1 = await make(waiting);
      w2 = await make(waiting, a.c2.id);
      wB = orderCreateResultSchema.parse(
        (await post(adminB, bodyFor(b.c1.id, waiting))).body,
      ).order;
    });

    it("GET /orders lists exactly the orders in each role's scope, oldest first (AC-10)", async () => {
      for (const role of ROLES) {
        const own = visible()[role];
        expect(
          (await listed(cookies[role])).map((o) => o.id),
          role,
        ).toEqual(own);
        // A client outside the scope is an empty list, not an error; one inside narrows it.
        for (const [clientId, id] of [
          [a.c1.id, o1.id],
          [a.c2.id, o2.id],
          [b.c1.id, oB.id],
          [crypto.randomUUID(), ""],
        ] as const) {
          const narrowed = await listed(cookies[role], `&clientId=${clientId}`);
          expect(
            narrowed.map((o) => o.id),
            role,
          ).toEqual(own.filter((v) => v === id));
        }
      }
      expect((await listed(adminB)).map((o) => o.id)).toEqual([oB.id]);
    });

    it("tab=all adds the waiting orders of the same clients, and of no other (AC-10)", async () => {
      const waits: Record<string, string> = { [o1.id]: w1.id, [o2.id]: w2.id };
      for (const role of ROLES) {
        // Newest first: both waiting orders came after both Ready ones.
        const ready = visible()[role].reverse();
        const all = [...ready.map((id) => waits[id]!), ...ready];
        const items = await listed(cookies[role], "&tab=all");
        expect(
          items.map((o) => o.id),
          role,
        ).toEqual(all);
        for (const { shipTo } of items) {
          expect(shipTo.name, role).toBe(role === "finance" ? "J. Q***" : "Jane Quillfeather");
        }
        const foreign = await listed(cookies[role], `&tab=all&clientId=${b.c1.id}`);
        expect(foreign, role).toEqual([]);
      }
      expect((await listed(adminB, "&tab=all")).map((o) => o.id)).toEqual([wB.id, oB.id]);
      const narrowed = await listed(cookies.admin, `&tab=all&clientId=${a.c2.id}`);
      expect(narrowed.map((o) => o.id)).toEqual([w2.id, o2.id]);
    });

    it("customer details: five roles read three in full, finance reads them masked (AC-12)", async () => {
      for (const role of ROLES) {
        const [first] = await listed(cookies[role]);
        expect(first!.shipTo, role).toEqual({
          name: role === "finance" ? "J. Q***" : "Jane Quillfeather",
          city: "Austin",
          region: "TX",
          unreadable: false,
        });
        // Nothing else of the address, for any role.
        const all = JSON.stringify((await list(cookies[role])).body);
        expect(all, role).not.toMatch(/zebulon|78701|555-0142|Quillfeather Works|@quillfeather/i);
      }
      // The create answer is masked by the same code, so it holds no more either.
      expect(o1.shipTo.name).toBe("Jane Quillfeather");
    });

    it("POST: admin, supervisor and client admin; the others get 403 and only an authz.denied row (AC-9)", async () => {
      for (const role of ["finance", "operator", "client_viewer"] as const) {
        const before = await written();
        const clientId = role === "client_viewer" ? a.c2.id : a.c1.id;
        const res = await post(cookies[role], bodyFor(clientId));
        expect([res.status, res.body.code], role).toEqual([403, "FORBIDDEN"]);
        // Nor with the flag; the second refusal in a row adds no second audit row.
        expect((await post(cookies[role], bodyFor(clientId, waiting))).status, role).toBe(403);
        expect(await written(), role).toEqual({ ...before, audit: before.audit + 1 });
        const rows = await sql1(
          "select details from audit_log where action = 'authz.denied' and actor_user_id = $1",
          [ids[role]],
        );
        expect(rows).toEqual([
          { details: { action: "orders.create", route: "POST /api/v1/orders" } },
        ]);
      }
    });

    it("any other client is the same 404, and nothing is written (AC-7)", async () => {
      const before = await written();
      for (const [role, hidden] of [
        ["admin", [b.c1.id]],
        ["supervisor", [a.c2.id, b.c1.id]],
        ["client_admin", [a.c2.id, b.c1.id]],
      ] as const) {
        for (const clientId of [...hidden, crypto.randomUUID()]) {
          for (const over of [{}, waiting]) {
            const res = await post(cookies[role], { ...bodyFor(a.c1.id, over), clientId });
            expect([res.status, res.body], role).toEqual([404, NOT_FOUND]);
          }
        }
      }
      expect(await written()).toEqual(before);
    });

    it("signed out gets 401 on both; an admin without two factor gets 403", async () => {
      expect([(await list("")).status, (await post("", bodyFor(a.c1.id))).status]).toEqual([
        401, 401,
      ]);
      const { cookie } = await invitePerson(h, cookies.admin, { role: "admin" });
      for (const res of [await list(cookie), await post(cookie, bodyFor(a.c1.id))]) {
        expect(res.body.code).toBe("MFA_ENROLLMENT_REQUIRED");
      }
    });

    it("a supervisor and a client admin enter an order for their own client", async () => {
      for (const role of ["supervisor", "client_admin"] as const) {
        const res = await post(cookies[role], bodyFor(a.c1.id));
        expect([res.status, res.body.created], role).toEqual([201, true]);
        const { order } = orderCreateResultSchema.parse(res.body);
        expect(order).toMatchObject({ status: "READY_TO_SHIP", client: { id: a.c1.id } });
        const [event] = await sql1(
          "select actor_user_id from audit_log where action = 'order.imported' and target_id = $1",
          [order.id],
        );
        expect(event).toEqual({ actor_user_id: ids[role] });
      }
    });
  });

  it("AC-3: a complete order is Ready at once, all of it written by the import", async () => {
    const key = crypto.randomUUID();
    const before = Date.now();
    const second = await newProduct(a, a.c1.id, { name: "Mug", weight: 12 });
    const res = await post(
      cookies.admin,
      bodyFor(a.c1.id, {
        lines: [
          { skuId: second, quantity: 2 },
          { skuId: products[a.c1.id], quantity: 3 },
        ],
      }),
      key.toUpperCase(),
    );
    expect(res.status).toBe(201);
    const { order, created } = orderCreateResultSchema.parse(res.body);
    expect(created).toBe(true);
    const [row] = await h.owner.transaction((tx) =>
      tx.select().from(s.orders).where(eq(s.orders.id, order.id)),
    );
    expect(row).toMatchObject({
      orgId: a.org.id,
      clientId: a.c1.id,
      storeId: stores[a.c1.id],
      warehouseId: a.w1.id,
      source: "manual",
      sourceId: `manual:${key}`,
      status: "READY_TO_SHIP",
      readinessBlockers: [],
      addressProblems: [],
      channelPaid: false,
      channelPaymentStatus: null,
      servicePromise: null,
      tags: [],
      shipToCountry: "US",
    });
    expect(row!.number).toMatch(/^PS-\d{6}$/);
    expect(row!.placedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(row!.placedAt.getTime()).toBeLessThanOrEqual(Date.now());
    // Stored encrypted, and readable with the API's own keys.
    expect(JSON.stringify(row)).not.toMatch(PRIVATE);
    expect(decryptShipTo(dp, { orgId: a.org.id, orderId: order.id }, row!)).toEqual({
      ...JANE,
      address2: null,
      country: "US",
    });
    expect(
      await sql1(
        "select line_no, title, quantity, sku_id, external_sku from order_lines where order_id = $1 order by line_no",
        [order.id],
      ),
    ).toEqual([
      { line_no: 1, title: "Mug", quantity: 2, sku_id: second, external_sku: null },
      {
        line_no: 2,
        title: "Black tee",
        quantity: 3,
        sku_id: products[a.c1.id],
        external_sku: null,
      },
    ]);
    expect(
      await sql1(
        "select command, to_status, actor_user_id from order_events where order_id = $1 order by order_version",
        [order.id],
      ),
    ).toEqual([
      { command: "import", to_status: "NEW", actor_user_id: ids.admin },
      { command: "recheck", to_status: "READY_TO_SHIP", actor_user_id: ids.admin },
    ]);
    expect(
      await sql1("select action, details from audit_log where target_id = $1", [order.id]),
    ).toEqual([{ action: "order.imported", details: { source: "manual" } }]);
    expect(
      await sql1("select type from outbox where payload->>'orderId' = $1 and type = $2", [
        order.id,
        "order.imported",
      ]),
    ).toHaveLength(1);
  });

  it("AC-11: an item holds exactly the named fields, and the create answer is that item", async () => {
    const image = "https://example.com/tee.webp";
    const skuId = await newProduct(a, a.c1.id, { name: "Shape tee", image });
    const noWeight = await newProduct(a, a.c1.id, { weight: null });
    const order = await make({
      lines: [
        { skuId, quantity: 2 },
        { skuId: products[a.c1.id], quantity: 3 },
      ],
    });
    expect((await listed(cookies.admin)).find((o) => o.id === order.id)).toEqual(order);
    // The raw answer, before a schema could drop a field.
    const raw = (await list(cookies.admin, "?limit=1&tab=all")).body as { items: unknown[] };
    expect(raw.items[0]).toEqual({
      id: order.id,
      number: expect.stringMatching(/^PS-/) as string,
      status: "READY_TO_SHIP",
      orderVersion: expect.any(Number) as number, // spec 0023 AC-10
      blockers: [],
      placedAt: expect.any(String) as string,
      client: { id: a.c1.id, code: "C1", name: "C1" },
      store: { id: stores[a.c1.id], name: "Manual and CSV", channel: "manual" },
      shipTo: { name: "Jane Quillfeather", city: "Austin", region: "TX", unreadable: false },
      lineCount: 2,
      unitCount: 5,
      firstLine: {
        title: "Shape tee",
        quantity: 2,
        sku: { id: skuId, sku: expect.any(String) as string, imageUrl: image, weightOz: 5.25 },
      },
      weightOz: 26.25,
      latestNote: null, // always there (spec 0018 AC-22)
      hold: null, // and so is this (spec 0020 AC-4)
    });
    const unknown = await make({
      lines: [
        { skuId, quantity: 1 },
        { skuId: noWeight, quantity: 1 },
      ],
    });
    expect(unknown.weightOz).toBeNull();
    expect(unknown.firstLine.sku!.weightOz).toBe(5.25);
  });

  it("an order that lost its first line, or every line, stays in the list", async () => {
    const mug = await newProduct(a, a.c1.id, { name: "Mug" });
    const order = await make({
      lines: [
        { skuId: products[a.c1.id], quantity: 2 },
        { skuId: mug, quantity: 3 },
      ],
    });
    // An edit marks a line and never deletes it (spec 0028), so the owner login does this.
    const read = async () => (await listed(cookies.admin)).find((o) => o.id === order.id);
    await sql1("delete from order_lines where order_id = $1 and line_no = 1", [order.id]);
    // The first of those that are left (spec 0028 AC-4).
    const next = { title: "Mug", quantity: 3, sku: { id: mug } };
    expect(await read()).toMatchObject({ lineCount: 1, unitCount: 3, firstLine: next });
    const gone = { title: "", quantity: 0, sku: null };
    await sql1("delete from order_lines where order_id = $1", [order.id]);
    const none = { lineCount: 0, unitCount: 0, weightOz: null, firstLine: gone };
    expect(await read()).toMatchObject(none);
  });

  it("AC-12: an order with only a company shows it to full roles, and nothing to finance", async () => {
    const order = await make({ shipTo: { ...JANE, name: "  ", company: "Quillfeather Works" } });
    const nameFor = async (role: Role) =>
      (await listed(cookies[role])).find((o) => o.id === order.id)!.shipTo.name;
    expect(await nameFor("operator")).toBe("Quillfeather Works");
    expect(await nameFor("finance")).toBeNull();
  });

  describe("AC-4: what can never be saved", () => {
    it.each<[string, (ok: ReturnType<typeof bodyFor>) => object, string[]]>([
      ["no client", ({ clientId: _, ...rest }) => rest, ["clientId"]],
      ["no lines", (ok) => ({ ...ok, lines: [] }), ["lines"]],
      [
        "501 lines",
        (ok) => ({ ...ok, lines: Array(501).fill({ description: "Tee", quantity: 1 }) }),
        ["lines"],
      ],
      ["an empty line", (ok) => ({ ...ok, lines: [{ quantity: 1 }] }), ["lines.0"]],
      [
        "a product and a description",
        (ok) => ({ ...ok, lines: [{ ...ok.lines[0], description: "Tee" }] }),
        ["lines.0"],
      ],
      ...["", "   ", "x".repeat(201), "two\nlines", "zero\u200bwidth"].map(
        (description) =>
          [
            `description ${JSON.stringify(description).slice(0, 20)}`,
            (ok: ReturnType<typeof bodyFor>) => ({ ...ok, lines: [{ description, quantity: 1 }] }),
            ["lines.0.description"],
          ] as [string, (ok: ReturnType<typeof bodyFor>) => object, string[]],
      ),
      ...[0, -1, 1.5, 100_001, "2"].map(
        (quantity) =>
          [
            `quantity ${JSON.stringify(quantity)}`,
            (ok: ReturnType<typeof bodyFor>) => ({ ...ok, lines: [{ ...ok.lines[0], quantity }] }),
            ["lines.0.quantity"],
          ] as [string, (ok: ReturnType<typeof bodyFor>) => object, string[]],
      ),
      [
        "one product on two lines",
        (ok) => ({
          ...ok,
          lines: [ok.lines[0], { skuId: ok.lines[0]!.skuId.toUpperCase(), quantity: 2 }],
        }),
        ["lines.1.skuId"],
      ],
      [
        "an address field over 1,000 characters",
        (ok) => ({ ...ok, shipTo: { ...JANE, address2: "x".repeat(1_001) } }),
        ["shipTo.address2"],
      ],
      [
        "a character that cannot be stored",
        (ok) => ({ ...ok, shipTo: { ...JANE, city: "Aus\u0000tin" } }),
        ["shipTo.city"],
      ],
      ["a flag that is no flag", (ok) => ({ ...ok, allowIncomplete: "yes" }), ["allowIncomplete"]],
      ["a country", (ok) => ({ ...ok, shipTo: { ...JANE, country: "CA" } }), ["shipTo"]],
      ...["orgId", "storeId", "status", "number", "source", "placedAt"].map(
        (forged) =>
          [
            `a forged ${forged}`,
            (ok: ReturnType<typeof bodyFor>) => ({ ...ok, [forged]: "forged-value" }),
            [""],
          ] as [string, (ok: ReturnType<typeof bodyFor>) => object, string[]],
      ),
    ])("%s", async (_, change, expected) => {
      const before = await written();
      const res = await post(cookies.admin, change(bodyFor(a.c1.id)));
      expect([res.status, res.body.code]).toEqual([422, "VALIDATION_FAILED"]);
      expect(paths(res)).toEqual(expected);
      expect(JSON.stringify(res.body)).not.toMatch(/forged-value|xxx|zebulon/i);
      expect(await written()).toEqual(before);
    });

    it("the largest order the rules allow is read, not refused for its size", async () => {
      // A length counts UTF-16 units, so 3 byte characters make the most bytes.
      const wide = (length: number) => "\u5305".repeat(length);
      const body = bodyFor(a.c1.id, {
        shipTo: Object.fromEntries(
          [...Object.keys(JANE), "address2"].map((field) => [field, wide(1_000)]),
        ),
        lines: Array(500).fill({ description: wide(200), quantity: 100_000 }),
      });
      expect(Buffer.byteLength(JSON.stringify(body))).toBeGreaterThan(340_000);
      const res = await post(cookies.admin, body);
      expect([res.status, res.body.code]).toEqual([422, "ORDER_INCOMPLETE"]);
    });

    it("a product that is not this client's is refused at its line", async () => {
      const before = await written();
      for (const skuId of [products[a.c2.id], products[b.c1.id], crypto.randomUUID()]) {
        const res = await post(
          cookies.admin,
          bodyFor(a.c1.id, {
            lines: [
              { skuId: products[a.c1.id], quantity: 1 },
              { skuId, quantity: 1 },
            ],
          }),
        );
        expect([res.status, res.body.code]).toEqual([422, "VALIDATION_FAILED"]);
        expect(paths(res)).toEqual(["lines.1.skuId"]);
      }
      expect(await written()).toEqual(before);
    });
  });

  it("an order that cannot ship is refused with its problems, and nothing is stored (AC-5)", async () => {
    const archived = await newProduct(a, a.c1.id, { status: "archived" });
    const before = await written();
    const refused = async (over: object) => {
      const res = await post(cookies.admin, bodyFor(a.c1.id, over));
      expect([res.status, res.body.code]).toEqual([422, "ORDER_INCOMPLETE"]);
      return res.body.details;
    };
    expect(await refused({ shipTo: { ...JANE, postalCode: " 7870 ", city: " " } })).toEqual({
      addressProblems: ["city_missing", "postal_code_invalid"],
      unmatchedLines: [],
    });
    expect(
      await refused({
        lines: [
          { skuId: products[a.c1.id], quantity: 1 },
          { description: "A blue mug", quantity: 1 },
          { skuId: archived, quantity: 1 },
        ],
      }),
    ).toEqual({ addressProblems: [], unmatchedLines: [1, 2] });
    expect(await refused({ shipTo: {}, lines: [{ description: "Mug", quantity: 1 }] })).toEqual({
      addressProblems: [
        "name_missing",
        "address1_missing",
        "city_missing",
        "region_missing",
        "postal_code_missing",
      ],
      unmatchedLines: [0],
    });
    expect(await written()).toEqual(before);
  });

  describe("AC-5, AC-6: an incomplete order saved on purpose", () => {
    const save = async (over: object, clientId = a.c1.id) =>
      make({ ...over, allowIncomplete: true }, clientId);
    /** The two rows an import leaves for other modules, whatever the order's gaps. */
    const recordsOf = async (orderId: string) => ({
      audit: await count("audit_log where target_id = $1 and action = 'order.imported'", [orderId]),
      outbox: await count("outbox where payload->>'orderId' = $1 and type = 'order.imported'", [
        orderId,
      ]),
    });
    const onTab = async (tab: string, id: string) =>
      (await listed(cookies.admin, `&tab=${tab}`)).some((o) => o.id === id);

    it("waits in New with what is missing, on All orders and not on Ready", async () => {
      const archived = await newProduct(a, a.c1.id, { status: "archived" });
      for (const [over, blockers] of [
        [{ shipTo: { ...JANE, postalCode: "7870" } }, ["address_incomplete"]],
        [{ lines: [{ description: "A mug", quantity: 1 }] }, ["sku_unmapped"]],
        [{ lines: [{ skuId: archived, quantity: 1 }] }, ["sku_unmapped"]],
        [
          { shipTo: {}, lines: [{ description: "A mug", quantity: 1 }] },
          ["address_incomplete", "sku_unmapped"],
        ],
      ] as const) {
        const order = await save(over);
        expect(order).toMatchObject({ status: "NEW", blockers });
        expect([await onTab("ready", order.id), await onTab("all", order.id)]).toEqual([
          false,
          true,
        ]);
        expect(
          await sql1("select command, to_status from order_events where order_id = $1", [order.id]),
        ).toEqual([{ command: "import", to_status: "NEW" }]);
        expect(await recordsOf(order.id)).toEqual({ audit: 1, outbox: 1 });
      }
    });

    it("with an empty address: no ship to detail, and every problem on record", async () => {
      const order = await save({ shipTo: { name: " ", city: "\u200b" } });
      expect(order.shipTo).toEqual({ name: null, city: null, region: null, unreadable: false });
      const [row] = await sql1("select address_problems from orders where id = $1", [order.id]);
      expect(row).toEqual({
        address_problems: [
          "name_missing",
          "address1_missing",
          "city_missing",
          "region_missing",
          "postal_code_missing",
        ],
      });
    });

    it("the other gates add their own reasons, and need no flag", async () => {
      const paused = await newClient("paused", false);
      expect((await save({ shipTo: {} }, paused)).blockers).toEqual([
        "address_incomplete",
        "client_inactive",
        "stock_pending",
      ]);
      expect((await make({}, paused)).blockers).toEqual(["client_inactive", "stock_pending"]);
    });

    it("a complete order is Ready at once, with the flag as without it", async () => {
      expect(await save({})).toMatchObject({ status: "READY_TO_SHIP", blockers: [] });
    });

    it("keeps each line as sent: catalog and described ones mixed, in their order (AC-6)", async () => {
      const order = await save({
        lines: [
          { description: "  Blue mug, large ", quantity: 4 },
          { skuId: products[a.c1.id], quantity: 1 },
          { description: "Blue mug, large", quantity: 2 },
        ],
      });
      const line = (line_no: number, title: string, quantity: number, sku_id: string | null) => ({
        line_no,
        title,
        quantity,
        sku_id,
        external_sku: null,
        source_line_id: null,
      });
      expect(
        await sql1(
          `select line_no, title, quantity, sku_id, external_sku, source_line_id
             from order_lines where order_id = $1 order by line_no`,
          [order.id],
        ),
      ).toEqual([
        line(1, "Blue mug, large", 4, null),
        line(2, "Black tee", 1, products[a.c1.id]!),
        line(3, "Blue mug, large", 2, null),
      ]);
      expect(order).toMatchObject({
        lineCount: 3,
        unitCount: 7,
        weightOz: null,
        firstLine: { title: "Blue mug, large", quantity: 4, sku: null },
      });
    });

    it("the flag lifts none of the rules that can never be broken", async () => {
      const before = await written();
      for (const [over, path] of [
        [{ lines: [] }, "lines"],
        [{ lines: [{ skuId: products[a.c2.id], quantity: 1 }] }, "lines.0.skuId"],
        [{ lines: [{ description: "Mug", quantity: 0 }] }, "lines.0.quantity"],
      ] as const) {
        const res = await post(cookies.admin, bodyFor(a.c1.id, { ...over, allowIncomplete: true }));
        expect([res.status, res.body.code, paths(res)]).toEqual([422, "VALIDATION_FAILED", [path]]);
      }
      const archived = await newClient("archived");
      const afterClient = await written();
      const res = await post(cookies.admin, bodyFor(archived, { allowIncomplete: true }));
      expect([res.status, res.body.code]).toEqual([409, "CLIENT_ARCHIVED"]);
      expect(await written()).toEqual(afterClient);
      expect(afterClient).toEqual(before);
    });

    it("refused first, then saved with the flag under the same key: one order (AC-8)", async () => {
      const key = crypto.randomUUID();
      const body = bodyFor(a.c1.id, { shipTo: {} });
      expect((await post(cookies.admin, body, key)).status).toBe(422);
      const send = () => post(cookies.admin, { ...body, allowIncomplete: true }, key);
      const answers = await Promise.all(Array.from({ length: 5 }, () => send().then((r) => r)));
      expect(answers.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
      const orderIds = new Set(answers.map((r) => (r.body.order as OrderListItem).id));
      expect(orderIds.size).toBe(1);
      const [orderId] = [...orderIds];
      expect(
        await count("order_events where order_id = $1 and command = 'import'", [orderId]),
      ).toBe(1);
      expect(await recordsOf(orderId!)).toEqual({ audit: 1, outbox: 1 });
    });

    it("a supervisor and a client admin may save one too", async () => {
      for (const role of ["supervisor", "client_admin"] as const) {
        const body = bodyFor(a.c1.id, { shipTo: {}, allowIncomplete: true });
        const res = await post(cookies[role], body);
        expect([res.status, (res.body.order as OrderListItem).status], role).toEqual([201, "NEW"]);
      }
    });
  });

  describe("AC-7: which clients take orders", () => {
    it("an archived client is 409, onboarding and paused ones take orders that wait", async () => {
      const archived = await newClient("archived");
      const before = await written();
      const res = await post(cookies.admin, bodyFor(archived));
      expect([res.status, res.body.code]).toEqual([409, "CLIENT_ARCHIVED"]);
      expect(await written()).toEqual(before);
      for (const status of ["onboarding", "paused"]) {
        const order = await make({}, await newClient(status));
        expect(order).toMatchObject({ status: "NEW", blockers: ["client_inactive"] });
        // Not Ready, so not in this list.
        expect((await listed(cookies.admin)).map((o) => o.id)).not.toContain(order.id);
      }
      const controlled = await make({}, await newClient("active", false));
      expect(controlled).toMatchObject({ status: "NEW", blockers: ["stock_pending"] });
    });

    /** Waits until a query of the API waits for a lock that `pg` holds. */
    const someoneWaits = () =>
      vi.waitFor(
        async () =>
          expect(
            await count(
              "pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
            ),
          ).toBeGreaterThan(0),
        { timeout: 10_000, interval: 50 },
      );

    it("archived while the request runs: 409, and nothing is kept", async () => {
      const clientId = await newClient("active");
      const before = await written();
      const other = new Client({ connectionString: h.tdb.url });
      await other.connect();
      try {
        await other.query("begin");
        // As the archive command does: only this lock makes the import's foreign key wait.
        await other.query("select 1 from clients where id = $1 for update", [clientId]);
        await other.query(
          "update clients set status = 'archived', archived_at = now() where id = $1",
          [clientId],
        );
        const running = post(cookies.admin, bodyFor(clientId)).then((r) => r);
        await someoneWaits();
        await other.query("commit");
        const res = await running;
        expect([res.status, res.body.code]).toEqual([409, "CLIENT_ARCHIVED"]);
      } finally {
        await other.end();
      }
      expect(await written()).toEqual(before);
    });

    it("a product that stops being active while the request runs: 422, and nothing is kept", async () => {
      const clientId = await newClient("active");
      const before = await written();
      const other = new Client({ connectionString: h.tdb.url });
      await other.connect();
      try {
        await other.query("begin");
        await other.query("select 1 from clients where id = $1 for update", [clientId]);
        const running = post(cookies.admin, bodyFor(clientId)).then((r) => r);
        await someoneWaits();
        await sql1("update skus set status = 'archived', archived_at = now() where id = $1", [
          products[clientId],
        ]);
        await other.query("commit");
        const res = await running;
        expect([res.status, res.body.code]).toEqual([422, "ORDER_INCOMPLETE"]);
        expect(res.body.details).toEqual({ addressProblems: [], unmatchedLines: [0] });
      } finally {
        await other.end();
      }
      expect(await written()).toEqual(before);
    });
  });

  describe("AC-8: one key, one order", () => {
    it("a missing or malformed key is 422 at the header, and writes nothing", async () => {
      const before = await written();
      for (const key of [null, "abc", "1234"]) {
        const res = await post(cookies.admin, bodyFor(a.c1.id), key);
        expect([res.status, res.body.code]).toEqual([422, "VALIDATION_FAILED"]);
        expect(paths(res)).toEqual(["idempotency-key"]);
      }
      expect(await written()).toEqual(before);
    });

    it.each(["in a row", "at once"])("the same request 5 times %s makes one order", async (how) => {
      const before = await written();
      const key = crypto.randomUUID();
      const send = () => post(cookies.admin, bodyFor(a.c1.id), key);
      const answers: Res[] = [];
      if (how === "at once") {
        answers.push(
          ...(await Promise.all(Array.from({ length: 5 }, () => send().then((r) => r)))),
        );
      } else {
        for (let i = 0; i < 5; i++) answers.push(await send());
      }
      expect(answers.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
      const results = answers.map((r) => orderCreateResultSchema.parse(r.body));
      expect(results.filter((r) => r.created)).toHaveLength(1);
      const { order } = results[0]!;
      for (const r of results) expect(r.order).toEqual(order);
      expect(
        await count("order_events where order_id = $1 and command = 'import'", [order.id]),
      ).toBe(1);
      expect(
        await count("outbox where payload->>'orderId' = $1 and type = 'order.imported'", [
          order.id,
        ]),
      ).toBe(1);
      const after = await written();
      expect(after).toMatchObject({
        orders: before.orders + 1,
        lines: before.lines + 1,
        audit: before.audit + 1,
      });
      // One number used: the next order gets the one right after.
      const next = await make();
      expect(Number(next.number.slice(3))).toBe(Number(order.number.slice(3)) + 1);
    });

    it("a repeat with another body returns the first order unchanged, also once the client is archived", async () => {
      const clientId = await newClient("active");
      const key = crypto.randomUUID();
      const first = orderCreateResultSchema.parse(
        (await post(cookies.admin, bodyFor(clientId), key)).body,
      );
      const { id } = first.order;
      /** The order itself, row by row, and how many its client has. */
      const own = async () => ({
        order: await sql1("select * from orders where id = $1", [id]),
        lines: await sql1("select * from order_lines where order_id = $1 order by id", [id]),
        history: await sql1("select * from order_events where order_id = $1 order by id", [id]),
        audit: await sql1("select id from audit_log where target_id = $1 order by id", [id]),
        orders: await count("orders where client_id = $1", [clientId]),
        events: await count("outbox where client_id = $1", [clientId]),
      });
      const before = [await written(), await own()];
      const repeat = async (over: object) => {
        const res = await post(cookies.admin, bodyFor(clientId, over), key);
        expect([res.status, res.body]).toEqual([200, { order: first.order, created: false }]);
      };
      await repeat({ shipTo: { ...JANE, name: "Someone Else" } });
      await repeat({ shipTo: {}, lines: [{ skuId: crypto.randomUUID(), quantity: 9 }] });
      await sql1("update clients set status = 'archived', archived_at = now() where id = $1", [
        clientId,
      ]);
      await repeat({});
      expect([await written(), await own()]).toEqual(before);
    });

    it("the answer carries the latest note: none on a new order, the real one on a repeat", async () => {
      const key = crypto.randomUUID();
      const send = async () =>
        orderCreateResultSchema.parse((await post(cookies.admin, bodyFor(a.c1.id), key)).body);
      const { order } = await send();
      expect(order.latestNote).toBeNull();
      const noted = await api(h, cookies.operator)
        .post(`/api/v1/orders/${order.id}/notes`, { type: "internal", body: "Check the box" })
        .set("idempotency-key", crypto.randomUUID());
      expect(noted.status).toBe(201);
      const again = await send();
      expect(again).toMatchObject({
        created: false,
        order: { id: order.id, latestNote: { type: "internal", text: "Check the box" } },
      });
    });

    it("a 422 keeps no key: the corrected body makes the order under it", async () => {
      const key = crypto.randomUUID();
      const bad = await post(cookies.admin, bodyFor(a.c1.id, { shipTo: {} }), key);
      expect(bad.status).toBe(422);
      const good = await post(cookies.admin, bodyFor(a.c1.id), key);
      expect([good.status, good.body.created]).toEqual([201, true]);
    });
  });

  describe("AC-10: paging", () => {
    it("orders that share a placed time are neither skipped nor repeated", async () => {
      const clientId = await newClient("active");
      const placedAt = new Date();
      const made: string[] = [];
      for (let i = 0; i < 5; i++) {
        await h.owner.transaction(async (tx) => {
          const order = await createTestOrder(tx, dp, {
            storeId: stores[clientId]!,
            order: { placedAt, lines: [{ title: "Tee", quantity: 1, skuId: products[clientId] }] },
            status: "READY_TO_SHIP",
          });
          made.push(order.id);
        });
      }
      // Oldest first on Ready to ship, newest first on All orders (spec 0020 AC-2).
      for (const [tab, expected] of [
        ["ready", [...made].sort()],
        ["all", [...made].sort().reverse()],
      ] as const) {
        const seen: string[] = [];
        let cursor: string | null = "";
        while (cursor !== null) {
          const from = cursor ? `&cursor=${cursor}` : "";
          const query = `?limit=2&tab=${tab}&clientId=${clientId}${from}`;
          const page = orderListSchema.parse((await list(cookies.admin, query)).body);
          seen.push(...page.items.map((o) => o.id));
          cursor = page.nextCursor;
        }
        expect(seen, tab).toEqual(expected);
      }
    });

    it.each(["tab=nope", "clientId=x", "limit=0", "limit=101", "cursor=junk"])(
      "?%s is 422",
      async (query) => {
        const res = await list(cookies.admin, `?${query}`);
        expect([res.status, res.body.code]).toEqual([422, "VALIDATION_FAILED"]);
        expect(paths(res)).toEqual([query.split("=")[0]]);
      },
    );

    it("tab=all holds every status, and pages in the same order", async () => {
      const clientId = await newClient("active", false);
      const made: string[] = [];
      for (const status of ["NEW", "READY_TO_SHIP", "AWAITING_STOCK", "ON_HOLD"] as const) {
        await h.owner.transaction(async (tx) => {
          made.push((await createTestOrder(tx, dp, { storeId: stores[clientId]!, status })).id);
        });
      }
      const query = `&tab=all&clientId=${clientId}`;
      const all = await listed(cookies.admin, query);
      expect(all.map((o) => o.status)).toEqual([
        "ON_HOLD",
        "AWAITING_STOCK",
        "READY_TO_SHIP",
        "NEW",
      ]);
      expect(all.map((o) => o.id)).toEqual(made.reverse());
      const first = orderListSchema.parse((await list(cookies.admin, `?limit=3${query}`)).body);
      const rest = await list(cookies.admin, `?limit=3${query}&cursor=${first.nextCursor}`);
      const last = orderListSchema.parse(rest.body);
      expect([...first.items, ...last.items].map((o) => o.id)).toEqual(made);
      expect(last.nextCursor).toBeNull();
      const ready = await listed(cookies.admin, `&clientId=${clientId}`);
      expect(ready.map((o) => o.status)).toEqual(["READY_TO_SHIP"]);
    });

    it("holds Ready orders only, those of an archived client too", async () => {
      const clientId = await newClient("active");
      const order = await make({}, clientId);
      await sql1("update clients set status = 'archived', archived_at = now() where id = $1", [
        clientId,
      ]);
      const all = await listed(cookies.admin, "&tab=ready");
      expect(all.map((o) => o.id)).toContain(order.id);
      expect(new Set(all.map((o) => o.status))).toEqual(new Set(["READY_TO_SHIP"]));
    });
  });

  describe("an address that can't be read (Ayaz, 26 Dec 2026)", () => {
    const unread = { name: null, city: null, region: null, unreadable: true };
    /** Damages one stored field of an order, as a restore gone wrong would. */
    const damage = (id: string, column: string, value: string) =>
      sql1(`update orders set ${column} = $2 where id = $1`, [id, value]);
    /** What the log and Sentry are given while `fn` runs. */
    async function toldWhile(fn: () => Promise<unknown>) {
      const lines: unknown[] = [];
      const spies = (["log", "warn", "error"] as const).map((level) =>
        vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
          lines.push(args[0]);
        }),
      );
      const report = vi.spyOn(sentry, "reportToSentry").mockImplementation(() => undefined);
      try {
        await fn();
        return { lines, reports: report.mock.calls };
      } finally {
        for (const spy of [...spies, report]) spy.mockRestore();
      }
    }
    /** The same without the lines the worker writes in its own time. */
    const ofRequest = ({ lines, reports }: Awaited<ReturnType<typeof toldWhile>>) => ({
      lines: lines.filter((line) => !isWorkerLine(line)),
      reports,
    });
    const unreadable = (...orders: { id: string; code: string }[]) => ({
      event: "order.address_unreadable",
      count: orders.length,
      orders,
    });
    /** Orders of a client of their own, newest last, written with the keys given. */
    async function ordersWith(...keys: DataProtection[]) {
      const clientId = await newClient("active");
      const made: string[] = [];
      for (const keySet of keys) {
        await h.owner.transaction(async (tx) => {
          made.push((await createTestOrder(tx, keySet, { storeId: stores[clientId]! })).id);
        });
      }
      return { made, query: `?tab=all&clientId=${clientId}` };
    }
    /** The API's own key id with another key, and a key id the API does not have. */
    const wrongKey = () =>
      createDataProtection({ encryptionKeys: `test:${testKey()}`, indexKey: testKey() });
    const goneKey = () =>
      createDataProtection({ encryptionKeys: `gone-key:${testKey()}`, indexKey: testKey() });

    it("marks its own row, on both tabs and for every role, and the others stay whole", async () => {
      const key = crypto.randomUUID();
      const before = await make();
      const sent = await post(cookies.admin, bodyFor(a.c1.id), key);
      const { id } = orderCreateResultSchema.parse(sent.body).order;
      const after = await make();
      const [row] = await sql1<{ enc: string }>(
        "select ship_to_city_enc as enc from orders where id = $1",
        [before.id],
      );
      const columns = "ship_to_city_enc, ship_to_name_enc, ship_to_region_enc";
      const [whole] = await sql1<Record<string, string>>(
        `select ${columns} from orders where id = $1`,
        [id],
      );
      for (const [column, value, code] of [
        // Another order's ciphertext, a key this API does not hold, and no ciphertext at all.
        ["ship_to_city_enc", row!.enc, "DECRYPTION_FAILED"],
        ["ship_to_name_enc", `v1:gone:${"A".repeat(60)}`, "UNKNOWN_KEY_ID"],
        ["ship_to_region_enc", "TX", "NOT_ENCRYPTED"],
      ] as const) {
        for (const [name, stored] of Object.entries(whole!)) await damage(id, name, stored);
        await damage(id, column, value);
        for (const tab of ["ready", "all"]) {
          for (const role of ["admin", "finance", "client_admin"] as const) {
            const items = await listed(cookies[role], `&tab=${tab}`);
            const of = (orderId: string) => items.find((o) => o.id === orderId)!;
            // Not the fields that could still be read either: half an address misleads.
            expect(of(id).shipTo, `${column} ${tab} ${role}`).toEqual(unread);
            expect(of(id)).toMatchObject({ number: expect.stringMatching(/^PS-/) as string });
            for (const good of [before, after]) {
              expect(of(good.id).shipTo).toEqual({
                name: role === "finance" ? "J. Q***" : "Jane Quillfeather",
                city: "Austin",
                region: "TX",
                unreadable: false,
              });
            }
          }
        }
        // Told once for the request, however many rows: by id and cause, nothing of the address.
        const told = await toldWhile(() => listed(cookies.admin));
        expect(ofRequest(told)).toEqual({
          lines: [unreadable({ id, code })],
          reports: [
            [
              // A key id that is gone is about the keys, whatever the row.
              code === "UNKNOWN_KEY_ID" ? "order.address_keys" : "order.address_unreadable",
              { count: 1, code, orderId: id },
            ],
          ],
        });
      }
      // An answer about this very order still fails loudly, and says nothing of the cause.
      const repeat = await post(cookies.admin, bodyFor(a.c1.id), key);
      expect([repeat.status, repeat.body]).toEqual([
        500,
        { code: "INTERNAL_ERROR", message: "Something went wrong" },
      ]);
    });

    it("an unknown key id on one row marks that row, and is told once without the id", async () => {
      const { made, query } = await ordersWith(dp, goneKey(), dp, wrongKey());
      const told = await toldWhile(async () => {
        const { items } = orderListSchema.parse((await list(cookies.admin, query)).body);
        expect(items.map((o) => [o.id, o.shipTo.unreadable])).toEqual([
          [made[3], true],
          [made[2], false],
          [made[1], true],
          [made[0], false],
        ]);
      });
      expect(ofRequest(told)).toEqual({
        lines: [
          unreadable(
            { id: made[3]!, code: "DECRYPTION_FAILED" },
            { id: made[1]!, code: "UNKNOWN_KEY_ID" },
          ),
        ],
        reports: [["order.address_keys", { count: 2, code: "DECRYPTION_FAILED, UNKNOWN_KEY_ID" }]],
      });
    });

    it.each([
      ["a wrong key", wrongKey, "DECRYPTION_FAILED"],
      ["a key id that is gone", goneKey, "UNKNOWN_KEY_ID"],
    ])("%s for every address fails the list: that is a key, not a row", async (_, keys, code) => {
      const bad = keys();
      const { made, query } = await ordersWith(bad, bad);
      // An order with no address at all says nothing about a key.
      const [first] = await sql1<{ client_id: string }>(
        "select client_id from orders where id = $1",
        [made[0]],
      );
      await make({ shipTo: {}, allowIncomplete: true }, first!.client_id);
      const told = await toldWhile(async () => {
        const res = await list(cookies.admin, query);
        expect([res.status, res.body]).toEqual([
          500,
          { code: "INTERNAL_ERROR", message: "Something went wrong" },
        ]);
      });
      // The error itself goes to Sentry through the filter, so there is no second report.
      expect(told.reports).toEqual([]);
      expect(told.lines).toContainEqual(unreadable({ id: made[1]!, code }, { id: made[0]!, code }));
      expect(told.lines.map(String).join()).toContain("No address on this page could be read");
      expect(told.lines.map((l) => String(l) + JSON.stringify(l)).join()).not.toContain("gone-key");
    });

    it("a page of one is a row and not a key: it is marked", async () => {
      const { made, query } = await ordersWith(wrongKey());
      const { items } = orderListSchema.parse((await list(cookies.admin, query)).body);
      expect(items.map((o) => [o.id, o.shipTo.unreadable])).toEqual([[made[0], true]]);
    });
  });

  it("no customer detail reaches a log line, an audit row or an event (AC-12)", async () => {
    const lines: unknown[] = [];
    const spies = (["log", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        lines.push(args);
      }),
    );
    try {
      await make();
      await post(cookies.admin, bodyFor(a.c1.id, { shipTo: { ...JANE, city: "" } }));
      await listed(cookies.admin);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(JSON.stringify(lines)).toContain("order.created");
    expect(JSON.stringify(lines)).not.toMatch(PRIVATE);
    for (const table of ["audit_log", "outbox", "order_events"]) {
      expect(JSON.stringify(await sql1(`select * from ${table}`)), table).not.toMatch(PRIVATE);
    }
  });
});
