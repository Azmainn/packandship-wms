/**
 * Every fixed list of the order lifecycle (spec 0013 AC-1), written once. The database
 * checks are built from these lists, and every screen takes its names from the labels.
 */

/** CLAUDE.md rule 4. A status changes only through `transition()`. */
export const ORDER_STATUSES = [
  "NEW",
  "READY_TO_SHIP",
  "PROCESSING",
  "SHIPPED",
  "DELIVERED",
  "ON_HOLD",
  "AWAITING_STOCK",
  "CANCELLED",
  "PARTIALLY_SHIPPED",
  "RETURN_IN_PROGRESS",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** The names people see, the same for staff and clients (owner, 25 Dec 2026). */
export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  NEW: "New",
  READY_TO_SHIP: "Ready to ship",
  PROCESSING: "Processing",
  SHIPPED: "Shipped",
  DELIVERED: "Delivered",
  ON_HOLD: "On hold",
  AWAITING_STOCK: "Awaiting stock",
  CANCELLED: "Cancelled",
  PARTIALLY_SHIPPED: "Partially shipped",
  RETURN_IN_PROGRESS: "Return in progress",
};

/** Not finished yet: every status except Shipped, Delivered and Cancelled. */
export const OPEN_ORDER_STATUSES = [
  "NEW",
  "READY_TO_SHIP",
  "PROCESSING",
  "ON_HOLD",
  "AWAITING_STOCK",
  "PARTIALLY_SHIPPED",
  "RETURN_IN_PROGRESS",
] as const satisfies readonly OrderStatus[];

/** The only statuses a recheck may act on. */
export const EARLY_ORDER_STATUSES = [
  "NEW",
  "AWAITING_STOCK",
  "READY_TO_SHIP",
  "ON_HOLD",
] as const satisfies readonly OrderStatus[];
export type EarlyOrderStatus = (typeof EARLY_ORDER_STATUSES)[number];

/** Where an order came from. A sales channel uses the same value as its store's channel. */
export const ORDER_SOURCES = ["shopify", "csv", "manual"] as const;
export type OrderSource = (typeof ORDER_SOURCES)[number];

export const ORDER_SOURCE_LABELS: Record<OrderSource, string> = {
  shopify: "Shopify",
  // In backticks, or boundary.test.ts takes the end of this text for a package it names.
  csv: `CSV import`,
  manual: "Manual entry",
};

/**
 * Orders we take in ourselves, with no sales channel and no store payment behind them.
 * Drives three rules: the paid gate, who gets one of our own order numbers, and which
 * store a source may use. Never compare a source with one named channel instead.
 */
export const DIRECT_ORDER_SOURCES = ["manual", "csv"] as const satisfies readonly OrderSource[];

/** True for a source we take in ourselves. Takes any text, so a new channel is not direct. */
export const isDirectOrderSource = (source: string): boolean =>
  (DIRECT_ORDER_SOURCES as readonly string[]).includes(source);

/** The gates an order can fail, in the order the decision lists them (AC-3). */
export const READINESS_BLOCKERS = [
  "outside_area",
  "unpaid",
  "channel_hold",
  "address_incomplete",
  "sku_unmapped",
  "client_inactive",
  "stock_pending",
  "stock_short",
] as const;
export type ReadinessBlocker = (typeof READINESS_BLOCKERS)[number];

export const READINESS_BLOCKER_LABELS: Record<ReadinessBlocker, string> = {
  outside_area: "Outside our area",
  unpaid: "Not paid on the store",
  channel_hold: "On hold in the store",
  address_incomplete: "Address incomplete",
  sku_unmapped: "Product not matched",
  client_inactive: "Client not active",
  stock_pending: "Waiting for stock check",
  stock_short: "Not enough stock",
};

/** The last answer of the stock module for an order. */
export const STOCK_STATES = ["pending", "reserved", "short"] as const;
export type StockState = (typeof STOCK_STATES)[number];

export const STOCK_STATE_LABELS: Record<StockState, string> = {
  pending: "Waiting for stock check",
  reserved: "Stock reserved",
  short: "Not enough stock",
};

/** What a row of `order_events` records. The last five are for later phases (AC-8). */
export const ORDER_COMMANDS = [
  "import",
  "recheck",
  "stock_reserved",
  "stock_short",
  "hold",
  "release",
  "cancel",
  "claim",
  "label_purchased",
  "label_voided",
  "delivered",
  "rma_created",
] as const;

/** Why a recheck ran. */
export const RECHECK_CAUSES = [
  "imported",
  "edited",
  "sku_mapping",
  "payment",
  "client_change",
  // The store held the order back, or let it go (spec 0026 AC-5, AC-6).
  "store_change",
] as const;
export type RecheckCause = (typeof RECHECK_CAUSES)[number];

/** What an edit of an order can change (spec 0028 AC-5); an `edited` recheck names them. */
export const ORDER_PARTS = ["address", "lines"] as const;
export type OrderPart = (typeof ORDER_PARTS)[number];
