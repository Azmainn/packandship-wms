import { randomUUID } from "node:crypto";
import { RESOLVABLE_EXCEPTION_KINDS } from "@pns/shared";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyOrderCommand,
  cancelOrder,
  type ChangedStoreOrder,
  createDataProtection,
  Database,
  declineCancellation,
  decryptShipTo,
  failRun,
  markWebhooksChecked,
  MigratorDatabase,
  NO_COUNTS,
  readRuns,
  readSyncWindow,
  replaceOrderAddress,
  resolveException,
  saveSyncProgress,
  schema as s,
  startBackfillRun,
  startSyncRun,
  type StoreRef,
  syncStoreOrder,
  type TenantScope,
  type Tx,
} from "../index";
import { createTestDatabase, testBaseUrl, testKey } from "../testing";

// Integration (spec 0026 AC-4 to AC-8, AC-10, AC-12 to AC-15): one order brought in line with its
// store, and the runs that do it, as `pns_app` under real scopes. Made up shops and people. Skipped
// locally without a database URL, never in CI.
const baseUrl = testBaseUrl();
const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
const CONNECTED = new Date("2026-12-10T12:00:00Z");

describe.skipIf(!baseUrl && !process.env.CI)("taking over what a store changed (spec 0026)", () => {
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

  /** An org with an active, shipping only client, a product and a connected Shopify store. */
  async function makeTenant({ shippingOnly = true } = {}) {
    return owner.transaction(async (tx) => {
      const [org] = await tx
        .insert(s.organizations)
        .values({ slug: `b-${randomUUID()}`, name: "O" })
        .returning();
      const orgId = org!.id;
      const [wh] = await tx
        .insert(s.warehouses)
        .values({ orgId, code: "W1", name: "W1" })
        .returning();
      const [user] = await tx
        .insert(s.users)
        .values({ orgId, email: `${randomUUID()}@a.test`, name: "U", role: "admin" })
        .returning();
      const [client] = await tx
        .insert(s.clients)
        .values({
          orgId,
          warehouseId: wh!.id,
          code: "C1",
          name: "C1",
          status: "active",
          shippingOnly,
        })
        .returning();
      const clientId = client!.id;
      const [store] = await tx
        .insert(s.stores)
        .values({
          orgId,
          clientId,
          channel: "shopify",
          name: "Shop",
          shopDomain: `${randomUUID()}.myshopify.com`,
        })
        .returning();
      const storeId = store!.id;
      const later = new Date(Date.now() + 3_600_000);
      await tx.insert(s.storeConnections).values({
        orgId,
        clientId,
        storeId,
        appClientId: "id",
        appSecretEnc: dp.encryptField(
          "made-up",
          `${orgId}:store_connections:${storeId}:app_secret`,
        ),
        accessTokenEnc: "x",
        accessTokenExpiresAt: later,
        refreshTokenEnc: "x",
        refreshTokenExpiresAt: later,
        connectedAt: CONNECTED,
      });
      const [sku] = await tx
        .insert(s.skus)
        .values({ orgId, clientId, sku: "TEE", name: "Tee" })
        .returning();
      const ref: StoreRef = { orgId, clientId, storeId };
      return { ref, userId: user!.id, skuId: sku!.id };
    });
  }
  type Tenant = Awaited<ReturnType<typeof makeTenant>>;

  const as = <T>(t: Tenant, fn: (tx: Tx) => Promise<T>, userId: string | null = t.userId) =>
    app.withScope({ orgId: t.ref.orgId, clientIds: "all", userId }, fn);
  /** As the job imports an order: its own client only, and nobody in person. */
  const asJob = <T>(t: Tenant, fn: (tx: Tx) => Promise<T>) => {
    const scope: TenantScope = {
      orgId: t.ref.orgId,
      clientIds: [t.ref.clientId],
      userId: null,
    };
    return app.withScope(scope, fn);
  };
  const own = async <T extends Record<string, unknown>>(text: ReturnType<typeof sql>) =>
    (await owner.transaction((tx) => tx.execute<T>(text))).rows;

  let made = 0;
  const line = (id: string, over: object = {}) => ({
    title: `Tee ${id}`,
    quantity: 2,
    sourceLineId: id,
    externalVariantId: `v${id}`,
    ...over,
  });
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 20, 10, minute));
  const HOME = {
    name: "Jane Smith",
    address1: "1 Main St",
    city: "Austin",
    region: "TX",
    postalCode: "78701",
    country: "US",
  };
  const order = (over: Partial<ChangedStoreOrder> = {}): ChangedStoreOrder => ({
    source: "shopify",
    sourceId: String(++made),
    number: `#${made}`,
    placedAt: new Date("2026-12-20T09:00:00Z"),
    channelUpdatedAt: at(0),
    cancelled: false,
    shipTo: HOME,
    channelPaid: true,
    channelPaymentStatus: "PAID",
    channelHold: false,
    tags: [],
    note: null,
    lines: [line("1")],
    ...over,
  });
  const sync = (t: Tenant, input: ChangedStoreOrder) =>
    asJob(t, (tx) => syncStoreOrder(tx, dp, t.ref, input));
  /** An order that is here, as `over` says, Ready to ship when its line has a product. */
  async function here(over: Partial<ChangedStoreOrder> = {}, options = {}) {
    const t = await makeTenant(options);
    await map(t, "v1");
    const input = order(over);
    expect(await sync(t, input)).toBe("created");
    return { t, input };
  }
  const map = (t: Tenant, variantId: string) =>
    owner.transaction((tx) =>
      tx.insert(s.skuMappings).values({
        ...t.ref,
        externalProductId: "p",
        externalVariantId: variantId,
        title: "Tee",
        skuId: t.skuId,
        matchedAt: new Date(),
        lastSeenAt: new Date(),
      }),
    );
  /** Everything a sync may touch, so two of them can be compared whole. */
  const kept = (t: Tenant) =>
    owner.transaction(async (tx) => {
      const [stored] = await tx.select().from(s.orders).where(eq(s.orders.orgId, t.ref.orgId));
      const own = { orgId: t.ref.orgId };
      return {
        order: stored!,
        address: stored && decryptShipTo(dp, { ...own, orderId: stored.id }, stored),
        lines: await tx
          .select()
          .from(s.orderLines)
          .where(eq(s.orderLines.orgId, t.ref.orgId))
          .orderBy(asc(s.orderLines.lineNo)),
        history: await tx
          .select()
          .from(s.orderEvents)
          .where(eq(s.orderEvents.orgId, t.ref.orgId))
          .orderBy(asc(s.orderEvents.orderVersion)),
        notes: (
          await tx
            .select()
            .from(s.orderNotes)
            .where(eq(s.orderNotes.orgId, t.ref.orgId))
            .orderBy(asc(s.orderNotes.createdAt))
        ).map(({ id, type, authorKind, visibleToClient, bodyEnc }) => ({
          type,
          authorKind,
          visibleToClient,
          text: bodyEnc && dp.decryptField(bodyEnc, `${t.ref.orgId}:order_notes:${id}:body`),
        })),
        audit: await tx
          .select({
            action: s.auditLog.action,
            actor: s.auditLog.actorUserId,
            fields: s.auditLog.changedFields,
            details: s.auditLog.details,
          })
          .from(s.auditLog)
          .where(eq(s.auditLog.orgId, t.ref.orgId))
          .orderBy(asc(s.auditLog.occurredAt)),
        outbox: await tx
          .select({ type: s.outbox.type, payload: s.outbox.payload })
          .from(s.outbox)
          .where(eq(s.outbox.orgId, t.ref.orgId)),
        exceptions: await tx
          .select()
          .from(s.exceptions)
          .where(eq(s.exceptions.storeId, t.ref.storeId)),
      };
    });
  const setStatus = (t: Tenant, status: (typeof s.orders.$inferSelect)["status"]) =>
    owner.transaction((tx) =>
      tx.update(s.orders).set({ status }).where(eq(s.orders.orgId, t.ref.orgId)),
    );

  describe("AC-4: new, older and repeated", () => {
    it("five times is one order; what is over in the store is not brought in", async () => {
      const { t, input } = await here();
      const first = await kept(t);
      expect(first.order).toMatchObject({ status: "READY_TO_SHIP", channelUpdatedAt: at(0) });
      for (let i = 0; i < 4; i++) expect(await sync(t, input)).toBe("unchanged");
      expect(await kept(t)).toEqual(first);
      expect(await sync(t, order({ cancelled: true }))).toBe("skipped");
      expect(await sync(t, order({ lines: [] }))).toBe("skipped");
      expect(await kept(t)).toEqual(first);
    });

    it("of five jobs at once one brings it in, and the newest state wins", async () => {
      const t = await makeTenant();
      await map(t, "v1");
      const base = order();
      const states = [3, 0, 4, 1, 2].map((minute) => ({
        ...base,
        channelUpdatedAt: at(minute),
        lines: [line("1", { quantity: minute + 1 })],
      }));
      const results = await Promise.all(states.map((state) => sync(t, state)));
      expect(results.filter((r) => r === "created")).toHaveLength(1);
      const { order: stored, lines } = await kept(t);
      expect(stored.channelUpdatedAt).toEqual(at(4));
      expect(lines.map((l) => l.quantity)).toEqual([5]);
    });

    it("an older message after a newer one changes nothing", async () => {
      const { t, input } = await here();
      const newer = { ...input, channelUpdatedAt: at(5), channelPaid: false };
      expect(await sync(t, newer)).toBe("updated");
      const before = await kept(t);
      const older = {
        ...input,
        channelUpdatedAt: at(4),
        cancelled: true,
        shipTo: { ...HOME, address1: "9 Old Road" },
      };
      expect(await sync(t, older)).toBe("unchanged");
      expect(await kept(t)).toEqual(before);
    });

    it("a second change in the same second is taken too, and the same state again writes nothing", async () => {
      const { t, input } = await here({}, { shippingOnly: false });
      // Each has the time of the import: Shopify writes whole seconds.
      const states = [
        { channelPaid: false, channelPaymentStatus: "PENDING" },
        { channelPaid: true, channelPaymentStatus: "PAID" },
        { channelPaid: false, channelPaymentStatus: "REFUNDED" },
      ];
      for (const state of states) {
        expect(await sync(t, { ...input, ...state })).toBe("updated");
        const stored = await kept(t);
        expect(stored.order).toMatchObject(state);
        expect(await sync(t, { ...input, ...state })).toBe("unchanged");
        expect(await kept(t)).toEqual(stored);
      }
      for (const held of [true, false, true]) {
        await sync(t, { ...input, channelHold: held });
        expect((await kept(t)).order.channelHold).toBe(held);
      }
      for (const address1 of ["2 Side St", "3 Side St", "2 Side St"]) {
        await sync(t, { ...input, shipTo: { ...HOME, address1 } });
        expect((await kept(t)).address?.address1).toBe(address1);
      }
      for (const quantity of [3, 4, 3]) {
        await sync(t, { ...input, lines: [line("1", { quantity })] });
        expect((await kept(t)).lines.map((l) => l.quantity)).toEqual([quantity]);
      }
      const over = { ...input, cancelled: true };
      expect(await sync(t, over)).toBe("updated");
      const last = await kept(t);
      expect(last.order).toMatchObject({
        status: "ON_HOLD",
        holdReason: "cancellation_requested",
        channelUpdatedAt: at(0),
      });
      expect(await sync(t, over)).toBe("unchanged");
      expect(await kept(t)).toEqual(last);
    });

    it("an order without a time is older, and one that only changed in time moves it only", async () => {
      const { t, input } = await here();
      await own(sql`update orders set channel_updated_at = null where org_id = ${t.ref.orgId}`);
      const before = await kept(t);
      expect(await sync(t, input)).toBe("updated");
      const after = await kept(t);
      expect(after.order.channelUpdatedAt).toEqual(at(0));
      expect(after.history).toEqual(before.history);
      expect(after.notes).toEqual([]);
      expect(after.order.orderVersion).toBe(before.order.orderVersion);
    });

    it("a paused store and an archived client take nothing, and bad input leaves nothing", async () => {
      const { t, input } = await here();
      const before = await kept(t);
      const next = { ...input, channelUpdatedAt: at(1), channelPaid: false };
      for (const bad of [
        { ...next, shipTo: { ...HOME, country: "Canada" } },
        { ...next, lines: [line("1", { quantity: 1.5 })] },
        { ...next, lines: [{ title: "No id", quantity: 1 }] },
      ]) {
        await expect(sync(t, bad)).rejects.toMatchObject({ code: "ORDER_INPUT_INVALID" });
      }
      await own(sql`update stores set status = 'paused' where id = ${t.ref.storeId}`);
      await expect(sync(t, next)).rejects.toMatchObject({ code: "STORE_NOT_ACTIVE" });
      await own(sql`update stores set status = 'active' where id = ${t.ref.storeId}`);
      await own(
        sql`update clients set status = 'archived', archived_at = now() where id = ${t.ref.clientId}`,
      );
      await expect(sync(t, next)).rejects.toMatchObject({ code: "CLIENT_ARCHIVED" });
      expect(await kept(t)).toEqual(before);
    });
  });

  describe("AC-5: payment and the store's hold", () => {
    it("paid later becomes Ready to ship, refunded falls back to New", async () => {
      const { t, input } = await here({ channelPaid: false, channelPaymentStatus: "PENDING" });
      expect((await kept(t)).order).toMatchObject({
        status: "NEW",
        readinessBlockers: ["unpaid"],
      });
      const paid = { ...input, channelPaid: true, channelPaymentStatus: "PAID" };
      await sync(t, { ...paid, channelUpdatedAt: at(1) });
      expect((await kept(t)).order.status).toBe("READY_TO_SHIP");
      const refunded = { ...input, channelPaymentStatus: "REFUNDED", channelUpdatedAt: at(2) };
      await sync(t, refunded);
      const { order: stored, history, notes } = await kept(t);
      expect(stored).toMatchObject({
        status: "NEW",
        channelPaid: false,
        channelPaymentStatus: "REFUNDED",
      });
      expect(history.slice(-2)).toMatchObject([
        { cause: "payment", toStatus: "READY_TO_SHIP", actorKind: "system" },
        { cause: "payment", toStatus: "NEW", actorKind: "system" },
      ]);
      expect(notes).toEqual([]);
    });

    it("held in the store leaves Ready to ship and comes back", async () => {
      const { t, input } = await here();
      await sync(t, { ...input, channelHold: true, channelUpdatedAt: at(1) });
      expect((await kept(t)).order).toMatchObject({
        status: "NEW",
        readinessBlockers: ["channel_hold"],
      });
      await sync(t, { ...input, channelUpdatedAt: at(2) });
      const { order: stored, history } = await kept(t);
      expect(stored.status).toBe("READY_TO_SHIP");
      expect(history.slice(-2)).toMatchObject([
        { cause: "store_change", toStatus: "NEW" },
        { cause: "store_change", toStatus: "READY_TO_SHIP" },
      ]);
    });

    it.each(["CANCELLED", "PROCESSING", "SHIPPED"] as const)(
      "after %s it is kept without a recheck",
      async (status) => {
        const { t, input } = await here();
        await setStatus(t, status);
        const before = await kept(t);
        const late = { channelPaid: false, channelPaymentStatus: "REFUNDED", channelHold: true };
        await sync(t, { ...input, ...late, channelUpdatedAt: at(1) });
        const after = await kept(t);
        expect(after.order).toMatchObject({ status, ...late });
        expect(after.history).toEqual(before.history);
        expect(after.exceptions).toEqual([]);
      },
    );
  });

  describe("AC-6: the address", () => {
    const MOVED = { ...HOME, address1: "77 New Street", phone: "+15125550123" };

    it("the store's new one replaces ours, with a note, and the email stays", async () => {
      const { t, input } = await here({ shipTo: { ...HOME, email: "jane@example.test" } });
      const before = await kept(t);
      await sync(t, { ...input, shipTo: MOVED, channelUpdatedAt: at(1) });
      const after = await kept(t);
      expect(after.address).toMatchObject({
        address1: "77 New Street",
        phone: "+15125550123",
        email: "jane@example.test",
      });
      expect(after.order.shipToEmailBidx).toBe(before.order.shipToEmailBidx);
      expect(after.order.channelAddressHash).not.toBe(before.order.channelAddressHash);
      expect(after.order.status).toBe("READY_TO_SHIP");
      expect(after.history.at(-1)).toMatchObject({
        cause: "edited",
        changedParts: ["address"],
      });
      expect(after.notes).toEqual([
        {
          type: "internal",
          authorKind: "system",
          visibleToClient: false,
          text: "Address changed in the store",
        },
      ]);
      expect(after.audit.find((a) => a.action === "order.address_changed")).toEqual({
        action: "order.address_changed",
        actor: null,
        fields: ["address1", "phone"],
        details: {},
      });
      expect(after.outbox.filter((e) => e.type === "order.edited")).toHaveLength(1);
    });

    it("one fixed here survives until the store's own changes", async () => {
      const { t, input } = await here({ shipTo: { ...HOME, address1: "1 Mian St" } });
      const { order: stored } = await kept(t);
      await as(t, (tx) =>
        replaceOrderAddress(tx, dp, {
          orderId: stored.id,
          shipTo: HOME,
          expectedVersion: stored.orderVersion,
          requestKey: "k",
        }),
      );
      await sync(t, { ...input, channelPaymentStatus: "PAID", channelUpdatedAt: at(1) });
      expect((await kept(t)).address?.address1).toBe("1 Main St");
      expect((await kept(t)).notes).toEqual([]);
      await sync(t, { ...input, shipTo: MOVED, channelUpdatedAt: at(2) });
      expect((await kept(t)).address?.address1).toBe("77 New Street");
      // The store takes over what was fixed here: nothing changed for us.
      const moved = await kept(t);
      await as(t, (tx) =>
        replaceOrderAddress(tx, dp, {
          orderId: stored.id,
          shipTo: HOME,
          expectedVersion: moved.order.orderVersion,
          requestKey: "k2",
        }),
      );
      const fixed = await kept(t);
      await sync(t, { ...input, shipTo: HOME, channelUpdatedAt: at(3) });
      const last = await kept(t);
      expect(last.notes).toEqual(fixed.notes);
      expect(last.history).toEqual(fixed.history);
      expect(last.order.channelAddressHash).not.toBe(fixed.order.channelAddressHash);
    });

    it("over the area line the stock is asked for again; an incomplete one waits in New", async () => {
      const { t, input } = await here({}, { shippingOnly: false });
      const { order: stored } = await kept(t);
      await own(sql`update orders set stock_state = 'reserved' where id = ${stored.id}`);
      const abroad = { ...HOME, country: "CA", region: "ON", postalCode: "K1A 0B1" };
      await sync(t, { ...input, shipTo: abroad, channelUpdatedAt: at(1) });
      const away = await kept(t);
      expect(away.order).toMatchObject({ status: "NEW", stockState: "pending" });
      expect(away.order.readinessBlockers).toContain("outside_area");
      expect(away.outbox.map((e) => e.type)).toContain("order.stock_needed");
      await sync(t, { ...input, shipTo: { country: "US" }, channelUpdatedAt: at(2) });
      const none = await kept(t);
      expect(none.order.readinessBlockers).toContain("address_incomplete");
      expect(none.address?.name).toBeNull();
    });

    it.each(["PROCESSING", "SHIPPED", "DELIVERED"] as const)(
      "in %s the order keeps its address, and one open row says so",
      async (status) => {
        const { t, input } = await here();
        await setStatus(t, status);
        const moved = { ...input, shipTo: MOVED, channelUpdatedAt: at(1) };
        expect(await sync(t, moved)).toBe("updated");
        const after = await kept(t);
        expect(after.address?.address1).toBe("1 Main St");
        expect(after.notes).toEqual([]);
        expect(after.exceptions).toMatchObject([
          {
            kind: "items_changed_in_store",
            sourceRef: input.sourceId,
            orderId: after.order.id,
            timesSeen: 1,
            details: { errorCode: "ADDRESS_CHANGED" },
            resolvedAt: null,
          },
        ]);
        // Ids and codes only.
        expect(JSON.stringify(after.exceptions)).not.toContain(MOVED.address1);
        // Every poll asks for the newest change again: it counts once, and stays done.
        expect(await sync(t, moved)).toBe("unchanged");
        await own(sql`update exceptions set resolved_at = now() where store_id = ${t.ref.storeId}`);
        const done = await kept(t);
        expect(await sync(t, moved)).toBe("unchanged");
        expect(await kept(t)).toEqual(done);
        // The next one is a new thing to look at.
        const again = { ...MOVED, address1: "77 Third Ave" };
        await sync(t, { ...input, shipTo: again, channelUpdatedAt: at(2) });
        const open = async () => (await kept(t)).exceptions.filter((e) => e.resolvedAt === null);
        expect(await open()).toMatchObject([{ details: { errorCode: "ADDRESS_CHANGED" } }]);
        // The items too, within the same second: still one row, which says both.
        const both = { ...input, shipTo: again, lines: [line("1", { quantity: 9 })] };
        expect(await sync(t, { ...both, channelUpdatedAt: at(2) })).toBe("updated");
        expect(await open()).toMatchObject([
          { timesSeen: 2, details: { errorCode: "ITEMS_AND_ADDRESS_CHANGED" } },
        ]);
      },
    );

    it("an order in work that has the store's new address already is not listed; one that comes back takes it", async () => {
      const { t, input } = await here();
      await setStatus(t, "PROCESSING");
      await sync(t, {
        ...input,
        channelPaymentStatus: "PARTIALLY_REFUNDED",
        channelUpdatedAt: at(1),
      });
      expect((await kept(t)).exceptions).toEqual([]);
      const moved = { ...input, shipTo: MOVED, channelUpdatedAt: at(2) };
      await sync(t, moved);
      await setStatus(t, "READY_TO_SHIP");
      expect(await sync(t, moved)).toBe("updated");
      expect((await kept(t)).address?.address1).toBe(MOVED.address1);
    });
  });

  describe("AC-7: over in the store", () => {
    it.each([
      ["cancelled", { cancelled: true }, "Cancelled in the store"],
      ["fulfilled", { lines: [] }, "Fulfilled in the store"],
    ])("%s: a Ready order is held for staff with its lines kept, once", async (_, over, text) => {
      const { t, input } = await here();
      const gone = {
        ...input,
        ...over,
        channelPaid: false,
        channelPaymentStatus: "REFUNDED",
        shipTo: { ...HOME, address1: "9 Other Road" },
      };
      await sync(t, { ...gone, channelUpdatedAt: at(1) });
      const held = await kept(t);
      expect(held.order).toMatchObject({
        status: "ON_HOLD",
        holdReason: "cancellation_requested",
        heldBy: null,
        channelPaid: false,
      });
      expect(held.address?.address1).toBe("1 Main St");
      expect(held.lines).toMatchObject([{ quantity: 2, removedAt: null }]);
      expect(held.notes).toEqual([
        { type: "cancellation_request", authorKind: "system", visibleToClient: true, text },
      ]);
      expect(held.audit.at(-1)).toMatchObject({
        action: "order.held",
        actor: null,
        details: { reason: "cancellation_requested" },
      });
      // It is asked once: also after another change, and after staff declined.
      await sync(t, { ...gone, channelUpdatedAt: at(2) });
      expect((await kept(t)).notes).toHaveLength(1);
      const { orderVersion, id } = (await kept(t)).order;
      await as(t, (tx) =>
        declineCancellation(tx, dp, {
          orderId: id,
          expectedVersion: orderVersion,
          requestKey: "no",
          reason: "Still wanted",
        }),
      );
      const declined = await kept(t);
      expect(declined.order.holdReason).not.toBe("cancellation_requested");
      await sync(t, { ...gone, channelUpdatedAt: at(3) });
      const last = await kept(t);
      expect(last.notes).toEqual(declined.notes);
      expect(last.order).toMatchObject({
        status: declined.order.status,
        channelUpdatedAt: at(3),
      });
    });

    it("takes the place of an earlier hold; staff confirm it, and then nothing more happens", async () => {
      const { t, input } = await here({ channelPaid: false });
      const id = (await kept(t)).order.id;
      await as(t, (tx) =>
        applyOrderCommand(tx, {
          orderId: id,
          command: { type: "hold", reason: "address_problem" },
        }),
      );
      await sync(t, { ...input, cancelled: true, channelUpdatedAt: at(1) });
      const held = (await kept(t)).order;
      expect(held.holdReason).toBe("cancellation_requested");
      await as(t, (tx) =>
        cancelOrder(tx, dp, { orderId: id, expectedVersion: held.orderVersion, requestKey: "yes" }),
      );
      const before = await kept(t);
      expect(before.order.status).toBe("CANCELLED");
      await sync(t, { ...input, cancelled: true, lines: [], channelUpdatedAt: at(2) });
      const after = await kept(t);
      expect(after.history).toEqual(before.history);
      expect(after.exceptions).toEqual([]);
    });

    it("in work it is left alone and put on the list", async () => {
      const { t, input } = await here();
      await setStatus(t, "PROCESSING");
      await sync(t, { ...input, cancelled: true, channelUpdatedAt: at(1) });
      const after = await kept(t);
      expect(after.order.status).toBe("PROCESSING");
      expect(after.exceptions).toMatchObject([
        { kind: "items_changed_in_store", details: { errorCode: "ORDER_CANCELLED" } },
      ]);
    });
  });

  describe("AC-8: items", () => {
    it("added, taken off and another quantity: ours follow, with the product of the mapping", async () => {
      const { t, input } = await here(
        { lines: [line("1"), line("2"), line("3")] },
        { shippingOnly: false },
      );
      await map(t, "v4");
      const lines = [line("1", { quantity: 5, title: "Renamed" }), line("3"), line("4"), line("5")];
      await sync(t, { ...input, lines, channelUpdatedAt: at(1) });
      const after = await kept(t);
      expect(
        after.lines.map((l) => [
          l.sourceLineId,
          l.quantity,
          l.title,
          l.skuId,
          l.removedAt !== null,
        ]),
      ).toEqual([
        ["1", 5, "Tee 1", t.skuId, false],
        ["2", 2, "Tee 2", null, true],
        ["3", 2, "Tee 3", null, false],
        ["4", 2, "Tee 4", t.skuId, false],
        ["5", 2, "Tee 5", null, false],
      ]);
      expect(after.history.at(-1)).toMatchObject({ cause: "edited", changedParts: ["lines"] });
      expect(after.notes).toEqual([
        {
          type: "internal",
          authorKind: "system",
          visibleToClient: false,
          text: "Items changed in the store",
        },
      ]);
      expect(after.audit.find((a) => a.action === "order.lines_changed")).toMatchObject({
        action: "order.lines_changed",
        details: { added: 2, removed: 1, quantityChanged: 1 },
      });
      // The line that was taken off counts as none: the same list again is no change.
      await sync(t, { ...input, lines, channelUpdatedAt: at(2) });
      expect((await kept(t)).notes).toHaveLength(1);
    });

    it("another quantity asks for the stock again", async () => {
      const { t, input } = await here({}, { shippingOnly: false });
      const { order: stored } = await kept(t);
      await own(sql`update orders set stock_state = 'reserved' where id = ${stored.id}`);
      await sync(t, {
        ...input,
        lines: [line("1", { quantity: 7 })],
        channelUpdatedAt: at(1),
      });
      const after = await kept(t);
      expect(after.order.stockState).toBe("pending");
      expect(after.outbox.filter((e) => e.type === "order.stock_needed")).not.toEqual([]);
    });

    it.each(["PROCESSING", "SHIPPED", "DELIVERED"] as const)(
      "in %s the order is left alone, and one open row says so",
      async (status) => {
        const { t, input } = await here();
        await setStatus(t, status);
        const before = await kept(t);
        for (const minute of [1, 2]) {
          const lines = [line("1", { quantity: 2 + minute })];
          await sync(t, { ...input, lines, channelUpdatedAt: at(minute) });
        }
        const after = await kept(t);
        expect(after.lines).toEqual(before.lines);
        expect(after.exceptions).toMatchObject([
          {
            kind: "items_changed_in_store",
            sourceRef: input.sourceId,
            orderId: before.order.id,
            timesSeen: 2,
            details: { errorCode: "ITEMS_CHANGED" },
            resolvedAt: null,
          },
        ]);
      },
    );
  });

  describe("AC-10 to AC-14: runs", () => {
    const start = (t: Tenant, kind: "poll" | "manual" = "poll") =>
      as(t, (tx) =>
        startSyncRun(tx, t.ref, { kind, startedBy: kind === "manual" ? t.userId : null }),
      );
    const connectionOf = async (t: Tenant) =>
      (
        await owner.transaction((tx) =>
          tx.select().from(s.storeConnections).where(eq(s.storeConnections.storeId, t.ref.storeId)),
        )
      )[0]!;
    const runOf = async (t: Tenant) =>
      (await as(t, (tx) => readRuns(tx, t.ref.storeId, { limit: 1 })))[0];
    const savedWith = (
      t: Tenant,
      run: { id: string; kind: string },
      over: Partial<Parameters<typeof saveSyncProgress>[3]>,
    ) =>
      as(
        t,
        (tx) =>
          saveSyncProgress(
            tx,
            t.ref,
            { runId: run.id, kind: run.kind as "poll" },
            { through: null, counts: { ...NO_COUNTS }, done: false, ...over },
          ),
        null,
      );

    it("one at a time per store; only a person's start is in the audit log", async () => {
      const t = await makeTenant();
      const both = await Promise.allSettled([start(t), start(t, "manual")]);
      expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(both.find((r) => r.status === "rejected")).toMatchObject({
        reason: { code: "SYNC_RUNNING" },
      });
      const run = (await runOf(t))!;
      await savedWith(t, run, { done: true });
      expect((await connectionOf(t)).lastPollAt).not.toBeNull();
      const other = await makeTenant();
      const poll = await start(other);
      expect((await kept(other)).audit).toEqual([]);
      expect((await kept(other)).outbox).toEqual([
        {
          type: "store.sync_requested",
          payload: { storeId: other.ref.storeId, runId: poll.id, kind: "poll" },
        },
      ]);
      await savedWith(other, poll, { done: true });
      await start(other, "manual");
      expect((await kept(other)).audit).toMatchObject([
        { action: "store.sync_requested", actor: other.userId },
      ]);
    });

    it("only for an active store with a token", async () => {
      const t = await makeTenant();
      for (const status of ["paused", "disconnected"]) {
        await own(
          sql`update stores set status = ${status},
                 archived_at = case when ${status} = 'archived' then now() end
               where id = ${t.ref.storeId}`,
        );
        await expect(start(t), status).rejects.toMatchObject({ code: "STORE_NOT_CONNECTED" });
      }
      expect(await runOf(t)).toBeUndefined();
    });

    it("asks from the connection on, then from ten minutes before the place, which never goes back", async () => {
      const t = await makeTenant();
      const first = await start(t);
      const window = (run: { id: string; kind: string }) =>
        as(t, (tx) => readSyncWindow(tx, t.ref, { runId: run.id, kind: run.kind as "poll" }), null);
      expect(await window(first)).toEqual(CONNECTED);
      const counts = { ...NO_COUNTS, created: 2, alreadyThere: 1, skipped: 1 };
      await savedWith(t, first, { through: at(30), counts });
      await savedWith(t, first, { through: at(20), counts: { ...NO_COUNTS, unreadable: 1 } });
      await savedWith(t, first, { done: true });
      expect((await connectionOf(t)).syncedThrough).toEqual(at(30));
      expect(await runOf(t)).toMatchObject({ status: "done", seen: 5, created: 2, unreadable: 1 });
      expect(await window(first)).toBeUndefined();
      expect(await savedWith(t, first, { done: true })).toBe(false);
      expect(await window(await start(t))).toEqual(at(20));
      await as(t, (tx) => markWebhooksChecked(tx, t.ref.storeId), null);
      expect((await connectionOf(t)).webhooksCheckedAt).not.toBeNull();
    });

    it("either kind fails as one open row, and the next good one of either ends it", async () => {
      const t = await makeTenant();
      const synced = async () =>
        (
          await own<{ at: string | null }>(
            sql`select last_synced_at::text as at from stores where id = ${t.ref.storeId}`,
          )
        )[0]!.at;
      for (const kind of ["poll", "manual"] as const) {
        const run = await start(t, kind);
        await as(
          t,
          (tx) => failRun(tx, t.ref, { runId: run.id, kind, errorCode: "UNAVAILABLE" }),
          null,
        );
      }
      expect((await kept(t)).exceptions).toMatchObject([
        { kind: "store_sync_failed", sourceRef: "sync", timesSeen: 2, resolvedAt: null },
      ]);
      expect(await synced()).toBeNull();
      const good = await start(t, "manual");
      await savedWith(t, good, { done: true });
      expect((await kept(t)).exceptions[0]!.resolvedAt).not.toBeNull();
      expect(await synced()).not.toBeNull();
      // A run that a person's own act ended is no failure to look at.
      const quiet = await start(t);
      await as(
        t,
        (tx) =>
          failRun(tx, t.ref, {
            runId: quiet.id,
            kind: "poll",
            errorCode: "STORE_NOT_ACTIVE",
            quiet: true,
          }),
        null,
      );
      expect((await kept(t)).exceptions).toHaveLength(1);
      expect(await runOf(t)).toMatchObject({ status: "failed", errorCode: "STORE_NOT_ACTIVE" });
    });

    it("a backfill's failure is another row", async () => {
      const t = await makeTenant();
      const [today] = await own<{ day: string }>(
        sql`select (now() at time zone 'America/New_York')::date::text as day`,
      );
      const backfill = await as(t, (tx) =>
        startBackfillRun(tx, t.ref, { fromDate: today!.day, startedBy: t.userId }),
      );
      await as(
        t,
        (tx) => failRun(tx, t.ref, { runId: backfill.id, kind: "backfill", errorCode: "X" }),
        null,
      );
      const run = await start(t);
      await savedWith(t, run, { done: true });
      expect((await kept(t)).exceptions).toMatchObject([
        { sourceRef: "backfill", resolvedAt: null },
      ]);
    });
  });

  describe("AC-15: done by a person", () => {
    it("the kinds no run ends, once, with who did it; the others refuse", async () => {
      const t = await makeTenant();
      const add = async (kind: string) =>
        (
          await own<{ id: string }>(
            sql`insert into exceptions (org_id, client_id, store_id, kind, source_ref)
                values (${t.ref.orgId}, ${t.ref.clientId}, ${t.ref.storeId}, ${kind}, 'x') returning id`,
          )
        )[0]!.id;
      const resolve = (id: string) => as(t, (tx) => resolveException(tx, id, t.userId));
      for (const kind of RESOLVABLE_EXCEPTION_KINDS) {
        const id = await add(kind);
        const done = await resolve(id);
        expect(done).toMatchObject({ kind, resolvedBy: t.userId });
        expect(await resolve(id)).toEqual(done);
      }
      for (const kind of ["store_sync_failed", "store_disconnected"]) {
        const id = await add(kind);
        await expect(resolve(id), kind).rejects.toMatchObject({ code: "RESOLVES_ITSELF" });
      }
      expect((await kept(t)).audit.map((a) => [a.action, a.details])).toEqual(
        RESOLVABLE_EXCEPTION_KINDS.map((kind) => [
          "exception.resolved",
          { kind, storeId: t.ref.storeId },
        ]),
      );
      const other = await makeTenant();
      const id = await add("webhook_dead");
      expect(await as(other, (tx) => resolveException(tx, id, other.userId))).toBeUndefined();
    });

    it("any kind once the store is archived or disconnected (M6)", async () => {
      for (const status of ["archived", "disconnected"]) {
        const t = await makeTenant();
        await own(
          sql`update stores set status = ${status},
                 archived_at = case when ${status} = 'archived' then now() end
               where id = ${t.ref.storeId}`,
        );
        for (const kind of ["store_sync_failed", "store_disconnected"]) {
          const id = (
            await own<{ id: string }>(
              sql`insert into exceptions (org_id, client_id, store_id, kind, source_ref)
                values (${t.ref.orgId}, ${t.ref.clientId}, ${t.ref.storeId}, ${kind}, 'x') returning id`,
            )
          )[0]!.id;
          const done = await as(t, (tx) => resolveException(tx, id, t.userId));
          expect(done, `${status} ${kind}`).toMatchObject({ kind, resolvedBy: t.userId });
        }
      }
    });
  });
});
