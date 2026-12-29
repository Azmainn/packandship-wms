"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { type OrderDetail, orderDetailKeys } from "./order-detail";
import { orderKeys, saveUnclear } from "./orders";

/** `unclear`: the last send got no clear answer, so it may be done. Only a repeat is left. */
export type SendPhase = "editing" | "saving" | "unclear";
type Sent<Answer> =
  { answer: Answer } | { error: unknown; /** A repeat of an unclear try. */ again: boolean };

/**
 * One intent of one dialog (spec 0023 AC-11): one key from its opening to its end, and nothing is
 * sent again by itself. After an unclear try only what was sent goes out again.
 */
export function useOneIntent<Answer>(send: (body: object, key: string) => Promise<Answer>) {
  const [key] = useState(() => crypto.randomUUID());
  const [phase, setPhase] = useState<SendPhase>("editing");
  const [again, setAgain] = useState(false);
  const running = useRef(false);
  const unclear = useRef<object | null>(null);

  /** Null when one is on its way already. */
  async function run(body: object): Promise<Sent<Answer> | null> {
    if (running.current) return null;
    running.current = true;
    const repeat = unclear.current !== null;
    const sent = unclear.current ?? body;
    setAgain(repeat);
    setPhase("saving");
    try {
      const answer = await send(sent, key);
      unclear.current = null;
      setPhase("editing");
      return { answer };
    } catch (error) {
      unclear.current = saveUnclear(error, repeat) ? sent : null;
      setPhase(unclear.current ? "unclear" : "editing");
      return { error, again: repeat };
    } finally {
      running.current = false;
    }
  }
  /** The thing may be done: from the unclear answer on, also while the repeat runs. */
  const asking = phase === "unclear" || (phase === "saving" && again);
  return { phase, asking, run };
}

/** Reads an order and the lists again after an action. A read from before it is dropped. */
export function useOrderReads() {
  const queryClient = useQueryClient();
  const again = async (keys: readonly (readonly unknown[])[], put?: () => void) => {
    await Promise.all(keys.map((queryKey) => queryClient.cancelQueries({ queryKey })));
    put?.();
    for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
  };
  return {
    /** `now` is the order as an answer gave it. */
    order: (id: string, now?: OrderDetail) =>
      again(
        [
          orderDetailKeys.detail(id),
          orderDetailKeys.notes(id),
          orderDetailKeys.history(id),
          orderKeys.lists,
        ],
        () => {
          if (now) queryClient.setQueryData(orderDetailKeys.detail(id), now);
        },
      ),
    /** After a bulk action: the lists, and whatever is kept of any order. */
    all: () => again([["orders"]]),
  };
}
