"use client";

import { type FormEvent, type ReactNode, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/field";
import { useHydrated } from "@/lib/hydrated";
import type { EditState } from "@/lib/order-edit-state";
import { useOpenForm } from "@/lib/use-open-form";

/**
 * What the two forms that complete an order share (spec 0019 AC-15): the save rules of the New
 * order form. Inert while a save runs or its outcome is not known, and then "Check again" only.
 * Nothing is ever sent again by itself.
 */
export function OrderEditForm({
  label,
  state,
  submit,
  onSubmit,
  onBack,
  onCancel,
  children,
}: {
  label: string;
  state: EditState;
  /** The main button's words; none while there is nothing to save yet. */
  submit: string | null;
  onSubmit: () => void;
  onBack?: () => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  const { phase, errors, answered, touched } = state;
  const form = useRef<HTMLFormElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  const hydrated = useHydrated();
  // Only once something is typed or picked: an untouched form must not hold a page whose session
  // is gone. A save that may be done leaves a warning as the form closes, which must stay.
  useOpenForm(touched || phase !== "editing", () => phase !== "editing");

  // As the form appears its first field takes the focus, unless it was left and is back; after
  // each answer the focus goes to what is to be done.
  const seen = useRef<number | null>(null);
  useEffect(() => {
    const first = seen.current === null;
    if (seen.current === answered) return;
    seen.current = answered;
    if (first && (touched || phase !== "editing")) return;
    if (phase === "unclear") {
      main.current?.focus();
      return;
    }
    const wrong = form.current?.querySelector<HTMLElement>("[aria-invalid=true]"); // token-exempt: selector, not a class
    const target = wrong ?? form.current?.querySelector<HTMLElement>("input");
    target?.focus({ preventScroll: true });
    (target?.closest("[data-slot=field]") ?? target)?.scrollIntoView({ block: "nearest" }); // token-exempt: selector, not a class
  }, [answered, phase, touched]);

  // The next step of the form replaces the field that had the focus.
  const step = useRef(submit);
  useEffect(() => {
    if (step.current === submit) return;
    step.current = submit;
    if (submit === null) form.current?.querySelector<HTMLElement>("input")?.focus();
    else main.current?.focus();
  }, [submit]);

  const saving = phase === "saving";
  /** It may be saved: from the unclear answer on, also while "Check again" runs. */
  const asking = phase === "unclear" || (saving && state.again);
  return (
    <form
      ref={form}
      aria-label={label}
      method="post"
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (submit === null) return;
        // The fields go inert while the save runs, so focus waits on the button.
        main.current?.focus();
        onSubmit();
      }}
      className="grid min-w-0 gap-4"
    >
      <div inert={phase !== "editing"} className="grid min-w-0 gap-4">
        {children}
      </div>
      <FormError>{errors.form}</FormError>
      <div className="flex flex-wrap items-center gap-2">
        {submit === null ? null : (
          <Button ref={main} type="submit" variant="primary" loading={saving} disabled={!hydrated}>
            {asking ? "Check again" : submit}
          </Button>
        )}
        {asking ? null : (
          <>
            {onBack ? (
              <Button disabled={saving} onClick={onBack}>
                Back
              </Button>
            ) : null}
            <Button disabled={saving} onClick={onCancel}>
              Cancel
            </Button>
          </>
        )}
      </div>
    </form>
  );
}
