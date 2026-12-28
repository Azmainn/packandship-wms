import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import {
  STOCK_KIND_RULES,
  STOCK_MOVEMENT_TYPES,
  STOCK_REASON_CODES,
  STOCK_REASON_DIRECTIONS,
  type StockPostInput,
} from "@pns/domain";
import { asc, eq, sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  countClientStockOnHand,
  Database,
  defaultStockLocation,
  InsufficientStockError,
  lockSkusForStock,
  MigratorDatabase,
  postStock,
  readSellableOnHand,
  recordAudit,
  requestScanId,
  runSeed,
  schema as s,
  StockInputError,
  StockRefusedError,
  StockRequestKeyConflictError,
  type TenantScope,
  type Tx,
} from "../index";
import {
  createTestDatabase,
  ensureTestStockLocation,
  expectLedgerMatches,
  testBaseUrl,
} from "../testing";

// Integration (spec 0017): the ledger, its trigger, the one writer and its locks, all as
// `pns_app` under real scopes. Skipped locally without a database URL, never in CI.
const baseUrl = testBaseUrl();

/** Connections of the app login, so this many statements really run at the same moment. */
const POOL = 20;

/**
 * Runs every task, `POOL` of them at any moment. More at once would only wait in the pool,
 * which gives up after 5 seconds: on a busy machine that looks like a refused insert.
 */
async function allAtOnce<T>(tasks: readonly (() => Promise<T>)[]) {
  const results: PromiseSettledResult<T>[] = [];
  let next = 0;
  const lane = async () => {
    while (next < tasks.length) {
      const i = next++;
      const [result] = await Promise.allSettled([tasks[i]!()]);
      results[i] = result!;
    }
  };
  await Promise.all(Array.from({ length: POOL }, lane));
  return results;
}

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

