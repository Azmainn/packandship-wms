import {
  HOLD_REASON_LABELS,
  isDirectOrderSource,
  NOTE_BODY_MAX,
  ORDER_STATUS_LABELS,
  READINESS_BLOCKER_LABELS,
} from "@pns/domain/browser";
import type { Me } from "@pns/shared";
import {
  cancellationDeclineInputSchema,
  cancellationRequestInputSchema,
  DECLINE_REASON_MAX,
  type OrderBulkResult,
  type OrderBulkResultCode,
  orderCancelInputSchema,
  orderHoldInputSchema,
  orderReleaseInputSchema,
  type PICKED_HOLD_REASONS,
} from "@pns/shared/order-actions";
import { z } from "zod";
import { ApiFailure, meCan, messageOf } from "./api";
import { awaitsStockAnswer, type OrderDetail, orderUrl } from "./order-detail";
import { CHANGED_BY_OTHER } from "./order-edit";
import { plural, saveUnclear } from "./orders";

/**
 * Hold, release, cancel, and a client's cancellation request with its answer (spec 0023): which
 * buttons an order has, what each dialog says and sends, and what an answer means. Pure. The
 * server decides again.
 */

export type OrderAction = "hold" | "release" | "cancel" | "request" | "confirm" | "decline";
type Who = Pick<Me, "permissions">;
type Held = Pick<OrderDetail, "status" | "hold">;

/** The client asked to cancel, and staff have not answered yet. */
const requestIsOpen = ({ status, hold }: Held): boolean =>
  status === "ON_HOLD" && hold?.reason === "cancellation_requested";

/** The statuses a hold works from. */
const HOLDABLE: readonly OrderDetail["status"][] = ["NEW", "AWAITING_STOCK", "READY_TO_SHIP"];

/** The buttons of the drawer's footer, the main one last (AC-12). */
export function orderActionsFor(order: Held, me: Who): readonly OrderAction[] {
  const answers = meCan(me, "orders.cancel");
  // Only a confirm or a decline ends a request, so nothing else is offered.
  if (requestIsOpen(order)) return answers ? ["decline", "confirm"] : [];
  const holdable = HOLDABLE.includes(order.status);
  const held = order.status === "ON_HOLD";
  if (!holdable && !held) return [];
  return [
    ...(answers ? (["cancel"] as const) : []),
    ...(holdable && meCan(me, "orders.hold") ? (["hold"] as const) : []),
    ...(held && meCan(me, "orders.release") ? (["release"] as const) : []),
    ...(meCan(me, "orders.request_cancel") ? (["request"] as const) : []),
  ];
}

export const ACTION_LABELS: Record<OrderAction, string> = {
  hold: "Hold",
  release: "Release",
  cancel: "Cancel order",
  request: "Request cancellation",
  confirm: "Confirm cancellation",
  decline: "Decline",
};
/** The one main button of a footer: what ends the hold. */
export const isMainAction = (action: OrderAction): boolean =>
  action === "release" || action === "confirm";

const NEXT = "Its checks decide where it goes next: Ready to ship, Awaiting stock or New.";
const FINAL = "This is final: a cancelled order can't be opened again.";
const NOT_IN_STORE = "This does not cancel the order in the store.";

/** What a dialog says before anything is sent. */
export interface ActionText {
  title: string;
  /** A sentence or two each. */
  description: readonly string[];
  /** The field for words, and what is under it. */
  words: { label: string; hint?: string };
  /** On the button that sends. */
  submit: string;
  /** On the button that closes, which must not read as the action itself. */
  dismiss: string;
}

