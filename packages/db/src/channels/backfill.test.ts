import { randomUUID } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  changeOrderLines,
  createDataProtection,
  Database,
  disconnectStore,
  failRun,
  importStoreOrder,
  listOrdersToMatch,
  MigratorDatabase,
  NO_COUNTS,
  readBackfill,
  readOrderNotes,
  readRuns,
  saveBackfillProgress,
  schema as s,
  setMapping,
  startBackfillRun,
  startProductsRun,
  type StoreOrderInput,
  type StoreRef,
  type TenantScope,
  type Tx,
} from "../index";
import { createTestDatabase, testBaseUrl, testKey } from "../testing";
import { channelNoteText } from "./backfill";

// Integration (spec 0022 AC-14 to AC-19): a store's backfill runs and its orders, as `pns_app`
// under real scopes. Made up shops and people. Skipped locally without a database URL, never in CI.
const baseUrl = testBaseUrl();
const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });

describe("channelNoteText (AC-17)", () => {
  it("keeps a note of up to 2,000 characters as it is", () => {
    expect(channelNoteText("  Leave it at the door\r\nThanks ")).toBe(
      "Leave it at the door\nThanks",
    );
    expect(channelNoteText("a".repeat(2_000))).toBe("a".repeat(2_000));
  });
  it("cuts a longer one to 2,000, the last of them …, never through a pair", () => {
    expect(channelNoteText("a".repeat(5_000))).toBe(`${"a".repeat(1_999)}…`);
    expect(channelNoteText(`${"a".repeat(1_998)}😀 and more`)).toBe(`${"a".repeat(1_998)}…`);
    expect(channelNoteText(`${"a".repeat(1_997)}😀 and more`)).toBe(`${"a".repeat(1_997)}😀…`);
  });
  it("a note without words is none", () => {
    for (const note of [null, "", " \n ", "\u200b", "\u0000"]) {
      expect(channelNoteText(note)).toBeNull();
    }
  });
});

