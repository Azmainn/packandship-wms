import { randomUUID } from "node:crypto";
import type { ImportOrderInput } from "@pns/shared";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  applyOrderCommand,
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

// Integration (spec 0019, slice 1): completing an incomplete order, as `pns_app` under a real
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

describe.skipIf(!baseUrl && !process.env.CI)("complete an incomplete order (spec 0019)", () => {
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
  const fromShop = (client: Client, order: Partial<ImportOrderInput>) =>
    newOrder(client, {
      storeId: client.shopId,
      source: "shopify",
      sourceId: `gid-${randomUUID()}`,
      number: "#1001",
      channelPaid: true,
      ...order,
    });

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
    }));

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
        action: "order.address_replaced",
        clientId: only.clientId,
        actorUserId: scope.userId,
        details: {},
        changedFields: [],
      });
      expect(JSON.stringify([events, audit])).not.toMatch(PRIVATE);
    });

    it("AC-4: an address that is complete can't be replaced", async () => {
      const { id } = await unmatched(only);
      // Said first, also when the new address has a gap.
      for (const shipTo of [COMPLETE, FULL]) {
        await refused(id, () => save(id, { shipTo }), { code: "ADDRESS_ALREADY_COMPLETE" });
      }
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

  it("AC-7: only an order in New or On hold can be completed", async () => {
    for (const [client, status] of [
      [only, "READY_TO_SHIP"],
      [stocked, "AWAITING_STOCK"],
      [only, "CANCELLED"],
    ] as const) {
      const order = { lines: tee(client) };
      const { id } = await newOrder(client, order, { status });
      const code = "ORDER_NOT_EDITABLE";
      await refused(id, () => save(id), { code });
      await refused(id, () => match(id, client.mug), { code });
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