export function actionText(
  action: OrderAction,
  order: Pick<OrderDetail, "number" | "source" | "hold">,
): ActionText {
  const { number, hold } = order;
  const inStore = isDirectOrderSource(order.source) ? [] : [NOT_IN_STORE];
  switch (action) {
    case "hold":
      return {
        title: `Hold order ${number}`,
        description: ["It can't ship until someone releases it. It keeps its reserved stock."],
        words: { label: "Note" },
        submit: "Hold order",
        dismiss: "Cancel",
      };
    case "release":
      return {
        title: `Release order ${number}`,
        description: [...(hold ? [`On hold: ${HOLD_REASON_LABELS[hold.reason]}.`] : []), NEXT],
        words: { label: "OK to dispatch note (optional)" },
        submit: "Release order",
        dismiss: "Cancel",
      };
    case "cancel":
      return {
        title: `Cancel order ${number}`,
        description: [FINAL, ...inStore],
        words: { label: "Reason" },
        submit: "Cancel order",
        dismiss: "Go back",
      };
    case "confirm":
      return {
        title: `Confirm the cancellation of ${number}`,
        description: ["The client asked to cancel this order.", FINAL, ...inStore],
        words: {
          label: "Reason (optional)",
          hint: "Left empty, the client's own words are the reason.",
        },
        submit: "Confirm cancellation",
        dismiss: "Go back",
      };
    case "decline":
      return {
        title: `Decline the cancellation of ${number}`,
        description: hold?.replaced
          ? [
              `The order stays on hold. The hold from before the request comes back: ${HOLD_REASON_LABELS[hold.replaced]}.`,
            ]
          : [`The order is released. ${NEXT}`],
        words: { label: "Reason", hint: "The client will read this. It can't be taken back." },
        submit: "Decline request",
        dismiss: "Go back",
      };
    case "request":
      return {
        title: `Ask to cancel order ${number}`,
        description: [
          "The order goes on hold now. The warehouse team then confirms or declines your request.",
        ],
        words: {
          label: "Message",
          hint: "The warehouse team and everyone on your account will see this.",
        },
        submit: "Send request",
        dismiss: "Go back",
      };
  }
}

/** The actions that ask who may read the words. A client's and a decline's are always shared. */
export const asksToShow = (action: OrderAction): boolean =>
  action !== "request" && action !== "decline";

/** The most characters of an action's words. */
export const wordsMax = (action: OrderAction): number =>
  action === "decline" ? DECLINE_REASON_MAX : NOTE_BODY_MAX;

export interface ActionDraft {
  /** Of a hold only; empty until it is chosen. */
  reason: (typeof PICKED_HOLD_REASONS)[number] | "";
  words: string;
  show: boolean;
}
export const EMPTY_ACTION: ActionDraft = { reason: "", words: "", show: false };
export type ActionErrors = { [field in "reason" | "words" | "form"]?: string | undefined };

const NEEDS_WORDS: Record<OrderAction, string> = {
  hold: "Say what the reason is.",
  release: "",
  cancel: "Say why the order is cancelled.",
  confirm: "Type a reason: the client's words can't be read.",
  decline: "Say why the request is declined.",
  request: "Say why the order should be cancelled.",
};

/** The API's name of the field that holds the words. */
const WORDS_FIELD: Record<OrderAction, "note" | "reason" | "message"> = {
  hold: "note",
  release: "note",
  cancel: "reason",
  confirm: "reason",
  decline: "reason",
  request: "message",
};

type Reading<T> = { ok: true; body: T } | { ok: false; errors: ActionErrors };

/** What is wrong with the fields these paths name. */
function fieldErrors(action: OrderAction, paths: readonly string[], blank: boolean): ActionErrors {
  const errors: ActionErrors = {};
  if (action === "hold" && paths.includes("reason")) errors.reason = "Choose a reason.";
  if (paths.includes(WORDS_FIELD[action])) {
    errors.words = blank
      ? NEEDS_WORDS[action]
      : `Write up to ${wordsMax(action).toLocaleString("en-US")} characters.`;
  }
  return errors;
}

function read<T extends object>(
  action: OrderAction,
  { words }: ActionDraft,
  parsed: z.ZodSafeParseResult<T>,
  /** The words are needed, and there are none anyone could see. */
  missing: (body: T) => boolean = () => false,
): Reading<T> {
  if (!parsed.success) {
    const paths = parsed.error.issues.map(({ path }) => path.join("."));
    return { ok: false, errors: fieldErrors(action, paths, words.trim() === "") };
  }
  if (missing(parsed.data)) return { ok: false, errors: { words: NEEDS_WORDS[action] } };
  return { ok: true, body: parsed.data };
}

/** The hold's own fields, of one order and of many (AC-2, AC-10). */
const readHold = (draft: ActionDraft) =>
  read(
    "hold",
    draft,
    orderHoldInputSchema.safeParse({
      reason: draft.reason,
      note: draft.words,
      showToClient: draft.show,
    }),
    ({ reason, note }) => reason === "other" && note === undefined,
  );

