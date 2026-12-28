import { createDataProtection, Database, encryptShipTo } from "@pns/db";
import { createTestDatabase, type TestDatabase, testBaseUrl, testKey } from "@pns/db/testing";
import { type OrderStatus, type Role } from "@pns/domain";
import { ORDER_TABS } from "@pns/shared";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RequestAuth } from "../auth/request-auth";
import { UnreadableReports } from "./order-reader";
import type { QueueFilter } from "./order-list-query";
import { OrdersService } from "./orders.service";

// The speed of the Orders queue at pilot size (spec 0020 AC-21): one org with 200,000 orders,
// 500,000 lines, 20 clients and 40 stores. It calls the service as `pns_app`, so the time holds
// the queries, row level security and the decryption of a page. Then it asks Postgres for the
// plan of the very queries the service sent. Made up people only.
const baseUrl = testBaseUrl();

const ORDERS = 200_000;
const LINES = 500_000;
const CLIENTS = 20;
const SKUS_PER_CLIENT = 50;
/** The call that lists the orders outside our area (spec 0022). */
const ABROAD = "reason=outside_area";
/** The slowest a list, a search or a count may be. Never raise it: fix the query. */
const TARGET_MS = 2_000;
const DAY = 86_400_000;

/** Always the same numbers, so two runs compare. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Plan {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  Plans?: Plan[];
}
/** How `pg` is called: a text or a config with one, and the values. */
type Sent = [query: string | { text: string }, values?: unknown[]];
const nodes = (plan: Plan): Plan[] => [plan, ...(plan.Plans ?? []).flatMap(nodes)];

