"use client";

import type { Role } from "@pns/domain";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import { toast } from "sonner";
import { api, messageOf } from "./api";
import {
  emptyNote,
  NOTE_EXISTS,
  NOTE_MAY_EXIST,
  noteAnswer,
  type NoteDraft,
  type NoteErrors,
  noteErrors,
  noteSchemaFor,
  noteUnclearText,
  orderDetailKeys,
  orderUrl,
  readNote,
} from "./order-detail";
import { orderKeys } from "./orders";

/**
 * The open note form of one order. `unclear`: a save got no clear answer, so the note may
 * exist. The fields stay locked and the one thing to do is to ask again, with the same key and
 * body.
 */
export interface NoteState {
  draft: NoteDraft;
  /** One per note, from its first letter to its clear answer: a repeat is never a second note. */
  key: string;
  phase: "editing" | "saving" | "unclear";
  /** The running save is a "Check again". */
  again: boolean;
  /** What was sent, while its outcome is not known. Only this is sent again. */
  body: object | null;
  errors: NoteErrors;
  /** Goes up with every answer and refusal, so the form knows to move the focus. */
  answered: number;
}

const stateKey = (orderId: string) => ["order-note", orderId] as const;
const readState = (queryClient: QueryClient, orderId: string): NoteState | null =>
  queryClient.getQueryData<NoteState | null>(stateKey(orderId)) ?? null;
/** True while a note of this order is on its way. */
export const isSavingNote = (queryClient: QueryClient, orderId: string): boolean =>
  readState(queryClient, orderId)?.phase === "saving";

/**
 * A note is written once and for good, so the form lives with its order and not with the
 * drawer: closing, Back or another order takes nothing of it away. Opened again it is as it
 * was, also while its save runs and when the answer came meanwhile. It goes when the note is
 * saved, when the person empties it, and with the user's cache at sign out.
 *
 * Kept in the page's memory only, never in the browser's storage: it can hold customer details.
 */
export function useNoteState(orderId: string, role: Role) {
  const queryClient = useQueryClient();
  // Never asked from a server: the query is only the place, and tells every reader.
  const { data: state } = useQuery<NoteState | null>({
    queryKey: stateKey(orderId),
    queryFn: () => null,
    initialData: null,
    enabled: false,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const read = useCallback(() => readState(queryClient, orderId), [queryClient, orderId]);
  const write = useCallback(
    (next: NoteState | null) => void queryClient.setQueryData(stateKey(orderId), next),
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
      if (now?.phase === "editing" && now.draft.text.trim() === "") write(null);
      if (now?.phase === "unclear") toast.error(NOTE_MAY_EXIST);
    },
    [read, write],
  );

  const open = () =>
    write({
      draft: emptyNote(role),
      key: crypto.randomUUID(),
      phase: "editing",
      again: false,
      body: null,
      errors: {},
      answered: 0,
    });

  function change(next: Partial<NoteDraft>, field: keyof NoteErrors) {
    const now = read();
    if (now?.phase !== "editing") return;
    write({
      ...now,
      draft: { ...now.draft, ...next },
      errors: { ...now.errors, [field]: undefined, form: undefined },
    });
  }

  /**
   * `done` runs when no form is needed any more. False says that the screen it was called from
   * is gone, so what it would have said is said in a toast.
   */
  async function save(done: (result: "saved" | "exists") => boolean) {
    const start = read();
    if (!start || start.phase === "saving") return;
    const again = start.phase === "unclear";
    let { body } = start;
    if (!again || !body) {
      const parsed = readNote(start.draft, role);
      if (!parsed.ok) {
        write({ ...start, errors: parsed.errors, answered: start.answered + 1 });
        return;
      }
      body = parsed.body;
    }
    // From here on the note may exist, whatever becomes of this screen.
    const sent = { ...start, body, again, phase: "saving" as const, errors: {} };
    write(sent);
    let failure: unknown;
    try {
      await api(`${orderUrl(orderId)}/notes`, {
        method: "POST",
        body,
        idempotencyKey: start.key,
        schema: noteSchemaFor(role),
      });
    } catch (error) {
      failure = error;
    }
    const answer = failure === undefined ? "saved" : noteAnswer(failure, again);
    if (answer === "refused") {
      write({
        ...sent,
        phase: "editing",
        again: false,
        body: null,
        errors: noteErrors(failure),
        answered: start.answered + 1,
      });
      if (!onScreen()) {
        const why = messageOf(failure).replace(/\.?$/, ".");
        toast.error(`Note not saved. ${why} What you wrote is kept in the order.`);
      }
      return;
    }
    if (answer === "unclear") {
      write({
        ...sent,
        phase: "unclear",
        errors: { form: noteUnclearText(failure) },
        answered: start.answered + 1,
      });
      if (!onScreen()) toast.error(NOTE_MAY_EXIST);
    }
    // A read still on its way may be from before this save: its answer is dropped.
    const changed = [
      orderDetailKeys.notes(orderId),
      orderDetailKeys.detail(orderId),
      orderDetailKeys.history(orderId),
      orderKeys.lists,
    ];
    await Promise.all(changed.map((queryKey) => queryClient.cancelQueries({ queryKey })));
    for (const queryKey of changed) void queryClient.invalidateQueries({ queryKey });
    if (answer === "unclear") return;
    write(null);
    const told = done(answer);
    if (answer === "saved") toast.success("Note added");
    else if (!told) toast.error(NOTE_EXISTS);
  }

  return { state, open, change, save };
}
