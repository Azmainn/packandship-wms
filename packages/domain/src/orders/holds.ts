/** Why an order is on hold (ADR 0006 item 3). "Other" needs a note (feature 20). */
export const HOLD_REASONS = [
  "address_problem",
  "customer_request",
  "cancellation_requested",
  "payment_or_fraud_check",
  "stock_problem",
  "client_instruction",
  "other",
] as const;
export type HoldReason = (typeof HOLD_REASONS)[number];

export const HOLD_REASON_LABELS: Record<HoldReason, string> = {
  address_problem: "Address problem",
  customer_request: "Customer request",
  cancellation_requested: "Cancellation requested",
  payment_or_fraud_check: "Payment or fraud check",
  stock_problem: "Stock problem",
  client_instruction: "Client instruction",
  other: "Other",
};

/** A hold older than this is marked "Overdue" in the queue (ADR 0006 item 3). One limit for every reason. */
export const HOLD_OVERDUE_HOURS = 24;

/** True once the hold is more than `HOLD_OVERDUE_HOURS` old. */
export const isHoldOverdue = (heldAt: Date, now: Date): boolean =>
  now.getTime() - heldAt.getTime() > HOLD_OVERDUE_HOURS * 60 * 60 * 1000;
