import type { DataProtection } from "@pns/db";
import { createTestOrder, testBaseUrl } from "@pns/db/testing";
import {
  type HoldReason,
  ORDER_STATUSES,
  ORDER_TAB_STATUSES,
  type OrderStatus,
  ROLES,
  type Role,
} from "@pns/domain";
import { ORDER_TABS, orderCountsSchema, type OrderListItem, orderListSchema } from "@pns/shared";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, type Harness, makeAdmin, makeOrg, makeRoles, startHarness } from "../testing/harness";

// Integration (spec 0020): the tabs of the Orders queue, their order, their counts, the filters
// and the search, for all six roles over two orgs and two warehouses. Made up people only.
const baseUrl = testBaseUrl();

type Org = Awaited<ReturnType<typeof makeOrg>>;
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
  const paths = (res: Res) =>
    (res.body.details as { issues: { path: string }[] }).issues.map((i) => i.path);

  const newStore = async (orgId: string, clientId: string, name = "Manual and CSV") => {
    const channel = name === "Manual and CSV" ? "manual" : "shopify";
    const [store] = await sql1<{ id: string }>(
      `insert into stores (org_id, client_id, channel, name, status)
       values ($1, $2, $3, $4, 'active') returning id`,
      [orgId, clientId, channel, name],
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
  ): Promise<string> => {
    const order = await h.owner.transaction((tx) =>
      createTestOrder(tx, dp, {
        storeId: stores[clientId]!,
        status: status === "ON_HOLD" || status === "AWAITING_STOCK" ? status : "READY_TO_SHIP",
        order: { placedAt, lines: [{ title: "Tee", quantity: 1, skuId: products[clientId] }] },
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
        made[clientId] = {
          ready: await make(clientId, "READY_TO_SHIP"),
          hold: await make(clientId, "ON_HOLD"),
          shipped: await make(clientId, "SHIPPED"),
          other: await make(clientId, "NEW"),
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

    it("signed out is 401; a fixed path is never taken for an order id; nothing is written", async () => {
      const written = async () =>
        sql1(`select (select count(*) from orders) as orders,
                     (select count(*) from order_events) as events,
                     (select count(*) from outbox) as outbox,
                     (select count(*) from audit_log) as audit`);
      const before = await written();
      for (const path of ["", "/counts"]) {
        expect((await get("", path)).status, path).toBe(401);
        expect((await get(cookies.finance, path)).status, path).toBe(200);
      }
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

  it("AC-4: an order on hold says why and since when, the same to staff and to its client", async () => {
    const held = await make(a.c1.id, "ON_HOLD", new Date(), "address_problem");
    const [row] = await sql1<{ at: Date }>("select held_at as at from orders where id = $1", [
      held,
    ]);
    const hold = { reason: "address_problem", heldAt: row!.at.toISOString() };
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
});
