import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { ImportOrderInput } from "@pns/shared";
import { and, asc, eq, sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  applyOrderCommand,
  changeOrderLines,
  createDataProtection,
  Database,
  importOrder,
  listOrdersWaitingForSku,
  manualSourceId,
  MigratorDatabase,
  newestHoldersOfSku,
  postStock,
  readStockNumbers,
  requestScanId,
  schema as s,
  settleOrderStock,
  takeBackOrderStock,
  type TenantScope,
  type Tx,
  writeOrderFact,
} from "../index";
import {
  createTestDatabase,
  createTestOrder,
  ensureTestStockLocation,
  expectLedgerMatches,
  expectReservationsMatch,
  testBaseUrl,
  testKey,
} from "../testing";

// Integration (spec 0021): the table, its guard, the one writer and its locks, all as `pns_app`
// under real scopes. Skipped locally without a database URL, never in CI.
const baseUrl = testBaseUrl();
const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
const shipTo = {
  name: "Jane Smith",
  address1: "1 Main St",
  city: "Austin",
  region: "TX",
  postalCode: "78701",
};

type PgError = { code?: string; constraint?: string; message: string };

/** The Postgres error behind a drizzle error, or the error itself. */
async function failure(p: Promise<unknown>): Promise<PgError> {
  try {
    await p;
  } catch (e) {
    const err = e as Error & { code?: string; cause?: PgError };
    return err.cause?.code ? err.cause : err;
  }
  throw new Error("expected a failure");
}

