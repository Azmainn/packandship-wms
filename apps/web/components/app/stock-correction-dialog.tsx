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
  correctionAfterUnsure,
  leftToast,
  onHandLine,
  tooManyError,
  provesUnsaved,
  readCorrection,
  reservedWarning,
  saveFailure,
  stockCorrectionResultSchema,
  type StockItem,
  stockKeys,
  withReason,
} from "@/lib/stock";
import { useMounted } from "@/lib/use-mounted";
import { useOpenForm } from "@/lib/use-open-form";
import { useUnsureCorrections } from "@/lib/unsure-corrections";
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
  /** The question was closed after a save with no clear answer. */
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
  const unsure = useUnsureCorrections();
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
    // From here on, not from a missing answer: Back may take this form away while it runs, and
    // the product must say so when it is opened again.
    unsure.open(item.sku.id, idempotencyKey);
    let result;
    try {
      result = await api("/api/v1/stock/adjustments", {
        body: review.body,
        schema: stockCorrectionResultSchema,
        idempotencyKey,
      });
    } catch (failure) {
      // An ended session's own words say that nothing was saved, and an earlier try may be.
      const error =
        retried || unsure.hasOther(item.sku.id, idempotencyKey)
          ? correctionAfterUnsure(failure, retried)
          : failure;
      // A plain no to a second try does not say what became of the first.
      const unknown = outcomeUnknown(error) || (retried && !provesUnsaved(error));
      unsureKey.current = unknown ? idempotencyKey : null;
      unsettled.current = unknown;
      if (unknown) unsure.open(item.sku.id, idempotencyKey);
      else unsure.refused(item.sku.id, idempotencyKey);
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
      throw saveFailure(correctionRefusal(error), "correction");
    }
    unsettled.current = false;
    unsureKey.current = null;
    unsure.saved(item.sku.id, idempotencyKey);
    await reads.saved(result.item);
    void reads.refresh();
    toast.success("Stock corrected");
    if (mounted.current) onDone();
  }

  const ways = draft.reason ? STOCK_REASON_DIRECTIONS[draft.reason] : STOCK_DIRECTIONS;
  const line = onHandLine(item.onHand, draft);
  const tooMany = tooManyError(item.onHand, draft);
  const warning = reservedWarning(item, draft);
  const quantityError = errors.quantity ?? tooMany;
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
            <Field label="Quantity" error={quantityError}>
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
          <div role="status" className="grid gap-1 text-sm">
            <p className="min-h-5 font-medium tabular-nums">
              {/* Shown at the field; here only so it is spoken as soon as it is true. */}
              {tooMany ? (
                <span className="sr-only">{quantityError}</span>
              ) : quantityError ? (
                ""
              ) : (
                line
              )}
            </p>
            {warning && !quantityError ? <p>{warning}</p> : null}
          </div>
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

/**
 * The correction dialog, open for as long as it is on the page. It stands beside the drawer
 * and not in its footer: a read behind it that finds the product archived or out of scope
 * changes the drawer, and must not take the form and what is typed with it. The server
 * refuses then.
 */
export function CorrectStockDialog({ item, onClose }: { item: StockItem; onClose: () => void }) {
  const reads = useStockReads(item.sku.id);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="flex max-h-11/12 max-w-lg flex-col p-0">
        <DialogHeader className="px-6 pt-6">
          <DialogTitle>Correct stock</DialogTitle>
          <DialogDescription>
            Add or remove units with a reason. The history keeps every correction.
          </DialogDescription>
        </DialogHeader>
        <CorrectionForm
          item={item}
          onDone={onClose}
          onUnsure={() => {
            onClose();
            void reads.refresh();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
