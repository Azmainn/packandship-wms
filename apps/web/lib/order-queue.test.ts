import { ORDER_TABS } from "@pns/shared/orders";
import { describe, expect, it } from "vitest";
import {
  fittingState,
  isFiltered,
  ORDER_TAB_LABELS,
  plainTab,
  queueEmpty,
  queueHref,
  queueStateOf,
  storeOptions,
} from "./order-queue";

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

const STORE = "0f5c1c1e-6f0a-4a57-9a51-0c8f8a5b1a11";
const SKU = "5b0f3a52-7f0e-4c43-8a0e-3f0b6d2c9e22";

describe("the filters in the URL (AC-10)", () => {
  const full = `tab=all&store=${STORE}&range=week&status=NEW%2CON_HOLD&sku=${SKU}`;

  it("writes one URL for one state, whatever the order or the letters it came in", () => {
    const mixed = `sku=${SKU.toUpperCase()}&status=ON_HOLD,NEW,NEW&range=week&order=x&store=${STORE}&tab=all`;
    for (const query of [full, mixed]) expect(queueHref(stateOf(query))).toBe(`/orders?${full}`);
    expect(queueHref(plainTab("ready"))).toBe("/orders");
  });

  it("drops what it does not know, and the statuses outside All orders", () => {
    expect(stateOf("tab=all&store=1&range=lifetime&status=PAID,NEW&sku=x")).toEqual({
      ...plainTab("all"),
      status: ["NEW"],
    });
    expect(stateOf("tab=hold&status=NEW").status).toEqual([]);
    // A tab's link keeps the filters that the tab has.
    expect(queueHref({ ...stateOf(full), tab: "hold" })).toBe(
      `/orders?tab=hold&store=${STORE}&range=week&sku=${SKU}`,
    );
  });

  it("knows a filtered tab from a plain one", () => {
    expect(isFiltered(stateOf("tab=shipped"))).toBe(false);
    for (const query of [`store=${STORE}`, "range=today", "tab=all&status=NEW", `sku=${SKU}`])
      expect(isFiltered(stateOf(query)), query).toBe(true);
  });

  it("drops a store or a product that is not the picked client's", () => {
    const state = stateOf(full);
    const client = { id: "c1", code: "C1", name: "Acme" };
    const store = {
      id: STORE,
      name: "Shop",
      channel: "shopify",
      status: "active",
      client,
    } as const;
    const fits = { stores: { items: [store], truncated: false }, productClientId: "c1" };
    const none = { items: [], truncated: false };
    expect(fittingState(state, { ...fits, clientId: "c1" })).toBe(state);
    // All clients: the product is one of them.
    expect(fittingState(state, { ...fits, clientId: null })).toBe(state);
    // Nothing is dropped before the answer, nor by a list that was cut off.
    const unknown = { stores: undefined, productClientId: undefined, clientId: "c2" };
    expect(fittingState(state, unknown)).toBe(state);
    const cut = { ...none, truncated: true };
    expect(fittingState(state, { ...fits, stores: cut, clientId: null })).toBe(state);
    expect(fittingState(state, { ...fits, stores: none, clientId: "c2" })).toEqual({
      ...state,
      storeId: null,
      skuId: null,
    });
    // No such product.
    const gone = fittingState(state, { ...fits, productClientId: null, clientId: null });
    expect(gone).toEqual({ ...state, skuId: null });

    expect(storeOptions(fits.stores, { withClient: true })).toEqual([
      { value: STORE, label: "Acme · Shop" },
    ]);
    expect(storeOptions(fits.stores, { withClient: false })[0]!.label).toBe("Shop");
  });
});

describe("the empty states (AC-3, AC-15)", () => {
  const plain = { client: null, canCreate: true, filtered: false, search: null };

  it("each tab has its own, and names the picked client", () => {
    const titles = (client: string | null) =>
      ORDER_TABS.map((tab) => queueEmpty(tab, { ...plain, client }).title);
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

  it("a filter or a search that finds nothing says so, and how to go on", () => {
    const filtered = { ...plain, filtered: true };
    expect(queueEmpty("hold", filtered)).toEqual({
      title: "No orders match these filters",
      actions: ["clear"],
    });
    const search = (tab: "ready" | "all", over = {}) =>
      queueEmpty(tab, { ...filtered, search: { masked: false, tooLong: false, ...over } });
    expect(search("ready").description).toContain("It can't find part of a word.");
    expect(search("ready").actions).toEqual(["searchAll", "clear"]);
    expect(search("all").actions).toEqual(["clear"]);
    expect(search("all", { masked: true }).description).toBe("Search finds a whole order number.");
    expect(search("ready", { tooLong: true }).description).toContain("up to 8 words");
  });
});
