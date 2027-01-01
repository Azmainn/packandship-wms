import Stripe from "stripe";
import { z } from "zod";
import {
  type Checkout,
  type Dispute,
  PaymentError,
  type PaymentEvent,
  type PaymentEventObject,
  type Refund,
} from "./port";

/** Stripe's own default, in seconds (AC-14). */
const TOLERANCE_S = 300;

const cents = z.number().int();
/** An id, or the whole object when it came along. */
const ref = z
  .union([z.string(), z.object({ id: z.string() }).transform(({ id }) => id)])
  .nullish()
  .transform((id) => id ?? null);

const checkoutSchema = z.object({
  id: z.string(),
  client_reference_id: z.string().nullable(),
  status: z.enum(["open", "complete", "expired"]).nullable(),
  payment_status: z.enum(["paid", "unpaid", "no_payment_required"]),
  amount_total: cents.nullable(),
  currency: z.string().nullable(),
  payment_intent: ref,
  livemode: z.boolean(),
  url: z.string().nullish(),
});

const refundSchema = z.object({
  id: z.string(),
  status: z.enum(["pending", "requires_action", "succeeded", "failed", "canceled"]).nullable(),
  amount: cents,
  payment_intent: ref,
  charge: ref,
  metadata: z.record(z.string(), z.string()).nullish(),
  failure_reason: z.string().nullish(),
});

const date = z
  .number()
  .int()
  .transform((seconds) => new Date(seconds * 1000));

const disputeSchema = z.object({
  id: z.string(),
  status: z.string(),
  amount: cents,
  payment_intent: ref,
  charge: ref,
  reason: z.string(),
  created: date,
  evidence_details: z.object({ due_by: date.nullish() }).nullish(),
});

const customerSchema = z.object({ id: z.string().startsWith("cus_") });

const idSchema = z.looseObject({ id: z.string().min(1) });

const pageSchema = z
  .object({ data: z.array(idSchema), has_more: z.boolean() })
  // The next page starts after the last one.
  .refine(({ data, has_more }) => data.length > 0 || !has_more);

const fraudWarningSchema = z.object({ payment_intent: ref, charge: ref });

const eventSchema = z.object({
  id: z.string(),
  type: z.string(),
  api_version: z.string().nullish(),
  livemode: z.boolean(),
  data: z.object({ object: z.looseObject({ id: z.string().optional() }) }),
});

/** Zod's own error quotes the field's rule, never the value; still, a code is all that leaves. */
function read<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new PaymentError("BAD_ANSWER");
  return parsed.data;
}

export function readCheckout(value: unknown): Checkout {
  const session = read(checkoutSchema, value);
  return {
    sessionId: session.id,
    topUpId: session.client_reference_id,
    status: session.status,
    paymentStatus: session.payment_status,
    totalCents: session.amount_total,
    currency: session.currency,
    paymentIntentId: session.payment_intent,
    livemode: session.livemode,
    url: session.url ?? null,
  };
}

export function readRefund(value: unknown): Refund {
  const refund = read(refundSchema, value);
  return {
    refundId: refund.id,
    partId: refund.metadata?.refund_part_id ?? null,
    status: refund.status,
    amountCents: refund.amount,
    paymentIntentId: refund.payment_intent,
    chargeId: refund.charge,
    failureReason: refund.failure_reason ?? null,
  };
}

export const readCustomerId = (value: unknown): string => read(customerSchema, value).id;

/** One page of a list, and the id its next page starts after. */
export function readPage<T>(
  readItem: (value: unknown) => T,
  value: unknown,
): { items: T[]; next: string | null } {
  const { data, has_more } = read(pageSchema, value);
  return { items: data.map(readItem), next: has_more ? data.at(-1)!.id : null };
}

export const readId = (value: unknown): string => read(idSchema, value).id;

function readDispute(value: unknown): Dispute {
  const dispute = read(disputeSchema, value);
  return {
    disputeId: dispute.id,
    status: dispute.status,
    amountCents: dispute.amount,
    paymentIntentId: dispute.payment_intent,
    chargeId: dispute.charge,
    reason: dispute.reason,
    createdAt: dispute.created,
    evidenceDueBy: dispute.evidence_details?.due_by ?? null,
  };
}

/** What an event of one of the thirteen types we subscribe to is about (spec 0030). */
function readObject(type: string, value: unknown): PaymentEventObject {
  switch (type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
    case "checkout.session.async_payment_failed":
    case "checkout.session.expired":
      return { kind: "checkout", checkout: readCheckout(value) };
    case "charge.dispute.created":
    case "charge.dispute.updated":
    case "charge.dispute.closed":
    case "charge.dispute.funds_withdrawn":
    case "charge.dispute.funds_reinstated":
      return { kind: "dispute", dispute: readDispute(value) };
    case "refund.created":
    case "refund.updated":
    case "refund.failed":
      return { kind: "refund", refund: readRefund(value) };
    case "radar.early_fraud_warning.created": {
      const warning = read(fraudWarningSchema, value);
      return {
        kind: "fraud_warning",
        paymentIntentId: warning.payment_intent,
        chargeId: warning.charge,
      };
    }
    default:
      return { kind: "other" };
  }
}

/** Stripe's own check of the raw body, its signature and its age. */
export function parseSignedEvent(
  rawBody: Buffer,
  signature: string | undefined,
  webhookSecret: string,
): PaymentEvent {
  let event: unknown;
  try {
    event = Stripe.webhooks.constructEvent(rawBody, signature ?? "", webhookSecret, TOLERANCE_S);
  } catch {
    // Its error holds the whole body.
    throw new PaymentError("BAD_SIGNATURE");
  }
  const { id, type, api_version, livemode, data } = read(eventSchema, event);
  return {
    eventId: id,
    type,
    apiVersion: api_version ?? null,
    livemode,
    objectId: data.object.id ?? null,
  };
}

export function readStoredEvent(rawBody: string): PaymentEventObject {
  let event: unknown;
  try {
    event = JSON.parse(rawBody);
  } catch {
    throw new PaymentError("BAD_ANSWER");
  }
  const { type, data } = read(eventSchema, event);
  return readObject(type, data.object);
}
