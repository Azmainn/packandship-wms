import Stripe from "stripe";
import { describe, expect, it } from "vitest";
import { FakeStripe } from "./fake";
import { PaymentError } from "./port";
import { createStripeProvider } from "./provider";

const fake = new FakeStripe();
const real = createStripeProvider({
  secretKey: ["sk", "test", "madeup"].join("_"),
  webhookSecret: fake.webhookSecret,
});
const session = {
  id: "cs_test_1",
  client_reference_id: "topup-1",
  status: "complete",
  payment_status: "paid",
  amount_total: 2_500,
  currency: "usd",
  payment_intent: "pi_1",
  livemode: false,
  url: null,
};
const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(PaymentError);
    expect((error as Error).message).not.toContain("topup-1");
    return (error as PaymentError).code;
  }
  return null;
};

describe("parseEvent: who sent it (AC-14)", () => {
  const type = "checkout.session.completed";

  it("takes what Stripe signed, and says what it is without its contents", () => {
    const { rawBody, signature } = fake.webhook(type, session);
    expect(real.parseEvent(rawBody, signature)).toEqual({
      eventId: expect.stringMatching(/^evt_/) as string,
      type,
      apiVersion: "fake",
      livemode: false,
      objectId: "cs_test_1",
    });
  });

  it("refuses a changed body, another secret, and a missing or broken signature", () => {
    const { rawBody, signature } = fake.webhook(type, session);
    const changed = Buffer.from(rawBody.toString().replace("2500", "9900"));
    expect(code(() => real.parseEvent(changed, signature))).toBe("BAD_SIGNATURE");
    const spaced = Buffer.from(JSON.stringify(JSON.parse(rawBody.toString()), null, 1));
    expect(code(() => real.parseEvent(spaced, signature))).toBe("BAD_SIGNATURE");
    const other = Stripe.webhooks.generateTestHeaderString({
      payload: rawBody.toString(),
      secret: "whsec_other",
    });
    for (const header of [other, undefined, "", "t=1,v1=", "nonsense"]) {
      expect(code(() => real.parseEvent(rawBody, header))).toBe("BAD_SIGNATURE");
    }
  });

  it("refuses one signed more than 5 minutes ago, and takes one just inside", () => {
    const at = (seconds: number) =>
      fake.webhook(type, session, { signedAt: new Date(Date.now() - seconds * 1000) });
    const old = at(310);
    expect(code(() => real.parseEvent(old.rawBody, old.signature))).toBe("BAD_SIGNATURE");
    const recent = at(280);
    expect(real.parseEvent(recent.rawBody, recent.signature).type).toBe(type);
  });

  it("tells a live event, which is never processed (AC-19)", () => {
    const { rawBody, signature } = fake.webhook(type, session, { livemode: true });
    expect(real.parseEvent(rawBody, signature).livemode).toBe(true);
  });

  it("says so when a signed body is no event", () => {
    const body = JSON.stringify({ hello: 1 });
    const signature = Stripe.webhooks.generateTestHeaderString({
      payload: body,
      secret: fake.webhookSecret,
    });
    expect(code(() => real.parseEvent(Buffer.from(body), signature))).toBe("BAD_ANSWER");
  });

  it("takes a type we do not handle, also with no id in its object", () => {
    const { rawBody, signature } = fake.webhook("balance.available", { amount: 1 });
    expect(real.parseEvent(rawBody, signature)).toMatchObject({
      type: "balance.available",
      objectId: null,
    });
    expect(real.readEvent(rawBody.toString())).toEqual({ kind: "other" });
  });
});

describe("readEvent: what it says (AC-11 to AC-13, AC-21, AC-28)", () => {
  const readOf = (type: string, object: object) =>
    real.readEvent(fake.webhook(type, object).rawBody.toString());

  it("reads the four checkout events", () => {
    for (const type of [
      "checkout.session.completed",
      "checkout.session.async_payment_succeeded",
      "checkout.session.async_payment_failed",
      "checkout.session.expired",
    ]) {
      expect(readOf(type, session), type).toEqual({
        kind: "checkout",
        checkout: {
          sessionId: "cs_test_1",
          topUpId: "topup-1",
          status: "complete",
          paymentStatus: "paid",
          totalCents: 2_500,
          currency: "usd",
          paymentIntentId: "pi_1",
          livemode: false,
          url: null,
        },
      });
    }
  });

  it("reads the five dispute events, with any status Stripe may give", () => {
    for (const type of ["created", "updated", "closed", "funds_withdrawn", "funds_reinstated"]) {
      const dispute = fake.dispute("pi_1", 900, "warning_needs_response");
      expect(readOf(`charge.dispute.${type}`, dispute), type).toEqual({
        kind: "dispute",
        dispute: {
          disputeId: dispute.id,
          reason: "fraudulent",
          createdAt: new Date(dispute.created * 1000),
          evidenceDueBy: new Date(dispute.evidence_details.due_by! * 1000),
          status: "warning_needs_response",
          amountCents: 900,
          paymentIntentId: "pi_1",
          chargeId: "ch_1",
        },
      });
    }
  });

  it("reads the three refund events, also of a refund made by hand", () => {
    const byHand = {
      id: "re_1",
      status: "failed",
      amount: 5,
      payment_intent: null,
      charge: "ch_1",
    };
    for (const type of ["refund.created", "refund.updated", "refund.failed"]) {
      expect(readOf(type, { ...byHand, metadata: {}, failure_reason: "declined" }), type).toEqual({
        kind: "refund",
        refund: {
          refundId: "re_1",
          partId: null,
          status: "failed",
          amountCents: 5,
          paymentIntentId: null,
          chargeId: "ch_1",
          failureReason: "declined",
        },
      });
    }
  });

  it("reads an early fraud warning, and a payment that came as a whole object", () => {
    expect(
      readOf("radar.early_fraud_warning.created", {
        id: "issfr_1",
        charge: "ch_1",
        payment_intent: { id: "pi_1" },
      }),
    ).toEqual({ kind: "fraud_warning", paymentIntentId: "pi_1", chargeId: "ch_1" });
  });

  it("says so when it can't read one", () => {
    expect(code(() => readOf("checkout.session.completed", { id: "cs_test_1" }))).toBe(
      "BAD_ANSWER",
    );
    expect(code(() => real.readEvent("not json"))).toBe("BAD_ANSWER");
    expect(code(() => real.readEvent("{}"))).toBe("BAD_ANSWER");
  });
});
