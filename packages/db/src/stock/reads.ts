import { and, asc, countDistinct, eq, gt, inArray, sql } from "drizzle-orm";
import type { Tx } from "../database";
import { locations, skus, stockBalances } from "../schema";

/** The one location of a warehouse until feature 37 (the migration and the seed make it). */
const DEFAULT_STOCK_LOCATION = {
  code: "GENERAL",
  name: "General stock",
  type: "sellable",
  isDefault: true,
} as const;

/** The warehouse's default location. None is a broken setup, not a mistake of the caller. */
export async function defaultStockLocation(tx: Tx, warehouseId: string) {
  const [row] = await tx
    .select({ id: locations.id, code: locations.code, name: locations.name })
    .from(locations)
    .where(and(eq(locations.warehouseId, warehouseId), eq(locations.isDefault, true)));
  if (!row) throw new Error("the warehouse has no default stock location");
  return row;
}

/**
 * Gives the warehouse its default location when it has none. One that was renamed counts:
 * the seed runs on every deploy and must not add a second. Needs the migrator's login.
 *
 * A warehouse with a `GENERAL` location that is no longer its default, and no other default,
 * fails here on the code's unique key, and the deploy with it. That is meant: opening stock
 * would have nowhere to go, and a person must say which location is the default.
 */
export async function ensureDefaultStockLocation(
  tx: Tx,
  warehouse: { id: string; orgId: string },
): Promise<void> {
  const [existing] = await tx
    .select({ id: locations.id })
    .from(locations)
    .where(and(eq(locations.warehouseId, warehouse.id), eq(locations.isDefault, true)));
  if (existing) return;
  await tx
    .insert(locations)
    .values({ orgId: warehouse.orgId, warehouseId: warehouse.id, ...DEFAULT_STOCK_LOCATION });
}

/**
 * Locks the products every stock write is about, in ascending id, so two writers never wait
 * for each other in a circle. The lock order for all code that touches stock (spec 0017): the
 * order row, then these, then anything else. A balance read after this stays true until the
 * commit.
 *
 * A transaction that posts more than once calls this first, once, with every product of all
 * its posts. The order holds inside one call only: without it two such transactions can wait
 * for each other, and Postgres ends one of them.
 *
 * Returns the visible rows by id; a product that is missing or hidden is left out.
 */
export function lockSkusForStock(tx: Tx, skuIds: readonly string[]) {
  return tx
    .select({
      id: skus.id,
      orgId: skus.orgId,
      clientId: skus.clientId,
      status: skus.status,
      archivedAt: skus.archivedAt,
      safetyStock: skus.safetyStock,
    })
    .from(skus)
    .where(inArray(skus.id, [...skuIds]))
    .orderBy(asc(skus.id))
    .for("no key update");
}

/**
 * Units on hand in the warehouse's sellable locations, per product; 0 when there are none.
 * Call it after `lockSkusForStock`. Feature 18 takes its reservations and the safety stock off.
 * @public Feature 18 (reservations) reads it.
 */
export async function readSellableOnHand(
  tx: Tx,
  { warehouseId, skuIds }: { warehouseId: string; skuIds: readonly string[] },
): Promise<Map<string, number>> {
  const rows = await tx
    .select({
      skuId: stockBalances.skuId,
      units: sql`sum(${stockBalances.onHand})`.mapWith(Number),
    })
    .from(stockBalances)
    .innerJoin(locations, eq(locations.id, stockBalances.locationId))
    .where(
      and(
        inArray(stockBalances.skuId, [...skuIds]),
        eq(locations.warehouseId, warehouseId),
        eq(locations.type, "sellable"),
      ),
    )
    .groupBy(stockBalances.skuId);
  const units = new Map(rows.map((r) => [r.skuId, r.units]));
  return new Map(skuIds.map((id) => [id, units.get(id.toLowerCase()) ?? 0]));
}

/**
 * How many of the client's products have stock on hand, in any location. A client with any
 * can't be archived or go shipping only: the caller holds its row FOR UPDATE (spec 0017 AC-19).
 */
export async function countClientStockOnHand(tx: Tx, clientId: string): Promise<number> {
  const [row] = await tx
    .select({ n: countDistinct(stockBalances.skuId) })
    .from(stockBalances)
    .where(and(eq(stockBalances.clientId, clientId), gt(stockBalances.onHand, 0)));
  return row?.n ?? 0;
}
