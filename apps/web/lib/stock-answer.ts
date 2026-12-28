import type { QueryClient } from "@tanstack/react-query";
import { api, ApiFailure } from "./api";
import { type OrderDetail, orderDetailKeys, orderDetailSchema, orderUrl } from "./order-detail";
import { orderKeys } from "./orders";
import { drawnFor } from "./signed-in-as";

/**
 * The stock answer on screen (spec 0021 AC-25). The worker sets an order's stock aside a moment
 * after a save, so the screen reads the order again by itself until the answer is there.
 */

/** Only the stock check is left, and it has not been answered yet. */
export const awaitsStockAnswer = ({
  status,
  blockers,
}: Pick<OrderDetail, "status" | "blockers">): boolean =>
  status === "NEW" && blockers.length === 1 && blockers[0] === "stock_pending";

/** The toast when no answer came in time. The order gets it later, from the worker's sweep. */
export const stockAnswerSlow = (number: string): string =>
  `Order ${number} saved. The stock check is taking longer than usual.`;

const EVERY_MS = 2_000;
const MOST_READS = 15;

/** Hears the order with its answer, or null when none came in time. */
type Tell = (answer: OrderDetail | null) => void;
interface Watch {
  reads: number;
  tells: Tell[];
}
/** The running watchers by order, per user cache: one per order. */
const running = new WeakMap<QueryClient, Map<string, Watch>>();

/**
 * Reads the order every 2 seconds, at most 15 times, until it has its answer; then the lists,
 * the drawer and the history show it. Does nothing for an order that awaits none. A second call
 * for the same order joins the first: `tell` is what a save wants to say in its toast.
 */
export function watchStockAnswer(
  queryClient: QueryClient,
  order: Pick<OrderDetail, "id" | "status" | "blockers">,
  tell?: Tell,
): void {
  if (!awaitsStockAnswer(order)) return;
  const watches = running.get(queryClient) ?? new Map<string, Watch>();
  running.set(queryClient, watches);
  const joined = watches.get(order.id);
  if (joined) {
    if (!tell) return;
    joined.tells.push(tell);
    // A save is a new question, with the full time for its answer.
    joined.reads = 0;
    return;
  }
  const watch: Watch = { reads: 0, tells: tell ? [tell] : [] };
  watches.set(order.id, watch);
  void readUntilAnswered(queryClient, order.id, watch).then((answer) => {
    watches.delete(order.id);
    if (answer !== "left") for (const told of watch.tells) told(answer);
  });
}

async function readUntilAnswered(
  queryClient: QueryClient,
  orderId: string,
  watch: Watch,
): Promise<OrderDetail | null | "left"> {
  const person = drawnFor();
  while (watch.reads < MOST_READS) {
    watch.reads += 1;
    await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
    // Signed out, or someone else's page by now: nothing here is theirs to hear.
    if (drawnFor() !== person) return "left";
    let read: OrderDetail;
    try {
      read = await api(orderUrl(orderId), { schema: orderDetailSchema });
    } catch (error) {
      // No longer signed in, or no longer theirs to see: no later read can answer.
      if (error instanceof ApiFailure && [401, 403, 404].includes(error.status)) return null;
      continue;
    }
    const key = orderDetailKeys.detail(orderId);
    const shown = queryClient.getQueryData<OrderDetail>(key);
    // A save or a read that came meanwhile may know more than this one.
    const answer = shown && shown.orderVersion > read.orderVersion ? shown : read;
    if (awaitsStockAnswer(answer)) continue;
    await queryClient.cancelQueries({ queryKey: key });
    queryClient.setQueryData(key, answer);
    void queryClient.invalidateQueries({ queryKey: orderKeys.lists });
    void queryClient.invalidateQueries({ queryKey: orderDetailKeys.history(orderId) });
    return answer;
  }
  return null;
}
