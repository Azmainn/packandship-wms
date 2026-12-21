import type { OrderStatus } from "@/lib/status";

/** Made up data for the showcase (spec 0008, AC-20). No real client, person or order. */

export const SHOWCASE_CLIENTS = [
  { value: "c-1", label: "Acme Candles" },
  { value: "c-2", label: "Bluebird Tea Co." },
  { value: "c-3", label: "Copperleaf Outdoor Supply and Provisions Company" },
  { value: "c-4", label: "Dune Skincare" },
] as const;

export type ShowcaseOrder = {
  id: string;
  number: string;
  clientId: string;
  status: OrderStatus;
  items: number;
  ounces: number;
  totalCents: number;
  placedAt: string;
};

const STATUS_CYCLE: OrderStatus[] = [
  "READY_TO_SHIP",
  "READY_TO_SHIP",
  "NEW",
  "PROCESSING",
  "READY_TO_SHIP",
  "SHIPPED",
  "ON_HOLD",
  "AWAITING_STOCK",
  "DELIVERED",
  "READY_TO_SHIP",
  "CANCELLED",
  "PARTIALLY_SHIPPED",
  "RETURN_IN_PROGRESS",
];

/** 23 orders, newest first. */
export const SHOWCASE_ORDERS: ShowcaseOrder[] = Array.from({ length: 23 }, (_, i) => {
  const n = 1023 - i;
  return {
    id: `o-${n}`,
    number: `#${n}`,
    clientId: SHOWCASE_CLIENTS[i % SHOWCASE_CLIENTS.length]!.value,
    status: STATUS_CYCLE[i % STATUS_CYCLE.length]!,
    items: (i % 4) + 1,
    ounces: 6 + ((i * 7) % 40) + (i % 3) * 0.5,
    totalCents: 1299 + ((i * 2731) % 18000),
    placedAt: new Date(
      Date.UTC(2026, 11, 21, 18 - (i % 12), (i * 13) % 60) - Math.floor(i / 6) * 86_400_000,
    ).toISOString(),
  };
});

export function clientName(id: string): string {
  return SHOWCASE_CLIENTS.find((c) => c.value === id)?.label ?? "Unknown client";
}

/** The drawer's made up failures: one order fails to load once, one is gone. */
export const FAILING_ORDER = "o-1013";
/** The order whose drawer uses the wide variant (640 px). */
export const WIDE_ORDER = "o-1020";

export const MISSING_ORDER = "o-1009";

export const PAGE_SIZE = 8;
