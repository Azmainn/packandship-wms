"use client";

import type { Role } from "@pns/domain";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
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
import { api, messageOf } from "@/lib/api";
import { useHydrated } from "@/lib/hydrated";
import {
  audienceText,
  canShow,
  counterText,
  emptyNote,
  isClientRole,
  NOTE_MAY_EXIST,
  type NoteDraft,
  type NoteErrors,
  noteErrors,
  noteSchemaFor,
  type NoteType,
  noteTypeOptions,
  noteUnclearText,
  orderDetailKeys,
  orderUrl,
  readNote,
} from "@/lib/order-detail";
import { useUnsureNote } from "@/lib/order-detail-query";
import { orderKeys, saveUnclear } from "@/lib/orders";
import { useOpenForm } from "@/lib/use-open-form";

/**
 * Where the form stands. `unclear`: a save got no clear answer, so the note may exist. The
 * fields stay locked and the one thing to do is to ask again, with the same key and body.
 */
type Phase = "editing" | "saving" | "unclear";

/**
 * Adds a note to an order (spec 0018 AC-21), by the save rules of the New order form: one key
 * per note, sent with every try, and nothing is ever sent again by itself. A note can't be
 * changed or taken back, so the form says who will read it before it is saved.
 */
export function NoteForm({
  orderId,
  role,
  onSaving,
}: {
  orderId: string;
  role: Role;
  onSaving: (saving: boolean) => void;
}) {
  const unsureNote = useUnsureNote(orderId);
  // A note of this order with no clear answer comes back as it was, to be asked for again.
  const [left] = useState(unsureNote.read);
  const [draft, setDraft] = useState<NoteDraft>(() => left?.draft ?? emptyNote(role));
  const [errors, setErrors] = useState<NoteErrors>(() =>
    left ? { form: noteUnclearText(null) } : {},
  );
  const [phase, setPhase] = useState<Phase>(left ? "unclear" : "editing");
  /** The running save is a "Check again". */
  const [again, setAgain] = useState(false);
  const [key, setKey] = useState(() => left?.key ?? crypto.randomUUID());
  /** The body of the save whose outcome is not known; only this one is sent again. */
  const unsure = useRef(left?.body);
  /** True from the start of a save until a clear answer. */
  const unsettled = useRef(left !== null);
  const form = useRef<HTMLFormElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const showId = useId();
  const audienceId = useId();
  const client = isClientRole(role);
  // Only once something is typed: an empty form must not hold a page whose session is gone.
  useOpenForm(draft.text.trim() !== "" || phase !== "editing", () => unsettled.current);

  // The form goes with its drawer: Back, a link, another order. A note that may exist says so.
  const mounted = useRef(false);
  const inFlight = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // One still on its way tells its own outcome when it lands.
      if (unsettled.current && !inFlight.current) toast.error(NOTE_MAY_EXIST);
    };
  }, []);

  function change(next: Partial<NoteDraft>, field: keyof NoteErrors) {
    setDraft((before) => ({ ...before, ...next }));
    setErrors((before) => ({ ...before, [field]: undefined, form: undefined }));
  }

  function show(next: NoteErrors, nextPhase: Phase) {
    // Drawn at once, with the fields usable again, so the wrong one can take focus.
    flushSync(() => {
      setPhase(nextPhase);
      setErrors(next);
    });
    if (nextPhase === "unclear") submit.current?.focus();
    else form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus(); // token-exempt: selector, not a class
  }

  async function save() {
    if (phase === "saving") return;
    const repeat = phase === "unclear";
    let body = unsure.current;
    if (!repeat || !body) {
      const read = readNote(draft, role);
      if (!read.ok) {
        show(read.errors, "editing");
        return;
      }
      body = read.body;
    }
    // The fields go inert while the save runs, so focus waits on the button.
    submit.current?.focus();
    setAgain(repeat);
    setPhase("saving");
    setErrors({});
    unsettled.current = true;
    inFlight.current = true;
    // From here on, not from a missing answer: Back may take this form away while it runs.
    unsureNote.open({ key, body, draft });
    onSaving(true);
    const readAgain = () => {
      void queryClient.invalidateQueries({ queryKey: orderDetailKeys.notes(orderId) });
      void queryClient.invalidateQueries({ queryKey: orderKeys.lists });
    };
    try {
      await api(`${orderUrl(orderId)}/notes`, {
        method: "POST",
        body,
        idempotencyKey: key,
        schema: noteSchemaFor(role),
      });
    } catch (error) {
      const unclear = saveUnclear(error, repeat);
      unsure.current = unclear ? body : undefined;
      unsettled.current = unclear;
      if (!unclear) unsureNote.settled(key);
      if (unclear) readAgain();
      if (!mounted.current) {
        toast.error(unclear ? NOTE_MAY_EXIST : `Note not saved. ${messageOf(error)}`);
      } else if (unclear) {
        show({ form: noteUnclearText(error) }, "unclear");
      } else {
        // Nothing was saved under this key, or another note was: the next try is a new one.
        setKey(crypto.randomUUID());
        show(noteErrors(error), "editing");
      }
      return;
    } finally {
      inFlight.current = false;
      onSaving(false);
    }
    unsettled.current = false;
    unsure.current = undefined;
    unsureNote.settled(key);
    // A list still on its way may be from before this save: its answer is dropped.
    await Promise.all([
      queryClient.cancelQueries({ queryKey: orderDetailKeys.notes(orderId) }),
      queryClient.cancelQueries({ queryKey: orderKeys.lists }),
    ]);
    readAgain();
    toast.success("Note added");
    if (!mounted.current) return;
    // The next note starts over: its own key, and hidden from the client.
    setDraft(emptyNote(role));
    setKey(crypto.randomUUID());
    setPhase("editing");
  }

  const saving = phase === "saving";
  /** The note may exist: from the unclear answer on, also while "Check again" runs. */
  const asking = phase === "unclear" || (saving && again);
  const counter = counterText(draft.text);
  return (
    <form
      ref={form}
      aria-label="Add a note"
      method="post"
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void save();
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
                change({ type, ...(canShow(type) ? {} : { show: false }) }, "type");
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
              value={draft.text}
              onChange={(e) => change({ text: e.target.value }, "body")}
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
                onCheckedChange={(on) => change({ show: on === true }, "visibleToClient")}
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
