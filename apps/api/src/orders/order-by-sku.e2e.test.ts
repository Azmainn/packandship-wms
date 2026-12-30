import type { DataProtection } from "@pns/db";
import { createTestOrder, testBaseUrl } from "@pns/db/testing";
import { type OrderStatus, ROLES, type Role } from "@pns/domain";
import {
  type ImportOrderInput,
  orderCountsSchema,
  orderListSchema,
  type OrdersBySku,
  ordersBySkuSchema,
} from "@pns/shared";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, type Harness, makeAdmin, makeOrg, makeRoles, startHarness } from "../testing/harness";

// Integration (spec 0027): the By SKU groups and the list behind each of them, for all six roles
// over two orgs and two clients whose products carry the same codes. Made up data only.
const baseUrl = testBaseUrl();

type Org = Awaited<ReturnType<typeof makeOrg>>;
type Res = { status: number; body: Record<string, unknown> };
type Group = OrdersBySku["groups"][number];
interface Shop {
  clientId: string;
  /** Its two stores. */
  manual: string;
  shopify: string;
  /** Its products by code: every client has the same three codes. */
  sku: Record<"MUG" | "PEN" | "TEE", string>;
}

const SHIP_TO = {
  name: "Quillon Farnsworth",
  address1: "4 Example Way",
  city: "Marfa",
  region: "TX",
  postalCode: "78702",
  country: "US",
};
const DAY = 24 * 3_600_000;

