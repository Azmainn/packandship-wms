import { describe, expect, it } from "vitest";
import { ORDER_TAB_DIRECTIONS, ORDER_TAB_STATUSES, orderNumberCandidates } from "./queue";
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

describe("the order numbers a search text may mean (AC-11)", () => {
  it.each([
    ["12", ["12", "#12", "PS-000012"]],
    [" #12 ", ["#12", "12", "PS-000012"]],
    ["ps-12", ["ps-12", "PS-12", "#ps-12", "PS-000012"]],
    ["PS-000012", ["PS-000012", "#PS-000012"]],
    ["#PS-000012", ["#PS-000012", "PS-000012"]],
    ["1234567", ["1234567", "#1234567", "PS-1234567"]],
    // Ten digits are a phone number, and a word is no number of ours.
    ["5125550100", ["5125550100", "#5125550100"]],
    ["smith", ["smith", "SMITH", "#smith"]],
  ])("%s", (typed, expected) => {
    expect(orderNumberCandidates(typed)).toEqual(expected);
  });
});