describe.skipIf(!baseUrl && !process.env.CI)("stock ledger", () => {
  let tdb: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: MigratorDatabase;
  let app: Database;

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 4, applicationName: "t" });
    app = new Database({ connectionString: tdb.appUrl, poolMax: POOL, applicationName: "stock-t" });
  }, 30_000);

  // AC-17: after every test, every balance equals its ledger.
  afterEach(() => expectLedgerMatches(owner));

  afterAll(async () => {
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  type ClientFields = Partial<
    Pick<typeof s.clients.$inferInsert, "status" | "shippingOnly" | "archivedAt">
  >;

  /** A new org with a warehouse, a user and one client with three products. */
  async function makeTenant(fields: ClientFields = {}) {
    return owner.transaction(async (tx) => {
      const [org] = await tx
        .insert(s.organizations)
        .values({ slug: `st-${randomUUID()}`, name: "O" })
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
      const { clientId, skuIds } = await addClient(tx, orgId, wh!.id, "C1", fields);
      // A list of clients, as warehouse staff have.
      const scope: TenantScope = { orgId, clientIds: [clientId], userId: user!.id };
      const [skuId, skuId2, skuId3] = skuIds as [string, string, string];
      return {
        orgId,
        warehouseId: wh!.id,
        locationId,
        userId: user!.id,
        clientId,
        skuId,
        skuId2,
        skuId3,
        scope,
      };
    });
  }
  type Tenant = Awaited<ReturnType<typeof makeTenant>>;

  async function addClient(
    tx: Tx,
    orgId: string,
    warehouseId: string,
    code: string,
    fields: ClientFields = {},
  ) {
    const [c] = await tx
      .insert(s.clients)
      .values({ orgId, warehouseId, code, name: code, status: "active", ...fields })
      .returning();
    const skus = await tx
      .insert(s.skus)
      .values(["A", "B", "C"].map((sku) => ({ orgId, clientId: c!.id, sku, name: sku })))
      .returning({ id: s.skus.id });
    return { clientId: c!.id, skuIds: skus.map((k) => k.id).sort() };
  }

  type Line = StockPostInput["lines"][number];
  const key = () => requestScanId(randomUUID());
  const open = (t: Tenant, skuId: string, quantity: number): Line => ({
    skuId,
    type: "opening",
    toLocationId: t.locationId,
    quantity,
  });
  const add = (t: Tenant, skuId: string, quantity: number, over: Partial<Line> = {}): Line => ({
    skuId,
    type: "adjustment",
    toLocationId: t.locationId,
    quantity,
    reasonCode: "count_correction",
    ...over,
  });
  const remove = (t: Tenant, skuId: string, quantity: number, over: Partial<Line> = {}): Line => ({
    skuId,
    type: "adjustment",
    fromLocationId: t.locationId,
    quantity,
    reasonCode: "count_correction",
    ...over,
  });
  const post = (t: Tenant, lines: Line[], over: Partial<StockPostInput> = {}, scope = t.scope) =>
    app.withScope(scope, (tx) =>
      postStock(tx, { clientId: t.clientId, scanId: key(), lines, ...over }),
    );

  /** Everything stored for a tenant, read as the owner. */
  const stored = (t: Tenant) =>
    owner.transaction(async (tx) => ({
      movements: await tx
        .select()
        .from(s.stockMovements)
        .where(eq(s.stockMovements.orgId, t.orgId))
        .orderBy(asc(s.stockMovements.createdAt), asc(s.stockMovements.lineNo)),
      balances: await tx.select().from(s.stockBalances).where(eq(s.stockBalances.orgId, t.orgId)),
      events: await tx.select().from(s.outbox).where(eq(s.outbox.orgId, t.orgId)),
      audit: await tx.select().from(s.auditLog).where(eq(s.auditLog.orgId, t.orgId)),
    }));
  const nothing = { movements: [], balances: [], events: [], audit: [] };
  const onHand = async (t: Tenant, skuId = t.skuId) =>
    (await stored(t)).balances.find((b) => b.skuId === skuId)?.onHand;

  /** A movement as a raw row, for the rules the database holds by itself. */
  const raw = (t: Tenant, over: Partial<typeof s.stockMovements.$inferInsert> = {}) => ({
    orgId: t.orgId,
    clientId: t.clientId,
    skuId: t.skuId,
    type: "adjustment" as const,
    toLocationId: t.locationId,
    qty: 5,
    reasonCode: "count_correction" as const,
    scanId: `request:${randomUUID()}`,
    actorUserId: t.userId,
    createdAt: new Date(),
    ...over,
  });
  const insertRaw = (t: Tenant, over: Partial<typeof s.stockMovements.$inferInsert> = {}) =>
    app.withScope(t.scope, (tx) => tx.insert(s.stockMovements).values(raw(t, over)));

  /** Waits until `n` of this file's app connections wait for a lock, so a race is real. */
  async function waitForLockWaits(n = 1) {
    for (let i = 0; i < 200; i++) {
      const { rows } = await owner.transaction((tx) =>
        tx.execute<{ n: number }>(
          sql`select count(*)::int as n from pg_stat_activity
               where datname = current_database() and application_name = 'stock-t'
                 and wait_event_type = 'Lock'`,
        ),
      );
      if (rows[0]!.n >= n) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("nothing waited for a lock");
  }

  /** Runs `fn` in a transaction that stays open until `commit` is called. */
  async function held(
    run: (fn: (tx: Tx) => Promise<void>) => Promise<unknown>,
    fn: (tx: Tx) => Promise<unknown>,
  ) {
    let release!: () => void;
    const go = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const ready = new Promise<void>((r) => (started = r));
    const done = run(async (tx) => {
      await fn(tx);
      started();
      await go;
    });
    await Promise.race([ready, done]);
    return {
      commit: async () => {
        release();
        await done;
      },
    };
  }

  describe("AC-1: locations", () => {
    it("the migration's location shape, and the seed gives its warehouse one, once", async () => {
      const slug = `seed-${randomUUID()}`;
      const { orgId } = await runSeed(tdb.url, { orgSlug: slug });
      await runSeed(tdb.url, { orgSlug: slug });
      const rows = await owner.transaction((tx) =>
        tx.select().from(s.locations).where(eq(s.locations.orgId, orgId)),
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        code: "GENERAL",
        name: "General stock",
        type: "sellable",
        isDefault: true,
      });
    });

    it("a default that was renamed is left alone by the seed and by the test helper", async () => {
      const slug = `seed-${randomUUID()}`;
      const { orgId } = await runSeed(tdb.url, { orgSlug: slug });
      const read = () =>
        owner.transaction((tx) =>
          tx.select().from(s.locations).where(eq(s.locations.orgId, orgId)),
        );
      const [made] = await read();
      await owner.transaction((tx) =>
        tx
          .update(s.locations)
          .set({ code: "MAIN", name: "Main shelf" })
          .where(eq(s.locations.id, made!.id)),
      );
      const renamed = await read();
      // The seed runs on every deploy.
      await runSeed(tdb.url, { orgSlug: slug });
      const id = await owner.transaction((tx) =>
        ensureTestStockLocation(tx, { id: made!.warehouseId, orgId }),
      );
      expect(id).toBe(made!.id);
      expect(renamed).toHaveLength(1);
      expect(await read()).toEqual(renamed);
    });

    it("a second default, a default that is not sellable and a bad code are refused", async () => {
      const t = await makeTenant();
      const insert = (over: Partial<typeof s.locations.$inferInsert>) =>
        failure(
          owner.transaction((tx) =>
            tx.insert(s.locations).values({
              orgId: t.orgId,
              warehouseId: t.warehouseId,
              code: "X",
              name: "X",
              type: "damaged",
              ...over,
            }),
          ),
        );
      expect(await insert({ type: "sellable", isDefault: true })).toMatchObject({
        constraint: "locations_one_default_per_warehouse",
      });
      expect(await insert({ isDefault: true })).toMatchObject({
        constraint: "locations_default_is_sellable",
      });
      expect(await insert({ code: "general" })).toMatchObject({
        constraint: "locations_warehouse_id_code_key",
      });
      expect(await insert({ code: " X" })).toMatchObject({
        constraint: "locations_code_format_check",
      });
      expect(await insert({ name: "" })).toMatchObject({
        constraint: "locations_name_length_check",
      });
      const b = await makeTenant();
      expect(await insert({ warehouseId: b.warehouseId })).toMatchObject({
        constraint: "locations_warehouse_fk",
      });
    });

    it("a warehouse without a default location is a broken setup", async () => {
      const t = await makeTenant();
      const other = await owner.transaction(async (tx) => {
        const [wh] = await tx
          .insert(s.warehouses)
          .values({ orgId: t.orgId, code: "W9", name: "W9" })
          .returning();
        return wh!.id;
      });
      const read = (id: string) => app.withScope(t.scope, (tx) => defaultStockLocation(tx, id));
      expect(await read(t.warehouseId)).toEqual({
        id: t.locationId,
        code: "GENERAL",
        name: "General stock",
      });
      await expect(read(other)).rejects.toThrow("no default stock location");
    });
  });

  describe("AC-2: what the database refuses by itself", () => {
    it("the app login can't change or delete a movement, nor write a balance or a location", async () => {
      const t = await makeTenant();
      await post(t, [open(t, t.skuId, 5)]);
      const before = await stored(t);
      for (const statement of [
        "update stock_movements set qty = 1",
        "update stock_movements set note = 'x'",
        "delete from stock_movements",
        "truncate stock_movements",
        `insert into stock_balances (org_id, client_id, sku_id, location_id, on_hand)
           values ('${t.orgId}', '${t.clientId}', '${t.skuId2}', '${t.locationId}', 9)`,
        "update stock_balances set on_hand = 9",
        "delete from stock_balances",
        "truncate stock_balances",
        `insert into locations (org_id, warehouse_id, code, name, type)
           values ('${t.orgId}', '${t.warehouseId}', 'Y', 'Y', 'damaged')`,
        "update locations set name = 'x'",
        "delete from locations",
        "truncate locations",
      ]) {
        const err = await failure(app.withScope(t.scope, (tx) => tx.execute(sql.raw(statement))));
        expect(err.code, statement).toBe("42501");
        expect(err.message, statement).toMatch(/permission denied/);
      }
      expect(await stored(t)).toEqual(before);
    });

    it("the relay login holds nothing on the three tables", async () => {
      const c = new Client({ connectionString: tdb.relayUrl });
      await c.connect();
      try {
        for (const table of ["locations", "stock_movements", "stock_balances"]) {
          for (const statement of [`select 1 from ${table}`, `delete from ${table}`]) {
            const err = await failure(c.query(statement));
            expect(err.message, statement).toMatch(/permission denied/);
          }
        }
      } finally {
        await c.end();
      }
    });

    it("a movement names the transaction's own user", async () => {
      const t = await makeTenant();
      const b = await makeTenant();
      for (const actorUserId of [null, b.userId]) {
        expect(await failure(insertRaw(t, { actorUserId }))).toMatchObject({ code: "42501" });
      }
      // A system transaction has none, and may not name one.
      const system = { ...t.scope, userId: null };
      expect(
        await failure(app.withScope(system, (tx) => tx.insert(s.stockMovements).values(raw(t)))),
      ).toMatchObject({ code: "42501" });
      await app.withScope(system, (tx) =>
        tx.insert(s.stockMovements).values(raw(t, { actorUserId: null })),
      );
      expect(await onHand(t)).toBe(5);
    });

    it("another client's product, org or location never fits", async () => {
      const t = await makeTenant();
      const b = await makeTenant();
      const second = await owner.transaction((tx) => addClient(tx, t.orgId, t.warehouseId, "C2"));
      expect(await failure(insertRaw(t, { skuId: second.skuIds[0]! }))).toMatchObject({
        code: "23503",
        constraint: "stock_movements_sku_fk",
      });
      expect(await failure(insertRaw(t, { toLocationId: b.locationId }))).toMatchObject({
        code: "23503",
        constraint: "stock_movements_to_location_fk",
      });
      // A client or an org outside the scope is refused by the policy.
      for (const over of [{ clientId: second.clientId }, { orgId: b.orgId }]) {
        expect(await failure(insertRaw(t, over))).toMatchObject({ code: "42501" });
      }
      expect(await stored(t)).toEqual(nothing);
    });

    it("each rule of a movement is a check or a unique key", async () => {
      const t = await makeTenant();
      const cases: [string, string, Partial<typeof s.stockMovements.$inferInsert>][] = [
        ["23514", "stock_movements_qty_check", { qty: 0 }],
        ["23514", "stock_movements_qty_check", { qty: -1 }],
        ["23514", "stock_movements_qty_check", { qty: 1_000_001 }],
        ["23514", "stock_movements_adjustment_has_reason", { reasonCode: null }],
        ["23514", "stock_movements_adjustment_has_reason", { type: "opening" }],
        [
          "23514",
          "stock_movements_opening_sides_check",
          { type: "opening", reasonCode: null, fromLocationId: t.locationId, toLocationId: null },
        ],
        [
          "23514",
          "stock_movements_opening_sides_check",
          { type: "opening", reasonCode: null, fromLocationId: t.locationId },
        ],
        ["23514", "stock_movements_adjustment_sides_check", { toLocationId: null }],
        ["23514", "stock_movements_adjustment_sides_check", { fromLocationId: t.locationId }],
        ["23514", "stock_movements_type_check", { type: "issue" as "opening", reasonCode: null }],
        ["23514", "stock_movements_reason_code_check", { reasonCode: "theft" as "lost" }],
        ["23514", "stock_movements_other_has_note", { reasonCode: "other" }],
        ["23514", "stock_movements_note_length_check", { note: "" }],
        ["23514", "stock_movements_note_length_check", { note: "x".repeat(501) }],
        ["23514", "stock_movements_scan_id_check", { scanId: randomUUID() }],
        ["23514", "stock_movements_scan_id_check", { scanId: "request:" }],
        ["23514", "stock_movements_scan_id_check", { scanId: `request:${"x".repeat(193)}` }],
        ["23514", "stock_movements_line_no_check", { lineNo: 0 }],
      ];
      for (const reason of STOCK_REASON_CODES) {
        const allowed = STOCK_REASON_DIRECTIONS[reason];
        const base = { reasonCode: reason, note: "why" };
        if (!allowed.includes("add")) {
          cases.push(["23514", "stock_movements_reason_removes_check", base]);
        }
        if (!allowed.includes("remove")) {
          const from = { fromLocationId: t.locationId, toLocationId: null };
          cases.push(["23514", "stock_movements_reason_adds_check", { ...base, ...from }]);
        }
      }
      expect(cases).toHaveLength(23);
      for (const [code, constraint, over] of cases) {
        const err = await failure(insertRaw(t, over));
        expect([err.code, err.constraint], JSON.stringify(over)).toEqual([code, constraint]);
      }
      expect(await stored(t)).toEqual(nothing);

      await insertRaw(t, { type: "opening", reasonCode: null });
      expect(await failure(insertRaw(t, { type: "opening", reasonCode: null }))).toMatchObject({
        code: "23505",
        constraint: "stock_movements_one_opening_key",
      });
      const scanId = key();
      await insertRaw(t, { scanId });
      expect(await failure(insertRaw(t, { scanId }))).toMatchObject({
        code: "23505",
        constraint: "stock_movements_scan_key",
      });
    });

    it("another client's scope reads no movement and no balance", async () => {
      const t = await makeTenant();
      const second = await owner.transaction((tx) => addClient(tx, t.orgId, t.warehouseId, "C2"));
      await post(t, [open(t, t.skuId, 5)]);
      const seen = (scope: TenantScope) =>
        app.withScope(scope, async (tx) => [
          (await tx.select().from(s.stockMovements)).length,
          (await tx.select().from(s.stockBalances)).length,
        ]);
      const b = await makeTenant();
      expect(await seen(t.scope)).toEqual([1, 1]);
      expect(await seen({ ...t.scope, clientIds: "all" })).toEqual([1, 1]);
      expect(await seen({ ...t.scope, clientIds: [second.clientId] })).toEqual([0, 0]);
      expect(await seen({ ...t.scope, clientIds: [] })).toEqual([0, 0]);
      expect(await seen({ ...b.scope, clientIds: "all" })).toEqual([0, 0]);
      // Forged: the other org's scope naming this client.
      expect(await seen({ ...b.scope, clientIds: [t.clientId] })).toEqual([0, 0]);
    });
  });

  describe("AC-3: the trigger applies each movement to its balance", () => {
    it("the first one in creates the balance, later ones add and subtract", async () => {
      const t = await makeTenant();
      await insertRaw(t, { qty: 7 });
      const [first] = (await stored(t)).balances;
      expect(first).toMatchObject({
        orgId: t.orgId,
        clientId: t.clientId,
        skuId: t.skuId,
        locationId: t.locationId,
        onHand: 7,
      });
      await insertRaw(t, { qty: 3 });
      await insertRaw(t, { qty: 9, fromLocationId: t.locationId, toLocationId: null });
      const { balances } = await stored(t);
      expect(balances).toHaveLength(1);
      expect(balances[0]).toMatchObject({ id: first!.id, onHand: 1 });
      expect(balances[0]!.updatedAt.getTime()).toBeGreaterThan(first!.updatedAt.getTime());
      await insertRaw(t, { qty: 1, fromLocationId: t.locationId, toLocationId: null });
      expect(await onHand(t)).toBe(0);
    });

    it("too much out fails, and the whole transaction with it", async () => {
      const t = await makeTenant();
      await insertRaw(t, { qty: 5 });
      const before = await stored(t);
      const out = { fromLocationId: t.locationId, toLocationId: null };
      const err = await failure(
        app.withScope(t.scope, async (tx) => {
          await tx.insert(s.stockMovements).values(raw(t, { qty: 1 }));
          await tx.insert(s.stockMovements).values(raw(t, { qty: 7, ...out }));
        }),
      );
      expect(err).toMatchObject({ code: "23514", constraint: "stock_balances_on_hand_check" });
      expect(await failure(insertRaw(t, { skuId: t.skuId2, ...out }))).toMatchObject({
        code: "PS001",
      });
      expect(await stored(t)).toEqual(before);
    });

    it("many movements of one product at once lose none", async () => {
      const t = await makeTenant();
      await insertRaw(t, { qty: 100 });
      const out = { fromLocationId: t.locationId, toLocationId: null };
      const results = await allAtOnce(
        // 40 in of 3, 60 out of 4: raw, so only the database guards them.
        Array.from(
          { length: 100 },
          (_, i) => () => insertRaw(t, i < 40 ? { qty: 3 } : { qty: 4, ...out }),
        ),
      );
      // The only reason one may fail for.
      for (const r of results) {
        if (r.status === "rejected") {
          expect(await failure(Promise.reject(r.reason as Error))).toMatchObject({
            constraint: "stock_balances_on_hand_check",
          });
        }
      }
      const done = (from: number, to: number) =>
        results.slice(from, to).filter((r) => r.status === "fulfilled").length;
      expect(done(0, 40)).toBe(40);
      expect(await onHand(t)).toBe(100 + 40 * 3 - done(40, 100) * 4);
    });
  });

  describe("postStock", () => {
    it("AC-4: writes the movements, their balances and one event per product", async () => {
      const t = await makeTenant();
      const scanId = key();
      // Sent in an order that is not the id order.
      const lines = [open(t, t.skuId3, 30), open(t, t.skuId, 10), open(t, t.skuId2, 20)];
      const { repeated, movements } = await post(t, lines, { scanId });
      expect(repeated).toBe(false);
      expect(movements.map((m) => [m.lineNo, m.skuId, m.qty])).toEqual([
        [1, t.skuId3, 30],
        [2, t.skuId, 10],
        [3, t.skuId2, 20],
      ]);
      for (const m of movements) {
        expect(m).toMatchObject({
          orgId: t.orgId,
          clientId: t.clientId,
          type: "opening",
          fromLocationId: null,
          toLocationId: t.locationId,
          reasonCode: null,
          note: null,
          scanId,
          actorUserId: t.userId,
        });
        expect(m.createdAt).toEqual(movements[0]!.createdAt);
      }
      const w = await stored(t);
      expect(w.movements).toEqual(movements);
      expect(new Map(w.balances.map((b) => [b.skuId, b.onHand]))).toEqual(
        new Map([
          [t.skuId, 10],
          [t.skuId2, 20],
          [t.skuId3, 30],
        ]),
      );
      expect(
        w.events
          .map((e) => ({ type: e.type, clientId: e.clientId, payload: e.payload }))
          .sort((a, b) => JSON.stringify(a.payload).localeCompare(JSON.stringify(b.payload))),
      ).toEqual(
        [t.skuId, t.skuId2, t.skuId3].map((skuId) => ({
          type: "stock.changed",
          clientId: t.clientId,
          payload: { skuId },
        })),
      );
    });

    it("a product on several lines counts together, and has one event", async () => {
      const t = await makeTenant();
      await post(t, [open(t, t.skuId, 10)]);
      const { movements } = await post(t, [
        remove(t, t.skuId, 4),
        add(t, t.skuId, 1),
        remove(t, t.skuId, 7),
      ]);
      expect(movements).toHaveLength(3);
      expect(await onHand(t)).toBe(0);
      expect((await stored(t)).events).toHaveLength(2);
    });

    it("a system transaction posts with no actor", async () => {
      const t = await makeTenant();
      const { movements } = await post(t, [open(t, t.skuId, 1)], {}, { ...t.scope, userId: null });
      expect(movements[0]!.actorUserId).toBeNull();
    });

    it("bad input names its fields and never reaches the database", async () => {
      const t = await makeTenant();
      const run = async (input: unknown) => {
        const err = await failure(
          app.withScope(t.scope, (tx) => postStock(tx, input as StockPostInput)),
        );
        expect(err).toBeInstanceOf(StockInputError);
        return (err as unknown as StockInputError).fields;
      };
      const base = { clientId: t.clientId, scanId: key() };
      expect(await run(undefined)).toEqual(["input"]);
      expect(await run({ ...base, lines: [] })).toEqual(["lines"]);
      expect(await run({ ...base, lines: [open(t, t.skuId, 0)] })).toEqual(["lines.0.quantity"]);
      expect(await run({ ...base, scanId: randomUUID(), lines: [open(t, t.skuId, 1)] })).toEqual([
        "scanId",
      ]);
      expect(
        await run({ ...base, lines: [add(t, t.skuId, 1, { reasonCode: "damaged" })] }),
      ).toEqual(["lines.0.toLocationId"]);
      expect(await stored(t)).toEqual(nothing);
    });

    describe("AC-5: one key, one post", () => {
      it("a repeat returns the first rows and writes nothing, also in capitals", async () => {
        const t = await makeTenant();
        const k = randomUUID();
        expect(requestScanId(k.toUpperCase())).toBe(`request:${k}`);
        const lines = [open(t, t.skuId2, 2), open(t, t.skuId, 1)];
        const first = await post(t, lines, { scanId: requestScanId(k) });
        const before = await stored(t);
        const again = await post(
          t,
          lines.map((l) => ({ ...l, skuId: l.skuId.toUpperCase() })),
          { scanId: requestScanId(k.toUpperCase()), clientId: t.clientId.toUpperCase() },
        );
        expect(again).toEqual({ repeated: true, movements: first.movements });
        expect(await stored(t)).toEqual(before);
      });

      it("a repeat is still answered after the client and the product were archived", async () => {
        const t = await makeTenant();
        const scanId = key();
        const lines = [open(t, t.skuId, 1)];
        await post(t, lines, { scanId });
        await owner.transaction(async (tx) => {
          const archived = { status: "archived" as const, archivedAt: new Date() };
          await tx.update(s.skus).set(archived).where(eq(s.skus.id, t.skuId));
          await tx.update(s.clients).set(archived).where(eq(s.clients.id, t.clientId));
        });
        expect((await post(t, lines, { scanId })).repeated).toBe(true);
      });

      it("the same key with anything else is a conflict", async () => {
        const t = await makeTenant();
        const second = await owner.transaction((tx) => addClient(tx, t.orgId, t.warehouseId, "C2"));
        const wide: TenantScope = { ...t.scope, clientIds: [t.clientId, second.clientId] };
        await post(t, [open(t, t.skuId, 9), open(t, t.skuId2, 9)]);
        const scanId = key();
        const line = add(t, t.skuId, 2, { reasonCode: "other", note: "why" });
        await post(t, [line], { scanId });
        const before = await stored(t);
        const others: [string, Line[], Partial<StockPostInput>?][] = [
          ["product", [{ ...line, skuId: t.skuId2 }]],
          ["quantity", [{ ...line, quantity: 3 }]],
          ["reason", [{ ...line, reasonCode: "found" }]],
          ["note", [{ ...line, note: "because" }]],
          ["no note", [{ ...line, reasonCode: "found", note: undefined }]],
          ["side", [remove(t, t.skuId, 2, { reasonCode: "other", note: "why" })]],
          ["kind", [open(t, t.skuId3, 2)]],
          ["more lines", [line, line]],
          ["client", [line], { clientId: second.clientId }],
          ["client and product", [open(t, second.skuIds[0]!, 2)], { clientId: second.clientId }],
        ];
        for (const [what, lines, over] of others) {
          const err = await failure(post(t, lines, { scanId, ...over }, wide));
          expect(err, what).toBeInstanceOf(StockRequestKeyConflictError);
        }
        expect(await stored(t)).toEqual(before);
        // Fewer lines than the first post.
        const two = key();
        await post(t, [line, line], { scanId: two });
        expect(await failure(post(t, [line], { scanId: two }))).toBeInstanceOf(
          StockRequestKeyConflictError,
        );
      });

      it("a key used where this scope cannot see is a conflict; another org's is free", async () => {
        const t = await makeTenant();
        const second = await owner.transaction((tx) => addClient(tx, t.orgId, t.warehouseId, "C2"));
        const scanId = key();
        await post(t, [open(t, t.skuId, 1)], { scanId });
        const blind: TenantScope = { ...t.scope, clientIds: [second.clientId] };
        expect(
          await failure(
            post(t, [open(t, second.skuIds[0]!, 1)], { scanId, clientId: second.clientId }, blind),
          ),
        ).toBeInstanceOf(StockRequestKeyConflictError);
        expect((await stored(t)).movements).toHaveLength(1);
        const b = await makeTenant();
        expect((await post(b, [open(b, b.skuId, 1)], { scanId })).repeated).toBe(false);
      });

      it.each(["opening", "correction"])(
        "20 requests with one key at once are one post (%s)",
        async (kind) => {
          const t = await makeTenant();
          const scanId = key();
          const line = kind === "opening" ? open(t, t.skuId, 5) : add(t, t.skuId, 5);
          const results = await Promise.all(
            Array.from({ length: 20 }, () => post(t, [line], { scanId })),
          );
          expect(results.filter((r) => !r.repeated)).toHaveLength(1);
          expect(new Set(results.map((r) => r.movements[0]!.id)).size).toBe(1);
          const w = await stored(t);
          expect([w.movements.length, w.events.length]).toEqual([1, 1]);
          expect(await onHand(t)).toBe(5);
        },
      );
    });

    describe("AC-6 and AC-11: locks, and never below zero", () => {
      it("two posts that name two products in opposite order, 50 times, never deadlock", async () => {
        const t = await makeTenant();
        for (let i = 0; i < 50; i++) {
          await Promise.all([
            post(t, [add(t, t.skuId, 1), add(t, t.skuId2, 1)]),
            post(t, [add(t, t.skuId2, 1), add(t, t.skuId, 1)]),
          ]);
        }
        expect([await onHand(t), await onHand(t, t.skuId2)]).toEqual([100, 100]);
      }, 60_000);

      it("a transaction that posts twice locks all its products first, 50 times, never deadlocks", async () => {
        const t = await makeTenant();
        const twice = (first: string, second: string) =>
          app.withScope(t.scope, async (tx) => {
            await lockSkusForStock(tx, [first, second]);
            for (const skuId of [first, second]) {
              await postStock(tx, {
                clientId: t.clientId,
                scanId: key(),
                lines: [add(t, skuId, 1)],
              });
            }
          });
        for (let i = 0; i < 50; i++) {
          await Promise.all([twice(t.skuId, t.skuId2), twice(t.skuId2, t.skuId)]);
        }
        expect([await onHand(t), await onHand(t, t.skuId2)]).toEqual([100, 100]);
      }, 60_000);

      it("two removals for the last units: one goes through, the other is told what is left", async () => {
        const t = await makeTenant();
        await post(t, [open(t, t.skuId, 10)]);
        for (let i = 0; i < 20; i++) {
          const results = await Promise.allSettled([
            post(t, [remove(t, t.skuId, 7)]),
            post(t, [remove(t, t.skuId, 7)]),
          ]);
          const refused = results.flatMap((r) =>
            r.status === "rejected" ? [r.reason as Error] : [],
          );
          expect(refused).toHaveLength(1);
          expect(refused[0]).toBeInstanceOf(InsufficientStockError);
          expect(refused[0]).toMatchObject({ onHand: 3, line: { index: 0, skuId: t.skuId } });
          expect(await onHand(t)).toBe(3);
          await post(t, [add(t, t.skuId, 7)]);
        }
      }, 30_000);

      it("a removal larger than the on hand writes nothing, also added up over lines", async () => {
        const t = await makeTenant();
        expect(await failure(post(t, [remove(t, t.skuId, 1)]))).toMatchObject({ onHand: 0 });
        expect(await stored(t)).toEqual(nothing);
        await post(t, [open(t, t.skuId, 10), open(t, t.skuId2, 10)]);
        const before = await stored(t);
        const err = await failure(
          post(t, [remove(t, t.skuId2, 1), remove(t, t.skuId, 6), remove(t, t.skuId, 5)]),
        );
        expect(err).toMatchObject({ onHand: 4, line: { index: 2, skuId: t.skuId } });
        expect(await stored(t)).toEqual(before);
      });

      it("the locks and the ledger hold under 120 mixed posts at once", async () => {
        const t = await makeTenant();
        const skuIds = [t.skuId, t.skuId2, t.skuId3];
        await post(
          t,
          skuIds.map((id) => open(t, id, 50)),
        );
        // Fixed, not random, so a failure can be repeated.
        const plan = Array.from({ length: 120 }, (_, i) => {
          const [a, b] = [skuIds[i % 3]!, skuIds[(i + 1 + (i % 2)) % 3]!];
          const n = (i % 7) + 1;
          return { lines: [remove(t, a, n * 2), add(t, b, n)], a, b, n };
        });
        const results = await allAtOnce(plan.map((p) => () => post(t, p.lines)));
        const want = new Map(skuIds.map((id) => [id, 50]));
        results.forEach((r, i) => {
          if (r.status === "rejected") {
            expect(r.reason).toBeInstanceOf(InsufficientStockError);
            return;
          }
          const { a, b, n } = plan[i]!;
          want.set(a, want.get(a)! - n * 2);
          want.set(b, want.get(b)! + n);
        });
        expect(results.some((r) => r.status === "rejected")).toBe(true);
        expect(results.some((r) => r.status === "fulfilled")).toBe(true);
        const { balances } = await stored(t);
        expect(new Map(balances.map((b) => [b.skuId, b.onHand]))).toEqual(want);
        for (const b of balances) expect(b.onHand).toBeGreaterThanOrEqual(0);
      }, 60_000);
    });

    describe("AC-7: who and what is refused", () => {
      const refusal = async (p: Promise<unknown>) => {
        const err = await failure(p);
        expect(err).toBeInstanceOf(StockRefusedError);
        const { code, line } = err as unknown as StockRefusedError;
        return line ? [code, line.index] : code;
      };

      it("every kind has its rules, and both kinds are refused the same way", async () => {
        expect(Object.keys(STOCK_KIND_RULES).sort()).toEqual([...STOCK_MOVEMENT_TYPES].sort());
        const cases: [ClientFields, string][] = [
          [{ status: "archived", archivedAt: new Date() }, "CLIENT_ARCHIVED"],
          [{ shippingOnly: true }, "CLIENT_SHIPPING_ONLY"],
        ];
        for (const [fields, code] of cases) {
          const t = await makeTenant(fields);
          expect(await refusal(post(t, [open(t, t.skuId, 1)]))).toBe(code);
          expect(await refusal(post(t, [add(t, t.skuId, 1)]))).toBe(code);
          expect(await stored(t)).toEqual(nothing);
        }
      });

      it.each(["onboarding", "active", "paused"] as const)(
        "a client that is %s is fine",
        async (status) => {
          const t = await makeTenant({ status });
          await post(t, [open(t, t.skuId, 1)]);
          expect(await onHand(t)).toBe(1);
        },
      );

      it("a product that is archived, missing, hidden or another client's names its line", async () => {
        const t = await makeTenant();
        const b = await makeTenant();
        const second = await owner.transaction((tx) => addClient(tx, t.orgId, t.warehouseId, "C2"));
        const both: TenantScope = { ...t.scope, clientIds: [t.clientId, second.clientId] };
        const good = open(t, t.skuId, 1);
        for (const [skuId, scope] of [
          [randomUUID(), t.scope],
          [b.skuId, t.scope],
          [second.skuIds[0]!, t.scope],
          [second.skuIds[0]!, both],
        ] as const) {
          expect(await refusal(post(t, [good, open(t, skuId, 1)], {}, scope))).toEqual([
            "SKU_NOT_FOUND",
            1,
          ]);
        }
        // Either mark means archived.
        for (const mark of [{ status: "archived" as const }, { archivedAt: new Date() }]) {
          await owner.transaction((tx) =>
            tx
              .update(s.skus)
              .set({ status: "active", archivedAt: null, ...mark })
              .where(eq(s.skus.id, t.skuId2)),
          );
          expect(await refusal(post(t, [good, open(t, t.skuId2, 1)]))).toEqual(["SKU_ARCHIVED", 1]);
          expect(await refusal(post(t, [good, add(t, t.skuId2, 1)]))).toEqual(["SKU_ARCHIVED", 1]);
        }
        expect(await stored(t)).toEqual(nothing);
      });

      it("a location of another warehouse or org is not found", async () => {
        const t = await makeTenant();
        const b = await makeTenant();
        const other = await owner.transaction(async (tx) => {
          const [wh] = await tx
            .insert(s.warehouses)
            .values({ orgId: t.orgId, code: "W2", name: "W2" })
            .returning();
          return ensureTestStockLocation(tx, wh!);
        });
        for (const toLocationId of [other, b.locationId, randomUUID()]) {
          expect(await refusal(post(t, [{ ...open(t, t.skuId, 1), toLocationId }]))).toEqual([
            "LOCATION_NOT_FOUND",
            0,
          ]);
        }
        expect(await stored(t)).toEqual(nothing);
      });
    });

    describe("AC-9: opening stock is once per product", () => {
      const isAlready = async (p: Promise<unknown>, index: number, skuId: string) =>
        expect(await failure(p)).toMatchObject({
          code: "OPENING_ALREADY_POSTED",
          line: { index, skuId },
        });

      it("refused after an opening, after any correction, and twice in one post", async () => {
        const t = await makeTenant();
        await post(t, [open(t, t.skuId, 5)]);
        await post(t, [add(t, t.skuId2, 1)]);
        await post(t, [remove(t, t.skuId2, 1)]);
        const before = await stored(t);
        await isAlready(post(t, [open(t, t.skuId3, 1), open(t, t.skuId, 5)]), 1, t.skuId);
        // On hand is zero again, and it still counts as counted.
        await isAlready(post(t, [open(t, t.skuId2, 5)]), 0, t.skuId2);
        await isAlready(post(t, [open(t, t.skuId3, 1), open(t, t.skuId3, 1)]), 1, t.skuId3);
        await isAlready(post(t, [add(t, t.skuId3, 1), open(t, t.skuId3, 1)]), 1, t.skuId3);
        expect(await stored(t)).toEqual(before);
      });

      it("two at once with different keys: one posts, one is refused, 20 times", async () => {
        for (let i = 0; i < 20; i++) {
          const t = await makeTenant();
          const results = await Promise.allSettled([
            post(t, [open(t, t.skuId, 5)]),
            post(t, [open(t, t.skuId, 5)]),
          ]);
          const refused = results.flatMap((r) =>
            r.status === "rejected" ? [r.reason as Error] : [],
          );
          expect(refused).toMatchObject([{ code: "OPENING_ALREADY_POSTED" }]);
          expect(await onHand(t)).toBe(5);
        }
      }, 30_000);

      it("an opening waits for a correction in flight, then sees it", async () => {
        const t = await makeTenant();
        // No unique index covers this one: only the product lock does.
        const open1 = await held(
          (fn) => app.withScope(t.scope, fn),
          (tx) =>
            postStock(tx, { clientId: t.clientId, scanId: key(), lines: [add(t, t.skuId, 2)] }),
        );
        const opening = failure(post(t, [open(t, t.skuId, 5)]));
        await waitForLockWaits();
        await open1.commit();
        expect(await opening).toMatchObject({ code: "OPENING_ALREADY_POSTED" });
        expect(await onHand(t)).toBe(2);
      });
    });

    describe("AC-18 and AC-4: a post against a change to its client", () => {
      /** What the archive and the edit of spec 0015 do: the row lock first, then the change. */
      const command = (t: Tenant, set: ClientFields) =>
        held(
          (fn) => app.withScope({ ...t.scope, clientIds: "all" }, fn),
          async (tx) => {
            await tx
              .select({ id: s.clients.id })
              .from(s.clients)
              .where(eq(s.clients.id, t.clientId))
              .for("update");
            await tx.update(s.clients).set(set).where(eq(s.clients.id, t.clientId));
          },
        );
      const changes: [string, ClientFields][] = [
        ["CLIENT_ARCHIVED", { status: "archived", archivedAt: new Date() }],
        ["CLIENT_SHIPPING_ONLY", { shippingOnly: true }],
      ];

      it.each(changes)("the post waits for the command and fails with %s", async (code, set) => {
        const t = await makeTenant();
        const change = await command(t, set);
        const result = failure(post(t, [open(t, t.skuId, 5)]));
        await waitForLockWaits();
        await change.commit();
        expect(await result).toMatchObject({ code });
        expect(await stored(t)).toEqual(nothing);
      });

      it.each(changes)(
        "a caller that catches %s and commits other work keeps nothing of the post",
        async (code, set) => {
          const t = await makeTenant();
          const change = await command(t, set);
          const caller = app.withScope(t.scope, async (tx) => {
            const err = await failure(
              postStock(tx, {
                clientId: t.clientId,
                scanId: key(),
                lines: [open(t, t.skuId, 5), open(t, t.skuId2, 5)],
              }),
            );
            // The transaction is still usable.
            await recordAudit(tx, {
              action: "sku.created",
              orgId: t.orgId,
              clientId: t.clientId,
              targetId: t.skuId,
              details: { barcodeCount: 0 },
            });
            return err;
          });
          await waitForLockWaits();
          await change.commit();
          expect(await caller).toMatchObject({ code });
          const w = await stored(t);
          expect(w).toMatchObject({ movements: [], balances: [], events: [] });
          expect(w.audit).toHaveLength(1);
        },
      );
    });
  });

  describe("AC-20: what later features read", () => {
    it("lockSkusForStock returns the visible rows by id, and holds them", async () => {
      const t = await makeTenant();
      const b = await makeTenant();
      await owner.transaction((tx) =>
        tx.update(s.skus).set({ safetyStock: 4 }).where(eq(s.skus.id, t.skuId)),
      );
      let rows: Awaited<ReturnType<typeof lockSkusForStock>> = [];
      const lock = await held(
        (fn) => app.withScope(t.scope, fn),
        async (tx) => {
          rows = await lockSkusForStock(tx, [t.skuId3, b.skuId, t.skuId, randomUUID()]);
        },
      );
      expect(rows).toEqual([
        {
          id: t.skuId,
          orgId: t.orgId,
          clientId: t.clientId,
          status: "active",
          archivedAt: null,
          safetyStock: 4,
        },
        expect.objectContaining({ id: t.skuId3, safetyStock: 0 }),
      ]);
      // A post on a locked product waits; one on a free product does not.
      await post(t, [open(t, t.skuId2, 1)]);
      let done = false;
      const waiting = post(t, [open(t, t.skuId, 1)]).then(() => (done = true));
      await waitForLockWaits();
      expect(done).toBe(false);
      await lock.commit();
      await waiting;
      expect(await onHand(t)).toBe(1);
    });

    it("readSellableOnHand counts sellable places of one warehouse only", async () => {
      const t = await makeTenant();
      const place = (code: string, type: "sellable" | "quarantine", warehouseId = t.warehouseId) =>
        owner.transaction(async (tx) => {
          const [row] = await tx
            .insert(s.locations)
            .values({ orgId: t.orgId, warehouseId, code, name: code, type })
            .returning();
          return row!.id;
        });
      const shelf = await place("A-01", "sellable");
      const quarantine = await place("Q", "quarantine");
      await post(t, [
        open(t, t.skuId, 5),
        add(t, t.skuId, 3, { toLocationId: shelf }),
        add(t, t.skuId, 40, { toLocationId: quarantine }),
      ]);
      const read = (warehouseId: string) =>
        app.withScope(t.scope, (tx) =>
          readSellableOnHand(tx, { warehouseId, skuIds: [t.skuId, t.skuId2] }),
        );
      expect(await read(t.warehouseId)).toEqual(
        new Map([
          [t.skuId, 8],
          [t.skuId2, 0],
        ]),
      );
      const [w2] = await owner.transaction((tx) =>
        tx.insert(s.warehouses).values({ orgId: t.orgId, code: "W2", name: "W2" }).returning(),
      );
      expect((await read(w2!.id)).get(t.skuId)).toBe(0);
    });

    it("countClientStockOnHand counts products above zero, once each, in any place", async () => {
      const t = await makeTenant();
      const count = () => app.withScope(t.scope, (tx) => countClientStockOnHand(tx, t.clientId));
      expect(await count()).toBe(0);
      const quarantine = await owner.transaction(async (tx) => {
        const [row] = await tx
          .insert(s.locations)
          .values({
            orgId: t.orgId,
            warehouseId: t.warehouseId,
            code: "Q",
            name: "Q",
            type: "quarantine",
          })
          .returning();
        return row!.id;
      });
      await post(t, [
        open(t, t.skuId, 5),
        add(t, t.skuId, 5, { toLocationId: quarantine }),
        open(t, t.skuId2, 1),
      ]);
      expect(await count()).toBe(2);
      await post(t, [remove(t, t.skuId2, 1), remove(t, t.skuId, 5)]);
      expect(await count()).toBe(1);
    });
  });

  describe("AC-17: the ledger against the balances", () => {
    it("a balance changed outside the ledger is found, in both directions", async () => {
      const t = await makeTenant();
      await post(t, [open(t, t.skuId, 5), open(t, t.skuId2, 6)]);
      const change = (statement: string) =>
        owner.transaction((tx) => tx.execute(sql.raw(statement)));
      const relay = new Client({ connectionString: tdb.relayUrl });
      await relay.connect();
      const differences = async () =>
        (
          await relay.query<{ sku_id: string; on_hand: string; ledger: string }>(
            "select * from app.stock_ledger_differences() order by sku_id",
          )
        ).rows;
      try {
        expect(await differences()).toEqual([]);
        await change(`update stock_balances set on_hand = 9 where sku_id = '${t.skuId}'`);
        await change(`delete from stock_balances where sku_id = '${t.skuId2}'`);
        await change(
          `insert into stock_balances (org_id, client_id, sku_id, location_id, on_hand)
           values ('${t.orgId}', '${t.clientId}', '${t.skuId3}', '${t.locationId}', 1)`,
        );
        const ids = { org_id: t.orgId, client_id: t.clientId, location_id: t.locationId };
        expect(await differences()).toEqual([
          { ...ids, sku_id: t.skuId, on_hand: "9", ledger: "5" },
          { ...ids, sku_id: t.skuId2, on_hand: "0", ledger: "6" },
          { ...ids, sku_id: t.skuId3, on_hand: "1", ledger: "0" },
        ]);
        await expect(expectLedgerMatches(owner)).rejects.toThrow("differ from the ledger");
      } finally {
        await relay.end();
        await change(`update stock_balances set on_hand = 5 where sku_id = '${t.skuId}'`);
        await change(`delete from stock_balances where sku_id = '${t.skuId3}'`);
        await change(
          `insert into stock_balances (org_id, client_id, sku_id, location_id, on_hand)
           values ('${t.orgId}', '${t.clientId}', '${t.skuId2}', '${t.locationId}', 6)`,
        );
      }
    });

    it("both functions belong to the migrator, with a pinned search_path and no public grant", async () => {
      const { rows } = await owner.transaction((tx) =>
        tx.execute(sql`
          select p.proname as name, p.prosecdef as definer, p.proconfig as config,
                 pg_get_userbyid(p.proowner) = current_user as own,
                 exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) as public,
                 has_function_privilege('pns_app', p.oid, 'EXECUTE') as app,
                 has_function_privilege('pns_relay', p.oid, 'EXECUTE') as relay
            from pg_proc p
           where p.proname in ('apply_stock_movement', 'stock_ledger_differences') order by 1`),
      );
      const both = {
        definer: true,
        config: ["search_path=pg_catalog, pg_temp"],
        own: true,
        public: false,
        app: false,
      };
      expect(rows).toEqual([
        { name: "apply_stock_movement", ...both, relay: false },
        { name: "stock_ledger_differences", ...both, relay: true },
      ]);
    });

    it("the app login may run neither the check nor the trigger's function", async () => {
      const t = await makeTenant();
      for (const statement of [
        "select * from app.stock_ledger_differences()",
        "select app.apply_stock_movement()",
      ]) {
        const err = await failure(app.withScope(t.scope, (tx) => tx.execute(sql.raw(statement))));
        expect(err.message, statement).toMatch(/permission denied for function/);
      }
    });
  });
});

