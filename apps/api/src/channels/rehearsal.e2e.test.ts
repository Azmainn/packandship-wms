import { inspect } from "node:util";
import { Logger } from "@nestjs/common";
import { testBaseUrl } from "@pns/db/testing";
import { createShopifyConnector } from "@pns/integrations-shopify";
import {
  exceptionsSchema,
  type OrderDetail,
  orderDetailSchema,
  orderListSchema,
  orderNotesPageSchema,
  storeSyncStatusSchema,
  type SyncRun,
  syncRunSchema,
  syncRunsSchema,
} from "@pns/shared";
import { Client } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { api, type Harness, makeAdmin, makeOrg, ORIGIN, startHarness } from "../testing/harness";
import {
  type RehearsalShop,
  type ShopifyAddress,
  type ShopifyLine,
  type ShopifyOrder,
  ShopifyServer,
  type ShopifyVariant,
} from "../testing/shopify-server";

// The rehearsal of "Check on the real store" (docs/reviews/2026-12-29-shopify-backfill-2-verify.md,
// spec 0022 PR 2). The real connector speaks HTTP to a made up Shopify on this machine
// (`testing/shopify-server.ts`); the API, the relay, the queues, the jobs and the database are the
// real ones. The steps run in the order of that list and lean on each other, so run the whole file.
// What it can't prove: docs/reviews/2026-12-30-shopify-rehearsal.md. Made up people and shops only.
const baseUrl = testBaseUrl();
const DAY = 86_400_000;
/** The queues look every 5 seconds, and a job that failed once waits 5 to 10 seconds more. */
const wait = { timeout: 60_000, interval: 250 };
const STEP_TIMEOUT = 120_000;

/** The first day asked for: the same day of last week, as the check says. */
const FROM = new Date(Date.now() - 7 * DAY).toISOString().slice(0, 10);

let lastId = 6_100_000_000_000;
const newId = () => String((lastId += 32_768));
let person = 0;

/** A made up person in Arizona. Each value is one that no log line could hold by chance. */
function address(over: Partial<ShopifyAddress> = {}): ShopifyAddress {
  const n = String(++person).padStart(4, "0");
  return {
    name: `Zelda${n} Quillfeather${n}`,
    company: null,
    address1: `${n} Fernwhistle Lane`,
    address2: null,
    city: "Mossbottom",
    province: "Arizona",
    provinceCode: "AZ",
    zip: `85001-${n}`,
    countryCodeV2: "US",
    phone: `+1602555${n}`,
    ...over,
  };
}

interface Units {
  ordered: number;
  fulfilled?: number;
  /** Units that were refunded before anyone sent them. */
  refunded?: number;
  /** Units that an order edit took off. */
  removed?: number;
}
/**
 * The four numbers of a line. `quantity` and `currentQuantity` are as documented. Of
 * `unfulfilledQuantity` the documentation says only "units not yet fulfilled", so `refundedCounts`
 * says whether a refunded or removed unit is still one of them. By the letter it is, and that is
 * what this store answers unless a test says otherwise.
 */
const unitsOf = (
  { ordered, fulfilled = 0, refunded = 0, removed = 0 }: Units,
  refundedCounts = true,
) => ({
  quantity: ordered,
  currentQuantity: ordered - refunded - removed,
  unfulfilledQuantity: ordered - fulfilled - (refundedCounts ? 0 : refunded + removed),
  nonFulfillableQuantity: refunded + removed,
});

const variants: ShopifyVariant[] = [
  ["Fogcatcher Tee - S", "FOG-S"],
  ["Fogcatcher Tee - M", "FOG-M"],
  ["Pebble Mug", "PEB-1"],
].map(([displayName, sku], i) => ({
  legacyResourceId: String(4_800_000_000_001 + i),
  displayName: displayName!,
  sku: sku!,
  productId: String(7_900_000_000_001 + i),
  imageUrl: `https://cdn.example.com/${i + 1}.png`,
}));

function line(units: Units = { ordered: 1 }, over: Partial<ShopifyLine> = {}, v = 0): ShopifyLine {
  const { displayName, sku, legacyResourceId } = variants[v]!;
  return {
    id: `gid://shopify/LineItem/${newId()}`,
    name: displayName,
    sku,
    requiresShipping: true,
    ...unitsOf(units),
    variant: { id: `gid://shopify/ProductVariant/${legacyResourceId}`, legacyResourceId },
    ...over,
  };
}
const digital = () =>
  line(
    { ordered: 1 },
    { name: "Gift letter by mail", sku: null, requiresShipping: false, variant: null },
  );

