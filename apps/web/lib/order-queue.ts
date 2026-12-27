import { ORDER_TABS, type OrderTab } from "@pns/shared/orders";

/**
 * The Orders queue's pure parts (spec 0020): what the URL says, the links to a tab, and the
 * empty states. The list itself is in `orders.ts`.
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
}

const TAB_PARAM = "tab";

/** What a URL asks for (AC-10). A value that is not known is dropped, never an error. */
export function queueStateOf(params: { get(name: string): string | null }): QueueState {
  const tab = ORDER_TABS.find((known) => known === params.get(TAB_PARAM)) ?? "ready";
  return { tab };
}

/**
 * The URL of a state, start values left out and always in one order, so two equal states give
 * the same URL. Other pages link to a queue with it too.
 */
export function queueHref({ tab }: QueueState): string {
  const q = new URLSearchParams();
  if (tab !== "ready") q.set(TAB_PARAM, tab);
  return q.size > 0 ? `/orders?${q.toString()}` : "/orders";
}

/** A tab's empty list in words (AC-3), and the one thing to do about it. */
export interface QueueEmpty {
  title: string;
  description?: string;
  action?: "openAll";
}

/** `client` is the one the sidebar narrows the list to, if any: "none" is then only about it. */
export function queueEmpty(
  tab: OrderTab,
  { client, canCreate }: { client: string | null; canCreate: boolean },
): QueueEmpty {
  const forClient = client ? ` for ${client}` : "";
  switch (tab) {
    case "ready":
      return {
        title: `No orders are ready to ship${forClient}`,
        description: "Orders that can't ship yet wait under All orders, each with its reason.",
        action: "openAll",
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
            description: canCreate
              ? "Add the first one with New order, at the top of the page."
              : "Every order shows here, also one that can't ship yet.",
          };
  }
}
