import { randomUUID } from "node:crypto";
import type { Role } from "@pns/domain";
import { importOrderInputSchema, type ImportOrderInput } from "@pns/shared";
import { asc, eq, sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  channelAddressHash,
  applyOrderCommand,
  createDataProtection,
  csvSourceId,
  Database,
  decryptShipTo,
  importOrder,
  manualSourceId,
  MigratorDatabase,
  nextOrderNumber,
  readOrderForStock,
  resolveScope,
  schema as s,
  settleOrderStock,
  type TenantScope,
  type Tx,
  withBootstrapScope,
  writeOrderFact,
} from "../index";
import { createOrderOnce } from "./create";
import {
  createTestDatabase,
  createTestOrder,
  ensureTestStockLocation,
  testBaseUrl,
  testKey,
} from "../testing";

// Integration (spec 0013): imports, the writer, the history and its guard, all as
// `pns_app` under real scopes. Skipped locally without a database URL, never in CI.
const baseUrl = testBaseUrl();
const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
const recheck = { type: "recheck", cause: "client_change" } as const;
type Input = Parameters<typeof applyOrderCommand>[1];
/** The words a command cannot go without (spec 0018 AC-12). */
const words = (command: Input["command"]) =>
  command.type === "cancel" || (command.type === "hold" && command.reason === "other")
    ? { note: { body: "Test reason" } }
    : {};

const shipTo = {
  name: "Jane Smith",
  address1: "1 Main St",
  city: "Austin",
  region: "texas",
  postalCode: "787010001",
};

/** The Postgres error behind a drizzle error, if any. */
async function pgFailure(p: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as Error & { code?: string; cause?: { code?: string; message: string } };
    return err.cause?.code ? err.cause : err;
  }
  throw new Error("expected a failure");
}

