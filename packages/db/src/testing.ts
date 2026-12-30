import { randomBytes, randomUUID } from "node:crypto";
import type { HoldReason } from "@pns/domain";
import type { ImportOrderInput } from "@pns/shared";
import { and, asc, eq, sql } from "drizzle-orm";
import { Client } from "pg";
import { APP_ROLE, AUTH_ROLE, type MigratorDatabase, RELAY_ROLE, type Tx } from "./database";
import { runMigrations } from "./migrate";
import { applyOrderCommand, importOrder, manualSourceId, type OrderRow } from "./orders/index";
import { liveLinesOf } from "./orders/facts";
import type { DataProtection } from "./protection";
import { setupRoles, urlForRole, type RolePasswords } from "./roles";
import { orderLines, orders, skus, stores } from "./schema";
import { defaultStockLocation, postStock, requestScanId, settleOrderStock } from "./stock/index";
import { ensureDefaultStockLocation } from "./stock/reads";

/**
 * The passwords `db:roles` uses (`DATABASE_APP_PASSWORD`, `DATABASE_RELAY_PASSWORD`,
 * `DATABASE_AUTH_PASSWORD`). Roles belong to the whole cluster, so the test helper
 * sets the same ones a developer's `.env` has, never a default that would lock
 * their local app out.
 */
export function testPasswords(): RolePasswords {
  const appPassword = process.env.DATABASE_APP_PASSWORD;
  const relayPassword = process.env.DATABASE_RELAY_PASSWORD;
  const authPassword = process.env.DATABASE_AUTH_PASSWORD;
  if (!appPassword || !relayPassword || !authPassword) {
    throw new Error(
      "Integration tests set the pns_app, pns_relay and pns_auth passwords: export " +
        "DATABASE_APP_PASSWORD, DATABASE_RELAY_PASSWORD and DATABASE_AUTH_PASSWORD (the same " +
        "values db:roles uses, see .env.example).",
    );
  }
  return { appPassword, relayPassword, authPassword };
}

/**
 * The privileged URL integration tests start from. Never `DATABASE_URL`: that is the
 * `pns_app` login, which can't create a database.
 */
export const testBaseUrl = (): string | undefined => process.env.DATABASE_MIGRATOR_URL;

/**
 * Roles are shared by the whole cluster, so two test files setting the same role's
 * password at once fail with "tuple concurrently updated". Every test that runs
 * `setupRoles` does it inside this lock, taken in the base database all test files
 * share, so they queue instead.
 */
export async function withRolesLock<T>(baseUrl: string, fn: () => Promise<T>): Promise<T> {
  const lock = new Client({ connectionString: baseUrl });
  await lock.connect();
  try {
    await lock.query("select pg_advisory_lock(hashtext('pns_test_roles'))");
    return await fn();
  } finally {
    await lock.end(); // ending the session releases the lock
  }
}

export interface TestDatabase {
  /** The migrator (owner) login: not filtered by row level security. */
  url: string;
  /** `pns_app`, as the API connects. */
  appUrl: string;
  /** `pns_relay`, as the outbox relay connects. */
  relayUrl: string;
  /** `pns_auth`, as Better Auth and the session guard connect (ADR 0005). */
  authUrl: string;
  drop: () => Promise<void>;
}

/**
 * A throwaway, migrated database for one test file, created next to `baseUrl`'s
 * database (the login needs CREATEDB and CREATEROLE, as in CI and local dev). Runs
 * `db:roles` too, so `appUrl`, `relayUrl` and `authUrl` can log in. `drop()` removes it.
 */
