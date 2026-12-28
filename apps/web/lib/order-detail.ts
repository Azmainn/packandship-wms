import {
  ADDRESS_PROBLEM_LABELS,
  HOLD_REASON_LABELS,
  NOTE_BODY_MAX,
  noteHeading,
  noteTypesFor,
  ORDER_NOTE_TYPE_LABELS,
  ORDER_SOURCE_LABELS,
  READINESS_BLOCKER_LABELS,
  roleKind,
  STOCK_STATE_LABELS,
} from "@pns/domain/browser";
import type { Role } from "@pns/domain";
import {
  noteCreateInputSchema,
  type OrderActor,
  type OrderDetail,
  orderDetailSchema,
  orderHistoryPageSchema,
  type OrderListItem,
  orderNoteClientSchema,
  type OrderNotesPage,
  orderNotesClientPageSchema,
  orderNoteSchema,
  orderNotesPageSchema,
} from "@pns/shared/orders";
import { z } from "zod";
import { ApiFailure, messageOf } from "./api";
import { outcomeUnknown } from "./skus";
import { STORE_CHANNEL_LABELS } from "./status";

/**
 * The order drawer's pure parts (spec 0018): its URLs and query keys, what each section says,
 * and the note form's values, errors and texts. The shapes are the API's own Zod schemas.
 */
export { type OrderDetail, orderDetailSchema, orderHistoryPageSchema };

/** Under `["orders", …]`, but not under the lists: a note reads the lists again by their key. */
export const orderDetailKeys = {
  detail: (id: string) => ["orders", "detail", id] as const,
  notes: (id: string) => ["orders", "notes", id] as const,
  history: (id: string) => ["orders", "history", id] as const,
};

/** How many the drawer reads at a time; "Show more" reads the next. */
const PAGE = { notes: 20, history: 10 } as const;
export const orderUrl = (id: string): string => `/api/v1/orders/${id}`;
export function orderPartUrl(
  id: string,
  part: keyof typeof PAGE,
  cursor: string | null = null,
): string {
  const query = new URLSearchParams({ limit: String(PAGE[part]), ...(cursor ? { cursor } : {}) });
  return `${orderUrl(id)}/${part}?${query.toString()}`;
}

export const isClientRole = (role: Role): boolean => roleKind(role) === "client";
export type OrderNoteItem = OrderNotesPage["items"][number];
/** A client's notes come in a shape of their own, with no word about visibility. */
export const notesSchemaFor = (role: Role): z.ZodType<OrderNotesPage> =>
  isClientRole(role) ? orderNotesClientPageSchema : orderNotesPageSchema;
export const noteSchemaFor = (role: Role): z.ZodType<OrderNoteItem> =>
  isClientRole(role) ? orderNoteClientSchema : orderNoteSchema;

/**
 * Who did something, as the reader sees it. Staff read "(client)" behind a client's name; a
 * client reads the names as they come, staff already under the organization's.
 */
export function actorText({ kind, name }: OrderActor, reader: Role): string {
  if (kind === "system" || !name) return "Automatic";
  return kind === "client" && !isClientRole(reader) ? `${name} (client)` : name;
}

/** The line under the status: why the order waits (AC-20). Null when it waits for nothing. */
export function waitText({
  status,
  hold,
  blockers,
}: Pick<OrderDetail, "status" | "hold" | "blockers">): string | null {
  if (status === "ON_HOLD") return hold ? `On hold: ${HOLD_REASON_LABELS[hold.reason]}` : null;
  if (status !== "NEW" && status !== "AWAITING_STOCK") return null;
  const labels = blockers.map((b) => READINESS_BLOCKER_LABELS[b]);
  return labels.length === 0 ? null : `Can't ship yet: ${labels.join(", ")}`;
}

/** Only the stock check is left, and it has not been answered yet (spec 0021 AC-25). */
export const awaitsStockAnswer = ({
  status,
  blockers,
}: Pick<OrderDetail, "status" | "blockers">): boolean =>
  status === "NEW" && blockers.length === 1 && blockers[0] === "stock_pending";

