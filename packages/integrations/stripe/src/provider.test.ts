import { describe, expect, it } from "vitest";
import { PaymentError, type CheckoutInput } from "./port";
import { createStripeProvider } from "./provider";

// A made up key, put together here so that no scanner takes it for a real one.
const KEY = ["rk", "test", "madeup"].join("_");
const input: CheckoutInput = {
  topUpId: "topup-1",
  customerId: "cus_1",
  amountCents: 2_500,
  feeCents: 0,
  successUrl: "https://app.example/billing/top-ups/topup-1",
  cancelUrl: "https://app.example/billing",
  expiresAt: new Date("2027-01-01T12:31:00.900Z"),
  statementName: null,
  saveMethod: false,
};
const session = {
  id: "cs_test_1",
  object: "checkout.session",
  client_reference_id: "topup-1",
  status: "open",
  payment_status: "unpaid",
  amount_total: 2_500,
  currency: "usd",
  payment_intent: null,
  livemode: false,
  url: "https://checkout.stripe.com/c/pay/cs_test_1",
  customer_details: { email: "person@example.com" },
};
const refund = {
  id: "re_1",
  object: "refund",
  status: "pending",
  amount: 500,
  payment_intent: "pi_1",
  charge: "ch_1",
  metadata: { refund_part_id: "part-1" },
};

interface Sent {
  method: string;
  path: string;
  form: Record<string, string>;
  key: string | null;
}
type Reply = { status?: number; body: unknown } | "down";

/** Our adapter and Stripe's library, with these replies in place of Stripe. */
function stripe(...replies: Reply[]) {
  const sent: Sent[] = [];
  const answer: typeof fetch = (url, init) => {
    const at = new URL(url instanceof Request ? url.url : url);
    expect(at.origin).toBe("https://api.stripe.com");
    sent.push({
      method: init?.method ?? "GET",
      path: at.pathname + at.search,
      form: Object.fromEntries(new URLSearchParams((init?.body as string | undefined) ?? "")),
      key: new Headers(init?.headers).get("Idempotency-Key"),
    });
    const reply = replies.length > 1 ? replies.shift()! : replies[0]!;
    if (reply === "down") return Promise.reject(new TypeError("fetch failed"));
    return Promise.resolve(
      new Response(JSON.stringify(reply.body), {
        status: reply.status ?? 200,
        headers: { "content-type": "application/json", "request-id": "req_1" },
      }),
    );
  };
  const provider = createStripeProvider({
    secretKey: KEY,
    webhookSecret: "whsec_madeup",
    fetch: answer,
  });
  return { provider, sent };
}
const failure = (type: string, code = "x") => ({
  error: { type, code, message: `secret words about cus_1 and ${KEY}` },
});
const list = (items: object[], has_more: boolean) => ({
  body: { object: "list", data: items, has_more, url: "/v1/x" },
});
const codeOf = async (call: Promise<unknown>) => {
  const error: unknown = await call.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PaymentError);
  expect(JSON.stringify(error) + String((error as Error).stack)).not.toMatch(/secret words|cus_1/);
  expect((error as Error).cause).toBeUndefined();
  return (error as PaymentError).code;
};

