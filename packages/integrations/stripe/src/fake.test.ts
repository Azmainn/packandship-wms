import { beforeEach, describe, expect, it } from "vitest";
import { FakeStripe } from "./fake";
import type { CheckoutInput } from "./port";

const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000);

// The fake stands in for Stripe in every later test, so its own rules are checked here.
let fake: FakeStripe;
let input: CheckoutInput;
beforeEach(async () => {
  fake = new FakeStripe();
  const { customerId } = await fake.ensureCustomer({ walletId: "w1", name: "Acme" });
  input = {
    topUpId: "topup-1",
    customerId,
    amountCents: 2_500,
    feeCents: 105,
    successUrl: "https://app.example/ok",
    cancelUrl: "https://app.example/back",
    expiresAt: inMinutes(35),
    statementName: null,
    saveMethod: false,
  };
});
const refused = { code: "REFUSED" };
const unavailable = { code: "UNAVAILABLE" };
const paidPayment = async () => {
  const { sessionId } = await fake.createCheckout(input);
  fake.pay(sessionId);
  return (await fake.getCheckout(sessionId)).paymentIntentId!;
};

describe("FakeStripe", () => {
  it("takes a top up from the page to a signed event", async () => {
    const { sessionId, url, totalCents } = await fake.createCheckout(input);
    expect(url).toContain(sessionId);
    expect(totalCents).toBe(2_605);
    fake.pay(sessionId);
    const { rawBody, signature } = fake.webhook(
      "checkout.session.completed",
      fake.sessions.get(sessionId)!,
    );
    expect(fake.parseEvent(rawBody, signature).objectId).toBe(sessionId);
    expect(fake.readEvent(rawBody.toString())).toMatchObject({
      kind: "checkout",
      checkout: { topUpId: "topup-1", status: "complete", paymentStatus: "paid", url: null },
    });
  });

  it("settles a late payment, and expires an open page only", async () => {
    const { sessionId } = await fake.createCheckout(input);
    fake.pay(sessionId, "unpaid");
    expect(await fake.getCheckout(sessionId)).toMatchObject({
      status: "complete",
      paymentStatus: "unpaid",
    });
    fake.pay(sessionId);
    expect((await fake.getCheckout(sessionId)).paymentStatus).toBe("paid");
    expect(() => fake.pay(sessionId)).toThrow();
    expect(() => fake.expire(sessionId)).toThrow();

    const other = await fake.createCheckout({ ...input, topUpId: "topup-2" });
    fake.expire(other.sessionId);
    expect(await fake.getCheckout(other.sessionId)).toMatchObject({ status: "expired", url: null });
    expect(() => fake.pay(other.sessionId)).toThrow();
  });

  it("answers the same key with the same thing, and other values with no answer", async () => {
    const [a, b] = await Promise.all([fake.createCheckout(input), fake.createCheckout(input)]);
    expect(a.sessionId).toBe(b.sessionId);
    expect(fake.sessions.size).toBe(1);
    await expect(fake.createCheckout({ ...input, amountCents: 1 })).rejects.toMatchObject(
      unavailable,
    );
  });

  it("refuses a page that Stripe refuses", async () => {
    let made = 0;
    const tryWith = (over: Partial<CheckoutInput>) =>
      fake.createCheckout({ ...input, topUpId: `try-${++made}`, ...over });
    for (const over of [
      { expiresAt: new Date() },
      // Exactly 30 minutes is less by the time the call arrives.
      { expiresAt: inMinutes(30) },
      { expiresAt: inMinutes(24 * 60 + 1) },
      { statementName: "2468" },
      { statementName: "  " },
      { statementName: "ACME*3PL" },
      { statementName: "A".repeat(23) },
      { amountCents: 49, feeCents: 0 },
      { customerId: "cus_none" },
    ]) {
      await expect(tryWith(over), JSON.stringify(over)).rejects.toMatchObject(refused);
    }
    expect(fake.sessions.size).toBe(0);
    for (const over of [
      { expiresAt: inMinutes(31) },
      { statementName: "ACME 3PL" },
      // The lowest charge is about the whole payment, so a small fee line is fine.
      { amountCents: 2_500, feeCents: 30 },
      { amountCents: 49, feeCents: 1 },
    ]) {
      await expect(tryWith(over), JSON.stringify(over)).resolves.toBeTruthy();
    }
  });

  it("repeats an open page under its key, though its expiry is now under 30 minutes", async () => {
    const first = await fake.createCheckout(input);
    fake.passTime(20 * 60_000);
    expect(await fake.createCheckout(input)).toEqual(first);
    await expect(fake.createCheckout({ ...input, topUpId: "topup-2" })).rejects.toMatchObject(
      refused,
    );
  });

  it("forgets a key after 24 hours: the same refund goes out again, unless looked up", async () => {
    const paymentIntentId = await paidPayment();
    const part = { partId: "p1", paymentIntentId, amountCents: 500 };
    expect(await fake.findRefund(part)).toBeNull();
    fake.failNext = "lostAnswer";
    await expect(fake.createRefund(part)).rejects.toMatchObject(unavailable);
    fake.passTime(23 * 3_600_000);
    const sent = await fake.createRefund(part);
    expect(await fake.findRefund(part)).toEqual(sent);
    expect(await fake.findRefund({ ...part, partId: "p2" })).toBeNull();
    fake.passTime(3_600_000);
    expect((await fake.createRefund(part)).refundId).not.toBe(sent.refundId);
    expect(fake.refunds.size).toBe(2);
  });

  it("refuses a full refund again after 24 hours, though the first one went out", async () => {
    const paymentIntentId = await paidPayment();
    const part = { partId: "p1", paymentIntentId, amountCents: 2_605 };
    const sent = await fake.createRefund(part);
    fake.passTime(24 * 3_600_000);
    await expect(fake.createRefund(part)).rejects.toMatchObject(refused);
    expect(await fake.findRefund(part)).toEqual(sent);
  });

  it("never refunds more than was paid, nor twice for one part", async () => {
    const paymentIntentId = await paidPayment();
    const part = { partId: "p1", paymentIntentId, amountCents: 2_000 };
    const first = await fake.createRefund(part);
    expect(await fake.createRefund(part)).toEqual(first);
    await expect(fake.createRefund({ ...part, partId: "p2" })).rejects.toMatchObject(refused);
    fake.refunds.get(first.refundId)!.status = "failed";
    await expect(fake.createRefund({ ...part, partId: "p3" })).resolves.toBeTruthy();
    await expect(
      fake.createRefund({ ...part, partId: "p4", paymentIntentId: "pi_none" }),
    ).rejects.toMatchObject(refused);
  });

  it("loses an answer on request: the call worked, and a repeat shows it", async () => {
    const paymentIntentId = await paidPayment();
    const part = { partId: "p1", paymentIntentId, amountCents: 500 };
    fake.failNext = "lostAnswer";
    await expect(fake.createRefund(part)).rejects.toMatchObject(unavailable);
    expect(fake.refunds.size).toBe(1);
    await fake.createRefund(part);
    expect(fake.refunds.size).toBe(1);
    expect(fake.calls.refund).toBe(2);

    fake.failNext = "REFUSED";
    await expect(fake.createRefund({ ...part, partId: "p2" })).rejects.toMatchObject(refused);
    expect(fake.refunds.size).toBe(1);
  });

  it("saves a payment method only with the opt in, and forgets it", async () => {
    await paidPayment();
    expect(await fake.hasSavedMethod(input.customerId)).toBe(false);
    const { sessionId } = await fake.createCheckout({
      ...input,
      topUpId: "topup-2",
      saveMethod: true,
    });
    fake.pay(sessionId);
    expect(await fake.hasSavedMethod(input.customerId)).toBe(true);
    await fake.removeSavedMethods(input.customerId);
    expect(await fake.hasSavedMethod(input.customerId)).toBe(false);
  });
});