/** The address as it is written on a parcel, a line each; empty when there is nothing of it. */
export function shipToLines(shipTo: OrderDetail["shipTo"]): string[] {
  const { name, company, address1, address2, city, region, postalCode, country } = shipTo;
  const state = [region, postalCode].filter(Boolean).join(" ");
  const lines = [name, company, address1, address2, [city, state].filter(Boolean).join(", ")];
  const shown = lines.filter((line): line is string => Boolean(line));
  // An order ships inside the US, so only another country is worth a line.
  return shown.length > 0 && country !== "US" ? [...shown, country] : shown;
}
export const problemTexts = (order: Pick<OrderDetail, "addressProblems">): string[] =>
  order.addressProblems.map((p) => ADDRESS_PROBLEM_LABELS[p]);

export const sourceText = (order: Pick<OrderDetail, "source">): string =>
  ORDER_SOURCE_LABELS[order.source];
/** The channel beside a store's name, unless the name says it already. */
export function channelText({ name, channel }: OrderDetail["store"]): string | null {
  const label = STORE_CHANNEL_LABELS[channel];
  return name === label ? null : label;
}
/** The stock of a shipping only client is not tracked, whatever the order's state says. */
export const stockText = (order: Pick<OrderDetail, "shippingOnly" | "stockState">): string =>
  order.shippingOnly ? "Not tracked (shipping only)" : STOCK_STATE_LABELS[order.stockState];

type Line = OrderDetail["lines"][number];
/** While it can still get its stock. */
const WAITS_FOR_STOCK: readonly OrderDetail["status"][] = ["NEW", "AWAITING_STOCK", "ON_HOLD"];
/**
 * The tag on a line of Items (spec 0021 AC-24): what it holds, or that its product is short.
 * None for a line whose product is there: the order then waits for something else.
 */
export function lineStockText(
  { stock }: Pick<Line, "stock">,
  status: OrderDetail["status"],
): string | null {
  if (!stock) return null;
  const { reserved, needed, available } = stock;
  if (reserved > 0) return "Reserved";
  if (!WAITS_FOR_STOCK.includes(status) || available >= needed) return null;
  return `Needs ${needed.toLocaleString("en-US")}, ${available.toLocaleString("en-US")} available`;
}

/** The latest note under an order's number on the list (AC-22). */
export function latestNoteText(note: OrderListItem["latestNote"]): string | null {
  if (!note) return null;
  const heading = noteHeading(note.type, note.holdReason);
  return note.text ? `${heading} · ${note.text}` : heading;
}

// The note form.

export type NoteType = ReturnType<typeof noteTypesFor>[number];
export interface NoteDraft {
  type: NoteType;
  text: string;
  /** What staff ticked; a client is never asked. */
  show: boolean;
}
export const noteTypeOptions = (role: Role) =>
  noteTypesFor(role).map((value) => ({ value, label: ORDER_NOTE_TYPE_LABELS[value] }));
/** A new form: the role's first type, and hidden from the client. */
export const emptyNote = (role: Role): NoteDraft => ({
  type: noteTypesFor(role)[0]!,
  text: "",
  show: false,
});

/** An Internal note is never shown, so its box is off and can't be ticked. */
export const canShow = (type: NoteType): boolean => type !== "internal";

/** Who will read the note, said before it is saved, because it can't be taken back. */
export function audienceText(draft: Pick<NoteDraft, "type" | "show">, role: Role): string {
  if (isClientRole(role)) return "The warehouse team and everyone on your account will see this.";
  return staffAudience(draft.show && canShow(draft.type));
}
/** The same for staff, once it is known whether the client reads it. */
export const staffAudience = (shown: boolean): string =>
  shown
    ? "The client will see this, and it can't be taken back."
    : "Only our team will see this. The client won't.";

