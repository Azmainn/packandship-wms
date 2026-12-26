"use client";

import {
  STOCK_DIRECTIONS,
  STOCK_REASON_CODES,
  STOCK_REASON_DIRECTIONS,
  STOCK_REASON_LABELS,
  type StockDirection,
  type StockReason,
} from "@pns/domain/browser";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api } from "@/lib/api";
import { outcomeUnknown } from "@/lib/skus";
import {
  type CorrectionDraft,
  type CorrectionErrors,
  correctionRefusal,
  EMPTY_CORRECTION,
  leftToast,
  onHandLine,
  provesUnsaved,
  readCorrection,
  retryRefusal,
  stockCorrectionResultSchema,
  type StockItem,
  stockKeys,
  withReason,
} from "@/lib/stock";
import { useMounted } from "@/lib/use-mounted";
import { useOpenForm } from "@/lib/use-open-form";
import { ConfirmDialog } from "./confirm-dialog";

const DIRECTION_LABELS: Record<StockDirection, string> = { add: "Add", remove: "Remove" };

/** What a save of this product may have changed on screen, read again. */
function useStockReads(skuId: string) {
  const queryClient = useQueryClient();
  const keys = [stockKeys.detail(skuId), stockKeys.history(skuId), stockKeys.lists];
  return {
    refresh: () =>
      Promise.all(
        keys.map((queryKey) =>
          queryClient.invalidateQueries({ queryKey, refetchType: "active" as const }),
        ),
      ),
    /** The saved product. An older read still on its way must not put the old number back. */
    saved: async (item: StockItem) => {
      await Promise.all(keys.map((queryKey) => queryClient.cancelQueries({ queryKey })));
      queryClient.setQueryData(stockKeys.detail(skuId), item);
    },
  };
}

/**
 * The correction form (spec 0017 AC-23): a reason, the direction it allows, a quantity and a
 * note, then one question with the same in a sentence. Nothing is sent again by itself. A
 * save with no answer keeps the question open, and trying again sends the same key.
 */
