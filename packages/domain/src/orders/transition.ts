import type { HoldReason } from "./holds";
import { readiness, type OrderFacts } from "./readiness";
import type {
  EarlyOrderStatus,
  ORDER_COMMANDS,
  OrderPart,
  OrderStatus,
  ReadinessBlocker,
  RecheckCause,
  StockState,
} from "./statuses";

/** An order as `transition` sees it: what is stored, plus the facts read just now. */
export interface OrderState {
  status: OrderStatus;
  /** Set exactly while the order is On hold. */
  holdReason: HoldReason | null;
  stockState: StockState;
  /** The gates that failed at the last decision. */
  blockers: readonly ReadinessBlocker[];
  facts: OrderFacts;
}

/** An order is created by `importOrder`, not by `transition`. */
type CommandType = Exclude<(typeof ORDER_COMMANDS)[number], "import">;

/**
 * What can be asked of an order. A recheck forgets the last stock answer with `resetStock`,
 * which every change of a line's SKU or quantity needs, and always with cause `sku_mapping`
 * (AC-17). An edit names the parts it changed (spec 0028); they decide nothing here.
 */
export type OrderCommand =
  | {
      type: "recheck";
      cause: RecheckCause;
      resetStock?: boolean | undefined;
      changedParts?: readonly OrderPart[] | undefined;
    }
  | { type: "hold"; reason: HoldReason }
  | { type: Exclude<CommandType, "recheck" | "hold"> };

export interface TransitionResult {
  /** False when nothing about the order differs, so nothing may be written. */
  changed: boolean;
  status: OrderStatus;
  holdReason: HoldReason | null;
  stockState: StockState;
  blockers: readonly ReadinessBlocker[];
}

type IllegalTransitionCode =
  /** The status table does not have this move. */
  | "ILLEGAL_TRANSITION"
  /** A move of a later phase, listed but not built yet (AC-8). */
  | "TRANSITION_NOT_WIRED"
  /** The move is legal, but only a signed in user may make it (AC-7). */
  | "ACTOR_NOT_ALLOWED";

export class IllegalTransitionError extends Error {
  constructor(
    readonly code: IllegalTransitionCode,
    readonly from: OrderStatus,
    readonly command: CommandType,
  ) {
    super(`${code}: ${command} from ${from}`);
    this.name = "IllegalTransitionError";
  }
}

/**
 * What a move does. `gates`: the gate decision gives the status. `facts`: only the stored
 * reasons and stock answer change. `request`: a cancellation request takes the place of
 * another hold reason, and nothing else may.
 */
type Move = "gates" | "facts" | "hold" | "request" | "cancel" | "not_wired";

const GATES = {
  NEW: "gates",
  AWAITING_STOCK: "gates",
  READY_TO_SHIP: "gates",
  ON_HOLD: "facts",
} as const;

/** The status table (spec 0013, State transitions). A move that is not here is illegal. */
const MOVES: Record<CommandType, Partial<Record<OrderStatus, Move>>> = {
  recheck: GATES,
  stock_reserved: GATES,
  stock_short: GATES,
  hold: { NEW: "hold", AWAITING_STOCK: "hold", READY_TO_SHIP: "hold", ON_HOLD: "request" },
  release: { ON_HOLD: "gates" },
  cancel: { NEW: "cancel", AWAITING_STOCK: "cancel", READY_TO_SHIP: "cancel", ON_HOLD: "cancel" },
  // Phase 2 and later. The feature that turns one on names its target and its guards.
  claim: { READY_TO_SHIP: "not_wired" },
  label_purchased: { PROCESSING: "not_wired", PARTIALLY_SHIPPED: "not_wired" },
  label_voided: { SHIPPED: "not_wired" },
  delivered: { SHIPPED: "not_wired" },
  rma_created: { SHIPPED: "not_wired" },
};

/** Whether the command drops the last stock answer, so that stock is asked for again. */
export const resetsStock = (command: OrderCommand): boolean =>
  command.type === "recheck" && (command.resetStock === true || command.cause === "sku_mapping");

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, i) => value === b[i]);

/**
 * The only code that decides an order's status (CLAUDE.md rule 3, spec 0013 AC-2). Pure:
 * `applyOrderCommand` in `@pns/db` reads the facts and the actor, and writes the result.
 * Refusals in order: the table, a move not built yet, the actor.
 */
export function transition(
  order: OrderState,
  command: OrderCommand & { actor: "user" | "system" },
): TransitionResult {
  const refuse = (code: IllegalTransitionCode) =>
    new IllegalTransitionError(code, order.status, command.type);
  const move = MOVES[command.type][order.status];
  if (!move) throw refuse("ILLEGAL_TRANSITION");
  if (move === "not_wired") throw refuse("TRANSITION_NOT_WIRED");
  const byUserOnly = command.type === "release" || command.type === "cancel";
  if (byUserOnly && command.actor !== "user") throw refuse("ACTOR_NOT_ALLOWED");

  const { stockState, blockers } = order;
  if (move === "cancel") {
    return { changed: true, status: "CANCELLED", holdReason: null, stockState, blockers };
  }
  if (command.type === "hold") {
    const { reason } = command;
    const replaces =
      reason === "cancellation_requested" && order.holdReason !== "cancellation_requested";
    if (move === "request" && !replaces) throw refuse("ILLEGAL_TRANSITION");
    return { changed: true, status: "ON_HOLD", holdReason: reason, stockState, blockers };
  }

  // What is left runs the gates, which the table allows from the early statuses only.
  const from = order.status as EarlyOrderStatus;
  const answer =
    command.type === "stock_reserved"
      ? "reserved"
      : command.type === "stock_short"
        ? "short"
        : resetsStock(command)
          ? "pending"
          : stockState;
  const decided = readiness({ ...order.facts, stockState: answer }, from);
  const held = move === "facts";
  const status = held ? from : decided.target;
  return {
    changed:
      // An edit is always in the history, also when the order stays where it is.
      (command.type === "recheck" && command.cause === "edited") ||
      status !== from ||
      answer !== stockState ||
      !sameList(decided.blockers, order.blockers),
    status,
    holdReason: held ? order.holdReason : null,
    stockState: answer,
    blockers: decided.blockers,
  };
}