let number = 1000;
function order(over: Partial<ShopifyOrder> = {}): ShopifyOrder {
  const n = ++number;
  return {
    legacyResourceId: newId(),
    name: `#${n}`,
    // Spread over the day after the chosen one. Shopify writes no milliseconds.
    createdAt: iso(Date.parse(FROM) + 2 * DAY + n * 1000),
    updatedAt: iso(Date.now()),
    closed: false,
    cancelledAt: null,
    displayFinancialStatus: "PAID",
    displayFulfillmentStatus: "UNFULFILLED",
    note: null,
    tags: [],
    shippingLine: { title: "Standard" },
    shippingAddress: address(),
    lines: [line()],
    ...over,
  };
}
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

describe.skipIf(!baseUrl && !process.env.CI)("rehearsal of the check on the real store", () => {
  const server = new ShopifyServer();
  const connector = createShopifyConnector({ fetch: server.fetch });
  let h: Harness;
  let pg: Client;
  let cookie: string;
  let org: Awaited<ReturnType<typeof makeOrg>>;
  /** Midnight of `FROM` on the warehouse's clock. */
  let midnight: number;
  /** Every argument of every log call, before any cleaning, and every line written. */
  const logged: unknown[] = [];
  const written: string[] = [];

  interface Store {
    shop: RehearsalShop;
    storeId: string;
  }
  /** The store of steps 1 to 9. */
  let main: Store;
  /** The orders of the steps, by what they show. */
  let seed: Record<string, ShopifyOrder>;

  const rows = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await pg.query<T>(text, params)).rows;
  const path = (t: Store, rest = "") => `/api/v1/clients/${org.c1.id}/stores/${t.storeId}${rest}`;

  beforeAll(async () => {
    for (const level of ["log", "warn", "error", "debug", "verbose", "fatal"] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(args);
      });
    }
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    // The request lines of pino. It cleans them first, so `logged` is the stricter half.
    const write = ((chunk: Uint8Array | string, ...rest: unknown[]) => {
      written.push(Buffer.from(chunk as Uint8Array).toString("utf8"));
      const done = rest.at(-1);
      if (typeof done === "function") (done as () => void)();
      return true;
    }) as typeof process.stdout.write;
    vi.spyOn(process.stdout, "write").mockImplementation(write);
    vi.spyOn(process.stderr, "write").mockImplementation(write);
    vi.stubEnv("LOG_LEVEL", "info");

    await server.start();
    h = await startHarness(baseUrl ?? "", {
      connector,
    });
    org = await makeOrg(h, "rehearsal");
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    await rows("update clients set status = 'active', shipping_only = true");
    // Two of the three products are ours too.
    await rows(
      `insert into skus (org_id, client_id, sku, name)
       select $1, $2, code, code from unnest(array['FOG-S', 'FOG-M']) as code`,
      [org.org.id, org.c1.id],
    );
    ({ cookie } = await makeAdmin(h, org.org.id, "admin@rehearsal.test"));
    const [at] = await rows<{ midnight: Date }>(
      "select ($1::date::timestamp at time zone timezone) as midnight from warehouses where id = $2",
      [FROM, org.w1.id],
    );
    midnight = at!.midnight.getTime();
  }, 180_000);

  afterAll(async () => {
    await pg?.end();
    await h?.close();
    await server.stop();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const runsOf = async (t: Store): Promise<SyncRun[]> => {
    const res = await api(h, cookie).get(path(t, "/sync-runs?limit=50"));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return syncRunsSchema.parse(res.body).items;
  };
  /** The store's newest run, once it is over. */
  const finished = async (t: Store, runId?: string): Promise<SyncRun> => {
    let run: SyncRun | undefined;
    await expect
      .poll(async () => {
        const all = await runsOf(t);
        run = runId === undefined ? all[0] : all.find(({ id }) => id === runId);
        return run?.status ?? "none";
      }, wait)
      .not.toMatch(/running|none/);
    return run!;
  };
  const countsOf = (run: SyncRun) => {
    const { status, errorCode, seen, created, alreadyThere, skipped, refused, unreadable } = run;
    return { status, errorCode, seen, created, alreadyThere, skipped, refused, unreadable };
  };
  const NOTHING = { alreadyThere: 0, skipped: 0, refused: 0, unreadable: 0, errorCode: null };

  /** Adds a store to the client, approves the app and waits for its first look at the products. */
  async function connect(name: string, orders: ShopifyOrder[]): Promise<Store> {
    const domain = `${name}.myshopify.com`;
    const shop = server.addShop(domain, { orders, variants });
    const added = await api(h, cookie).post(`/api/v1/clients/${org.c1.id}/stores`, {
      channel: "shopify",
      name: "Made up shop",
      shopDomain: domain,
    });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const { stores } = added.body as { stores: { id: string; shopDomain: string | null }[] };
    const t = { shop, storeId: stores.find((s) => s.shopDomain === domain)!.id };
    const saved = await api(h, cookie).put(path(t, "/connection"), {
      appClientId: shop.clientId,
      appClientSecret: shop.clientSecret,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const { authorizeUrl } = saved.body as { authorizeUrl: string };
    const back = new URLSearchParams(shop.approve(authorizeUrl));
    const res = await api(h, cookie).get(`/api/v1/channels/shopify/callback?${back.toString()}`);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${ORIGIN}/stores?client=${org.c1.id}`);
    expect((await api(h, cookie).get(path(t, "/connection"))).body).toMatchObject({
      connected: true,
      missingScopes: [],
      lastErrorCode: null,
    });
    expect(await finished(t)).toMatchObject({ kind: "products", status: "done" });
    return t;
  }
  async function startImport(t: Store): Promise<string> {
    const res = await api(h, cookie).post(path(t, "/backfill"), { from: FROM });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return syncRunSchema.parse(res.body).id;
  }
  /** The store's orders with us: our id by the store's number, every page of the list. */
  async function stored(t: Store): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    let cursor: string | null = null;
    do {
      const next: string = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
      const res = await api(h, cookie).get(
        `/api/v1/orders?tab=all&storeId=${t.storeId}&limit=100${next}`,
      );
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const page = orderListSchema.parse(res.body);
      for (const item of page.items) {
        expect(found.has(item.number), `${item.number} is there twice`).toBe(false);
        found.set(item.number, item.id);
      }
      cursor = page.nextCursor;
    } while (cursor !== null);
    return found;
  }
  /** One of the seeded orders as our drawer shows it. */
  async function shown(from: ShopifyOrder, t = main): Promise<OrderDetail> {
    const id = (await stored(t)).get(from.name);
    expect(id, `${from.name} did not arrive`).toBeDefined();
    const res = await api(h, cookie).get(`/api/v1/orders/${id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return orderDetailSchema.parse(res.body);
  }
  const notesOf = async (from: ShopifyOrder) => {
    const res = await api(h, cookie).get(`/api/v1/orders/${(await shown(from)).id}/notes`);
    return orderNotesPageSchema.parse(res.body).items;
  };
  const unitsIn = ({ lines }: OrderDetail) => lines.map((l) => [l.title, l.quantity]);

  /** The orders of steps 2 to 8 and enough plain ones for a second page. */
  function makeSeed() {
    const compared = {
      apartment: order({
        name: "#EX-2001",
        createdAt: iso(midnight + DAY),
        shippingAddress: address({
          name: "Odalys Brambleton",
          company: "Thistledown Goods",
          address1: "77 Candlewick Row",
          address2: "Unit 12B",
          city: "Larkhollow",
          province: "New York",
          provinceCode: "NY",
          zip: "10001-7741",
          phone: "+12125550147",
        }),
        shippingLine: { title: "Expedited (2 days)" },
        tags: ["gift", "vip customer"],
        lines: [line({ ordered: 2 }), line({ ordered: 5 }, {}, 1)],
      }),
      accents: order({
        name: "#2002-A",
        displayFinancialStatus: "PAID",
        shippingAddress: address({
          name: "Zoë Nightingale-Ōkami",
          address1: "3 Rue Saint-Éloi",
          city: "Vieux Carré",
          province: "Louisiana",
          provinceCode: "LA",
          zip: "70116-3052",
          phone: null,
        }),
        shippingLine: { title: "Économique — 5 à 7 jours" },
        tags: ["naïve"],
        lines: [line({ ordered: 1 }, {}, 1)],
      }),
      // Nothing that may be missing is there, and its product is not one of ours.
      bare: order({
        shippingAddress: address({ province: "Texas", provinceCode: "TX", phone: null }),
        shippingLine: null,
        lines: [line({ ordered: 12 }, {}, 2)],
      }),
    };
    const beforeTheDay = order({ createdAt: iso(midnight - 1000) });
    return {
      ...compared,
      beforeTheDay,
      firstOfTheDay: order({ createdAt: iso(midnight) }),
      archived: order({ closed: true, displayFulfillmentStatus: "FULFILLED" }),
      cancelled: order({ cancelledAt: iso(midnight + 3 * DAY) }),
      // Sent, but not archived: Shopify still lists it as open.
      sent: order({
        displayFulfillmentStatus: "FULFILLED",
        lines: [line({ ordered: 2, fulfilled: 2 })],
      }),
      unpaid: order({ displayFinancialStatus: "PENDING" }),
      partlyRefunded: order({ displayFinancialStatus: "PARTIALLY_REFUNDED" }),
      onHold: order({ displayFulfillmentStatus: "ON_HOLD" }),
      scheduled: order({ displayFulfillmentStatus: "SCHEDULED" }),
      lineA: order({
        displayFulfillmentStatus: "PARTIALLY_FULFILLED",
        lines: [line({ ordered: 4, fulfilled: 1 })],
      }),
      lineB: order({
        displayFinancialStatus: "PARTIALLY_REFUNDED",
        lines: [line({ ordered: 3, refunded: 1 })],
      }),
      lineC: order({ lines: [line({ ordered: 3, removed: 3 }), line({ ordered: 3 }, {}, 1)] }),
      lineCAlone: order({ lines: [line({ ordered: 3, removed: 3 })] }),
      digitalAlone: order({
        displayFulfillmentStatus: "UNFULFILLED",
        shippingAddress: null,
        shippingLine: null,
        lines: [digital()],
      }),
      digitalBeside: order({ lines: [digital(), line({ ordered: 2 })] }),
      manyLines: order({
        lines: Array.from({ length: 9 }, (_, i) =>
          line({ ordered: i + 1 }, { name: `Pebble Mug no. ${i + 1}` }, 2),
        ),
      }),
      note: order({ note: "Leave it with Wilhelmina at the blue door.\r\nThank you!" }),
      longNote: order({ note: `Dear Wilhelmina, ${"please ring twice. ".repeat(130)}` }),
      puertoRico: order({
        shippingAddress: address({
          city: "Guayrabo",
          province: "Puerto Rico",
          provinceCode: "PR",
          zip: "00907-2214",
        }),
      }),
      abroad: order({
        shippingAddress: address({
          city: "Maplewick",
          province: "Ontario",
          provinceCode: "ON",
          zip: "M5V 2T6",
          countryCodeV2: "CA",
        }),
      }),
    };
  }
  const NOT_LISTED = ["beforeTheDay", "archived", "cancelled"];
  const NOT_TO_SHIP = ["sent", "lineCAlone", "digitalAlone"];

  it(
    "step 1: connects the store, refreshes its products and imports from a day of last week",
    async () => {
      const named = makeSeed();
      seed = named;
      const plain = Array.from({ length: 50 }, () => order());
      const all = [...Object.values(named), ...plain];
      expect(all.length).toBeGreaterThanOrEqual(60);
      // Shopify sorts by id; the store itself keeps no order.
      main = await connect("made-up-main", [...all].reverse());
      expect(main.shop.grants).toEqual(["code"]);

      expect((await api(h, cookie).post(path(main, "/mappings/refresh"))).status).toBe(202);
      const products = await finished(main);
      expect(products).toMatchObject({ kind: "products", status: "done", seen: 3 });
      expect((await runsOf(main)).filter((run) => run.kind === "products")).toHaveLength(2);
      const matched = await rows(
        `select m.external_sku, s.sku from sku_mappings m left join skus s on s.id = m.sku_id
        where m.store_id = $1 order by m.external_variant_id`,
        [main.storeId],
      );
      expect(matched).toEqual([
        { external_sku: "FOG-S", sku: "FOG-S" },
        { external_sku: "FOG-M", sku: "FOG-M" },
        { external_sku: "PEB-1", sku: null },
      ]);

      // Its second page is throttled once, and asked again when the points are back.
      main.shop.beforeAnswer = (call) => {
        if (call.operation === "OpenOrders") {
          main.shop.throttleNext = { operation: "OpenOrders", cost: true };
          main.shop.beforeAnswer = null;
        }
        return Promise.resolve();
      };
      const run = await finished(main, await startImport(main));
      const listed = all.length - NOT_LISTED.length;
      expect(countsOf(run)).toEqual({
        ...NOTHING,
        status: "done",
        seen: listed,
        created: listed - NOT_TO_SHIP.length,
        skipped: NOT_TO_SHIP.length,
      });
      // The numbers of the report.
      expect([all.length, run.seen, run.created, run.skipped]).toEqual([73, 70, 67, 3]);
      expect((await stored(main)).size).toBe(run.created);
    },
    STEP_TIMEOUT,
  );

  it("step 2: three orders are the same as in the store, field by field", async () => {
    for (const name of ["apartment", "accents", "bare"]) {
      const from = seed[name]!;
      const to = from.shippingAddress!;
      const got = await shown(from);
      expect(got, name).toMatchObject({
        number: from.name,
        source: "shopify",
        placedAt: new Date(from.createdAt).toISOString(),
        servicePromise: from.shippingLine?.title ?? null,
        tags: from.tags,
        payment: { gated: true, paid: true },
        addressProblems: [],
      });
      expect(got.shipTo, name).toEqual({
        name: to.name,
        company: to.company,
        address1: to.address1,
        address2: to.address2,
        city: to.city,
        region: to.provinceCode,
        postalCode: to.zip,
        country: "US",
        phone: to.phone,
        email: null,
        unreadable: false,
      });
      expect(
        got.lines.map((l) => [l.title, l.quantity, l.externalSku, l.sku?.sku ?? null]),
        name,
      ).toEqual(
        from.lines.map((l) => [l.name, l.quantity, l.sku, l.sku === "PEB-1" ? null : l.sku]),
      );
    }
    expect((await shown(seed.apartment!)).status).toBe("READY_TO_SHIP");
    expect(await shown(seed.bare!)).toMatchObject({ status: "NEW", blockers: ["sku_unmapped"] });
  });

  it("step 3: an order of the day before, an archived and a cancelled one do not arrive", async () => {
    const numbers = await stored(main);
    for (const name of NOT_LISTED) expect(numbers.has(seed[name]!.name), name).toBe(false);
    // The first second of the day, on the warehouse's clock, does.
    expect(numbers.has(seed.firstOfTheDay!.name)).toBe(true);
  });

  it("step 4: unpaid, partly refunded, on hold and scheduled wait for the right reason", async () => {
    const gate = async (name: string) => {
      const { status, blockers, payment } = await shown(seed[name]!);
      return { status, blockers, paid: payment.paid };
    };
    expect(await gate("unpaid")).toEqual({ status: "NEW", blockers: ["unpaid"], paid: false });
    expect(await gate("partlyRefunded")).toEqual({
      status: "READY_TO_SHIP",
      blockers: [],
      paid: true,
    });
    const held = { status: "NEW", blockers: ["channel_hold"], paid: true };
    expect(await gate("onHold")).toEqual(held);
    expect(await gate("scheduled")).toEqual(held);
  });

  it("step 5: of lines (a), (b) and (c) only the units still to ship arrive", async () => {
    const [small, medium] = [variants[0]!.displayName, variants[1]!.displayName];
    // (a) 4 ordered, 1 sent. (b) 3 ordered, 1 refunded before anything was sent.
    expect(unitsIn(await shown(seed.lineA!))).toEqual([[small, 3]]);
    expect(unitsIn(await shown(seed.lineB!))).toEqual([[small, 2]]);
    // (c) all 3 taken off by an edit: the line is not there, and an order of only it is not either.
    expect(unitsIn(await shown(seed.lineC!))).toEqual([[medium, 3]]);
    expect((await stored(main)).has(seed.lineCAlone!.name)).toBe(false);
    expect((await stored(main)).has(seed.sent!.name)).toBe(false);
  });

  // Only the real store settles line (d): step 5 of the check, the numbers of its GraphiQL app.
  // Shopify's documentation does not say if a refunded unit is still "not yet fulfilled". 3 ordered,
  // 1 sent, 1 refunded, so 1 is left to ship. When refunded units are left out our rule is right.
  // When they count, both numbers are 2, and the rule brings in one unit too many: it must then
  // change before the merge, and the second row here with it.
  it(
    "ASSUMPTION, step 5 line (d): partly sent and partly refunded takes the smaller number",
    async () => {
      const units = { ordered: 3, fulfilled: 1, refunded: 1 };
      const lines = [unitsOf(units, false), unitsOf(units, true)].map((numbers) =>
        line(units, numbers),
      );
      const orders = lines.map((one) =>
        order({
          displayFinancialStatus: "PARTIALLY_REFUNDED",
          displayFulfillmentStatus: "PARTIALLY_FULFILLED",
          lines: [one],
        }),
      );
      const t = await connect("made-up-line-d", orders);
      expect(countsOf(await finished(t, await startImport(t)))).toMatchObject({
        status: "done",
        created: 2,
      });
      const imported = [];
      for (const [i, one] of orders.entries()) {
        const { quantity, currentQuantity, unfulfilledQuantity, nonFulfillableQuantity } =
          lines[i]!;
        imported.push({
          numbers: [quantity, currentQuantity, unfulfilledQuantity, nonFulfillableQuantity],
          imported: (await shown(one, t)).lines[0]!.quantity,
        });
      }
      expect(imported).toEqual([
        { numbers: [3, 2, 1, 1], imported: 1 }, // Right: 1 is left to ship.
        { numbers: [3, 2, 2, 1], imported: 2 }, // One too many, if Shopify counts like this.
      ]);
    },
    STEP_TIMEOUT,
  );

  it("step 6: a digital item alone is nothing to ship, and beside a parcel item it is left out", async () => {
    expect((await stored(main)).has(seed.digitalAlone!.name)).toBe(false);
    expect(unitsIn(await shown(seed.digitalBeside!))).toEqual([[variants[0]!.displayName, 2]]);
  });

  it("step 7: an order of 9 lines arrives whole, a note as written, a long note cut to 2,000", async () => {
    expect(unitsIn(await shown(seed.manyLines!))).toEqual(
      seed.manyLines!.lines.map((l) => [l.name, l.quantity]),
    );
    // Six lines come with the order, and the rest with a question of its own.
    expect(main.shop.graphql.filter((call) => call.operation === "OrderLines")).toHaveLength(1);

    const [note, ...more] = await notesOf(seed.note!);
    expect(more).toEqual([]);
    expect(note).toMatchObject({
      type: "channel_note",
      text: "Leave it with Wilhelmina at the blue door.\nThank you!",
      visibleToClient: true,
      author: { kind: "system" },
    });
    const long = seed.longNote!.note!;
    expect(long.length).toBeGreaterThan(2_000);
    const [cut] = await notesOf(seed.longNote!);
    expect(cut!.text).toHaveLength(2_000);
    expect(cut!.text).toBe(`${long.slice(0, 1_999)}…`);
    expect(await notesOf(seed.bare!)).toEqual([]);
  });

  it("step 8: Puerto Rico is inside our area, and an address abroad waits", async () => {
    expect(await shown(seed.puertoRico!)).toMatchObject({
      status: "READY_TO_SHIP",
      blockers: [],
      shipTo: { region: "PR", country: "US", postalCode: "00907-2214" },
    });
    expect(await shown(seed.abroad!)).toMatchObject({
      status: "NEW",
      blockers: ["outside_area"],
      shipTo: { region: "ON", country: "CA", postalCode: "M5V 2T6" },
    });
  });

  it(
    "step 9: more than 50 orders take two pages, and a second import finds all already here",
    async () => {
      const pages = main.shop.graphql.filter((call) => call.operation === "OpenOrders");
      expect(pages.map((call) => call.outcome)).toEqual(["answered", "throttled", "answered"]);
      const filter = `status:open created_at:>='${new Date(midnight).toISOString()}'`;
      const listed = main.shop.orders
        .filter((o) => !NOT_LISTED.some((name) => seed[name] === o))
        .map((o) => o.legacyResourceId)
        .sort();
      const second = `${filter} id:>=${BigInt(listed[49]!) + 1n}`;
      expect(pages.map((call) => call.variables)).toEqual([
        { first: 50, lines: 6, filter },
        { first: 50, lines: 6, filter: second },
        { first: 50, lines: 6, filter: second },
      ]);

      // This time the token has run out, and the answer that throttles does not name the points, as
      // in Shopify's own example: the token is renewed, and the queue tries again by itself.
      const before = await stored(main);
      main.shop.graphql.length = 0;
      main.shop.expireAccessTokens();
      main.shop.throttleNext = { operation: "OpenOrders", cost: false };
      const run = await finished(main, await startImport(main));
      expect(countsOf(run)).toEqual({
        ...NOTHING,
        status: "done",
        seen: listed.length,
        created: 0,
        alreadyThere: before.size,
        skipped: NOT_TO_SHIP.length,
      });
      expect(await stored(main)).toEqual(before);
      expect(main.shop.grants).toEqual(["code", "refresh"]);
      expect(
        main.shop.graphql.filter((c) => c.operation === "OpenOrders").map((c) => c.outcome),
      ).toEqual(["unauthorized", "throttled", "answered", "answered"]);
      // Each note is there once.
      expect(await notesOf(seed.note!)).toHaveLength(1);
    },
    STEP_TIMEOUT,
  );

  it(
    "step 10: a store paused during a run is resumed, and the rest arrives once",
    async () => {
      const orders = Array.from({ length: 60 }, () => order({ note: "Ring for Wilhelmina" }));
      const t = await connect("made-up-paused", orders);
      // Someone presses Pause while Shopify works on the second page.
      let pages = 0;
      t.shop.beforeAnswer = async ({ operation }) => {
        if (operation !== "OpenOrders" || ++pages !== 2) return;
        const res = await api(h, cookie).post(path(t, "/pause"));
        expect(res.status, JSON.stringify(res.body)).toBe(200);
      };
      const stopped = await finished(t, await startImport(t));
      expect(countsOf(stopped)).toEqual({
        ...NOTHING,
        status: "failed",
        errorCode: "STORE_NOT_ACTIVE",
        seen: 51,
        created: 50,
        refused: 1,
      });
      expect((await stored(t)).size).toBe(50);

      expect((await api(h, cookie).post(path(t, "/resume"))).status).toBe(200);
      t.shop.graphql.length = 0;
      const rest = await finished(t, await startImport(t));
      expect(countsOf(rest)).toEqual({ ...NOTHING, status: "done", seen: 10, created: 10 });
      // It went on from its place, and asked for nothing it had.
      expect(t.shop.graphql.map((call) => call.variables.filter)).toEqual([
        expect.stringContaining(` id:>=${BigInt(orders[49]!.legacyResourceId) + 1n}`),
      ]);
      // `stored` fails when a number is there twice.
      expect([...(await stored(t)).keys()].sort()).toEqual(orders.map((o) => o.name).sort());
      const [notes] = await rows<{ count: number }>(
        `select count(*)::int as count from order_notes n join orders o on o.id = n.order_id
        where o.store_id = $1`,
        [t.storeId],
      );
      expect(notes!.count).toBe(60);
    },
    STEP_TIMEOUT,
  );

  describe("after the import (spec 0026)", () => {
    let t: Store;
    const known = order({ note: "Ring for Wilhelmina" });
    /** Shopify sends a message: no cookie and no origin. */
    const deliver = async (message: ReturnType<RehearsalShop["message"]>) => {
      const res = await request(h.app.getHttpServer())
        .post("/api/hooks/shopify")
        .set(message.headers)
        .send(message.body);
      return res.status;
    };
    /** The payload also holds the person: nothing of it may come out again. */
    const about = (topic: string, one: ShopifyOrder) =>
      t.shop.message(topic, {
        id: Number(one.legacyResourceId),
        name: one.name,
        shipping_address: one.shippingAddress,
      });
    /** The store changes an order. Shopify writes whole seconds, so always a later one. */
    const change = (one: ShopifyOrder, over: Partial<ShopifyOrder>) =>
      Object.assign(
        one,
        { updatedAt: iso(Math.max(Date.now(), Date.parse(one.updatedAt) + 1_000)) },
        over,
      );
    const inbox = () =>
      rows<{ topic: string; status: string }>(
        "select topic, status from webhook_inbox where store_id = $1 order by received_at, id",
        [t.storeId],
      );
    const handled = (count: number) =>
      expect
        .poll(async () => (await inbox()).filter((row) => row.status !== "received").length, wait)
        .toBe(count);

    it(
      "a new order's message, sent five times, brings one order; a forged one brings nothing",
      async () => {
        t = await connect("made-up-messages", []);
        t.shop.orders.push(change(known, {}));
        const message = about("orders/create", known);
        const forged = { ...message, body: message.body.replace("#", "!") };
        expect(await deliver(forged)).toBe(401);
        for (let i = 0; i < 5; i++) expect(await deliver(message)).toBe(200);
        await handled(1);
        expect(await inbox()).toEqual([{ topic: "orders/create", status: "done" }]);
        expect([...(await stored(t)).keys()]).toEqual([known.name]);
        expect(await shown(known, t)).toMatchObject({ status: "READY_TO_SHIP", blockers: [] });
      },
      STEP_TIMEOUT,
    );

    it(
      "the order follows the store: refunded, then paid again, then cancelled",
      async () => {
        change(known, { displayFinancialStatus: "REFUNDED" });
        expect(await deliver(about("orders/updated", known))).toBe(200);
        await handled(2);
        expect(await shown(known, t)).toMatchObject({ status: "NEW", blockers: ["unpaid"] });

        change(known, { displayFinancialStatus: "PAID" });
        expect(await deliver(about("orders/paid", known))).toBe(200);
        await handled(3);
        expect(await shown(known, t)).toMatchObject({ status: "READY_TO_SHIP" });

        change(known, { cancelledAt: iso(Date.now()) });
        expect(await deliver(about("orders/cancelled", known))).toBe(200);
        await handled(4);
        expect(await shown(known, t)).toMatchObject({
          status: "ON_HOLD",
          hold: { reason: "cancellation_requested", by: { kind: "system" } },
        });
      },
      STEP_TIMEOUT,
    );

    it(
      "a message that never came is made up for by the next look, more than a page of them",
      async () => {
        const missed = Array.from({ length: 60 }, () => order());
        t.shop.orders.push(...missed);
        t.shop.graphql.length = 0;
        const res = await api(h, cookie).post("/api/v1/stores/sync", { storeId: t.storeId });
        expect(res.body).toMatchObject({ stores: [{ storeId: t.storeId, result: "started" }] });
        const run = await finished(t);
        expect(run).toMatchObject({ kind: "manual", status: "done", seen: 61, created: 60 });
        const changed = t.shop.graphql.filter((call) => call.operation === "ChangedOrders");
        expect(changed.map((call) => call.outcome)).toEqual(["answered", "answered"]);
        expect(changed.map((call) => call.variables.after)).toEqual([null, expect.any(String)]);
        expect((await stored(t)).size).toBe(61);
        const status = await api(h, cookie).get(`/api/v1/stores/sync?clientId=${org.c1.id}`);
        const { lastSyncedAt } = storeSyncStatusSchema.parse(status.body);
        expect(Date.now() - Date.parse(lastSyncedAt!)).toBeLessThan(STEP_TIMEOUT);
      },
      STEP_TIMEOUT,
    );

    it("asks the store for each of the six messages once", async () => {
      const [accessToken] = t.shop.secrets.slice(-2);
      const shop = { shopDomain: t.shop.domain, accessToken: accessToken! };
      const uri = "https://wms.example.com/api/hooks/shopify";
      expect(await connector.ensureSubscriptions(shop, uri)).toBe(6);
      expect(await connector.ensureSubscriptions(shop, uri)).toBe(0);
      expect(t.shop.subscriptions.map((one) => one.topic).sort()).toEqual([
        "APP_UNINSTALLED",
        "ORDERS_CANCELLED",
        "ORDERS_CREATE",
        "ORDERS_EDITED",
        "ORDERS_PAID",
        "ORDERS_UPDATED",
      ]);
    });

    it(
      "the owner removes the app: the store is disconnected and shows under Needs attention",
      async () => {
        const gone = t.shop.message("app/uninstalled", {
          id: 7001,
          myshopify_domain: t.shop.domain,
        });
        expect(await deliver(gone)).toBe(200);
        await handled(5);
        expect((await api(h, cookie).get(path(t, "/connection"))).body).toMatchObject({
          connected: false,
          lastErrorCode: "APP_UNINSTALLED",
        });
        const res = await api(h, cookie).get("/api/v1/exceptions");
        const { items } = exceptionsSchema.parse(res.body);
        expect(items.filter((one) => one.store.id === t.storeId)).toMatchObject([
          { kind: "store_disconnected", errorCode: "APP_UNINSTALLED", resolvable: false },
        ]);
      },
      STEP_TIMEOUT,
    );
  });

  it("the made up store itself refuses what Shopify would", async () => {
    const ask = async (query: string, variables: object, token = main.shop.secrets.at(-2)!) => {
      const res = await server.fetch(`https://${main.shop.domain}/admin/api/2026-10/graphql.json`, {
        method: "POST",
        headers: { "X-Shopify-Access-Token": token, "Content-Type": "application/json" },
        body: JSON.stringify({ query, variables }),
      });
      return { status: res.status, body: await res.json() };
    };
    const query = `query Q($filter: String) {
      orders(first: 250, sortKey: ID, query: $filter) { nodes { name } } }`;
    const count = async (filter: string) =>
      ((await ask(query, { filter })).body as { data: { orders: { nodes: [] } } }).data.orders.nodes
        .length;
    expect((await ask(query, {}, "wrong")).status).toBe(401);
    expect(await count("status:closed")).toBe(1);
    expect(await count("status:cancelled")).toBe(1);
    // A filter it doesn't know: "the query is ignored and all results are returned".
    expect(await count("status:open placed_at:>='2026-01-01'")).toBe(main.shop.orders.length);
    const unknown = await ask("query Q { orders(first: 1, sortKey: ID) { nodes { email2 } } }", {});
    expect(unknown.body).toMatchObject({ errors: [{ extensions: { code: "undefinedField" } }] });
    await expect(server.fetch("https://real-shop.myshopify.com/admin")).rejects.toThrow("refused");
    expect(server.faults.splice(0)).toHaveLength(1);
  });

  // Last on purpose: it reads what every step above logged.
  it("step 11: no name, address, phone, note or token reached a log line", () => {
    const text = [inspect(logged, { depth: Infinity, maxArrayLength: null, maxStringLength: null })]
      .concat(written)
      .join("\n")
      .toLowerCase();
    // The capture works: the API's, the jobs' and the request lines are there.
    for (const line of [
      "store.connected",
      "store.backfill_requested",
      "store products read",
      "store orders read",
      "store orders refused",
      "webhook.received",
      "webhook.repeated",
      "store changes read",
      '"path":"/api/hooks/shopify"',
      `"path":"${path(main, "/backfill")}"`,
      '"path":"/api/v1/channels/shopify/callback"',
    ]) {
      expect(text).toContain(line.toLowerCase());
    }
    const shops = server.shops();
    const people = shops.flatMap((shop) => shop.orders).map((o) => o.shippingAddress);
    const { name, company, address1, address2, city, zip, phone } = {
      name: people.flatMap((p) => p?.name?.split(" ") ?? []),
      company: people.map((p) => p?.company),
      address1: people.map((p) => p?.address1),
      address2: people.map((p) => p?.address2),
      city: people.map((p) => p?.city),
      zip: people.map((p) => p?.zip),
      phone: people.flatMap((p) => [p?.phone, p?.phone?.replace(/^\+1/, "")]),
    };
    const secret = [...name, ...company, ...address1, ...address2, ...city, ...zip, ...phone]
      .concat(shops.flatMap((shop) => [...shop.secrets, shop.clientId, shop.domain]))
      .concat("Wilhelmina", "blue door", "ring twice", "made-up-token", "made-up-secret")
      .concat(variants.map((v) => v.displayName))
      .filter((value) => value !== null && value !== undefined);
    expect(secret.length).toBeGreaterThan(500);
    const leaked = [...new Set(secret)].filter((value) => text.includes(value.toLowerCase()));
    expect(leaked).toEqual([]);
    expect(server.faults).toEqual([]);
  });
});
