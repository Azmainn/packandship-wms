"use client";

import { type FormEvent, type ReactNode, useEffect, useId, useRef } from "react";
import { PICKED_HOLD_REASONS } from "@pns/shared/order-actions";
import { HOLD_REASON_LABELS } from "@pns/domain/browser";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FormError } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  type ActionDraft,
  type ActionErrors,
  type ActionText,
  asksToShow,
  type OrderAction,
  wordsMax,
} from "@/lib/order-actions";
import type { SendPhase } from "@/lib/order-actions-state";
import { counterText, staffAudience } from "@/lib/order-detail";
import { useOpenForm } from "@/lib/use-open-form";

/** The frame of every dialog that acts on orders: it closes by Esc and its button, never while a send runs. */
export function ActionDialog({
  onClose,
  saving,
  returnFocus,
  described = true,
  children,
}: {
  onClose: () => void;
  saving: boolean;
  /** Where the focus goes as it closes. */
  returnFocus: () => HTMLElement | null | undefined;
  /** Off when there is no description to name. */
  described?: boolean;
  children: ReactNode;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent
        className="flex max-h-11/12 max-w-lg flex-col gap-0 p-0"
        {...(described ? {} : { "aria-describedby": undefined })}
        // A press beside it would throw away what was typed.
        onInteractOutside={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          returnFocus()?.focus();
        }}
      >
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function ActionHeader({
  title,
  description = [],
}: {
  title: string;
  description?: readonly string[];
}) {
  return (
    <DialogHeader className="px-6 pt-6 pb-4">
      <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
      {description.length > 0 ? (
        <DialogDescription asChild>
          <div className="grid gap-1">
            {description.map((sentence) => (
              <p key={sentence}>{sentence}</p>
            ))}
          </div>
        </DialogDescription>
      ) : null}
    </DialogHeader>
  );
}

/** The words of an action, with the reason of a hold and "Show to client" where they belong. */
export function ActionFields({
  action,
  text,
  draft,
  errors,
  onChange,
}: {
  action: OrderAction;
  text: ActionText["words"];
  draft: ActionDraft;
  errors: ActionErrors;
  onChange: (next: Partial<ActionDraft>, field: keyof ActionErrors) => void;
}) {
  const showId = useId();
  const audienceId = useId();
  const counter = counterText(draft.words, wordsMax(action));
  const label =
    action === "hold" && draft.reason !== "other" ? `${text.label} (optional)` : text.label;
  // The note of a release is all there is to show.
  const nothingToShow = action === "release" && draft.words.trim() === "";
  return (
    <>
      {action === "hold" ? (
        <Field label="Reason" error={errors.reason}>
          {(control) => (
            <Select
              value={draft.reason}
              onValueChange={(value) =>
                onChange({ reason: value as ActionDraft["reason"] }, "reason")
              }
            >
              <SelectTrigger {...control}>
                <SelectValue placeholder="Choose a reason" />
              </SelectTrigger>
              <SelectContent>
                {PICKED_HOLD_REASONS.map((reason) => (
                  <SelectItem key={reason} value={reason}>
                    {HOLD_REASON_LABELS[reason]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
      ) : null}
      <Field
        label={label}
        hint={
          text.hint || counter ? (
            <>
              {text.hint}
              {counter ? <span className="block tabular-nums">{counter}</span> : null}
            </>
          ) : undefined
        }
        error={errors.words}
      >
        {(control) => (
          <Textarea
            {...control}
            value={draft.words}
            onChange={(e) => onChange({ words: e.target.value }, "words")}
          />
        )}
      </Field>
      {asksToShow(action) ? (
        <div className="grid gap-1">
          <div className="flex items-center gap-2">
            <Checkbox
              id={showId}
              checked={draft.show && !nothingToShow}
              disabled={nothingToShow}
              aria-describedby={audienceId}
              onCheckedChange={(on) => onChange({ show: on === true }, "form")}
            />
            <Label htmlFor={showId}>Show to client</Label>
          </div>
          <p id={audienceId} role="status" className="text-sm">
            {nothingToShow ? "" : staffAudience(draft.show)}
          </p>
        </div>
      ) : null}
    </>
  );
}

/**
 * The form inside the frame: fields, what went wrong, and two buttons. While a send runs or its
 * outcome is not known the fields are locked, for a change would not be part of it.
 */
export function ActionForm({
  name,
  phase,
  asking,
  typed,
  errors,
  submit,
  danger,
  dismiss,
  onSubmit,
  children,
}: {
  name: string;
  phase: SendPhase;
  asking: boolean;
  /** Something was typed that a sign in page would throw away. */
  typed: boolean;
  errors: ActionErrors;
  submit: string;
  danger: boolean;
  dismiss: string;
  onSubmit: () => void;
  children?: ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  useOpenForm(typed || phase !== "editing", () => phase === "unclear");
  // A refusal moves the focus to the field it names.
  useEffect(() => {
    if (!errors.reason && !errors.words) return;
    form.current?.querySelector<HTMLElement>(":not(form)[aria-invalid=true]")?.focus(); // token-exempt: selector, not a class
  }, [errors]);
  return (
    <form
      ref={form}
      aria-label={name}
      method="post"
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit();
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="relative grid min-h-0 flex-1 gap-4 overflow-y-auto px-6 pb-6">
        {children ? (
          <div inert={phase !== "editing"} className="grid gap-4">
            {children}
          </div>
        ) : null}
        <FormError>{errors.form}</FormError>
      </div>
      <DialogFooter className="border-t border-border px-6 py-4">
        <DialogClose asChild>
          <Button disabled={phase === "saving"}>{dismiss}</Button>
        </DialogClose>
        <Button type="submit" variant={danger ? "danger" : "primary"} loading={phase === "saving"}>
          {asking ? "Check again" : submit}
        </Button>
      </DialogFooter>
    </form>
  );
}
