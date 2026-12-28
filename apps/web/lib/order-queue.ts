import {
  ORDER_STATUSES,
  ORDER_TIME_RANGES,
  type OrderStatus,
  type OrderTimeRange,
} from "@pns/domain/browser";
import type { OrderStores } from "@pns/shared/order-queue";
import { ORDER_TABS, type OrderTab } from "@pns/shared/orders";
import { z } from "zod";

/**
 * The Orders queue's pure parts (spec 0020): what the URL says, the links to a tab, which
 * filters still fit, and the empty states. The list itself is in `orders.ts`.
 */

/** The tabs in the order they show. */
export const ORDER_TAB_LABELS: Record<OrderTab, string> = {
  ready: "Ready to ship",
  hold: "On hold",
  shipped: "Shipped",
  all: "All orders",
};

/** What the page shows, and with the sidebar's pick all that a link to it needs. */
export interface QueueState {
  tab: OrderTab;
  storeId: string | null;
  /** Null is every time. */
  range: OrderTimeRange | null;
  /** Only on All orders; empty is every status. In the order of `ORDER_STATUSES`. */
  status: readonly OrderStatus[];
  skuId: string | null;
}

/** A tab with no filter. */
export const plainTab = (tab: OrderTab): QueueState => ({
  tab,
  storeId: null,
  range: null,
  status: [],
  skuId: null,
});

/** The search params, in the order they are written. */
const PARAMS = { tab: "tab", store: "store", range: "range", status: "status", sku: "sku" };

/** In small letters, so one id always gives the same URL. */
const idOf = (raw: string | null): string | null =>
  z.uuid().safeParse(raw).success ? raw!.toLowerCase() : null;

/** What a URL asks for (AC-10). A value that is not known is dropped, never an error. */
export function queueStateOf(params: { get(name: string): string | null }): QueueState {
  const tab = ORDER_TABS.find((known) => known === params.get(PARAMS.tab)) ?? "ready";
  const range = params.get(PARAMS.range);
  const statuses = params.get(PARAMS.status)?.split(",") ?? [];
  return {
    tab,
    storeId: idOf(params.get(PARAMS.store)),
    range: (Object.keys(ORDER_TIME_RANGES) as OrderTimeRange[]).find((r) => r === range) ?? null,
    status: tab === "all" ? ORDER_STATUSES.filter((s) => statuses.includes(s)) : [],
    skuId: idOf(params.get(PARAMS.sku)),
  };
}

/**
 * The URL of a state, start values left out and always in one order, so two equal states give
 * the same URL. Other pages link to a queue with it too.
 */
export function queueHref({ tab, storeId, range, status, skuId }: QueueState): string {
  const q = new URLSearchParams();
  if (tab !== "ready") q.set(PARAMS.tab, tab);
  if (storeId) q.set(PARAMS.store, storeId);
  if (range) q.set(PARAMS.range, range);
  // The other tabs hold their own statuses.
  const chosen = tab === "all" ? ORDER_STATUSES.filter((s) => status.includes(s)) : [];
  if (chosen.length > 0) q.set(PARAMS.status, chosen.join(","));
  if (skuId) q.set(PARAMS.sku, skuId);
  return q.size > 0 ? `/orders?${q.toString()}` : "/orders";
}

/** True when a filter narrows the tab. */
export const isFiltered = (state: QueueState): boolean =>
  queueHref(state) !== queueHref(plainTab(state.tab));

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
    ...(foreignProduct ? { skuId: null } : {}),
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
