/**
 * Order status labels and dot tones (spec 0008, AC-25). One table; the test compares
 * its keys with ORDER_STATUSES from @pns/db, so a new status cannot ship unlabelled.
 * Red is kept for failures, which later features map.
 */

import type { schema } from "@pns/db";

export const TONES = ["grey", "blue", "green", "amber", "red"] as const;
export type Tone = (typeof TONES)[number];

/** Type only: the web app never loads @pns/db at run time. */
export type OrderStatus = (typeof schema.ORDER_STATUSES)[number];

export const ORDER_STATUS_DISPLAY: Record<OrderStatus, { label: string; tone: Tone }> = {
  NEW: { label: "New", tone: "grey" },
  READY_TO_SHIP: { label: "Ready to ship", tone: "blue" },
  PROCESSING: { label: "Processing", tone: "blue" },
  SHIPPED: { label: "Shipped", tone: "green" },
  DELIVERED: { label: "Delivered", tone: "green" },
  ON_HOLD: { label: "On hold", tone: "amber" },
  AWAITING_STOCK: { label: "Awaiting stock", tone: "amber" },
  PARTIALLY_SHIPPED: { label: "Partially shipped", tone: "amber" },
  RETURN_IN_PROGRESS: { label: "Return in progress", tone: "amber" },
  CANCELLED: { label: "Cancelled", tone: "grey" },
};

export function orderStatusDisplay(status: OrderStatus): { label: string; tone: Tone } {
  return ORDER_STATUS_DISPLAY[status];
}

/** Type only, like `OrderStatus`. */
export type ClientStatus = (typeof schema.CLIENT_STATUSES)[number];
export type StoreStatus = (typeof schema.STORE_STATUSES)[number];
export type StoreChannel = (typeof schema.STORE_CHANNELS)[number];

/** Client statuses (spec 0009, Screens); the test compares the keys with CLIENT_STATUSES. */
export const CLIENT_STATUS_DISPLAY: Record<ClientStatus, { label: string; tone: Tone }> = {
  onboarding: { label: "Onboarding", tone: "grey" },
  active: { label: "Active", tone: "green" },
  paused: { label: "Paused", tone: "amber" },
  archived: { label: "Archived", tone: "grey" },
};

/** Store statuses (spec 0009, Screens); red only for a store that lost its connection. */
export const STORE_STATUS_DISPLAY: Record<StoreStatus, { label: string; tone: Tone }> = {
  active: { label: "Active", tone: "green" },
  paused: { label: "Paused", tone: "amber" },
  disconnected: { label: "Disconnected", tone: "red" },
  archived: { label: "Archived", tone: "grey" },
};

/** How a store's channel reads (spec 0009, client drawer). */
export const STORE_CHANNEL_LABELS: Record<StoreChannel, string> = {
  manual: "Manual and CSV",
  shopify: "Shopify",
};