describe("test mode only (AC-19)", () => {
  const make = (secretKey: string, webhookSecret = "whsec_madeup") =>
    createStripeProvider({ secretKey, webhookSecret });

  it("takes a full or a restricted test key", () => {
    for (const kind of ["sk", "rk"]) {
      expect(() => make([kind, "test", "madeup"].join("_"))).not.toThrow();
    }
  });

  it("refuses a live key and anything else, and never repeats it", () => {
    for (const key of [
      ["sk", "live", "madeup"].join("_"),
      ["rk", "live", "madeup"].join("_"),
      ["pk", "test", "madeup"].join("_"),
      ["sk", "test", ""].join("_"),
      ` ${KEY}`,
      `${KEY}\n`,
      `x${KEY}`,
      "",
    ]) {
      let message = "";
      try {
        make(key);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe("the Stripe key is not a test key");
    }
  });

  it("refuses a webhook secret of another shape", () => {
    for (const secret of ["", "whsec_", "madeup"])
      expect(() => make(KEY, secret)).toThrow(/whsec_/);
  });
});

describe("createCheckout (AC-9, AC-10, AC-17, AC-18)", () => {
  it("sends the amount, our id and the addresses, and nothing else", async () => {
    const { provider, sent } = stripe({ body: session });
    expect(await provider.createCheckout(input)).toEqual({
      sessionId: "cs_test_1",
      topUpId: "topup-1",
      status: "open",
      paymentStatus: "unpaid",
      totalCents: 2_500,
      currency: "usd",
      paymentIntentId: null,
      livemode: false,
      url: session.url,
    });
    expect(sent).toEqual([
      {
        method: "POST",
        path: "/v1/checkout/sessions",
        key: "topup:topup-1",
        form: {
          mode: "payment",
          customer: "cus_1",
          client_reference_id: "topup-1",
          "metadata[topup_id]": "topup-1",
          "line_items[0][quantity]": "1",
          "line_items[0][price_data][currency]": "usd",
          "line_items[0][price_data][unit_amount]": "2500",
          "line_items[0][price_data][product_data][name]": "Postage balance",
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          expires_at: String(Date.UTC(2027, 0, 1, 12, 31) / 1000),
          "payment_intent_data[metadata][topup_id]": "topup-1",
          integration_identifier: expect.stringMatching(/^pns-wallet-topup-[a-z]{8}$/) as string,
        },
      },
    ]);
  });

  it("adds the fee as its own line, the name on the statement and the saved card when asked", async () => {
    const { provider, sent } = stripe({ body: session });
    await provider.createCheckout({
      ...input,
      feeCents: 105,
      statementName: "ACME 3PL",
      saveMethod: true,
    });
    expect(sent[0]!.form).toMatchObject({
      "line_items[0][price_data][unit_amount]": "2500",
      "line_items[1][quantity]": "1",
      "line_items[1][price_data][currency]": "usd",
      "line_items[1][price_data][unit_amount]": "105",
      "line_items[1][price_data][product_data][name]": "Card processing fee",
      "payment_intent_data[statement_descriptor_suffix]": "ACME 3PL",
      "payment_intent_data[setup_future_usage]": "off_session",
    });
  });

  it("counts an answer with no page address as no answer", async () => {
    const { provider } = stripe({ body: { ...session, url: null } });
    expect(await codeOf(provider.createCheckout(input))).toBe("UNAVAILABLE");
  });
});

describe("the other calls", () => {
  it("makes one customer per wallet", async () => {
    const { provider, sent } = stripe({ body: { id: "cus_9", object: "customer" } });
    expect(await provider.ensureCustomer({ walletId: "w1", name: "Acme" })).toEqual({
      customerId: "cus_9",
    });
    expect(sent).toEqual([
      {
        method: "POST",
        path: "/v1/customers",
        key: "customer:w1",
        form: { name: "Acme", "metadata[wallet_id]": "w1" },
      },
    ]);
  });

  it("reads a checkout", async () => {
    const paid = { ...session, status: "complete", payment_status: "paid", url: null };
    const { provider, sent } = stripe({ body: { ...paid, payment_intent: "pi_1" } });
    expect(await provider.getCheckout("cs_test_1")).toMatchObject({
      status: "complete",
      paymentStatus: "paid",
      paymentIntentId: "pi_1",
      url: null,
    });
    expect(sent).toMatchObject([{ method: "GET", path: "/v1/checkout/sessions/cs_test_1" }]);
  });

  it("refunds a part of a payment under the part's own key (AC-27)", async () => {
    const { provider, sent } = stripe({ body: refund });
    expect(
      await provider.createRefund({ partId: "part-1", paymentIntentId: "pi_1", amountCents: 500 }),
    ).toEqual({
      refundId: "re_1",
      partId: "part-1",
      status: "pending",
      amountCents: 500,
      paymentIntentId: "pi_1",
      chargeId: "ch_1",
      failureReason: null,
    });
    expect(sent).toEqual([
      {
        method: "POST",
        path: "/v1/refunds",
        key: "refundpart:part-1",
        form: {
          payment_intent: "pi_1",
          amount: "500",
          reason: "requested_by_customer",
          "metadata[refund_part_id]": "part-1",
        },
      },
    ]);
  });

  it("finds the refund of one part among all of the payment, page after page", async () => {
    const other = { ...refund, id: "re_0", metadata: {} };
    const ask = { partId: "part-1", paymentIntentId: "pi_1" };
    const { provider, sent } = stripe(list([other], true), list([refund], false));
    expect(await provider.findRefund(ask)).toMatchObject({ refundId: "re_1", partId: "part-1" });
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /v1/refunds?payment_intent=pi_1&limit=100",
      "GET /v1/refunds?payment_intent=pi_1&limit=100&starting_after=re_0",
    ]);
    expect(await stripe(list([other], false)).provider.findRefund(ask)).toBeNull();
  });

  it("counts an answer of another shape as no answer", async () => {
    const none = { body: { object: "customer" } };
    const wallet = { walletId: "w1", name: "Acme" };
    const ask = { partId: "p", paymentIntentId: "pi_1" };
    for (const call of [
      () => stripe(none).provider.ensureCustomer(wallet),
      () => stripe({ body: { id: "" } }).provider.ensureCustomer(wallet),
      () => stripe(none).provider.hasSavedMethod("cus_1"),
      () => stripe(none).provider.removeSavedMethods("cus_1"),
      () => stripe(list([], true)).provider.removeSavedMethods("cus_1"),
      () => stripe(none).provider.findRefund(ask),
      () => stripe(list([{ id: "re_1" }], false)).provider.findRefund(ask),
    ]) {
      expect(await codeOf(call()), String(call)).toBe("UNAVAILABLE");
    }
  });

  it("says whether a method is saved, and detaches every one, page after page (AC-17)", async () => {
    const methods = (ids: string[], more: boolean) =>
      list(
        ids.map((id) => ({ id })),
        more,
      );
    expect(await stripe(methods(["pm_1"], true)).provider.hasSavedMethod("cus_1")).toBe(true);
    expect(await stripe(methods([], false)).provider.hasSavedMethod("cus_1")).toBe(false);

    const { provider, sent } = stripe(methods(["pm_1", "pm_2"], true), methods(["pm_3"], false), {
      body: { id: "pm" },
    });
    await provider.removeSavedMethods("cus_1");
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /v1/customers/cus_1/payment_methods?limit=100",
      "GET /v1/customers/cus_1/payment_methods?limit=100&starting_after=pm_2",
      "POST /v1/payment_methods/pm_1/detach",
      "POST /v1/payment_methods/pm_2/detach",
      "POST /v1/payment_methods/pm_3/detach",
    ]);
  });
});

