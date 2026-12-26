"use client";

import type { Role } from "@pns/domain";
import { type FormEvent, useEffect, useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { useHydrated } from "@/lib/hydrated";
import type { NoteState } from "@/lib/note-state";
import {
  audienceText,
  canShow,
  counterText,
  isClientRole,
  type NoteDraft,
  type NoteErrors,
  type NoteType,
  noteTypeOptions,
} from "@/lib/order-detail";
import { useOpenForm } from "@/lib/use-open-form";

/**
 * Adds a note to an order (spec 0018 AC-21), by the save rules of the New order form: one key
 * per note, sent with every try, and nothing is ever sent again by itself. A note can't be
 * changed or taken back, so the form says who will read it before it is saved. What is typed is
 * kept with the order (`useNoteState`), so the form may go away at any time.
 */
export function NoteForm({
  role,
  state,
  focus,
  onChange,
  onSave,
}: {
  role: Role;
  state: NoteState;
  /** Takes the focus as it appears. */
  focus: boolean;
  onChange: (next: Partial<NoteDraft>, field: keyof NoteErrors) => void;
  onSave: () => void;
}) {
  const { draft, errors, phase, answered } = state;
  const form = useRef<HTMLFormElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const hydrated = useHydrated();
  const showId = useId();
  const audienceId = useId();
  const client = isClientRole(role);
  // Only once something is typed: an empty form must not hold a page whose session is gone. A
  // note that may exist leaves a warning as the form closes, which must stay on screen.
  useOpenForm(draft.text.trim() !== "" || phase !== "editing", () => phase !== "editing");

  useEffect(() => {
    if (focus) text.current?.focus();
  }, [focus]);
  // After each answer the focus goes to what is to be done; not as the form appears.
  const seen = useRef(answered);
  useEffect(() => {
    if (seen.current === answered) return;
    seen.current = answered;
    if (phase === "unclear") submit.current?.focus();
    else form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus(); // token-exempt: selector, not a class
  }, [answered, phase]);

  const saving = phase === "saving";
  /** The note may exist: from the unclear answer on, also while "Check again" runs. */
  const asking = phase === "unclear" || (saving && state.again);
  const counter = counterText(draft.text);
  return (
    <form
      ref={form}
      aria-label="Add a note"
      method="post"
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        // The fields go inert while the save runs, so focus waits on the button.
        submit.current?.focus();
        onSave();
      }}
      // The box and the select each hold a hidden input placed by its nearest positioned parent:
      // without one here that is the drawer itself, which could then scroll its title away.
      className="relative grid gap-4 border-b border-border pb-6"
    >
      {/* Inert while a save runs or its outcome is not known: a change would not be part of it. */}
      <div inert={phase !== "editing"} className="grid gap-4">
        <Field label="Type" error={errors.type}>
          {(control) => (
            <Select
              value={draft.type}
              onValueChange={(value) => {
                const type = value as NoteType;
                // Off with Internal, and it stays off after it: showing is always a choice.
                onChange({ type, ...(canShow(type) ? {} : { show: false }) }, "type");
              }}
            >
              <SelectTrigger {...control}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {noteTypeOptions(role).map(({ value, label }) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
        <Field
          label="Note"
          hint={
            <>
              Notes can&apos;t be edited or deleted. Keep card numbers and passwords out.
              {counter ? <span className="block tabular-nums">{counter}</span> : null}
            </>
          }
          error={errors.body}
        >
          {(control) => (
            <Textarea
              {...control}
              ref={text}
              value={draft.text}
              onChange={(e) => onChange({ text: e.target.value }, "body")}
            />
          )}
        </Field>
        <div className="grid gap-1">
          {client ? null : (
            <div className="flex items-center gap-2">
              <Checkbox
                id={showId}
                checked={draft.show}
                disabled={!canShow(draft.type)}
                aria-describedby={audienceId}
                {...(errors.visibleToClient ? { "aria-invalid": true } : {})}
                onCheckedChange={(on) => onChange({ show: on === true }, "visibleToClient")}
              />
              <Label htmlFor={showId}>Show to client</Label>
            </div>
          )}
          <p id={audienceId} role="status" className="text-sm">
            {audienceText(draft, role)}
          </p>
          {errors.visibleToClient ? (
            <p className="text-xs text-destructive-text">{errors.visibleToClient}</p>
          ) : null}
        </div>
      </div>
      <FormError>{errors.form}</FormError>
      <Button
        ref={submit}
        type="submit"
        className="justify-self-start"
        loading={saving}
        disabled={!hydrated}
      >
        {asking ? "Check again" : "Add note"}
      </Button>
    </form>
  );
}
