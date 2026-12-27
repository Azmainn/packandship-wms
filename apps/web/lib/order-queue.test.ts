import { ORDER_TABS } from "@pns/shared/orders";
import { describe, expect, it } from "vitest";
import { ORDER_TAB_LABELS, queueEmpty, queueHref, queueStateOf } from "./order-queue";

const stateOf = (query: string) => queueStateOf(new URLSearchParams(query));

describe("the tab in the URL (spec 0020 AC-3, AC-10)", () => {
  it("shows four tabs in this order", () => {
    expect(ORDER_TABS.map((tab) => ORDER_TAB_LABELS[tab])).toEqual([
      "Ready to ship",
      "On hold",
      "Shipped",
      "All orders",
    ]);
  });

  it("reads and writes each tab, Ready to ship without a parameter", () => {
    expect(ORDER_TABS.map((tab) => queueHref({ ...stateOf(""), tab }))).toEqual([
      "/orders",
      "/orders?tab=hold",
      "/orders?tab=shipped",
      "/orders?tab=all",
    ]);
    for (const tab of ORDER_TABS) expect(stateOf(`tab=${tab}`).tab).toBe(tab);
  });

  it("drops a tab it does not know", () => {
    for (const query of ["", "tab=", "tab=ALL", "tab=new"])
      expect(stateOf(query).tab).toBe("ready");
  });
});

describe("the empty states (AC-3)", () => {
  it("each tab has its own, and names the picked client", () => {
    const titles = (client: string | null) =>
      ORDER_TABS.map((tab) => queueEmpty(tab, { client, canCreate: true }).title);
    expect(titles(null)).toEqual([
      "No orders are ready to ship",
      "No orders are on hold",
      "No shipped orders yet",
      "No orders yet",
    ]);
    expect(titles("Acme")).toEqual([
      "No orders are ready to ship for Acme",
      "No orders are on hold for Acme",
      "No shipped orders yet",
      "No orders for Acme yet",
    ]);
  });
});