const COUNTER_FROM = 1_800;
/** Shown once the end is near; past it, by how much. */
export function counterText(text: string, max = NOTE_BODY_MAX): string | null {
  const { length } = text.trim();
  if (length < COUNTER_FROM) return null;
  return `${length.toLocaleString("en-US")} of ${max.toLocaleString("en-US")} characters`;
}

export type NoteErrors = {
  [field in "type" | "body" | "visibleToClient" | "form"]?: string | undefined;
};
const NOTE_ERRORS = {
  type: "Choose another type.",
  body: `Write a note of up to ${NOTE_BODY_MAX.toLocaleString("en-US")} characters.`,
  visibleToClient: "This type of note can't be shared like that.",
} as const;
const errorsAt = (paths: readonly string[]): NoteErrors =>
  Object.fromEntries(
    paths.flatMap((path) =>
      Object.hasOwn(NOTE_ERRORS, path)
        ? [[path, NOTE_ERRORS[path as keyof typeof NOTE_ERRORS]]]
        : [],
    ),
  );

/** The form read with the API's own rules before the call. */
export function readNote(draft: NoteDraft, role: Role) {
  const parsed = noteCreateInputSchema.safeParse({
    type: draft.type,
    body: draft.text,
    // A client's note is always visible, so nothing is sent for it.
    ...(isClientRole(role) ? {} : { visibleToClient: draft.show && canShow(draft.type) }),
  });
  return parsed.success
    ? { ok: true as const, body: parsed.data }
    : { ok: false as const, errors: errorsAt(parsed.error.issues.map((i) => i.path.join("."))) };
}

const issuesSchema = z.object({ issues: z.array(z.object({ path: z.string() })) });
/** A refused note under the field it names; anything else is on the form. */
export function noteErrors(error: unknown): NoteErrors {
  if (error instanceof ApiFailure && error.code === "NOTE_TYPE_NOT_ALLOWED") {
    return { type: messageOf(error) };
  }
  if (error instanceof ApiFailure && error.code === "VALIDATION_FAILED") {
    const parsed = issuesSchema.safeParse(error.details);
    const errors = errorsAt(parsed.success ? parsed.data.issues.map((i) => i.path) : []);
    if (Object.keys(errors).length > 0) return errors;
  }
  return { form: messageOf(error) };
}

const NOTE_MAY_NOT_BE_SAVED = "The note may not be saved.";
/**
 * What an answer to a failed save means (AC-21). A key that is taken says that a note is stored
 * under it, one this person can't read: another person's, after signing in in another tab, or
 * one that can't be decrypted. After an unclear try no other refusal tells what became of that
 * try: the server looks at the person, the type and the text before it looks for the key.
 */
export function noteAnswer(error: unknown, again: boolean): "exists" | "unclear" | "refused" {
  if (error instanceof ApiFailure && error.code === "NOTE_REQUEST_KEY_CONFLICT") return "exists";
  return again || outcomeUnknown(error) ? "unclear" : "refused";
}
/** Said in place of the form, so the same words are not one press away from a second note. */
export const NOTE_EXISTS =
  "This note was already saved. Check the notes below before adding it again.";

/** The toast once the form is gone. Opening the order brings the note back, to ask again. */
export const NOTE_MAY_EXIST = `${NOTE_MAY_NOT_BE_SAVED} Open the order again and choose Check again.`;
/** What the form says while the outcome is not known. */
export function noteUnclearText(error: unknown): string {
  // Refused before the server looks for the key, so no try will ever tell: do not keep asking.
  if (error instanceof ApiFailure && [403, 404, 422].includes(error.status)) {
    return `${NOTE_MAY_NOT_BE_SAVED} Check again can't tell right now. Reload the page and look at the notes before you add it again.`;
  }
  const next = "Check again asks once more and never adds it twice.";
  return error instanceof ApiFailure && error.status === 401
    ? `${NOTE_MAY_NOT_BE_SAVED} Your session has ended: sign in again in a new tab first. ${next}`
    : `${NOTE_MAY_NOT_BE_SAVED} ${next}`;
}