describe.skipIf(!baseUrl && !process.env.CI)("stock reservations", () => {
  let tdb: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: MigratorDatabase;
  let app: Database;

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 4, applicationName: "t" });
    app = new Database({ connectionString: tdb.appUrl, poolMax: 8, applicationName: "resv-t" });
  }, 30_000);

  // AC-19: after every test the orders, their rows and the shelf agree.
  afterEach(async () => {
    await expectLedgerMatches(owner);
    await expectReservationsMatch(owner);
  });

  afterAll(async () => {
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  type ClientFields = Partial<Pick<typeof s.clients.$inferInsert, "status" | "shippingOnly">>;

  async function addClient(
    tx: Tx,
    at: { orgId: string; warehouseId: string },
    code: string,
    fields: ClientFields = {},
  ) {
    const [c] = await tx
      .insert(s.clients)
      .values({ ...at, code, name: code, status: "active", ...fields })
      .returning();
    const own = { orgId: at.orgId, clientId: c!.id };
    const [store, shop] = await tx
      .insert(s.stores)
      .values([
        { ...own, channel: "manual", name: "Manual and CSV" },
        { ...own, channel: "shopify", name: "Shop", shopDomain: `${randomUUID()}.myshopify.com` },
      ])
      .returning();
    const skus = await tx
      .insert(s.skus)
      .values(["A", "B", "C"].map((sku) => ({ ...own, sku, name: sku })))
      .returning({ id: s.skus.id });
    const [x, y, z] = skus.map((k) => k.id).sort() as [string, string, string];
    return { clientId: c!.id, storeId: store!.id, shopId: shop!.id, x, y, z };
  }

  /** A new org with a warehouse, a user and one active client with three products. */
  async function makeTenant(fields: ClientFields = {}) {
    return owner.transaction(async (tx) => {
      const [org] = await tx
        .insert(s.organizations)
        .values({ slug: `rs-${randomUUID()}`, name: "O" })
        .returning();
      const orgId = org!.id;
      const [wh] = await tx
        .insert(s.warehouses)
        .values({ orgId, code: "W1", name: "W1" })
        .returning();
      const locationId = await ensureTestStockLocation(tx, wh!);
      const [user] = await tx
        .insert(s.users)
        .values({ orgId, email: `${randomUUID()}@a.test`, name: "U", role: "supervisor" })
        .returning();
      const client = await addClient(tx, { orgId, warehouseId: wh!.id }, "C1", fields);
      const scope: TenantScope = { orgId, clientIds: [client.clientId], userId: user!.id };
      return {
        orgId,
        warehouseId: wh!.id,
        locationId,
        ...client,
        scope,
        /** As the worker runs: the same client, nobody signed in. */
        system: { ...scope, userId: null } satisfies TenantScope,
      };
    });
  }
  type Tenant = Awaited<ReturnType<typeof makeTenant>>;

  /** Units onto the shelf, or off it when below zero. */
  const stock = (t: Tenant, skuId: string, units: number, locationId = t.locationId) =>
    app.withScope(t.scope, (tx) =>
      postStock(tx, {
        clientId: t.clientId,
        scanId: requestScanId(randomUUID()),
        lines: [
          {
            skuId,
            type: "adjustment",
            reasonCode: "count_correction",
            quantity: Math.abs(units),
            ...(units > 0 ? { toLocationId: locationId } : { fromLocationId: locationId }),
          },
        ],
      }),
    );

  type Lines = [skuId: string | undefined, quantity: number][];
  let minute = 0;
  /** An order saved through the real import; each is placed a minute after the one before. */
  const order = async (t: Tenant, lines: Lines, over: Partial<ImportOrderInput> = {}) => {
    const { order: made } = await app.withScope(t.scope, (tx) =>
      importOrder(tx, dp, {
        storeId: t.storeId,
        source: "manual",
        sourceId: manualSourceId(randomUUID()),
        placedAt: new Date(Date.UTC(2026, 11, 1) + 60_000 * minute++),
        shipTo,
        lines: lines.map(([skuId, quantity], i) => ({ title: `Line ${i + 1}`, quantity, skuId })),
        ...over,
      }),
    );
    return made.id;
  };
  const settle = (t: Tenant, orderId: string, scope: TenantScope = t.system) =>
    app.withScope(scope, (tx) => settleOrderStock(tx, orderId));
  type Command = Parameters<typeof applyOrderCommand>[1];
  const apply = (t: Tenant, input: Command) =>
    app.withScope(t.scope, (tx) => applyOrderCommand(tx, input, dp));

  const rowsOf = (orderId: string) =>
    owner.transaction((tx) =>
      tx
        .select()
        .from(s.reservations)
        .where(eq(s.reservations.orderId, orderId))
        .orderBy(asc(s.reservations.createdAt), asc(s.reservations.skuId), asc(s.reservations.qty)),
    );
  const active = async (orderId: string) =>
    (await rowsOf(orderId)).filter((r) => r.status === "active");
  const orderNow = async (orderId: string) => {
    const [row] = await owner.transaction((tx) =>
      tx.select().from(s.orders).where(eq(s.orders.id, orderId)),
    );
    return row!;
  };
  const shape = async (orderId: string) => {
    const { status, stockState, readinessBlockers } = await orderNow(orderId);
    return [status, stockState, readinessBlockers.join()];
  };
  const READY = ["READY_TO_SHIP", "reserved", ""];
  const AWAITING = ["AWAITING_STOCK", "short", "stock_short"];
  /** Everything a settle could write, to show that one wrote nothing. */
  const all = (t: Tenant) =>
    owner.transaction(async (tx) => ({
      rows: await tx
        .select()
        .from(s.reservations)
        .where(eq(s.reservations.orgId, t.orgId))
        .orderBy(asc(s.reservations.id)),
      orders: await tx
        .select()
        .from(s.orders)
        .where(eq(s.orders.orgId, t.orgId))
        .orderBy(asc(s.orders.id)),
      history: await tx
        .select()
        .from(s.orderEvents)
        .where(eq(s.orderEvents.orgId, t.orgId))
        .orderBy(asc(s.orderEvents.id)),
      movements: await tx
        .select()
        .from(s.stockMovements)
        .where(eq(s.stockMovements.orgId, t.orgId))
        .orderBy(asc(s.stockMovements.id)),
      audit: await tx
        .select()
        .from(s.auditLog)
        .where(eq(s.auditLog.orgId, t.orgId))
        .orderBy(asc(s.auditLog.id)),
      events: await tx
        .select()
        .from(s.outbox)
        .where(eq(s.outbox.orgId, t.orgId))
        .orderBy(asc(s.outbox.id)),
    }));
  const freed = async (t: Tenant) =>
    (await all(t)).events
      .filter((e) => e.type === "stock.released")
      .map((e) => (e.payload as { skuId: string }).skuId)
      .sort();
  const numbers = async (t: Tenant, skuId = t.x) =>
    (
      await app.withScope(t.scope, (tx) =>
        readStockNumbers(tx, { warehouseId: t.warehouseId, skuIds: [skuId] }),
      )
    ).get(skuId)!;
  const asOwner = (statement: ReturnType<typeof sql>) =>
    owner.transaction((tx) => tx.execute(statement));

  describe("AC-5 to AC-7: an order gets all its stock, or nothing", () => {
    it("reserves every line, answers in the same transaction, and moves no stock", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 10);
      await stock(t, t.y, 1);
      const id = await order(t, [
        [t.y, 1],
        [t.x, 2],
        [t.x, 3],
      ]);
      const before = await all(t);
      expect(await settle(t, id)).toEqual({ outcome: "reserved", freedSkuIds: [] });
      expect(await shape(id)).toEqual(READY);
      const after = await all(t);
      const lines = await owner.transaction((tx) =>
        tx.select().from(s.orderLines).where(eq(s.orderLines.orderId, id)),
      );
      expect(after.rows).toHaveLength(3);
      for (const line of lines) {
        expect(after.rows.find((r) => r.orderLineId === line.id)).toMatchObject({
          orgId: t.orgId,
          clientId: t.clientId,
          orderId: id,
          skuId: line.skuId,
          qty: line.quantity,
          warehouseId: t.warehouseId,
          status: "active",
          releaseReason: null,
          releasedAt: null,
        });
      }
      expect(after.history).toHaveLength(before.history.length + 1);
      expect(after.history.find((e) => e.orderVersion === 2)).toMatchObject({
        command: "stock_reserved",
        fromStatus: "NEW",
        toStatus: "READY_TO_SHIP",
        actorKind: "system",
      });
      expect(after.movements).toEqual(before.movements);
      expect(after.audit).toEqual(before.audit);
      expect(after.events).toEqual(before.events);
      expect(await numbers(t)).toEqual({
        sellableOnHand: 10,
        reserved: 5,
        safetyStock: 0,
        available: 5,
      });
    });

    it("a missing product keeps the whole order waiting, and a later order gets the other", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 1);
      const both = await order(t, [
        [t.x, 1],
        [t.y, 1],
      ]);
      expect((await settle(t, both)).outcome).toBe("short");
      expect(await shape(both)).toEqual(AWAITING);
      expect(await rowsOf(both)).toEqual([]);
      const alone = await order(t, [[t.x, 1]]);
      expect((await settle(t, alone)).outcome).toBe("reserved");
    });

    it("8 wanted and 5 there: it waits, and the 5 stay available", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 5);
      const id = await order(t, [[t.x, 8]]);
      expect((await settle(t, id)).outcome).toBe("short");
      expect(await numbers(t)).toMatchObject({ reserved: 0, available: 5 });
    });

    it("a product on two lines is added up before it is compared", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 5);
      const id = await order(t, [
        [t.x, 3],
        [t.x, 3],
      ]);
      expect((await settle(t, id)).outcome).toBe("short");
      await stock(t, t.x, 1);
      expect((await settle(t, id)).outcome).toBe("reserved");
    });

    it("safety stock and quarantined stock are never taken", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 5);
      await asOwner(sql`update skus set safety_stock = 5 where id = ${t.x}`);
      const id = await order(t, [[t.x, 1]]);
      expect((await settle(t, id)).outcome).toBe("short");
      expect(await numbers(t)).toMatchObject({ sellableOnHand: 5, safetyStock: 5, available: 0 });

      const [quarantine] = await owner.transaction((tx) =>
        tx
          .insert(s.locations)
          .values({
            orgId: t.orgId,
            warehouseId: t.warehouseId,
            code: "Q",
            name: "Q",
            type: "quarantine",
          })
          .returning(),
      );
      await stock(t, t.y, 5, quarantine!.id);
      const other = await order(t, [[t.y, 1]]);
      expect((await settle(t, other)).outcome).toBe("short");
      expect(await numbers(t, t.y)).toMatchObject({ sellableOnHand: 0, available: 0 });
    });
  });

  describe("AC-8: races", () => {
    it("two orders for the last unit: one gets it, 50 times", async () => {
      const t = await makeTenant();
      for (let round = 0; round < 50; round++) {
        await stock(t, t.x, 1);
        const pair = [await order(t, [[t.x, 1]]), await order(t, [[t.x, 1]])];
        const settled = await Promise.all(pair.map((id) => settle(t, id)));
        expect(settled.map((r) => r.outcome).sort()).toEqual(["reserved", "short"]);
        const shapes = await Promise.all(pair.map(shape));
        expect(shapes).toContainEqual(READY);
        expect(shapes).toContainEqual(AWAITING);
        expect((await Promise.all(pair.map(active))).flat()).toHaveLength(1);
        expect(await numbers(t)).toMatchObject({ reserved: round + 1, available: 0 });
      }
    }, 60_000);

    it("two orders with the same products in opposite order never deadlock, 50 times", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 100);
      await stock(t, t.y, 100);
      for (let round = 0; round < 50; round++) {
        const pair = [
          await order(t, [
            [t.x, 1],
            [t.y, 1],
          ]),
          await order(t, [
            [t.y, 1],
            [t.x, 1],
          ]),
        ];
        const settled = await Promise.all(pair.map((id) => settle(t, id)));
        expect(settled.map((r) => r.outcome)).toEqual(["reserved", "reserved"]);
      }
      expect(await numbers(t)).toMatchObject({ reserved: 100, available: 0 });
    }, 60_000);

    it("the second really waits for the first: its answer comes only after the commit", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 1);
      const [first, second] = [await order(t, [[t.x, 1]]), await order(t, [[t.x, 1]])];
      let late: Promise<{ outcome: string }> | undefined;
      await app.withScope(t.system, async (tx) => {
        expect((await settleOrderStock(tx, first)).outcome).toBe("reserved");
        late = settle(t, second);
        await expect
          .poll(
            async () =>
              (
                await asOwner(sql`select 1 from pg_stat_activity
                   where datname = current_database() and application_name = 'resv-t'
                     and wait_event_type = 'Lock'`)
              ).rows.length,
            { timeout: 5_000 },
          )
          .toBe(1);
      });
      expect((await late!).outcome).toBe("short");
    });

    it("one order settled 8 times at once is reserved once", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 5);
      const id = await order(t, [[t.x, 5]]);
      const settled = await Promise.all(Array.from({ length: 8 }, () => settle(t, id)));
      expect(settled.map((r) => r.outcome).sort()).toEqual([...Array(7).fill("kept"), "reserved"]);
      expect(await rowsOf(id)).toHaveLength(1);
      expect((await orderNow(id)).orderVersion).toBe(2);
    });
  });

  describe("AC-9: who gets no reservation", () => {
    const untouched = async (t: Tenant, id: string) => {
      const before = await all(t);
      expect(await settle(t, id)).toEqual({ outcome: "skipped", freedSkuIds: [] });
      expect(await all(t)).toEqual(before);
    };

    it("an order of a shipping only client", async () => {
      const t = await makeTenant({ shippingOnly: true });
      const id = await order(t, [[t.x, 1]]);
      expect((await orderNow(id)).status).toBe("READY_TO_SHIP");
      await untouched(t, id);
    });

    it("an order that is unpaid, has no full address or has an unknown product", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 5);
      const unpaid = await order(t, [[t.x, 1]], {
        storeId: t.shopId,
        source: "shopify",
        sourceId: `gid-${randomUUID()}`,
        number: "#1",
        channelPaid: false,
      });
      const noCity = await order(t, [[t.x, 1]], { shipTo: { ...shipTo, city: "" } });
      const unmatched = await order(t, [
        [t.x, 1],
        [undefined, 1],
      ]);
      for (const id of [unpaid, noCity, unmatched]) await untouched(t, id);
    });

    it("an order of a client that is not active", async () => {
      const t = await makeTenant({ status: "paused" });
      await untouched(t, await order(t, [[t.x, 1]]));
    });

    it("an order on hold that holds no stock, and one that does not exist here", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 5);
      const id = await order(t, [[t.x, 1]]);
      await apply(t, { orderId: id, command: { type: "hold", reason: "customer_request" } });
      await untouched(t, id);
      await untouched(t, randomUUID());
    });
  });

  describe("AC-10: repeats", () => {
    it("a settled order writes nothing again, Ready or still short", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 1);
      const [ready, short] = [await order(t, [[t.x, 1]]), await order(t, [[t.x, 1]])];
      expect((await settle(t, ready)).outcome).toBe("reserved");
      expect((await settle(t, short)).outcome).toBe("short");
      const before = await all(t);
      expect((await settle(t, ready)).outcome).toBe("kept");
      expect((await settle(t, short)).outcome).toBe("short");
      expect(await all(t)).toEqual(before);
    });
  });

  describe("AC-16: an order that says reserved without its rows", () => {
    it("gets its rows when the stock is there, else the answer short", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 1);
      const [first, second] = [await order(t, [[t.x, 1]]), await order(t, [[t.x, 1]])];
      for (const orderId of [first, second]) {
        await apply(t, { orderId, command: { type: "stock_reserved" } });
      }
      await expect(expectReservationsMatch(owner)).rejects.toThrow("order_without_stock");
      expect((await settle(t, first)).outcome).toBe("reserved");
      expect(await shape(first)).toEqual(READY);
      expect((await settle(t, second)).outcome).toBe("short");
      expect(await shape(second)).toEqual(AWAITING);
    });

    it("an order whose rows are for another quantity gives them back and starts again", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 5);
      const id = await order(t, [[t.x, 4]]);
      await settle(t, id);
      // Behind the writer's back, as a repair by hand would.
      await asOwner(sql`update order_lines set quantity = 2 where order_id = ${id}`);
      expect(await settle(t, id)).toEqual({ outcome: "reserved", freedSkuIds: [t.x] });
      expect((await rowsOf(id)).map((r) => [r.qty, r.status, r.releaseReason])).toEqual([
        [4, "released", "order_changed"],
        [2, "active", null],
      ]);
      expect(await freed(t)).toEqual([t.x]);
    });

    it("an order with a line without a product gives back what it holds and says so", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 2);
      const [held, empty] = [
        await order(t, [
          [t.x, 1],
          [t.y, 1],
        ]),
        await order(t, [[t.x, 1]]),
      ];
      await stock(t, t.y, 1);
      await settle(t, held);
      await apply(t, { orderId: empty, command: { type: "stock_reserved" } });
      // No command of the app leads here: each one that changes a line resets the answer.
      await asOwner(
        sql`update order_lines set sku_id = null
             where order_id = ${empty} or (order_id = ${held} and sku_id = ${t.y})`,
      );
      expect(await settle(t, held)).toEqual({ outcome: "short", freedSkuIds: [t.x, t.y].sort() });
      expect(await settle(t, empty)).toEqual({ outcome: "short", freedSkuIds: [] });
      for (const id of [held, empty]) {
        expect(await active(id)).toEqual([]);
        expect(await shape(id)).toEqual(["NEW", "short", "sku_unmapped,stock_short"]);
      }
      // Said once: the next look writes nothing.
      const before = await all(t);
      for (const id of [held, empty]) expect((await settle(t, id)).outcome).toBe("skipped");
      expect(await all(t)).toEqual(before);
    });
  });

  describe("spec 0028 AC-6: an edit of the items brings the stock in line", () => {
    type Lines = { id?: string; skuId?: string; quantity?: number }[];
    const edit = async (t: Tenant, orderId: string, lines: Lines) => {
      const { orderVersion } = await orderNow(orderId);
      return app.withScope(t.scope, (tx) =>
        changeOrderLines(tx, {
          orderId,
          expectedVersion: orderVersion,
          requestKey: randomUUID(),
          lines,
        }),
      );
    };
    const linesOf = (orderId: string) =>
      owner.transaction((tx) =>
        tx
          .select()
          .from(s.orderLines)
          .where(eq(s.orderLines.orderId, orderId))
          .orderBy(asc(s.orderLines.lineNo)),
      );

    it("1 raised to 3 with one unit free: it waits, holds nothing, and keeps its place", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 2);
      const id = await order(t, [[t.x, 1]]);
      await settle(t, id);
      expect(await shape(id)).toEqual(READY);
      const before = await orderNow(id);
      const [line] = await linesOf(id);
      await edit(t, id, [{ id: line!.id, quantity: 3 }]);
      expect(await shape(id)).toEqual(["NEW", "pending", "stock_pending"]);
      expect(await settle(t, id)).toEqual({ outcome: "short", freedSkuIds: [t.x] });
      expect(await shape(id)).toEqual(AWAITING);
      expect(await active(id)).toEqual([]);
      const after = await orderNow(id);
      expect(after.placedAt).toEqual(before.placedAt);
      // The edit, and then the answer of the stock.
      expect(after.orderVersion).toBe(before.orderVersion + 2);
      const { history } = await all(t);
      const edited = history.filter((e) => e.orderId === id && e.changedParts.length > 0);
      expect(edited.map((e) => [e.cause, e.changedParts])).toEqual([["edited", ["lines"]]]);
    });

    it("a line taken off gives its units back, and the order is Ready with what is left", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 5);
      await stock(t, t.y, 5);
      const id = await order(t, [
        [t.x, 1],
        [t.y, 2],
      ]);
      const waiting = await order(t, [[t.y, 5]]);
      await settle(t, id);
      await settle(t, waiting);
      const [x, y] = await linesOf(id);
      await edit(t, id, [{ id: x!.id }]);
      expect(await settle(t, id)).toEqual({ outcome: "reserved", freedSkuIds: [t.y] });
      expect(await shape(id)).toEqual(READY);
      expect((await active(id)).map((r) => [r.orderLineId, r.qty])).toEqual([[x!.id, 1]]);
      expect((await rowsOf(id)).filter((r) => r.orderLineId === y!.id)).toMatchObject([
        { status: "released", releaseReason: "order_changed" },
      ]);
      // The nightly check and a second look agree: the removed line asks for nothing.
      await expectReservationsMatch(owner);
      expect((await settle(t, id)).outcome).toBe("kept");
      expect((await settle(t, waiting)).outcome).toBe("reserved");
      // An order is no longer found by a product it does not hold any more.
      const waitsFor = await app.withScope(t.system, (tx) =>
        listOrdersWaitingForSku(tx, { ...t, skuId: t.y }, null, 10),
      );
      expect(waitsFor).toEqual([]);
    });

    it("a removed line that still holds stock is reported, and settling the order frees it", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 5);
      await stock(t, t.y, 5);
      const id = await order(t, [
        [t.x, 1],
        [t.y, 2],
      ]);
      await settle(t, id);
      const [x, y] = await linesOf(id);
      // Nothing of ours does this: the line goes, and the stock is not asked for again.
      await asOwner(sql`update order_lines set removed_at = now() where id = ${y!.id}`);
      const differences = async (settledFor: string) =>
        (
          await asOwner(
            sql`select kind, order_id, sku_id
                  from app.stock_reservation_differences(${settledFor}::interval)`,
          )
        ).rows;
      expect(await differences("0 seconds")).toEqual([
        { kind: "stock_without_order", order_id: id, sku_id: t.y },
      ]);
      // Like the others, not before the order has rested.
      expect(await differences("15 minutes")).toEqual([]);
      await settle(t, id);
      expect((await active(id)).map((r) => [r.orderLineId, r.qty])).toEqual([[x!.id, 1]]);
      await expectReservationsMatch(owner);
    });

    it("an order that waits is found by the products it has now, not by one taken off", async () => {
      const t = await makeTenant();
      const id = await order(t, [
        [t.x, 1],
        [t.y, 1],
      ]);
      await settle(t, id);
      const [, y] = await linesOf(id);
      await edit(t, id, [{ id: y!.id }, { skuId: t.z, quantity: 1 }]);
      await settle(t, id);
      expect(await shape(id)).toEqual(AWAITING);
      const found = async (skuId: string) =>
        (
          await app.withScope(t.system, (tx) =>
            listOrdersWaitingForSku(tx, { ...t, skuId }, null, 10),
          )
        ).map((o) => o.id);
      expect([await found(t.x), await found(t.y), await found(t.z)]).toEqual([[], [id], [id]]);
    });

    it("on hold it gives back what it held, and gets its stock when it is released", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 5);
      const id = await order(t, [[t.x, 1]]);
      await settle(t, id);
      await apply(t, { orderId: id, command: { type: "hold", reason: "customer_request" } });
      const [line] = await linesOf(id);
      await edit(t, id, [{ id: line!.id, quantity: 4 }]);
      await settle(t, id);
      expect(await active(id)).toEqual([]);
      expect((await orderNow(id)).status).toBe("ON_HOLD");
      const { orderVersion } = await orderNow(id);
      await apply(t, { orderId: id, command: { type: "release" }, expectedVersion: orderVersion });
      await settle(t, id);
      expect(await shape(id)).toEqual(READY);
      expect((await active(id)).map((r) => r.qty)).toEqual([4]);
    });

    it("the database refuses a reservation for a line that was taken off", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 5);
      const id = await order(t, [
        [t.x, 1],
        [t.y, 1],
      ]);
      const [x, y] = await linesOf(id);
      await edit(t, id, [{ id: y!.id }]);
      await expect(
        asOwner(sql`insert into reservations
            (org_id, client_id, order_id, order_line_id, sku_id, warehouse_id, qty, created_at)
          values (${t.orgId}, ${t.clientId}, ${id}, ${x!.id}, ${t.x}, ${t.warehouseId}, 1, now())`),
      ).rejects.toMatchObject({ cause: { code: "PS003" } });
    });
  });

  const cancel = (t: Tenant, orderId: string) =>
    apply(t, { orderId, command: { type: "cancel" }, note: { body: "Test cancel" } });
  const hold = (t: Tenant, orderId: string) =>
    apply(t, { orderId, command: { type: "hold", reason: "customer_request" } });
  const release = async (t: Tenant, orderId: string) =>
    apply(t, {
      orderId,
      command: { type: "release" },
      expectedVersion: (await orderNow(orderId)).orderVersion,
    });
  const asks = async (t: Tenant) =>
    (await all(t)).events.filter((e) => e.type === "order.stock_needed").length;
  const takeBack = (t: Tenant, orderId: string, skuId = t.x) =>
    app.withScope(t.system, (tx) => takeBackOrderStock(tx, { orderId, skuId }));

  describe("AC-11: a cancel gives the stock back, once", () => {
    it("releases every row with one event per product, and a repeat writes nothing", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 5);
      await stock(t, t.y, 5);
      const id = await order(t, [
        [t.x, 1],
        [t.x, 2],
        [t.y, 1],
      ]);
      await settle(t, id);
      await cancel(t, id);
      expect(await settle(t, id)).toEqual({ outcome: "released", freedSkuIds: [t.x, t.y] });
      const rows = await rowsOf(id);
      expect(rows).toHaveLength(3);
      for (const row of rows) {
        expect(row).toMatchObject({ status: "released", releaseReason: "order_cancelled" });
      }
      expect(new Set(rows.map((r) => r.releasedAt!.getTime())).size).toBe(1);
      expect(await freed(t)).toEqual([t.x, t.y]);
      const before = await all(t);
      for (let i = 0; i < 4; i++) expect((await settle(t, id)).outcome).toBe("skipped");
      expect(await all(t)).toEqual(before);
    });

    it("a cancel of an order without rows writes nothing", async () => {
      const t = await makeTenant();
      const id = await order(t, [[t.x, 1]]);
      await cancel(t, id);
      const before = await all(t);
      expect((await settle(t, id)).outcome).toBe("skipped");
      expect(await all(t)).toEqual(before);
    });

    it("an order that is told short while the units go back is seen by who hands them on", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 1);
      const [first, second] = [await order(t, [[t.x, 1]]), await order(t, [[t.x, 1]])];
      await settle(t, first);
      await cancel(t, first);
      let giving: Promise<unknown> | undefined;
      await app.withScope(t.system, async (tx) => {
        expect((await settleOrderStock(tx, second)).outcome).toBe("short");
        giving = settle(t, first);
        // The release waits for the product, so its event comes after this order's answer.
        const done = await Promise.race([
          giving.then(() => "gave back"),
          new Promise((r) => setTimeout(r, 300, "waits")),
        ]);
        expect(done).toBe("waits");
      });
      await giving;
      const waiting = await app.withScope(t.system, (tx) =>
        listOrdersWaitingForSku(tx, { ...t, skuId: t.x }, null, 10),
      );
      expect(waiting.map((w) => w.id)).toEqual([second]);
    });
  });

  describe("AC-12: a hold keeps its stock", () => {
    it("a Ready order keeps the same rows through a hold and its release, and asks nothing", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 2);
      const id = await order(t, [[t.x, 2]]);
      await settle(t, id);
      const rows = await rowsOf(id);
      await hold(t, id);
      expect((await settle(t, id)).outcome).toBe("kept");
      await release(t, id);
      expect(await shape(id)).toEqual(READY);
      expect(await rowsOf(id)).toEqual(rows);
      expect(await asks(t)).toBe(0);
    });

    it("an order held without stock gets none until its release asks", async () => {
      const t = await makeTenant();
      const id = await order(t, [[t.x, 1]]);
      await settle(t, id);
      await hold(t, id);
      await stock(t, t.x, 1);
      expect((await settle(t, id)).outcome).toBe("skipped");
      expect(await numbers(t)).toMatchObject({ available: 1 });
      await release(t, id);
      expect(await asks(t)).toBe(1);
      expect((await settle(t, id)).outcome).toBe("reserved");
      expect(await shape(id)).toEqual(READY);
    });
  });

  describe("AC-13: changed items give the stock back", () => {
    const lineOf = (orderId: string) => eq(s.orderLines.orderId, orderId);

    it("a Ready order that loses its product: its units free the way for another", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 1);
      const [first, second] = [await order(t, [[t.x, 1]]), await order(t, [[t.x, 1]])];
      await settle(t, first);
      await settle(t, second);
      await app.withScope(t.scope, (tx) =>
        writeOrderFact(
          tx,
          first,
          async () => {
            await tx.update(s.orderLines).set({ skuId: null }).where(lineOf(first));
          },
          { cause: "sku_mapping" },
        ),
      );
      expect(await asks(t)).toBe(1); // though it does not want stock now
      expect(await settle(t, first)).toEqual({ outcome: "released", freedSkuIds: [t.x] });
      expect((await rowsOf(first))[0]).toMatchObject({ releaseReason: "order_changed" });
      expect((await settle(t, second)).outcome).toBe("reserved");
    });

    it("an order that still wants stock gets rows for its new lines, or the answer short", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 5);
      await stock(t, t.y, 5);
      const id = await order(t, [[t.x, 4]]);
      await settle(t, id);
      const edit = (skuId: string, quantity: number) =>
        app.withScope(t.scope, (tx) =>
          writeOrderFact(
            tx,
            id,
            async () => {
              await tx.update(s.orderLines).set({ skuId, quantity }).where(lineOf(id));
            },
            { cause: "edited" },
          ),
        );
      // Its own old units count as free for it.
      await edit(t.x, 5);
      expect(await settle(t, id)).toEqual({ outcome: "reserved", freedSkuIds: [] });
      expect(await freed(t)).toEqual([]);
      await edit(t.y, 5);
      expect(await settle(t, id)).toEqual({ outcome: "reserved", freedSkuIds: [t.x] });
      await edit(t.y, 6);
      expect(await settle(t, id)).toEqual({ outcome: "short", freedSkuIds: [t.y] });
      expect(await active(id)).toEqual([]);
      expect(await shape(id)).toEqual(AWAITING);
    });

    it("an order that falls back for its payment keeps its rows and returns without asking", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 1);
      const id = await order(t, [[t.x, 1]], {
        storeId: t.shopId,
        source: "shopify",
        sourceId: `gid-${randomUUID()}`,
        number: "#1",
        channelPaid: true,
      });
      await settle(t, id);
      const rows = await rowsOf(id);
      const pay = (channelPaid: boolean) =>
        app.withScope(t.scope, (tx) =>
          writeOrderFact(
            tx,
            id,
            async () => {
              await tx.update(s.orders).set({ channelPaid }).where(eq(s.orders.id, id));
            },
            { cause: "payment" },
          ),
        );
      await pay(false);
      expect(await shape(id)).toEqual(["NEW", "reserved", "unpaid"]);
      expect((await settle(t, id)).outcome).toBe("kept");
      await pay(true);
      expect(await shape(id)).toEqual(READY);
      expect(await rowsOf(id)).toEqual(rows);
      expect(await asks(t)).toBe(0);
    });
  });

  describe("AC-15: the shelf holds less than was promised", () => {
    it("takes everything back from an order that holds the product, on hold or not", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 6);
      await stock(t, t.y, 1);
      const older = await order(t, [[t.x, 3]]);
      const newer = await order(t, [
        [t.x, 3],
        [t.y, 1],
      ]);
      await settle(t, older);
      await settle(t, newer);
      expect((await takeBack(t, newer)).outcome).toBe("not_needed"); // 6 of 6
      await stock(t, t.x, -2);
      const product = { orgId: t.orgId, clientId: t.clientId, skuId: t.x };
      const holders = await app.withScope(t.system, (tx) => newestHoldersOfSku(tx, product, 10));
      expect(holders).toEqual([
        { orderId: newer, status: "READY_TO_SHIP" },
        { orderId: older, status: "READY_TO_SHIP" },
      ]);
      expect((await takeBack(t, newer)).outcome).toBe("taken");
      expect(await shape(newer)).toEqual(AWAITING);
      expect((await rowsOf(newer)).map((r) => [r.status, r.releaseReason])).toEqual([
        ["released", "stock_short"],
        ["released", "stock_short"],
      ]);
      expect(await freed(t)).toEqual([t.y]); // the product itself is what is short
      expect(await numbers(t)).toMatchObject({ reserved: 3, available: 1 });
      expect((await takeBack(t, newer)).outcome).toBe("skipped");

      await hold(t, older);
      await stock(t, t.x, -3);
      expect((await takeBack(t, older)).outcome).toBe("taken");
      expect(await shape(older)).toEqual(["ON_HOLD", "short", "stock_short"]);
    });

    it("a raised safety stock takes nothing back", async () => {
      const t = await makeTenant();
      await stock(t, t.x, 3);
      const id = await order(t, [[t.x, 3]]);
      await settle(t, id);
      await asOwner(sql`update skus set safety_stock = 3 where id = ${t.x}`);
      expect(await numbers(t)).toMatchObject({ reserved: 3, available: 0 });
      expect((await takeBack(t, id)).outcome).toBe("not_needed");
      expect((await settle(t, id)).outcome).toBe("kept");
    });
  });

  it("AC-14: the waiting orders of a product come oldest first, page by page", async () => {
    const t = await makeTenant();
    const ids: string[] = [];
    for (const lines of [
      [[t.x, 1]],
      [[t.y, 1]],
      [
        [t.x, 1],
        [t.x, 1],
      ],
      [
        [t.y, 1],
        [t.x, 1],
      ],
    ]) {
      ids.push(await order(t, lines as Lines));
      await settle(t, ids.at(-1)!);
    }
    await order(t, [[t.x, 1]]); // not settled, so it does not wait for stock yet
    const product = { orgId: t.orgId, clientId: t.clientId, skuId: t.x };
    const page = (after: { placedAt: string; id: string } | null) =>
      app.withScope(t.system, (tx) => listOrdersWaitingForSku(tx, product, after, 2));
    const first = await page(null);
    const second = await page(first.at(-1)!);
    expect([...first, ...second].map((o) => o.id)).toEqual([ids[0], ids[2], ids[3]]);
  });

  describe("AC-3: what the database refuses by itself", () => {
    /** A Ready order of 2 of product x, and a waiting one of 2, with 5 on the shelf. */
    async function shelf() {
      const t = await makeTenant();
      await stock(t, t.x, 5);
      const [held, waiting] = [await order(t, [[t.x, 2]]), await order(t, [[t.x, 2]])];
      await settle(t, held);
      const [line] = await owner.transaction((tx) =>
        tx.select().from(s.orderLines).where(eq(s.orderLines.orderId, waiting)),
      );
      const row = {
        orgId: t.orgId,
        clientId: t.clientId,
        orderId: waiting,
        orderLineId: line!.id,
        skuId: t.x,
        warehouseId: t.warehouseId,
        qty: 2,
        createdAt: new Date(),
      } satisfies typeof s.reservations.$inferInsert;
      const insert = (over: Partial<typeof s.reservations.$inferInsert> = {}, scope = t.system) =>
        failure(
          app.withScope(scope, async (tx) => {
            await tx.insert(s.reservations).values({ ...row, ...over });
            throw new Error("the row was taken"); // never kept
          }),
        );
      return { t, held, waiting, row, insert };
    }

    it("a raw row that keeps the rules is taken, so the refusals below are about the rule", async () => {
      const { insert } = await shelf();
      expect((await insert()).message).toBe("the row was taken");
    });

    it("PS002: more than the shelf less the safety stock", async () => {
      const { t, insert } = await shelf();
      await asOwner(sql`update skus set safety_stock = 1 where id = ${t.x}`);
      expect((await insert()).message).toBe("the row was taken"); // 4 of 4
      await asOwner(sql`update skus set safety_stock = 2 where id = ${t.x}`);
      expect((await insert()).code).toBe("PS002");
    });

    it("PS003: another product, quantity or warehouse than its order line", async () => {
      const { t, insert } = await shelf();
      const [other] = await owner.transaction((tx) =>
        tx.insert(s.warehouses).values({ orgId: t.orgId, code: "W2", name: "W2" }).returning(),
      );
      expect((await insert({ skuId: t.y })).code).toBe("PS003");
      expect((await insert({ qty: 1 })).code).toBe("PS003");
      expect((await insert({ warehouseId: other!.id })).code).toBe("PS003");
    });

    it("a second active row, a line of another order, a product of another client, bad values", async () => {
      const { t, held, insert } = await shelf();
      const [row] = await active(held);
      expect(await insert({ orderId: held, orderLineId: row!.orderLineId })).toMatchObject({
        code: "23505",
        constraint: "reservations_one_active_per_line",
      });
      expect(await insert({ orderId: held })).toMatchObject({
        code: "23503",
        constraint: "reservations_order_line_fk",
      });
      const other = await owner.transaction((tx) =>
        addClient(tx, { orgId: t.orgId, warehouseId: t.warehouseId }, "C2"),
      );
      expect(await insert({ skuId: other.x })).toMatchObject({
        code: "23503",
        constraint: "reservations_sku_fk",
      });
      expect(await insert({ qty: 0 })).toMatchObject({ constraint: "reservations_qty_check" });
      expect((await insert({ releaseReason: "stock_short" })).code).toBe("23514");
      expect((await insert({ status: "released" })).code).toBe("42501");
      const { orderLineId } = row!;
      const asReleased = (values: string) =>
        failure(
          asOwner(
            sql`update reservations set status = 'released', ${sql.raw(values)} where order_line_id = ${orderLineId}`,
          ),
        );
      expect(await asReleased("released_at = now()")).toMatchObject({
        constraint: "reservations_released_has_reason",
      });
      expect(await asReleased("release_reason = 'stock_short'")).toMatchObject({
        constraint: "reservations_released_has_time",
      });
    });

    it("a row is never deleted or rewritten, and a release is final", async () => {
      const { t, held } = await shelf();
      const run = (statement: string, scope = t.system) =>
        app.withScope(scope, (tx) => tx.execute(sql.raw(statement)));
      for (const statement of [
        "delete from reservations",
        "truncate reservations",
        "update reservations set qty = 1",
        "update reservations set sku_id = sku_id",
        "update reservations set created_at = now()",
      ]) {
        expect((await failure(run(statement))).message, statement).toMatch(/permission denied/);
      }
      expect((await failure(run("update reservations set status = 'active'"))).code).toBe("42501");
      await apply(t, { orderId: held, command: { type: "cancel" }, note: { body: "Test" } });
      expect((await settle(t, held)).outcome).toBe("released");
      const before = await rowsOf(held);
      const again = await run(
        "update reservations set status = 'released', release_reason = 'stock_short', released_at = now()",
      );
      expect(again.rowCount).toBe(0);
      expect(await rowsOf(held)).toEqual(before);
    });

    it("the relay's login reads and writes no row", async () => {
      const relay = new Client({ connectionString: tdb.relayUrl });
      await relay.connect();
      try {
        for (const statement of ["select * from reservations", "delete from reservations"]) {
          await expect(relay.query(statement)).rejects.toThrow(/permission denied/);
        }
      } finally {
        await relay.end();
      }
    });
  });

  describe("AC-28: createTestOrder", () => {
    it("gives a Ready order of a stock control client real stock and real rows", async () => {
      const t = await makeTenant();
      const made = await app.withScope(t.scope, (tx) =>
        createTestOrder(tx, dp, {
          storeId: t.storeId,
          status: "READY_TO_SHIP",
          order: {
            lines: [
              { title: "A", quantity: 2, skuId: t.x },
              { title: "B", quantity: 3, skuId: t.x },
            ],
          },
        }),
      );
      expect(made).toMatchObject({ status: "READY_TO_SHIP", stockState: "reserved" });
      expect((await active(made.id)).map((r) => r.qty)).toEqual([2, 3]);
      expect(await numbers(t)).toMatchObject({ sellableOnHand: 5, reserved: 5 });
      const short = await app.withScope(t.scope, (tx) =>
        createTestOrder(tx, dp, { storeId: t.storeId, status: "AWAITING_STOCK" }),
      );
      expect(await rowsOf(short.id)).toEqual([]);
    });

    it("names the helper when the warehouse has no default location", async () => {
      const t = await makeTenant();
      await asOwner(sql`delete from locations where org_id = ${t.orgId}`);
      await expect(
        app.withScope(t.scope, (tx) =>
          createTestOrder(tx, dp, { storeId: t.storeId, status: "READY_TO_SHIP" }),
        ),
      ).rejects.toThrow("ensureTestStockLocation");
    });
  });

  describe("AC-26: isolation, as pns_app under real scopes", () => {
    it("a client's scope reads and settles its own; another client's or org's is not found", async () => {
      const [t, other] = [await makeTenant(), await makeTenant()];
      const second = await owner.transaction(async (tx) => {
        const c = await addClient(tx, { orgId: t.orgId, warehouseId: t.warehouseId }, "C2");
        const scope: TenantScope = { ...t.scope, clientIds: [c.clientId] };
        return { ...t, ...c, scope, system: { ...scope, userId: null } };
      });
      const ids: string[] = [];
      for (const each of [t, second, other]) {
        await stock(each, each.x, 5);
        ids.push(await order(each, [[each.x, 1]]));
      }
      const [own, sibling, foreign] = ids as [string, string, string];
      for (const id of [sibling, foreign]) {
        expect((await settle(t, id)).outcome).toBe("skipped");
        expect(await shape(id)).toEqual(["NEW", "pending", "stock_pending"]);
      }
      // Another org's order stays out of reach of a scope with every client of this org.
      expect((await settle(t, foreign, { ...t.system, clientIds: "all" })).outcome).toBe("skipped");
      for (const [each, id] of [
        [t, own],
        [second, sibling],
        [other, foreign],
      ] as const) {
        expect((await settle(each, id)).outcome).toBe("reserved");
      }
      const seen = (scope: TenantScope) =>
        app.withScope(scope, async (tx) =>
          (await tx.select().from(s.reservations)).map((r) => r.orderId).sort(),
        );
      expect(await seen(t.scope)).toEqual([own]);
      expect(await seen({ ...t.scope, clientIds: "all" })).toEqual([own, sibling].sort());
      expect(await seen({ ...t.scope, clientIds: [] })).toEqual([]);
      expect(await seen(other.scope)).toEqual([foreign]);
      // Nor can a scope release or make rows of a client it does not see.
      const release = await app.withScope(t.scope, (tx) =>
        tx
          .update(s.reservations)
          .set({ status: "released", releaseReason: "stock_short", releasedAt: new Date() })
          .where(and(eq(s.reservations.orderId, sibling), eq(s.reservations.status, "active"))),
      );
      expect(release.rowCount).toBe(0);
      const { id: _id, ...row } = (await active(sibling))[0]!;
      expect(
        (await failure(app.withScope(t.scope, (tx) => tx.insert(s.reservations).values(row)))).code,
      ).toBe("42501");
      // The product itself is out of its sight, so its numbers are too.
      expect(
        await app.withScope(t.scope, (tx) =>
          readStockNumbers(tx, { warehouseId: t.warehouseId, skuIds: [second.x] }),
        ),
      ).toEqual(new Map());
    });
  });
});

