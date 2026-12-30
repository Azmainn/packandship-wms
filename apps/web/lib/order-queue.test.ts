import type { Action } from "@pns/domain";
import { type OrderListItem, ORDER_TABS } from "@pns/shared/orders";
import { describe, expect, it } from "vitest";
import { ApiFailure, ApiTimeout } from "./api";
import type { PickedOrder } from "./order-actions";
import {
  bulkActionsFor,
  NOTHING_PICKED,
  pickedOrders,
  currentView,
  fittingState,
  isFiltered,
  openView,
  ORDER_TAB_LABELS,
  ORDER_SELECTION_MAX,
  pickOf,
  plainTab,
  queueEmpty,
  queueHref,
  queueStateOf,
  readViewName,
  type SavedView,
  savedViewListSchema,
  selectionOn,
  storeOptions,
  viewFailure,
  viewParamsOf,
  withoutFilters,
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
    // Spec 0022 AC-6: the reason an order waits for, only on All orders.
    const abroad = stateOf("reason=outside_area&tab=all");
    expect(abroad).toEqual({ ...plainTab("all"), reason: "outside_area" });
    expect(queueHref(abroad)).toBe("/orders?tab=all&reason=outside_area");
    expect(queueHref({ ...abroad, tab: "ready" })).toBe("/orders");
    expect(stateOf("tab=ready&reason=outside_area")).toEqual(plainTab("ready"));
    expect(stateOf("tab=all&reason=abroad")).toEqual(plainTab("all"));
    // A tab's link keeps the filters that the tab has.
    expect(queueHref({ ...stateOf(full), tab: "hold" })).toBe(
      `/orders?tab=hold&store=${STORE}&range=week&sku=${SKU}`,
    );
  });

  it("spec 0027 AC-4: `only` stands and falls with the product", () => {
    const only = stateOf(`only=1&sku=${SKU}`);
    expect(only).toEqual({ ...plainTab("ready"), skuId: SKU, onlySku: true });
    expect(queueHref(only)).toBe(`/orders?sku=${SKU}&only=1`);
    expect(queueHref({ ...only, tab: "hold" })).toBe(`/orders?tab=hold&sku=${SKU}&only=1`);
    expect(stateOf("only=1")).toEqual(plainTab("ready"));
    expect(queueHref({ ...only, skuId: null })).toBe("/orders");
    for (const value of ["0", "true", ""])
      expect(stateOf(`sku=${SKU}&only=${value}`).onlySku, value).toBe(false);
    const known = { stores: undefined, productClientId: "c1", clientId: "c2" };
    expect(fittingState(only, known)).toEqual(plainTab("ready"));
  });

  it("spec 0027 AC-6: the By SKU view is Ready to ship's, with the store and the time only", () => {
    const cards = stateOf(`view=by_sku&range=week&store=${STORE}`);
    expect(cards).toEqual({
      ...plainTab("ready"),
      view: "by_sku",
      range: "week",
      storeId: STORE,
    });
    expect(queueHref(cards)).toBe(`/orders?view=by_sku&store=${STORE}&range=week`);
    // Its Product filter is hidden, so none is in effect.
    expect(stateOf(`view=by_sku&range=week&store=${STORE}&sku=${SKU}&only=1`)).toEqual(cards);
    expect(queueHref({ ...cards, skuId: SKU, onlySku: true })).toBe(queueHref(cards));
    // Ignored on another tab, and a value nobody knows is the list.
    for (const tab of ["hold", "shipped", "all"] as const) {
      expect(stateOf(`tab=${tab}&view=by_sku`)).toEqual(plainTab(tab));
      expect(queueHref({ ...cards, tab })).toBe(`/orders?tab=${tab}&store=${STORE}&range=week`);
    }
    expect(stateOf("view=cards").view).toBe("list");
    // The view is no filter, and Clear all stays in it.
    expect(isFiltered(stateOf("view=by_sku"))).toBe(false);
    expect(isFiltered(cards)).toBe(true);
    expect(queueHref(withoutFilters(cards))).toBe("/orders?view=by_sku");
    expect(withoutFilters(stateOf(full))).toEqual(plainTab("all"));
  });

  it("knows a filtered tab from a plain one", () => {
    expect(isFiltered(stateOf("tab=shipped"))).toBe(false);
    for (const query of [
      `store=${STORE}`,
      "range=today",
      "tab=all&status=NEW",
      `sku=${SKU}`,
      "tab=all&reason=unpaid",
    ])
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

describe("saved views (AC-18, AC-19)", () => {
  const C1 = "11111111-1111-4111-8111-111111111111";
  const C2 = "22222222-2222-4222-8222-222222222222";
  const two = [{ id: C1 }, { id: C2 }];
  const query = `tab=all&store=${STORE}&range=week&status=NEW%2CON_HOLD&sku=${SKU}`;
  const view = (name: string, params: SavedView["params"]): SavedView => ({
    id: crypto.randomUUID(),
    name,
    params,
    updatedAt: "2026-12-28T10:00:00.000Z",
  });

  it("stores a state and opens the very same URL and pick again", () => {
    for (const q of [
      query,
      "",
      "tab=hold",
      `tab=shipped&range=today&sku=${SKU}`,
      `store=${STORE}&range=week&sku=${SKU}&only=1`,
      "tab=all&reason=outside_area",
    ]) {
      for (const pick of [C1, null]) {
        const params = viewParamsOf(stateOf(q), pick);
        expect(openView(params, two), q).toEqual({
          href: queueHref(stateOf(q)),
          clientId: pick,
          gone: false,
        });
      }
    }
    // Nothing but what differs from the start, and never a word of a search.
    expect(viewParamsOf(stateOf(""), null)).toEqual({ tab: "ready", clientId: null });
    expect(Object.keys(viewParamsOf(stateOf(query), C1)).sort()).toEqual(
      ["clientId", "range", "skuId", "status", "storeId", "tab"].sort(),
    );
  });

  it("spec 0027: keeps `only` with its product, and never the By SKU view", () => {
    const card = stateOf(`sku=${SKU}&only=1`);
    const params = viewParamsOf(card, C1);
    expect(params).toEqual({ tab: "ready", clientId: C1, skuId: SKU, onlySku: true });
    expect(openView(params, two).href).toBe(`/orders?sku=${SKU}&only=1`);
    // Every order with the product, and the orders of it alone, are two views.
    const views = [
      view("With it", viewParamsOf(stateOf(`sku=${SKU}`), C1)),
      view("It alone", params),
    ];
    expect(currentView(views, card, C1, two)?.name).toBe("It alone");
    expect(currentView(views, stateOf(`sku=${SKU}`), C1, two)?.name).toBe("With it");
    // Its client gone, the product goes, and `only` with it.
    expect(openView(params, [{ id: C2 }]).href).toBe("/orders");
    expect(viewParamsOf(stateOf("view=by_sku"), null)).toEqual({ tab: "ready", clientId: null });
  });

  it("opens without the client that is gone, and without its store and product", () => {
    const params = viewParamsOf(stateOf(query), C2);
    expect(openView(params, [{ id: C1 }])).toEqual({
      href: "/orders?tab=all&range=week&status=NEW%2CON_HOLD",
      clientId: null,
      gone: true,
    });
  });

  it("names the view that is exactly what shows", () => {
    const views = [
      view("All of it", viewParamsOf(stateOf(query), C1)),
      view("Ready", viewParamsOf(stateOf(""), null)),
      view("Ready again", viewParamsOf(stateOf(""), null)),
    ];
    const named = (q: string, pick: string | null, clients = two) =>
      currentView(views, stateOf(q), pick, clients)?.name;
    expect(named(query, C1)).toBe("All of it");
    expect(named(query, C2)).toBeUndefined();
    expect(named(query.replace("week", "month"), C1)).toBeUndefined();
    expect(named("", null)).toBe("Ready");
    // With one client left there is no pick, and its own view still fits.
    expect(pickOf([{ id: C1 }], C1)).toBeNull();
    expect(named(query, null, [{ id: C1 }])).toBe("All of it");
    // A view whose client is gone is not what shows, though it would open this very URL.
    expect(named("tab=all&range=week&status=NEW,ON_HOLD", null, [{ id: C2 }])).toBeUndefined();
  });

  it("reads a view of a newer API: a part it does not know is dropped", () => {
    const [read] = savedViewListSchema.parse({
      items: [{ ...view("Newer", { tab: "all", clientId: C1 }), params: { tab: "packed", q: 1 } }],
    }).items;
    expect(read!.params).toEqual({ tab: "ready", clientId: null });
  });

  it("reads a name with the API's rule, and says why a save failed", () => {
    expect(readViewName("  Morning ")).toEqual({ ok: true, name: "Morning" });
    expect(readViewName("  ")).toEqual({ ok: false, error: "Enter a name" });
    expect(readViewName("a\u200bb").ok).toBe(false);
    for (const unclear of [
      new ApiTimeout(true),
      new TypeError("x"),
      new ApiFailure(502, "X", "x"),
    ]) {
      expect(viewFailure(unclear, "saved")).toBe("The view may not be saved.");
      expect(viewFailure(unclear, "deleted")).toBe("The view may not be deleted.");
    }
    const taken = new ApiFailure(409, "VIEW_NAME_TAKEN", "You already have a view with this name");
    expect(viewFailure(taken, "saved")).toBe(taken.message);
    expect(viewFailure(new ApiFailure(422, "VALIDATION_FAILED", "x"), "saved")).toContain("40");
  });
});

describe("the selection (AC-20)", () => {
  const seen = (id: string, orderVersion: number) => ({ id, number: `PS-${id}`, orderVersion });
  const pickedOf = (...orders: PickedOrder[]) => new Map(orders.map((o) => [o.id, o]));

  it("is kept over the pages of one list and empty on any other", () => {
    const filter = { ...stateOf("tab=all"), clientId: null, words: "" };
    const orders = pickedOf(seen("a", 1), seen("b", 1));
    const held = { ...selectionOn(NOTHING_PICKED, filter), orders };
    expect(selectionOn(held, { ...filter })).toBe(held);
    for (const change of [
      { tab: "ready" },
      { storeId: STORE },
      { range: "week" },
      { status: ["NEW"] },
      { skuId: SKU },
      { onlySku: true },
      { reason: "outside_area" },
      { words: "smith" },
      { clientId: "c1" },
    ]) {
      const next = selectionOn(held, { ...filter, ...change });
      expect([...next.orders], JSON.stringify(change)).toEqual([]);
      // And it stays empty on the way back.
      expect([...selectionOn(next, filter).orders]).toEqual([]);
    }
  });

  it("spec 0023 AC-10: keeps each order as the person last saw it", () => {
    const row = (id: string, orderVersion: number) =>
      ({ ...seen(id, orderVersion), status: "ON_HOLD" }) as OrderListItem;
    const first = pickedOrders(new Map(), ["a"], [row("a", 3), row("b", 5)]);
    expect([...first.values()]).toEqual([seen("a", 3)]);
    // On the next page "a" is not on screen, so it stays as it was seen.
    const second = pickedOrders(first, ["a", "c"], [row("c", 1)]);
    expect([...second.values()]).toEqual([seen("a", 3), seen("c", 1)]);
    // Read again on screen it is another version, and that is what is seen now.
    expect(pickedOrders(second, ["a", "c"], [row("a", 4)]).get("a")).toEqual(seen("a", 4));
    expect([...pickedOrders(second, ["c"]).keys()]).toEqual(["c"]);
    // An id nobody has seen has no version to send.
    expect(pickedOrders(second, ["x"], undefined).size).toBe(0);
  });

  it("spec 0023 AC-10: who has which bulk action on which tab; up to 100 orders", () => {
    expect(ORDER_SELECTION_MAX).toBe(100);
    const of = (...permissions: Action[]) =>
      Object.fromEntries(ORDER_TABS.map((tab) => [tab, bulkActionsFor({ permissions }, tab)]));
    const none = { ready: [], hold: [], shipped: [], all: [] };
    expect(of("orders.hold")).toEqual({ ...none, ready: ["hold"], all: ["hold"] });
    expect(of("orders.hold", "orders.release", "orders.cancel")).toEqual({
      ready: ["hold"],
      hold: ["release"],
      shipped: [],
      all: ["hold"],
    });
    // A client admin asks for one order at a time; finance does nothing.
    expect(of("orders.read", "orders.edit", "orders.request_cancel")).toEqual(none);
  });
});
