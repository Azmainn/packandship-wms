"use client";

import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import { toast } from "sonner";
import { api, endedAfterUnclear, messageOf } from "./api";
import { type OrderDetail, orderDetailKeys, orderDetailSchema, orderUrl } from "./order-detail";
import {
  CHANGED_BY_OTHER,
  editFailure,
  editMayExist,
  type EditPart,
  editSavedToast,
  editUnclearText,
  editUrl,
  NOT_SAVED,
  ORDER_CHANGED,
  PART_MOVED,
  partIsOpen,
  partMoved,
  readShipTo,
  type ShipToDraft,
  shipToDraftOf,
} from "./order-edit";
import { type ItemLine, itemsOf, readItems } from "./order-items";
import { type OrderErrors, orderKeys, type OrderProduct, withoutErrors } from "./orders";
import { awaitsStockAnswer, stockAnswerSlow, tellInToast, watchStockAnswer } from "./stock-answer";

/**
 * The open form that edits one part of an order (specs 0019 and 0028). `unclear`: a save got no clear
 * answer, so it may be done. The form stays locked and the one thing to do is to ask again,
 * with the same key and body.
 */
export interface EditState {
  part: EditPart;
  /** The order as the form last showed it, to notice what someone else changed since. */
  seen: OrderDetail;
  /** Of the address form. */
  shipTo: ShipToDraft;
  /** Of the items form. */
  items: readonly ItemLine[];
  /** Something was typed or chosen since the form opened. */
  touched: boolean;
  /** Of the match: what is typed in the search, and the product that was picked. */
  search: string;
  product: OrderProduct | null;
  /** One per opening: a repeat is never a second save. */
  key: string;
  phase: "editing" | "saving" | "unclear";
  /** The running save is a "Check again". */
  again: boolean;
  /** What was sent, while its outcome is not known. Only this is sent again. */
  body: object | null;
  errors: OrderErrors;
  /** Goes up with every answer and refusal, so the form knows to move the focus. */
  answered: number;
}

const stateKey = (orderId: string) => ["order-edit", orderId] as const;
const readState = (queryClient: QueryClient, orderId: string): EditState | null =>
  queryClient.getQueryData<EditState | null>(stateKey(orderId)) ?? null;
/** True while a save of this order is on its way. */
export const isSavingEdit = (queryClient: QueryClient, orderId: string): boolean =>
  readState(queryClient, orderId)?.phase === "saving";

/**
 * The form lives with its order and not with the drawer, so closing the drawer takes nothing
 * of it away. It goes at a save, at Cancel, and with the user's cache at sign out. Kept in the
 * page's memory only, never in the browser's storage: it holds customer details.
 */