describe.skipIf(!baseUrl && !process.env.CI)("the Orders queue at pilot size (spec 0020)", () => {
  let tdb: TestDatabase;
  let owner: Client;
  let app: Client;
  let db: Database;
  let orders: OrdersService;
  const orgId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const clients = Array.from({ length: CLIENTS }, () => crypto.randomUUID());
  const stores = clients.flatMap((clientId) =>
    ["A", "B"].map((name) => ({ id: crypto.randomUUID(), clientId, name })),
  );
  /** Client 0 has one order in a thousand, client 1 about a third of them all. */
  const [small, big] = clients as [string, string];
  const storeOf = (clientId: string) => stores.find((store) => store.clientId === clientId)!.id;
  const skuOf: Record<string, string> = {};
  /** The words of one order of the big client, that nobody else has. */
  const RARE = { name: "Zephyrine Quillfeather", email: "zephyrine@example.com" };

  async function seedTenants() {
    const warehouse = crypto.randomUUID();
    await owner.query("insert into organizations (id, slug, name) values ($1, 'perf', 'Perf')", [
      orgId,
    ]);
    await owner.query(
      "insert into warehouses (id, org_id, code, name, is_default) values ($1, $2, 'W', 'W', true)",
      [warehouse, orgId],
    );
    await owner.query(
      `insert into clients (id, org_id, warehouse_id, code, name, status)
       select id, $2, $3, 'C' || n, 'Client ' || n, 'active'
         from unnest($1::uuid[]) with ordinality as c(id, n)`,
      [clients, orgId, warehouse],
    );
    await owner.query(
      `insert into stores (id, org_id, client_id, channel, name, status, shop_domain)
       select id, $2, client_id, 'shopify', name, 'active', id || '.myshopify.com'
         from jsonb_to_recordset($1::jsonb) as t(id uuid, client_id uuid, name text)`,
      [JSON.stringify(stores.map((x) => ({ ...x, client_id: x.clientId }))), orgId],
    );
    const { rows } = await owner.query<{ id: string; client_id: string }>(
      `insert into skus (org_id, client_id, sku, name, weight_oz)
       select $1, client_id, 'SKU-' || n, 'Product ' || n, 5
         from unnest($2::uuid[]) as client_id, generate_series(0, $3::int - 1) n
       returning id, client_id`,
      [orgId, clients, SKUS_PER_CLIENT],
    );
    for (const { id, client_id } of rows) skuOf[client_id] ??= id;
    return warehouse;
  }

  async function seedOrders(dp: ReturnType<typeof createDataProtection>, warehouse: string) {
    const random = seeded(20);
    const pick = (max: number) => Math.floor(random() * max);
    const now = Date.now();
    /** Nearly all of a year's orders are done; the work of the last three days is not. */
    const statusOf = (age: number): OrderStatus => {
      const r = random();
      if (age < 3 * DAY) {
        if (r < 0.5) return "READY_TO_SHIP";
        if (r < 0.6) return "ON_HOLD";
        return r < 0.75 ? "NEW" : "PROCESSING";
      }
      if (r < 0.94) return "DELIVERED";
      if (r < 0.97) return "SHIPPED";
      return r < 0.98 ? "PARTIALLY_SHIPPED" : "CANCELLED";
    };
    const clientOf = () => {
      const r = random();
      if (r < 0.001) return 0;
      return r < 0.33 ? 1 : 2 + pick(CLIENTS - 2);
    };
    const row = (n: number) => {
      const id = crypto.randomUUID();
      const client = n === 0 ? 1 : clientOf();
      const age = random() * 365 * DAY;
      const status = statusOf(age);
      const placedAt = new Date(now - age).toISOString();
      // Every 40th order goes to one ZIP and city, every 50th to a Maria, every 7th to an LLC.
      const near = pick(40) === 0;
      const first = pick(50) === 0 ? "Maria" : `Given${pick(400)}`;
      const address = encryptShipTo(
        dp,
        { orgId, orderId: id },
        {
          name: `${first} Family${pick(5_000)}`,
          company: pick(7) === 0 ? `Shop${pick(2_000)} LLC` : null,
          address1: `${pick(9_000)} Example Way`,
          city: near ? "Austin" : `Town${pick(3_000)}`,
          region: "TX",
          postalCode: near ? "78701" : String(10_000 + pick(80_000)),
          email: `person${n}@example.com`,
          phone: `512555${String(pick(10_000)).padStart(4, "0")}`,
          ...(n === 0 ? RARE : {}),
        },
      );
      return {
        id,
        org_id: orgId,
        client_id: clients[client],
        store_id: stores[client * 2 + pick(2)]!.id,
        warehouse_id: warehouse,
        source: "shopify",
        source_id: String(n),
        // A shop's own numbers, so another shop has the same ones.
        number: `#${1_000 + Math.floor(n / 40)}`,
        status,
        hold_reason: status === "ON_HOLD" ? "address_problem" : null,
        held_at: status === "ON_HOLD" ? placedAt : null,
        channel_paid: true,
        // One order in 500 is for another country, and stays New whatever its age.
        ...(n % 500 === 7
          ? {
              status: "NEW",
              hold_reason: null,
              held_at: null,
              readiness_blockers: ["outside_area"],
            }
          : { readiness_blockers: [] }),
        placed_at: placedAt,
        ...Object.fromEntries(
          Object.entries(address).map(([key, value]) => [
            key.replace(/(?<=[a-z\d])[A-Z]/g, (c) => `_${c}`).toLowerCase(),
            value,
          ]),
        ),
      };
    };
    const names = Object.keys(row(1)).join(", ");
    for (let n = 0; n < ORDERS; n += 5_000) {
      await owner.query(
        `insert into orders (${names})
         select ${names} from jsonb_populate_recordset(null::orders, $1::jsonb)`,
        [JSON.stringify(Array.from({ length: 5_000 }, (_, i) => row(n + i)))],
      );
    }
    // Two lines on every second order and three on the others.
    await owner.query(
      `with o as (select id, org_id, client_id, row_number() over () as n from orders),
            k as (select id, client_id, row_number() over (partition by client_id) - 1 as n from skus)
       insert into order_lines (org_id, client_id, order_id, line_no, sku_id, title, quantity)
       select o.org_id, o.client_id, o.id, l.no, k.id, 'Product', 1 + (o.n % 3)
         from o cross join lateral generate_series(1, 2 + (o.n % 2)::int) as l(no)
         join k on k.client_id = o.client_id and k.n = (o.n * 7 + l.no * 13) % $1::int`,
      [SKUS_PER_CLIENT],
    );
  }

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    owner = new Client({ connectionString: tdb.url });
    app = new Client({ connectionString: tdb.appUrl });
    await Promise.all([owner.connect(), app.connect()]);
    await owner.query("set synchronous_commit = off");
    const dp = createDataProtection({ encryptionKeys: `perf:${testKey()}`, indexKey: testKey() });
    await seedOrders(dp, await seedTenants());
    // What autovacuum does on its own in a database that lives longer than a test.
    await owner.query("vacuum (analyze)");
    db = new Database({ connectionString: tdb.appUrl, poolMax: 2, applicationName: "perf" });
    orders = new OrdersService(db, dp, new UnreadableReports());
  }, 600_000);

  afterAll(async () => {
    await db?.close();
    await app?.end();
    await owner?.end();
    await tdb?.drop();
  }, 60_000);

  it("holds the size the spec names", async () => {
    const { rows } = await owner.query(
      `select (select count(*)::int from orders) as orders,
              (select count(*)::int from order_lines) as lines,
              (select count(*)::int from clients) as clients,
              (select count(*)::int from stores) as stores,
              (select count(*)::int from orders where client_id = $1) as small`,
      [small],
    );
    expect(rows[0]).toEqual({
      orders: ORDERS,
      lines: LINES,
      clients: CLIENTS,
      stores: 2 * CLIENTS,
      small: expect.any(Number) as number,
    });
  });

  const scopes: [label: string, role: Role, clientIds: "all" | string[], own: string][] = [
    ["admin", "admin", "all", big],
    ["supervisor of 20 clients", "supervisor", clients, big],
    ["client admin of a small client", "client_admin", [small], small],
  ];
  it.each(scopes)(
    "AC-21: %s: every list, search and count is fast and reads no whole table",
    async (label, role, clientIds, own) => {
      const actor: RequestAuth = {
        userId,
        orgId,
        role,
        sessionId: "perf",
        scope: { orgId, clientIds, userId },
        mfa: { required: false, enabled: false },
      };
      const list = (filter: Partial<QueueFilter>, text?: string) => async () =>
        (await orders.list(actor, { tab: "all", ...filter, limit: 50 }, text)).items.length;
      const calls: Record<string, () => Promise<number>> = {
        ...Object.fromEntries(ORDER_TABS.map((tab) => [`tab ${tab}`, list({ tab })])),
        clientId: list({ clientId: own }),
        storeId: list({ storeId: storeOf(own) }),
        "range=month": list({ range: "month" }),
        "status=CANCELLED": list({ status: ["CANCELLED"] }),
        "status=NEW,DELIVERED": list({ status: ["NEW", "DELIVERED"] }),
        skuId: list({ skuId: skuOf[own]! }),
        [ABROAD]: list({ reason: "outside_area" }),
        "search number": list({}, "#1234"),
        "search common name": list({}, "maria"),
        "search common name, ready": list({ tab: "ready" }, "maria"),
        "search word of 1 in 7": list({}, "llc"),
        "search rare name": list({}, "quillfeather"),
        "search two words": list({}, RARE.name),
        "search unknown word": list({}, "nobody"),
        "search email": list({}, RARE.email),
        "search shared ZIP": list({}, "78701"),
        "search shared city": list({}, "austin"),
        counts: async () => {
          const { ready, hold } = await orders.counts(actor);
          return ready + hold;
        },
      };

      const indexes: Record<string, Set<string>> = {};
      const report: string[] = [];
      const slow: string[] = [];
      const scans: string[] = [];
      for (const [name, call] of Object.entries(calls)) {
        // The texts and values as the service sends them, for the plan below.
        const sent: Sent[] = [];
        const spy = vi.spyOn(Client.prototype, "query");
        const times: number[] = [];
        let found = 0;
        try {
          for (let i = 0; i < 3; i++) {
            const start = performance.now();
            found = await call();
            times.push(performance.now() - start);
          }
        } finally {
          sent.push(...(spy.mock.calls as unknown as Sent[]));
          spy.mockRestore();
        }
        const reads = new Map(
          sent
            .map(([query, values]) => [typeof query === "string" ? query : query.text, values])
            .filter((read): read is [string, unknown[]] => /from "orders"/.test(String(read[0]))),
        );
        expect(reads.size, `${name}: its queries were seen`).toBeGreaterThan(0);
        const plans: Plan[] = [];
        await app.query("begin");
        try {
          await app.query(
            `select set_config('app.org_id', $1, true), set_config('app.client_ids', $2, true),
                    set_config('app.user_id', $3, true)`,
            [orgId, clientIds === "all" ? "*" : clientIds.join(","), userId],
          );
          for (const [text, values] of reads) {
            const { rows } = await app.query<{ "QUERY PLAN": [{ Plan: Plan }] }>(
              `explain (analyze, format json) ${text}`,
              values,
            );
            plans.push(...nodes(rows[0]!["QUERY PLAN"][0].Plan));
          }
        } finally {
          await app.query("rollback");
        }
        const onOrders = plans.filter((node) => node["Relation Name"] === "orders");
        if (onOrders.some((node) => node["Node Type"].includes("Seq Scan"))) scans.push(name);
        if (Math.max(...times) >= TARGET_MS) slow.push(name);
        const read = onOrders.reduce(
          (sum, node) =>
            sum +
            (node["Actual Rows"] + (node["Rows Removed by Filter"] ?? 0)) * node["Actual Loops"],
          0,
        );
        const via = new Set(
          plans
            .flatMap((node) => node["Index Name"] ?? [])
            .filter((index) => /^orders?_/.test(index)),
        );
        indexes[name] = via;
        report.push(
          `${name}: ${times.map((ms) => ms.toFixed(0)).join(" / ")} ms, ${found} found, ` +
            `${read} orders read, by ${[...via].join(" ")}`,
        );
      }
      // The evidence itself: `vitest run --reporter=verbose` shows it.
      process.stdout.write(`${label}, ${ORDERS} orders\n${report.join("\n")}\n`);
      expect({ slow, scans }).toEqual({ slow: [], scans: [] });
      // Spec 0022 AC-6: the partial index serves the filter, under row level security. For the
      // few orders of one small client its own index is as good, and Postgres takes that one.
      if (own === big) expect([...indexes[ABROAD]!]).toContain("orders_outside_area_idx");
    },
    300_000,
  );
});
