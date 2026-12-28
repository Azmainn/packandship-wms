"use client";

import type { Me } from "@pns/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import {
  ACTION_LABELS,
  ACTION_MAY_BE_DONE,
  type ActionDraft,
  type ActionErrors,
  actionFailure,
  actionText,
  actionToast,
  actionUnclearText,
  actionUrl,
  afterMoved,
  EMPTY_ACTION,
  isMainAction,
  type OrderAction,
  orderActionsFor,
  readAction,
} from "@/lib/order-actions";
import { useOneIntent, useOrderReads } from "@/lib/order-actions-state";
import { type OrderDetail, orderDetailSchema, orderUrl } from "@/lib/order-detail";
import { watchStockAnswer } from "@/lib/stock-answer";
import { useMounted } from "@/lib/use-mounted";
import { ActionDialog, ActionFields, ActionForm, ActionHeader } from "./order-action-form";

/** The buttons in the drawer's footer (spec 0023 AC-12), the main one last. Null when there is none. */
export function orderActionButtons(
  order: OrderDetail,
  me: Pick<Me, "permissions">,
  onPick: (action: OrderAction) => void,
) {
  const actions = orderActionsFor(order, me);
  if (actions.length === 0) return null;
  return actions.map((action) => (
    <Button
      key={action}
      data-order-action={action}
      {...(isMainAction(action) ? { variant: "primary" as const } : {})}
      onClick={() => onPick(action)}
    >
      {ACTION_LABELS[action]}
    </Button>
  ));
}

/** The button that opened the dialog, or the drawer once it is gone. */
const footerFocus = (action: OrderAction) => () =>
  document.querySelector<HTMLElement>(`[data-order-action=${action}]`) ?? // token-exempt: selector, not a class
  document.querySelector<HTMLElement>("[data-slot=detail-drawer]"); // token-exempt: selector, not a class

/**
 * One action on one order (spec 0023 AC-2 to AC-7), open for as long as it is on the page. It
 * shows and sends the order as the person saw it, not as a read behind it makes it: when the
 * server says that it moved on, the order is read again and the person decides again (AC-3).
 */
export function OrderActionDialog({
  order: opened,
  action,
  me,
  onClose,
}: {
  order: OrderDetail;
  action: OrderAction;
  me: Pick<Me, "permissions">;
  onClose: () => void;
}) {
  const [order, setOrder] = useState(opened);
  const [draft, setDraft] = useState<ActionDraft>(EMPTY_ACTION);
  const [errors, setErrors] = useState<ActionErrors>({});
  const queryClient = useQueryClient();
  const reads = useOrderReads();
  const mounted = useMounted();
  const intent = useOneIntent((body, idempotencyKey) =>
    api(actionUrl(order.id, action), { body, schema: orderDetailSchema, idempotencyKey }),
  );
  const text = actionText(action, order);

  async function submit() {
    const reading = readAction(action, draft, order.orderVersion);
    if (!reading.ok) {
      setErrors(reading.errors);
      return;
    }
    setErrors({});
    const sent = await intent.run(reading.body);
    if (!sent) return;
    if ("answer" in sent) {
      const { answer } = sent;
      await reads.order(answer.id, answer);
      watchStockAnswer(queryClient, answer);
      toast.success(actionToast(action, answer));
      if (mounted.current) onClose();
      return;
    }
    const failure = actionFailure(action, sent.error, sent.again);
    if (failure.kind === "refused") {
      if (mounted.current) setErrors(failure.errors);
      else toast.error(Object.values(failure.errors).join(" "));
      return;
    }
    if (failure.kind === "unclear") {
      void reads.order(order.id);
      if (mounted.current) setErrors({ form: actionUnclearText(sent.error) });
      else toast.error(ACTION_MAY_BE_DONE);
      return;
    }
    const now = await api(orderUrl(order.id), { schema: orderDetailSchema }).catch(() => null);
    await reads.order(order.id, now ?? undefined);
    const left = afterMoved(action, now, me);
    if (left.stay && mounted.current) {
      if (now) setOrder(now);
      setErrors({ form: left.text });
      return;
    }
    toast.error(left.text);
    if (mounted.current) onClose();
  }

  return (
    <ActionDialog
      saving={intent.phase === "saving"}
      returnFocus={footerFocus(action)}
      onClose={() => {
        if (intent.phase === "unclear") toast.error(ACTION_MAY_BE_DONE);
        onClose();
      }}
    >
      <ActionHeader title={text.title} description={text.description} />
      <ActionForm
        name={text.title}
        phase={intent.phase}
        asking={intent.asking}
        typed={draft.words.trim() !== ""}
        errors={errors}
        submit={text.submit}
        danger={action === "cancel" || action === "confirm"}
        dismiss={text.dismiss}
        onSubmit={() => void submit()}
      >
        <ActionFields
          action={action}
          text={text.words}
          draft={draft}
          errors={errors}
          onChange={(next, field) => {
            setDraft((before) => ({ ...before, ...next }));
            setErrors((before) => ({ ...before, [field]: undefined, form: undefined }));
          }}
        />
      </ActionForm>
    </ActionDialog>
  );
}
