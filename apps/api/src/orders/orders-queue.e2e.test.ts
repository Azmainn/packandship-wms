import { Logger } from "@nestjs/common";
import type { Database, DataProtection } from "@pns/db";
import { schema as s } from "@pns/db";
import { createTestOrder, ensureTestStockLocation, testBaseUrl } from "@pns/db/testing";
import {
  type HoldReason,
  ORDER_STATUSES,
  ORDER_TAB_STATUSES,
  type OrderStatus,
  type OrderTimeRange,
  ROLES,
  type Role,
} from "@pns/domain";
import {
  type ImportOrderInput,
  ORDER_STORES_MAX,
  ORDER_TABS,
  orderCountsSchema,
  type OrderListItem,
  orderListSchema,
  orderStoresSchema,
} from "@pns/shared";
import { and, inArray, sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { api, type Harness, makeAdmin, makeOrg, makeRoles, startHarness } from "../testing/harness";
import { queueWhere, rangeStart } from "./order-list-query";

// Integration (spec 0020): the tabs of the Orders queue, their order, their counts, the filters
// and the search, for all six roles over two orgs and two warehouses. Made up people only.
const baseUrl = testBaseUrl();

type Org = Awaited<ReturnType<typeof makeOrg>>;
/** Made up, and used by no other order. */
const QUILLON = {
  name: "Quillon Farnsworth",
  address1: "4 Example Way",
  city: "Marfa",
  region: "TX",
  postalCode: "78702",
  phone: "(512) 555-0142",
  email: "Quillon@Example.com",
  country: "US",
};
type Res = { status: number; body: Record<string, unknown> };

describe.skipIf(!baseUrl && !process.env.CI)("the Orders queue over HTTP (spec 0020)", () => {
  let h: Harness;
  let a: Org;
  let b: Org;
  let pg: Client; // the owner login, unfiltered, for checks and fixtures
  let dp: DataProtection;
  let cookies: Record<Role, string>;
  let adminB: string;
  const stores: Record<string, string> = {};
  /** One active product per client. */
  const products: Record<string, string> = {};
  let n = 0;

  const sql1 = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await pg.query<T>(text, params)).rows;
  const get = (cookie: string, path: string) =>
    api(h, cookie).get(`/api/v1/orders${path}`) as unknown as Promise<Res>;
  const listed = async (cookie: string, query = ""): Promise<OrderListItem[]> => {
    const res = await get(cookie, `?limit=100${query}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return orderListSchema.parse(res.body).items;
  };
  const idsOf = async (cookie: string, query = "") =>
    (await listed(cookie, query)).map((o) => o.id);
  const counts = async (cookie: string, query = "") => {
    const res = await get(cookie, `/counts${query}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return orderCountsSchema.parse(res.body);
  };
  const post = (cookie: string, body: object) =>
    api(h, cookie).post("/api/v1/orders/search", body) as unknown as Promise<Res>;
  /** The ids a search finds, on All orders unless `more` says another tab. */
  const found = async (cookie: string, text: string, more: object = {}) => {
    const res = await post(cookie, { tab: "all", limit: 100, text, ...more });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return orderListSchema.parse(res.body).items.map((o) => o.id);
  };
  const storesOf = async (cookie: string, query = "") => {
    const res = await get(cookie, `/stores${query}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return orderStoresSchema.parse(res.body);
  };
  const paths = (res: Res) =>
    (res.body.details as { issues: { path: string }[] }).issues.map((i) => i.path);

  const newStore = async (orgId: string, clientId: string, name = "Manual and CSV") => {
    const channel = name === "Manual and CSV" ? "manual" : "shopify";
    const [store] = await sql1<{ id: string }>(
      `insert into stores (org_id, client_id, channel, name, status, shop_domain)
       values ($1, $2, $3, $4, 'active', $5) returning id`,
      [orgId, clientId, channel, name, channel === "manual" ? null : `shop-${++n}.myshopify.com`],
    );
    return store!.id;
  };
  const newProduct = async (orgId: string, clientId: string) => {
    const [sku] = await sql1<{ id: string }>(
      `insert into skus (org_id, client_id, sku, name) values ($1, $2, $3, 'Tee') returning id`,
      [orgId, clientId, `SKU-${++n}`],
    );
    return sku!.id;
  };
  /** Makes a client able to take orders: active, shipping only, with its own store and product. */
  const setUp = async (orgId: string, clientId: string, shippingOnly = true) => {
    await sql1("update clients set status = 'active', shipping_only = $2 where id = $1", [
      clientId,
      shippingOnly,
    ]);
    stores[clientId] = await newStore(orgId, clientId);
    products[clientId] = await newProduct(orgId, clientId);
  };
  const newClient = async ({ name = "Extra", shippingOnly = true } = {}) => {
    const [row] = await sql1<{ id: string }>(
      `insert into clients (org_id, warehouse_id, code, name)
       values ($1, $2, $3, $4) returning id`,
      [a.org.id, a.w1.id, `X${++n}`, name],
    );
    await setUp(a.org.id, row!.id, shippingOnly);
    return row!.id;
  };
  /**
   * An order in any status. The app has no way to a later one yet, so the owner login sets it:
   * the guard that a status needs its event binds the app login only.
   */
  const make = async (
    clientId: string,
    status: OrderStatus,
    placedAt = new Date(),
    holdReason?: HoldReason,
    over: Partial<ImportOrderInput> = {},
  ): Promise<string> => {
    const order = await h.owner.transaction((tx) =>
      createTestOrder(tx, dp, {
        storeId: over.storeId ?? stores[clientId]!,
        status: status === "ON_HOLD" || status === "AWAITING_STOCK" ? status : "READY_TO_SHIP",
        order: {
          placedAt,
          lines: [{ title: "Tee", quantity: 1, skuId: products[clientId] }],
          ...over,
        },
        ...(holdReason ? { holdReason, noteBody: "Made up words" } : {}),
      }),
    );
    if (order.status !== status) {
      await sql1("update orders set status = $2 where id = $1", [order.id, status]);
    }
    return order.id;
  };

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    a = await makeOrg(h, "que-a");
    b = await makeOrg(h, "que-b");
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    const { DATA_PROTECTION } = await import("../infra.module.js");
    dp = h.app.get<DataProtection>(DATA_PROTECTION);
    for (const [org, client] of [
      [a, a.c1],
      [a, a.c2],
      [b, b.c1],
    ] as const) {
      await setUp(org.org.id, client.id);
    }
    // An order of a client with stock control is Ready only with real stock (spec 0021).
    await h.owner.transaction((tx) => ensureTestStockLocation(tx, a.w1));
    ({ cookies } = await makeRoles(h, await makeAdmin(h, a.org.id, "admin@que-a.test"), {
      supervisor: { warehouseIds: [a.w1.id] },
      operator: { warehouseIds: [a.w1.id] },
      client_admin: { clientIds: [a.c1.id] },
      client_viewer: { clientIds: [a.c2.id] },
    }));
    adminB = (await makeAdmin(h, b.org.id, "admin@que-b.test")).cookie;
  }, 180_000);

  afterAll(async () => {
    await pg?.end();
    await h?.close();
  });

  // Runs first, on exactly the orders it makes.
  describe("AC-22: the role table", () => {
    /** Per client: one Ready, one on hold, one shipped and one new. */
    const made: Record<string, Record<"ready" | "hold" | "shipped" | "other", string>> = {};
    const own = (): Record<Role, string[]> => ({
      admin: [a.c1.id, a.c2.id],
      finance: [a.c1.id, a.c2.id],
      supervisor: [a.c1.id],
      operator: [a.c1.id],
      client_admin: [a.c1.id],
      client_viewer: [a.c2.id],
    });

    beforeAll(async () => {
      for (const clientId of [a.c1.id, a.c2.id, b.c1.id]) {
        const of = (status: OrderStatus) =>
          make(clientId, status, new Date(), undefined, { shipTo: QUILLON });
        made[clientId] = {
          ready: await of("READY_TO_SHIP"),
          hold: await of("ON_HOLD"),
          shipped: await of("SHIPPED"),
          other: await of("NEW"),
        };
      }
    });

    it("each tab lists the caller's own clients only, and the counts agree with it", async () => {
      for (const role of ROLES) {
        const clients = own()[role];
        for (const tab of ["ready", "hold", "shipped"] as const) {
          const expected = clients.map((id) => made[id]![tab]);
          const got = await idsOf(cookies[role], `&tab=${tab}`);
          expect([...got].sort(), `${role} ${tab}`).toEqual([...expected].sort());
        }
        const all = clients.flatMap((id) => Object.values(made[id]!));
        const got = await idsOf(cookies[role], "&tab=all");
        expect([...got].sort(), role).toEqual([...all].sort());
        const each = clients.length;
        expect(await counts(cookies[role]), role).toEqual({ ready: each, hold: each });
        for (const clientId of [a.c1.id, a.c2.id, b.c1.id]) {
          const seen = clients.includes(clientId) ? 1 : 0;
          const narrowed = await counts(cookies[role], `?clientId=${clientId}`);
          expect(narrowed, role).toEqual({ ready: seen, hold: seen });
        }
      }
      expect(await counts(adminB)).toEqual({ ready: 1, hold: 1 });
    });

    it("the stores and the ids of a filter stay inside the caller's scope", async () => {
      for (const role of ROLES) {
        const clients = own()[role];
        const { items, truncated } = await storesOf(cookies[role]);
        expect(items.map((store) => store.client.id).sort(), role).toEqual([...clients].sort());
        expect(truncated).toBe(false);
        for (const clientId of [a.c1.id, a.c2.id, b.c1.id]) {
          const seen = clients.includes(clientId);
          const narrowed = await storesOf(cookies[role], `?clientId=${clientId}`);
          expect(narrowed.items.map((store) => store.id)).toEqual(seen ? [stores[clientId]] : []);
          for (const query of [`storeId=${stores[clientId]}`, `skuId=${products[clientId]}`]) {
            const got = await idsOf(cookies[role], `&tab=all&${query}`);
            const expected = seen ? Object.values(made[clientId]!) : [];
            expect([...got].sort(), `${role} ${query}`).toEqual([...expected].sort());
          }
        }
      }
    });

    it("AC-13: a search finds the caller's own orders, and finance by number only", async () => {
      const [{ number } = { number: "" }] = await sql1<{ number: string }>(
        "select number from orders where id = $1",
        [made[a.c1.id]!.ready],
      );
      // The other org has an order with this very number.
      expect(await found(adminB, number)).toHaveLength(1);
      for (const role of ROLES) {
        const clients = own()[role];
        const mine = clients.includes(a.c1.id) ? [made[a.c1.id]!.ready] : [];
        expect(await found(cookies[role], number), role).toEqual(mine);
        for (const text of ["quillon", "quillon@example.com", "(512) 555-0142", "78702", "Marfa"]) {
          const got = await found(cookies[role], text);
          const all = role === "finance" ? [] : clients.flatMap((c) => Object.values(made[c]!));
          expect([...got].sort(), `${role} ${text}`).toEqual([...all].sort());
        }
      }
      // What finance reads of the order it found is masked, as on the list.
      const res = await post(cookies.finance, { tab: "all", text: number });
      expect(orderListSchema.parse(res.body).items[0]!.shipTo.name).not.toMatch(/farnsworth/i);
    });

    it("signed out is 401; a fixed path is never taken for an order id; nothing is written", async () => {
      const written = async () =>
        sql1(`select (select count(*) from orders) as orders,
                     (select count(*) from order_events) as events,
                     (select count(*) from outbox) as outbox,
                     (select count(*) from audit_log) as audit`);
      const before = await written();
      for (const path of ["", "/counts", "/stores", "/by-sku"]) {
        expect((await get("", path)).status, path).toBe(401);
        expect((await get(cookies.finance, path)).status, path).toBe(200);
      }
      expect((await post("", { text: "quillon" })).status).toBe(401);
      expect((await post(cookies.finance, { text: "quillon" })).status).toBe(200);
      expect(await written()).toEqual(before);
    });
  });

  it("AC-1: each tab holds exactly the orders of its statuses", async () => {
    // With stock control, or no order could wait for stock.
    const clientId = await newClient({ shippingOnly: false });
    const byStatus = new Map<string, OrderStatus>();
    for (const status of ORDER_STATUSES) byStatus.set(await make(clientId, status), status);
    for (const tab of ORDER_TABS) {
      const got = await idsOf(cookies.admin, `&tab=${tab}&clientId=${clientId}`);
      expect(got.map((id) => byStatus.get(id)).sort(), tab).toEqual(
        [...ORDER_TAB_STATUSES[tab]].sort(),
      );
    }
    expect(await counts(cookies.admin, `?clientId=${clientId}`)).toEqual({ ready: 1, hold: 1 });
    const res = await get(cookies.admin, "?tab=shipping");
    expect([res.status, paths(res)]).toEqual([422, ["tab"]]);
  });

  it("AC-2: the work tabs are oldest first, the others newest first, and all page without a gap", async () => {
    const clientId = await newClient();
    const early = new Date("2026-12-01T10:00:00Z");
    const late = new Date("2026-12-02T10:00:00Z");
    for (const [tab, status] of [
      ["ready", "READY_TO_SHIP"],
      ["hold", "ON_HOLD"],
      ["shipped", "SHIPPED"],
    ] as const) {
      const last = await make(clientId, status, late);
      const same: string[] = [];
      for (let i = 0; i < 5; i++) same.push(await make(clientId, status, early));
      const oldestFirst = [...same.sort(), last];
      const seen: string[] = [];
      let cursor: string | null = "";
      while (cursor !== null) {
        const from = cursor ? `&cursor=${cursor}` : "";
        const res = await get(cookies.admin, `?limit=2&tab=${tab}&clientId=${clientId}${from}`);
        const page = orderListSchema.parse(res.body);
        seen.push(...page.items.map((o) => o.id));
        cursor = page.nextCursor;
      }
      expect(seen, tab).toEqual(tab === "shipped" ? oldestFirst.reverse() : oldestFirst);
    }
  });

  it("AC-4: an order on hold says why, since when and that no person held it, the same to every role", async () => {
    const held = await make(a.c1.id, "ON_HOLD", new Date(), "address_problem");
    const [row] = await sql1<{ at: Date }>("select held_at as at from orders where id = $1", [
      held,
    ]);
    const hold = {
      reason: "address_problem",
      heldAt: row!.at.toISOString(),
      by: { kind: "system", name: null },
    };
    for (const role of ["admin", "operator", "finance", "client_admin"] as const) {
      const items = await listed(cookies[role], "&tab=all");
      expect(items.find((o) => o.id === held)!.hold, role).toEqual(hold);
      for (const o of items) expect(o.hold === null, o.status).toBe(o.status !== "ON_HOLD");
    }
  });

  it("AC-5: a malformed client is 422, one out of scope counts nothing", async () => {
    const res = await get(cookies.admin, "/counts?clientId=x");
    expect([res.status, paths(res)]).toEqual([422, ["clientId"]]);
    const none = await counts(cookies.admin, `?clientId=${crypto.randomUUID()}`);
    expect(none).toEqual({ ready: 0, hold: 0 });
  });

  describe("the filters", () => {
    const hour = 3_600_000;
    let clientId = "";
    let second = { storeId: "", skuId: "" };
    const made: Record<"plain" | "store" | "sku" | "old" | "held", string> = {
      plain: "",
      store: "",
      sku: "",
      old: "",
      held: "",
    };
    /** Which of the five orders a query lists, by their names here. */
    const names = async (query: string) => {
      const got = await idsOf(cookies.admin, `&clientId=${clientId}${query}`);
      return Object.entries(made)
        .filter(([, id]) => got.includes(id))
        .map(([name]) => name);
    };

    beforeAll(async () => {
      clientId = await newClient({ name: "Filtered" });
      second = {
        storeId: await newStore(a.org.id, clientId, "Second shop"),
        skuId: await newProduct(a.org.id, clientId),
      };
      const line = (skuId: string) => ({ title: "Tee", quantity: 1, skuId });
      made.plain = await make(clientId, "READY_TO_SHIP");
      made.store = await make(clientId, "READY_TO_SHIP", new Date(), undefined, {
        storeId: second.storeId,
        source: "shopify",
        channelPaid: true,
        number: "#7001",
      });
      made.sku = await make(clientId, "READY_TO_SHIP", new Date(), undefined, {
        lines: [line(products[clientId]!), line(second.skuId)],
      });
      made.old = await make(clientId, "READY_TO_SHIP", new Date(Date.now() - 200 * 24 * hour));
      made.held = await make(clientId, "ON_HOLD");
    });

    it("AC-6: each one narrows the list, and all of them narrow it together", async () => {
      expect(await names("&tab=ready")).toEqual(["plain", "store", "sku", "old"]);
      expect(await names(`&tab=ready&storeId=${second.storeId}`)).toEqual(["store"]);
      expect(await names(`&tab=ready&skuId=${second.skuId}`)).toEqual(["sku"]);
      expect(await names(`&tab=ready&range=quarter`)).toEqual(["plain", "store", "sku"]);
      expect(await names("&tab=all&status=ON_HOLD")).toEqual(["held"]);
      expect(await names("&tab=all&status=ON_HOLD,READY_TO_SHIP")).toHaveLength(5);
      const all = `&tab=all&status=READY_TO_SHIP&range=today&skuId=${products[clientId]}`;
      expect(await names(`${all}&storeId=${stores[clientId]}`)).toEqual(["plain", "sku"]);
      expect(await names(`${all}&storeId=${second.storeId}`)).toEqual(["store"]);
      const other = `&storeId=${second.storeId}&skuId=${second.skuId}`;
      expect(await names(`&tab=all${other}`)).toEqual([]);
    });

    it("spec 0022 AC-4, AC-6: an order outside our area is found by its reason, in scope", async () => {
      const ids: Record<string, string> = {};
      for (const client of [a.c1.id, a.c2.id, b.c1.id]) {
        const { id } = await h.owner.transaction((tx) =>
          createTestOrder(tx, dp, {
            storeId: stores[client]!,
            order: {
              shipTo: { ...QUILLON, region: "ON", postalCode: "K1A 0B1", country: "CA" },
              lines: [{ title: "Tee", quantity: 1, skuId: products[client] }],
            },
          }),
        );
        ids[client] = id;
      }
      const [first, second] = [ids[a.c1.id]!, ids[a.c2.id]!];
      const abroad = "&tab=all&reason=outside_area";
      const seen: Record<Role, string[]> = {
        admin: [second, first],
        finance: [second, first],
        supervisor: [first],
        operator: [first],
        client_admin: [first],
        client_viewer: [second],
      };
      for (const role of ROLES) {
        expect(await idsOf(cookies[role], abroad), role).toEqual(seen[role]);
      }
      expect(await idsOf(adminB, abroad)).toEqual([ids[b.c1.id]]);
      // Staff and the client read the same reason, and it is on no work tab.
      for (const cookie of [cookies.admin, cookies.client_admin]) {
        const row = (await listed(cookie, abroad)).find(({ id }) => id === first);
        expect(row?.status).toBe("NEW");
        expect(row?.blockers).toEqual(["outside_area"]);
        for (const tab of ["ready", "hold", "shipped"]) {
          expect(await idsOf(cookie, `&tab=${tab}`)).not.toContain(first);
        }
      }
      // Together with the other filters, and in a search.
      const own = `${abroad}&clientId=${a.c1.id}`;
      expect(await idsOf(cookies.admin, `${own}&status=NEW`)).toEqual([first]);
      expect(await idsOf(cookies.admin, `${own}&status=ON_HOLD`)).toEqual([]);
      expect(await idsOf(cookies.admin, "&tab=all&reason=unpaid")).toEqual([]);
      const reason = { reason: "outside_area" };
      expect(await found(cookies.client_admin, "quillon", reason)).toEqual([first]);
    });

    it("AC-6: a bad value is 422 at its parameter; an id nobody has is an empty list", async () => {
      for (const [query, at] of [
        ["storeId=x", "storeId"],
        ["skuId=x", "skuId"],
        ["range=lifetime", "range"],
        ["tab=all&status=", "status"],
        ["tab=all&status=NEW,PAID", "status"],
        ["tab=all&status=NEW,NEW", "status"],
        ["tab=ready&status=READY_TO_SHIP", "status"],
        ["status=NEW", "status"],
        ["tab=all&reason=abroad", "reason"],
        ["tab=ready&reason=outside_area", "reason"],
        ["reason=outside_area", "reason"],
        ["onlySku=true", "onlySku"],
        [`skuId=${products[clientId]}&onlySku=false`, "onlySku"],
      ] as const) {
        const res = await get(cookies.admin, `?${query}`);
        expect([res.status, res.body.code, paths(res)], query).toEqual([
          422,
          "VALIDATION_FAILED",
          [at],
        ]);
      }
      const nobody = crypto.randomUUID();
      for (const name of ["storeId", "skuId", "clientId"]) {
        expect(await idsOf(cookies.admin, `&tab=all&${name}=${nobody}`)).toEqual([]);
      }
    });

    it("AC-12: a search looks inside the tab and the filters, in the tab's order, paged", async () => {
      const inClient = { clientId };
      const name = { ...QUILLON, name: "Isolde Brackenridge" };
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) {
        const at = new Date(Date.now() - (10 - i) * hour);
        ids.push(await make(clientId, "READY_TO_SHIP", at, undefined, { shipTo: name }));
      }
      const held = await make(clientId, "ON_HOLD", new Date(), undefined, { shipTo: name });
      expect(await found(cookies.admin, "isolde", { ...inClient, tab: "ready" })).toEqual(ids);
      expect(await found(cookies.admin, "isolde", inClient)).toEqual([held, ...ids.toReversed()]);
      expect(await found(cookies.admin, "isolde", { status: ["ON_HOLD"] })).toEqual([held]);
      expect(await found(cookies.admin, "isolde", { storeId: second.storeId })).toEqual([]);
      expect(await found(cookies.admin, "isolde", { skuId: second.skuId })).toEqual([]);
      expect(await found(cookies.admin, "isolde", { clientId: a.c1.id })).toEqual([]);
      expect(await found(cookies.admin, "isolde", { range: "quarter" })).toHaveLength(4);

      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const res = await post(cookies.admin, {
          tab: "ready",
          text: "isolde",
          limit: 2,
          ...(cursor ? { cursor } : {}),
        });
        const page = orderListSchema.parse(res.body);
        seen.push(...page.items.map((o) => o.id));
        cursor = page.nextCursor;
      } while (cursor);
      expect(seen).toEqual(ids);
    });
  });

  it("AC-7: a range starts at midnight on the default warehouse's clock", async () => {
    const { DATABASE } = await import("../infra.module.js");
    const db = h.app.get<Database>(DATABASE);
    const scope = { orgId: a.org.id, clientIds: "all", userId: null } as const;
    const clientId = await newClient();
    const before = await make(clientId, "READY_TO_SHIP");
    const after = await make(clientId, "READY_TO_SHIP");
    const zone = (value: string | null) =>
      sql1(
        `update warehouses set timezone = coalesce($2, timezone), is_default = $3
          where id = $1`,
        [a.w1.id, value, value !== null],
      );
    const check = async (now: string, starts: Partial<Record<OrderTimeRange, string>>) => {
      for (const [range, start] of Object.entries(starts) as [OrderTimeRange, string][]) {
        await sql1(
          `update orders set placed_at = case when id = $1
                    then $3::timestamptz - interval '1 second'
                    else $3::timestamptz + interval '1 second' end
            where id in ($1, $2)`,
          [before, after, start],
        );
        const { at, ids } = await db.withScope(scope, async (tx) => {
          const { rows } = await tx.execute<{ at: string }>(
            sql`select ${rangeStart(range, new Date(now))} as at`,
          );
          const where = queueWhere(scope, { tab: "all", range }, new Date(now));
          const of = inArray(s.orders.id, [before, after]);
          const listed = await tx.select({ id: s.orders.id }).from(s.orders).where(and(where, of));
          return { at: new Date(rows[0]!.at).toISOString(), ids: listed.map((o) => o.id) };
        });
        expect([at, ids], `${range} at ${now}`).toEqual([new Date(start).toISOString(), [after]]);
      }
    };

    // Sunday 23:30 in New York, and Monday 00:30.
    await check("2026-12-14T04:30:00Z", {
      today: "2026-12-13T05:00:00Z",
      week: "2026-12-07T05:00:00Z",
    });
    await check("2026-12-14T05:30:00Z", {
      today: "2026-12-14T05:00:00Z",
      week: "2026-12-14T05:00:00Z",
    });
    // The two days of 2027 with 23 and 25 hours, and the first midnight after the first.
    await check("2027-03-14T16:00:00Z", {
      today: "2027-03-14T05:00:00Z",
      week: "2027-03-08T05:00:00Z",
      month: "2027-03-01T05:00:00Z",
    });
    await check("2027-03-15T04:30:00Z", { today: "2027-03-15T04:00:00Z" });
    await check("2027-11-07T17:00:00Z", {
      today: "2027-11-07T04:00:00Z",
      week: "2027-11-01T04:00:00Z",
      quarter: "2027-10-01T04:00:00Z",
    });
    // The first day of a month and of a quarter.
    await check("2027-04-01T04:30:00Z", {
      month: "2027-04-01T04:00:00Z",
      quarter: "2027-04-01T04:00:00Z",
    });
    // Already next year in UTC, still 31 December in New York.
    await check("2027-01-01T04:00:00Z", {
      today: "2026-12-31T05:00:00Z",
      month: "2026-12-01T05:00:00Z",
      quarter: "2026-10-01T04:00:00Z",
    });
    try {
      await zone("America/Los_Angeles");
      await check("2027-01-01T07:30:00Z", { today: "2026-12-31T08:00:00Z" });
      // No default warehouse: New York.
      await zone(null);
      await check("2027-01-01T07:30:00Z", { today: "2027-01-01T05:00:00Z" });
    } finally {
      await zone("America/New_York");
    }
  });

  it("AC-8: the stores come by client and name, archived ones too, up to the cap", async () => {
    const later = await newStore(b.org.id, b.c1.id, "Zeta");
    const gone = await newStore(b.org.id, b.c1.id, "Alpha");
    await sql1("update stores set status = 'archived', archived_at = now() where id = $1", [gone]);
    await sql1(
      `insert into stores (org_id, client_id, channel, name, status)
       values ($1, $2, 'manual', 'Manual and CSV', 'active')`,
      [b.org.id, b.c2.id],
    );
    await sql1(
      "update clients set name = 'Aaa', status = 'archived', archived_at = now() where id = $1",
      [b.c2.id],
    );
    const { items, truncated } = await storesOf(adminB);
    expect(items.map((store) => `${store.client.name} ${store.name} ${store.status}`)).toEqual([
      "Aaa Manual and CSV active",
      "C1 Alpha archived",
      "C1 Manual and CSV active",
      "C1 Zeta active",
    ]);
    expect(items[3]).toEqual({
      id: later,
      name: "Zeta",
      channel: "shopify",
      status: "active",
      client: { id: b.c1.id, code: "C1", name: "C1" },
    });
    expect(truncated).toBe(false);

    const fill = (count: number) =>
      sql1(
        `insert into stores (org_id, client_id, channel, name, status, shop_domain)
         select $1, $2, 'shopify', 'Shop ' || n, 'active', gen_random_uuid() || '.myshopify.com'
           from generate_series(1, $3::int) n`,
        [b.org.id, b.c1.id, count],
      );
    await fill(ORDER_STORES_MAX - 4);
    expect((await storesOf(adminB)).truncated).toBe(false);
    await fill(1);
    const full = await storesOf(adminB);
    expect([full.items.length, full.truncated]).toEqual([ORDER_STORES_MAX, true]);

    const res = await get(adminB, "/stores?clientId=x");
    expect([res.status, paths(res)]).toEqual([422, ["clientId"]]);
  });

  describe("the search", () => {
    it("AC-11: finds an order by each kind, by whole words and whole values only", async () => {
      const shop = await newStore(a.org.id, a.c1.id, "Number shop");
      const of = (shipTo: Partial<ImportOrderInput["shipTo"]>, number: string) =>
        make(a.c1.id, "READY_TO_SHIP", new Date(), undefined, {
          shipTo: {
            address1: "4 Example Way",
            city: "Terlingua",
            region: "TX",
            postalCode: "79843",
            country: "US",
            ...shipTo,
          },
          number,
          source: "shopify",
          channelPaid: true,
          storeId: shop,
        });
      const jane = await of({ name: "Jane O'Neil-Smith", city: "New  York" }, "#A1001");
      const jose = await of({ name: "José Álvarez", postalCode: "79852-1234" }, "2002");
      const north = await of(
        { name: "Jane Doe", company: "Northwind Traders LLC", email: "Jane.Doe@Example.com" },
        "#3003",
      );
      const phone = await of({ name: "Pat Example", phone: "(432) 555-0100" }, "4004");
      for (const [text, expected] of [
        ["#a1001", [jane]],
        ["A1001", [jane]],
        ["2002", [jose]],
        ["#2002", [jose]],
        ["3003", [north]],
        ["SMITH", [jane]],
        ["o neil", [jane]],
        ["smi", []],
        ["jane miller", []],
        ["jose alvarez", [jose]],
        ["traders llc", [north]],
        ["jane northwind", [north]],
        [" jane.doe@example.com", [north]],
        ["doe@example.com", []],
        ["432-555-0100", [phone]],
        ["+1 432 555 0100", [phone]],
        ["555-0100", []],
        ["79852", [jose]],
        ["79852 1234", [jose]],
        ["NEW YORK", [jane]],
        ["york", []],
        // More words than a name has, but written as one number: a phone's, or nobody's.
        ["1 2 3 4 5 6 7 8 9", []],
      ] as const) {
        const got = await found(cookies.client_admin, text, { storeId: shop });
        expect(got, text).toEqual(expected);
      }
      expect(await found(adminB, "smith")).toEqual([]);
    });

    it("AC-12: refuses a wrong body at its field, and never repeats the words", async () => {
      const nine = "one two three four five six seven eight nine";
      for (const [body, at] of [
        [{}, "text"],
        [{ text: "  " }, "text"],
        [{ text: "marked".repeat(40) }, "text"],
        [{ text: "marked\u0000" }, "text"],
        [{ text: nine }, "text"],
        [{ text: "marked", store: "x" }, ""],
        [{ text: "marked", tab: "ready", status: ["NEW"] }, "status"],
        [{ text: "marked", tab: "all", status: ["PAID"] }, "status"],
        [{ text: "marked", tab: "hold", reason: "outside_area" }, "reason"],
        [{ text: "marked", tab: "all", reason: "abroad" }, "reason"],
        [{ text: "marked", onlySku: true }, "onlySku"],
        [{ text: "marked", skuId: crypto.randomUUID(), onlySku: "true" }, "onlySku"],
        [{ text: "marked", limit: 101 }, "limit"],
        [{ text: "marked", cursor: "x" }, "cursor"],
      ] as const) {
        const res = await post(cookies.admin, body);
        expect([res.status, paths(res)], JSON.stringify(body)).toEqual([422, [at]]);
        expect(JSON.stringify(res.body)).not.toMatch(/marked|nine/);
      }
      // The words of one sentence, some of them twice, are fewer.
      expect(await found(cookies.admin, "one two three four five six seven eight one")).toEqual([]);
      // Finance has no names to look for, so nothing of it is said.
      expect(await found(cookies.finance, nine)).toEqual([]);
    });

    it("AC-13: the words reach no log line", async () => {
      const lines: unknown[] = [];
      const spies = (["log", "warn", "error", "debug", "verbose"] as const).map((level) =>
        vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
          lines.push(args);
        }),
      );
      try {
        await found(cookies.admin, "Zebulon Quackenbush");
        await post(cookies.admin, { text: "Zebulon Quackenbush", cursor: "x" });
        await post(cookies.admin, { text: "Zebulon Quackenbush", zebulon: 1 });
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      expect(JSON.stringify(lines)).not.toMatch(/zebulon|quackenbush/i);
    });
  });
});