describe.skipIf(!baseUrl && !process.env.CI)("GET /orders/by-sku (spec 0027)", () => {
  let h: Harness;
  let a: Org;
  let b: Org;
  let pg: Client; // the owner login, unfiltered, for checks and fixtures
  let dp: DataProtection;
  let cookies: Record<Role, string>;
  let adminB: string;
  let one: Shop;
  let two: Shop;
  let foreign: Shop;
  let n = 0;

  const sql1 = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await pg.query<T>(text, params)).rows;
  const get = (cookie: string, path: string) =>
    api(h, cookie).get(`/api/v1/orders${path}`) as unknown as Promise<Res>;
  const bySku = async (cookie: string, query = "") => {
    const res = await get(cookie, `/by-sku?${query}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return ordersBySkuSchema.parse(res.body);
  };
  /** Every order of a list, page by page. */
  const paged = async (cookie: string, query: string) => {
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const from: string = cursor ? `&cursor=${cursor}` : "";
      const res = await get(cookie, `?limit=2&${query}${from}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const page = orderListSchema.parse(res.body);
      ids.push(...page.items.map((o) => o.id));
      cursor = page.nextCursor;
    } while (cursor);
    return ids;
  };
  const paths = (res: Res) =>
    (res.body.details as { issues: { path: string }[] }).issues.map((i) => i.path);
  /** A group in one line: client, code, orders, units, orders of 1 unit, orders of more. */
  const line = ({ client, sku, ...g }: Group) =>
    [client.id, sku.sku, g.orders, g.units, g.singleUnitOrders, g.multiUnitOrders].join(" ");

  const newStore = async (orgId: string, clientId: string, channel: "manual" | "shopify") => {
    const [store] = await sql1<{ id: string }>(
      `insert into stores (org_id, client_id, channel, name, status, shop_domain)
       values ($1, $2, $3::text, $3::text, 'active', $4) returning id`,
      [orgId, clientId, channel, channel === "manual" ? null : `shop-${++n}.myshopify.com`],
    );
    return store!.id;
  };
  const newProduct = async (orgId: string, clientId: string, code: string) => {
    const [sku] = await sql1<{ id: string }>(
      `insert into skus (org_id, client_id, sku, name, image_url)
       values ($1, $2, $3::text, $3::text || ' name', 'https://img.example/' || $3::text) returning id`,
      [orgId, clientId, code],
    );
    return sku!.id;
  };
  const newShop = async (orgId: string, clientId: string): Promise<Shop> => {
    await sql1("update clients set status = 'active', shipping_only = true where id = $1", [
      clientId,
    ]);
    return {
      clientId,
      manual: await newStore(orgId, clientId, "manual"),
      shopify: await newStore(orgId, clientId, "shopify"),
      sku: {
        MUG: await newProduct(orgId, clientId, "MUG"),
        PEN: await newProduct(orgId, clientId, "PEN"),
        TEE: await newProduct(orgId, clientId, "TEE"),
      },
    };
  };
  /** An order of these products, as `["TEE", 2]` for each line. */
  const make = async (
    shop: Shop,
    lines: readonly (readonly [keyof Shop["sku"], number])[],
    {
      status = "READY_TO_SHIP",
      ...over
    }: { status?: OrderStatus } & Partial<ImportOrderInput> = {},
  ): Promise<string> => {
    const { id } = await h.owner.transaction((tx) =>
      createTestOrder(tx, dp, {
        storeId: over.storeId ?? shop.manual,
        status: status === "ON_HOLD" ? status : "READY_TO_SHIP",
        order: {
          shipTo: SHIP_TO,
          lines: lines.map(([code, quantity]) => ({
            title: code,
            quantity,
            skuId: shop.sku[code],
          })),
          ...over,
        },
      }),
    );
    // The guard that a status needs its event binds the app login only.
    await sql1("update orders set status = $2 where id = $1 and status <> $2", [id, status]);
    return id;
  };
  const inShopify = (shop: Shop) =>
    ({ storeId: shop.shopify, source: "shopify", channelPaid: true, number: `#${++n}` }) as const;

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    a = await makeOrg(h, "sku-a");
    b = await makeOrg(h, "sku-b");
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    const { DATA_PROTECTION } = await import("../infra.module.js");
    dp = h.app.get<DataProtection>(DATA_PROTECTION);
    one = await newShop(a.org.id, a.c1.id);
    two = await newShop(a.org.id, a.c2.id);
    foreign = await newShop(b.org.id, b.c1.id);
    ({ cookies } = await makeRoles(h, await makeAdmin(h, a.org.id, "admin@sku-a.test"), {
      supervisor: { warehouseIds: [a.w1.id] },
      operator: { warehouseIds: [a.w1.id] },
      client_admin: { clientIds: [a.c1.id] },
      client_viewer: { clientIds: [a.c2.id] },
    }));
    adminB = (await makeAdmin(h, b.org.id, "admin@sku-b.test")).cookie;

    const old = { placedAt: new Date(Date.now() - 200 * DAY) };
    // Client one: three single orders and two of several units for the tee, one for the mug.
    await make(one, [["TEE", 1]]);
    await make(one, [["TEE", 1]], old);
    await make(one, [["TEE", 1]], inShopify(one));
    await make(one, [["TEE", 5]]);
    // Two lines of the same product: one order, its units added.
    await make(one, [
      ["TEE", 1],
      ["TEE", 2],
    ]);
    await make(one, [["MUG", 2]], inShopify(one));
    await make(one, [["PEN", 1]]);
    // Several products, and orders that are not Ready to ship.
    await make(one, [
      ["TEE", 1],
      ["MUG", 1],
    ]);
    await make(
      one,
      [
        ["TEE", 1],
        ["MUG", 1],
        ["PEN", 1],
      ],
      old,
    );
    await make(one, [["TEE", 1]], { status: "ON_HOLD" });
    await make(one, [["TEE", 1]], { status: "NEW" });
    await make(one, [["TEE", 1]], { status: "SHIPPED" });
    // Client two, with the same codes, and the other org with more of them.
    await make(two, [["TEE", 1]]);
    await make(two, [["TEE", 3]]);
    await make(two, [
      ["TEE", 1],
      ["PEN", 1],
    ]);
    for (let i = 0; i < 4; i++) await make(foreign, [["TEE", 2]]);
    await make(foreign, [
      ["TEE", 1],
      ["PEN", 1],
    ]);
  }, 180_000);

  afterAll(async () => {
    await pg?.end();
    await h?.close();
  });

  const ofOne = () => [
    `${one.clientId} TEE 5 11 3 2`,
    `${one.clientId} MUG 1 2 0 1`,
    `${one.clientId} PEN 1 1 1 0`,
  ];
  const ofTwo = () => [`${two.clientId} TEE 2 4 1 1`];
  const all = () => [ofOne()[0]!, ofTwo()[0]!, ofOne()[1]!, ofOne()[2]!];

  it("AC-1 to AC-3: one group per client and product, most orders first, then by code", async () => {
    const answer = await bySku(cookies.admin);
    expect(answer.groups.map(line)).toEqual(all());
    expect(answer).toMatchObject({ mixedOrders: 3, truncated: false });
    expect(answer.groups[0]).toEqual({
      sku: { id: one.sku.TEE, sku: "TEE", name: "TEE name", imageUrl: "https://img.example/TEE" },
      client: { id: one.clientId, code: "C1", name: "C1" },
      orders: 5,
      units: 11,
      singleUnitOrders: 3,
      multiUnitOrders: 2,
    });
  });

  it("AC-3: `limit` cuts the groups, never the mixed orders, and says so", async () => {
    const cut = await bySku(cookies.admin, "limit=2");
    expect(cut.groups.map(line)).toEqual(all().slice(0, 2));
    expect(cut).toMatchObject({ mixedOrders: 3, truncated: true });
    const three = await bySku(cookies.admin, "limit=3");
    expect([three.groups.length, three.truncated]).toEqual([3, true]);
    const exact = await bySku(cookies.admin, "limit=4");
    expect([exact.groups.length, exact.truncated]).toEqual([4, false]);
    // Without a mixed order in the answer the limit is just as exact.
    const plain = `clientId=${one.clientId}&storeId=${one.shopify}`;
    const none = await bySku(cookies.admin, `${plain}&limit=1`);
    expect([none.groups.length, none.mixedOrders, none.truncated]).toEqual([1, 0, true]);
    expect((await bySku(cookies.admin, `${plain}&limit=2`)).truncated).toBe(false);
  });

  it("AC-1: the client, the store and the time narrow it", async () => {
    const of = async (query: string) => {
      const { groups, mixedOrders } = await bySku(cookies.admin, query);
      return [...groups.map(line), mixedOrders];
    };
    expect(await of(`clientId=${one.clientId}`)).toEqual([...ofOne(), 2]);
    expect(await of(`storeId=${one.shopify}`)).toEqual([
      `${one.clientId} MUG 1 2 0 1`,
      `${one.clientId} TEE 1 1 1 0`,
      0,
    ]);
    expect(await of(`clientId=${one.clientId}&range=quarter`)).toEqual([
      `${one.clientId} TEE 4 10 2 2`,
      ofOne()[1],
      ofOne()[2],
      1,
    ]);
    expect(await of(`clientId=${crypto.randomUUID()}`)).toEqual([0]);
  });

  it("AC-2, AC-5: each group equals the list it opens, and all of them the tab's count", async () => {
    for (const role of ["admin", "supervisor", "client_admin", "client_viewer"] as const) {
      const cookie = cookies[role];
      for (const filters of [
        "",
        `&clientId=${one.clientId}`,
        `&clientId=${two.clientId}`,
        `&storeId=${one.shopify}`,
        "&range=quarter",
        `&storeId=${one.manual}&range=quarter`,
      ]) {
        const { groups, mixedOrders } = await bySku(cookie, filters.slice(1));
        for (const { sku, orders, singleUnitOrders, multiUnitOrders } of groups) {
          const ids = await paged(cookie, `tab=ready&skuId=${sku.id}&onlySku=true${filters}`);
          expect(new Set(ids).size, `${role} ${filters} ${sku.sku}`).toBe(orders);
          expect(ids).toHaveLength(orders);
          expect(singleUnitOrders + multiUnitOrders).toBe(orders);
        }
        const ready = await paged(cookie, `tab=ready${filters}`);
        const grouped = groups.reduce((sum, { orders }) => sum + orders, 0);
        expect(grouped + mixedOrders, `${role} ${filters}`).toBe(ready.length);
      }
      const { groups, mixedOrders } = await bySku(cookie);
      const { ready } = orderCountsSchema.parse((await get(cookie, "/counts")).body);
      expect(
        groups.reduce((sum, { orders }) => sum + orders, mixedOrders),
        role,
      ).toBe(ready);
    }
  });

  it("AC-4: `onlySku` leaves the mixed orders out, on the list and in a search", async () => {
    const { admin } = cookies;
    const tee = `skuId=${one.sku.TEE}`;
    expect(await paged(admin, `tab=ready&${tee}`)).toHaveLength(7);
    expect(await paged(admin, `tab=ready&${tee}&onlySku=true`)).toHaveLength(5);
    expect(await paged(admin, `tab=all&${tee}&onlySku=true`)).toHaveLength(8);
    const search = async (more: object) => {
      const body = { text: "quillon", tab: "ready", skuId: one.sku.TEE, limit: 100, ...more };
      const res = (await api(h, admin).post("/api/v1/orders/search", body)) as unknown as Res;
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return orderListSchema.parse(res.body).items.length;
    };
    expect(await search({})).toBe(7);
    expect(await search({ onlySku: true })).toBe(5);
    // Its refusals stand with those of the other filters, in `orders-queue.e2e.test.ts`.
  });

  it("an order with a line that has no product is in no group and in no such list", async () => {
    // No order gets to Ready to ship like this: the owner login makes one.
    const id = await make(two, [["MUG", 1]]);
    await sql1(
      `insert into order_lines (org_id, client_id, order_id, line_no, title, quantity)
       values ($1, $2, $3, 2, 'Unknown', 1)`,
      [a.org.id, two.clientId, id],
    );
    try {
      const { groups, mixedOrders } = await bySku(cookies.admin, `clientId=${two.clientId}`);
      expect([groups.map(line), mixedOrders]).toEqual([ofTwo(), 2]);
      const mug = `tab=ready&skuId=${two.sku.MUG}`;
      expect(await paged(cookies.admin, mug)).toEqual([id]);
      expect(await paged(cookies.admin, `${mug}&onlySku=true`)).toEqual([]);
    } finally {
      await sql1("update orders set status = 'CANCELLED' where id = $1", [id]);
    }
  });

  it("spec 0028 AC-4: a line that an edit took off is on no order, here and in the lists behind it", async () => {
    const id = await make(two, [
      ["TEE", 1],
      ["MUG", 2],
    ]);
    const seen = async () => {
      const { groups, mixedOrders } = await bySku(cookies.admin, `clientId=${two.clientId}`);
      const lists: string[] = [];
      for (const code of ["TEE", "MUG"] as const) {
        for (const only of ["", "&onlySku=true"]) {
          const ids = await paged(cookies.admin, `tab=ready&skuId=${two.sku[code]}${only}`);
          if (ids.includes(id)) lists.push(`${code}${only}`);
        }
      }
      return { groups: groups.map(line), mixedOrders, lists };
    };
    try {
      expect(await seen()).toEqual({ groups: ofTwo(), mixedOrders: 2, lists: ["TEE", "MUG"] });
      const mug = await sql1<{ id: string; order_version: number }>(
        `select l.id, o.order_version from order_lines l join orders o on o.id = l.order_id
          where o.id = $1 and l.line_no = 2`,
        [id],
      );
      const saved = (await api(h, cookies.admin)
        .put(`/api/v1/orders/${id}/lines`, {
          expectedVersion: mug[0]!.order_version,
          lines: [{ id: mug[0]!.id }],
        })
        .set("idempotency-key", crypto.randomUUID())) as unknown as Res;
      expect([saved.status, saved.body.status]).toEqual([200, "READY_TO_SHIP"]);
      expect(await seen()).toEqual({
        groups: [...ofTwo(), `${two.clientId} MUG 1 2 0 1`],
        mixedOrders: 1,
        lists: ["MUG", "MUG&onlySku=true"],
      });
    } finally {
      await sql1("update orders set status = 'CANCELLED' where id = $1", [id]);
    }
  });

  it("AC-10: every role reads its own clients only, and no group adds up two of them", async () => {
    const both = { groups: all(), mixed: 3 };
    const first = { groups: ofOne(), mixed: 2 };
    const seen: Record<Role, typeof both> = {
      admin: both,
      finance: both,
      supervisor: first,
      operator: first,
      client_admin: first,
      client_viewer: { groups: ofTwo(), mixed: 1 },
    };
    for (const role of ROLES) {
      const { groups, mixedOrders } = await bySku(cookies[role]);
      expect(groups.map(line), role).toEqual(seen[role].groups);
      expect(mixedOrders, role).toBe(seen[role].mixed);
      for (const shop of [one, two, foreign]) {
        const narrowed = await bySku(cookies[role], `clientId=${shop.clientId}`);
        const mine = seen[role].groups.filter((g) => g.startsWith(shop.clientId));
        expect(narrowed.groups.map(line), role).toEqual(mine);
        if (mine.length === 0) expect(narrowed.mixedOrders, role).toBe(0);
        const only = await bySku(cookies[role], `storeId=${shop.manual}`);
        expect(only.groups.length > 0, role).toBe(mine.length > 0);
      }
    }
    const other = await bySku(adminB);
    expect([other.groups.map(line), other.mixedOrders]).toEqual([
      [`${foreign.clientId} TEE 4 8 0 4`],
      1,
    ]);
  });

  it("AC-10: the answer holds no customer detail and no price", async () => {
    const { body } = await get(cookies.admin, "/by-sku");
    expect(Object.keys(body).sort()).toEqual(["groups", "mixedOrders", "truncated"]);
    expect(JSON.stringify(body)).not.toMatch(/quillon|marfa|78702|cents|cost|price/i);
  });

  it("AC-1: signed out is 401, and a bad value is 422 at its parameter", async () => {
    expect((await get("", "/by-sku")).status).toBe(401);
    for (const [query, at] of [
      ["clientId=x", "clientId"],
      ["storeId=x", "storeId"],
      ["range=lifetime", "range"],
      ["limit=0", "limit"],
      ["limit=501", "limit"],
      ["limit=x", "limit"],
    ] as const) {
      const res = await get(cookies.admin, `/by-sku?${query}`);
      expect([res.status, res.body.code, paths(res)], query).toEqual([
        422,
        "VALIDATION_FAILED",
        [at],
      ]);
    }
    expect((await bySku(cookies.admin, "limit=500")).truncated).toBe(false);
  });
});