describe.skipIf(!baseUrl && !process.env.CI)("a store's backfill (spec 0022)", () => {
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
  async function makeTenant(timezone = "America/New_York") {
    return owner.transaction(async (tx) => {
      const [org] = await tx
        .insert(s.organizations)
        .values({ slug: `b-${randomUUID()}`, name: "O" })
        .returning();
      const orgId = org!.id;
      const [wh] = await tx
        .insert(s.warehouses)
        .values({ orgId, code: "W1", name: "W1", timezone })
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
          shippingOnly: true,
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
        appSecretEnc: "x",
        accessTokenEnc: "x",
        accessTokenExpiresAt: later,
        refreshTokenEnc: "x",
        refreshTokenExpiresAt: later,
      });
      const [sku] = await tx
        .insert(s.skus)
        .values({ orgId, clientId, sku: "TEE", name: "Tee" })
        .returning();
      const ref: StoreRef = { orgId, clientId, storeId };
      return { ref, timezone, userId: user!.id, skuId: sku!.id };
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
  /** The day so many days before today on the warehouse's clock. */
  const day = async (t: Tenant, back: number) =>
    (
      await own<{ day: string }>(
        sql`select ((now() at time zone ${t.timezone})::date - ${back}::int)::text as day`,
      )
    )[0]!.day;
  const start = async (t: Tenant, back = 10) => {
    const fromDate = await day(t, back);
    return as(t, (tx) => startBackfillRun(tx, t.ref, { fromDate, startedBy: t.userId }));
  };
  const fail = (t: Tenant, runId: string, errorCode = "STORE_NOT_ACTIVE") =>
    as(t, (tx) => failRun(tx, t.ref, { runId, kind: "backfill", errorCode }), null);
  const save = (
    t: Tenant,
    runId: string,
    over: Partial<Parameters<typeof saveBackfillProgress>[3]>,
  ) =>
    as(
      t,
      (tx) =>
        saveBackfillProgress(tx, t.ref, runId, {
          from: null,
          next: null,
          done: false,
          counts: { ...NO_COUNTS },
          stored: [],
          unreadable: [],
          ...over,
        }),
      null,
    );
  const kept = (t: Tenant) =>
    owner.transaction(async (tx) => ({
      runs: await tx
        .select()
        .from(s.syncRuns)
        .where(eq(s.syncRuns.storeId, t.ref.storeId))
        .orderBy(asc(s.syncRuns.startedAt)),
      audit: await tx
        .select({ action: s.auditLog.action, details: s.auditLog.details })
        .from(s.auditLog)
        .where(eq(s.auditLog.orgId, t.ref.orgId))
        .orderBy(asc(s.auditLog.occurredAt)),
      events: await tx
        .select({ type: s.outbox.type, payload: s.outbox.payload })
        .from(s.outbox)
        .where(eq(s.outbox.orgId, t.ref.orgId)),
      exceptions: await tx
        .select()
        .from(s.exceptions)
        .where(eq(s.exceptions.storeId, t.ref.storeId))
        .orderBy(asc(s.exceptions.sourceRef)),
      orders: await tx.select().from(s.orders).where(eq(s.orders.orgId, t.ref.orgId)),
    }));

  describe("AC-14: starting", () => {
    it("one run per store at a time, with its audit row and event", async () => {
      const t = await makeTenant();
      const both = await Promise.allSettled([start(t), start(t)]);
      expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(both.find((r) => r.status === "rejected")).toMatchObject({
        reason: { code: "SYNC_RUNNING" },
      });
      await expect(as(t, (tx) => startProductsRun(tx, t.ref, t.userId))).rejects.toMatchObject({
        code: "SYNC_RUNNING",
      });
      const { runs, audit, events } = await kept(t);
      expect(runs).toMatchObject([
        {
          kind: "backfill",
          status: "running",
          fromDate: await day(t, 10),
          cursor: null,
          startedBy: t.userId,
        },
      ]);
      expect(audit).toEqual([{ action: "store.backfill_requested", details: { resumed: false } }]);
      expect(events).toEqual([
        {
          type: "store.backfill_requested",
          payload: { storeId: t.ref.storeId, runId: runs[0]!.id },
        },
      ]);
    });

    // Two clocks that are never on the same day.
    it.each(["Pacific/Kiritimati", "Pacific/Pago_Pago"])(
      "from today to 59 days back, all of whose orders Shopify still gives, on the clock of a warehouse in %s",
      async (timezone) => {
        const t = await makeTenant(timezone);
        await expect(start(t, 60)).rejects.toMatchObject({ code: "FROM_TOO_OLD" });
        await expect(start(t, -1)).rejects.toMatchObject({ code: "FROM_IN_FUTURE" });
        expect((await kept(t)).runs).toEqual([]);
        for (const back of [59, 0]) {
          const run = await start(t, back);
          const read = await as(t, (tx) => readBackfill(tx, t.ref, run.id), null);
          const [midnight] = await own<{ at: string }>(
            sql`select extract(epoch from ${run.fromDate}::timestamp at time zone ${timezone})::text as at`,
          );
          expect(read).toEqual({ since: new Date(Number(midnight!.at) * 1000), place: null });
          await fail(t, run.id);
        }
      },
    );

    it("only for a connected store of this client", async () => {
      const [t, other] = [await makeTenant(), await makeTenant()];
      const fromDate = await day(t, 1);
      const on = (ref: StoreRef) =>
        as(t, (tx) => startBackfillRun(tx, ref, { fromDate, startedBy: t.userId }));
      await expect(on({ ...t.ref, storeId: other.ref.storeId })).rejects.toMatchObject({
        code: "STORE_NOT_FOUND",
      });
      await expect(on(other.ref)).rejects.toMatchObject({ code: "STORE_NOT_FOUND" });
      await own(sql`update stores set status = 'disconnected' where id = ${t.ref.storeId}`);
      await expect(on(t.ref)).rejects.toMatchObject({ code: "STORE_NOT_CONNECTED" });
    });
  });

  describe("AC-18: where a run starts", () => {
    it("at the place of the last one, when that was for the same day and failed", async () => {
      const t = await makeTenant();
      const first = await start(t);
      await save(t, first.id, { next: "500" });
      await fail(t, first.id);
      const second = await start(t);
      expect(second.cursor).toBe("500");
      expect((await kept(t)).audit.at(-1)).toEqual({
        action: "store.backfill_requested",
        details: { resumed: true },
      });
      // It stops again before it got anywhere: the place is not lost.
      await fail(t, second.id);
      const third = await start(t);
      expect(third.cursor).toBe("500");
      await save(t, third.id, { from: "500", next: null, done: true });
      expect((await start(t)).cursor).toBeNull();
    });

    it("at the beginning for another day", async () => {
      const t = await makeTenant();
      const first = await start(t, 10);
      await save(t, first.id, { next: "500" });
      await fail(t, first.id);
      const other = await start(t, 11);
      expect(other.cursor).toBeNull();
      await fail(t, other.id);
      // The last one was for another day, so this one looks at everything again.
      expect((await start(t, 10)).cursor).toBeNull();
    });

    it("a run of any kind without progress for 2 hours is lost, and a lost one is carried on", async () => {
      const t = await makeTenant();
      const age = async (interval: string) => {
        await owner.transaction(async (tx) => {
          await tx.execute(sql`alter table sync_runs disable trigger user`);
          await tx.execute(
            sql`update sync_runs set updated_at = now() - ${interval}::interval
                 where store_id = ${t.ref.storeId} and status = 'running'`,
          );
          await tx.execute(sql`alter table sync_runs enable trigger user`);
        });
      };
      for (const kind of ["poll", "manual", "products"]) {
        await own(
          sql`insert into sync_runs (org_id, client_id, store_id, kind)
              values (${t.ref.orgId}, ${t.ref.clientId}, ${t.ref.storeId}, ${kind})`,
        );
        await age("119 minutes");
        await expect(start(t), kind).rejects.toMatchObject({ code: "SYNC_RUNNING" });
        await age("121 minutes");
        // Whoever looks sees it as failed before the next start changes the row.
        const seen = await as(t, (tx) => readRuns(tx, t.ref.storeId, { limit: 1 }));
        expect(seen).toMatchObject([{ kind, status: "failed", errorCode: "RUN_LOST" }]);
        expect((await kept(t)).runs.at(-1)).toMatchObject({ kind, status: "running" });
        const run = await start(t);
        await save(t, run.id, { from: run.cursor, next: kind });
        await age("121 minutes");
        expect((await start(t)).cursor, kind).toBe(kind);
        const { runs } = await kept(t);
        expect(runs.filter((r) => r.errorCode === "RUN_LOST").at(-1)).toMatchObject({
          status: "failed",
        });
        await age("121 minutes");
        await as(t, (tx) => startProductsRun(tx, t.ref, t.userId));
        await own(
          sql`update sync_runs set status = 'done', finished_at = now()
               where store_id = ${t.ref.storeId} and status = 'running'`,
        );
      }
    });
  });

  it("a start over a lost run and a disconnect at the same moment do not lock each other out", async () => {
    const t = await makeTenant();
    await own(
      sql`insert into sync_runs (org_id, client_id, store_id, kind, updated_at)
          values (${t.ref.orgId}, ${t.ref.clientId}, ${t.ref.storeId}, 'products',
                  now() - interval '3 hours')`,
    );
    const fromDate = await day(t, 1);
    let starting: Promise<unknown> | undefined;
    await as(t, async (tx) => {
      // The disconnect has the store; the start comes in between and must wait for it.
      await tx.execute(sql`select 1 from stores where id = ${t.ref.storeId} for update`);
      starting = as(t, (other) =>
        startBackfillRun(other, t.ref, { fromDate, startedBy: t.userId }),
      ).catch((error: unknown) => error);
      await expect
        .poll(async () => {
          const [row] = await own<{ n: number }>(
            sql`select count(*)::int as n from pg_stat_activity
                 where datname = current_database() and wait_event_type = 'Lock'`,
          );
          return row!.n;
        })
        .toBe(1);
      await disconnectStore(tx, t.ref);
    });
    expect(await starting).toMatchObject({ code: "STORE_NOT_CONNECTED" });
    expect((await kept(t)).runs).toMatchObject([
      { status: "failed", errorCode: "STORE_DISCONNECTED" },
    ]);
  });

  describe("AC-15: the counts and the place", () => {
    it("add up over the pages, and the end is in the audit log", async () => {
      const t = await makeTenant();
      const { id } = await start(t);
      const counts = { created: 3, alreadyThere: 1, skipped: 2, refused: 0, unreadable: 1 };
      expect(await save(t, id, { next: "50", counts, unreadable: ["7"] })).toBe(true);
      const { runs, exceptions } = await kept(t);
      expect(runs[0]).toMatchObject({ ...counts, seen: 7, cursor: "50", status: "running" });
      expect(exceptions).toMatchObject([
        {
          kind: "order_unreadable",
          sourceRef: "7",
          details: { errorCode: "BAD_INPUT" },
          resolvedAt: null,
        },
      ]);
      // A try that is overtaken by another one counts nothing twice and moves no place.
      const late = { from: null, next: "40", counts, unreadable: ["8"] };
      await expect(save(t, id, late)).rejects.toThrow("another try");
      const unchanged = await kept(t);
      expect(unchanged.runs).toEqual(runs);
      expect(unchanged.exceptions).toEqual(exceptions);
      await save(t, id, {
        from: "50",
        done: true,
        counts: { ...NO_COUNTS, alreadyThere: 1 },
        stored: ["7"],
      });
      const after = await kept(t);
      expect(after.runs[0]).toMatchObject({ status: "done", seen: 8, cursor: null });
      expect(after.exceptions[0]!.resolvedAt).not.toBeNull();
      expect(after.audit.at(-1)).toEqual({
        action: "store.backfill_done",
        details: { seen: 8, created: 3, alreadyThere: 2, skipped: 2, unreadable: 1 },
      });
      // It has ended: a page that comes late is not kept.
      expect(await save(t, id, { counts })).toBe(false);
    });

    it("a failure stays on the list until an import works, whatever the products do", async () => {
      const t = await makeTenant();
      await fail(t, (await start(t)).id);
      expect((await kept(t)).exceptions).toMatchObject([
        { kind: "store_sync_failed", sourceRef: "backfill", resolvedAt: null },
      ]);
      await save(t, (await start(t)).id, { done: true });
      expect((await kept(t)).exceptions[0]!.resolvedAt).not.toBeNull();
    });
  });

  let made = 0;
  const order = (over: Partial<StoreOrderInput> = {}): StoreOrderInput => ({
    source: "shopify",
    sourceId: String(++made),
    number: `#${made}`,
    placedAt: new Date("2026-12-01T10:00:00Z"),
    shipTo: {
      name: "Jane Smith",
      address1: "1 Main St",
      city: "Austin",
      region: "TX",
      postalCode: "78701",
      country: "US",
    },
    channelPaid: true,
    channelPaymentStatus: "PAID",
    channelHold: false,
    tags: [],
    note: null,
    lines: [{ title: "Tee", quantity: 1, externalVariantId: "11" }],
    ...over,
  });
  const bring = (t: Tenant, input: StoreOrderInput) =>
    asJob(t, (tx) => importStoreOrder(tx, dp, t.ref, input));
  const addMapping = async (t: Tenant, variantId: string, skuId: string | null) =>
    owner.transaction(async (tx) => {
      const [row] = await tx
        .insert(s.skuMappings)
        .values({
          ...t.ref,
          externalProductId: "p",
          externalVariantId: variantId,
          title: "Tee",
          skuId,
          matchedAt: skuId === null ? null : new Date(),
          lastSeenAt: new Date(),
        })
        .returning();
      return row!.id;
    });
  const notesOf = (t: Tenant, orderId: string, audience: "staff" | "client") =>
    as(t, (tx) => readOrderNotes(tx, dp, { orderId, audience, limit: 10 }));

  describe("AC-16, AC-17: an order of the store", () => {
    it("five times is one order, with its product and its note first, once", async () => {
      const t = await makeTenant();
      await addMapping(t, "11", t.skuId);
      const input = order({ note: "Leave it at the door" });
      const results = [await bring(t, input)];
      for (let i = 0; i < 4; i++) results.push(await bring(t, input));
      expect(results.map((r) => r.created)).toEqual([true, false, false, false, false]);
      expect(new Set(results.map((r) => r.orderId)).size).toBe(1);
      const { orders } = await kept(t);
      expect(orders).toMatchObject([
        { status: "READY_TO_SHIP", number: input.number, channelPaymentStatus: "PAID" },
      ]);
      const notes = await notesOf(t, orders[0]!.id, "client");
      expect(notes).toMatchObject([
        {
          type: "channel_note",
          text: "Leave it at the door",
          visibleToClient: true,
          authorKind: "system",
          authorName: null,
        },
      ]);
    });

    it("an order whose line was taken off since is still there, and gets no line back (spec 0028)", async () => {
      const t = await makeTenant();
      const line = (id: string) => ({ title: "Tee", quantity: 1, sourceLineId: id });
      const input = order({ lines: [line("1"), line("2")] });
      const { orderId } = await bring(t, input);
      await asJob(t, (tx) => changeOrderLines(tx, { orderId, sourceLines: [line("1")] }));
      const lines = () =>
        own(
          sql`select source_line_id as id, removed_at is not null as removed from order_lines
               where order_id = ${orderId} order by line_no`,
        );
      const edited = [
        { id: "1", removed: false },
        { id: "2", removed: true },
      ];
      expect(await lines()).toEqual(edited);
      expect(await bring(t, input)).toEqual({ orderId, created: false });
      expect(await lines()).toEqual(edited);
    });

    it("a note that is too long is cut, and the order arrives; without words there is none", async () => {
      const t = await makeTenant();
      const long = await bring(t, order({ note: "n".repeat(5_000) }));
      expect((await notesOf(t, long.orderId, "staff"))[0]!.text).toBe(`${"n".repeat(1_999)}…`);
      const empty = await bring(t, order({ note: "  " }));
      expect(await notesOf(t, empty.orderId, "staff")).toEqual([]);
    });

    it("an order that is refused leaves no note and no order", async () => {
      const t = await makeTenant();
      await own(sql`update stores set status = 'paused' where id = ${t.ref.storeId}`);
      await expect(bring(t, order({ note: "x" }))).rejects.toMatchObject({
        code: "STORE_NOT_ACTIVE",
      });
      expect((await kept(t)).orders).toEqual([]);
    });

    it("AC-19: the store's payment and hold are facts; readiness alone gives the status", async () => {
      const t = await makeTenant();
      await addMapping(t, "11", t.skuId);
      const statusOf = async (over: Partial<StoreOrderInput>) => {
        const { orderId } = await bring(t, order(over));
        const row = (await kept(t)).orders.find((o) => o.id === orderId)!;
        return [row.status, row.readinessBlockers, row.channelHold, row.channelPaid];
      };
      expect(await statusOf({})).toEqual(["READY_TO_SHIP", [], false, true]);
      expect(await statusOf({ channelHold: true })).toEqual(["NEW", ["channel_hold"], true, true]);
      expect(await statusOf({ channelPaid: false, channelPaymentStatus: "PENDING" })).toEqual([
        "NEW",
        ["unpaid"],
        false,
        false,
      ]);
      expect(
        await statusOf({
          channelPaid: false,
          channelHold: true,
          shipTo: { ...order().shipTo, country: "CA" },
          lines: [{ title: "Hat", quantity: 1 }],
        }),
      ).toEqual(["NEW", ["outside_area", "unpaid", "channel_hold", "sku_unmapped"], true, false]);
    });

    it("a match by hand made during an import waits for it, so its job finds the order", async () => {
      const t = await makeTenant();
      const mappingId = await addMapping(t, "11", null);
      let matching: Promise<boolean> | undefined;
      const { orderId } = await asJob(t, async (tx) => {
        const imported = await importStoreOrder(tx, dp, t.ref, order());
        let done = false;
        matching = as(t, (other) =>
          setMapping(other, t.ref, { mappingId, skuId: t.skuId, userId: t.userId }),
        ).finally(() => (done = true));
        await expect
          .poll(async () => {
            const [row] = await own<{ n: number }>(
              sql`select count(*)::int as n from pg_stat_activity
                   where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`,
            );
            return row!.n;
          })
          .toBe(1);
        expect(done).toBe(false);
        return imported;
      });
      expect(await matching).toBe(true);
      const found = await as(t, (tx) =>
        listOrdersToMatch(tx, t.ref, { mappingId, after: null, limit: 10 }),
      );
      expect(found).toEqual([orderId]);
    });
  });
});
