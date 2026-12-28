import { z } from "zod";
import { roleKind, type Role } from "../policy/roles";
import { HOLD_REASON_LABELS, type HoldReason } from "./holds";
import type { ORDER_COMMANDS } from "./statuses";

/** Order notes (spec 0018): the list of types, written once, and the rules around them. */
export const ORDER_NOTE_TYPES = [
  "internal",
  "customer_issue",
  "ok_to_dispatch",
  "hold_reason",
  "cancellation_request",
  "cancellation",
  "channel_note",
] as const;
export type OrderNoteType = (typeof ORDER_NOTE_TYPES)[number];

/** The names people see, the same for staff and clients. */
export const ORDER_NOTE_TYPE_LABELS: Record<OrderNoteType, string> = {
  internal: "Internal",
  customer_issue: "Customer issue",
  ok_to_dispatch: "OK to dispatch",
  hold_reason: "Hold reason",
  cancellation_request: "Cancellation request",
  cancellation: "Cancellation",
  channel_note: "Note from the store",
};

// `channel_note` is what the order's store sent along (spec 0022 AC-17): written by the import.
/** Written only together with a hold or a cancel, never by hand, so each has its event. */
export const COMMAND_NOTE_TYPES = [
  "hold_reason",
  "cancellation_request",
  "cancellation",
] as const satisfies readonly OrderNoteType[];

/** Whose side wrote a note. Stored, so a later change of role does not rewrite it. */
export const NOTE_AUTHOR_KINDS = ["staff", "client", "system"] as const;
export type NoteAuthorKind = (typeof NOTE_AUTHOR_KINDS)[number];

export const NOTE_BODY_MAX = 2_000;

/**
 * One character a reader can see. Spaces, control characters, accents with nothing under them,
 * and marks and fillers that show nothing (zero width, joiners, direction marks, blank Braille
 * and Hangul) are not. Private use characters count: a font may show them.
 */
const VISIBLE = /[^\s\p{Cc}\p{Cf}\p{M}\p{Default_Ignorable_Code_Point}\u2800]/u;

/**
 * A note's text as it is stored: trimmed, a Windows line break as `\n`, and empty when nothing
 * in it can be seen. Beside real text such marks stay, because names and emoji are written with
 * them. Half of a character pair becomes the replacement character, as encryption would do it,
 * so a repeat still equals what was stored. May be empty: a command's note can have no text.
 */
export const noteTextSchema = z
  .string()
  .transform((text) =>
    text
      .replace(/\r\n/g, "\n")
      .replace(/\p{Surrogate}/gu, "\uFFFD")
      .trim(),
  )
  .transform((text) => (VISIBLE.test(text) ? text : ""))
  .pipe(
    z
      .string()
      .max(NOTE_BODY_MAX)
      .refine((text) => !text.includes("\u0000"), "Holds a character that cannot be stored"),
  );

/** The text of a note written by hand: the same, and never empty. */
export const noteBodySchema = noteTextSchema.pipe(z.string().min(1));

const CLIENT_NOTE_TYPES = [
  "customer_issue",
  "ok_to_dispatch",
] as const satisfies readonly OrderNoteType[];
const STAFF_NOTE_TYPES = ["internal", ...CLIENT_NOTE_TYPES] as const;

/**
 * The types a person of this role may pick by hand, the form's first choice first. Whether the
 * role may write notes at all is the permission table's answer (`orders.notes`).
 */
export const noteTypesFor = (role: Role): readonly OrderNoteType[] =>
  roleKind(role) === "client" ? CLIENT_NOTE_TYPES : STAFF_NOTE_TYPES;

/**
 * Whether the client will see a note, or null when what was asked is not allowed. Internal is
 * never visible; a cancellation request and a client's own note always are; anything else is
 * hidden unless the writer says so.
 */
export function resolveNoteVisibility(note: {
  type: OrderNoteType;
  authorKind: NoteAuthorKind;
  asked?: boolean | undefined;
}): boolean | null {
  const { type, authorKind, asked } = note;
  if (type === "internal") return asked === true ? null : false;
  if (type === "cancellation_request" || authorKind === "client") {
    return asked === false ? null : true;
  }
  return asked ?? false;
}

/** The type of the note a command writes, or null for a command that takes no note. */
export function noteTypeForCommand(command: {
  type: (typeof ORDER_COMMANDS)[number];
  reason?: HoldReason;
}): OrderNoteType | null {
  switch (command.type) {
    case "hold":
      return command.reason === "cancellation_requested" ? "cancellation_request" : "hold_reason";
    case "cancel":
      return "cancellation";
    case "release":
      return "ok_to_dispatch";
    default:
      return null;
  }
}

/** The line above a note's text. */
export const noteHeading = (type: OrderNoteType, holdReason: HoldReason | null): string =>
  type === "hold_reason" && holdReason !== null
    ? `${ORDER_NOTE_TYPE_LABELS.hold_reason}: ${HOLD_REASON_LABELS[holdReason]}`
    : ORDER_NOTE_TYPE_LABELS[type];
