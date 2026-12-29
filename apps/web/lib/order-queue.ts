import {
  ORDER_STATUSES,
  ORDER_TIME_RANGES,
  type OrderStatus,
  type OrderTimeRange,
  READINESS_BLOCKERS,
  type ReadinessBlocker,
} from "@pns/domain/browser";
import type { Action } from "@pns/domain";
import type { Me } from "@pns/shared";
import { ORDER_BULK_MAX } from "@pns/shared/order-actions";
import {
  type OrderStores,
  type SavedView,
  savedViewInputSchema,
  savedViewListSchema,
  savedViewResultSchema,
  SAVED_VIEWS_MAX,
} from "@pns/shared/order-queue";
import { ORDER_TABS, type OrderListItem, type OrderTab } from "@pns/shared/orders";
import { z } from "zod";
import { ApiFailure, meCan, messageOf } from "./api";
import type { BulkAction, PickedOrder } from "./order-actions";
import { outcomeUnknown } from "./skus";

/**
 * The Orders queue's pure parts (spec 0020): what the URL says, the links to a tab, which
 * filters still fit, the empty states, the saved views and the selection. The list itself is in
 * `orders.ts`.
 */
export { type SavedView, savedViewListSchema, savedViewResultSchema, SAVED_VIEWS_MAX };

/** The tabs in the order they show. */
export const ORDER_TAB_LABELS: Record<OrderTab, string> = {
  ready: "Ready to ship",
  hold: "On hold",
  shipped: "Shipped",
  all: "All orders",
};

/** How Ready to ship shows its orders: a list, or a card per product (spec 0027 AC-6). */
export type QueueView = "list" | "by_sku";

/** What the page shows, and with the sidebar's pick all that a link to it needs. */
export interface QueueState {
  tab: OrderTab;
  /** Only Ready to ship has another view than the list. */
  view: QueueView;
  storeId: string | null;
  /** Null is every time. */
  range: OrderTimeRange | null;
  /** Only on All orders; empty is every status. In the order of `ORDER_STATUSES`. */
  status: readonly OrderStatus[];
  /** Never in the By SKU view, which shows every product. */
  skuId: string | null;
  /** Every line is that product (spec 0027 AC-4). Only with one. */
  onlySku: boolean;
  /** The gate its orders wait for. Only on All orders; null is any or none. */
  reason: ReadinessBlocker | null;
}

/** A tab with no filter. */
export const plainTab = (tab: OrderTab): QueueState => ({
  tab,
  view: "list",
  storeId: null,
  range: null,
  status: [],
  skuId: null,
  onlySku: false,
  reason: null,
});

/** The search params, in the order they are written. */
const PARAMS = {
  tab: "tab",
  view: "view",
  store: "store",
  range: "range",
  status: "status",
  sku: "sku",
  only: "only",
  reason: "reason",
};

/** In small letters, so one id always gives the same URL. */
const idOf = (raw: string | null): string | null =>
  z.uuid().safeParse(raw).success ? raw!.toLowerCase() : null;

const viewOn = (tab: OrderTab, view: string | null): QueueView =>
  tab === "ready" && view === "by_sku" ? view : "list";

/** What a URL asks for (AC-10). A value that is not known is dropped, never an error. */
export function queueStateOf(params: { get(name: string): string | null }): QueueState {
  const tab = ORDER_TABS.find((known) => known === params.get(PARAMS.tab)) ?? "ready";
  const view = viewOn(tab, params.get(PARAMS.view));
  const range = params.get(PARAMS.range);
  const skuId = view === "list" ? idOf(params.get(PARAMS.sku)) : null;
  const statuses = params.get(PARAMS.status)?.split(",") ?? [];
  return {
    tab,
    view,
    storeId: idOf(params.get(PARAMS.store)),
    range: (Object.keys(ORDER_TIME_RANGES) as OrderTimeRange[]).find((r) => r === range) ?? null,
    status: tab === "all" ? ORDER_STATUSES.filter((s) => statuses.includes(s)) : [],
    skuId,
    onlySku: skuId !== null && params.get(PARAMS.only) === "1",
    reason:
      tab === "all"
        ? (READINESS_BLOCKERS.find((known) => known === params.get(PARAMS.reason)) ?? null)
        : null,
  };
}

/**
 * The URL of a state, start values left out and always in one order, so two equal states give
 * the same URL. Other pages link to a queue with it too.
 */
export function queueHref(state: QueueState): string {
  const { tab, storeId, range, status, skuId, onlySku, reason } = state;
  const view = viewOn(tab, state.view);
  const q = new URLSearchParams();
  if (tab !== "ready") q.set(PARAMS.tab, tab);
  if (view !== "list") q.set(PARAMS.view, view);
  if (storeId) q.set(PARAMS.store, storeId);
  if (range) q.set(PARAMS.range, range);
  // The other tabs hold their own statuses.
  const chosen = tab === "all" ? ORDER_STATUSES.filter((s) => status.includes(s)) : [];
  if (chosen.length > 0) q.set(PARAMS.status, chosen.join(","));
  if (skuId && view === "list") {
    q.set(PARAMS.sku, skuId);
    if (onlySku) q.set(PARAMS.only, "1");
  }
  if (tab === "all" && reason) q.set(PARAMS.reason, reason);
  return q.size > 0 ? `/orders?${q.toString()}` : "/orders";
}

