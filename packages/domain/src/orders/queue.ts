import { ORDER_STATUSES, type OrderStatus } from "./statuses";

/**
 * Which statuses each tab of the Orders queue holds (spec 0020 AC-1), written once: the list,
 * the search, the counts and every link to a queue read it here.
 */
export const ORDER_TAB_STATUSES = {
  ready: ["READY_TO_SHIP"],
  hold: ["ON_HOLD"],
  shipped: ["SHIPPED", "PARTIALLY_SHIPPED", "DELIVERED"],
  all: ORDER_STATUSES,
} as const satisfies Record<string, readonly OrderStatus[]>;

/**
 * How a tab is ordered by the time an order was placed (AC-2). The two work tabs show the
 * order that waited longest on top. Fixed: there is no sort control and no parameter.
 */
export const ORDER_TAB_DIRECTIONS = {
  ready: "asc",
  hold: "asc",
  shipped: "desc",
  all: "desc",
} as const satisfies Record<keyof typeof ORDER_TAB_STATUSES, "asc" | "desc">;
