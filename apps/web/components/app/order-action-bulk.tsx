"use client";

import { orderBulkResultSchema } from "@pns/shared/order-actions";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { FormError } from "@/components/ui/field";
import { api, messageOf } from "@/lib/api";
import {
  ACTION_MAY_BE_DONE,
  type ActionDraft,
  type ActionErrors,
  actionFailure,
  actionUnclearText,
  type BulkAction,
  type BulkOutcome,
  bulkOutcome,
  bulkText,
  bulkUrl,
  EMPTY_ACTION,
  type PickedOrder,
  readBulk,
} from "@/lib/order-actions";
import { useOneIntent, useOrderReads } from "@/lib/order-actions-state";
import { useMounted } from "@/lib/use-mounted";
import { ActionDialog, ActionFields, ActionForm, ActionHeader } from "./order-action-form";

/** What became of each order: the counts, then one line per reason (spec 0023 AC-10). */
function BulkReasons({ outcome }: { outcome: BulkOutcome }) {
  return (
    <ul aria-label="Reasons" className="grid gap-3 text-sm">
      {outcome.reasons.map(({ text, numbers }) => (
        <li key={text} className="grid gap-1">
          <span>{text}</span>
          <span className="text-xs wrap-anywhere text-muted-foreground tabular-nums">
            {numbers.join(", ")}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The bulk bar's button, else the header checkbox once nothing is picked any more. */
const barFocus = (action: BulkAction) => () =>
  document.querySelector<HTMLElement>(`[data-bulk-action=${action}]`) ?? // token-exempt: selector, not a class
  document.querySelector<HTMLElement>("[data-slot=data-table] thead button"); // token-exempt: selector, not a class

/**
 * Hold or release up to 100 picked orders at once (AC-10). Every order has its own answer: when
 * all went through a toast says so, else the dialog stays with the reasons. "Try the rest again"
 * sends the same body with the same key, so what is done is not done twice.
 */
export function OrderBulkDialog({
  action,
  orders,
  onSettled,
  onClose,
}: {
  action: BulkAction;
  /** As they were picked: a read behind the dialog changes nothing of what is sent. */
  orders: readonly PickedOrder[];
  /** The server answered for each order; `leftIds` may be tried again and stay picked. */
  onSettled: (leftIds: readonly string[]) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<ActionDraft>(EMPTY_ACTION);
  const [errors, setErrors] = useState<ActionErrors>({});
  const [outcome, setOutcome] = useState<BulkOutcome | null>(null);
  const reads = useOrderReads();
  const mounted = useMounted();
  const intent = useOneIntent((body, idempotencyKey) =>
    api(bulkUrl(action), { body, schema: orderBulkResultSchema, idempotencyKey }),
  );
  const next = useRef<HTMLButtonElement>(null);
  const settled = outcome !== null;
  // The form is gone, and the focus was in it.
  useEffect(() => {
    if (settled) next.current?.focus();
  }, [settled]);

  async function submit() {
    const reading = readBulk(action, draft, orders);
    if (!reading.ok) {
      setErrors(reading.errors);
      return;
    }
    setErrors({});
    const sent = await intent.run(reading.body);
    if (!sent) return;
    if ("answer" in sent) {
      const result = bulkOutcome(action, sent.answer, orders);
      void reads.all();
      if (result.reasons.length === 0) toast.success(result.headline);
      else if (!mounted.current) toast.error(result.headline);
      if (!mounted.current) return;
      onSettled(result.leftIds);
      if (result.reasons.length === 0) onClose();
      else setOutcome(result);
      return;
    }
    const failure = actionFailure(action, sent.error, sent.again);
    if (failure.kind === "unclear") {
      void reads.all();
      if (mounted.current) setErrors({ form: actionUnclearText(sent.error) });
      else toast.error(ACTION_MAY_BE_DONE);
      return;
    }
    const refused = failure.kind === "refused" ? failure.errors : { form: messageOf(sent.error) };
    if (mounted.current) setErrors(refused);
    else toast.error(Object.values(refused).join(" "));
  }

  const text = bulkText(action, orders.length);
  const saving = intent.phase === "saving";
  return (
    <ActionDialog
      saving={saving}
      described={outcome === null}
      returnFocus={barFocus(action)}
      onClose={() => {
        if (intent.phase === "unclear") toast.error(ACTION_MAY_BE_DONE);
        onClose();
      }}
    >
      {outcome ? (
        <>
          <ActionHeader title={outcome.headline} />
          <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto px-6 pb-6">
            <BulkReasons outcome={outcome} />
            <FormError>{errors.form}</FormError>
          </div>
          <DialogFooter className="border-t border-border px-6 py-4">
            <DialogClose asChild>
              <Button disabled={saving} {...(outcome.canRetry ? {} : { ref: next })}>
                Close
              </Button>
            </DialogClose>
            {outcome.canRetry ? (
              <Button ref={next} variant="primary" loading={saving} onClick={() => void submit()}>
                Try the rest again
              </Button>
            ) : null}
          </DialogFooter>
        </>
      ) : (
        <>
          <ActionHeader title={text.title} description={text.description} />
          <ActionForm
            name={text.title}
            phase={intent.phase}
            asking={intent.asking}
            typed={draft.words.trim() !== ""}
            errors={errors}
            submit={text.submit}
            danger={false}
            dismiss={text.dismiss}
            onSubmit={() => void submit()}
          >
            {action === "hold" ? (
              <ActionFields
                action="hold"
                text={{ label: "Note" }}
                draft={draft}
                errors={errors}
                onChange={(change, field) => {
                  setDraft((before) => ({ ...before, ...change }));
                  setErrors((before) => ({ ...before, [field]: undefined, form: undefined }));
                }}
              />
            ) : null}
          </ActionForm>
        </>
      )}
    </ActionDialog>
  );
}
