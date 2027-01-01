import Stripe from "stripe";
import {
  type CheckoutInput,
  PaymentError,
  type PaymentErrorCode,
  type PaymentProvider,
  type Refund,
} from "./port";
import { parseSignedEvent, readCheckout, readRefund, readStoredEvent } from "./read";

type Call = "customer" | "checkout" | "get" | "refund" | "find" | "methods";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Stripe's lowest charge in USD, for the whole payment. */
const CHARGE_MIN_CENTS = 50;
/** 1 to 22 Latin characters with a letter, and none that Stripe refuses. */
const STATEMENT_SUFFIX = /^(?=.*[A-Za-z])[^<>\\'"*\P{ASCII}]{1,22}$/u;

/** A session as Stripe writes one, with the values it was made from. */
interface FakeSession {
  id: string;
  object: "checkout.session";
  client_reference_id: string;
  customer: string;
  status: "open" | "complete" | "expired";
  payment_status: "paid" | "unpaid";
  amount_total: number;
  currency: string;
  payment_intent: string | null;
  livemode: boolean;
  url: string | null;
}

interface FakeRefund {
  id: string;
  object: "refund";
  status: NonNullable<Refund["status"]>;
  amount: number;
  payment_intent: string;
  charge: string;
  metadata: { refund_part_id: string };
  failure_reason?: string;
}

interface FakeDispute {
  id: string;
  object: "dispute";
  status: string;
  amount: number;
  payment_intent: string;
  charge: string;
  reason: string;
  created: number;
  evidence_details: { due_by: number | null };
}

/** A webhook as it arrives: the exact body and its signature header. */
export interface FakeWebhook {
  rawBody: Buffer;
  signature: string;
}

/**
 * The payment provider for tests: everything in memory, with Stripe's rules on what a page and a
 * refund may be and how long an idempotency key lasts, and events written and signed as Stripe
 * does. The test plays the person
 * on the payment page (`pay`, `expire`) and Stripe itself (`webhook`, `dispute`).
 */
export class FakeStripe implements PaymentProvider {
  readonly webhookSecret = "whsec_fake";
  readonly sessions = new Map<string, FakeSession>();
  readonly refunds = new Map<string, FakeRefund>();
  /** What each payment page was made with, by top up id. */
  readonly checkoutInputs = new Map<string, CheckoutInput>();
  /** The saved payment methods of each customer. */
  readonly savedMethods = new Map<string, string[]>();
  readonly calls: Record<Call, number> = {
    customer: 0,
    checkout: 0,
    get: 0,
    refund: 0,
    find: 0,
    methods: 0,
  };
  /**
   * The next call fails with this, once. `lostAnswer`: the call works, and its answer is lost
   * (`UNAVAILABLE`), so only a repeat with the same key shows what happened.
   */
  failNext: PaymentErrorCode | "lostAnswer" | null = null;
  readonly #answers = new Map<string, { asked: string; answer: unknown; at: number }>();
  #skipped = 0;
  #made = 0;

  ensureCustomer({ walletId, name }: { walletId: string; name: string }) {
    return this.#call("customer", () =>
      this.#once(`customer:${walletId}`, { name }, () => {
        const customerId = this.#id("cus");
        this.savedMethods.set(customerId, []);
        return { customerId };
      }),
    );
  }

  createCheckout(input: CheckoutInput) {
    return this.#call("checkout", () =>
      this.#once(`topup:${input.topUpId}`, input, () => {
        if (!this.savedMethods.has(input.customerId) || !this.#isPage(input)) {
          throw new PaymentError("REFUSED");
        }
        const id = this.#id("cs_test");
        const url = `https://checkout.stripe.test/${id}`;
        const session: FakeSession = {
          id,
          object: "checkout.session",
          client_reference_id: input.topUpId,
          customer: input.customerId,
          status: "open",
          payment_status: "unpaid",
          amount_total: input.amountCents + input.feeCents,
          currency: "usd",
          payment_intent: null,
          livemode: false,
          url,
        };
        this.sessions.set(id, session);
        this.checkoutInputs.set(input.topUpId, input);
        return { ...readCheckout(session), url };
      }),
    );
  }

  getCheckout(sessionId: string) {
    return this.#call("get", () => readCheckout(this.#session(sessionId)));
  }

  parseEvent(rawBody: Buffer, signature: string | undefined) {
    return parseSignedEvent(rawBody, signature, this.webhookSecret);
  }

  readEvent = readStoredEvent;

  createRefund(input: { partId: string; paymentIntentId: string; amountCents: number }) {
    return this.#call("refund", () =>
      this.#once(`refundpart:${input.partId}`, input, () => {
        const { paymentIntentId, amountCents } = input;
        const paid = [...this.sessions.values()].find(
          (s) => s.payment_intent === paymentIntentId && s.payment_status === "paid",
        );
        const sent = [...this.refunds.values()]
          .filter((r) => r.payment_intent === paymentIntentId)
          .filter((r) => r.status !== "failed" && r.status !== "canceled")
          .reduce((sum, r) => sum + r.amount, 0);
        if (!paid || amountCents < 1 || sent + amountCents > paid.amount_total) {
          throw new PaymentError("REFUSED");
        }
        const refund: FakeRefund = {
          id: this.#id("re"),
          object: "refund",
          status: "pending",
          amount: amountCents,
          payment_intent: paymentIntentId,
          charge: paymentIntentId.replace("pi_", "ch_"),
          metadata: { refund_part_id: input.partId },
        };
        this.refunds.set(refund.id, refund);
        return readRefund(refund);
      }),
    );
  }

  findRefund({ partId, paymentIntentId }: { partId: string; paymentIntentId: string }) {
    return this.#call("find", () => {
      const found = [...this.refunds.values()].find(
        (r) => r.payment_intent === paymentIntentId && r.metadata.refund_part_id === partId,
      );
      return found ? readRefund(found) : null;
    });
  }

  hasSavedMethod(customerId: string) {
    return this.#call("methods", () => this.#methods(customerId).length > 0);
  }

  removeSavedMethods(customerId: string) {
    return this.#call("methods", () => {
      this.#methods(customerId).length = 0;
    });
  }

  /** Moves Stripe's clock on. After 24 hours it has forgotten an idempotency key. */
  passTime(ms: number): void {
    this.#skipped += ms;
  }

  /**
   * The person pays on the page. `unpaid`: with a method that confirms later; a second `pay`
   * then settles it.
   */
  pay(sessionId: string, outcome: "paid" | "unpaid" = "paid"): void {
    const session = this.#session(sessionId);
    if (session.status === "expired" || session.payment_status === "paid") {
      throw new Error("this made up page can't be paid");
    }
    session.status = "complete";
    session.payment_status = outcome;
    session.url = null;
    session.payment_intent ??= this.#id("pi");
    if (outcome === "paid" && this.checkoutInputs.get(session.client_reference_id)?.saveMethod) {
      this.#methods(session.customer).push(this.#id("pm"));
    }
  }

  expire(sessionId: string): void {
    const session = this.#session(sessionId);
    if (session.status !== "open") throw new Error("only an open page expires");
    session.status = "expired";
    session.url = null;
  }

  /** A dispute of a payment, to send with `webhook`. */
  dispute(paymentIntentId: string, amountCents: number, status = "needs_response"): FakeDispute {
    return {
      id: this.#id("dp"),
      object: "dispute",
      status,
      amount: amountCents,
      payment_intent: paymentIntentId,
      charge: paymentIntentId.replace("pi_", "ch_"),
      reason: "fraudulent",
      created: Math.floor(this.#now() / 1000),
      evidence_details: { due_by: Math.floor((this.#now() + 7 * DAY) / 1000) },
    };
  }

  /**
   * One event about `object` as it is now, signed. Send the same one twice for a repeat; change
   * a byte of `rawBody` for a forgery.
   */
  webhook(
    type: string,
    object: object,
    over: { livemode?: boolean; signedAt?: Date } = {},
  ): FakeWebhook {
    const body = JSON.stringify({
      id: this.#id("evt"),
      object: "event",
      type,
      api_version: "fake",
      livemode: over.livemode ?? false,
      data: { object },
    });
    const signature = Stripe.webhooks.generateTestHeaderString({
      payload: body,
      secret: this.webhookSecret,
      timestamp: Math.floor((over.signedAt ?? new Date()).getTime() / 1000),
    });
    return { rawBody: Buffer.from(body), signature };
  }

  #id(prefix: string): string {
    return `${prefix}_fake${++this.#made}`;
  }

  #now(): number {
    return Date.now() + this.#skipped;
  }

  /** What Stripe checks before it makes a page. */
  #isPage({ amountCents, feeCents, statementName, expiresAt }: CheckoutInput): boolean {
    // Sent in whole seconds, as the adapter does.
    const open = Math.floor(expiresAt.getTime() / 1000) * 1000 - this.#now();
    return (
      amountCents + feeCents >= CHARGE_MIN_CENTS &&
      (statementName === null || STATEMENT_SUFFIX.test(statementName)) &&
      open >= 30 * MINUTE &&
      open <= DAY
    );
  }

  #session(id: string): FakeSession {
    const session = this.sessions.get(id);
    if (!session) throw new PaymentError("REFUSED");
    return session;
  }

  #methods(customerId: string): string[] {
    const methods = this.savedMethods.get(customerId);
    if (!methods) throw new PaymentError("REFUSED");
    return methods;
  }

  /** The first answer again for the same key; other values under it are no definite answer. */
  #once<T>(key: string, values: object, make: () => T): T {
    const asked = JSON.stringify(values);
    const before = this.#answers.get(key);
    if (before && this.#now() - before.at < DAY) {
      if (before.asked !== asked) throw new PaymentError("UNAVAILABLE");
      return before.answer as T;
    }
    const answer = make();
    this.#answers.set(key, { asked, answer, at: this.#now() });
    return answer;
  }

  async #call<T>(call: Call, make: () => T): Promise<T> {
    // Never at once, so two callers can overlap.
    await new Promise((done) => setTimeout(done, 5));
    this.calls[call]++;
    const { failNext } = this;
    this.failNext = null;
    if (failNext && failNext !== "lostAnswer") throw new PaymentError(failNext);
    const answer = make();
    if (failNext) throw new PaymentError("UNAVAILABLE");
    return answer;
  }
}