/** The dialog read with the API's own rules before the call. A hold needs no version. */
export function readAction(
  action: OrderAction,
  draft: ActionDraft,
  expectedVersion: number,
): Reading<object> {
  const { words, show } = draft;
  switch (action) {
    case "hold":
      return readHold(draft);
    case "release": {
      const reading = read(
        action,
        draft,
        orderReleaseInputSchema.safeParse({ expectedVersion, note: words, showToClient: show }),
      );
      // Without a note there is nothing to show.
      return reading.ok && reading.body.note === undefined
        ? { ok: true, body: { expectedVersion } }
        : reading;
    }
    case "cancel":
    case "confirm":
      return read(
        action,
        draft,
        orderCancelInputSchema.safeParse({ expectedVersion, reason: words, showToClient: show }),
        // On a request the client's own words are the reason (AC-6).
        ({ reason }) => action === "cancel" && reason === undefined,
      );
    case "decline":
      return read(
        action,
        draft,
        cancellationDeclineInputSchema.safeParse({ expectedVersion, reason: words }),
      );
    case "request":
      return read(action, draft, cancellationRequestInputSchema.safeParse({ message: words }));
  }
}

const PATHS: Record<OrderAction, string> = {
  hold: "hold",
  release: "release",
  cancel: "cancel",
  confirm: "cancel",
  request: "cancellation-request",
  decline: "cancellation-request/decline",
};
export const actionUrl = (orderId: string, action: OrderAction): string =>
  `${orderUrl(orderId)}/${PATHS[action]}`;

/** Of a release or a cancel that met an open request (Ayaz, 28 Dec 2026). */
export const ANSWER_THE_REQUEST =
  "The client asked to cancel this order. Confirm or decline the request first.";
/** The order moved on, and the action still fits: the person looks and decides again (AC-3). */
export const LOOK_AGAIN = "This order changed since you opened it. Check it and try again.";

/** What a failed send means. `moved`: only the order as it is now tells what is left. */
export type ActionFailure =
  { kind: "unclear" | "moved" } | { kind: "refused"; errors: ActionErrors };

const issuesSchema = z.object({ issues: z.array(z.object({ path: z.string() })) });

export function actionFailure(action: OrderAction, error: unknown, again: boolean): ActionFailure {
  if (saveUnclear(error, again)) return { kind: "unclear" };
  if (error instanceof ApiFailure) {
    if (error.status === 409) return { kind: "moved" };
    if (error.code === "NOTE_REQUIRED" || error.code === "REASON_REQUIRED") {
      return { kind: "refused", errors: { words: NEEDS_WORDS[action] } };
    }
    if (error.code === "VALIDATION_FAILED") {
      const parsed = issuesSchema.safeParse(error.details);
      const paths = parsed.success ? parsed.data.issues.map(({ path }) => path) : [];
      const errors = fieldErrors(action, paths, false);
      if (Object.keys(errors).length > 0) return { kind: "refused", errors };
    }
  }
  return { kind: "refused", errors: { form: messageOf(error) } };
}

/**
 * What is left of an action once the order has moved on. `stay`: it still fits, so the dialog
 * shows the order as it is now and asks again. Else it closes, with these words in a toast.
 */
export function afterMoved(
  action: OrderAction,
  /** Null when it could not be read. */
  now: Held | null,
  me: Who,
): { stay: boolean; text: string } {
  if (now === null || orderActionsFor(now, me).includes(action)) {
    return { stay: true, text: LOOK_AGAIN };
  }
  if (requestIsOpen(now)) {
    if (action === "release" || action === "cancel") {
      return { stay: false, text: ANSWER_THE_REQUEST };
    }
    if (action === "request") {
      return { stay: false, text: "A cancellation was already requested for this order." };
    }
  }
  return { stay: false, text: CHANGED_BY_OTHER };
}

const MAY_NOT = "It is not known whether this went through.";
/** Said in the dialog while the outcome is not known. */
export function actionUnclearText(error: unknown): string {
  const next = "Check again asks once more and never does it twice.";
  return error instanceof ApiFailure && error.status === 401
    ? `${MAY_NOT} Your session has ended: sign in again in a new tab first. ${next}`
    : `${MAY_NOT} ${next}`;
}
/** The toast once the dialog is gone. A second try can do no harm: the server knows the order. */
export const ACTION_MAY_BE_DONE = `${MAY_NOT} Look at the order before you try again.`;

/** Where a released order went, in words that stay true for a repeat that is answered late. */
function whereItIs(order: Pick<OrderDetail, "status" | "hold" | "blockers">): string {
  const { status, hold, blockers } = order;
  if (status === "READY_TO_SHIP") return "It is ready to ship.";
  if (status === "ON_HOLD" && hold) return `It is on hold: ${HOLD_REASON_LABELS[hold.reason]}.`;
  if (awaitsStockAnswer(order)) return "Its stock is being checked.";
  if ((status === "NEW" || status === "AWAITING_STOCK") && blockers.length > 0) {
    return `It can't ship yet: ${blockers.map((b) => READINESS_BLOCKER_LABELS[b]).join(", ")}.`;
  }
  return `Its status is ${ORDER_STATUS_LABELS[status]}.`;
}

