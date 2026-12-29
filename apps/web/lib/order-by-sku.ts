import { ORDERS_BY_SKU_MAX, type OrdersBySku, ordersBySkuSchema } from "@pns/shared/order-queue";
import { plainTab, queueHref, type QueueState } from "./order-queue";
import { plural } from "./orders";

/** The By SKU view's pure parts (spec 0027): its call, its texts and where a card leads. */
export { type OrdersBySku, ordersBySkuSchema };
type SkuGroup = OrdersBySku["groups"][number];

/** The filters of the queue that the view follows: the store and the time (AC-6). */
type BySkuFilter = Pick<QueueState, "storeId" | "range">;

/** The call: the server's first 50 products, or `all` that one answer can hold (AC-3). */
export function bySkuPath(
  { storeId, range }: BySkuFilter,
  { clientId, all }: { clientId: string | null; all: boolean },
): string {
  const query = new URLSearchParams({
    ...(clientId ? { clientId } : {}),
    ...(storeId ? { storeId } : {}),
    ...(range ? { range } : {}),
    ...(all ? { limit: String(ORDERS_BY_SKU_MAX) } : {}),
  });
  return `/api/v1/orders/by-sku${query.size > 0 ? `?${query.toString()}` : ""}`;
}

/** The list of Ready to ship under the same filters, or of one product alone (AC-8). */
export const listHref = ({ storeId, range }: BySkuFilter, skuId: string | null = null): string =>
  queueHref({ ...plainTab("ready"), storeId, range, skuId, onlySku: skuId !== null });

/** The numbers of a card, as it says them (AC-7). */
export const cardTexts = ({ orders, units, singleUnitOrders, multiUnitOrders }: SkuGroup) => ({
  orders: plural(orders, "order"),
  units: plural(units, "unit"),
  single: `1 unit: ${singleUnitOrders.toLocaleString("en-US")}`,
  multi: `2 or more: ${multiUnitOrders.toLocaleString("en-US")}`,
});

/** The line below the cards; none without such an order. */
export const mixedText = (count: number): string | null =>
  count === 0
    ? null
    : `${plural(count, "order")} with several products ${count === 1 ? "is" : "are"} in the list`;

/** Said when even the longest answer leaves products out. */
export const CUT_OFF = `Only the ${ORDERS_BY_SKU_MAX} products with the most orders are shown.`;
export const NO_GROUPS = "No single product orders are ready to ship";
