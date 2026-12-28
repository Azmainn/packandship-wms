import { randomUUID } from "node:crypto";
import { HOLD_REASONS, type HoldReason } from "@pns/domain";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addOrderNote,
  applyOrderCommand,
  cancelOrder,
  createDataProtection,
  Database,
  declineCancellation,
  MigratorDatabase,
  readOrderNotes,
  releaseOrder,
  schema as s,
  settleOrderStock,
  type TenantScope,
  type Tx,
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

// Integration (spec 0023): the staff answers to a client's cancellation request, as `pns_app`
// under real scopes. Skipped locally without a database URL, never in CI.
const baseUrl = testBaseUrl();
const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
const WORDS = "Please stop this one, the customer changed their mind";
const RETURNED = "Hold put back after a declined cancellation request";
const DECLINED = "Cancellation declined: Already packed";

describe.skipIf(!baseUrl && !process.env.CI)("cancellation requests (spec 0023)", () => {
  let tdb: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: MigratorDatabase;
  let app: Database;
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let other: typeof t;

  /** An org with one active client, under stock control, and one user per side. */
  const makeTenant = () =>
    owner.transaction(async (tx) => {
      const [org] = await tx
        .insert(s.organizations)
        .values({ slug: `ca-${randomUUID()}`, name: "O" })
        .returning();
      const orgId = org!.id;
      const [wh] = await tx
        .insert(s.warehouses)
        .values({ orgId, code: "W1", name: "W1" })
        .returning();
      await ensureTestStockLocation(tx, wh!);
      const [client] = await tx
        .insert(s.clients)
        .values({ orgId, warehouseId: wh!.id, code: "C1", name: "C1", status: "active" })
        .returning();
      const clientId = client!.id;
      const [store] = await tx
        .insert(s.stores)
        .values({ orgId, clientId, channel: "manual", name: "Manual and CSV" })
        .returning();
      await tx.insert(s.skus).values({ orgId, clientId, sku: "TEE", name: "Tee" });
      const user = async (role: "supervisor" | "client_admin") => {
        const [u] = await tx
          .insert(s.users)
          .values({ orgId, email: `${randomUUID()}@a.test`, name: role, role, status: "active" })
          .returning();
        await tx.insert(s.userScopes).values({
          orgId,
          userId: u!.id,
          ...(role === "client_admin" ? { clientId } : { warehouseId: wh!.id }),
        });
        return { orgId, clientIds: [clientId], userId: u!.id } satisfies TenantScope;
      };
      return {
        storeId: store!.id,
        staff: await user("supervisor"),
        other: await user("supervisor"),
        client: await user("client_admin"),
        system: { orgId, clientIds: [clientId], userId: null } satisfies TenantScope,
      };
    });

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 4, applicationName: "t" });
    app = new Database({ connectionString: tdb.appUrl, poolMax: 6, applicationName: "t" });
    t = await makeTenant();
    other = await makeTenant();
  }, 60_000);

  afterAll(async () => {
    if (owner) {
      await expectLedgerMatches(owner);
      await expectReservationsMatch(owner);
    }
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  /** Everything about one order, read as the owner, so nothing is hidden. */
  const stored = (orderId: string) =>
    owner.transaction(async (tx) => ({
      order: (await tx.select().from(s.orders).where(eq(s.orders.id, orderId)))[0]!,
      events: await tx
        .select()
        .from(s.orderEvents)
        .where(eq(s.orderEvents.orderId, orderId))
        .orderBy(asc(s.orderEvents.orderVersion)),
      notes: await tx
        .select()
        .from(s.orderNotes)
        .where(eq(s.orderNotes.orderId, orderId))
        .orderBy(asc(s.orderNotes.id)),
      audit: await tx
        .select()
        .from(s.auditLog)
        .where(eq(s.auditLog.targetId, orderId))
        .orderBy(asc(s.auditLog.id)),
      reservations: await tx
        .select()
        .from(s.reservations)
        .where(eq(s.reservations.orderId, orderId)),
    }));
  type Stored = Awaited<ReturnType<typeof stored>>;
  const version = async (orderId: string) => (await stored(orderId)).order.orderVersion;
  const newOrder = (options: Partial<Parameters<typeof createTestOrder>[2]> = {}) =>
    app.withScope(t.staff, (tx) => createTestOrder(tx, dp, { storeId: t.storeId, ...options }));
  const hold = (scope: TenantScope, orderId: string, reason: HoldReason, body?: string) =>
    app.withScope(scope, (tx) =>
      applyOrderCommand(tx, { orderId, command: { type: "hold", reason }, note: { body } }, dp),
    );
  const request = (orderId: string, words = WORDS) =>
    hold(t.client, orderId, "cancellation_requested", words);
  const release = async (orderId: string) => {
    const expectedVersion = await version(orderId);
    return app.withScope(t.staff, (tx) =>
      applyOrderCommand(tx, { orderId, command: { type: "release" }, expectedVersion }),
    );
  };
  const decline = async (
    orderId: string,
    over: Partial<Parameters<typeof declineCancellation>[2]> = {},
    scope: TenantScope = t.staff,
  ) => {
    const expectedVersion = await version(orderId);
    return app.withScope(scope, (tx) =>
      declineCancellation(tx, dp, {
        orderId,
        expectedVersion,
        requestKey: `decline:${randomUUID()}`,
        reason: "Already packed",
        ...over,
      }),
    );
  };
  const cancel = async (
    orderId: string,
    over: Partial<Parameters<typeof cancelOrder>[2]> = {},
    keys = dp,
  ) => {
    const expectedVersion = await version(orderId);
    return app.withScope(t.staff, (tx) =>
      cancelOrder(tx, keys, {
        orderId,
        expectedVersion,
        requestKey: `cancel:${randomUUID()}`,
        ...over,
      }),
    );
  };
  /** An order's notes as each side reads them, newest first. */
  const texts = async (orderId: string, audience: "staff" | "client") =>
    (
      await app.withScope(audience === "staff" ? t.staff : t.client, (tx) =>
        readOrderNotes(tx, dp, { orderId, audience, limit: 100 }),
      )
    ).map(({ type, text }) => [type, text]);
  /** The audit rows of `after` that `before` does not hold, by action. */
  const audited = (before: Stored, after: Stored) =>
    after.audit
      .filter(({ id }) => !before.audit.some((row) => row.id === id))
      .map(({ action, details }) => [action, details])
      .sort();
  /** The action writes nothing at all. */
  const refused = async (orderId: string, send: () => Promise<unknown>, error: object) => {
    const before = await stored(orderId);
    await expect(send()).rejects.toMatchObject(error);
    expect(await stored(orderId)).toEqual(before);
  };

  describe("AC-7: decline", () => {
    it("releases an order that was not on hold before, and tells the client why", async () => {
      const { id } = await newOrder({ status: "READY_TO_SHIP" });
      await request(id);
      const before = await stored(id);
      const { order, repeated } = await decline(id);
      expect(repeated).toBe(false);
      expect(order).toMatchObject({ status: "READY_TO_SHIP", holdReason: null, heldAt: null });
      const after = await stored(id);
      expect(after.order).toEqual(order);
      expect(after.events.slice(before.events.length)).toMatchObject([
        { command: "release", fromStatus: "ON_HOLD", toStatus: "READY_TO_SHIP" },
      ]);
      const told = after.notes.filter(({ type }) => type === "customer_issue");
      expect(told).toMatchObject([
        { visibleToClient: true, authorKind: "staff", authorUserId: t.staff.userId },
      ]);
      expect(await texts(id, "client")).toContainEqual(["customer_issue", DECLINED]);
      expect(audited(before, after)).toEqual([
        ["order.note_added", { type: "customer_issue", visibleToClient: true }],
        ["order.released", { toStatus: "READY_TO_SHIP" }],
      ]);
      // A held order keeps its stock, and so does one whose request was declined.
      expect(after.reservations).toEqual(before.reservations);
      expect(after.reservations.map(({ status }) => status)).toEqual(["active"]);
    });

    it("puts the earlier hold back, whatever its reason was", async () => {
      for (const reason of HOLD_REASONS.filter((r) => r !== "cancellation_requested")) {
        const { id } = await newOrder({ status: "ON_HOLD", holdReason: reason, noteBody: "Why" });
        await request(id);
        const before = await stored(id);
        const { order } = await decline(id);
        expect(order, reason).toMatchObject({
          status: "ON_HOLD",
          holdReason: reason,
          heldBy: t.staff.userId,
          heldAt: before.events.find(({ command }) => command === "hold")!.occurredAt,
        });
        const after = await stored(id);
        expect(after.events.slice(before.events.length)).toMatchObject([
          { command: "release", fromStatus: "ON_HOLD", toStatus: "NEW" },
          { command: "hold", reasonCode: reason, fromStatus: "NEW", toStatus: "ON_HOLD" },
        ]);
        expect(audited(before, after)).toEqual([
          ["order.held", { reason }],
          ["order.note_added", { type: "customer_issue", visibleToClient: true }],
          ["order.released", { toStatus: "NEW" }],
        ]);
        expect(await texts(id, "staff")).toContainEqual(["hold_reason", RETURNED]);
        // The client reads its own words and the answer, not the note for staff.
        expect((await texts(id, "client")).sort()).toEqual([
          ["cancellation_request", WORDS],
          ["customer_issue", DECLINED],
        ]);
      }
    });

    it("a hold that was released before the request does not come back", async () => {
      const { id } = await newOrder({ status: "ON_HOLD", holdReason: "stock_problem" });
      await release(id);
      await request(id);
      expect((await decline(id)).order).toMatchObject({ status: "NEW", holdReason: null });
    });

    it("an old hold keeps its time and its person, also after two declined requests", async () => {
      for (const by of [t.staff, t.system]) {
        const { id } = await newOrder();
        await hold(by, id, "payment_or_fraud_check");
        // 30 hours old, with microseconds, as only the owner login can write it.
        await owner.transaction(async (tx) => {
          const old = sql`now() - interval '30 hours 1.234567 seconds'`;
          await tx
            .update(s.orderEvents)
            .set({ occurredAt: old })
            .where(and(eq(s.orderEvents.orderId, id), eq(s.orderEvents.command, "hold")));
          await tx.update(s.orders).set({ heldAt: old }).where(eq(s.orders.id, id));
        });
        const placed = () =>
          owner.transaction(async (tx) => {
            const [row] = await tx
              .select({
                at: sql<string>`${s.orders.heldAt}::text`,
                by: s.orders.heldBy,
                reason: s.orders.holdReason,
              })
              .from(s.orders)
              .where(eq(s.orders.id, id));
            return row!;
          });
        const first = await placed();
        expect(first).toMatchObject({ by: by.userId, reason: "payment_or_fraud_check" });
        for (let i = 0; i < 2; i++) {
          await request(id);
          expect(await placed()).toMatchObject({ by: t.client.userId });
          // By someone else than the person who placed it.
          const { order } = await decline(id, {}, t.other);
          expect(await placed()).toEqual(first);
          const { events, order: now } = await stored(id);
          expect(order).toEqual(now);
          expect(events.at(-1)).toMatchObject({ command: "hold", actorUserId: t.other.userId });
        }
      }
    });

    it("a new hold after a release starts its own clock", async () => {
      const { id } = await newOrder({ status: "ON_HOLD", holdReason: "stock_problem" });
      await release(id);
      await hold(t.other, id, "stock_problem");
      const before = (await stored(id)).order;
      await request(id);
      const { order } = await decline(id);
      expect([order.heldAt, order.heldBy]).toEqual([before.heldAt, t.other.userId]);
    });

    it("needs an open request and the version the person saw", async () => {
      const held = await newOrder({ status: "ON_HOLD" });
      const fresh = await newOrder();
      const cancelled = await newOrder({ status: "ON_HOLD" });
      await request(cancelled.id);
      await cancel(cancelled.id);
      for (const { id } of [held, fresh, cancelled]) {
        await refused(id, () => decline(id), { code: "NO_OPEN_REQUEST" });
      }
      await request(held.id);
      await refused(held.id, () => decline(held.id, { expectedVersion: 1 }), {
        code: "ORDER_VERSION_CONFLICT",
      });
    });

    it("AC-11: the same key writes once, also five times at once; another reason is refused", async () => {
      const { id } = await newOrder({ status: "ON_HOLD", holdReason: "address_problem" });
      await request(id);
      const sent = { requestKey: `decline:${randomUUID()}`, expectedVersion: await version(id) };
      const answers = await Promise.all(Array.from({ length: 5 }, () => decline(id, sent)));
      expect(answers.filter(({ repeated }) => !repeated)).toHaveLength(1);
      await refused(id, () => decline(id, { ...sent, reason: "Something else" }), {
        code: "NOTE_REQUEST_KEY_CONFLICT",
      });
      const { events, notes } = await stored(id);
      expect(events.map(({ command }) => command)).toEqual([
        "import",
        "hold",
        "hold",
        "release",
        "hold",
      ]);
      expect(notes.filter(({ type }) => type === "customer_issue")).toHaveLength(1);
      // Also after the order has moved on.
      await release(id);
      const before = await stored(id);
      expect(await decline(id, sent)).toMatchObject({ repeated: true, order: { status: "NEW" } });
      expect(await stored(id)).toEqual(before);
    });

    it("is one transaction: when the client can't be told, the request stays open", async () => {
      const { id } = await newOrder({ status: "ON_HOLD" });
      await request(id);
      await refused(id, () => decline(id, { reason: "x".repeat(2_000) }), {
        code: "NOTE_INPUT_INVALID",
      });
    });
  });

  describe("AC-4, AC-6: cancel and confirm", () => {
    it("the client's words are the reason when staff type none", async () => {
      const { id } = await newOrder({ status: "ON_HOLD" });
      await request(id);
      const { order } = await cancel(id);
      expect(order).toMatchObject({ status: "CANCELLED", holdReason: null });
      expect(await texts(id, "staff")).toContainEqual(["cancellation", WORDS]);
      // The cancel's own note is shown only when staff say so.
      expect(await texts(id, "client")).toEqual([["cancellation_request", WORDS]]);
    });

    it("a typed reason wins, and may be shown to the client", async () => {
      const { id } = await newOrder();
      await request(id);
      await cancel(id, { reason: "As asked by phone", visibleToClient: true });
      expect((await texts(id, "client"))[0]).toEqual(["cancellation", "As asked by phone"]);
    });

    it("the newest request counts, also behind more than a page of notes", async () => {
      const { id } = await newOrder();
      await request(id, "The first time");
      await decline(id);
      await request(id, "The second time");
      await app.withScope(t.staff, async (tx) => {
        for (let i = 0; i < 101; i++) {
          await addOrderNote(tx, dp, { orderId: id, type: "internal", body: `Note ${i}` });
        }
      });
      await cancel(id);
      expect(await texts(id, "staff")).toContainEqual(["cancellation", "The second time"]);
    });

    it("needs a reason without an open request, or when the client's words can't be read", async () => {
      const fresh = await newOrder();
      const answered = await newOrder();
      await request(answered.id);
      await decline(answered.id);
      for (const { id } of [fresh, answered]) {
        await refused(id, () => cancel(id), { code: "REASON_REQUIRED" });
      }
      // Someone answered the request meanwhile: the person must look again, not type.
      await refused(answered.id, () => cancel(answered.id, { expectedVersion: 2 }), {
        code: "ORDER_VERSION_CONFLICT",
      });
      await request(fresh.id);
      const others = createDataProtection({
        encryptionKeys: `k2:${testKey()}`,
        indexKey: testKey(),
      });
      await refused(fresh.id, () => cancel(fresh.id, {}, others), { code: "REASON_REQUIRED" });
    });

    it("a request that arrived after the person looked is not confirmed", async () => {
      const { id } = await newOrder();
      await request(id);
      await refused(id, () => cancel(id, { expectedVersion: 1 }), {
        code: "ORDER_VERSION_CONFLICT",
      });
    });

    it("AC-11: a repeat answers the first cancel, with or without a typed reason", async () => {
      for (const reason of [undefined, "Typed"]) {
        const { id } = await newOrder();
        await request(id);
        const sent = {
          requestKey: `cancel:${randomUUID()}`,
          expectedVersion: await version(id),
          reason,
        };
        const answers = await Promise.all(Array.from({ length: 5 }, () => cancel(id, sent)));
        expect(answers.filter(({ repeated }) => !repeated)).toHaveLength(1);
        const { events, notes } = await stored(id);
        expect(events.filter(({ command }) => command === "cancel")).toHaveLength(1);
        expect(notes.filter(({ type }) => type === "cancellation")).toHaveLength(1);
        await refused(id, () => cancel(id, { ...sent, reason: "Another" }), {
          code: "ORDER_REQUEST_KEY_CONFLICT",
        });
      }
      const { id } = await newOrder();
      const sent = { requestKey: `cancel:${randomUUID()}`, expectedVersion: 1 };
      await cancel(id, { ...sent, reason: "Typed" });
      await refused(id, () => cancel(id, sent), { code: "ORDER_REQUEST_KEY_CONFLICT" });
    });

    it.each([
      ["Ready", false],
      ["On hold", true],
    ])(
      "frees the stock of a %s order once, also when the event comes five times",
      async (_, held) => {
        const { id } = await newOrder({ status: "READY_TO_SHIP" });
        if (held) await hold(t.staff, id, "stock_problem");
        expect((await stored(id)).reservations).toMatchObject([{ status: "active" }]);
        await cancel(id, { reason: "Not wanted" });
        const asked = await owner.transaction((tx) =>
          tx
            .select({ payload: s.outbox.payload })
            .from(s.outbox)
            .where(and(eq(s.outbox.type, "order.cancelled"), eq(s.outbox.orgId, t.staff.orgId))),
        );
        expect(
          asked.filter(({ payload }) => (payload as { orderId: string }).orderId === id),
        ).toHaveLength(1);
        for (let i = 0; i < 5; i++) {
          await app.withScope(t.system, (tx) => settleOrderStock(tx, id));
        }
        const { reservations } = await stored(id);
        expect(reservations).toMatchObject([
          { status: "released", releaseReason: "order_cancelled" },
        ]);
      },
    );
  });

  it("AC-3: a release never ends an open request; a repeat and an old version answer first", async () => {
    const { id } = await newOrder({ status: "ON_HOLD" });
    const send = (requestKey: string, expectedVersion: number) =>
      app.withScope(t.staff, (tx) =>
        releaseOrder(tx, dp, { orderId: id, requestKey, expectedVersion }),
      );
    const first = await send("release:one", await version(id));
    expect(first).toMatchObject({ repeated: false, order: { status: "NEW" } });
    await request(id);
    const now = await version(id);
    await refused(id, () => send("release:two", now), { code: "ORDER_CANCELLATION_PENDING" });
    await refused(id, () => send("release:two", now - 1), { code: "ORDER_VERSION_CONFLICT" });
    expect(await send("release:one", now)).toMatchObject({ repeated: true });
    expect((await stored(id)).order).toMatchObject({ holdReason: "cancellation_requested" });
  });

  it("AC-13: an order of another org is not found", async () => {
    const { id } = await newOrder({ status: "ON_HOLD" });
    await request(id);
    const input = { orderId: id, expectedVersion: 1, requestKey: "k" };
    const answers: ((tx: Tx) => Promise<unknown>)[] = [
      (tx) => cancelOrder(tx, dp, input),
      (tx) => cancelOrder(tx, dp, { ...input, reason: "Mine now" }),
      (tx) => releaseOrder(tx, dp, input),
      (tx) => declineCancellation(tx, dp, { ...input, reason: "Mine now" }),
    ];
    for (const answer of answers) {
      await refused(id, () => app.withScope(other.staff, answer), { code: "ORDER_NOT_FOUND" });
    }
  });
});
