/**
 * Order status labels and dot tones (spec 0008, AC-25). The labels are the domain's
 * (spec 0013 AC-1); only the tones live here. The test compares the keys with
 * ORDER_STATUSES, so a new status cannot ship without a tone.
 * Red is kept for failures, which later features map.
 */

import { ORDER_STATUS_LABELS, type OrderStatus } from "@pns/domain/browser";
import type { CLIENT_STATUSES, STORE_CHANNELS, STORE_STATUSES } from "@pns/shared";

export const TONES = ["grey", "blue", "green", "amber", "red"] as const;
export type Tone = (typeof TONES)[number];

export type { OrderStatus };

const display = (status: OrderStatus, tone: Tone) => ({ label: ORDER_STATUS_LABELS[status], tone });

export const ORDER_STATUS_DISPLAY: Record<OrderStatus, { label: string; tone: Tone }> = {
  NEW: display("NEW", "grey"),
  READY_TO_SHIP: display("READY_TO_SHIP", "blue"),
  PROCESSING: display("PROCESSING", "blue"),
  SHIPPED: display("SHIPPED", "green"),
  DELIVERED: display("DELIVERED", "green"),
  ON_HOLD: display("ON_HOLD", "amber"),
  AWAITING_STOCK: display("AWAITING_STOCK", "amber"),
  PARTIALLY_SHIPPED: display("PARTIALLY_SHIPPED", "amber"),
  RETURN_IN_PROGRESS: display("RETURN_IN_PROGRESS", "amber"),
  CANCELLED: display("CANCELLED", "grey"),
};

export type ClientStatus = (typeof CLIENT_STATUSES)[number];
export type StoreStatus = (typeof STORE_STATUSES)[number];
export type StoreChannel = (typeof STORE_CHANNELS)[number];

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

/**
 * A store's label and tone (spec 0015 AC-16). One that has never synced was never connected,
 * which is no fault: grey. One that has lost its connection.
 */
export const storeStatusDisplay = (store: {
  status: StoreStatus;
  lastSyncedAt: string | null;
}): { label: string; tone: Tone } =>
  store.status === "disconnected" && store.lastSyncedAt === null
    ? { label: "Not connected", tone: "grey" }
    : STORE_STATUS_DISPLAY[store.status];

/** How a store's channel reads (spec 0009, client drawer). */
export const STORE_CHANNEL_LABELS: Record<StoreChannel, string> = {
  manual: "Manual and CSV",
  shopify: "Shopify",
};