/** The same tab and view with every filter back at its start. */
export const withoutFilters = ({ tab, view }: QueueState): QueueState => ({
  ...plainTab(tab),
  view,
});

/** True when a filter narrows the tab. */
export const isFiltered = (state: QueueState): boolean =>
  queueHref(state) !== queueHref(withoutFilters(state));

/**
 * The state without a store or a product that does not belong to it (AC-10): the pick moved to
 * another client, or the id is nobody's. The same object when all of it fits. What has not been
 * answered yet stays.
 */
export function fittingState(
  state: QueueState,
  known: {
    /** The stores of the pick, or of every client; undefined until they are loaded. */
    stores: OrderStores | undefined;
    /** The client of the product; null when there is no such product, undefined until known. */
    productClientId: string | null | undefined;
    /** The client in effect; null is every client the caller has. */
    clientId: string | null;
  },
): QueueState {
  const { stores, productClientId, clientId } = known;
  // A list that was cut off cannot say that a store is missing.
  const foreignStore =
    state.storeId !== null &&
    stores !== undefined &&
    !stores.truncated &&
    !stores.items.some((store) => store.id === state.storeId);
  const foreignProduct =
    state.skuId !== null &&
    (productClientId === null ||
      (productClientId !== undefined && clientId !== null && productClientId !== clientId));
  if (!foreignStore && !foreignProduct) return state;
  return {
    ...state,
    ...(foreignStore ? { storeId: null } : {}),
    ...(foreignProduct ? { skuId: null, onlySku: false } : {}),
  };
}

/** The Store filter's choices: led by the client's name when stores of several are in it. */
export const storeOptions = (
  stores: OrderStores | undefined,
  { withClient }: { withClient: boolean },
): { value: string; label: string }[] =>
  (stores?.items ?? []).map(({ id, name, client }) => ({
    value: id,
    label: withClient ? `${client.name} · ${name}` : name,
  }));

/** A tab's empty list in words (AC-3, AC-15), and what to do about it. */
export interface QueueEmpty {
  title: string;
  description?: string;
  actions?: readonly ("openAll" | "searchAll" | "clear")[];
}

/** The search's refusal of a text with too many words, said as an answer. */
const TOO_MANY_WORDS = "Search for up to 8 words at a time.";

/** `client` is the one the sidebar narrows the list to, if any: "none" is then only about it. */
export function queueEmpty(
  tab: OrderTab,
  at: {
    client: string | null;
    canCreate: boolean;
    filtered: boolean;
    /** Null without a search. `tooLong`: it was not run, for its number of words. */
    search: { masked: boolean; tooLong: boolean } | null;
  },
): QueueEmpty {
  if (at.search) {
    return {
      title: "No orders found",
      description: at.search.tooLong
        ? TOO_MANY_WORDS
        : at.search.masked
          ? "Search finds a whole order number."
          : "Search finds a whole order number, name, email, phone number, ZIP code or city. It can't find part of a word.",
      actions: tab === "all" || at.search.tooLong ? ["clear"] : ["searchAll", "clear"],
    };
  }
  if (at.filtered) return { title: "No orders match these filters", actions: ["clear"] };
  const { client } = at;
  const forClient = client ? ` for ${client}` : "";
  switch (tab) {
    case "ready":
      return {
        title: `No orders are ready to ship${forClient}`,
        description: "Orders that can't ship yet wait under All orders, each with its reason.",
        actions: ["openAll"],
      };
    case "hold":
      return { title: `No orders are on hold${forClient}` };
    case "shipped":
      return {
        title: "No shipped orders yet",
        // The second sentence goes when labels can be bought (Phase 2).
        description:
          "An order shows here once its label is bought. Labels arrive in a later release.",
      };
    case "all":
      return client
        ? {
            title: `No orders for ${client} yet`,
            description: "Choose All clients to see the orders of the others.",
          }
        : {
            title: "No orders yet",
            description: at.canCreate
              ? "Add the first one with New order, at the top of the page."
              : "Every order shows here, also one that can't ship yet.",
          };
  }
}

/** The caller's saved views in the query cache. */
export const ORDER_VIEWS_KEY = ["orders", "views"] as const;
export type SavedViewParams = SavedView["params"];