describe.skipIf(!baseUrl && !process.env.CI)("order lifecycle", () => {
  let tdb: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: MigratorDatabase;
  let app: Database;

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 4, applicationName: "t" });
    app = new Database({ connectionString: tdb.appUrl, poolMax: 6, applicationName: "t" });
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  type ClientFields = Partial<Pick<typeof s.clients.$inferInsert, "status" | "shippingOnly">>;

  /** A new org with one client, its manual store, a Shopify store, one SKU and a staff user. */
  async function makeTenant(client: ClientFields = {}) {
    return owner.transaction(async (tx) => {
      const [org] = await tx
        .insert(s.organizations)
        .values({ slug: `o-${randomUUID()}`, name: "O" })
        .returning();
      const orgId = org!.id;
      const [wh] = await tx
        .insert(s.warehouses)
        .values({ orgId, code: "W1", name: "W1" })
        .returning();
      await ensureTestStockLocation(tx, wh!);
      const [user] = await tx
        .insert(s.users)
        .values({ orgId, email: `${randomUUID()}@a.test`, name: "U", role: "admin" })
        .returning();
      const add = await addClient(tx, orgId, wh!.id, "C1", client);
      const scope: TenantScope = { orgId, clientIds: [add.clientId], userId: user!.id };
      return { orgId, warehouseId: wh!.id, userId: user!.id, scope, ...add };
    });
  }

  async function addClient(
    tx: Tx,
    orgId: string,
    warehouseId: string,
    code: string,
    fields: ClientFields = {},
  ) {
    const [c] = await tx
      .insert(s.clients)
      .values({
        orgId,
        warehouseId,
        code,
        name: code,
        status: "active",
        shippingOnly: true,
        ...fields,
      })
      .returning();
    const clientId = c!.id;
    const [manual, shop] = await tx
      .insert(s.stores)
      .values([
        { orgId, clientId, channel: "manual", name: "Manual and CSV" },
        {
          orgId,
          clientId,
          channel: "shopify",
          name: "Shop",
          shopDomain: `${randomUUID()}.myshopify.com`,
        },
      ])
      .returning();
    const [sku] = await tx
      .insert(s.skus)
      .values({ orgId, clientId, sku: "TEE", name: "Tee" })
      .returning();
    return { clientId, storeId: manual!.id, shopId: shop!.id, skuId: sku!.id };
  }

  type Tenant = Awaited<ReturnType<typeof makeTenant>>;

  /** A manual order that passes every gate of an active, shipping only client. */
  const manual = (t: Tenant, over: Partial<ImportOrderInput> = {}): ImportOrderInput => ({
    storeId: t.storeId,
    source: "manual",
    sourceId: manualSourceId(randomUUID()),
    placedAt: new Date("2026-12-01T10:00:00Z"),
    shipTo,
    lines: [{ title: "Tee", quantity: 1, skuId: t.skuId }],
    ...over,
  });
  /** The same from the client's Shopify store, paid. */
  const channel = (t: Tenant, over: Partial<ImportOrderInput> = {}): ImportOrderInput =>
    manual(t, {
      storeId: t.shopId,
      source: "shopify",
      sourceId: `gid-${randomUUID()}`,
      number: "#1001",
      channelPaid: true,
      ...over,
    });

  const run = (t: Tenant, input: ImportOrderInput) =>
    app.withScope(t.scope, (tx) => importOrder(tx, dp, input));

  /** Everything the import wrote for a tenant, read as the owner. */
  const written = (t: Tenant) =>
    owner.transaction(async (tx) => ({
      orders: await tx.select().from(s.orders).where(eq(s.orders.orgId, t.orgId)),
      events: await tx
        .select()
        .from(s.orderEvents)
        .where(eq(s.orderEvents.orgId, t.orgId))
        .orderBy(asc(s.orderEvents.orderId), asc(s.orderEvents.orderVersion)),
      notes: await tx.select().from(s.orderNotes).where(eq(s.orderNotes.orgId, t.orgId)),
      audit: await tx.select().from(s.auditLog).where(eq(s.auditLog.orgId, t.orgId)),
      outbox: await tx.select().from(s.outbox).where(eq(s.outbox.orgId, t.orgId)),
      counter: (
        await tx
          .select({ value: s.orgCounters.value })
          .from(s.orgCounters)
          .where(eq(s.orgCounters.orgId, t.orgId))
      )[0]?.value,
    }));
  const nothing = { orders: [], events: [], notes: [], audit: [], outbox: [], counter: undefined };

  /** `archived_at` goes with the status `archived`, as the app will write it (spec 0015). */
  const archivedAt = (status: string | undefined) => ({
    archivedAt: status === "archived" ? new Date() : null,
  });
  /** The input a person sends: a release names the version they see now. */
  async function withVersion(orderId: string, command: Input["command"]): Promise<Input> {
    if (command.type !== "release") return { orderId, command, ...words(command) };
    const [row] = await owner.transaction((tx) =>
      tx.select({ version: s.orders.orderVersion }).from(s.orders).where(eq(s.orders.id, orderId)),
    );
    return { orderId, command, expectedVersion: row!.version };
  }

  const setClient = (t: Tenant, fields: ClientFields) =>
    owner.transaction((tx) =>
      tx
        .update(s.clients)
        .set({ ...fields, ...archivedAt(fields.status) })
        .where(eq(s.clients.id, t.clientId)),
    );

  it("spec 0022 AC-5: crossing the area line gives the stock back, and asks for it again", async () => {
    const t = await makeTenant({ shippingOnly: false });
    const { id } = await owner.transaction((tx) =>
      createTestOrder(tx, dp, { storeId: t.storeId, status: "READY_TO_SHIP" }),
    );
    const moveTo = (shipToCountry: string) =>
      app.withScope(t.scope, (tx) =>
        writeOrderFact(
          tx,
          id,
          async () => {
            await tx.update(s.orders).set({ shipToCountry }).where(eq(s.orders.id, id));
          },
          { cause: "edited" },
        ),
      );
    const settle = () => app.withScope(t.scope, (tx) => settleOrderStock(tx, id));
    const holds = () =>
      owner.transaction((tx) =>
        tx
          .select({ status: s.reservations.status })
          .from(s.reservations)
          .where(eq(s.reservations.orderId, id))
          .orderBy(asc(s.reservations.createdAt)),
      );
    expect(await holds()).toEqual([{ status: "active" }]);
    // A write that stays inside the area resets nothing: the order keeps its stock.
    expect((await moveTo("US")).order).toMatchObject({
      status: "READY_TO_SHIP",
      stockState: "reserved",
    });

    expect((await moveTo("CA")).order).toMatchObject({
      status: "NEW",
      stockState: "pending",
      readinessBlockers: ["outside_area", "stock_pending"],
    });
    expect((await settle()).outcome).toBe("released");
    expect(await holds()).toEqual([{ status: "released" }]);
    // From one country outside to another it waits as before, and takes no stock.
    expect((await moveTo("MX")).order).toMatchObject({
      status: "NEW",
      readinessBlockers: ["outside_area", "stock_pending"],
    });
    await settle();
    expect(await holds()).toEqual([{ status: "released" }]);

    expect((await moveTo("US")).order).toMatchObject({
      status: "NEW",
      stockState: "pending",
      readinessBlockers: ["stock_pending"],
    });
    expect((await settle()).outcome).toBe("reserved");
    expect(await holds()).toEqual([{ status: "released" }, { status: "active" }]);
  });

  describe("importOrder", () => {
    it("AC-13, AC-15, AC-20: a complete order for a shipping only client goes New, then Ready", async () => {
      const t = await makeTenant();
      const { order, created } = await run(t, manual(t));
      expect(created).toBe(true);
      expect(order).toMatchObject({
        orgId: t.orgId,
        clientId: t.clientId,
        warehouseId: t.warehouseId,
        status: "READY_TO_SHIP",
        orderVersion: 2,
        number: "PS-000001",
        addressProblems: [],
        readinessBlockers: [],
        stockState: "pending",
      });
      // Stored as normalized, encrypted.
      expect(decryptShipTo(dp, { orgId: t.orgId, orderId: order.id }, order)).toMatchObject({
        region: "TX",
        postalCode: "78701-0001",
        country: "US",
      });
      const w = await written(t);
      const actor = { actorKind: "user", actorUserId: t.userId };
      expect(w.events).toMatchObject([
        { orderVersion: 1, command: "import", cause: null, fromStatus: null, toStatus: "NEW" },
        {
          orderVersion: 2,
          command: "recheck",
          cause: "imported",
          fromStatus: "NEW",
          toStatus: "READY_TO_SHIP",
        },
      ]);
      for (const event of w.events) expect(event).toMatchObject({ ...actor, blockers: [] });
      expect(w.audit).toHaveLength(1);
      expect(w.audit[0]).toMatchObject({
        action: "order.imported",
        targetType: "order",
        targetId: order.id,
        clientId: t.clientId,
        details: { source: "manual" },
        ...actor,
      });
      expect(w.outbox).toHaveLength(1);
      expect(w.outbox[0]).toMatchObject({
        type: "order.imported",
        clientId: t.clientId,
        payload: { orderId: order.id, storeId: t.storeId, source: "manual" },
      });
    });

    it("AC-16: a stock control client's order waits in New for a stock answer", async () => {
      const t = await makeTenant({ shippingOnly: false });
      const { order } = await run(t, manual(t));
      expect(order).toMatchObject({
        status: "NEW",
        orderVersion: 1,
        readinessBlockers: ["stock_pending"],
      });
      expect((await written(t)).events).toMatchObject([
        { command: "import", toStatus: "NEW", blockers: ["stock_pending"] },
      ]);
    });

    it("AC-3: an unpaid channel order waits, a CSV order never needs a payment", async () => {
      const t = await makeTenant();
      const unpaid = await run(t, channel(t, { channelPaid: false }));
      expect(unpaid.order).toMatchObject({ status: "NEW", readinessBlockers: ["unpaid"] });
      expect((await run(t, channel(t))).order.status).toBe("READY_TO_SHIP");
      const csv = await run(t, manual(t, { source: "csv", sourceId: "csv:1" }));
      expect(csv.order).toMatchObject({ status: "READY_TO_SHIP", number: "PS-000001" });
    });

    it("AC-9, AC-13: two channel orders may share a number, in one org and one store", async () => {
      const t = await makeTenant();
      const [a, b] = [await run(t, channel(t)), await run(t, channel(t))];
      expect([a.order.number, b.order.number]).toEqual(["#1001", "#1001"]);
      expect(a.order.id).not.toBe(b.order.id);
      expect((await written(t)).counter).toBeUndefined(); // took none of our numbers
    });

    it("AC-14 (f): an incomplete, foreign or unmatched order is kept in New with its reasons", async () => {
      const t = await makeTenant();
      const incomplete = await run(t, manual(t, { shipTo: { name: "Jane" } }));
      expect(incomplete.order).toMatchObject({
        status: "NEW",
        readinessBlockers: ["address_incomplete"],
        addressProblems: [
          "address1_missing",
          "city_missing",
          "region_missing",
          "postal_code_missing",
        ],
      });
      const abroad = await run(t, manual(t, { shipTo: { ...shipTo, country: "ca" } }));
      expect(abroad.order).toMatchObject({
        status: "NEW",
        shipToCountry: "CA",
        readinessBlockers: ["outside_area"],
        addressProblems: [],
      });
      const unmatched = await run(t, manual(t, { lines: [{ title: "?", quantity: 1 }] }));
      expect(unmatched.order).toMatchObject({
        status: "NEW",
        readinessBlockers: ["sku_unmapped"],
      });
      await owner.transaction((tx) =>
        tx
          .update(s.skus)
          .set({ status: "archived", archivedAt: new Date() })
          .where(eq(s.skus.id, t.skuId)),
      );
      expect((await run(t, manual(t))).order.readinessBlockers).toEqual(["sku_unmapped"]);
    });

    it.each(["manual", "csv", "shopify"] as const)(
      "spec 0022 AC-4: a %s order for Canada is kept, waits in New and asks for no stock",
      async (source) => {
        const t = await makeTenant({ shippingOnly: false });
        const abroad = {
          shipTo: { ...shipTo, region: "ON", postalCode: "K1A 0B1", country: "CA" },
        };
        const input = source === "shopify" ? channel(t, abroad) : manual(t, { ...abroad, source });
        const { order, created } = await run(t, input);
        expect(created).toBe(true);
        expect(order).toMatchObject({
          status: "NEW",
          readinessBlockers: ["outside_area", "stock_pending"],
          addressProblems: [],
        });
        const asked = await app.withScope(t.scope, async (tx) => {
          await settleOrderStock(tx, order.id);
          return (await readOrderForStock(tx, order.id))?.stockWanted;
        });
        expect(asked).toBe(false);
        const rows = await owner.transaction((tx) =>
          tx.select().from(s.reservations).where(eq(s.reservations.orderId, order.id)),
        );
        expect(rows).toEqual([]);
        expect((await written(t)).orders[0]!.status).toBe("NEW");
      },
    );

    it("spec 0022 AC-3: Puerto Rico sent as the country is an address in our area", async () => {
      const t = await makeTenant();
      const { order } = await run(
        t,
        manual(t, { shipTo: { ...shipTo, region: undefined, postalCode: "00901", country: "PR" } }),
      );
      expect(order).toMatchObject({ status: "READY_TO_SHIP", shipToCountry: "US" });
      expect(decryptShipTo(dp, { orgId: t.orgId, orderId: order.id }, order).region).toBe("PR");
    });

    it("spec 0022: the area is the country of the order's own warehouse", async () => {
      const t = await makeTenant();
      await owner.transaction((tx) =>
        tx.update(s.warehouses).set({ country: "CA" }).where(eq(s.warehouses.id, t.warehouseId)),
      );
      expect((await run(t, manual(t))).order.readinessBlockers).toEqual(["outside_area"]);
    });

    it("spec 0022: a line keeps the variant of its store", async () => {
      const t = await makeTenant();
      const line = { title: "Tee", quantity: 1 };
      const { order } = await run(
        t,
        channel(t, { lines: [{ ...line, externalVariantId: "4501" }, line] }),
      );
      const rows = await owner.transaction((tx) =>
        tx
          .select({ variant: s.orderLines.externalVariantId })
          .from(s.orderLines)
          .where(eq(s.orderLines.orderId, order.id))
          .orderBy(asc(s.orderLines.lineNo)),
      );
      expect(rows).toEqual([{ variant: "4501" }, { variant: null }]);
    });

    it("spec 0022 AC-16: a hold in the store keeps the order in New, and stops nothing else", async () => {
      const t = await makeTenant();
      const { order } = await run(t, channel(t, { channelHold: true }));
      expect(order).toMatchObject({
        status: "NEW",
        channelHold: true,
        readinessBlockers: ["channel_hold"],
      });
      const { event, order: after } = await app.withScope(t.scope, (tx) =>
        writeOrderFact(
          tx,
          order.id,
          async () => {
            await tx.update(s.orders).set({ channelHold: false }).where(eq(s.orders.id, order.id));
          },
          { cause: "edited" },
        ),
      );
      expect([event?.toStatus, after.readinessBlockers]).toEqual(["READY_TO_SHIP", []]);
    });

    it("spec 0022: the address a channel sent is kept as a keyed hash, a direct one's is not", async () => {
      const t = await makeTenant();
      const hashOf = async (input: ImportOrderInput) =>
        (await run(t, input)).order.channelAddressHash;
      expect(await hashOf(manual(t))).toBeNull();
      expect(await hashOf(manual(t, { source: "csv", sourceId: "csv:hash" }))).toBeNull();
      const hash = await hashOf(channel(t));
      // The next sync hashes what the store sends, as it sends it.
      expect(hash).toBe(channelAddressHash(dp, t.orgId, shipTo));
      expect(hash).toMatch(/^v1:[\w-]{43}$/);
      const same = { ...shipTo, region: " TX", postalCode: "78701-0001", country: "USA" };
      expect(await hashOf(channel(t, { shipTo: same }))).toBe(hash);
      // The customer's email is no part of the address.
      expect(await hashOf(channel(t, { shipTo: { ...shipTo, email: "a@b.test" } }))).toBe(hash);
      expect(await hashOf(channel(t, { shipTo: { ...shipTo, email: "" } }))).toBe(hash);
      for (const other of [
        { ...shipTo, address1: "2 Main St" },
        { ...shipTo, address2: "Apt 1" },
        { ...shipTo, company: shipTo.name, name: "" },
        { ...shipTo, phone: "5125550100" },
        { ...shipTo, country: "CA" },
        {},
      ]) {
        expect(await hashOf(channel(t, { shipTo: other }))).not.toBe(hash);
      }
      // Another org with the same address, or another key, gives another hash.
      expect(channelAddressHash(dp, randomUUID(), shipTo)).not.toBe(hash);
    });

    it.each(["onboarding", "paused"] as const)(
      "AC-4, AC-14 (f): an order for a client that is %s is accepted and waits in New",
      async (status) => {
        const t = await makeTenant({ status });
        expect((await run(t, manual(t))).order).toMatchObject({
          status: "NEW",
          readinessBlockers: ["client_inactive"],
        });
      },
    );

    it("AC-13: the same order 5 times in a row and 5 times at once is one order", async () => {
      const t = await makeTenant();
      const first = manual(t);
      const inARow = [];
      for (let i = 0; i < 5; i++) inARow.push(await run(t, first));
      expect(inARow.map((r) => r.created)).toEqual([true, false, false, false, false]);

      const second = manual(t);
      const atOnce = await Promise.all(Array.from({ length: 5 }, () => run(t, second)));
      expect(atOnce.filter((r) => r.created)).toHaveLength(1);
      expect(new Set(atOnce.map((r) => r.order.id)).size).toBe(1);

      const w = await written(t);
      expect(w.orders).toHaveLength(2);
      expect(w.events.filter((e) => e.command === "import")).toHaveLength(2);
      expect(w.events).toHaveLength(4);
      expect(w.audit).toHaveLength(2);
      expect(w.outbox).toHaveLength(2);
      expect(w.counter).toBe(2);
    });

    it("AC-13: a store id in either letter case is the same store", async () => {
      const t = await makeTenant();
      const capitals = t.storeId.toUpperCase();
      for (let round = 0; round < 3; round++) {
        const input = manual(t);
        const results = await Promise.all(
          Array.from({ length: 6 }, (_, i) =>
            run(t, i % 2 ? input : { ...input, storeId: capitals }),
          ),
        );
        expect(results.filter((r) => r.created)).toHaveLength(1);
        expect(new Set(results.map((r) => r.order.id)).size).toBe(1);
      }
      // The same for the function fixtures use, which has no schema in front of it.
      const direct = {
        storeId: t.storeId,
        source: "manual" as const,
        sourceId: manualSourceId(randomUUID()),
        placedAt: new Date(),
        shipTo,
        lines: [{ title: "Tee", quantity: 1 }],
      };
      const made = await Promise.all(
        Array.from({ length: 4 }, (_, i) =>
          owner.transaction((tx) =>
            createOrderOnce(tx, dp, i % 2 ? direct : { ...direct, storeId: capitals }),
          ),
        ),
      );
      expect(made.filter((r) => r.created)).toHaveLength(1);

      const row = { content: { sku: "TEE" } };
      expect(csvSourceId(capitals, row)).toBe(csvSourceId(t.storeId, row));
      const sku = { title: "Tee", quantity: 1, skuId: t.skuId.toUpperCase() };
      expect((await run(t, manual(t, { lines: [sku] }))).order.status).toBe("READY_TO_SHIP");
    });

    it("AC-13: a repeat is answered before any refusal", async () => {
      const t = await makeTenant();
      const input = channel(t);
      const { order } = await run(t, input);
      await owner.transaction(async (tx) => {
        await tx.update(s.stores).set({ status: "paused" }).where(eq(s.stores.id, t.shopId));
        await tx
          .update(s.clients)
          .set({ status: "archived", archivedAt: new Date() })
          .where(eq(s.clients.id, t.clientId));
      });
      expect(await run(t, input)).toMatchObject({ created: false, order: { id: order.id } });
    });

    it("AC-14 (a): refuses a store or client that may not take the order", async () => {
      const t = await makeTenant();
      const other = await makeTenant();
      const refused = (input: ImportOrderInput, code: string) =>
        expect(run(t, input)).rejects.toMatchObject({ name: "ImportRefusedError", code });
      await refused(manual(t, { storeId: randomUUID() }), "STORE_NOT_FOUND");
      await refused(manual(t, { storeId: other.storeId }), "STORE_NOT_FOUND");
      await refused(manual(t, { storeId: t.shopId }), "SOURCE_STORE_MISMATCH");
      await refused(
        manual(t, { storeId: t.shopId, source: "csv", sourceId: "csv:1" }),
        "SOURCE_STORE_MISMATCH",
      );
      await refused(channel(t, { storeId: t.storeId }), "SOURCE_STORE_MISMATCH");
      for (const status of ["paused", "disconnected", "archived"] as const) {
        await owner.transaction((tx) =>
          tx
            .update(s.stores)
            .set({ status, ...archivedAt(status) })
            .where(eq(s.stores.id, t.shopId)),
        );
        await refused(channel(t), "STORE_NOT_ACTIVE");
      }
      await setClient(t, { status: "archived" });
      await refused(manual(t), "CLIENT_ARCHIVED");
      expect(await written(t)).toEqual(nothing);
    });

    it("AC-14 (b): a refusal leaves nothing even when the caller carries on, and may be sent again", async () => {
      const t = await makeTenant();
      const input = channel(t);
      await owner.transaction((tx) =>
        tx.update(s.stores).set({ status: "paused" }).where(eq(s.stores.id, t.shopId)),
      );
      const kept = await app.withScope(t.scope, async (tx) => {
        await expect(importOrder(tx, dp, input)).rejects.toMatchObject({
          code: "STORE_NOT_ACTIVE",
        });
        return importOrder(tx, dp, manual(t));
      });
      expect(kept.order.number).toBe("PS-000001");
      expect((await written(t)).orders.map((o) => o.id)).toEqual([kept.order.id]);

      await owner.transaction((tx) =>
        tx.update(s.stores).set({ status: "active" }).where(eq(s.stores.id, t.shopId)),
      );
      expect((await run(t, input)).created).toBe(true);
    });

    it("AC-14 (e): bad input names fields, never values, and stores nothing", async () => {
      const t = await makeTenant();
      const other = await makeTenant();
      const sibling = await owner.transaction((tx) => addClient(tx, t.orgId, t.warehouseId, "C2"));
      const line = { title: "Tee", quantity: 1 };
      const all: Tenant = { ...t, scope: { ...t.scope, clientIds: "all" } };
      const cases: [ImportOrderInput, string[]][] = [
        [manual(t, { shipTo: { ...shipTo, country: "Canada" } }), ["shipTo.country"]],
        [manual(t, { shipTo: { ...shipTo, country: "  " } }), ["shipTo.country"]],
        [manual(t, { number: "PS-SECRET" }), ["number"]],
        [channel(t, { number: undefined }), ["number"]],
        [manual(t, { lines: [] }), ["lines"]],
        [manual(t, { lines: [{ title: "Tee", quantity: 0 }] }), ["lines.0.quantity"]],
        [manual(t, { sourceId: "x".repeat(201) }), ["sourceId"]],
        [manual(t, { lines: [line, { ...line, skuId: randomUUID() }] }), ["lines.1.skuId"]],
        [manual(t, { lines: [{ ...line, skuId: other.skuId }] }), ["lines.0.skuId"]],
        // Readable in this scope, but another client's.
        [manual(t, { lines: [{ ...line, skuId: sibling.skuId }] }), ["lines.0.skuId"]],
        [
          channel(t, {
            lines: [
              { ...line, sourceLineId: "li-secret" },
              { ...line, sourceLineId: "li-secret" },
            ],
          }),
          ["lines.1.sourceLineId"],
        ],
      ];
      for (const [input, fields] of cases) {
        const err = (await run(all, input).catch((e: unknown) => e)) as Error;
        expect(err, fields[0]).toMatchObject({
          name: "ImportInputError",
          code: "ORDER_INPUT_INVALID",
          fields,
        });
        expect(err.message).not.toMatch(/Canada|SECRET|li-secret/);
      }
      expect(await written(t)).toEqual(nothing);
    });

    describe("AC-14 (e): what the columns cannot hold is bad input, not a database error", () => {
      const line = { title: "Tee", quantity: 1 };
      type Over = Partial<ImportOrderInput>;
      const texts: [field: string, max: number, set: (value: string) => Over][] = [
        ["sourceId", 200, (v) => ({ sourceId: v })],
        ["number", 200, (v) => ({ number: v })],
        ["channelPaymentStatus", 200, (v) => ({ channelPaymentStatus: v })],
        ["servicePromise", 500, (v) => ({ servicePromise: v })],
        ["tags.0", 500, (v) => ({ tags: [v] })],
        ["lines.0.title", 2_000, (v) => ({ lines: [{ ...line, title: v }] })],
        ["lines.0.externalSku", 500, (v) => ({ lines: [{ ...line, externalSku: v }] })],
        ["lines.0.sourceLineId", 500, (v) => ({ lines: [{ ...line, sourceLineId: v }] })],
        ...(
          [
            "name",
            "company",
            "address1",
            "address2",
            "city",
            "region",
            "postalCode",
            "email",
            "phone",
          ] as const
        ).map((field): (typeof texts)[number] => [
          `shipTo.${field}`,
          1_000,
          (v) => ({ shipTo: { ...shipTo, [field]: v } }),
        ]),
      ];

      it("U+0000 and one character too many, in every text; the longest text is stored", async () => {
        const t = await makeTenant();
        const refused = (over: Over, field: string) =>
          expect(run(t, channel(t, over)), field).rejects.toMatchObject({
            code: "ORDER_INPUT_INVALID",
            fields: [field],
          });
        for (const [field, max, set] of texts) {
          await refused(set("a\u0000b"), field);
          await refused(set("x".repeat(max + 1)), field);
        }
        await refused({ shipTo: { ...shipTo, country: "U\u0000" } }, "shipTo.country");
        await refused({ tags: Array.from({ length: 1_001 }, () => "x") }, "tags");
        expect(await written(t)).toEqual(nothing);

        // Random text of 3 bytes a letter, so no index can shrink it below its limit.
        const longest = (max: number) =>
          Array.from({ length: max }, () =>
            String.fromCharCode(0x4e00 + Math.floor(Math.random() * 20_000)),
          ).join("");
        for (const [field, max, set] of texts) {
          expect((await run(t, channel(t, set(longest(max))))).created, field).toBe(true);
        }
        expect((await run(t, channel(t, { tags: Array(1_000).fill("x") }))).created).toBe(true);
      });

      it("a date outside 2000 to 2100", async () => {
        const t = await makeTenant();
        for (const placedAt of [
          new Date(-8e15),
          new Date(8e15),
          new Date(NaN),
          new Date("1999-12-31T23:59:59Z"),
          new Date("2100-01-01T00:00:01Z"),
        ]) {
          await expect(run(t, manual(t, { placedAt }))).rejects.toMatchObject({
            fields: ["placedAt"],
          });
        }
        for (const placedAt of [new Date("2000-01-01Z"), new Date("2100-01-01Z")]) {
          expect((await run(t, manual(t, { placedAt }))).order.placedAt).toEqual(placedAt);
        }
      });

      it("an input that is no object names itself", async () => {
        const t = await makeTenant();
        await expect(run(t, null as never)).rejects.toMatchObject({ fields: ["input"] });
      });
    });

    it("the input defaults country to US and paid to false", () => {
      const parsed = importOrderInputSchema.parse({
        ...channel({ shopId: randomUUID(), storeId: randomUUID() } as Tenant),
        lines: [{ title: "Tee", quantity: 1 }],
        channelPaid: undefined,
      });
      expect(parsed).toMatchObject({ channelPaid: false, shipTo: { country: "US" }, tags: [] });
    });
  });

  // AC-14 (c), (d): the proof of the lock design. A failure here is a finding against the
  // spec ("An import against a change to its client or store"), never a flaky test.
  describe("an import against a command on its client or store", () => {
    /** The other side as spec 0015 writes it: lock the row FOR UPDATE, change it, commit. */
    async function against(
      t: Tenant,
      input: ImportOrderInput,
      command: (c: Client) => Promise<unknown>,
      importing: () => Promise<unknown> = () => run(t, input),
    ) {
      const c = new Client({ connectionString: tdb.appUrl });
      await c.connect();
      try {
        await c.query("begin");
        await c.query(
          `select set_config('app.org_id', $1, true), set_config('app.client_ids', '*', true),
                  set_config('app.user_id', $2, true)`,
          [t.orgId, t.userId],
        );
        await command(c);
        const { rows } = await c.query<{ pid: number }>("select pg_backend_pid() as pid");
        let settled = false;
        const outcome = importing()
          .catch((e: unknown) => e as Error & { code?: string })
          .finally(() => (settled = true));
        // The import is past its first read and waits for this very transaction.
        await vi.waitFor(
          async () => {
            const blocked = await owner.transaction((tx) =>
              tx.execute<{ n: number }>(
                sql`select count(*)::int as n from pg_stat_activity
                     where datname = current_database()
                       and ${rows[0]!.pid}::int = any(pg_blocking_pids(pid))`,
              ),
            );
            expect(blocked.rows[0]?.n).toBe(1);
          },
          { timeout: 5_000, interval: 20 },
        );
        expect(settled).toBe(false);
        await c.query("commit");
        return await outcome;
      } finally {
        await c.end();
      }
    }
    const lockClient = (c: Client, t: Tenant) =>
      c.query("select id from clients where id = $1 for update", [t.clientId]);

    it("a client archive: refused, no order is left", async () => {
      const t = await makeTenant();
      const outcome = await against(t, manual(t), async (c) => {
        await lockClient(c, t);
        await c.query("update clients set status = 'archived', archived_at = now() where id = $1", [
          t.clientId,
        ]);
      });
      expect(outcome).toMatchObject({ code: "CLIENT_ARCHIVED" });
      expect(await written(t)).toEqual(nothing);
    });

    it("AC-14 (b): a refusal after the insert leaves nothing when the caller catches it", async () => {
      const t = await makeTenant();
      const input = channel(t);
      const direct = manual(t);
      const outcome = await against(
        t,
        input,
        async (c) => {
          await c.query("select id from clients where id = $1 for no key update", [t.clientId]);
          await c.query("select id from stores where id = $1 for update", [t.shopId]);
          await c.query("update stores set status = 'paused' where id = $1", [t.shopId]);
        },
        () =>
          app.withScope(t.scope, async (tx) => {
            await expect(importOrder(tx, dp, input)).rejects.toMatchObject({
              code: "STORE_NOT_ACTIVE",
            });
            return importOrder(tx, dp, direct);
          }),
      );
      expect(outcome).toMatchObject({ created: true, order: { number: "PS-000001" } });
      expect((await written(t)).orders.map((o) => o.sourceId)).toEqual([direct.sourceId]);
    });

    it("a store pause: refused, no order is left", async () => {
      const t = await makeTenant();
      const outcome = await against(t, channel(t), async (c) => {
        await c.query("select id from clients where id = $1 for no key update", [t.clientId]);
        await c.query("select id from stores where id = $1 for update", [t.shopId]);
        await c.query("update stores set status = 'paused' where id = $1", [t.shopId]);
      });
      expect(outcome).toMatchObject({ code: "STORE_NOT_ACTIVE" });
      expect(await written(t)).toEqual(nothing);
    });

    it("a client activation: decided as active", async () => {
      const t = await makeTenant({ status: "onboarding" });
      const outcome = await against(t, manual(t), async (c) => {
        await lockClient(c, t);
        await c.query("update clients set status = 'active' where id = $1", [t.clientId]);
      });
      expect(outcome).toMatchObject({
        created: true,
        order: { status: "READY_TO_SHIP", readinessBlockers: [] },
      });
      for (const e of (await written(t)).events) expect(e.blockers).toEqual([]);
    });

    it.each([
      [false, true, "READY_TO_SHIP", []],
      [true, false, "NEW", ["stock_pending"]],
    ] as const)(
      "a shipping only switch from %s to %s: decided under the new mode",
      async (from, to, status, blockers) => {
        const t = await makeTenant({ shippingOnly: from });
        const outcome = await against(t, manual(t), async (c) => {
          await lockClient(c, t);
          await c.query("update clients set shipping_only = $2 where id = $1", [t.clientId, to]);
        });
        expect(outcome).toMatchObject({
          created: true,
          order: { status, readinessBlockers: blockers },
        });
      },
    );

    it("an import that is first makes both commands wait", async () => {
      const t = await makeTenant();
      const all: TenantScope = { ...t.scope, clientIds: "all" };
      await app.withScope(t.scope, async (tx) => {
        await importOrder(tx, dp, channel(t));
        for (const [table, id] of [
          ["clients", t.clientId],
          ["stores", t.shopId],
        ] as const) {
          const err = await pgFailure(
            app.withScope(all, (other) =>
              other.execute(
                sql`select id from ${sql.identifier(table)} where id = ${id} for update nowait`,
              ),
            ),
          );
          expect(err.code, table).toBe("55P03"); // lock_not_available
        }
      });
    });
  });

  describe("applyOrderCommand", () => {
    it("AC-10: a recheck that changes nothing writes nothing", async () => {
      const t = await makeTenant();
      const order = await app.withScope(t.scope, (tx) =>
        createTestOrder(tx, dp, { storeId: t.storeId, status: "READY_TO_SHIP" }),
      );
      const again = await app.withScope(t.scope, (tx) =>
        applyOrderCommand(tx, { orderId: order.id, command: recheck }),
      );
      expect(again).toMatchObject({ event: null, order: { orderVersion: 2 } });
      expect((await written(t)).events).toHaveLength(2);
    });

    it("AC-10: a changed fact moves the order with one event under the next version", async () => {
      const t = await makeTenant({ status: "onboarding" });
      const { order } = await run(t, manual(t));
      await setClient(t, { status: "active" });
      const system: TenantScope = { ...t.scope, userId: null };
      const moved = await app.withScope(system, (tx) =>
        applyOrderCommand(tx, { orderId: order.id, command: recheck }),
      );
      expect(moved).toMatchObject({
        order: { status: "READY_TO_SHIP", orderVersion: 2, readinessBlockers: [] },
        event: {
          orderVersion: 2,
          command: "recheck",
          cause: "client_change",
          fromStatus: "NEW",
          toStatus: "READY_TO_SHIP",
          actorKind: "system",
          actorUserId: null,
        },
      });
      expect((await written(t)).events.map((e) => e.orderVersion)).toEqual([1, 2]);
      // An automatic move is in the history only.
      expect((await written(t)).audit).toHaveLength(1);
    });

    it("AC-10: 10 rechecks at once write one event", async () => {
      const t = await makeTenant({ status: "onboarding" });
      const { order } = await run(t, manual(t));
      await setClient(t, { status: "active" });
      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          app.withScope(t.scope, (tx) =>
            applyOrderCommand(tx, { orderId: order.id, command: recheck }),
          ),
        ),
      );
      expect(results.filter((r) => r.event)).toHaveLength(1);
      expect((await written(t)).events.map((e) => e.orderVersion)).toEqual([1, 2]);
    });

    it("AC-10, AC-22: hidden, foreign and unknown orders are all not found", async () => {
      const t = await makeTenant();
      const other = await makeTenant();
      const sibling = await owner.transaction((tx) => addClient(tx, t.orgId, t.warehouseId, "C2"));
      const make = (scope: TenantScope, storeId: string) =>
        app.withScope(scope, (tx) => createTestOrder(tx, dp, { storeId }));
      const hidden = await make({ ...t.scope, clientIds: "all" }, sibling.storeId);
      const foreign = await make(other.scope, other.storeId);
      for (const orderId of [hidden.id, foreign.id, randomUUID(), "not-an-id"]) {
        await expect(
          app.withScope(t.scope, (tx) => applyOrderCommand(tx, { orderId, command: recheck })),
        ).rejects.toMatchObject({ name: "OrderNotFoundError", code: "ORDER_NOT_FOUND" });
      }
    });

    it("an illegal command throws before any write", async () => {
      const t = await makeTenant();
      const order = await owner.transaction(async (tx) => {
        const made = await createTestOrder(tx, dp, { storeId: t.storeId });
        await tx.update(s.orders).set({ status: "SHIPPED" }).where(eq(s.orders.id, made.id));
        return made;
      });
      await expect(
        app.withScope(t.scope, (tx) =>
          applyOrderCommand(tx, { orderId: order.id, command: recheck }),
        ),
      ).rejects.toMatchObject({ code: "ILLEGAL_TRANSITION" });
      expect((await written(t)).events).toHaveLength(1);
    });

    it("AC-4: pausing a client moves no order, and one that arrives waits in New", async () => {
      const t = await makeTenant({ shippingOnly: false });
      const make = (status: "NEW" | "READY_TO_SHIP" | "AWAITING_STOCK" | "ON_HOLD") =>
        app.withScope(t.scope, (tx) => createTestOrder(tx, dp, { storeId: t.storeId, status }));
      const orders = {
        NEW: await make("NEW"),
        READY_TO_SHIP: await make("READY_TO_SHIP"),
        AWAITING_STOCK: await make("AWAITING_STOCK"),
        ON_HOLD: await make("ON_HOLD"),
      };
      await setClient(t, { status: "paused" });
      for (const [status, order] of Object.entries(orders)) {
        const after = await app.withScope(t.scope, (tx) =>
          applyOrderCommand(tx, { orderId: order.id, command: recheck }),
        );
        expect(after.order.status, status).toBe(status);
        expect(after.order.readinessBlockers.includes("client_inactive"), status).toBe(
          status === "NEW" || status === "ON_HOLD",
        );
      }
      expect((await run(t, manual(t))).order).toMatchObject({
        status: "NEW",
        readinessBlockers: ["client_inactive", "stock_pending"],
      });
    });
  });

  // Slice 2: hold, release, cancel, versions and request keys.
  describe("hold, release and cancel", () => {
    type Command = Input["command"];
    const hold = (reason: Extract<Command, { type: "hold" }>["reason"]) =>
      ({ type: "hold", reason }) as const;
    const release = { type: "release" } as const;
    const cancel = { type: "cancel" } as const;

    const apply = async (
      t: Tenant,
      orderId: string,
      command: Command,
      rest: Pick<Input, "expectedVersion" | "requestKey" | "note"> = {},
      scope = t.scope,
    ) => {
      const input = { ...(await withVersion(orderId, command)), ...rest } as Input;
      return app.withScope(scope, (tx) => applyOrderCommand(tx, input, dp));
    };
    const make = (
      t: Tenant,
      status: NonNullable<Parameters<typeof createTestOrder>[2]["status"]>,
    ) => app.withScope(t.scope, (tx) => createTestOrder(tx, dp, { storeId: t.storeId, status }));
    /** What a tenant with one order holds after its import row and its import event. */
    const later = async (t: Tenant) => {
      const w = await written(t);
      return {
        order: w.orders[0]!,
        versions: w.events.map((e) => e.orderVersion),
        events: w.events,
        notes: w.notes,
        audit: w.audit.filter((row) => row.action !== "order.imported"),
        outbox: w.outbox.filter((row) => row.type !== "order.imported"),
      };
    };

    /** Spec 0018 AC-11: each hold and cancel in the history has its one note, and no more. */
    const expectOneNotePerCommand = ({ events, notes }: Awaited<ReturnType<typeof later>>) => {
      const commands = events.filter((e) => e.command === "hold" || e.command === "cancel");
      expect(notes.map((n) => n.orderEventId).sort()).toEqual(commands.map((e) => e.id).sort());
    };

    it("AC-6, AC-20: a hold, a release and a cancel each write one event and one audit row", async () => {
      const t = await makeTenant();
      const { id } = await make(t, "READY_TO_SHIP");
      const held = await apply(t, id, hold("customer_request"));
      expect(held).toMatchObject({
        repeated: false,
        order: {
          status: "ON_HOLD",
          holdReason: "customer_request",
          heldBy: t.userId,
          stockState: "pending",
          orderVersion: 3,
        },
        event: {
          command: "hold",
          reasonCode: "customer_request",
          cause: null,
          fromStatus: "READY_TO_SHIP",
          toStatus: "ON_HOLD",
          actorKind: "user",
          actorUserId: t.userId,
        },
      });
      expect(Math.abs(Date.now() - held.order.heldAt!.getTime())).toBeLessThan(60_000);
      const noHold = { holdReason: null, heldAt: null, heldBy: null };
      expect((await apply(t, id, release)).order).toMatchObject({
        status: "READY_TO_SHIP",
        ...noHold,
      });
      await apply(t, id, hold("other"));
      expect((await apply(t, id, cancel)).order).toMatchObject({ status: "CANCELLED", ...noHold });

      const after = await later(t);
      expect(after.versions).toEqual([1, 2, 3, 4, 5, 6]);
      const by = { targetId: id, clientId: t.clientId, actorUserId: t.userId };
      expect(after.audit).toHaveLength(4);
      for (const row of [
        { action: "order.held", details: { reason: "customer_request" } },
        { action: "order.released", details: { toStatus: "READY_TO_SHIP" } },
        { action: "order.held", details: { reason: "other" } },
        { action: "order.cancelled", details: { fromStatus: "ON_HOLD" } },
      ]) {
        expect(after.audit).toContainEqual(expect.objectContaining({ ...by, ...row }));
      }
      // A hold and a release tell no other module; a cancel does, once.
      expect(after.outbox).toHaveLength(1);
      expect(after.outbox[0]).toMatchObject({
        type: "order.cancelled",
        clientId: t.clientId,
        payload: { orderId: id },
      });
    });

    it("AC-6: a cancelled order takes no command", async () => {
      const t = await makeTenant();
      const { id } = await make(t, "CANCELLED");
      for (const command of [hold("cancellation_requested"), release, cancel, recheck]) {
        await expect(apply(t, id, command)).rejects.toMatchObject({ code: "ILLEGAL_TRANSITION" });
      }
      expect((await later(t)).versions).toEqual([1, 2]);
    });

    it("AC-6, AC-20, AC-21: a cancellation request takes the place of another reason, and nothing takes its", async () => {
      const t = await makeTenant();
      const { id } = await make(t, "NEW");
      const first = await apply(t, id, hold("address_problem"));
      // From the system (feature 24), so the person of the first hold is replaced by none.
      const system: TenantScope = { ...t.scope, userId: null };
      const second = await apply(t, id, hold("cancellation_requested"), {}, system);
      expect(second.order).toMatchObject({
        status: "ON_HOLD",
        holdReason: "cancellation_requested",
        heldBy: null,
        orderVersion: 3,
      });
      expect(second.order.heldAt!.getTime()).toBeGreaterThan(first.order.heldAt!.getTime());
      for (const reason of ["cancellation_requested", "address_problem", "other"] as const) {
        await expect(apply(t, id, hold(reason))).rejects.toMatchObject({
          code: "ILLEGAL_TRANSITION",
        });
      }
      const after = await later(t);
      expect(after.events.map((e) => [e.command, e.reasonCode, e.toStatus])).toEqual([
        ["import", null, "NEW"],
        ["hold", "address_problem", "ON_HOLD"],
        ["hold", "cancellation_requested", "ON_HOLD"],
      ]);
      expect(after.audit.map((row) => (row.details as { reason: string }).reason).sort()).toEqual([
        "address_problem",
        "cancellation_requested",
      ]);
      expect(after.order.holdReason).toBe("cancellation_requested");
      expectOneNotePerCommand(after);
      expect(after.notes.map((n) => n.type).sort()).toEqual([
        "cancellation_request",
        "hold_reason",
      ]);
    });

    it("AC-6: a recheck of a held order keeps the hold; a release asks the gates of today", async () => {
      const t = await makeTenant();
      const { id } = await make(t, "READY_TO_SHIP");
      const held = await apply(t, id, hold("stock_problem"));
      await setClient(t, { status: "paused" });
      const checked = await apply(t, id, recheck);
      expect(checked.order).toMatchObject({
        status: "ON_HOLD",
        holdReason: "stock_problem",
        heldAt: held.order.heldAt,
        heldBy: t.userId,
        readinessBlockers: ["client_inactive"],
      });
      expect((await apply(t, id, release)).order).toMatchObject({
        status: "NEW",
        readinessBlockers: ["client_inactive"],
      });
      expect((await later(t)).audit).toContainEqual(
        expect.objectContaining({ action: "order.released", details: { toStatus: "NEW" } }),
      );
    });

    it("AC-7: the system may hold, but a release or a cancel needs a user and writes nothing", async () => {
      const t = await makeTenant();
      const system: TenantScope = { ...t.scope, userId: null };
      const { id } = await make(t, "NEW");
      await expect(apply(t, id, cancel, {}, system)).rejects.toMatchObject({
        code: "ACTOR_NOT_ALLOWED",
      });
      await expect(apply(t, id, release, {}, system)).rejects.toMatchObject({
        code: "ILLEGAL_TRANSITION", // the table comes first
      });
      const held = await apply(t, id, hold("payment_or_fraud_check"), {}, system);
      expect(held).toMatchObject({
        order: { heldBy: null },
        event: { actorKind: "system", actorUserId: null },
      });
      for (const command of [release, cancel]) {
        await expect(apply(t, id, command, {}, system)).rejects.toMatchObject({
          code: "ACTOR_NOT_ALLOWED",
        });
      }
      const after = await later(t);
      expect(after.versions).toEqual([1, 2]);
      expect(after.audit).toEqual([
        expect.objectContaining({
          action: "order.held",
          actorKind: "system",
          actorUserId: null,
        }),
      ]);
      expect(after.outbox).toEqual([]);
    });

    it("AC-11: another version is a conflict that names the current one", async () => {
      const t = await makeTenant();
      const { id } = await make(t, "NEW");
      for (const expectedVersion of [2, 99]) {
        await expect(apply(t, id, cancel, { expectedVersion })).rejects.toMatchObject({
          name: "OrderVersionConflictError",
          code: "ORDER_VERSION_CONFLICT",
          currentVersion: 1,
        });
      }
      expect((await later(t)).versions).toEqual([1]);
      expect((await apply(t, id, cancel, { expectedVersion: 1 })).order.orderVersion).toBe(2);
    });

    it.each(["in a row", "at once"])(
      "AC-11: the same cancel 5 times %s with one key",
      async (how) => {
        const t = await makeTenant();
        const { id } = await make(t, "NEW");
        const send = () => apply(t, id, cancel, { requestKey: "k-1", expectedVersion: 1 });
        const results = [];
        if (how === "at once") results.push(...(await Promise.all([1, 2, 3, 4, 5].map(send))));
        else for (let i = 0; i < 5; i++) results.push(await send());
        expect(results.filter((r) => !r.repeated)).toHaveLength(1);
        expect(new Set(results.map((r) => r.event?.id)).size).toBe(1);
        // The key is spent on the cancel: a hold sent with it is a conflict.
        await expect(apply(t, id, hold("other"), { requestKey: "k-1" })).rejects.toMatchObject({
          code: "ORDER_REQUEST_KEY_CONFLICT",
        });
        const after = await later(t);
        expect(after.versions).toEqual([1, 2]);
        expect(after.audit).toHaveLength(1);
        expect(after.outbox).toHaveLength(1);
        expect(after.notes).toHaveLength(1);
      },
    );

    it("AC-11: a key answers with its own event later on, and is refused for anything else", async () => {
      const t = await makeTenant();
      const { id } = await make(t, "NEW");
      const first = await apply(t, id, hold("other"), { requestKey: "k-1" });
      await apply(t, id, release, { requestKey: "k-2" });
      const again = await apply(t, id, hold("other"), { requestKey: "k-1", expectedVersion: 1 });
      expect(again).toMatchObject({
        repeated: true,
        event: { id: first.event!.id, orderVersion: 2 },
        order: { status: "NEW", orderVersion: 3 },
      });
      for (const command of [hold("address_problem"), release, cancel, recheck]) {
        await expect(apply(t, id, command, { requestKey: "k-1" })).rejects.toMatchObject({
          name: "OrderRequestKeyConflictError",
          code: "ORDER_REQUEST_KEY_CONFLICT",
        });
      }
      expect((await later(t)).versions).toEqual([1, 2, 3]);
      // A key belongs to one order.
      const other = await make(t, "NEW");
      expect((await apply(t, other.id, cancel, { requestKey: "k-1" })).repeated).toBe(false);
    });

    it("AC-11: a key of one recheck does not swallow a recheck with another cause", async () => {
      const t = await makeTenant({ shippingOnly: false });
      const { order } = await run(t, channel(t, { channelPaid: false }));
      const { id } = order;
      await apply(t, id, { type: "stock_reserved" });
      await app.withScope(t.scope, (tx) =>
        tx.update(s.orders).set({ channelPaid: true }).where(eq(s.orders.id, id)),
      );
      const payment = { type: "recheck", cause: "payment" } as const;
      const newSku = { type: "recheck", cause: "sku_mapping" } as const;
      const first = await apply(t, id, payment, { requestKey: "k" });
      expect(first.order.status).toBe("READY_TO_SHIP");
      await apply(t, id, recheck);
      await expect(apply(t, id, newSku, { requestKey: "k" })).rejects.toMatchObject({
        code: "ORDER_REQUEST_KEY_CONFLICT",
      });
      expect(await apply(t, id, payment, { requestKey: "k" })).toMatchObject({
        repeated: true,
        event: { id: first.event!.id },
        order: { status: "READY_TO_SHIP", stockState: "reserved" },
      });
      // With a key of its own the second command does its work.
      expect((await apply(t, id, newSku, { requestKey: "k-2" })).order).toMatchObject({
        status: "NEW",
        stockState: "pending",
      });
    });

    it("AC-6, AC-11: a release for an older version cannot lose a cancellation request", async () => {
      const t = await makeTenant();
      const { id } = await make(t, "NEW");
      const seen = await apply(t, id, hold("address_problem"));
      await apply(t, id, hold("cancellation_requested"), {}, { ...t.scope, userId: null });
      await expect(
        apply(t, id, release, { expectedVersion: seen.order.orderVersion }),
      ).rejects.toMatchObject({ code: "ORDER_VERSION_CONFLICT", currentVersion: 3 });
      expect((await later(t)).order.holdReason).toBe("cancellation_requested");
    });

    it("AC-11: a command that changes nothing leaves its key free", async () => {
      const t = await makeTenant();
      const { id } = await make(t, "NEW");
      expect(await apply(t, id, recheck, { requestKey: "k-1" })).toMatchObject({
        event: null,
        repeated: false,
      });
      expect(await apply(t, id, hold("other"), { requestKey: "k-1" })).toMatchObject({
        repeated: false,
        event: { command: "hold", requestKey: "k-1", orderVersion: 2 },
      });
    });

    it("times follow the versions, also when the later writer's transaction began first", async () => {
      const t = await makeTenant();
      const { id } = await make(t, "NEW");
      const input = { orderId: id, command: hold("cancellation_requested") };
      await app.withScope(t.scope, async (tx) => {
        await tx.execute(sql`select 1`); // this transaction has begun
        await apply(t, id, hold("address_problem"));
        await applyOrderCommand(tx, input);
      });
      const { rows } = await owner.transaction((tx) =>
        tx.execute<{ version: number; held: boolean }>(
          sql`select e.order_version as version, e.occurred_at = o.held_at as held
                from order_events e join orders o on o.id = e.order_id
               where o.id = ${id} order by e.occurred_at`,
        ),
      );
      expect(rows).toEqual([
        { version: 1, held: false },
        { version: 2, held: false },
        { version: 3, held: true },
      ]);
    });

    it("bad input names its fields and reaches no order", async () => {
      const t = await makeTenant();
      const { id } = await make(t, "NEW");
      const cases: [unknown, string[]][] = [
        [{ command: cancel, ...words(cancel), requestKey: "" }, ["requestKey"]],
        [{ command: cancel, ...words(cancel), requestKey: "k".repeat(201) }, ["requestKey"]],
        [{ command: cancel, ...words(cancel), requestKey: "a\u0000" }, ["requestKey"]],
        [{ command: cancel, ...words(cancel), expectedVersion: 0 }, ["expectedVersion"]],
        [{ command: release }, ["expectedVersion"]],
        [{ command: { type: "hold", reason: "because" } }, ["command.reason"]],
        [{ command: { type: "hold" } }, ["command.reason"]],
        // Listed in the table, but no code may issue them yet.
        [{ command: { type: "claim" } }, ["command.type"]],
        [{ command: { type: "recheck", cause: "because" } }, ["command.cause"]],
      ];
      for (const [input, fields] of cases) {
        await expect(
          app.withScope(t.scope, (tx) =>
            applyOrderCommand(tx, { orderId: id, ...(input as object) } as Input),
          ),
        ).rejects.toMatchObject({
          name: "OrderCommandInputError",
          code: "ORDER_INPUT_INVALID",
          fields,
        });
      }
      const longest = await apply(t, id, cancel, { requestKey: "k".repeat(200) });
      expect(longest.event?.requestKey).toHaveLength(200);
    });

    it("AC-22: a hold of another client's or org's order is not found", async () => {
      const t = await makeTenant();
      const other = await makeTenant();
      const { id } = await make(other, "NEW");
      for (const command of [hold("other"), release, cancel]) {
        await expect(apply(t, id, command)).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
        // The same org, but none of its clients.
        await expect(
          apply(other, id, command, {}, { ...other.scope, clientIds: [] }),
        ).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
      }
      expect((await later(other)).versions).toEqual([1]);
    });

    it("AC-21: 20 holds at once give one event and 19 refusals", async () => {
      const t = await makeTenant();
      const { id } = await make(t, "READY_TO_SHIP");
      const results = await Promise.allSettled(
        Array.from({ length: 20 }, () => apply(t, id, hold("customer_request"))),
      );
      const refused = results.flatMap((r) =>
        r.status === "rejected" ? [(r.reason as { code?: string }).code] : [],
      );
      expect(refused).toEqual(Array(19).fill("ILLEGAL_TRANSITION"));
      const after = await later(t);
      expect(after.versions).toEqual([1, 2, 3]);
      expectOneNotePerCommand(after);
      expect(after.notes).toHaveLength(1);
    });

    it("AC-21: a hold and a cancel at once end Cancelled with a history without gaps", async () => {
      for (let round = 0; round < 10; round++) {
        const t = await makeTenant();
        const { id } = await make(t, "NEW");
        const [held, cancelled] = await Promise.allSettled([
          apply(t, id, hold("other")),
          apply(t, id, cancel),
        ]);
        expect(cancelled.status).toBe("fulfilled");
        if (held.status === "rejected") {
          expect(held.reason).toMatchObject({ code: "ILLEGAL_TRANSITION" });
        }
        const after = await later(t);
        expect(after.versions).toEqual(held.status === "fulfilled" ? [1, 2, 3] : [1, 2]);
        expect(after.order).toMatchObject({ status: "CANCELLED", holdReason: null });
        expectOneNotePerCommand(after);
      }
    });
  });

  // Slice 3. Feature 18 does not exist yet, so a test plays its part.
  describe("the stock port and the facts", () => {
    type Command = Input["command"];
    const RESERVED = { type: "stock_reserved" } as const;
    const SHORT = { type: "stock_short" } as const;
    const HOLD = { type: "hold", reason: "stock_problem" } as const;
    const RELEASE = { type: "release" } as const;
    const stocked = () => makeTenant({ shippingOnly: false });
    const apply = async (t: Tenant, orderId: string, command: Command) => {
      const input = await withVersion(orderId, command);
      return app.withScope(t.scope, (tx) => applyOrderCommand(tx, input, dp));
    };
    const read = (t: Tenant, orderId: string, scope = t.scope) =>
      app.withScope(scope, (tx) => readOrderForStock(tx, orderId));
    /** A new order of a stock control client, with the given answers applied. */
    const orderWith = async (t: Tenant, ...commands: Command[]) => {
      const { order } = await run(t, manual(t));
      for (const command of commands) await apply(t, order.id, command);
      return order.id;
    };
    const eventsOf = async (t: Tenant, type: string) =>
      (await written(t)).outbox.filter((row) => row.type === type);
    const asks = async (t: Tenant) => (await eventsOf(t, "order.stock_needed")).length;

    it("AC-16: answers move the order to Ready, to Awaiting stock and back", async () => {
      const t = await stocked();
      const id = await orderWith(t);
      const seen = [];
      for (const answer of [SHORT, RESERVED, SHORT, SHORT, RESERVED, RESERVED]) {
        const wanted = (await read(t, id))?.stockWanted;
        const { order, event } = await apply(t, id, answer);
        seen.push([wanted, order.status, order.stockState, event !== null]);
      }
      expect(seen).toEqual([
        [true, "AWAITING_STOCK", "short", true],
        [true, "READY_TO_SHIP", "reserved", true],
        [false, "AWAITING_STOCK", "short", true],
        [true, "AWAITING_STOCK", "short", false], // the same answer writes nothing
        [true, "READY_TO_SHIP", "reserved", true],
        [false, "READY_TO_SHIP", "reserved", false],
      ]);
      const w = await written(t);
      expect(w.events.map((e) => e.orderVersion)).toEqual([1, 2, 3, 4, 5]);
      expect(w.audit).toHaveLength(1); // the import only
      expect(await asks(t)).toBe(0);
    });

    it("AC-16: readOrderForStock gives what a reservation needs and locks the order", async () => {
      const t = await stocked();
      const { order } = await run(
        t,
        manual(t, {
          lines: [
            { title: "A", quantity: 2, skuId: t.skuId },
            { title: "B", quantity: 5, skuId: t.skuId },
          ],
        }),
      );
      await app.withScope(t.scope, async (tx) => {
        const found = await readOrderForStock(tx, order.id);
        expect(found).toEqual({
          order: {
            id: order.id,
            orgId: t.orgId,
            clientId: t.clientId,
            warehouseId: t.warehouseId,
            status: "NEW",
            stockState: "pending",
            orderVersion: 1,
          },
          stockWanted: true,
          lines: [
            { id: expect.any(String) as string, skuId: t.skuId, quantity: 2 },
            { id: expect.any(String) as string, skuId: t.skuId, quantity: 5 },
          ],
        });
        const err = await pgFailure(
          app.withScope(t.scope, (other) =>
            other.execute(sql`select 1 from orders where id = ${order.id} for update nowait`),
          ),
        );
        expect(err.code).toBe("55P03");
      });
      const stranger = await makeTenant();
      expect(await read(t, order.id, stranger.scope)).toBeNull();
      expect(await read(t, order.id, { ...t.scope, clientIds: [] })).toBeNull();
      expect(await read(t, "not-an-id")).toBeNull();
    });

    it("AC-16: a shipping only, an unpaid and a paused client's order want no stock", async () => {
      const only = await makeTenant();
      expect((await read(only, await orderWith(only)))?.stockWanted).toBe(false);
      const t = await stocked();
      const unpaid = await run(t, channel(t, { channelPaid: false }));
      expect((await read(t, unpaid.order.id))?.stockWanted).toBe(false);
      await setClient(t, { status: "paused" });
      expect((await read(t, await orderWith(t)))?.stockWanted).toBe(false);
    });

    it("AC-6, AC-16: an answer on a held order is kept for the release", async () => {
      const t = await stocked();
      const id = await orderWith(t, HOLD);
      expect((await apply(t, id, RESERVED)).order).toMatchObject({
        status: "ON_HOLD",
        holdReason: "stock_problem",
        stockState: "reserved",
        readinessBlockers: [],
      });
      expect((await apply(t, id, RELEASE)).order.status).toBe("READY_TO_SHIP");
      expect(await asks(t)).toBe(0);
    });

    // The three ways a short order comes back to Awaiting stock (AC-18).
    const edit = (t: Tenant, id: string, problems: ("city_missing" | "not_checked")[]) =>
      app.withScope(t.scope, (tx) =>
        writeOrderFact(
          tx,
          id,
          async () => {
            await tx.update(s.orders).set({ addressProblems: problems }).where(eq(s.orders.id, id));
          },
          { cause: "edited" },
        ),
      );
    const statusOf = async (t: Tenant, id: string) => (await read(t, id))?.order.status;

    it("AC-18: short, hold, release asks once more", async () => {
      const t = await stocked();
      const id = await orderWith(t, SHORT, HOLD);
      expect(await asks(t)).toBe(0);
      await apply(t, id, RELEASE);
      expect(await statusOf(t, id)).toBe("AWAITING_STOCK");
      const [ask, ...more] = await eventsOf(t, "order.stock_needed");
      expect(more).toEqual([]);
      expect(ask).toMatchObject({ clientId: t.clientId, payload: { orderId: id } });
      // The answer to it starts no loop.
      await apply(t, id, SHORT);
      expect(await asks(t)).toBe(1);
    });

    it("AC-18: short, hold, client pause, release, resume asks once more", async () => {
      const t = await stocked();
      const id = await orderWith(t, SHORT, HOLD);
      await setClient(t, { status: "paused" });
      await apply(t, id, RELEASE);
      expect(await statusOf(t, id)).toBe("NEW");
      expect(await asks(t)).toBe(0);
      await setClient(t, { status: "active" });
      await apply(t, id, recheck);
      expect(await statusOf(t, id)).toBe("AWAITING_STOCK");
      expect(await asks(t)).toBe(1);
    });

    it("AC-18: short, address broken, address fixed asks once more", async () => {
      const t = await stocked();
      const id = await orderWith(t, SHORT);
      expect((await edit(t, id, ["city_missing"])).order).toMatchObject({
        status: "NEW",
        readinessBlockers: ["address_incomplete", "stock_short"],
      });
      expect(await asks(t)).toBe(0);
      expect((await edit(t, id, [])).order.status).toBe("AWAITING_STOCK");
      expect(await asks(t)).toBe(1);
    });

    it("AC-18: a second short answer, an import and a cancel ask nothing", async () => {
      const t = await stocked();
      const id = await orderWith(t, SHORT, SHORT);
      await apply(t, id, { type: "cancel" });
      expect(await asks(t)).toBe(0);
      expect(await eventsOf(t, "order.imported")).toHaveLength(1);
      expect(await eventsOf(t, "order.cancelled")).toHaveLength(1);
    });

    it("AC-17: a new SKU on a Ready order drops the reservation answer and asks once", async () => {
      const t = await stocked();
      const id = await orderWith(t, RESERVED);
      const [other] = await owner.transaction((tx) =>
        tx
          .insert(s.skus)
          .values({ orgId: t.orgId, clientId: t.clientId, sku: "MUG", name: "Mug" })
          .returning(),
      );
      const swap = (cause: "sku_mapping" | "edited", quantity: number) =>
        app.withScope(t.scope, (tx) =>
          writeOrderFact(
            tx,
            id,
            async (order) => {
              await tx
                .update(s.orderLines)
                .set({ skuId: other!.id, quantity })
                .where(eq(s.orderLines.orderId, order.id));
            },
            // Nobody passes resetStock: writeOrderFact sees that the line changed.
            { cause },
          ),
        );
      expect(await swap("sku_mapping", 1)).toMatchObject({
        rechecked: true,
        order: { status: "NEW", stockState: "pending", readinessBlockers: ["stock_pending"] },
        event: { command: "recheck", cause: "sku_mapping", fromStatus: "READY_TO_SHIP" },
      });
      expect(await asks(t)).toBe(1);
      // From Awaiting stock the order wants stock before and after, for something else.
      await apply(t, id, SHORT);
      expect((await swap("edited", 3)).order).toMatchObject({ status: "NEW", orderVersion: 5 });
      expect(await asks(t)).toBe(2);
      // Still unanswered, and the quantity changed again: the last ask must be newer.
      expect(await swap("sku_mapping", 4)).toMatchObject({
        event: null,
        order: { orderVersion: 5 },
      });
      expect(await asks(t)).toBe(3);
    });

    it("AC-17: a changed quantity resets the answer though the caller forgets to say so", async () => {
      const t = await stocked();
      const id = await orderWith(t, RESERVED);
      const write = (change: Partial<typeof s.orderLines.$inferInsert>, resetStock?: boolean) =>
        app.withScope(t.scope, (tx) =>
          writeOrderFact(
            tx,
            id,
            async () => {
              await tx.update(s.orderLines).set(change).where(eq(s.orderLines.orderId, id));
            },
            { cause: "edited", resetStock },
          ),
        );
      // A new title is no reason to reserve again; the caller may still ask for it.
      expect((await write({ title: "Shirt" })).order).toMatchObject({
        status: "READY_TO_SHIP",
        stockState: "reserved",
      });
      // Saying no does not help either.
      expect((await write({ quantity: 7 }, false)).order).toMatchObject({
        status: "NEW",
        stockState: "pending",
        readinessBlockers: ["stock_pending"],
      });
      expect(await asks(t)).toBe(1);
      await apply(t, id, RESERVED);
      expect((await write({ title: "Tee" }, true)).order.stockState).toBe("pending");
      expect(await asks(t)).toBe(2);
    });

    it("AC-17, AC-24: a fact written on a held order is in its history and leaves the hold alone", async () => {
      const t = await stocked();
      const id = await orderWith(t, RESERVED, HOLD);
      const [before] = (await written(t)).orders;
      const after = await edit(t, id, ["city_missing"]);
      expect(after).toMatchObject({
        rechecked: true,
        event: { cause: "edited", fromStatus: "ON_HOLD", toStatus: "ON_HOLD", orderVersion: 4 },
        order: { status: "ON_HOLD", readinessBlockers: ["address_incomplete"] },
      });
      const holdOf = (o: typeof before) => [o?.holdReason, o?.heldAt, o?.heldBy];
      expect(holdOf(after.order)).toEqual(holdOf(before));
      expect(after.order.heldBy).toBe(t.userId);
    });

    it("AC-16: read and answer in one transaction, as feature 18 will; two at once answer once", async () => {
      const t = await stocked();
      const id = await orderWith(t);
      const system: TenantScope = { ...t.scope, userId: null };
      const reserve = () =>
        app.withScope(system, async (tx) => {
          const found = await readOrderForStock(tx, id);
          if (!found?.stockWanted) return "nothing to do";
          const { order } = await applyOrderCommand(tx, { orderId: id, command: RESERVED });
          return order.status;
        });
      expect((await Promise.all([reserve(), reserve()])).sort()).toEqual([
        "READY_TO_SHIP",
        "nothing to do",
      ]);
      expect((await written(t)).events).toMatchObject([
        { command: "import" },
        { command: "stock_reserved", actorKind: "system" },
      ]);
    });

    it("AC-17: a Ready order whose facts fail falls back, and an edit is always in the history", async () => {
      const t = await stocked();
      const id = await orderWith(t, RESERVED);
      // Nothing about the gates changed, still one event.
      const same = await edit(t, id, []);
      expect(same).toMatchObject({
        order: { status: "READY_TO_SHIP", orderVersion: 3 },
        event: { cause: "edited", fromStatus: "READY_TO_SHIP", toStatus: "READY_TO_SHIP" },
      });
      expect((await edit(t, id, ["city_missing"])).order).toMatchObject({
        status: "NEW",
        readinessBlockers: ["address_incomplete"],
      });
      expect((await edit(t, id, [])).order.status).toBe("READY_TO_SHIP");
      const unmatched = await app.withScope(t.scope, (tx) =>
        writeOrderFact(
          tx,
          id,
          async () => {
            await tx.update(s.orderLines).set({ skuId: null }).where(eq(s.orderLines.orderId, id));
          },
          { cause: "edited", resetStock: true },
        ),
      );
      expect(unmatched.order).toMatchObject({
        status: "NEW",
        readinessBlockers: ["sku_unmapped", "stock_pending"],
      });
      // Its stock was set aside for a product it no longer names: it must go back (spec 0021 AC-13).
      expect(await asks(t)).toBe(1);
    });

    it("AC-9: an unchecked address leaves New only when an edit checks it", async () => {
      const t = await stocked();
      const id = await orderWith(t, RESERVED);
      await edit(t, id, ["not_checked"]);
      expect(await statusOf(t, id)).toBe("NEW");
      expect((await edit(t, id, [])).order.status).toBe("READY_TO_SHIP");
    });

    it("AC-24: a payment change is saved on every order and rechecks only the early ones", async () => {
      const t = await makeTenant();
      const refund = (id: string) =>
        app.withScope(t.scope, (tx) =>
          writeOrderFact(
            tx,
            id,
            async (order) => {
              await tx
                .update(s.orders)
                .set({ channelPaid: false, channelPaymentStatus: "refunded" })
                .where(eq(s.orders.id, order.id));
            },
            { cause: "payment" },
          ),
        );
      const paid = async () => (await run(t, channel(t))).order.id;
      const saved = { channelPaid: false, channelPaymentStatus: "refunded" };

      expect(await refund(await paid())).toMatchObject({
        rechecked: true,
        order: { status: "NEW", readinessBlockers: ["unpaid"], ...saved },
        event: { cause: "payment" },
      });

      const cancelled = await paid();
      await apply(t, cancelled, { type: "cancel" });
      const shipped = await paid();
      await owner.transaction((tx) =>
        tx.update(s.orders).set({ status: "SHIPPED" }).where(eq(s.orders.id, shipped)),
      );
      const before = (await written(t)).events.length;
      expect(await refund(cancelled)).toMatchObject({
        rechecked: false,
        event: null,
        order: { status: "CANCELLED", orderVersion: 3, ...saved },
      });
      expect(await refund(shipped)).toMatchObject({
        rechecked: false,
        event: null,
        order: { status: "SHIPPED", orderVersion: 2, ...saved },
      });
      expect((await written(t)).events).toHaveLength(before);
    });

    it("AC-24: a hidden order is not found and its write never runs; a failed write keeps nothing", async () => {
      const t = await makeTenant();
      const other = await makeTenant();
      const { order } = await run(other, manual(other));
      const write = vi.fn(() => Promise.resolve());
      for (const id of [order.id, randomUUID(), "not-an-id"]) {
        await expect(
          app.withScope(t.scope, (tx) => writeOrderFact(tx, id, write, { cause: "payment" })),
        ).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
      }
      expect(write).not.toHaveBeenCalled();
      await expect(
        app.withScope(other.scope, (tx) =>
          writeOrderFact(tx, order.id, () => Promise.reject(new Error("no")), { cause: "payment" }),
        ),
      ).rejects.toThrow("no");
      expect((await written(other)).events).toHaveLength(2);
    });
  });

  // AC-22 with the scopes real users get, not made up ones.
  it("AC-22: each role reaches the orders and history of its own clients only", async () => {
    const t = await makeTenant();
    const f = await owner.transaction(async (tx) => {
      const [w2] = await tx
        .insert(s.warehouses)
        .values({ orgId: t.orgId, code: "W2", name: "W2" })
        .returning();
      const far = await addClient(tx, t.orgId, w2!.id, "C2");
      const person = async (role: Role, target: { warehouseId?: string; clientId?: string }) => {
        const [u] = await tx
          .insert(s.users)
          .values({
            orgId: t.orgId,
            email: `${randomUUID()}@a.test`,
            name: role,
            role,
            status: "active",
          })
          .returning();
        await tx.insert(s.userScopes).values({ orgId: t.orgId, userId: u!.id, ...target });
        return u!.id;
      };
      return {
        far,
        supervisor: await person("supervisor", { warehouseId: t.warehouseId }),
        operator: await person("operator", { warehouseId: w2!.id }),
        clientAdmin: await person("client_admin", { clientId: t.clientId }),
        clientViewer: await person("client_viewer", { clientId: far.clientId }),
      };
    });
    const foreign = await makeTenant();
    const make = (scope: TenantScope, storeId: string) =>
      app.withScope(scope, (tx) => createTestOrder(tx, dp, { storeId }));
    const near = await make(t.scope, t.storeId);
    const far = await make({ ...t.scope, clientIds: "all" }, f.far.storeId);
    const outside = await make(foreign.scope, foreign.storeId);

    for (const [userId, own, hidden] of [
      [f.supervisor, near, far],
      [f.operator, far, near],
      [f.clientAdmin, near, far],
      [f.clientViewer, far, near],
    ] as const) {
      const scope = await withBootstrapScope(app, t.orgId, (tx) => resolveScope(tx, userId));
      const seen = await app.withScope(scope, async (tx) =>
        (await tx.select().from(s.orderEvents)).map((e) => e.orderId),
      );
      expect(seen).toEqual([own.id]);
      for (const { id } of [hidden, outside]) {
        await expect(
          app.withScope(scope, (tx) => applyOrderCommand(tx, { orderId: id, command: recheck })),
        ).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
        expect(await app.withScope(scope, (tx) => readOrderForStock(tx, id))).toBeNull();
      }
      for (const change of [
        (tx: Tx) => tx.update(s.orderEvents).set({ orderVersion: 9 }),
        (tx: Tx) => tx.delete(s.orderEvents),
      ]) {
        expect((await pgFailure(app.withScope(scope, change))).code).toBe("42501");
      }
    }
  });

  describe("AC-12: the status guard, as pns_app", () => {
    const ready = { status: "READY_TO_SHIP" as const, readinessBlockers: [] };
    const event = (t: Tenant, orderId: string) => ({
      orgId: t.orgId,
      clientId: t.clientId,
      orderId,
      orderVersion: 2,
      command: "recheck" as const,
      cause: "payment" as const,
      fromStatus: "NEW" as const,
      toStatus: "READY_TO_SHIP" as const,
    });
    const newOrder = async (t: Tenant) =>
      app.withScope(t.scope, (tx) => createTestOrder(tx, dp, { storeId: t.storeId }));
    const statusOf = async (id: string) =>
      (
        await owner.transaction((tx) =>
          tx.select({ status: s.orders.status }).from(s.orders).where(eq(s.orders.id, id)),
        )
      )[0]?.status;

    it("a direct status change fails at commit and keeps nothing", async () => {
      const t = await makeTenant();
      const order = await newOrder(t);
      let reachedCommit = false;
      const err = await pgFailure(
        app.withScope(t.scope, async (tx) => {
          await tx
            .update(s.orders)
            .set({ ...ready, tags: ["x"] })
            .where(eq(s.orders.id, order.id));
          reachedCommit = true;
        }),
      );
      expect(err.code).toBe("PO001");
      expect(reachedCommit).toBe(true);
      const [row] = (await written(t)).orders;
      expect(row).toMatchObject({ status: "NEW", tags: [] });
    });

    it("an upsert and a merge are status changes too", async () => {
      const t = await makeTenant();
      const order = await newOrder(t);
      const set = sql`set status = 'CANCELLED'`;
      for (const change of [
        sql`insert into orders (id, org_id, client_id, store_id, warehouse_id, source, source_id,
                                number, placed_at)
            select id, org_id, client_id, store_id, warehouse_id, source, source_id, number, placed_at
              from orders where id = ${order.id}
            on conflict (id) do update ${set}`,
        sql`merge into orders o using (select ${order.id}::uuid as id) x on o.id = x.id
            when matched then update ${set}`,
      ]) {
        const err = await pgFailure(app.withScope(t.scope, (tx) => tx.execute(change)));
        expect(err.code).toBe("PO001");
      }
      expect(await statusOf(order.id)).toBe("NEW");
    });

    it("an event must match both statuses and come from the same transaction", async () => {
      const t = await makeTenant();
      const order = await newOrder(t);
      const change = (values: Partial<typeof s.orderEvents.$inferInsert> | null) =>
        app.withScope(t.scope, async (tx) => {
          await tx.update(s.orders).set(ready).where(eq(s.orders.id, order.id));
          if (values) await tx.insert(s.orderEvents).values({ ...event(t, order.id), ...values });
        });
      for (const wrong of [{ fromStatus: "ON_HOLD" }, { toStatus: "NEW" }] as const) {
        expect((await pgFailure(change(wrong))).code).toBe("PO001");
      }
      // A matching event that an earlier transaction left behind does not count.
      await app.withScope(t.scope, (tx) => tx.insert(s.orderEvents).values(event(t, order.id)));
      expect((await pgFailure(change(null))).code).toBe("PO001");
      expect(await statusOf(order.id)).toBe("NEW");
      await change({ orderVersion: 3 });
      expect(await statusOf(order.id)).toBe("READY_TO_SHIP");
    });

    it("a new order without its import event fails at commit", async () => {
      const t = await makeTenant();
      const err = await pgFailure(
        app.withScope(t.scope, async (tx) =>
          tx.insert(s.orders).values({
            orgId: t.orgId,
            clientId: t.clientId,
            storeId: t.storeId,
            warehouseId: t.warehouseId,
            source: "manual",
            sourceId: "manual:direct",
            number: await nextOrderNumber(tx, t.orgId),
            placedAt: new Date(),
          }),
        ),
      );
      expect(err.code).toBe("PO001");
      expect(await written(t)).toEqual(nothing);
    });

    it("an update that leaves the status alone needs no event", async () => {
      const t = await makeTenant();
      const order = await newOrder(t);
      await app.withScope(t.scope, (tx) =>
        tx
          .update(s.orders)
          .set({ tags: ["vip"] })
          .where(eq(s.orders.id, order.id)),
      );
      expect((await written(t)).orders[0]?.tags).toEqual(["vip"]);
    });
  });

  describe("AC-9, AC-22: order_events", () => {
    it("is append only for the app", async () => {
      const t = await makeTenant();
      await app.withScope(t.scope, (tx) => createTestOrder(tx, dp, { storeId: t.storeId }));
      for (const change of [
        (tx: Tx) => tx.update(s.orderEvents).set({ orderVersion: 9 }),
        (tx: Tx) => tx.delete(s.orderEvents),
        (tx: Tx) => tx.execute(sql`truncate order_events`),
      ]) {
        expect((await pgFailure(app.withScope(t.scope, change))).code).toBe("42501");
      }
      expect((await written(t)).events).toHaveLength(1);
    });

    it("shows and takes rows of the scope's clients only, and never a forged actor", async () => {
      const t = await makeTenant();
      const other = await makeTenant();
      const sibling = await owner.transaction((tx) => addClient(tx, t.orgId, t.warehouseId, "C2"));
      const all: TenantScope = { ...t.scope, clientIds: "all" };
      const make = (scope: TenantScope, storeId: string) =>
        app.withScope(scope, (tx) => createTestOrder(tx, dp, { storeId }));
      const own = await make(t.scope, t.storeId);
      const hidden = await make(all, sibling.storeId);
      const foreign = await make(other.scope, other.storeId);
      const visible = (scope: TenantScope) =>
        app.withScope(scope, async (tx) =>
          (await tx.select().from(s.orderEvents)).map((e) => e.orderId).sort(),
        );
      expect(await visible(t.scope)).toEqual([own.id]);
      expect(await visible(all)).toEqual([own.id, hidden.id].sort());
      expect(await visible({ ...all, clientIds: [] })).toEqual([]);
      expect(await visible({ ...t.scope, clientIds: [other.clientId] })).toEqual([]);

      const row = (o: { id: string; orgId: string; clientId: string }) => ({
        orgId: o.orgId,
        clientId: o.clientId,
        orderId: o.id,
        orderVersion: 2,
        command: "recheck" as const,
        cause: "payment" as const,
        fromStatus: "NEW" as const,
        toStatus: "NEW" as const,
      });
      const insert = (values: typeof s.orderEvents.$inferInsert) =>
        app.withScope(t.scope, (tx) => tx.insert(s.orderEvents).values(values));
      for (const bad of [
        row(hidden),
        row(foreign),
        { ...row(own), actorKind: "system" as const, actorUserId: null },
        { ...row(own), actorUserId: other.userId },
      ]) {
        expect((await pgFailure(insert(bad))).code).toBe("42501");
      }
      await insert(row(own));
    });

    it("the database holds the shape of an event and of an order's hold", async () => {
      const t = await makeTenant();
      const order = await app.withScope(t.scope, (tx) =>
        createTestOrder(tx, dp, { storeId: t.storeId }),
      );
      const base = {
        orgId: t.orgId,
        clientId: t.clientId,
        orderId: order.id,
        orderVersion: 2,
        command: "recheck" as const,
        cause: "payment" as const,
        fromStatus: "NEW" as const,
        toStatus: "NEW" as const,
      };
      const addEvent = (over: Partial<typeof s.orderEvents.$inferInsert>) =>
        pgFailure(owner.transaction((tx) => tx.insert(s.orderEvents).values({ ...base, ...over })));
      expect((await addEvent({ cause: null })).code).toBe("23514");
      expect((await addEvent({ fromStatus: null })).code).toBe("23514");
      expect((await addEvent({ command: "hold", cause: null })).code).toBe("23514");
      expect((await addEvent({ blockers: ["held" as never] })).code).toBe("23514");
      expect((await addEvent({ orderVersion: 1 })).code).toBe("23505");

      const setOrder = (over: Partial<typeof s.orders.$inferInsert>) =>
        pgFailure(
          owner.transaction((tx) => tx.update(s.orders).set(over).where(eq(s.orders.id, order.id))),
        );
      expect((await setOrder({ status: "ON_HOLD" })).code).toBe("23514");
      expect((await setOrder({ holdReason: "other" })).code).toBe("23514");
      expect((await setOrder({ status: "READY_TO_SHIP" })).code).toBe("23514");
      expect((await setOrder({ status: "AWAITING_STOCK" })).code).toBe("23514");
      expect((await setOrder({ addressProblems: ["zip" as never] })).code).toBe("23514");
      expect((await setOrder({ readinessBlockers: ["held" as never] })).code).toBe("23514");
    });
  });
});
