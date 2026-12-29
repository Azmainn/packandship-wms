import { randomUUID } from "node:crypto";
import { ORDER_STATUSES } from "@pns/domain";
import type { ImportOrderInput, OrderLinesInput, SourceLine } from "@pns/shared";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  applyOrderCommand,
  changeOrderLines,
  createDataProtection,
  Database,
  decryptShipTo,
  matchOrderLine,
  MigratorDatabase,
  replaceOrderAddress,
  schema as s,
  shipToSearch,
  type TenantScope,
  writeOrderFact,
} from "../index";
import { createTestDatabase, createTestOrder, testBaseUrl, testKey } from "../testing";

// Integration (specs 0019 and 0028): completing and editing an order, as `pns_app` under a real
// scope. Skipped locally without a database URL, never in CI.
const baseUrl = testBaseUrl();
const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });

const NO_ZIP = {
  name: "Jane Quillfeather",
  company: "Quillfeather Works",
  address1: "1 Zebulon St",
  city: "Austin",
  region: "TX",
  phone: "512-555-0142",
};
const FULL = { name: " Ann Fernsby ", address1: "9 Marlow Rd", city: "Dallas", region: "texas" };
const COMPLETE = { ...FULL, postalCode: "752010001" };
const PRIVATE = /quillfeather|zebulon|555-0142|fernsby|marlow|75201/i;