describe("a call that fails (AC-27)", () => {
  const send = (...replies: Reply[]) => {
    const { provider, sent } = stripe(...replies);
    const call = provider.createRefund({ partId: "p", paymentIntentId: "pi_1", amountCents: 5 });
    return { call, sent };
  };

  it("is a definite no only when Stripe did nothing", async () => {
    for (const status of [400, 402, 404]) {
      const { call } = send({ status, body: failure("invalid_request_error") });
      expect(await codeOf(call), String(status)).toBe("REFUSED");
    }
  });

  it("carries Stripe's own code and the id of the call, for logs", async () => {
    const { call } = send({
      status: 400,
      body: failure("invalid_request_error", "charge_already_refunded"),
    });
    await expect(call).rejects.toMatchObject({
      code: "REFUSED",
      detail: { reason: "charge_already_refunded", requestId: "req_1" },
    });
  });

  it("is no definite answer otherwise", async () => {
    for (const status of [401, 403, 409, 424, 429, 500, 503]) {
      const { call } = send({ status, body: failure("api_error") });
      expect(await codeOf(call), String(status)).toBe("UNAVAILABLE");
    }
    // The key was used with other values, so an earlier call may have worked.
    const reused = send({ status: 400, body: failure("idempotency_error") });
    expect(await codeOf(reused.call)).toBe("UNAVAILABLE");
    expect(await codeOf(send("down").call)).toBe("UNAVAILABLE");
    expect(await codeOf(send({ body: { id: "re_1" } }).call)).toBe("UNAVAILABLE");
  });

  it("is sent once more under the same key when no answer came", async () => {
    const { call, sent } = send("down", { body: refund });
    expect(await call).toMatchObject({ refundId: "re_1" });
    expect(sent.map(({ key }) => key)).toEqual(["refundpart:p", "refundpart:p"]);
  });
});
