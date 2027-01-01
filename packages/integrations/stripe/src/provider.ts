import Stripe from "stripe";
import { PaymentError, type PaymentProvider } from "./port";
import {
  parseSignedEvent,
  readCheckout,
  readCustomerId,
  readId,
  readPage,
  readRefund,
  readStoredEvent,
} from "./read";

/** A call that takes longer has no answer. Two tries fit in the 30 seconds a browser waits. */
const TIMEOUT_MS = 10_000;
const RETRIES = 1;
/** Names this checkout in Stripe's own reports; it never changes. */
const INTEGRATION = "pns-wallet-topup-qhzvkrma";
const TEST_KEY = /^(?:sk|rk)_test_[A-Za-z0-9_]+$/;

/**
 * True when Stripe says for certain that it did nothing: the request is wrong (400, 404) or the
 * payment can't be done (402). Anything else may pass, or hides what happened to the first
 * call: no answer, a 5xx (Stripe calls its outcome unknown), too many calls, a key of ours that
 * lacks a right, or an idempotency key that was used with other values.
 */
function isRefusal(error: unknown): boolean {
  if (!(error instanceof Stripe.errors.StripeError)) return false;
  if (error instanceof Stripe.errors.StripeIdempotencyError) return false;
  return [400, 402, 404].includes(error.statusCode ?? 0);
}

/** Stripe's error code and the id of the call, which hold no secret and no person's data. */
function detailOf(error: unknown): PaymentError["detail"] {
  if (!(error instanceof Stripe.errors.StripeError)) return {};
  return { reason: error.code, requestId: error.requestId };
}

/**
 * Stripe behind the port (spec 0030), in test mode only: a key that is not a test key is refused
 * here, so no live money can move (AC-19). `fetch` is given by tests only.
 */
export function createStripeProvider(options: {
  secretKey: string;
  webhookSecret: string;
  fetch?: typeof fetch;
}): PaymentProvider {
  const { secretKey, webhookSecret } = options;
  // The messages never hold the key.
  if (!TEST_KEY.test(secretKey)) throw new Error("the Stripe key is not a test key");
  if (!/^whsec_\S+$/.test(webhookSecret)) {
    throw new Error("the Stripe webhook secret does not start with whsec_");
  }
  const stripe = new Stripe(secretKey, {
    httpClient: Stripe.createFetchHttpClient(options.fetch),
    timeout: TIMEOUT_MS,
    maxNetworkRetries: RETRIES,
    telemetry: false,
  });

  /** Stripe's errors hold our values and its words, so only codes leave. */
  async function call<T>(send: () => Promise<T>): Promise<T> {
    try {
      return await send();
    } catch (error) {
      throw new PaymentError(isRefusal(error) ? "REFUSED" : "UNAVAILABLE", detailOf(error));
    }
  }
  /** Reads an answer. One we can't read came after the call, which may have worked. */
  function answer<T>(read: (value: unknown) => T, value: unknown): T {
    try {
      return read(value);
    } catch {
      throw new PaymentError("UNAVAILABLE");
    }
  }

  /** Every item of a list, page after page. */
  async function all<T>(
    send: (page: { limit: number; starting_after?: string }) => Promise<unknown>,
    readItem: (value: unknown) => T,
  ): Promise<T[]> {
    const items: T[] = [];
    let after: string | null = null;
    do {
      const query: { limit: number; starting_after?: string } = {
        limit: 100,
        ...(after === null ? {} : { starting_after: after }),
      };
      const page: { items: T[]; next: string | null } = answer(
        (value) => readPage(readItem, value),
        await call(() => send(query)),
      );
      items.push(...page.items);
      after = page.next;
    } while (after !== null);
    return items;
  }

  const line = (name: string, cents: number) => ({
    quantity: 1,
    price_data: { currency: "usd", unit_amount: cents, product_data: { name } },
  });

  return {
    async ensureCustomer({ walletId, name }) {
      const customer = await call(() =>
        stripe.customers.create(
          { name, metadata: { wallet_id: walletId } },
          { idempotencyKey: `customer:${walletId}` },
        ),
      );
      return { customerId: answer(readCustomerId, customer) };
    },

    // No `payment_method_types`: the Stripe account says which methods are offered.
    async createCheckout(input) {
      const { topUpId, amountCents, feeCents } = input;
      const session = await call(() =>
        stripe.checkout.sessions.create(
          {
            mode: "payment",
            customer: input.customerId,
            client_reference_id: topUpId,
            metadata: { topup_id: topUpId },
            line_items: [
              line("Postage balance", amountCents),
              ...(feeCents > 0 ? [line("Card processing fee", feeCents)] : []),
            ],
            success_url: input.successUrl,
            cancel_url: input.cancelUrl,
            expires_at: Math.floor(input.expiresAt.getTime() / 1000),
            payment_intent_data: {
              metadata: { topup_id: topUpId },
              ...(input.statementName ? { statement_descriptor_suffix: input.statementName } : {}),
              ...(input.saveMethod ? { setup_future_usage: "off_session" } : {}),
            },
            integration_identifier: INTEGRATION,
          },
          { idempotencyKey: `topup:${topUpId}` },
        ),
      );
      const checkout = answer(readCheckout, session);
      if (checkout.url === null) throw new PaymentError("UNAVAILABLE");
      return { ...checkout, url: checkout.url };
    },

    async getCheckout(sessionId) {
      return answer(readCheckout, await call(() => stripe.checkout.sessions.retrieve(sessionId)));
    },

    parseEvent: (rawBody, signature) => parseSignedEvent(rawBody, signature, webhookSecret),
    readEvent: readStoredEvent,

    async createRefund({ partId, paymentIntentId, amountCents }) {
      const refund = await call(() =>
        stripe.refunds.create(
          {
            payment_intent: paymentIntentId,
            amount: amountCents,
            reason: "requested_by_customer",
            metadata: { refund_part_id: partId },
          },
          { idempotencyKey: `refundpart:${partId}` },
        ),
      );
      return answer(readRefund, refund);
    },

    // By the id we put in its metadata: Stripe's search doesn't cover refunds.
    async findRefund({ partId, paymentIntentId }) {
      const refunds = await all(
        (page) => stripe.refunds.list({ payment_intent: paymentIntentId, ...page }),
        readRefund,
      );
      return refunds.find((refund) => refund.partId === partId) ?? null;
    },

    async hasSavedMethod(customerId) {
      const page = await call(() => stripe.customers.listPaymentMethods(customerId, { limit: 1 }));
      return answer((value) => readPage(readId, value), page).items.length > 0;
    },

    async removeSavedMethods(customerId) {
      const ids = await all(
        (page) => stripe.customers.listPaymentMethods(customerId, page),
        readId,
      );
      for (const id of ids) await call(() => stripe.paymentMethods.detach(id));
    },
  };
}