describe.skipIf(!baseUrl && !process.env.CI)("edit an order (specs 0019 and 0028)", () => {
  let tdb: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: MigratorDatabase;
  let app: Database;
  let orgId: string;
  let scope: TenantScope;
  /** Active and shipping only. */
  let only: Awaited<ReturnType<typeof makeClient>>;
  /** Active, and we hold its stock. */
  let stocked: Awaited<ReturnType<typeof makeClient>>;
  let warehouseId: string;

  async function makeClient(code: string, shippingOnly: boolean) {
    return owner.transaction(async (tx) => {
      const [c] = await tx
        .insert(s.clients)
        .values({ orgId, warehouseId, code, name: code, status: "active", shippingOnly })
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
      const sku = async (name: string, status: "active" | "archived" = "active") => {
        const archivedAt = status === "archived" ? new Date() : null;
        const [row] = await tx
          .insert(s.skus)
          .values({ orgId, clientId, sku: name.toUpperCase(), name, status, archivedAt })
          .returning();
        return row!.id;
      };
      return {
        clientId,
        storeId: manual!.id,
        shopId: shop!.id,
        tee: await sku("Tee"),
        mug: await sku("Mug"),
        old: await sku("Old", "archived"),
      };
    });
  }

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 4, applicationName: "t" });
    app = new Database({ connectionString: tdb.appUrl, poolMax: 6, applicationName: "t" });
    await owner.transaction(async (tx) => {
      const [org] = await tx
        .insert(s.organizations)
        .values({ slug: `o-${randomUUID()}`, name: "O" })
        .returning();
      orgId = org!.id;
      const [wh] = await tx
        .insert(s.warehouses)
        .values({ orgId, code: "W1", name: "W1" })
        .returning();
      warehouseId = wh!.id;
      const [user] = await tx
        .insert(s.users)
        .values({ orgId, email: `${randomUUID()}@a.test`, name: "U", role: "admin" })
        .returning();
      scope = { orgId, clientIds: "all", userId: user!.id };
    });
    only = await makeClient("ONLY", true);
    stocked = await makeClient("STOCK", false);
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  type Client = typeof only;
  type Options = Partial<Parameters<typeof createTestOrder>[2]>;
  const newOrder = (client: Client, order: Partial<ImportOrderInput>, options: Options = {}) =>
    app.withScope(scope, (tx) =>
      createTestOrder(tx, dp, { storeId: client.storeId, ...options, order }),
    );
  /** A line with a product, so that only the address is missing. */
  const tee = (client: Client) => [{ title: "Tee", quantity: 2, skuId: client.tee }];
  const TYPED = { title: "Blue mug, large", quantity: 3, externalSku: "THEIRS-1" };
  const noZip = (client: Client, options: Options = {}) =>
    newOrder(client, { shipTo: NO_ZIP, lines: tee(client) }, options);
  const unmatched = (client: Client, options: Options = {}) =>
    newOrder(client, { lines: [TYPED] }, options);
  /** From the client's own shop: paid, and its number is the shop's. */
  const fromShop = (client: Client, order: Partial<ImportOrderInput>, options: Options = {}) =>
    newOrder(
      client,
      {
        storeId: client.shopId,
        source: "shopify",
        sourceId: `gid-${randomUUID()}`,
        number: "#1001",
        channelPaid: true,
        ...order,
      },
      options,
    );
  const READY = { status: "READY_TO_SHIP" } as const;

  const read = (orderId: string) =>
    owner.transaction(async (tx) => ({
      order: (await tx.select().from(s.orders).where(eq(s.orders.id, orderId)))[0]!,
      lines: await tx
        .select()
        .from(s.orderLines)
        .where(eq(s.orderLines.orderId, orderId))
        .orderBy(asc(s.orderLines.lineNo)),
      events: await tx
        .select()
        .from(s.orderEvents)
        .where(eq(s.orderEvents.orderId, orderId))
        .orderBy(asc(s.orderEvents.orderVersion)),
      audit: (
        await tx
          .select()
          .from(s.auditLog)
          .where(eq(s.auditLog.targetId, orderId))
          .orderBy(asc(s.auditLog.id))
      ).filter((row) => row.action !== "order.imported"),
      asks: (
        await tx.select().from(s.outbox).where(eq(s.outbox.type, "order.stock_needed"))
      ).filter(({ payload }) => (payload as { orderId: string }).orderId === orderId),
      edited: (await tx.select().from(s.outbox).where(eq(s.outbox.type, "order.edited")))
        .map(({ payload }) => payload as { orderId: string })
        .filter((payload) => payload.orderId === orderId),
    }));
  /** As the owner, behind the guard: no command makes these statuses in Phase 1. */
  const setStatus = (orderId: string, status: (typeof ORDER_STATUSES)[number]) =>
    owner.transaction((tx) => tx.update(s.orders).set({ status }).where(eq(s.orders.id, orderId)));
  /** What spec 0028 AC-1 answers, by status; the rest is over. */
  const REFUSED = {
    PROCESSING: "ORDER_IN_PROCESS",
    SHIPPED: "ORDER_HAS_ACTIVE_LABEL",
    PARTIALLY_SHIPPED: "ORDER_HAS_ACTIVE_LABEL",
    DELIVERED: "ORDER_NOT_EDITABLE",
    CANCELLED: "ORDER_NOT_EDITABLE",
    RETURN_IN_PROGRESS: "ORDER_NOT_EDITABLE",
  } as const;

  type AddressInput = Parameters<typeof replaceOrderAddress>[2];
  type LineInput = Parameters<typeof matchOrderLine>[1];
  const save = async (orderId: string, over: Partial<AddressInput> = {}) => {
    const expectedVersion = over.expectedVersion ?? (await read(orderId)).order.orderVersion;
    return app.withScope(scope, (tx) =>
      replaceOrderAddress(tx, dp, {
        orderId,
        shipTo: COMPLETE,
        requestKey: randomUUID(),
        ...over,
        expectedVersion,
      }),
    );
  };
  const match = async (orderId: string, skuId: string, over: Partial<LineInput> = {}) => {
    const { order, lines } = await read(orderId);
    return app.withScope(scope, (tx) =>
      matchOrderLine(tx, {
        orderId,
        lineId: lines.at(-1)!.id,
        skuId,
        expectedVersion: order.orderVersion,
        requestKey: randomUUID(),
        ...over,
      }),
    );
  };
  type Live = Awaited<ReturnType<typeof read>>["lines"];
  /** A person's list of the items, made from the lines the order has now. */
  const setLines = async (
    orderId: string,
    list: (live: Live) => readonly Partial<OrderLinesInput["lines"][number]>[],
    over: { expectedVersion?: number; requestKey?: string } = {},
    as: TenantScope = scope,
  ) => {
    const { order, lines } = await read(orderId);
    return app.withScope(as, (tx) =>
      changeOrderLines(tx, {
        orderId,
        expectedVersion: order.orderVersion,
        requestKey: randomUUID(),
        ...over,
        lines: list(lines.filter((l) => l.removedAt === null)).map((line) => ({ ...line })),
      }),
    );
  };
  const MUG = { sourceLineId: "gid-2", title: "Mug", quantity: 1 } as const;
  /** What the store holds now, as its sync writes it. */
  const sync = (orderId: string, sourceLines: readonly SourceLine[]) =>
    app.withScope({ ...scope, userId: null }, (tx) =>
      changeOrderLines(tx, { orderId, sourceLines }),
    );
  /** The save is refused with this code and leaves the order as it was. */
  const refused = async (orderId: string, attempt: () => Promise<unknown>, expected: object) => {
    const before = await read(orderId);
    await expect(attempt()).rejects.toMatchObject(expected);
    expect(await read(orderId)).toEqual(before);
  };

  describe("the address", () => {
    it("AC-3, AC-9, AC-10: a complete address replaces all of it and the order is Ready", async () => {
      const { id } = await noZip(only);
      const { order, repeated } = await save(id);
      expect(repeated).toBe(false);
      expect(order).toMatchObject({
        status: "READY_TO_SHIP",
        orderVersion: 2,
        readinessBlockers: [],
        addressProblems: [],
        shipToCountry: "US",
        // Not sent, so gone, though it held a value before.
        shipToCompanyEnc: null,
        shipToPhoneEnc: null,
        shipToPhoneBidx: null,
      });
      expect(decryptShipTo(dp, { orgId, orderId: id }, order)).toEqual({
        name: "Ann Fernsby",
        company: null,
        address1: "9 Marlow Rd",
        address2: null,
        city: "Dallas",
        region: "TX",
        postalCode: "75201-0001",
        email: null,
        phone: null,
        country: "US",
      });
      // The search hashes moved along.
      expect(order.shipToNameBidx).toContain(shipToSearch.nameWord(dp, orgId, "fernsby"));
      expect(order.shipToNameBidx).not.toContain(shipToSearch.nameWord(dp, orgId, "quillfeather"));
      expect(order.shipToCityBidx).toBe(shipToSearch.city(dp, orgId, "dallas"));
      expect(order.shipToPostalCodeBidx).toBe(shipToSearch.postalCode(dp, orgId, "75201-0001"));

      const { events, audit } = await read(id);
      expect(events).toHaveLength(2);
      expect(events[1]).toMatchObject({
        command: "recheck",
        cause: "edited",
        fromStatus: "NEW",
        toStatus: "READY_TO_SHIP",
        orderVersion: 2,
        actorUserId: scope.userId,
      });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        action: "order.address_changed",
        clientId: only.clientId,
        actorUserId: scope.userId,
        details: {},
        changedFields: ["name", "company", "address1", "city", "postal_code", "phone"],
      });
      // Spec 0028 AC-5: the part is on the event, and the other modules hear of it once.
      expect(events[1]!.changedParts).toEqual(["address"]);
      const { edited } = await read(id);
      expect(edited).toEqual([{ orderId: id, version: 2, changedParts: ["address"] }]);
      expect(JSON.stringify([events, audit, edited])).not.toMatch(PRIVATE);
    });

    it("0028 AC-2, AC-7: a complete one is replaced too, for every source, and is kept nowhere", async () => {
      const manual = await newOrder(only, { lines: tee(only) }, READY);
      const shop = await fromShop(only, { lines: tee(only) }, READY);
      // Nothing writes the store's hash before spec 0022 PR 2, so it is set by hand.
      const channelAddressHash = "hash-of-the-stores-address";
      await owner.transaction((tx) =>
        tx.update(s.orders).set({ channelAddressHash }).where(eq(s.orders.id, shop.id)),
      );
      for (const { id } of [manual, shop]) {
        const before = await read(id);
        const { order } = await save(id);
        expect(order).toMatchObject({
          status: "READY_TO_SHIP",
          orderVersion: before.order.orderVersion + 1,
          channelAddressHash: before.order.channelAddressHash,
        });
        expect(decryptShipTo(dp, { orgId, orderId: id }, order).address1).toBe("9 Marlow Rd");
        const { events, asks } = await read(id);
        expect(events.at(-1)).toMatchObject({ changedParts: ["address"], cause: "edited" });
        // The items are the same and so is the area: nothing is asked of the stock.
        expect(asks).toEqual(before.asks);
        await refused(id, () => save(id, { shipTo: FULL }), { code: "ADDRESS_INCOMPLETE" });
      }
      expect((await read(shop.id)).order.channelAddressHash).toBe(channelAddressHash);
    });

    it("0028 AC-2, AC-6: from another country into the warehouse's own, and its stock is asked for", async () => {
      const abroad = { ...COMPLETE, country: "CA" };
      const { id } = await newOrder(stocked, { shipTo: abroad, lines: tee(stocked) });
      const before = await read(id);
      expect(before.order).toMatchObject({
        shipToCountry: "CA",
        addressProblems: [],
        readinessBlockers: ["outside_area", "stock_pending"],
      });
      const { order } = await save(id);
      expect(order).toMatchObject({
        shipToCountry: "US",
        stockState: "pending",
        readinessBlockers: ["stock_pending"],
      });
      const after = await read(id);
      expect(after.asks).toHaveLength(before.asks.length + 1);
      expect(after.audit[0]!.changedFields).toEqual(["country"]);
    });

    it("0028 AC-2: the country is the warehouse's, not a constant", async () => {
      const [wh] = await owner.transaction((tx) =>
        tx
          .insert(s.warehouses)
          .values({ orgId, code: "W2", name: "W2", country: "CA" })
          .returning({ id: s.warehouses.id }),
      );
      const { id } = await noZip(only);
      await owner.transaction((tx) =>
        tx.update(s.orders).set({ warehouseId: wh!.id }).where(eq(s.orders.id, id)),
      );
      expect((await save(id)).order).toMatchObject({
        shipToCountry: "CA",
        status: "READY_TO_SHIP",
      });
    });

    it("0028 AC-5: the address that is there already writes nothing, and one that can't be read is replaced", async () => {
      const { id } = await noZip(only);
      await save(id);
      const before = await read(id);
      expect(await save(id)).toEqual({ order: before.order, repeated: false });
      expect(await read(id)).toEqual(before);

      await owner.transaction((tx) =>
        tx.update(s.orders).set({ shipToNameEnc: "damaged" }).where(eq(s.orders.id, id)),
      );
      const { order } = await save(id);
      expect(decryptShipTo(dp, { orgId, orderId: id }, order).name).toBe("Ann Fernsby");
      const sizes = (await read(id)).audit.map(({ changedFields }) => changedFields.length);
      expect(sizes.sort((x, y) => x - y)).toEqual([6, 10]);
    });

    it("AC-4: a new address with a gap is refused with its codes and no value", async () => {
      const { id } = await noZip(only);
      await refused(id, () => save(id, { shipTo: { ...FULL, city: "  ", region: "Zebulon" } }), {
        code: "ADDRESS_INCOMPLETE",
        problems: ["city_missing", "region_invalid", "postal_code_missing"],
        message: "Order edit refused: ADDRESS_INCOMPLETE",
      });
    });

    it("AC-4: an address never checked is completed by saving it unchanged", async () => {
      const { id } = await newOrder(only, { lines: [TYPED] });
      await owner.transaction((tx) =>
        tx
          .update(s.orders)
          .set({ addressProblems: ["not_checked"] })
          .where(eq(s.orders.id, id)),
      );
      const { order } = await read(id);
      const { country: _country, ...same } = decryptShipTo(dp, { orgId, orderId: id }, order);
      expect((await save(id, { shipTo: same })).order).toMatchObject({
        status: "NEW",
        addressProblems: [],
        readinessBlockers: ["sku_unmapped"],
      });
    });

    it("AC-9: for a client whose stock we hold, the save asks for stock once", async () => {
      const { id } = await noZip(stocked);
      expect((await read(id)).asks).toEqual([]);
      expect((await save(id)).order).toMatchObject({
        status: "NEW",
        stockState: "pending",
        readinessBlockers: ["stock_pending"],
      });
      expect((await read(id)).asks).toHaveLength(1);
    });

    it("AC-7: an order of a sales channel is accepted too", async () => {
      const { id } = await fromShop(only, { shipTo: NO_ZIP, lines: tee(only) });
      expect((await save(id)).order.status).toBe("READY_TO_SHIP");
    });
  });

  describe("a typed line", () => {
    it("AC-5, AC-9: gets a product and nothing else; its client's stock is asked for once", async () => {
      const { id } = await unmatched(stocked);
      const before = await read(id);
      expect(before.asks).toEqual([]);
      const { order } = await match(id, stocked.mug);
      expect(order).toMatchObject({
        status: "NEW",
        stockState: "pending",
        readinessBlockers: ["stock_pending"],
        orderVersion: 2,
      });
      const after = await read(id);
      expect(after.lines).toEqual([
        { ...before.lines[0]!, skuId: stocked.mug, updatedAt: expect.anything() as unknown },
      ]);
      expect(after.lines[0]).toMatchObject({ title: TYPED.title, quantity: 3, lineNo: 1 });
      expect(after.asks).toHaveLength(1);
      expect(after.events).toHaveLength(2);
      expect(after.audit).toHaveLength(1);
      expect(after.audit[0]).toMatchObject({
        action: "order.line_matched",
        clientId: stocked.clientId,
        details: { lineId: before.lines[0]!.id, skuId: stocked.mug },
      });
    });

    it("AC-9: one save per gap; the last one makes the order Ready", async () => {
      const { id } = await newOrder(only, { shipTo: NO_ZIP, lines: [...tee(only), TYPED] });
      expect((await save(id)).order).toMatchObject({
        status: "NEW",
        readinessBlockers: ["sku_unmapped"],
      });
      expect((await match(id, only.mug)).order).toMatchObject({
        status: "READY_TO_SHIP",
        orderVersion: 3,
      });
    });

    it("AC-9: two typed lines: the first match is in the history though the order still waits", async () => {
      const { id } = await newOrder(only, { lines: [TYPED, { title: "Tee", quantity: 1 }] });
      const { lines } = await read(id);
      expect((await match(id, only.mug, { lineId: lines[0]!.id })).order).toMatchObject({
        orderVersion: 2,
        readinessBlockers: ["sku_unmapped"],
      });
      expect((await match(id, only.tee)).order.status).toBe("READY_TO_SHIP");
    });

    it("AC-6: refuses another order's line, a matched one, and a store's", async () => {
      const { id } = await newOrder(only, { shipTo: NO_ZIP, lines: tee(only) });
      const foreign = (await read((await unmatched(only)).id)).lines[0]!.id;
      for (const lineId of [foreign, randomUUID()]) {
        await refused(id, () => match(id, only.mug, { lineId }), { code: "LINE_NOT_FOUND" });
      }
      await refused(id, () => match(id, only.mug), { code: "LINE_ALREADY_MATCHED" });
      const shop = await fromShop(only, { lines: [TYPED] });
      await refused(shop.id, () => match(shop.id, only.mug), { code: "LINE_MATCH_NOT_ALLOWED" });
      // The source is said before the product the line already has.
      const matched = await fromShop(only, { shipTo: NO_ZIP, lines: tee(only) });
      await refused(matched.id, () => match(matched.id, only.mug), {
        code: "LINE_MATCH_NOT_ALLOWED",
      });
      // The line comes first, then the source.
      await refused(shop.id, () => match(shop.id, only.mug, { lineId: foreign }), {
        code: "LINE_NOT_FOUND",
      });
    });

    it("AC-6: refuses a product of another client, an archived one, and one on the order", async () => {
      const { id } = await newOrder(only, { lines: [...tee(only), TYPED] });
      for (const [skuId, code] of [
        [stocked.mug, "SKU_NOT_FOUND"],
        [randomUUID(), "SKU_NOT_FOUND"],
        [only.old, "SKU_NOT_ACTIVE"],
        [only.tee, "SKU_ON_ORDER"],
      ] as const) {
        await refused(id, () => match(id, skuId), { code });
      }
    });
  });

  it("AC-7: only an order in New or On hold gets a product for a typed line", async () => {
    for (const [client, status] of [
      [only, "READY_TO_SHIP"],
      [stocked, "AWAITING_STOCK"],
      [only, "CANCELLED"],
    ] as const) {
      const { id } = await newOrder(client, { lines: tee(client) }, { status });
      await refused(id, () => match(id, client.mug), { code: "ORDER_NOT_EDITABLE" });
    }
  });

  it("0028 AC-1: every status has its answer, for the address and for the items", async () => {
    const editable = { NEW: only, READY_TO_SHIP: only, ON_HOLD: only, AWAITING_STOCK: stocked };
    for (const [status, client] of Object.entries(editable)) {
      const lines = status === "NEW" ? [...tee(client), TYPED] : tee(client);
      const { id } = await newOrder(client, { lines }, { status: status as keyof typeof editable });
      expect((await read(id)).order.status).toBe(status);
      const { orderVersion } = (await save(id)).order;
      const { order } = await setLines(id, (now) => [{ id: now[0]!.id, quantity: 9 }]);
      expect(order.orderVersion, status).toBe(orderVersion + 1);
    }
    const others = ORDER_STATUSES.filter((status) => !(status in editable));
    expect([...others].sort()).toEqual(Object.keys(REFUSED).sort());
    const { id } = await newOrder(only, { lines: tee(only) }, READY);
    const shop = await fromShop(only, { lines: tee(only) }, READY);
    for (const status of others) {
      const refusal = { code: REFUSED[status as keyof typeof REFUSED] };
      await setStatus(id, status);
      await setStatus(shop.id, status);
      await refused(id, () => save(id), refusal);
      await refused(id, () => setLines(id, (now) => [{ id: now[0]!.id, quantity: 3 }]), refusal);
      await refused(shop.id, () => sync(shop.id, [{ ...MUG, quantity: 3 }]), refusal);
    }
  });

  describe("the items (spec 0028)", () => {
    it("AC-3 to AC-5: keeps, resizes, adds and takes off, in one version", async () => {
      const lines = [...tee(only), TYPED, { title: "Cap", quantity: 1, sourceLineId: "7" }];
      const { id } = await newOrder(only, { lines });
      const before = await read(id);
      const [first, second, third] = before.lines;
      const { order, repeated } = await setLines(id, () => [
        { id: first!.id, quantity: 5 },
        { skuId: only.mug, quantity: 4 },
        { id: third!.id },
      ]);
      expect([repeated, order.orderVersion, order.placedAt]).toEqual([
        false,
        2,
        before.order.placedAt,
      ]);
      const after = await read(id);
      expect(
        after.lines.map((l) => [l.lineNo, l.title, l.quantity, l.skuId, !l.removedAt]),
      ).toEqual([
        [1, "Tee", 5, only.tee, true],
        [2, TYPED.title, 3, null, false],
        [3, "Cap", 1, null, true],
        // Named after its product, under the next number.
        [4, "Mug", 4, only.mug, true],
      ]);
      expect(after.lines[1]).toMatchObject({
        ...second!,
        removedAt: expect.any(Date) as Date,
        updatedAt: expect.anything() as unknown,
      });
      expect(after.events).toHaveLength(2);
      expect(after.events[1]).toMatchObject({
        command: "recheck",
        cause: "edited",
        changedParts: ["lines"],
        orderVersion: 2,
        actorUserId: scope.userId,
      });
      expect(after.audit).toHaveLength(1);
      expect(after.audit[0]).toMatchObject({
        action: "order.lines_changed",
        clientId: only.clientId,
        changedFields: ["quantity"],
        details: { added: 1, removed: 1, quantityChanged: 1 },
      });
      expect(after.edited).toEqual([{ orderId: id, version: 2, changedParts: ["lines"] }]);

      // A number is never used twice, also when the last line is the one that goes.
      const now = await setLines(id, (live) => [...live.slice(0, 2).map((l) => ({ id: l.id }))]);
      expect(now.order.orderVersion).toBe(3);
      await setLines(id, (live) => [{ id: live[0]!.id }, { skuId: only.mug, quantity: 1 }]);
      expect((await read(id)).lines.map((l) => [l.lineNo, !l.removedAt])).toEqual([
        [1, true],
        [2, false],
        [3, false],
        [4, false],
        [5, true],
      ]);
      expect((await read(id)).order.status).toBe("READY_TO_SHIP");
    });

    it("AC-4: taking off the line without a product opens the gate, and it can't come back", async () => {
      const { id } = await newOrder(only, { lines: [TYPED, ...tee(only)] });
      const typed = (await read(id)).lines[0]!;
      expect((await setLines(id, (now) => [{ id: now[1]!.id }])).order.status).toBe(
        "READY_TO_SHIP",
      );
      // A line that is gone can be neither named, matched, nor brought back.
      const gone = { code: "LINE_NOT_FOUND" };
      await refused(id, () => setLines(id, () => [{ id: typed.id }]), gone);
      const hold = { type: "hold", reason: "customer_request" } as const;
      await app.withScope(scope, (tx) => applyOrderCommand(tx, { orderId: id, command: hold }));
      await refused(id, () => match(id, only.mug, { lineId: typed.id }), gone);
      // Its product may be ordered again, on a line of its own.
      await setLines(id, () => [{ skuId: only.tee, quantity: 1 }]);
    });

    it("AC-3, AC-10: refuses what may not be on the order, and writes nothing", async () => {
      const { id } = await newOrder(only, { lines: [...tee(only), TYPED] });
      const foreign = (await read((await unmatched(only)).id)).lines[0]!.id;
      const keep = (now: Live) => now.map((l) => ({ id: l.id }));
      const add = (skuId: string) => (now: Live) => [...keep(now), { skuId, quantity: 1 }];
      for (const [list, code] of [
        [() => [{ id: foreign }], "LINE_NOT_FOUND"],
        [add(stocked.mug), "SKU_NOT_FOUND"],
        [add(randomUUID()), "SKU_NOT_FOUND"],
        [add(only.old), "SKU_NOT_ACTIVE"],
        [add(only.tee), "SKU_ON_ORDER"],
        [
          () => [
            { skuId: only.mug, quantity: 1 },
            { skuId: only.mug, quantity: 2 },
          ],
          "SKU_ON_ORDER",
        ],
      ] as const) {
        await refused(id, () => setLines(id, list), { code });
      }
      // The writer checks the list itself, whoever calls it: a line is kept or added, nothing
      // else, each is named once, and one is left.
      for (const [list, fields] of [
        [() => [], ["lines"]],
        [() => [{ skuId: only.mug }], ["lines.0.quantity"]],
        [() => [{ quantity: 1 }], ["lines.0.skuId"]],
        [(now: Live) => [{ id: now[0]!.id, skuId: only.mug }], ["lines.0.skuId"]],
        [
          (now: Live) => [
            { id: now[0]!.id, quantity: 1 },
            { id: now[0]!.id, quantity: 2 },
          ],
          ["lines.1.id"],
        ],
        [(now: Live) => [{ id: now[0]!.id, quantity: 0 }], ["lines.0.quantity"]],
      ] as const) {
        await refused(id, () => setLines(id, list), { code: "ORDER_INPUT_INVALID", fields });
      }
      const shop = await fromShop(only, { lines: tee(only) }, READY);
      await refused(shop.id, () => setLines(shop.id, () => [{ id: foreign }]), {
        code: "ITEMS_CHANGE_IN_STORE",
      });
      const hidden = { ...scope, clientIds: [stocked.clientId] };
      await refused(id, () => setLines(id, keep, {}, hidden), { code: "ORDER_NOT_FOUND" });
    });

    it("AC-3: an order from a file with one product on two lines is saved; a new pair is not", async () => {
      const { id } = await newOrder(
        only,
        {
          source: "csv",
          lines: [...tee(only), ...tee(only), { ...tee(only)[0]!, skuId: only.mug }],
        },
        READY,
      );
      const { orderVersion } = (await read(id)).order;
      const { order } = await setLines(id, ([one, two, mug]) => [
        { id: one!.id },
        { id: two!.id, quantity: 4 },
        { id: mug!.id },
      ]);
      expect([order.status, order.orderVersion]).toEqual(["READY_TO_SHIP", orderVersion + 1]);
      const live = (await read(id)).lines.map((l) => [l.skuId, l.quantity]);
      expect(live).toEqual([
        [only.tee, 2],
        [only.tee, 4],
        [only.mug, 2],
      ]);
      for (const skuId of [only.tee, only.mug]) {
        await refused(
          id,
          () => setLines(id, (now) => [...now.map((l) => ({ id: l.id })), { skuId, quantity: 1 }]),
          { code: "SKU_ON_ORDER" },
        );
      }
      // With both gone the product is free again.
      await setLines(id, (now) => [{ id: now[2]!.id }, { skuId: only.tee, quantity: 6 }]);
    });

    it("AC-5: the list that is there already writes nothing; the version and the key guard the rest", async () => {
      const { id } = await newOrder(only, { lines: tee(only) }, READY);
      const before = await read(id);
      const [line] = before.lines;
      for (const same of [{ id: line!.id }, { id: line!.id, quantity: 2 }]) {
        expect(await setLines(id, () => [same])).toEqual({ order: before.order, repeated: false });
      }
      expect(await read(id)).toEqual(before);

      const seen = { expectedVersion: before.order.orderVersion };
      const requestKey = randomUUID();
      const send = (over: object) => setLines(id, () => [{ id: line!.id, quantity: 7 }], over);
      const [one, two] = await Promise.allSettled([
        send({ ...seen, requestKey }),
        send({ ...seen, requestKey: randomUUID() }),
      ]);
      const outcomes = [one, two].map((r) => r.status).sort();
      expect(outcomes).toEqual(["fulfilled", "rejected"]);
      const lost = [one, two].find((r) => r.status === "rejected") as PromiseRejectedResult;
      expect(lost.reason).toMatchObject({
        code: "ORDER_VERSION_CONFLICT",
        currentVersion: before.order.orderVersion + 1,
      });
      const after = await read(id);
      expect(after.events).toHaveLength(before.events.length + 1);
      expect([after.audit.length, after.edited.length]).toEqual([1, 1]);
      // The key of the one that was kept answers again, whatever version it names.
      const kept = after.events.at(-1)!.requestKey!.replace("edit:lines:", "");
      expect((await send({ ...seen, requestKey: kept })).repeated).toBe(true);
      expect(await read(id)).toEqual(after);
    });

    it("AC-8: a store's list goes through the same writer, as the system and without a version", async () => {
      const line = { title: "Tee", quantity: 2, skuId: only.tee, sourceLineId: "gid-1" };
      const { id } = await fromShop(only, { lines: [line, { ...MUG, skuId: only.mug }] }, READY);
      const { order } = await sync(id, [
        // Its product is the business of the mapping: a line that stays keeps the one it has.
        { sourceLineId: "gid-1", title: "Tee", quantity: 6 },
        {
          sourceLineId: "gid-3",
          title: "Cap",
          quantity: 1,
          externalSku: "CAP",
          externalVariantId: "33",
        },
        { sourceLineId: "gid-4", title: "Tee again", quantity: 1, skuId: only.tee },
      ]);
      expect(order).toMatchObject({ status: "NEW", readinessBlockers: ["sku_unmapped"] });
      const after = await read(id);
      expect(
        after.lines.map((l) => [
          l.sourceLineId,
          l.quantity,
          l.skuId,
          l.externalVariantId,
          !l.removedAt,
        ]),
      ).toEqual([
        ["gid-1", 6, only.tee, null, true],
        ["gid-2", 1, only.mug, null, false],
        ["gid-3", 1, null, "33", true],
        ["gid-4", 1, only.tee, null, true],
      ]);
      expect(after.events.at(-1)).toMatchObject({
        actorKind: "system",
        requestKey: null,
        changedParts: ["lines"],
      });
      expect(after.audit.at(-1)).toMatchObject({
        action: "order.lines_changed",
        actorKind: "system",
        details: { added: 2, removed: 1, quantityChanged: 1 },
      });
      // A line that comes back is a new one, under the id the store knows it by.
      await sync(id, [MUG]);
      const back = await read(id);
      expect(back.lines.filter((l) => l.sourceLineId === "gid-2").map((l) => !l.removedAt)).toEqual(
        [false, true],
      );
      expect(await sync(id, [MUG])).toMatchObject({ repeated: false });
      expect(await read(id)).toEqual(back);

      for (const [lines, field] of [
        [[], "lines"],
        [[MUG, MUG], "lines.1.sourceLineId"],
        [[{ ...MUG, quantity: 0 }], "lines.0.quantity"],
      ] as const) {
        const code = "ORDER_INPUT_INVALID";
        await refused(id, () => sync(id, lines), { code, fields: [field] });
      }
      await refused(id, () => sync(id, [{ ...MUG, sourceLineId: "x", skuId: stocked.mug }]), {
        code: "SKU_NOT_FOUND",
      });
      const manual = await newOrder(only, { lines: tee(only) }, READY);
      await expect(sync(manual.id, [MUG])).rejects.toThrow("no source lines");
    });
  });

  it("the database refuses changed parts it does not know, and on any event but an edit", async () => {
    const { id } = await noZip(only);
    for (const statement of [
      sql`update order_events set changed_parts = '{price}' where order_id = ${id}`,
      sql`update order_events set changed_parts = '{lines}' where order_id = ${id}`,
    ]) {
      await expect(owner.transaction((tx) => tx.execute(statement))).rejects.toThrow();
    }
  });

  it("AC-7, AC-9: a held order is completed and stays held", async () => {
    const { id } = await newOrder(
      only,
      { shipTo: NO_ZIP, lines: [TYPED] },
      { status: "ON_HOLD", holdReason: "address_problem" },
    );
    const { order: before } = await read(id);
    await save(id);
    await match(id, only.mug);
    const { order } = await read(id);
    const holdOf = ({ status, holdReason, heldAt, heldBy }: typeof order) => ({
      status,
      holdReason,
      heldAt,
      heldBy,
    });
    expect(holdOf(order)).toEqual(holdOf(before));
    expect(order).toMatchObject({ readinessBlockers: [], orderVersion: 4 });
  });

  describe("AC-8: the version and the key", () => {
    it("a version that moved on is refused with the current one, before any other rule", async () => {
      const { id } = await noZip(only);
      const stale = { expectedVersion: 7 };
      const expected = { code: "ORDER_VERSION_CONFLICT", currentVersion: 1 };
      await refused(id, () => save(id, { ...stale, shipTo: {} }), expected);
      await refused(id, () => match(id, only.mug, stale), expected);
    });

    it.each(["in a row", "at once"])("the same save 5 times %s is one", async (how) => {
      const address = await noZip(only);
      const typed = await unmatched(only);
      const requestKey = randomUUID();
      for (const [id, send] of [
        [address.id, () => save(address.id, { requestKey, expectedVersion: 1 })],
        [typed.id, () => match(typed.id, only.mug, { requestKey, expectedVersion: 1 })],
      ] as const) {
        const answers: boolean[] = [];
        const all = [1, 2, 3, 4, 5];
        if (how === "at once") {
          answers.push(...(await Promise.all(all.map(send))).map((r) => r.repeated));
        } else for (const _ of all) answers.push((await send()).repeated);
        expect(answers.sort()).toEqual([false, true, true, true, true]);
        const { order, events, audit } = await read(id);
        expect([order.orderVersion, events.length, audit.length]).toEqual([2, 2, 1]);
      }
    });

    it("5 saves at once with 5 keys and one version: one wins, four conflict", async () => {
      const { id } = await noZip(only);
      const results = await Promise.allSettled(
        [1, 2, 3, 4, 5].map(() => save(id, { expectedVersion: 1 })),
      );
      const failed = results.flatMap((r) => (r.status === "rejected" ? [r.reason as unknown] : []));
      expect(failed).toHaveLength(4);
      for (const error of failed) {
        expect(error).toMatchObject({ code: "ORDER_VERSION_CONFLICT", currentVersion: 2 });
      }
      const { order, events, audit } = await read(id);
      expect([order.orderVersion, events.length, audit.length]).toEqual([2, 2, 1]);
    });

    it("one key for the address and then for a line is two saves", async () => {
      const { id } = await newOrder(only, { shipTo: NO_ZIP, lines: [TYPED] });
      const requestKey = randomUUID();
      await save(id, { requestKey });
      const { lines } = await read(id);
      // An id in capitals names the same line and makes the same key.
      const lineId = lines[0]!.id.toUpperCase();
      expect((await match(id, only.mug, { requestKey, lineId })).repeated).toBe(false);
      expect((await match(id, only.mug, { requestKey })).repeated).toBe(true);
      const { events } = await read(id);
      expect(events.map((e) => e.requestKey)).toEqual([
        null,
        `edit:address:${requestKey}`,
        `edit:line:${lines[0]!.id}:${requestKey}`,
      ]);
    });

    it("a refused save stores no key, so the same key may come again corrected", async () => {
      const { id } = await noZip(only);
      const requestKey = randomUUID();
      await refused(id, () => save(id, { requestKey, shipTo: FULL }), {
        code: "ADDRESS_INCOMPLETE",
      });
      expect((await save(id, { requestKey })).repeated).toBe(false);
    });
  });

  describe("AC-2: the guard of writeOrderFact", () => {
    const fact = (
      orderId: string,
      guard?: Parameters<typeof writeOrderFact>[4],
      cause: "edited" | "payment" = "edited",
    ) => {
      const write = vi.fn(() => Promise.resolve());
      const done = app.withScope(scope, (tx) =>
        writeOrderFact(tx, orderId, write, { cause }, guard),
      );
      return { write, done };
    };

    it("without one: no version is compared and no key is stored", async () => {
      const { id } = await noZip(only);
      for (const expected of [2, 3]) {
        const { write, done } = fact(id);
        expect(await done).toMatchObject({
          repeated: false,
          rechecked: true,
          order: { orderVersion: expected },
          event: { requestKey: null },
        });
        expect(write).toHaveBeenCalledTimes(1);
      }
    });

    it("a write that reports no change ends without a recheck (spec 0028 AC-5)", async () => {
      const { id } = await noZip(only);
      const before = await read(id);
      const nothing = () => Promise.resolve({ changedParts: [] });
      const result = await app.withScope(scope, (tx) =>
        writeOrderFact(tx, id, nothing, { cause: "edited" }, { requestKey: "t:none" }),
      );
      expect(result).toMatchObject({ event: null, rechecked: false, repeated: false });
      expect(await read(id)).toEqual(before);
    });

    it("a stored key answers with its event and the order as it is now; `write` never runs", async () => {
      const { id } = await noZip(only);
      const guard = { expectedVersion: 1, requestKey: "t:1" };
      const first = await fact(id, guard).done;
      expect(first).toMatchObject({ repeated: false, event: { requestKey: "t:1" } });
      await fact(id).done;
      const again = fact(id, guard);
      expect(await again.done).toMatchObject({
        repeated: true,
        rechecked: true,
        event: { id: first.event!.id },
        order: { orderVersion: 3 },
      });
      expect(again.write).not.toHaveBeenCalled();
    });

    it("a key of another cause or another command is refused; `write` never runs", async () => {
      const { id } = await noZip(only);
      await fact(id, { requestKey: "t:1" }).done;
      await app.withScope(scope, (tx) =>
        applyOrderCommand(tx, {
          orderId: id,
          command: { type: "hold", reason: "address_problem" },
          requestKey: "t:hold",
        }),
      );
      for (const [requestKey, cause] of [
        ["t:1", "payment"],
        ["t:hold", "edited"],
      ] as const) {
        const { write, done } = fact(id, { requestKey }, cause);
        await expect(done).rejects.toMatchObject({ code: "ORDER_REQUEST_KEY_CONFLICT" });
        expect(write).not.toHaveBeenCalled();
      }
    });

    it("another version is refused before `write` runs, on a settled order too", async () => {
      const { id } = await noZip(only);
      const cancelled = await newOrder(only, {}, { status: "CANCELLED" });
      for (const orderId of [id, cancelled.id]) {
        const { write, done } = fact(orderId, { expectedVersion: 9 });
        await expect(done).rejects.toMatchObject({ code: "ORDER_VERSION_CONFLICT" });
        expect(write).not.toHaveBeenCalled();
      }
      const settled = fact(cancelled.id, { expectedVersion: 2 }, "payment");
      expect(await settled.done).toMatchObject({ rechecked: false, repeated: false, event: null });
    });
  });
});
