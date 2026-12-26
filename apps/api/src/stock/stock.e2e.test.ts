import { schema as s } from "@pns/db";
import { ensureTestStockLocation, expectLedgerMatches, testBaseUrl } from "@pns/db/testing";
import { ROLES, type Role } from "@pns/domain";
import {
  openingStockResultSchema,
  type StockItem,
  stockItemSchema,
  stockListSchema,
} from "@pns/shared";
import { eq } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  api,
  type Harness,
  invitePerson,
  makeAdmin,
  makeOrg,
  makeRoles,
  startHarness,
} from "../testing/harness";

// Integration (spec 0017 AC-5, AC-7 to AC-9, AC-12 to AC-14, AC-16 and the lines of AC-24 for
// these three endpoints): opening stock, the list and one product, for all six roles.
const baseUrl = testBaseUrl();

type Org = Awaited<ReturnType<typeof makeOrg>>;
type Res = { status: number; body: Record<string, unknown> };
type Line = { skuId: string; quantity: number };

const PRODUCT_NOT_FOUND = { code: "NOT_FOUND", message: "Product not found" };
const CLIENT_NOT_FOUND = { code: "NOT_FOUND", message: "Client not found" };

describe.skipIf(!baseUrl && !process.env.CI)("stock API and isolation (spec 0017)", () => {
  let h: Harness;
  let a: Org;
  let b: Org;
  let pg: Client; // the owner login, unfiltered, for checks and fixtures
  let cookies: Record<Role, string>;
  let ids: Record<Role, string>;
  let adminB: string;
  let n = 0;

  const rows = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await pg.query<T>(text, params)).rows;
  const count = async (table: string) =>
    Number((await rows<{ n: number }>(`select count(*)::int as n from ${table}`))[0]!.n);
  /** Every row a post could leave, so "writes nothing" is one comparison. */
  const written = async () => ({
    movements: await count("stock_movements"),
    balances: await count("stock_balances"),
    audit: await count("audit_log"),
    events: await count("outbox"),
  });

  const list = (cookie: string, query = "") =>
    api(h, cookie).get(`/api/v1/stock${query}`) as unknown as Promise<Res>;
  const getOne = (cookie: string, id: string) =>
    api(h, cookie).get(`/api/v1/stock/${id}`) as unknown as Promise<Res>;
  /** With a new key, unless one is given; `null` sends no header. */
  const open = (cookie: string, body: object, key: string | null = crypto.randomUUID()) => {
    const req = api(h, cookie).post("/api/v1/stock/opening", body);
    return (key === null ? req : req.set("idempotency-key", key)) as unknown as Promise<Res>;
  };
  const listed = async (cookie: string, query = "") => {
    const res = await list(cookie, `?limit=100${query}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return stockListSchema.parse(res.body).items;
  };
  const listedIds = async (cookie: string, query = "") =>
    (await listed(cookie, query)).map((i) => i.sku.id);
  const item = async (id: string): Promise<StockItem> => {
    const res = await getOne(cookies.admin, id);
    expect(res.status).toBe(200);
    return stockItemSchema.parse(res.body);
  };

  /** A product row of `org`'s client; the catalog has its own tests. */
  const product = async (
    org: Org,
    clientId: string,
    over: { name?: string; archived?: boolean; barcode?: string } = {},
  ) => {
    const [row] = await rows<{ id: string }>(
      `insert into skus (org_id, client_id, sku, name, status, archived_at)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [
        org.org.id,
        clientId,
        `STOCK-${++n}`,
        over.name ?? "Product",
        over.archived ? "archived" : "active",
        over.archived ? new Date() : null,
      ],
    );
    if (over.barcode) {
      await rows(
        "insert into sku_barcodes (org_id, client_id, sku_id, barcode) values ($1, $2, $3, $4)",
        [org.org.id, clientId, row!.id, over.barcode],
      );
    }
    return row!.id;
  };
  const newClient = async (over: Partial<typeof s.clients.$inferInsert> = {}) => {
    const [row] = await h.owner.transaction((tx) =>
      tx
        .insert(s.clients)
        .values({
          orgId: a.org.id,
          warehouseId: a.w1.id,
          code: `X${++n}`,
          name: "Extra",
          status: "active",
          ...over,
        })
        .returning(),
    );
    return row!.id;
  };
  const setClient = (id: string, set: Partial<typeof s.clients.$inferInsert>) =>
    h.owner.transaction((tx) => tx.update(s.clients).set(set).where(eq(s.clients.id, id)));

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    a = await makeOrg(h, "stock-a");
    b = await makeOrg(h, "stock-b");
    await h.owner.transaction(async (tx) => {
      for (const wh of [a.w1, a.w2, b.w1, b.w2]) await ensureTestStockLocation(tx, wh);
    });
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    ({ cookies, ids } = await makeRoles(h, await makeAdmin(h, a.org.id, "admin@stock-a.test"), {
      supervisor: { warehouseIds: [a.w1.id] },
      operator: { warehouseIds: [a.w1.id] },
      client_admin: { clientIds: [a.c1.id] },
      client_viewer: { clientIds: [a.c2.id] },
    }));
    adminB = (await makeAdmin(h, b.org.id, "admin@stock-b.test")).cookie;
  }, 180_000);

  // AC-17: after every test, every balance equals its ledger.
  afterEach(() => expectLedgerMatches(h.owner));

  afterAll(async () => {
    await pg?.end();
    await h?.close();
  });

  // The role table in spec 0017, Security model. Runs first, on exactly three products.
  describe("AC-12 and AC-24: the role table", () => {
    let p1: string;
    let p2: string;
    let pB: string;
    const visible = (): Record<Role, string[]> => ({
      admin: [p1, p2],
      finance: [p1, p2],
      supervisor: [p1],
      operator: [p1],
      client_admin: [p1],
      client_viewer: [p2],
    });

    beforeAll(async () => {
      p1 = await product(a, a.c1.id, { barcode: "same" });
      p2 = await product(a, a.c2.id, { barcode: "same" });
      pB = await product(b, b.c1.id, { barcode: "same" });
      for (const [cookie, clientId, skuId, quantity] of [
        [cookies.admin, a.c1.id, p1, 11],
        [cookies.admin, a.c2.id, p2, 22],
        [adminB, b.c1.id, pB, 33],
      ] as const) {
        expect((await open(cookie, { clientId, lines: [{ skuId, quantity }] })).status).toBe(201);
      }
    });

    it("GET /stock lists exactly the products and numbers in each role's scope", async () => {
      const units: Record<string, number> = { [p1]: 11, [p2]: 22 };
      for (const role of ROLES) {
        const items = await listed(cookies[role]);
        expect(items.map((i) => i.sku.id).sort(), role).toEqual(visible()[role].sort());
        for (const i of items) expect(i.onHand, role).toBe(units[i.sku.id]);
        // A client outside the scope is an empty list, not an error; one inside narrows it.
        for (const [clientId, id] of [
          [a.c1.id, p1],
          [a.c2.id, p2],
          [b.c1.id, pB],
        ] as const) {
          expect(await listedIds(cookies[role], `&clientId=${clientId}`), role).toEqual(
            visible()[role].filter((v) => v === id),
          );
        }
        // Nor does a search reach across: all three clients hold this barcode.
        expect((await listedIds(cookies[role], "&q=same")).sort(), role).toEqual(
          visible()[role].sort(),
        );
      }
      expect(await listedIds(adminB)).toEqual([pB]);
    });

    it("GET /stock/:skuId: in scope 200; hidden, other org and missing the same 404, no audit row", async () => {
      const before = await count("audit_log");
      for (const role of ROLES) {
        for (const id of [p1, p2, pB, crypto.randomUUID()]) {
          const res = await getOne(cookies[role], id);
          if (visible()[role].includes(id)) {
            expect(res.status, role).toBe(200);
            expect(stockItemSchema.parse(res.body).sku.id).toBe(id);
          } else {
            expect([res.status, res.body], role).toEqual([404, PRODUCT_NOT_FOUND]);
          }
        }
      }
      expect(await count("audit_log")).toBe(before);
    });

    it("finance and client roles can't post: 403, an authz.denied row and nothing else", async () => {
      for (const role of ["finance", "client_admin", "client_viewer"] as const) {
        const clientId = role === "client_viewer" ? a.c2.id : a.c1.id;
        const skuId = await product(a, clientId);
        const before = await written();
        const res = await open(cookies[role], { clientId, lines: [{ skuId, quantity: 1 }] });
        expect([res.status, res.body.code], role).toEqual([403, "FORBIDDEN"]);
        expect(await written(), role).toEqual({ ...before, audit: before.audit + 1 });
        expect(
          await rows(
            "select details from audit_log where action = 'authz.denied' and actor_user_id = $1",
            [ids[role]],
          ),
        ).toEqual([{ details: { action: "stock.work", route: "POST /api/v1/stock/opening" } }]);
      }
    });

    it("admin, supervisor and operator post, each only for clients in scope", async () => {
      for (const role of ["admin", "supervisor", "operator"] as const) {
        const skuId = await product(a, a.c1.id);
        const lines = [{ skuId, quantity: 4 }];
        const res = await open(cookies[role], { clientId: a.c1.id, lines });
        expect(res.status, role).toBe(201);
        const [row] = await rows("select actor_user_id from stock_movements where sku_id = $1", [
          skuId,
        ]);
        expect(row).toEqual({ actor_user_id: ids[role] });
      }
      const before = await written();
      const other = await product(a, a.c2.id);
      const inOrgB = await product(b, b.c1.id);
      for (const role of ["supervisor", "operator"] as const) {
        // The other warehouse's client, by name and by product.
        const hidden = { clientId: a.c2.id, lines: [{ skuId: other, quantity: 1 }] };
        const res = await open(cookies[role], hidden);
        expect([res.status, res.body], role).toEqual([404, CLIENT_NOT_FOUND]);
        const mixed = await open(cookies[role], { ...hidden, clientId: a.c1.id });
        expect([mixed.status, mixed.body], role).toEqual([
          404,
          { ...PRODUCT_NOT_FOUND, details: { index: 0 } },
        ]);
      }
      // Another org's client and product look missing to an admin too.
      const lines = [{ skuId: inOrgB, quantity: 1 }];
      for (const clientId of [b.c1.id, crypto.randomUUID()]) {
        const res = await open(cookies.admin, { clientId, lines });
        expect([res.status, res.body]).toEqual([404, CLIENT_NOT_FOUND]);
      }
      const res = await open(cookies.admin, { clientId: a.c1.id, lines });
      expect([res.status, res.body]).toEqual([
        404,
        { ...PRODUCT_NOT_FOUND, details: { index: 0 } },
      ]);
      expect(await written()).toEqual(before);
    });

    it("a forged key in the body is refused", async () => {
      const skuId = await product(a, a.c1.id);
      const before = await written();
      for (const forged of [
        { orgId: b.org.id },
        { locationId: crypto.randomUUID() },
        { actorUserId: ids.admin },
        { type: "adjustment" },
      ]) {
        const line = { skuId, quantity: 1 };
        for (const body of [
          { clientId: a.c1.id, lines: [line], ...forged },
          { clientId: a.c1.id, lines: [{ ...line, ...forged }] },
        ]) {
          const res = await open(cookies.operator, body);
          expect([res.status, res.body.code]).toEqual([422, "VALIDATION_FAILED"]);
        }
      }
      expect(await written()).toEqual(before);
    });

    it("signed out gets 401 on all three; an admin without two factor gets 403", async () => {
      const all = async (cookie: string) => [
        await list(cookie),
        await getOne(cookie, p1),
        await open(cookie, { clientId: a.c1.id, lines: [{ skuId: p1, quantity: 1 }] }),
      ];
      expect((await all("")).map((r) => r.status)).toEqual([401, 401, 401]);
      const { cookie } = await invitePerson(h, cookies.admin, { role: "admin" });
      expect((await all(cookie)).map((r) => r.body.code)).toEqual(
        Array(3).fill("MFA_ENROLLMENT_REQUIRED"),
      );
    });
  });

  describe("AC-8 and AC-16: opening stock", () => {
    it("three products: movements, balances, one audit row, three events, and the numbers show", async () => {
      const skuIds = [
        await product(a, a.c1.id),
        await product(a, a.c1.id),
        await product(a, a.c1.id),
      ];
      const lines = skuIds.map((skuId, i) => ({ skuId, quantity: (i + 1) * 1000 }));
      const before = await written();
      const key = crypto.randomUUID();
      const res = await open(cookies.operator, { clientId: a.c1.id, lines }, key);
      expect([res.status, res.body]).toEqual([
        201,
        { repeated: false, lineCount: 3, unitCount: 6000 },
      ]);
      expect(await written()).toEqual({
        movements: before.movements + 3,
        balances: before.balances + 3,
        audit: before.audit + 1,
        events: before.events + 3,
      });

      const [location] = await rows<{ id: string }>(
        "select id from locations where warehouse_id = $1 and is_default",
        [a.w1.id],
      );
      expect(
        await rows(
          `select org_id, client_id, sku_id, type, from_location_id, to_location_id, qty,
                  reason_code, note, scan_id, line_no, actor_user_id
             from stock_movements where sku_id = any($1) order by line_no`,
          [skuIds],
        ),
      ).toEqual(
        lines.map((line, i) => ({
          org_id: a.org.id,
          client_id: a.c1.id,
          sku_id: line.skuId,
          type: "opening",
          from_location_id: null,
          to_location_id: location!.id,
          qty: line.quantity,
          reason_code: null,
          note: null,
          scan_id: `request:${key}`,
          line_no: i + 1,
          actor_user_id: ids.operator,
        })),
      );
      expect(
        await rows(
          `select org_id, client_id, actor_user_id, target_type, target_id, details, changed_fields
             from audit_log where action = 'stock.opening_posted' and actor_user_id = $1
            order by occurred_at desc limit 1`,
          [ids.operator],
        ),
      ).toEqual([
        {
          org_id: a.org.id,
          client_id: a.c1.id,
          actor_user_id: ids.operator,
          target_type: "client",
          target_id: a.c1.id,
          details: { lineCount: 3, unitCount: 6000 },
          changed_fields: [],
        },
      ]);
      const events = await rows<{ client_id: string; payload: { skuId: string } }>(
        "select client_id, payload from outbox where type = 'stock.changed' and payload->>'skuId' = any($1)",
        [skuIds],
      );
      expect(events.map((e) => e.payload.skuId).sort()).toEqual([...skuIds].sort());
      expect(new Set(events.map((e) => e.client_id))).toEqual(new Set([a.c1.id]));

      const [row] = await rows<{ sku: string }>("select sku from skus where id = $1", [skuIds[1]]);
      expect(await item(skuIds[1]!)).toEqual({
        sku: { id: skuIds[1], sku: row!.sku, name: "Product", imageUrl: null },
        client: { id: a.c1.id, code: "C1", name: "C1" },
        onHand: 2000,
        counted: true,
        postable: true,
      });
      const shown = new Map((await listed(cookies.client_admin)).map((i) => [i.sku.id, i.onHand]));
      expect(skuIds.map((id) => shown.get(id))).toEqual([1000, 2000, 3000]);
    });

    it("200 products in one post", async () => {
      const lines: Line[] = [];
      for (let i = 0; i < 200; i++) lines.push({ skuId: await product(a, a.c1.id), quantity: 2 });
      const res = await open(cookies.operator, { clientId: a.c1.id, lines });
      expect([res.status, openingStockResultSchema.parse(res.body)]).toEqual([
        201,
        { repeated: false, lineCount: 200, unitCount: 400 },
      ]);
    });

    it("a body that breaks a rule is 422, names the field and writes nothing", async () => {
      const skuId = await product(a, a.c1.id);
      const before = await written();
      const cases: [object, string][] = [
        [{ clientId: a.c1.id, lines: [] }, "lines"],
        [{ clientId: a.c1.id }, "lines"],
        [{ clientId: "x", lines: [{ skuId, quantity: 1 }] }, "clientId"],
        [{ clientId: a.c1.id, lines: [{ skuId, quantity: 0 }] }, "lines.0.quantity"],
        [{ clientId: a.c1.id, lines: [{ skuId, quantity: 1.5 }] }, "lines.0.quantity"],
        [{ clientId: a.c1.id, lines: [{ skuId, quantity: 1_000_001 }] }, "lines.0.quantity"],
        [
          {
            clientId: a.c1.id,
            lines: [
              { skuId, quantity: 1 },
              { skuId: skuId.toUpperCase(), quantity: 1 },
            ],
          },
          "lines.1.skuId",
        ],
      ];
      for (const [body, path] of cases) {
        const res = await open(cookies.operator, body);
        expect([res.status, res.body.code]).toEqual([422, "VALIDATION_FAILED"]);
        expect(res.body.details, path).toMatchObject({ issues: [{ path }] });
      }
      expect(await written()).toEqual(before);
    });
  });

  describe("AC-5: the request key", () => {
    it("missing or malformed is 422 at idempotency-key and writes nothing", async () => {
      const body = {
        clientId: a.c1.id,
        lines: [{ skuId: await product(a, a.c1.id), quantity: 1 }],
      };
      const before = await written();
      for (const key of [null, "", "abc", `request:${crypto.randomUUID()}`]) {
        const res = await open(cookies.operator, body, key);
        expect([res.status, res.body.code], String(key)).toEqual([422, "VALIDATION_FAILED"]);
        expect(res.body.details).toMatchObject({ issues: [{ path: "idempotency-key" }] });
      }
      expect(await written()).toEqual(before);
    });

    it("a repeat is 200 with the first result and writes nothing, in capitals and after an archive", async () => {
      const clientId = await newClient();
      const skuId = await product(a, clientId);
      const key = crypto.randomUUID();
      const body = { clientId, lines: [{ skuId, quantity: 7 }] };
      expect((await open(cookies.operator, body, key)).status).toBe(201);
      const before = await written();
      const repeat = { repeated: true, lineCount: 1, unitCount: 7 };
      const upper = {
        clientId: clientId.toUpperCase(),
        lines: [{ skuId: skuId.toUpperCase(), quantity: 7 }],
      };
      for (const [b2, k] of [
        [body, key],
        [upper, key.toUpperCase()],
      ] as const) {
        const res = await open(cookies.operator, b2, k);
        expect([res.status, res.body]).toEqual([200, repeat]);
      }
      await setClient(clientId, { status: "archived", archivedAt: new Date() });
      const res = await open(cookies.operator, body, key);
      expect([res.status, res.body]).toEqual([200, repeat]);
      expect(await written()).toEqual(before);
    });

    it("a landed key is found before any refusal about stock, but not before access is checked", async () => {
      // The page keeps or drops a key by this order (`provesUnsaved` in apps/web/lib/stock.ts).
      const clientId = await newClient();
      const skuId = await product(a, clientId);
      const key = crypto.randomUUID();
      const body = { clientId, lines: [{ skuId, quantity: 7 }] };
      expect((await open(cookies.operator, body, key)).status).toBe(201);
      const again = async (cookie: string, sent: object = body) => {
        const res = await open(cookie, sent, key);
        return [res.status, res.body.code ?? res.body.repeated, res.body.details];
      };
      // These refusals can only come when the key saved nothing: here it did, so none does.
      const archived = { status: "archived", archivedAt: new Date() } as const;
      const saved = [200, true, undefined];
      expect(await again(cookies.operator), "already has a count").toEqual(saved);
      await setClient(clientId, { shippingOnly: true });
      expect(await again(cookies.operator), "shipping only").toEqual(saved);
      await setClient(clientId, { shippingOnly: false, ...archived });
      expect(await again(cookies.operator), "client archived").toEqual(saved);
      await setClient(clientId, { status: "active", archivedAt: null });
      await rows("update skus set status = 'archived', archived_at = now() where id = $1", [skuId]);
      expect(await again(cookies.operator), "product archived").toEqual(saved);
      // These say nothing about the key: it did save, and still they are the answer.
      expect((await again(""))[0]).toBe(401);
      expect(await again(cookies.finance)).toEqual([403, "FORBIDDEN", undefined]);
      expect((await again(cookies.operator, { ...body, lines: [] }))[0]).toBe(422);
      await setClient(clientId, { warehouseId: a.w2.id });
      expect(await again(cookies.operator), "client out of scope").toEqual([
        404,
        "NOT_FOUND",
        undefined,
      ]);
    });

    it("the same key with other content is 409 and writes nothing", async () => {
      const [p, q] = [await product(a, a.c1.id), await product(a, a.c1.id)];
      const key = crypto.randomUUID();
      const line = { skuId: p, quantity: 7 };
      await open(cookies.operator, { clientId: a.c1.id, lines: [line] }, key);
      const before = await written();
      for (const body of [
        { clientId: a.c1.id, lines: [{ ...line, quantity: 8 }] },
        { clientId: a.c1.id, lines: [{ ...line, skuId: q }] },
        { clientId: a.c1.id, lines: [line, { skuId: q, quantity: 1 }] },
        { clientId: a.c2.id, lines: [line] },
      ]) {
        const res = await open(cookies.admin, body, key);
        expect([res.status, res.body]).toEqual([
          409,
          {
            code: "STOCK_REQUEST_KEY_CONFLICT",
            message: "This request was already used for another stock change",
          },
        ]);
      }
      expect(await written()).toEqual(before);
    });

    it("20 requests with one key at once: one 201 and nineteen 200", async () => {
      const skuId = await product(a, a.c1.id);
      const before = await written();
      const key = crypto.randomUUID();
      const body = { clientId: a.c1.id, lines: [{ skuId, quantity: 3 }] };
      const all = await Promise.all(
        Array.from({ length: 20 }, () => open(cookies.operator, body, key)),
      );
      const statuses = all.map((r) => r.status).sort();
      expect(statuses).toEqual([...Array<number>(19).fill(200), 201]);
      expect(await written()).toEqual({
        movements: before.movements + 1,
        balances: before.balances + 1,
        audit: before.audit + 1,
        events: before.events + 1,
      });
      expect((await item(skuId)).onHand).toBe(3);
    });
  });

  describe("AC-7 and AC-9: refusals", () => {
    it("names the archived or shipping only client, and keeps nothing", async () => {
      for (const [over, code, message] of [
        [
          { status: "archived", archivedAt: new Date() },
          "CLIENT_ARCHIVED",
          "This client is archived",
        ],
        [
          { shippingOnly: true },
          "CLIENT_SHIPPING_ONLY",
          "This client is shipping only, so its stock is not tracked",
        ],
      ] as const) {
        const clientId = await newClient(over);
        const lines = [{ skuId: await product(a, clientId), quantity: 1 }];
        const before = await written();
        const res = await open(cookies.operator, { clientId, lines });
        expect([res.status, res.body]).toEqual([409, { code, message }]);
        expect(await written()).toEqual(before);
      }
    });

    it("names the line of an archived, counted or missing product", async () => {
      const good = { skuId: await product(a, a.c1.id), quantity: 1 };
      const archived = await product(a, a.c1.id, { archived: true });
      const counted = await product(a, a.c1.id);
      const first = { clientId: a.c1.id, lines: [{ skuId: counted, quantity: 5 }] };
      expect((await open(cookies.operator, first)).status).toBe(201);
      const before = await written();
      const post = (skuId: string) =>
        open(cookies.operator, { clientId: a.c1.id, lines: [good, { skuId, quantity: 1 }] });
      const a1 = await post(archived);
      expect([a1.status, a1.body]).toEqual([
        409,
        {
          code: "SKU_ARCHIVED",
          message: "This product is archived",
          details: { index: 1, skuId: archived },
        },
      ]);
      const a2 = await post(counted);
      expect([a2.status, a2.body]).toEqual([
        409,
        {
          code: "OPENING_ALREADY_POSTED",
          message: "This product already has stock on record.",
          details: { index: 1, skuId: counted },
        },
      ]);
      const a3 = await post(crypto.randomUUID());
      expect([a3.status, a3.body]).toEqual([404, { ...PRODUCT_NOT_FOUND, details: { index: 1 } }]);
      expect(await written()).toEqual(before);
    });

    it("two posts with different keys at once: one 201, one 409", async () => {
      const skuId = await product(a, a.c1.id);
      const body = { clientId: a.c1.id, lines: [{ skuId, quantity: 5 }] };
      const both = await Promise.all([
        open(cookies.operator, body),
        open(cookies.supervisor, body),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(both.find((r) => r.status === 409)!.body.code).toBe("OPENING_ALREADY_POSTED");
      expect((await item(skuId)).onHand).toBe(5);
    });

    it("a warehouse with no default location is a 500 that says nothing", async () => {
      const [wh] = await rows<{ id: string }>(
        "insert into warehouses (org_id, code, name) values ($1, 'W9', 'W9') returning id",
        [a.org.id],
      );
      const clientId = await newClient({ warehouseId: wh!.id });
      const lines = [{ skuId: await product(a, clientId), quantity: 1 }];
      const res = await open(cookies.admin, { clientId, lines });
      expect(res.status).toBe(500);
      expect(JSON.stringify(res.body)).not.toContain("location");
    });
  });

  describe("AC-13 and AC-14: the list and one product", () => {
    it("leaves out archived products and clients and shipping only clients; one product still answers", async () => {
      const clientId = await newClient();
      const kept = await product(a, clientId);
      const archivedSku = await product(a, clientId);
      const lines = [
        { skuId: kept, quantity: 1 },
        { skuId: archivedSku, quantity: 9 },
      ];
      expect((await open(cookies.admin, { clientId, lines })).status).toBe(201);
      await rows("update skus set status = 'archived', archived_at = now() where id = $1", [
        archivedSku,
      ]);
      const inList = () => listedIds(cookies.admin, `&clientId=${clientId}`);
      expect(await inList()).toEqual([kept]);
      // The numbers of a product that can't be posted to still show.
      expect(await item(archivedSku)).toMatchObject({ onHand: 9, counted: true, postable: false });

      await setClient(clientId, { shippingOnly: true });
      expect(await inList()).toEqual([]);
      expect(await item(kept)).toMatchObject({ onHand: 1, postable: false });
      await setClient(clientId, {
        shippingOnly: false,
        status: "archived",
        archivedAt: new Date(),
      });
      expect(await inList()).toEqual([]);
      expect(await item(kept)).toMatchObject({ onHand: 1, postable: false });
    });

    it("on hand is the sum over every location; not counted is not zero", async () => {
      const clientId = await newClient();
      const [skuId, never] = [await product(a, clientId), await product(a, clientId)];
      await open(cookies.admin, { clientId, lines: [{ skuId, quantity: 5 }] });
      const [q] = await rows<{ id: string }>(
        `insert into locations (org_id, warehouse_id, code, name, type)
         values ($1, $2, $3, 'Q', 'quarantine') returning id`,
        [a.org.id, a.w1.id, `Q${++n}`],
      );
      // A movement into a second place, as feature 39 will make them.
      const move = (side: string, qty: number) =>
        rows(
          `insert into stock_movements (org_id, client_id, sku_id, type, ${side}_location_id, qty,
                                        reason_code, scan_id, created_at)
           values ($1, $2, $3, 'adjustment', $4, $5, 'count_correction', $6, now())`,
          [a.org.id, clientId, skuId, q!.id, qty, `request:${crypto.randomUUID()}`],
        );
      await move("to", 4);
      expect(await item(skuId)).toMatchObject({ onHand: 9, counted: true });
      expect(await item(never)).toMatchObject({ onHand: 0, counted: false, postable: true });

      const uncounted = () => listedIds(cookies.admin, `&clientId=${clientId}&filter=uncounted`);
      expect(await uncounted()).toEqual([never]);
      expect((await listedIds(cookies.admin, `&clientId=${clientId}`)).sort()).toEqual(
        [skuId, never].sort(),
      );
      expect((await list(cookies.admin, "?filter=counted")).status).toBe(422);
    });

    it("searches code, name and a whole live barcode, and pages without a gap or a repeat", async () => {
      const clientId = await newClient();
      const made: string[] = [];
      for (let i = 0; i < 5; i++) {
        made.push(await product(a, clientId, { name: `Mug 50%_${i}`, barcode: `77700${i}` }));
      }
      // Rows that share a time: the id decides.
      await rows("update skus set created_at = '2026-01-01Z' where id = any($1)", [
        made.slice(0, 4),
      ]);
      const q = (text: string) =>
        listedIds(cookies.admin, `&clientId=${clientId}&q=${encodeURIComponent(text)}`);
      expect((await q("mug 50%_")).sort()).toEqual([...made].sort());
      expect(await q("50%_3")).toEqual([made[3]]);
      expect(await q("777002")).toEqual([made[2]]);
      expect(await q("77700")).toEqual([]);
      await rows("update sku_barcodes set removed_at = now() where barcode = '777002'");
      expect(await q("777002")).toEqual([]);

      const seen: string[] = [];
      let cursor = "";
      do {
        const res = await list(cookies.admin, `?clientId=${clientId}&limit=2${cursor}`);
        const page = stockListSchema.parse(res.body);
        seen.push(...page.items.map((i) => i.sku.id));
        cursor = page.nextCursor ? `&cursor=${encodeURIComponent(page.nextCursor)}` : "";
      } while (cursor);
      expect(seen).toEqual([made[4], ...made.slice(0, 4).sort().reverse()]);
      expect((await list(cookies.admin, "?cursor=nonsense")).status).toBe(422);
      expect((await list(cookies.admin, "?limit=101")).status).toBe(422);
      expect((await getOne(cookies.admin, "not-an-id")).status).toBeGreaterThanOrEqual(400);
    });
  });
});
