import { randomUUID } from "node:crypto";
import { and, arrayContains, eq } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDataProtection,
  csvSourceId,
  decryptShipTo,
  manualSourceId,
  nextOrderNumber,
  runMigrations,
  runSeed,
  schema as s,
  MigratorDatabase,
  shipToSearch,
} from "./index";
import { createOrderOnce } from "./orders/create";
import { createTestDatabase, testBaseUrl, testKey } from "./testing";

// Integration (spec 0002): a throwaway migrated database per file. Skipped locally
// without DATABASE_URL, never in CI.
const baseUrl = testBaseUrl();

/** Every table in `public`, by tenant class (AC-2). A new table fails until it's listed. */
const TABLE_CLASSES: Record<string, "global" | "org" | "client"> = {
  organizations: "global",
  org_settings: "org",
  org_counters: "org",
  warehouses: "org",
  clients: "org",
  users: "org",
  user_scopes: "org",
  idempotency_keys: "org",
  outbox: "org",
  processed_events: "org",
  audit_log: "org",
  locations: "org",
  invites: "org",
  saved_views: "org",
  stores: "client",
  skus: "client",
  sku_barcodes: "client",
  orders: "client",
  order_lines: "client",
  order_events: "client",
  order_notes: "client",
  stock_movements: "client",
  stock_balances: "client",
  reservations: "client",
  store_connections: "client",
  sku_mappings: "client",
  sync_runs: "client",
  webhook_inbox: "client",
  exceptions: "client",
  import_jobs: "client",
  import_rows: "client",
};

const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
const shipTo = {
  name: "Jane Smith",
  address1: "1 Main St",
  city: "New York",
  region: "NY",
  postalCode: "10001",
  email: "jane@example.com",
  phone: "212-555-0100",
};

