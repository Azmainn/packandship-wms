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

/**
 * How far back a list may go (AC-7), and the calendar period each one starts with. A list with
 * no range holds every time.
 */
export const ORDER_TIME_RANGES = {
  today: "day",
  week: "week",
  month: "month",
  quarter: "quarter",
} as const;
export type OrderTimeRange = keyof typeof ORDER_TIME_RANGES;

/**
 * The order numbers a search text may mean (spec 0020, "What a search text matches"): as
 * typed, in capitals, with and without a leading `#`, and a bare number as one of ours, so
 * "12", "#12" and "ps-12" all find PS-000012.
 */
export function orderNumberCandidates(text: string): string[] {
  const typed = text.trim();
  const bare = typed.replace(/^#/, "");
  const digits = /^(?:#|PS-)?(\d{1,9})$/i.exec(typed)?.[1];
  return [
    ...new Set([
      typed,
      typed.toUpperCase(),
      bare,
      `#${bare}`,
      ...(digits ? [`PS-${digits.padStart(6, "0")}`] : []),
    ]),
  ];
}
