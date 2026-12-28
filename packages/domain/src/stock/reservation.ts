/**
 * Stock set aside for orders (spec 0021): the lists and the pure rules. The database holds
 * the same rules in its checks and its guard (`reservations`).
 */
export const RESERVATION_STATUSES = ["active", "released"] as const;

/** Why units went back: the order was cancelled, the shelf fell short, or its items changed. */
export const RESERVATION_RELEASE_REASONS = [
  "order_cancelled",
  "stock_short",
  "order_changed",
] as const;
export type ReservationReleaseReason = (typeof RESERVATION_RELEASE_REASONS)[number];

/** The most one reservation holds: the largest quantity of an order line. */
export const RESERVATION_QTY_MAX = 100_000;

/**
 * What a new order can take of a product (AC-7): the sellable units on hand, less what is
 * reserved, less the safety stock. A correction may leave less than was promised; what is
 * available is then 0, never below.
 */
export const availableUnits = (
  sellableOnHand: number,
  reserved: number,
  safetyStock: number,
): number => Math.max(0, sellableOnHand - reserved - safetyStock);

/**
 * Whether an order gets its stock: all of it or none (owner, 27 Dec 2026). The quantities of
 * one product on several lines are added up first. A product that is not in `available` has none.
 */
export function planReservation(
  lines: readonly { skuId: string; quantity: number }[],
  available: ReadonlyMap<string, number>,
): { fits: boolean; needed: Map<string, number> } {
  const needed = new Map<string, number>();
  for (const { skuId, quantity } of lines) {
    needed.set(skuId, (needed.get(skuId) ?? 0) + quantity);
  }
  const fits = needed.size > 0 && [...needed].every(([id, n]) => n <= (available.get(id) ?? 0));
  return { fits, needed };
}