// AC-4: `postStock` is the only code that inserts a movement.
it("nothing outside packages/db/src/stock inserts into stock_movements", () => {
  const root = resolve(__dirname, "../../../..");
  const files = ["apps", "packages"].flatMap((top) =>
    readdirSync(join(root, top), { recursive: true, encoding: "utf8" })
      // Forward slashes on every system, so the filters below also work on Windows.
      .map((f) => join(top, f).split(sep).join("/"))
      .filter((f) => /\.(ts|tsx|mts|mjs|js|sql)$/.test(f))
      .filter((f) => !/(^|\/)(node_modules|dist|\.next|\.turbo)\//.test(f))
      .filter((f) => !/\.(test|spec)\.tsx?$/.test(f)),
  );
  const inserts =
    /insert\(\s*(?:\w+\.)*stockMovements\b|insert\s+into\s+(?:public\.)?"?stock_movements\b/i;
  const found = files.filter((f) => inserts.test(readFileSync(join(root, f), "utf8")));
  expect(found).toEqual(["packages/db/src/stock/post.ts"]);
  // The pattern does see the ways it could be written.
  for (const text of [
    "tx.insert(stockMovements)",
    "tx.insert(s.stockMovements)",
    "tx\n.insert(\n schema.stockMovements)",
    'INSERT INTO "stock_movements" (',
    "insert into public.stock_movements (",
  ]) {
    expect(inserts.test(text), text).toBe(true);
  }
});