describe.skipIf(!baseUrl && !process.env.CI)("data model v0", () => {
  let url: string;
  let drop: () => Promise<void>;
  let db: MigratorDatabase;
  let pg: Client;

  /** Run `fn` in a transaction that always rolls back, so cases don't leak rows. */
  const rollback = async (fn: Parameters<MigratorDatabase["transaction"]>[0]) => {
    const marker = new Error("rollback");
    await db
      .transaction(async (tx) => {
        await fn(tx);
        throw marker;
      })
      .catch((e: unknown) => {
        if (e !== marker) throw e;
      });
  };

  /** Expect the statement to fail with a Postgres error code (23503 FK, 23505 unique, 23514 check). */
  const expectPgError = async (
    code: string,
    fn: Parameters<MigratorDatabase["transaction"]>[0],
  ) => {
    let caught: unknown;
    await db.transaction(fn).catch((e: unknown) => (caught = e));
    const err = caught as { code?: string; cause?: { code?: string } } | undefined;
    expect(err?.cause?.code ?? err?.code).toBe(code);
  };

  /** One org with a warehouse, a client, its manual store and a SKU. */
  async function makeTenant(label: string) {
    return db.transaction(async (tx) => {
      const [org] = await tx
        .insert(s.organizations)
        .values({ slug: `org-${label}-${randomUUID().slice(0, 8)}`, name: label })
        .returning();
      const [wh] = await tx
        .insert(s.warehouses)
        .values({ orgId: org!.id, code: "MAIN", name: "Main", isDefault: true })
        .returning();
      const [client] = await tx
        .insert(s.clients)
        .values({
          orgId: org!.id,
          warehouseId: wh!.id,
          code: `C${label.toUpperCase()}`,
          name: `Client ${label}`,
        })
        .returning();
      const [store] = await tx
        .insert(s.stores)
        .values({ orgId: org!.id, clientId: client!.id, channel: "manual", name: "Manual and CSV" })
        .returning();
      const [sku] = await tx
        .insert(s.skus)
        .values({ orgId: org!.id, clientId: client!.id, sku: "TEE-BLK-M", name: "Tee" })
        .returning();
      return { org: org!, wh: wh!, client: client!, store: store!, sku: sku! };
    });
  }

  let a: Awaited<ReturnType<typeof makeTenant>>;
  let b: Awaited<ReturnType<typeof makeTenant>>;

  beforeAll(async () => {
    ({ url, drop } = await createTestDatabase(baseUrl ?? ""));
    db = new MigratorDatabase({ connectionString: url, poolMax: 20, applicationName: "pns-test" });
    pg = new Client({ connectionString: url });
    await pg.connect();
    a = await makeTenant("a");
    b = await makeTenant("b");
  }, 30_000);

  afterAll(async () => {
    await pg?.end();
    await db?.close();
    await drop?.();
  });

  it("AC-1: migrating again changes nothing", async () => {
    const before = await pg.query("select count(*)::int as n from drizzle.__drizzle_migrations");
    await runMigrations(url);
    const after = await pg.query("select count(*)::int as n from drizzle.__drizzle_migrations");
    expect(after.rows[0].n).toBe(before.rows[0].n);
    expect(before.rows[0].n).toBeGreaterThanOrEqual(1);
  });

  it("AC-2: every table is classified and carries its tenant columns", async () => {
    const { rows } = await pg.query<{ table_name: string; cols: string[] }>(`
      select t.table_name, array_agg(c.column_name::text) as cols
      from information_schema.tables t
      join information_schema.columns c using (table_schema, table_name)
      where t.table_schema = 'public' and t.table_type = 'BASE TABLE'
      group by t.table_name`);
    expect(rows.map((r) => r.table_name).sort()).toEqual(Object.keys(TABLE_CLASSES).sort());
    for (const { table_name, cols } of rows) {
      const cls = TABLE_CLASSES[table_name];
      if (cls !== "global") expect(cols, table_name).toContain("org_id");
      if (cls === "client") expect(cols, table_name).toContain("client_id");
    }
    const { rows: nullable } = await pg.query(`
      select table_name, column_name from information_schema.columns
      where table_schema = 'public' and column_name in ('org_id', 'client_id') and is_nullable = 'YES'
        and not (table_name in ('outbox', 'user_scopes', 'audit_log') and column_name = 'client_id')`);
    expect(nullable).toEqual([]);
  });

  it("spec 0022 AC-1: a warehouse is in the US unless told, and its country is two capitals", async () => {
    const warehouse = (code: string, country?: string) => ({
      orgId: a.org.id,
      code,
      name: code,
      ...(country === undefined ? {} : { country }),
    });
    await rollback(async (tx) => {
      const rows = await tx
        .insert(s.warehouses)
        .values([warehouse("AREA-US"), warehouse("AREA-CA", "CA")])
        .returning({ country: s.warehouses.country });
      expect(rows).toEqual([{ country: "US" }, { country: "CA" }]);
    });
    for (const bad of ["ca", "C1", "C"]) {
      await expectPgError("23514", (tx) =>
        tx.insert(s.warehouses).values(warehouse("AREA-X", bad)),
      );
    }
  });

  it("AC-3: the database rejects cross tenant links", async () => {
    // Order in A's client pointing at B's store.
    await expectPgError("23503", (tx) =>
      tx.insert(s.orders).values({
        orgId: a.org.id,
        clientId: a.client.id,
        storeId: b.store.id,
        warehouseId: a.wh.id,
        source: "manual",
        sourceId: "x",
        number: "PS-X",
        placedAt: new Date(),
      }),
    );
    // Order line under A pointing at an order of B.
    const { order: orderB } = await db.transaction((tx) =>
      createOrderOnce(tx, dp, {
        storeId: b.store.id,
        source: "manual",
        sourceId: manualSourceId(randomUUID()),
        placedAt: new Date(),
        shipTo,
        lines: [{ title: "Tee", quantity: 1 }],
      }),
    );
    await expectPgError("23503", (tx) =>
      tx.insert(s.orderLines).values({
        orgId: a.org.id,
        clientId: a.client.id,
        orderId: orderB.id,
        lineNo: 9,
        title: "x",
        quantity: 1,
      }),
    );
    // Line of B's order pointing at A's SKU.
    await expectPgError("23503", (tx) =>
      tx.insert(s.orderLines).values({
        orgId: b.org.id,
        clientId: b.client.id,
        orderId: orderB.id,
        lineNo: 9,
        title: "x",
        quantity: 1,
        skuId: a.sku.id,
      }),
    );
    // SKU and store in org A under B's client.
    await expectPgError("23503", (tx) =>
      tx.insert(s.skus).values({ orgId: a.org.id, clientId: b.client.id, sku: "Z", name: "z" }),
    );
    await expectPgError("23503", (tx) =>
      tx.insert(s.stores).values({
        orgId: a.org.id,
        clientId: b.client.id,
        channel: "shopify",
        shopDomain: "z.myshopify.com",
        name: "z",
      }),
    );
    // Client of A in B's warehouse.
    await expectPgError("23503", (tx) =>
      tx.insert(s.clients).values({ orgId: a.org.id, warehouseId: b.wh.id, code: "QQ", name: "q" }),
    );
    // User scope of A pointing at B's client and B's warehouse.
    const [user] = await db.transaction((tx) =>
      tx
        .insert(s.users)
        .values({
          orgId: a.org.id,
          email: `${randomUUID()}@a.test`,
          name: "U",
          role: "client_viewer",
        })
        .returning(),
    );
    await expectPgError("23503", (tx) =>
      tx.insert(s.userScopes).values({ orgId: a.org.id, userId: user!.id, clientId: b.client.id }),
    );
    await expectPgError("23503", (tx) =>
      tx.insert(s.userScopes).values({ orgId: a.org.id, userId: user!.id, warehouseId: b.wh.id }),
    );
  });

  it("AC-3: a client user may hold several client scopes in its own org", async () => {
    await rollback(async (tx) => {
      const [c2] = await tx
        .insert(s.clients)
        .values({ orgId: a.org.id, warehouseId: a.wh.id, code: "C2", name: "Second" })
        .returning();
      const [u] = await tx
        .insert(s.users)
        .values({
          orgId: a.org.id,
          email: `${randomUUID()}@a.test`,
          name: "U",
          role: "client_admin",
        })
        .returning();
      await tx.insert(s.userScopes).values([
        { orgId: a.org.id, userId: u!.id, clientId: a.client.id },
        { orgId: a.org.id, userId: u!.id, clientId: c2!.id },
      ]);
    });
  });

  it("AC-4: duplicates are rejected", async () => {
    const sourceId = manualSourceId(randomUUID());
    await db.transaction((tx) =>
      createOrderOnce(tx, dp, {
        storeId: a.store.id,
        source: "manual",
        sourceId,
        placedAt: new Date(),
        shipTo,
        lines: [{ title: "Tee", quantity: 1 }],
      }),
    );
    await expectPgError("23505", (tx) =>
      tx.insert(s.orders).values({
        orgId: a.org.id,
        clientId: a.client.id,
        storeId: a.store.id,
        warehouseId: a.wh.id,
        source: "manual",
        sourceId,
        number: "PS-DUP",
        placedAt: new Date(),
      }),
    );
    // Our own numbers are unique per org even under a new source id.
    const [taken] = await db.transaction((tx) =>
      tx.select({ number: s.orders.number }).from(s.orders).where(eq(s.orders.sourceId, sourceId)),
    );
    await expectPgError("23505", (tx) =>
      tx.insert(s.orders).values({
        orgId: a.org.id,
        clientId: a.client.id,
        storeId: a.store.id,
        warehouseId: a.wh.id,
        source: "csv",
        sourceId: `csv:${randomUUID()}`,
        number: taken!.number,
        placedAt: new Date(),
      }),
    );
    await expectPgError("23505", (tx) =>
      tx
        .insert(s.skus)
        .values({ orgId: a.org.id, clientId: a.client.id, sku: "tee-blk-m", name: "dup" }),
    );
    await rollback(async (tx) => {
      // Same SKU code under another client is fine.
      await tx
        .insert(s.skus)
        .values({ orgId: b.org.id, clientId: b.client.id, sku: "tee-blk-m2", name: "ok" });
    });
    await expectPgError("23505", async (tx) => {
      await tx.insert(s.stores).values({
        orgId: a.org.id,
        clientId: a.client.id,
        channel: "shopify",
        shopDomain: "same.myshopify.com",
        name: "1",
      });
      await tx.insert(s.stores).values({
        orgId: b.org.id,
        clientId: b.client.id,
        channel: "shopify",
        shopDomain: "same.myshopify.com",
        name: "2",
      });
    });
    await expectPgError("23505", (tx) =>
      tx.insert(s.stores).values({
        orgId: a.org.id,
        clientId: a.client.id,
        channel: "manual",
        name: "second manual",
      }),
    );
    await expectPgError("23505", async (tx) => {
      await tx
        .insert(s.users)
        .values({ orgId: a.org.id, email: "dup@x.test", name: "1", role: "operator" });
      await tx
        .insert(s.users)
        .values({ orgId: b.org.id, email: "DUP@x.test", name: "2", role: "operator" });
    });
    await expectPgError("23505", (tx) =>
      tx
        .insert(s.warehouses)
        .values({ orgId: a.org.id, code: "OTHER", name: "x", isDefault: true }),
    );
  });

  it("AC-5: conventions are enforced", async () => {
    const { order } = await db.transaction((tx) =>
      createOrderOnce(tx, dp, {
        storeId: a.store.id,
        source: "manual",
        sourceId: manualSourceId(randomUUID()),
        placedAt: new Date(),
        shipTo,
        lines: [{ title: "Tee", quantity: 1 }],
      }),
    );
    await expectPgError("23514", (tx) =>
      tx.insert(s.orderLines).values({
        orgId: a.org.id,
        clientId: a.client.id,
        orderId: order.id,
        lineNo: 2,
        title: "x",
        quantity: 0,
      }),
    );
    await expectPgError("23514", (tx) =>
      tx
        .insert(s.skus)
        .values({ orgId: a.org.id, clientId: a.client.id, sku: "NEG", name: "x", weightOz: "-1" }),
    );
    await expectPgError("23514", (tx) =>
      tx
        .update(s.orders)
        .set({ status: "LABEL_CREATED" as never })
        .where(eq(s.orders.id, order.id)),
    );
    await expectPgError("23514", (tx) =>
      tx
        .insert(s.stores)
        .values({ orgId: a.org.id, clientId: a.client.id, channel: "shopify", name: "no domain" }),
    );
    // Spec 0015 AC-12: capitals, other hosts and look alikes are not a Shopify domain.
    for (const shopDomain of [
      "Upper.myshopify.com",
      "acme.com",
      "-a.myshopify.com",
      "a.myshopify.com.evil.example",
      "a_b.myshopify.com",
      "a.myshopify.com\n",
    ]) {
      await expectPgError("23514", (tx) =>
        tx.insert(s.stores).values({
          orgId: a.org.id,
          clientId: a.client.id,
          channel: "shopify",
          name: "x",
          shopDomain,
        }),
      );
    }
    for (const set of [
      { status: "paused" as const },
      { status: "archived" as const, archivedAt: new Date() },
      { shopDomain: "a.myshopify.com" },
      { archivedAt: new Date() },
    ]) {
      await expectPgError("23514", (tx) =>
        tx.update(s.stores).set(set).where(eq(s.stores.id, a.store.id)),
      );
    }
    for (const set of [
      { status: "archived" as const },
      { archivedAt: new Date() },
      { returnAddress: [] as never },
      { returnAddress: "1 Main St" as never },
    ]) {
      await expectPgError("23514", (tx) =>
        tx.update(s.clients).set(set).where(eq(s.clients.id, a.client.id)),
      );
    }
    await expectPgError("23514", (tx) =>
      tx.insert(s.userScopes).values({ orgId: a.org.id, userId: randomUUID() }),
    );

    const { rows: notTz } = await pg.query(`
      select table_name, column_name from information_schema.columns
      where table_schema = 'public' and data_type like 'timestamp%' and data_type <> 'timestamp with time zone'`);
    expect(notTz).toEqual([]);

    await pg.query("update orders set updated_at = now() - interval '1 day' where id = $1", [
      order.id,
    ]);
    // The trigger overrides even an explicit value.
    const { rows } = await pg.query<{ fresh: boolean }>(
      "update orders set tags = '{x}' where id = $1 returning updated_at > now() - interval '1 minute' as fresh",
      [order.id],
    );
    expect(rows[0]?.fresh).toBe(true);
    const { rows: missing } = await pg.query(`
      select c.table_name from information_schema.columns c
      where c.table_schema = 'public' and c.column_name = 'updated_at'
        and not exists (select 1 from information_schema.triggers t
                        where t.event_object_table = c.table_name and t.trigger_name = c.table_name || '_set_updated_at')`);
    expect(missing).toEqual([]);
  });

  // Spec 0014 AC-4, AC-10, AC-11: the product rules the database holds by itself.
  it("spec 0014: product checks, and one live barcode per client", async () => {
    const product = { orgId: a.org.id, clientId: a.client.id, name: "x" };
    for (const [label, bad] of Object.entries({
      "empty code": { sku: "" },
      "space at the end of a code": { sku: "BAD " },
      "long code": { sku: "x".repeat(256) },
      "empty name": { sku: "BAD", name: "" },
      "long name": { sku: "BAD", name: "x".repeat(201) },
      "one dimension": { sku: "BAD", lengthIn: "1" },
      "two dimensions": { sku: "BAD", lengthIn: "1", widthIn: "1" },
      "unknown flag": { sku: "BAD", handlingFlags: ["sharp" as never] },
      "reorder level below zero": { sku: "BAD", reorderLevel: -1 },
      "safety stock below zero": { sku: "BAD", safetyStock: -1 },
    })) {
      await expectPgError("23514", (tx) => tx.insert(s.skus).values({ ...product, ...bad })).catch(
        (e: unknown) => {
          throw new Error(label, { cause: e });
        },
      );
    }
    const barcode = (over: Partial<typeof s.skuBarcodes.$inferInsert> = {}) => ({
      orgId: a.org.id,
      clientId: a.client.id,
      skuId: a.sku.id,
      barcode: "0123",
      ...over,
    });
    for (const text of ["", " 1", "x".repeat(256)]) {
      await expectPgError("23514", (tx) =>
        tx.insert(s.skuBarcodes).values(barcode({ barcode: text })),
      );
    }
    // A product of another client, and one of this client under another org.
    await expectPgError("23503", (tx) =>
      tx.insert(s.skuBarcodes).values(barcode({ skuId: b.sku.id })),
    );
    await expectPgError("23503", (tx) =>
      tx.insert(s.skuBarcodes).values(barcode({ orgId: b.org.id })),
    );
    await expectPgError("23505", (tx) => tx.insert(s.skuBarcodes).values([barcode(), barcode()]));
    await rollback(async (tx) => {
      // Letter case counts; another client may hold the same one; a removed one is free again.
      await tx
        .insert(s.skuBarcodes)
        .values([
          barcode({ barcode: "ab" }),
          barcode({ barcode: "AB" }),
          barcode({ removedAt: new Date() }),
          barcode(),
          barcode({ orgId: b.org.id, clientId: b.client.id, skuId: b.sku.id }),
        ]);
    });
  });

  it("AC-6: customer details are ciphertext at rest and decrypt back", async () => {
    const { order } = await db.transaction((tx) =>
      createOrderOnce(tx, dp, {
        storeId: a.store.id,
        source: "manual",
        sourceId: manualSourceId(randomUUID()),
        placedAt: new Date(),
        shipTo,
        lines: [{ title: "Tee", quantity: 1 }],
      }),
    );
    // Check only the protected columns (ids and source ids are random and could contain
    // any short digit run), and only plain values long enough not to occur by chance.
    const { rows } = await pg.query<Record<string, string | null>>(
      `select ship_to_name_enc, ship_to_company_enc, ship_to_address1_enc, ship_to_address2_enc,
              ship_to_city_enc, ship_to_region_enc, ship_to_postal_code_enc, ship_to_email_enc,
              ship_to_phone_enc from orders where id = $1`,
      [order.id],
    );
    const stored = Object.values(rows[0] ?? {}).filter((v): v is string => v !== null);
    expect(stored).toHaveLength(7); // every field given in shipTo
    for (const value of stored) expect(value).toMatch(/^v1:k1:[A-Za-z0-9+/]+=*$/);
    for (const plain of [
      "Jane Smith",
      "1 Main St",
      "New York",
      "jane@example.com",
      "212-555-0100",
    ]) {
      for (const value of stored) expect(value).not.toContain(plain);
    }
    expect(decryptShipTo(dp, { orgId: a.org.id, orderId: order.id }, order)).toMatchObject(shipTo);
  });

  it("AC-12: staff can find orders by name word, email, phone, postal code and city", async () => {
    const { order } = await db.transaction((tx) =>
      createOrderOnce(tx, dp, {
        storeId: b.store.id,
        source: "manual",
        sourceId: manualSourceId(randomUUID()),
        placedAt: new Date(),
        shipTo: {
          ...shipTo,
          name: "Zoë Quill-Hart",
          email: "zq@example.com",
          city: "Austin",
          postalCode: "78701-0001",
          phone: "+1 512 555 0199",
        },
        lines: [{ title: "Tee", quantity: 1 }],
      }),
    );
    const org = b.org.id;
    const find = (where: ReturnType<typeof eq>) =>
      db.transaction((tx) =>
        tx
          .select({ id: s.orders.id })
          .from(s.orders)
          .where(and(eq(s.orders.orgId, org), where)),
      );
    const hits = [
      await find(arrayContains(s.orders.shipToNameBidx, [shipToSearch.nameWord(dp, org, "zoe")!])),
      await find(arrayContains(s.orders.shipToNameBidx, [shipToSearch.nameWord(dp, org, "HART")!])),
      await find(eq(s.orders.shipToEmailBidx, shipToSearch.email(dp, org, "ZQ@example.com")!)),
      await find(eq(s.orders.shipToPhoneBidx, shipToSearch.phone(dp, org, "512-555-0199")!)),
      await find(eq(s.orders.shipToPostalCodeBidx, shipToSearch.postalCode(dp, org, "78701")!)),
      await find(eq(s.orders.shipToCityBidx, shipToSearch.city(dp, org, "austin")!)),
    ];
    for (const rows of hits) expect(rows.map((r) => r.id)).toEqual([order.id]);
    // Partial words don't match, and org A's hash of the same email finds nothing in B.
    expect(
      await find(arrayContains(s.orders.shipToNameBidx, [shipToSearch.nameWord(dp, org, "zo")!])),
    ).toEqual([]);
    expect(
      await find(eq(s.orders.shipToEmailBidx, shipToSearch.email(dp, a.org.id, "zq@example.com")!)),
    ).toEqual([]);
  });

  it("AC-7: 50 concurrent manual orders get 50 distinct gap free numbers, even without a counter row", async () => {
    const t = await makeTenant("c"); // no seed: the counter row doesn't exist yet
    const results = await Promise.all(
      Array.from({ length: 50 }, () =>
        db.transaction((tx) =>
          createOrderOnce(tx, dp, {
            storeId: t.store.id,
            source: "manual",
            sourceId: manualSourceId(randomUUID()),
            placedAt: new Date(),
            shipTo,
            lines: [{ title: "Tee", quantity: 1 }],
          }),
        ),
      ),
    );
    const numbers = results.map((r) => r.order.number).sort();
    expect(numbers).toEqual(
      Array.from({ length: 50 }, (_, i) => `PS-${String(i + 1).padStart(6, "0")}`),
    );
    // A rolled back allocation gives its number back.
    await rollback((tx) => nextOrderNumber(tx, t.org.id));
    expect(await db.transaction((tx) => nextOrderNumber(tx, t.org.id))).toBe("PS-000051");
    // Shopify keeps the store's own name.
    const [shop] = await db.transaction((tx) =>
      tx
        .insert(s.stores)
        .values({
          orgId: t.org.id,
          clientId: t.client.id,
          channel: "shopify",
          shopDomain: `${randomUUID()}.myshopify.com`,
          name: "Shop",
        })
        .returning(),
    );
    const { order } = await db.transaction((tx) =>
      createOrderOnce(tx, dp, {
        storeId: shop!.id,
        source: "shopify",
        sourceId: "gid-1",
        number: "#1001",
        placedAt: new Date(),
        shipTo,
        lines: [{ title: "Tee", quantity: 1, sourceLineId: "li-1" }],
      }),
    );
    expect(order.number).toBe("#1001");
  }, 30_000);

  it("AC-8: seeding twice creates one org, warehouse, settings and counter, and never resets the counter", async () => {
    const slug = `seed-${randomUUID().slice(0, 8)}`;
    const { orgId } = await runSeed(url, { orgSlug: slug });
    expect(await db.transaction((tx) => nextOrderNumber(tx, orgId))).toBe("PS-000001");
    await db.transaction((tx) =>
      tx.update(s.orgSettings).set({ value: true }).where(eq(s.orgSettings.orgId, orgId)),
    );
    const again = await runSeed(url, { orgSlug: slug });
    expect(again.orgId).toBe(orgId);
    const counts = await pg.query(
      `select (select count(*) from organizations where slug = $2)::int as orgs,
              (select count(*) from warehouses where org_id = $1)::int as whs,
              (select count(*) from org_settings where org_id = $1)::int as settings,
              (select value from org_counters where org_id = $1 and name = 'order_number')::int as counter,
              (select value::text from org_settings where org_id = $1 and key = 'live_bulk_labels_enabled') as bulk,
              (select name from warehouses where org_id = $1 and is_default) as wh_name`,
      [orgId, slug],
    );
    expect(counts.rows[0]).toEqual({
      orgs: 1,
      whs: 1,
      settings: 1,
      counter: 1,
      bulk: "true",
      wh_name: "Pack and Ship",
    });
  });

  it("AC-11: re-importing the same CSV rows or retrying a manual create creates each order once", async () => {
    const t = await makeTenant("d");
    const file = [
      { orderId: "1001", content: { order_id: "1001", sku: "TEE", qty: "1" } },
      { orderId: null, content: { sku: "MUG", qty: "2", name: "Jane" } },
    ];
    const importFile = () =>
      Promise.all(
        file.map((row) =>
          db.transaction((tx) =>
            createOrderOnce(tx, dp, {
              storeId: t.store.id,
              source: "csv",
              sourceId: csvSourceId(t.store.id, row),
              placedAt: new Date(),
              shipTo,
              lines: [{ title: row.content.sku, quantity: Number(row.content.qty) }],
            }),
          ),
        ),
      );
    const first = await importFile();
    const second = await importFile();
    expect(first.map((r) => r.created)).toEqual([true, true]);
    expect(second.map((r) => r.created)).toEqual([false, false]);
    expect(second.map((r) => r.order.id)).toEqual(first.map((r) => r.order.id));
    // Same content with reordered or padded columns is the same row.
    expect(csvSourceId(t.store.id, { content: { qty: " 2", name: "Jane", sku: "MUG " } })).toBe(
      csvSourceId(t.store.id, file[1]!),
    );

    const key = randomUUID();
    const manual = () =>
      db.transaction((tx) =>
        createOrderOnce(tx, dp, {
          storeId: t.store.id,
          source: "manual",
          sourceId: manualSourceId(key),
          placedAt: new Date(),
          shipTo,
          lines: [{ title: "Tee", quantity: 1 }],
        }),
      );
    const [m1, m2] = await Promise.all([manual(), manual()]);
    expect([m1.created, m2.created].sort()).toEqual([false, true]);
    expect(m1.order.id).toBe(m2.order.id);

    const { rows } = await pg.query<{ n: number; counter: number }>(
      `select (select count(*) from orders where store_id = $1)::int as n,
              (select value from org_counters where org_id = $2 and name = 'order_number')::int as counter`,
      [t.store.id, t.org.id],
    );
    expect(rows[0]).toEqual({ n: 3, counter: 3 });
  });

  it("AC-10: platform tables keep their guarantees", async () => {
    const eventId = randomUUID();
    await db.transaction((tx) =>
      tx.insert(s.outbox).values({ id: eventId, orgId: a.org.id, type: "test.event", payload: {} }),
    );
    await expectPgError("23505", (tx) =>
      tx.insert(s.outbox).values({ id: eventId, orgId: a.org.id, type: "test.event", payload: {} }),
    );
    // An event of org A can't name org B's client, or a client that doesn't exist.
    await expectPgError("23503", (tx) =>
      tx
        .insert(s.outbox)
        .values({ orgId: a.org.id, clientId: b.client.id, type: "test.event", payload: {} }),
    );
    await expectPgError("23503", (tx) =>
      tx
        .insert(s.outbox)
        .values({ orgId: a.org.id, clientId: randomUUID(), type: "test.event", payload: {} }),
    );
    await db.transaction((tx) =>
      tx
        .insert(s.outbox)
        .values({ orgId: a.org.id, clientId: a.client.id, type: "test.event", payload: {} }),
    );
    await db.transaction((tx) =>
      tx.insert(s.processedEvents).values({ orgId: a.org.id, consumer: "c", eventId }),
    );
    await expectPgError("23505", (tx) =>
      tx.insert(s.processedEvents).values({ orgId: a.org.id, consumer: "c", eventId }),
    );
    const key = {
      orgId: a.org.id,
      command: "order.create",
      key: "k1",
      requestHash: "h",
      expiresAt: new Date(Date.now() + 86_400_000),
    };
    await db.transaction((tx) => tx.insert(s.idempotencyKeys).values(key));
    await expectPgError("23505", (tx) => tx.insert(s.idempotencyKeys).values(key));
    // Only 'in_progress' and 'completed'.
    await expectPgError("23514", (tx) =>
      tx.insert(s.idempotencyKeys).values({ ...key, key: "k2", status: "failed" as never }),
    );
  });
});
