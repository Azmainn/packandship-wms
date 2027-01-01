/**
 * What the rest of the code asks of the payment provider (spec 0030). Stripe is the only one; its
 * library and its names stay behind this port. Money is whole cents in USD. Every error of it
 * holds a code only: never a key, a name or an answer's text.
 *
 * A row is written before a call that moves money, and the call carries that row's id as its
 * key, so the same call may be sent again with exactly the same values, which are stored on the
 * row. That holds for less than 24 hours: then Stripe may forget the key, and the same call can
 * move the money twice. A 5xx of Stripe is saved under the key, so a repeat may only get it
 * again. In both cases look up what happened (`findRefund`, `getCheckout`) before anything else.
 */
export interface PaymentProvider {
  /** The customer of one wallet. Safe to repeat. */
  ensureCustomer(input: { walletId: string; name: string }): Promise<{ customerId: string }>;
  /**
   * A payment page on the provider's own site. Safe to repeat while every value is the same, so
   * the expiry, fee, statement name and card choice are stored on the top up. A repeat answers
   * the first answer, not how the page is now.
   */
  createCheckout(input: CheckoutInput): Promise<Checkout & { url: string }>;
  getCheckout(sessionId: string): Promise<Checkout>;
  /**
   * Checks who sent a webhook. `rawBody` is the body exactly as it arrived. Throws
   * `PaymentError("BAD_SIGNATURE")` for anything the provider did not sign in the last 5 minutes,
   * and `BAD_ANSWER` for a signed body that is no event.
   */
  parseEvent(rawBody: Buffer, signature: string | undefined): PaymentEvent;
  /**
   * What a stored event says. Only for a body that `parseEvent` accepted before: this checks no
   * signature. Throws `PaymentError("BAD_ANSWER")` for one it can't read.
   */
  readEvent(rawBody: string): PaymentEventObject;
  /**
   * Sends money back to the payment it came from. Safe to repeat with the same values for less
   * than 24 hours. Once one call for a part had no answer, a later `REFUSED` is not final: the
   * first call may have sent the money. Ask `findRefund` before the wallet gets it back.
   */
  createRefund(input: {
    partId: string;
    paymentIntentId: string;
    amountCents: number;
  }): Promise<Refund>;
  /** The refund of one part, among all refunds of its payment; null when there is none. */
  findRefund(input: { partId: string; paymentIntentId: string }): Promise<Refund | null>;
  hasSavedMethod(customerId: string): Promise<boolean>;
  /** Removes every saved payment method. May fail half way, and is safe to repeat. */
  removeSavedMethods(customerId: string): Promise<void>;
}

export interface CheckoutInput {
  topUpId: string;
  customerId: string;
  /** What the wallet is credited. */
  amountCents: number;
  /** Its own line on the page; no line at 0. */
  feeCents: number;
  successUrl: string;
  cancelUrl: string;
  /**
   * 30 minutes to 24 hours from when the call arrives, by the provider's clock. We give 35
   * minutes (Ayaz, 2 Jan 2027), stored on the top up and sent unchanged on every repeat.
   */
  expiresAt: Date;
  /** The 3PL's name on the card statement, with at least one letter; null for none. */
  statementName: string | null;
  /** The client admin ticked the box to save the payment method. */
  saveMethod: boolean;
}

export interface Checkout {
  sessionId: string;
  /** The id we gave it; null for a page we did not make. */
  topUpId: string | null;
  status: "open" | "complete" | "expired" | null;
  paymentStatus: "paid" | "unpaid" | "no_payment_required";
  totalCents: number | null;
  /** In small letters, as the provider says it. */
  currency: string | null;
  paymentIntentId: string | null;
  livemode: boolean;
  /** Null once the page is used or expired. */
  url: string | null;
}

export interface Refund {
  refundId: string;
  /** The id we gave it; null for a refund made by hand at the provider. */
  partId: string | null;
  status: "pending" | "requires_action" | "succeeded" | "failed" | "canceled" | null;
  amountCents: number;
  paymentIntentId: string | null;
  chargeId: string | null;
  /** The provider's word for why it failed. */
  failureReason: string | null;
}

export interface Dispute {
  disputeId: string;
  /** As the provider says it. One that starts with `warning_` is an inquiry. */
  status: string;
  amountCents: number;
  paymentIntentId: string | null;
  chargeId: string | null;
  /** The bank's reason, in the provider's word. */
  reason: string;
  createdAt: Date;
  /** Until when we can answer it; null when we can't. */
  evidenceDueBy: Date | null;
}

/** A signed event, without what it is about. */
export interface PaymentEvent {
  eventId: string;
  type: string;
  apiVersion: string | null;
  livemode: boolean;
  /** The id of the session, refund, dispute or other object it is about. */
  objectId: string | null;
}

/** `other`: an event we do not handle. */
export type PaymentEventObject =
  | { kind: "checkout"; checkout: Checkout }
  | { kind: "refund"; refund: Refund }
  | { kind: "dispute"; dispute: Dispute }
  | { kind: "fraud_warning"; paymentIntentId: string | null; chargeId: string | null }
  | { kind: "other" };

/**
 * Why a call failed. `UNAVAILABLE`: no definite answer, so the call may have worked; repeat or
 * look it up, as said at `PaymentProvider`. `REFUSED`: a definite no to this call, which did
 * nothing itself. `BAD_SIGNATURE`: not from the
 * provider, or too old. `BAD_ANSWER`: an event we can't read.
 */
export type PaymentErrorCode = "UNAVAILABLE" | "REFUSED" | "BAD_SIGNATURE" | "BAD_ANSWER";

export class PaymentError extends Error {
  constructor(
    readonly code: PaymentErrorCode,
    /** For logs: the provider's own error code and the id of the call. Never its message. */
    readonly detail: { reason?: string | undefined; requestId?: string | undefined } = {},
  ) {
    super(`The payment provider call failed: ${code}`);
    this.name = "PaymentError";
  }
}
