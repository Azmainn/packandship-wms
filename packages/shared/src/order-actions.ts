import { HOLD_REASONS, NOTE_BODY_MAX, noteBodySchema } from "@pns/domain/browser";
import { z } from "zod";

// Hold, release, cancel and the client's cancellation request (spec 0023). The web imports this
// one file (`@pns/shared/order-actions`). Every body is strict; who may send it, and whether the
// order's status allows it, are the server's rules.

/** In small letters, so one id is always the same text. */
const orderId = z.uuid().toLowerCase();
/** The `orderVersion` of the order the person saw. Another one means it changed since. */
const expectedVersion = z.number().int().min(1);
/** Off unless the person says so. */
const showToClient = z.boolean().optional();

/** Words a person may leave out: blank ones are none. The same rules as a note's text. */
const optionalWords = z
  .string()
  .transform((typed, ctx) => {
    const words = noteBodySchema.safeParse(typed);
    if (words.success) return words.data;
    if (words.error.issues.every(({ code }) => code === "too_small")) return undefined;
    ctx.addIssue({ code: "custom", message: "Too long, or holds a character we can't store" });
    return z.NEVER;
  })
  .optional();

/** The reasons a person can pick. A cancellation request has its own route. */
export const PICKED_HOLD_REASONS = z.enum(HOLD_REASONS).exclude(["cancellation_requested"]).options;

const holdFields = {
  reason: z.enum(PICKED_HOLD_REASONS),
  /** `other` needs it: `422 NOTE_REQUIRED`. */
  note: optionalWords,
  showToClient,
};
/** `POST /api/v1/orders/:id/hold` (AC-2). */
export const orderHoldInputSchema = z.strictObject({
  ...holdFields,
  expectedVersion: expectedVersion.optional(),
});
export type OrderHoldInput = z.output<typeof orderHoldInputSchema>;

/** `POST /api/v1/orders/:id/release` (AC-3). `showToClient` is about the note. */
export const orderReleaseInputSchema = z.strictObject({
  expectedVersion,
  note: optionalWords,
  showToClient,
});
export type OrderReleaseInput = z.output<typeof orderReleaseInputSchema>;

/**
 * `POST /api/v1/orders/:id/cancel` (AC-4, AC-6). Without a reason the words of the client's open
 * request are the reason; without a request it is `422 REASON_REQUIRED`.
 */
export const orderCancelInputSchema = z.strictObject({
  expectedVersion,
  reason: optionalWords,
  showToClient,
});
export type OrderCancelInput = z.output<typeof orderCancelInputSchema>;

/** `POST /api/v1/orders/:id/cancellation-request` (AC-5). The client always reads its own words. */
export const cancellationRequestInputSchema = z.strictObject({ message: noteBodySchema });
export type CancellationRequestInput = z.output<typeof cancellationRequestInputSchema>;

/** What the client reads before the reason of a declined request (AC-7). */
export const DECLINED_NOTE_PREFIX = "Cancellation declined: ";
/** The prefix and the reason are one note, which holds `NOTE_BODY_MAX`. */
export const DECLINE_REASON_MAX = NOTE_BODY_MAX - DECLINED_NOTE_PREFIX.length;

/** `POST /api/v1/orders/:id/cancellation-request/decline` (AC-7). */
export const cancellationDeclineInputSchema = z.strictObject({
  expectedVersion,
  reason: noteBodySchema.pipe(z.string().max(DECLINE_REASON_MAX)),
});
export type CancellationDeclineInput = z.output<typeof cancellationDeclineInputSchema>;

/** The most orders of one bulk action (AC-10). */
export const ORDER_BULK_MAX = 100;
const differentOrders = (ids: readonly string[]) => new Set(ids).size === ids.length;

/** `POST /api/v1/orders/bulk/hold`. */
export const orderBulkHoldInputSchema = z.strictObject({
  orderIds: z
    .array(orderId)
    .min(1)
    .max(ORDER_BULK_MAX)
    .refine(differentOrders, "Names an order twice"),
  ...holdFields,
});
export type OrderBulkHoldInput = z.output<typeof orderBulkHoldInputSchema>;

/** `POST /api/v1/orders/bulk/release`: each order with the version the person saw. */
export const orderBulkReleaseInputSchema = z.strictObject({
  orders: z
    .array(z.strictObject({ id: orderId, expectedVersion }))
    .min(1)
    .max(ORDER_BULK_MAX)
    .refine((orders) => differentOrders(orders.map(({ id }) => id)), "Names an order twice"),
});
export type OrderBulkReleaseInput = z.output<typeof orderBulkReleaseInputSchema>;

/** How one order of a bulk action ended. Everything but `ok` changed nothing. */
const ORDER_BULK_RESULTS = [
  "ok",
  "NOT_FOUND",
  "ILLEGAL_TRANSITION",
  "ORDER_VERSION_CONFLICT",
  /** An open cancellation request is confirmed or declined, never released. */
  "ORDER_CANCELLATION_PENDING",
  "ORDER_REQUEST_KEY_CONFLICT",
  /** Something failed on our side; the same request may be sent again. */
  "INTERNAL_ERROR",
  /** Left alone after too many failures in a row; the same request finishes the job. */
  "NOT_TRIED",
] as const;
export type OrderBulkResultCode = (typeof ORDER_BULK_RESULTS)[number];

/** The answer of both bulk routes: one row per order, in the order they were sent. */
export const orderBulkResultSchema = z.object({
  results: z.array(z.object({ orderId: z.uuid(), result: z.enum(ORDER_BULK_RESULTS) })),
});
export type OrderBulkResult = z.infer<typeof orderBulkResultSchema>;
