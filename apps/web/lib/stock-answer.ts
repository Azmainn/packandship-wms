import type { QueryClient } from "@tanstack/react-query";
import { type ExternalToast, toast } from "sonner";
import { api, ApiFailure } from "./api";
import {
  awaitsStockAnswer,
  type OrderDetail,
  orderDetailKeys,
  orderDetailSchema,
  orderUrl,
} from "./order-detail";
import { orderKeys } from "./orders";
import { drawnFor } from "./signed-in-as";

/**
 * The stock answer on screen (spec 0021 AC-25). The worker sets an order's stock aside a moment
 * after a save, so the screen reads the order again by itself until the answer is there.
 */
export { awaitsStockAnswer };

/** The toast when no answer came in time. The order gets it later, from the worker's sweep. */
export const stockAnswerSlow = (number: string): string =>
  `Order ${number} saved. The stock check is taking longer than usual.`;

const EVERY_MS = 2_000;
const MOST_READS = 15;
/** 30 seconds, and one more for the last read, whatever a slow connection does. */
const LONGEST_MS = EVERY_MS * MOST_READS + 1_000;

/**
 * How a watch ended: the order with its answer, null when none came in time, or "left" when
 * the page is no longer that person's, so there is nothing to say.
 */
type Ending = OrderDetail | null | "left";
type Tell = (ending: Ending) => void;
interface Watch {
  tells: Tell[];
  /** Its time is up. */
  over: AbortController;
  timer?: ReturnType<typeof setTimeout>;
}
/** The running watchers by order, per user cache: one per order. */
const running = new WeakMap<QueryClient, Map<string, Watch>>();

function giveTime(watch: Watch) {
  clearTimeout(watch.timer);
  watch.timer = setTimeout(() => watch.over.abort(), LONGEST_MS);
}

/**
 * Reads the order every 2 seconds, at most 15 times and for about 30 seconds, until it has its
 * answer; then the lists, the drawer and the history show it. Does nothing for an order that
 * awaits none. A second call for the same order joins the first: `tell` is what a save wants to
 * say in its toast.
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
    // A save is a new question: it gets the full time, but no more reads than are left.
    giveTime(joined);
    return;
  }
  const watch: Watch = { tells: tell ? [tell] : [], over: new AbortController() };
  watches.set(order.id, watch);
  giveTime(watch);
  void readUntilAnswered(queryClient, order.id, watch.over.signal).then((ending) => {
    clearTimeout(watch.timer);
    watches.delete(order.id);
    for (const told of watch.tells) told(ending);
  });
}

/** Says how it ended in the save's own toast. One that was closed or used stays gone. */
export function tellInToast(
  id: string | number,
  textOf: (answer: OrderDetail | null) => string,
  options?: ExternalToast,
): Tell {
  return (ending) => {
    if (!toast.getToasts().some((shown) => shown.id === id)) return;
    if (ending === "left") toast.dismiss(id);
    else toast.success(textOf(ending), { ...options, id, duration: 10_000 });
  };
}

async function readUntilAnswered(
  queryClient: QueryClient,
  orderId: string,
  over: AbortSignal,
): Promise<Ending> {
  const person = drawnFor();
  const key = orderDetailKeys.detail(orderId);
  // A save or a read that came meanwhile may know more than this one.
  const newest = (read: OrderDetail): OrderDetail => {
    const shown = queryClient.getQueryData<OrderDetail>(key);
    return shown && shown.orderVersion > read.orderVersion ? shown : read;
  };
  const timeUp = new Promise<null>((resolve) =>
    over.addEventListener("abort", () => resolve(null), { once: true }),
  );
  for (let reads = 0; reads < MOST_READS; reads += 1) {
    await Promise.race([timeUp, new Promise((resolve) => setTimeout(resolve, EVERY_MS))]);
    // Signed out, or someone else's page by now: nothing here is theirs to hear.
    if (drawnFor() !== person) return "left";
    if (over.aborted) return null;
    let read: OrderDetail | null;
    try {
      read = await Promise.race([timeUp, api(orderUrl(orderId), { schema: orderDetailSchema })]);
    } catch (error) {
      // No longer signed in, or no longer theirs to see: no later read can answer.
      if (error instanceof ApiFailure && [401, 403, 404].includes(error.status)) return null;
      continue;
    }
    if (drawnFor() !== person) return "left";
    if (!read) return null;
    if (awaitsStockAnswer(newest(read))) continue;
    await queryClient.cancelQueries({ queryKey: key });
    // Looked at again, for the order may have changed during that wait.
    const answer = newest(read);
    queryClient.setQueryData(key, answer);
    // The order too: a read that was dropped here may have been newer than this one.
    for (const queryKey of [key, orderKeys.lists, orderDetailKeys.history(orderId)]) {
      void queryClient.invalidateQueries({ queryKey });
    }
    if (!awaitsStockAnswer(answer)) return answer;
  }
  return null;
}
