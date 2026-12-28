import {
  isDirectOrderSource,
  type EarlyOrderStatus,
  type OrderStatus,
  type ReadinessBlocker,
  type StockState,
} from "./statuses";

/** What a decision knows about an order. All of it comes from stored columns. */
export interface OrderFacts {
  /** One of `ORDER_SOURCES`. Any value that is not direct is gated on payment. */
  source: string;
  channelPaid: boolean;
  /** The store itself holds the order back (spec 0022 AC-16). A direct source has no such hold. */
  channelHold: boolean;
  /** The address is in the country of the order's warehouse (`isInsideArea`, spec 0022). */
  insideArea: boolean;
  addressComplete: boolean;
  /** Every line has a SKU, and that SKU is active. */
  allLinesMapped: boolean;
  clientActive: boolean;
  /** The client keeps no stock with us, so the stock gate always passes. */
  shippingOnly: boolean;
}

export interface Readiness {
  /** The failing gates, always in the order of `READINESS_BLOCKERS`. */
  blockers: ReadinessBlocker[];
  target: "NEW" | "AWAITING_STOCK" | "READY_TO_SHIP";
}

/**
 * The gate decision (spec 0013 AC-3, AC-4): which gates fail, and the early status that
 * follows. `from` matters for the client gate only: it stops an order from moving forward
 * out of New or On hold, and never moves back one that is already past it.
 */
export function readiness(
  facts: OrderFacts & { stockState: StockState },
  from: EarlyOrderStatus,
): Readiness {
  const blockers: ReadinessBlocker[] = [];
  if (!facts.insideArea) blockers.push("outside_area");
  if (!isDirectOrderSource(facts.source) && !facts.channelPaid) blockers.push("unpaid");
  if (facts.channelHold) blockers.push("channel_hold");
  if (!facts.addressComplete) blockers.push("address_incomplete");
  if (!facts.allLinesMapped) blockers.push("sku_unmapped");
  if (!facts.clientActive && (from === "NEW" || from === "ON_HOLD")) {
    blockers.push("client_inactive");
  }
  if (!facts.shippingOnly) {
    if (facts.stockState === "pending") blockers.push("stock_pending");
    if (facts.stockState === "short") blockers.push("stock_short");
  }
  if (blockers.length === 0) return { blockers, target: "READY_TO_SHIP" };
  if (blockers.length === 1 && blockers[0] === "stock_short") {
    return { blockers, target: "AWAITING_STOCK" };
  }
  return { blockers, target: "NEW" };
}

/**
 * True when only stock stands between the order and Ready to ship (spec 0013 AC-16), so the
 * stock module should try to reserve for it. A shipping only client never asks.
 */
export function stockWanted(
  order: { status: OrderStatus; blockers: readonly ReadinessBlocker[] },
  shippingOnly: boolean,
): boolean {
  if (shippingOnly) return false;
  if (order.status === "AWAITING_STOCK") return true;
  return (
    order.status === "NEW" && order.blockers.length === 1 && order.blockers[0] === "stock_pending"
  );
}
