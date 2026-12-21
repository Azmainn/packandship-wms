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