/** The toast after an action, from the answer alone: the order as it is now (AC-11). */
export function actionToast(
  action: OrderAction,
  order: Pick<OrderDetail, "number" | "status" | "hold" | "blockers">,
): string {
  const name = `Order ${order.number}`;
  switch (action) {
    case "hold":
      return order.status === "ON_HOLD"
        ? `${name} is on hold.`
        : `${name} was put on hold. ${whereItIs(order)}`;
    case "release":
      return `${name} released. ${whereItIs(order)}`;
    case "cancel":
    case "confirm":
      return `${name} cancelled.`;
    case "decline":
      return `${name}: request declined. ${whereItIs(order)}`;
    case "request":
      return `${name}: cancellation requested.`;
  }
}

// Bulk (AC-10).

export type BulkAction = Extract<OrderAction, "hold" | "release">;
const DONE: Record<BulkAction, string> = { hold: "held", release: "released" };

/** One picked order, as the person saw it. */
export interface PickedOrder {
  id: string;
  number: string;
  orderVersion: number;
}

export const bulkText = (action: BulkAction, count: number): Omit<ActionText, "words"> => ({
  title: `${ACTION_LABELS[action]} ${plural(count, "order")}`,
  description:
    action === "hold"
      ? ["They can't ship until someone releases them. They keep their reserved stock."]
      : ["Each goes where its checks send it: Ready to ship, Awaiting stock or New."],
  submit: `${ACTION_LABELS[action]} ${count === 1 ? "order" : "orders"}`,
  dismiss: "Cancel",
});

/** The bulk call's body, or what is wrong with the fields. */
export function readBulk(
  action: BulkAction,
  draft: ActionDraft,
  orders: readonly PickedOrder[],
): Reading<object> {
  if (action === "release") {
    return {
      ok: true,
      body: {
        orders: orders.map(({ id, orderVersion }) => ({ id, expectedVersion: orderVersion })),
      },
    };
  }
  const reading = readHold(draft);
  return reading.ok
    ? { ok: true, body: { ...reading.body, orderIds: orders.map(({ id }) => id) } }
    : reading;
}
export const bulkUrl = (action: BulkAction): string => `/api/v1/orders/bulk/${action}`;

const OUR_FAULT = "Something went wrong on our side";
/** One line per reason, in the order they show (Ayaz, 28 Dec 2026). */
const BULK_REASONS: Record<Exclude<OrderBulkResultCode, "ok">, string> = {
  ORDER_CANCELLATION_PENDING: "Cancellation requested: confirm or decline it in the order",
  ORDER_VERSION_CONFLICT: "Changed since the list was loaded",
  ILLEGAL_TRANSITION: "Its status does not allow it",
  NOT_FOUND: "No longer available",
  INTERNAL_ERROR: OUR_FAULT,
  ORDER_REQUEST_KEY_CONFLICT: OUR_FAULT,
  NOT_TRIED: "Not tried: we stopped after 3 errors in a row",
};

export interface BulkOutcome {
  /** "47 released, 3 could not be released". */
  headline: string;
  /** Empty when every order went through. */
  reasons: readonly { text: string; numbers: readonly string[] }[];
  /** Some were not tried: the same request with the same key finishes them. */
  canRetry: boolean;
  /** The orders that failed for no reason of their own, so they stay picked. */
  leftIds: readonly string[];
}

export function bulkOutcome(
  action: BulkAction,
  { results }: OrderBulkResult,
  orders: readonly PickedOrder[],
): BulkOutcome {
  const numbers = new Map(orders.map(({ id, number }) => [id, number]));
  const failed = results.filter(({ result }) => result !== "ok");
  const done = `${results.length - failed.length} ${DONE[action]}`;
  const lines = [...new Set(Object.values(BULK_REASONS))].map((text) => ({
    text,
    numbers: failed.flatMap(({ orderId, result }) =>
      result !== "ok" && BULK_REASONS[result] === text ? (numbers.get(orderId) ?? []) : [],
    ),
  }));
  return {
    headline: failed.length === 0 ? done : `${done}, ${failed.length} could not be ${DONE[action]}`,
    reasons: lines.filter((line) => line.numbers.length > 0),
    canRetry: failed.some(({ result }) => result === "NOT_TRIED"),
    leftIds: failed.flatMap(({ orderId, result }) =>
      result === "NOT_TRIED" || result === "INTERNAL_ERROR" ? orderId : [],
    ),
  };
}
