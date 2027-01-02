import { HOLD_REASON_LABELS, type HoldReason } from "./holds";
import {
  type ORDER_COMMANDS,
  ORDER_SOURCE_LABELS,
  ORDER_STATUS_LABELS,
  type OrderPart,
  type OrderSource,
  type OrderStatus,
  READINESS_BLOCKER_LABELS,
  type ReadinessBlocker,
  type RecheckCause,
} from "./statuses";

/** One row of an order's history, as `order_events` stores it. */
export interface OrderHistoryEvent {
  command: (typeof ORDER_COMMANDS)[number];
  cause: RecheckCause | null;
  /** Null for the import. */
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  reasonCode: HoldReason | null;
  /** The gates that failed after the event. */
  blockers: readonly ReadinessBlocker[];
  /** What an edit changed; empty for every other event, and for an edit that named nothing. */
  changedParts: readonly OrderPart[];
}

const CAUSE_LABELS: Record<RecheckCause, string> = {
  imported: "new order",
  edited: "order edited",
  sku_mapping: "product matching",
  payment: "payment update",
  client_change: "client status changed",
  store_change: "hold in the store changed",
};

/** "Address changed.", "Items changed." or both (spec 0028 AC-5); null when no part is named. */
function changedText(parts: readonly OrderPart[]): string | null {
  const address = parts.includes("address");
  if (parts.includes("lines")) return address ? "Address and items changed." : "Items changed.";
  return address ? "Address changed." : null;
}

const cantShip = (blockers: readonly ReadinessBlocker[]): string | null =>
  blockers.length === 0
    ? null
    : `Can't ship yet: ${blockers.map((b) => READINESS_BLOCKER_LABELS[b]).join(", ")}.`;

const sentences = (...parts: (string | null)[]): string => parts.filter(Boolean).join(" ");

/**
 * An event of an order as one plain line (spec 0018 AC-16, AC-17), for staff or for a client.
 * A client is told what happened, never which check ran by itself. Which events a client gets
 * at all is the query's rule, not this one's. Never holds a code.
 */
export function describeOrderEvent(
  event: OrderHistoryEvent & { source: OrderSource },
  audience: "staff" | "client",
): string {
  const { command, cause, fromStatus, toStatus, reasonCode, blockers, changedParts } = event;
  const staff = audience === "staff";
  const to = ORDER_STATUS_LABELS[toStatus];
  if (command === "import") {
    return staff ? `Order received (${ORDER_SOURCE_LABELS[event.source]}).` : "Order received.";
  }
  if (command === "release") {
    return sentences(`Released from hold. ${to}.`, staff ? cantShip(blockers) : null);
  }
  const moved = fromStatus !== toStatus;
  const changed = changedText(changedParts);
  if (!staff && changed) {
    return sentences(
      changed,
      moved ? describeOrderEvent({ ...event, changedParts: [] }, audience) : null,
    );
  }
  if (staff && command === "recheck" && cause === "edited") {
    return sentences(
      changed ?? "Order updated.",
      moved
        ? describeOrderEvent({ ...event, cause: null }, audience)
        : (cantShip(blockers) ?? (changed ? null : "Nothing is failing.")),
    );
  }
  if (moved && toStatus === "READY_TO_SHIP") {
    if (!staff) return "Ready to ship.";
    return command === "stock_reserved"
      ? "Stock reserved. Ready to ship."
      : "All checks passed. Ready to ship.";
  }
  if (moved && toStatus === "AWAITING_STOCK") {
    return staff ? "Not enough stock. Awaiting stock." : "Awaiting stock.";
  }
  if (moved && toStatus === "NEW") {
    return sentences(staff ? "Moved back to New." : "Back to New.", cantShip(blockers));
  }
  if (command === "hold") {
    if (reasonCode === "cancellation_requested") return "Cancellation requested.";
    const reason = reasonCode === null ? "" : `: ${HOLD_REASON_LABELS[reasonCode]}`;
    return `${staff ? "Put on hold" : "On hold"}${reason}.`;
  }
  if (command === "cancel") return "Cancelled.";
  if (command === "recheck" && !moved) {
    return sentences(
      cause === null ? "Checked again." : `Checked again (${CAUSE_LABELS[cause]}).`,
      cantShip(blockers) ?? "Nothing is failing.",
    );
  }
  if (command === "stock_reserved" && !moved) return "Stock reserved.";
  if (command === "stock_short" && !moved) return "Not enough stock.";
  // A move of a later phase; the feature that wires it gives it a sentence of its own.
  return staff && fromStatus !== null ? `${ORDER_STATUS_LABELS[fromStatus]} to ${to}.` : `${to}.`;
}