/** What "Save current view" stores (AC-18). The words of a search are never part of it. */
export const viewParamsOf = (
  { tab, storeId, range, status, skuId, onlySku, reason }: QueueState,
  /** The sidebar's pick; null for every client, and for a caller who has only one. */
  clientId: string | null,
): SavedViewParams => ({
  tab,
  clientId,
  ...(storeId ? { storeId } : {}),
  ...(range ? { range } : {}),
  ...(tab === "all" && status.length > 0 ? { status: [...status] } : {}),
  ...(skuId ? { skuId } : {}),
  ...(skuId && onlySku ? { onlySku } : {}),
  ...(tab === "all" && reason ? { reason } : {}),
});

/** The clients the caller can pick from. With one there is no pick. */
type Clients = readonly { id: string }[];
export const pickOf = (clients: Clients, clientId: string | null): string | null =>
  clients.length > 1 ? clientId : null;

/**
 * What choosing a view opens (AC-19): its URL and its client pick. A client that is no longer
 * the caller's is left out, and with it the store and the product, which were that client's.
 */
export function openView({ clientId, ...params }: SavedViewParams, clients: Clients) {
  const gone = clientId !== null && !clients.some(({ id }) => id === clientId);
  const { tab, range = null, status = [], reason = null } = params;
  const { storeId = null, skuId = null, onlySku = false } = params;
  const state = { ...plainTab(tab), range, status, storeId, skuId, onlySku, reason };
  return {
    href: queueHref(gone ? { ...state, storeId: null, skuId: null, onlySku: false } : state),
    clientId: gone ? null : pickOf(clients, clientId),
    gone,
  };
}

/** Said when a view opens without its client. */
export const VIEW_CLIENT_GONE =
  "This view's client is no longer in your list. It opened for all your clients, without its store and product.";

/** The first view that is exactly what the page shows, for the name on the button. */
export const currentView = (
  views: readonly SavedView[],
  state: QueueState,
  clientId: string | null,
  clients: Clients,
): SavedView | undefined =>
  views.find((view) => {
    const opened = openView(view.params, clients);
    return !opened.gone && opened.href === queueHref(state) && opened.clientId === clientId;
  });

/** A typed name read with the API's own rule. */
export function readViewName(
  raw: string,
): { ok: true; name: string } | { ok: false; error: string } {
  const read = savedViewInputSchema.shape.name.safeParse(raw);
  if (read.success) return { ok: true, name: read.data };
  return { ok: false, error: raw.trim() === "" ? "Enter a name" : NAME_RULE };
}
const NAME_RULE = "Use up to 40 visible characters on one line";

/** What to say of a view that was not saved or not deleted, or may have been (AC-19). */
export function viewFailure(error: unknown, done: "saved" | "deleted"): string {
  if (error instanceof ApiFailure && error.code === "VALIDATION_FAILED") return `${NAME_RULE}.`;
  if (outcomeUnknown(error)) return `The view may not be ${done}.`;
  return messageOf(error);
}

/** How many orders one bulk action takes: a batch holds 100 too (AC-20). */
export const ORDER_SELECTION_MAX = ORDER_BULK_MAX;

/** Where each bulk action stands (spec 0023 AC-10). Cancel is one order at a time. */
const BULK_ACTIONS = {
  hold: { tabs: ["ready", "all"], needs: "orders.hold" },
  release: { tabs: ["hold"], needs: "orders.release" },
} as const satisfies Record<BulkAction, { tabs: readonly OrderTab[]; needs: Action }>;

/** The bulk actions this person has on a tab. Without one there is no checkbox. */
export const bulkActionsFor = (me: Pick<Me, "permissions">, tab: OrderTab): readonly BulkAction[] =>
  (["hold", "release"] as const).filter((action) => {
    const { tabs, needs } = BULK_ACTIONS[action];
    return (tabs as readonly OrderTab[]).includes(tab) && meCan(me, needs);
  });

/** The picked orders as the person saw them, and the list they were picked on. */
export interface OrderSelection {
  list: string;
  orders: ReadonlyMap<string, PickedOrder>;
}
export const NOTHING_PICKED: OrderSelection = { list: "", orders: new Map() };

/**
 * The selection for the list on screen: kept over its pages, and empty again once the tab, a
 * filter, the search words or the client pick make it another list. The same object when it stays.
 */
export function selectionOn(held: OrderSelection, filter: object): OrderSelection {
  const list = JSON.stringify(filter);
  return held.list === list ? held : { list, orders: new Map() };
}

/**
 * The picked orders with these ids. A row on screen says how its order is now, and that is what
 * the person sees; one on another page stays as it was seen there.
 */
export const pickedOrders = (
  orders: ReadonlyMap<string, PickedOrder>,
  ids: Iterable<string>,
  rows: readonly OrderListItem[] = [],
): ReadonlyMap<string, PickedOrder> => {
  const onScreen = new Map(rows.map((row) => [row.id, row]));
  const next = new Map<string, PickedOrder>();
  for (const id of ids) {
    const seen = onScreen.get(id) ?? orders.get(id);
    if (seen) next.set(id, { id, number: seen.number, orderVersion: seen.orderVersion });
  }
  return next;
};
