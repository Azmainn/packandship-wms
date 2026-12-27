import { describe, expect, it } from "vitest";
import { ORDER_TAB_DIRECTIONS, ORDER_TAB_STATUSES } from "./queue";
import { ORDER_STATUSES } from "./statuses";

describe("the tabs of the Orders queue (spec 0020 AC-1, AC-2)", () => {
  it("holds each status on the tabs that name it, and every status on All orders", () => {
    const tabs = (status: string) =>
      Object.entries(ORDER_TAB_STATUSES)
        .filter(([, statuses]) => (statuses as readonly string[]).includes(status))
        .map(([tab]) => tab);
    expect(Object.fromEntries(ORDER_STATUSES.map((s) => [s, tabs(s)]))).toEqual({
      NEW: ["all"],
      READY_TO_SHIP: ["ready", "all"],
      PROCESSING: ["all"],
      SHIPPED: ["shipped", "all"],
      DELIVERED: ["shipped", "all"],
      ON_HOLD: ["hold", "all"],
      AWAITING_STOCK: ["all"],
      CANCELLED: ["all"],
      PARTIALLY_SHIPPED: ["shipped", "all"],
      RETURN_IN_PROGRESS: ["all"],
    });
  });

  it("lists the two work tabs oldest first and the others newest first", () => {
    expect(ORDER_TAB_DIRECTIONS).toEqual({
      ready: "asc",
      hold: "asc",
      shipped: "desc",
      all: "desc",
    });
  });
});
