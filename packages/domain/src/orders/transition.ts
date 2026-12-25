import { readiness, type OrderFacts } from "./readiness";
import {
  EARLY_ORDER_STATUSES,
  type EarlyOrderStatus,
  type OrderStatus,
  type ReadinessBlocker,
  type RecheckCause,
  type StockState,
} from "./statuses";

/** An order as `transition` sees it: what is stored, plus the facts read just now. */
export interface OrderState {
  status: OrderStatus;
  stockState: StockState;
  /** The gates that failed at the last decision. */
  blockers: readonly ReadinessBlocker[];
  facts: OrderFacts;
}

/**
 * What can be asked of an order. Slice 1 of spec 0013 wires `recheck` only; hold, release,
 * cancel, the stock answers and the causes `edited` and `sku_mapping`, which carry rules of
 * their own (AC-17), arrive in slices 2 and 3.
 */
export interface OrderCommand {
  type: "recheck";
  cause: Exclude<RecheckCause, "edited" | "sku_mapping">;
}

export interface TransitionResult {
  /** False when nothing about the order differs, so nothing may be written. */
  changed: boolean;
  status: OrderStatus;
  stockState: StockState;
  blockers: readonly ReadinessBlocker[];
}

/** The status table does not allow this command from this status. */
export class IllegalTransitionError extends Error {
  readonly code = "ILLEGAL_TRANSITION";
  constructor(
    readonly from: OrderStatus,
    readonly command: string,
  ) {
    super(`${command} is not allowed from ${from}`);
    this.name = "IllegalTransitionError";
  }
}

const isEarly = (status: OrderStatus): status is EarlyOrderStatus =>
  (EARLY_ORDER_STATUSES as readonly OrderStatus[]).includes(status);

/**
 * The only code that decides an order's status (CLAUDE.md rule 3, spec 0013 AC-2). Pure:
 * `applyOrderCommand` in `@pns/db` reads the facts and writes the result.
 */
export function transition(order: OrderState, command: OrderCommand): TransitionResult {
  if (!isEarly(order.status)) throw new IllegalTransitionError(order.status, command.type);
  const { stockState } = order;
  const { blockers, target } = readiness({ ...order.facts, stockState }, order.status);
  // A hold ends only by a release: a recheck updates the reasons and leaves the status.
  const status = order.status === "ON_HOLD" ? "ON_HOLD" : target;
  const sameBlockers =
    blockers.length === order.blockers.length && blockers.every((b, i) => b === order.blockers[i]);
  return { changed: status !== order.status || !sameBlockers, status, stockState, blockers };
}