function CorrectionForm({
  item,
  onDone,
  onUnsure,
}: {
  item: StockItem;
  onDone: () => void;
  /** Closed after a save with no clear answer: a new form would have a new key. */
  onUnsure: () => void;
}) {
  const [draft, setDraft] = useState<CorrectionDraft>(EMPTY_CORRECTION);
  const [errors, setErrors] = useState<CorrectionErrors>({});
  // What the question says and sends: fixed when it opens, so a retry sends the same.
  const [review, setReview] = useState<{
    body: Extract<ReturnType<typeof readCorrection>, { ok: true }>["body"];
    sentence: string;
  } | null>(null);
  const [asking, setAsking] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const mounted = useMounted();
  const reads = useStockReads(item.sku.id);

  /** True from the start of a save until a clear answer. */
  const unsettled = useRef(false);
  /** The key of a save that got no clear answer. */
  const unsureKey = useRef<string | null>(null);
  // A save that may have landed leaves a warning as the form closes, which must stay on screen.
  useOpenForm(true, () => unsettled.current);

  function change(next: CorrectionDraft, ...fields: (keyof CorrectionDraft)[]) {
    setDraft(next);
    setErrors((before) => {
      const kept = { ...before };
      for (const field of fields) delete kept[field];
      return kept;
    });
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const read = readCorrection(item, draft);
    if (!read.ok) {
      // Drawn at once, so the first field with an error can take focus.
      flushSync(() => setErrors(read.errors));
      form.current?.querySelector<HTMLElement>(":not(form)[aria-invalid=true]")?.focus();
      // The number on screen may be old: the next press decides with a fresh one.
      if (read.errors.quantity) void reads.refresh();
      return;
    }
    setReview({ body: read.body, sentence: read.sentence });
    setAsking(true);
  }

  async function save(idempotencyKey: string) {
    if (!review) return;
    const retried = unsureKey.current === idempotencyKey;
    unsettled.current = true;
    let result;
    try {
      result = await api("/api/v1/stock/adjustments", {
        body: review.body,
        schema: stockCorrectionResultSchema,
        idempotencyKey,
        unsure:
          "No answer came back, so this may or may not have been saved. Try again: the same correction is never saved twice.",
      });
    } catch (failure) {
      const error = retried ? retryRefusal(failure) : failure;
      // A plain no to a second try does not say what became of the first.
      const unknown = outcomeUnknown(error) || (retried && !provesUnsaved(error));
      unsureKey.current = unknown ? idempotencyKey : null;
      unsettled.current = unknown;
      void reads.refresh();
      if (!mounted.current) {
        toast.error(
          leftToast(error, unknown, {
            saved: "The correction",
            look: "Look at the product's history before you correct it again.",
          }),
        );
        return;
      }
      throw correctionRefusal(error);
    }
    unsettled.current = false;
    unsureKey.current = null;
    await reads.saved(result.item);
    void reads.refresh();
    toast.success("Stock corrected");
    if (mounted.current) onDone();
  }

  const ways = draft.reason ? STOCK_REASON_DIRECTIONS[draft.reason] : STOCK_DIRECTIONS;
  const line = onHandLine(item.onHand, draft);
  return (
    <>
      <form
        ref={form}
        method="post"
        noValidate
        onSubmit={onSubmit}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto px-6 pb-6">
          <Field label="Reason" error={errors.reason}>
            {(control) => (
              <Select
                value={draft.reason ?? ""}
                onValueChange={(v) =>
                  change(withReason(draft, v as StockReason), "reason", "direction", "note")
                }
              >
                <SelectTrigger {...control}>
                  <SelectValue placeholder="Choose a reason" />
                </SelectTrigger>
                <SelectContent>
                  {STOCK_REASON_CODES.map((reason) => (
                    <SelectItem key={reason} value={reason}>
                      {STOCK_REASON_LABELS[reason]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
          <div className="grid grid-cols-2 gap-4">
            {ways.length === 1 ? (
              <div className="grid content-start gap-2">
                <span className="text-xs text-muted-foreground">Add or remove</span>
                <span className="flex h-(--control-h) items-center">
                  {DIRECTION_LABELS[ways[0]!]}
                </span>
              </div>
            ) : (
              <Field label="Add or remove" error={errors.direction}>
                {(control) => (
                  <Select
                    value={draft.direction ?? ""}
                    onValueChange={(v) =>
                      change({ ...draft, direction: v as StockDirection }, "direction", "quantity")
                    }
                  >
                    <SelectTrigger {...control}>
                      <SelectValue placeholder="Choose" />
                    </SelectTrigger>
                    <SelectContent>
                      {STOCK_DIRECTIONS.map((direction) => (
                        <SelectItem key={direction} value={direction}>
                          {DIRECTION_LABELS[direction]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </Field>
            )}
            <Field label="Quantity" error={errors.quantity}>
              {(control) => (
                <Input
                  {...control}
                  name="quantity"
                  inputMode="numeric"
                  autoComplete="off"
                  className="tabular-nums"
                  value={draft.quantity}
                  onChange={(e) => change({ ...draft, quantity: e.target.value }, "quantity")}
                />
              )}
            </Field>
          </div>
          <Field
            label={draft.reason === "other" ? "Note" : "Note (optional)"}
            hint="No customer details"
            error={errors.note}
          >
            {(control) => (
              <Input
                {...control}
                name="note"
                autoComplete="off"
                value={draft.note}
                onChange={(e) => change({ ...draft, note: e.target.value }, "note")}
              />
            )}
          </Field>
          {/* Always there, so the form does not jump and a screen reader hears it change. */}
          <p role="status" className="min-h-5 text-sm font-medium tabular-nums">
            {errors.quantity ? "" : line}
          </p>
        </div>
        <DialogFooter className="border-t border-border px-6 py-4">
          <DialogClose asChild>
            <Button>Cancel</Button>
          </DialogClose>
          <Button variant="primary" type="submit">
            Review
          </Button>
        </DialogFooter>
      </form>
      <ConfirmDialog
        open={asking}
        onOpenChange={(open) => {
          setAsking(open);
          // Not known whether it was saved: back in the form, a second try would have a new key.
          if (!open && unsettled.current) onUnsure();
        }}
        title="Save this correction?"
        description={review?.sentence ?? ""}
        actionLabel="Save correction"
        onConfirm={save}
      />
    </>
  );
}

/** "Correct stock", the stock drawer's one action. */
export function CorrectStockDialog({
  item,
  onSaved,
  onUnsure,
}: {
  item: StockItem;
  onSaved: () => void;
  onUnsure: () => void;
}) {
  const [open, setOpen] = useState(false);
  const reads = useStockReads(item.sku.id);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="primary">Correct stock</Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-11/12 max-w-lg flex-col p-0">
        <DialogHeader className="px-6 pt-6">
          <DialogTitle>Correct stock</DialogTitle>
          <DialogDescription>
            Add or remove units with a reason. The history keeps every correction.
          </DialogDescription>
        </DialogHeader>
        <CorrectionForm
          item={item}
          onDone={() => {
            setOpen(false);
            onSaved();
          }}
          onUnsure={() => {
            setOpen(false);
            void reads.refresh();
            onUnsure();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