// AC-4: the rows have one writer.
it("nothing outside packages/db/src/stock writes reservations", () => {
  const root = resolve(__dirname, "../../../..");
  const files = ["apps", "packages"].flatMap((top) =>
    readdirSync(join(root, top), { recursive: true, encoding: "utf8" })
      // Forward slashes on every system, so the filters below also work on Windows.
      .map((f) => join(top, f).split(sep).join("/"))
      .filter((f) => /\.(ts|tsx|mts|mjs|js|sql)$/.test(f))
      .filter((f) => !/(^|\/)(node_modules|dist|\.next|\.turbo)\//.test(f))
      .filter((f) => !/\.(test|spec)\.tsx?$/.test(f)),
  );
  const writes =
    /(?:insert|update|delete)\(\s*(?:\w+\.)*reservations\b|(?:insert\s+into|update|delete\s+from)\s+(?:only\s+)?(?:public\.)?"?reservations\b/i;
  const found = files.filter((f) => writes.test(readFileSync(join(root, f), "utf8")));
  expect(found).toEqual(["packages/db/src/stock/reservations.ts"]);
  // The pattern does see the ways it could be written.
  for (const text of [
    "tx.insert(reservations)",
    "tx\n.update(\n s.reservations)",
    'INSERT INTO "reservations" (',
    "update public.reservations set",
  ]) {
    expect(writes.test(text), text).toBe(true);
  }
});