export function useOrderEdit(order: OrderDetail) {
  const { id: orderId } = order;
  const queryClient = useQueryClient();
  // Never asked from a server: the query is only the place, and tells every reader.
  const { data: state } = useQuery<EditState | null>({
    queryKey: stateKey(orderId),
    queryFn: () => null,
    initialData: null,
    enabled: false,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const read = useCallback(() => readState(queryClient, orderId), [queryClient, orderId]);
  const write = useCallback(
    (next: EditState | null) => void queryClient.setQueryData(stateKey(orderId), next),
    [queryClient, orderId],
  );
  const onScreen = () =>
    (queryClient
      .getQueryCache()
      .find({ queryKey: stateKey(orderId) })
      ?.getObserversCount() ?? 0) > 0;

  useEffect(
    () => () => {
      const now = read();
      if (now?.phase === "unclear") toast.error(editMayExist(now.part.kind));
    },
    [read],
  );

  const open = (part: EditPart) =>
    write({
      part,
      seen: order,
      shipTo: shipToDraftOf(order.shipTo),
      items: itemsOf(order),
      touched: false,
      search: "",
      product: null,
      key: crypto.randomUUID(),
      phase: "editing",
      again: false,
      body: null,
      errors: {},
      answered: 0,
    });

  const change = (
    next: Partial<Pick<EditState, "shipTo" | "items" | "search" | "product">>,
    path = "form",
  ) => {
    const now = read();
    if (now?.phase !== "editing") return;
    write({ ...now, ...next, touched: true, errors: withoutErrors(now.errors, path) });
  };

  /** Reads the order and its lists again. A read from before the save is dropped. */
  async function refresh() {
    const changed = [
      orderDetailKeys.detail(orderId),
      orderDetailKeys.history(orderId),
      orderKeys.lists,
    ];
    await Promise.all(changed.map((queryKey) => queryClient.cancelQueries({ queryKey })));
    return (saved?: OrderDetail) => {
      if (saved) queryClient.setQueryData(orderDetailKeys.detail(orderId), saved);
      for (const queryKey of changed) void queryClient.invalidateQueries({ queryKey });
    };
  }

  /** The form after it learned that the order is now `now`: what was typed, where it still fits. */
  const caughtUp = (state: EditState, now: OrderDetail): EditState => {
    const { kind } = state.part;
    if (kind === "line" || !partMoved(state.seen, now, state.part)) {
      return { ...state, seen: now, errors: { form: ORDER_CHANGED } };
    }
    return {
      ...state,
      seen: now,
      // The list is sent whole, so an old one would undo what the other person did.
      ...(kind === "items" ? { items: itemsOf(now) } : {}),
      errors: { form: PART_MOVED[kind] },
    };
  };

  /** `expectedVersion` is that of the order on screen as the button is pressed (AC-15). */
  async function save(expectedVersion: number) {
    const start = read();
    if (!start || start.phase === "saving") return;
    const { part } = start;
    const again = start.phase === "unclear";
    let { body } = start;
    if (!again || !body) {
      // The page may have read the order again behind the form.
      if (partMoved(start.seen, order, part)) {
        write({ ...caughtUp(start, order), answered: start.answered + 1 });
        return;
      }
      if (part.kind !== "line") {
        const parsed =
          part.kind === "address"
            ? readShipTo(start.shipTo, expectedVersion)
            : readItems(start.items, expectedVersion);
        if (!parsed.ok) {
          write({ ...start, errors: parsed.errors, answered: start.answered + 1 });
          return;
        }
        body = parsed.body;
      } else {
        if (!start.product) return;
        body = { expectedVersion, skuId: start.product.id };
      }
    }
    // From here on it may be saved, whatever becomes of this screen.
    const sent: EditState = { ...start, body, again, phase: "saving", errors: {} };
    write(sent);
    let saved: OrderDetail;
    try {
      saved = await api(editUrl(orderId, part), {
        method: "PUT",
        body,
        idempotencyKey: start.key,
        schema: orderDetailSchema,
      });
    } catch (error) {
      await failed(error, sent);
      return;
    }
    const readAgain = await refresh();
    write(null);
    readAgain(saved);
    // While its stock is checked the toast stays, and then says how that went (spec 0021).
    const checking = awaitsStockAnswer(saved);
    const id = toast.success(
      editSavedToast(part.kind, saved),
      checking ? { duration: Infinity } : undefined,
    );
    const textOf = (answer: OrderDetail | null) =>
      answer ? editSavedToast(part.kind, answer) : stockAnswerSlow(saved.number);
    watchStockAnswer(queryClient, saved, tellInToast(id, textOf));
  }

  async function failed(error: unknown, sent: EditState) {
    const failure = editFailure(error, sent.again);
    const answered = sent.answered + 1;
    const editing = { ...sent, phase: "editing", again: false, body: null, answered } as const;
    if (failure.kind === "refused") {
      const { errors, productRefused } = failure;
      write({ ...editing, errors, ...(productRefused ? { product: null } : {}) });
      if (!onScreen()) {
        const what = NOT_SAVED[sent.part.kind];
        toast.error(endedAfterUnclear(error) ? messageOf(error) : `${what} ${messageOf(error)}`);
      }
      return;
    }
    if (failure.kind === "unclear") {
      const form = editUnclearText(sent.part.kind, error);
      write({ ...sent, phase: "unclear", errors: { form }, answered });
      if (!onScreen()) toast.error(editMayExist(sent.part.kind));
      (await refresh())();
      return;
    }
    // Someone changed the order meanwhile. Only the order as it is now tells what is left.
    const readAgain = await refresh();
    const now =
      failure.kind === "conflict"
        ? await api(orderUrl(orderId), { schema: orderDetailSchema }).catch(() => null)
        : null;
    // Not read: the form stays, for nothing says that its part is done.
    if (failure.kind === "conflict" && (now === null || partIsOpen(now, sent.part))) {
      const next = now ? caughtUp(editing, now) : { ...editing, errors: { form: ORDER_CHANGED } };
      write(next);
      readAgain(now ?? undefined);
      if (!onScreen()) toast.error(next.errors.form ?? ORDER_CHANGED);
      return;
    }
    write(null);
    readAgain(now ?? undefined);
    toast.error(failure.kind === "closed" ? failure.text : CHANGED_BY_OTHER);
  }

  return { state, open, change, save, cancel: () => write(null) };
}
export type OrderEdit = ReturnType<typeof useOrderEdit>;