export async function createTestDatabase(baseUrl: string): Promise<TestDatabase> {
  const passwords = testPasswords(); // before anything is created
  const name = `pns_test_${randomBytes(6).toString("hex")}`;
  const admin = new Client({ connectionString: baseUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  const drop = async () => {
    const c = new Client({ connectionString: baseUrl });
    await c.connect();
    try {
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    } finally {
      await c.end();
    }
  };
  try {
    await runMigrations(url.toString());
    await withRolesLock(baseUrl, () => setupRoles(url.toString(), passwords));
  } catch (error) {
    await drop(); // the caller never gets `drop` on this path
    throw error;
  }
  return {
    url: url.toString(),
    appUrl: urlForRole(url.toString(), APP_ROLE, passwords.appPassword),
    relayUrl: urlForRole(url.toString(), RELAY_ROLE, passwords.relayPassword),
    authUrl: urlForRole(url.toString(), AUTH_ROLE, passwords.authPassword),
    drop,
  };
}

/** Fresh 32 byte base64 keys for tests. */
export const testKey = () => randomBytes(32).toString("base64");

const TEST_SHIP_TO = {
  name: "Jane Smith",
  address1: "1 Main St",
  city: "Austin",
  region: "TX",
  postalCode: "78701",
} as const;

/**
 * An order made through the real functions, so it has its history and passes the status
 * guard as `pns_app` (spec 0013 AC-23). Tests never insert an order row themselves.
 * `NEW` (the default) has one line no product matches. `READY_TO_SHIP` and `AWAITING_STOCK`
 * need an active client with an active SKU. For a client with stock control `READY_TO_SHIP`
 * posts the units its lines need and reserves them, so its warehouse needs a default location
 * (`ensureTestStockLocation`); `AWAITING_STOCK` holds nothing, so its short answer is given
 * here, and it needs a client that is not shipping only. `ON_HOLD` and `CANCELLED` go
 * through the real commands with their note (spec 0018), and a cancel needs a scope with a
 * user. `order` overrides any input field.
 */
export async function createTestOrder(
  tx: Tx,
  dp: DataProtection,
  options: {
    storeId: string;
    status?: "NEW" | "READY_TO_SHIP" | "AWAITING_STOCK" | "ON_HOLD" | "CANCELLED";
    order?: Partial<ImportOrderInput>;
    /** For `ON_HOLD`; `other` needs a `noteBody` too. */
    holdReason?: HoldReason;
    /** The text of its hold or cancel. A cancel says "Test cancel" without one. */
    noteBody?: string;
  },
): Promise<OrderRow> {
  const { storeId, status = "NEW", holdReason = "customer_request", noteBody } = options;
  let skuId: string | undefined;
  if (status === "READY_TO_SHIP" || status === "AWAITING_STOCK") {
    const [sku] = await tx
      .select({ id: skus.id })
      .from(skus)
      .innerJoin(stores, eq(stores.clientId, skus.clientId))
      .where(and(eq(stores.id, storeId), eq(skus.status, "active")))
      .limit(1);
    skuId = sku?.id;
  }
  let { order } = await importOrder(tx, dp, {
    storeId,
    source: "manual",
    sourceId: manualSourceId(randomUUID()),
    placedAt: new Date(),
    shipTo: TEST_SHIP_TO,
    lines: [{ title: "Tee", quantity: 1, skuId }],
    ...options.order,
  });
  if (status === "READY_TO_SHIP" && order.readinessBlockers.join() === "stock_pending") {
    order = await reserveForTestOrder(tx, order);
  }
  if (order.status !== status) {
    const next = {
      READY_TO_SHIP: undefined,
      AWAITING_STOCK: { command: { type: "stock_short" } },
      ON_HOLD: { command: { type: "hold", reason: holdReason }, note: { body: noteBody } },
      CANCELLED: { command: { type: "cancel" }, note: { body: noteBody ?? "Test cancel" } },
      NEW: undefined,
    } as const;
    const step = next[status];
    if (step) ({ order } = await applyOrderCommand(tx, { orderId: order.id, ...step }, dp));
  }
  if (order.status !== status) {
    throw new Error(
      `createTestOrder: wanted ${status}, got ${order.status} (${order.readinessBlockers.join(", ")})`,
    );
  }
  return order;
}

/** Puts the units of the order's lines on the shelf and settles it, as the worker would. */
async function reserveForTestOrder(tx: Tx, order: OrderRow): Promise<OrderRow> {
  const location = await defaultStockLocation(tx, order.warehouseId).catch(() => {
    throw new Error(
      "createTestOrder: the warehouse has no default stock location; call ensureTestStockLocation first",
    );
  });
  const lines = await tx
    .select({
      skuId: sql<string>`${orderLines.skuId}`,
      quantity: sql`sum(${orderLines.quantity})`.mapWith(Number),
    })
    .from(orderLines)
    .where(liveLinesOf(order.id))
    .groupBy(orderLines.skuId)
    .orderBy(asc(orderLines.skuId));
  await postStock(tx, {
    clientId: order.clientId,
    scanId: requestScanId(randomUUID()),
    lines: lines.map(({ skuId, quantity }) => ({
      skuId,
      quantity,
      type: "adjustment",
      toLocationId: location.id,
      reasonCode: "received",
    })),
  });
  await settleOrderStock(tx, order.id);
  const [settled] = await tx.select().from(orders).where(eq(orders.id, order.id));
  return settled!;
}

/**
 * The default stock location of a warehouse a test made (spec 0017 AC-24): a test database is
 * migrated while it is still empty, so the migration made none. Give it the migrator's
 * transaction; the app login cannot write a location.
 */
export async function ensureTestStockLocation(
  tx: Tx,
  warehouse: { id: string; orgId: string },
): Promise<string> {
  await ensureDefaultStockLocation(tx, warehouse);
  return (await defaultStockLocation(tx, warehouse.id)).id;
}

/**
 * Fails when any balance of the database differs from the sum of its movements (spec 0017
 * AC-17). Every stock test calls it when it ends.
 */
export async function expectLedgerMatches(owner: MigratorDatabase): Promise<void> {
  const { rows } = await owner.transaction((tx) =>
    tx.execute(sql`select * from app.stock_ledger_differences()`),
  );
  if (rows.length > 0) {
    throw new Error(`Stock balances differ from the ledger: ${JSON.stringify(rows)}`);
  }
}

/**
 * Fails when any order and its reservations disagree, or a product holds more than its shelf
 * (spec 0021 AC-19), with no time to settle. Every reservation test calls it when it ends.
 */
export async function expectReservationsMatch(owner: MigratorDatabase): Promise<void> {
  const { rows } = await owner.transaction((tx) =>
    tx.execute(sql`select * from app.stock_reservation_differences('0 seconds')`),
  );
  if (rows.length > 0) {
    throw new Error(`Reservations differ from the orders: ${JSON.stringify(rows)}`);
  }
}
