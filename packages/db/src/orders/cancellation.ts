import type { HoldReason } from "@pns/domain";
import { DECLINED_NOTE_PREFIX } from "@pns/shared";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type { Tx } from "../database";
import type { DataProtection } from "../protection";
import { orderEvents, orders } from "../schema";
import { applyOrderCommand } from "./command";
import type { OrderRow } from "./create";
import {
  OrderNotFoundError,
  OrderRequestKeyConflictError,
  OrderVersionConflictError,
} from "./errors";
import { lockOrder } from "./facts";
import { addOrderNote, type CommandNote, readOrderNotes } from "./notes";

/** What staff asked of an order does not fit its cancellation request (spec 0023). */
export class CancellationRefusedError extends Error {
  constructor(
    readonly code:
      | "REASON_REQUIRED" // No reason typed, and no open request whose words can be read.
      | "NO_OPEN_REQUEST"
      | "ORDER_CANCELLATION_PENDING", // Only a confirm or a decline ends an open request.
  ) {
    super(`Cancellation refused: ${code}`);
    this.name = "CancellationRefusedError";
  }
}

/** Every answer names the version the person saw and one key per intent. */
interface AnswerInput {
  orderId: string;
  expectedVersion: number;
  /** Starts with the action's name: keys are shared per order. */
  requestKey: string;
}

const RETURNED_HOLD_NOTE = "Hold put back after a declined cancellation request";
const NOTES_PAGE = 100;

/**
 * The newest hold when no release came after it, and the hold it took the place of, both before
 * `beforeVersion` when given. Only a cancellation request ever replaces a hold.
 *
 * A hold that a decline put back is still the hold it was before the request, so `replaced` is
 * the first one of such a row: its time and its person count (Ayaz, 28 Dec 2026). The decline
 * wrote it in one transaction with its release, which nothing else does.
 */
async function standingHold(tx: Tx, orderId: string, beforeVersion?: number) {
  const events = await tx
    .select({
      id: orderEvents.id,
      command: orderEvents.command,
      reason: orderEvents.reasonCode,
      by: orderEvents.actorUserId,
      xactId: orderEvents.xactId,
    })
    .from(orderEvents)
    .where(
      and(
        eq(orderEvents.orderId, orderId),
        inArray(orderEvents.command, ["hold", "release"]),
        beforeVersion === undefined ? undefined : lt(orderEvents.orderVersion, beforeVersion),
      ),
    )
    .orderBy(desc(orderEvents.orderVersion));
  const holdAt = (i: number) => {
    const event = events[i];
    return event?.command === "hold" && event.reason !== null
      ? { id: event.id, reason: event.reason, by: event.by }
      : null;
  };
  // Behind a hold that was put back stand its release, the declined request and the hold before.
  let first = 1;
  while (holdAt(first) && events[first + 1]?.xactId === events[first]!.xactId) first += 3;
  return { reason: holdAt(0)?.reason ?? null, replaced: holdAt(first) };
}

/** The reason of the hold that declining the order's open request would put back; null for none. */
export async function replacedHoldReason(tx: Tx, orderId: string): Promise<HoldReason | null> {
  const { reason, replaced } = await standingHold(tx, orderId);
  return reason === "cancellation_requested" ? (replaced?.reason ?? null) : null;
}

/** The words of the order's newest request; undefined when they can't be read. */
async function requestWords(tx: Tx, dp: DataProtection, orderId: string) {
  let after: { at: string; id: string } | undefined;
  for (;;) {
    const page = await readOrderNotes(tx, dp, {
      orderId,
      audience: "staff",
      after,
      limit: NOTES_PAGE,
    });
    const request = page.find(({ type }) => type === "cancellation_request");
    if (request) return request.text ?? undefined;
    if (page.length < NOTES_PAGE) return undefined;
    after = page.at(-1);
  }
}

const findByKey = async (tx: Tx, orderId: string, requestKey: string) => {
  const [event] = await tx
    .select()
    .from(orderEvents)
    .where(and(eq(orderEvents.orderId, orderId), eq(orderEvents.requestKey, requestKey)));
  return event;
};

/**
 * Releases an order from hold (spec 0023 AC-3), never one with an open cancellation request: the
 * client is owed an answer, and an earlier hold would be lost (Ayaz, 28 Dec 2026). A repeat and
 * an old version answer first. The caller checks `orders.release`.
 */
export async function releaseOrder(
  tx: Tx,
  dp: DataProtection,
  input: AnswerInput & { note?: CommandNote | undefined },
): Promise<{ order: OrderRow; repeated: boolean }> {
  const { orderId, expectedVersion, requestKey, note } = input;
  const locked = await lockOrder(tx, orderId);
  if (
    locked?.holdReason === "cancellation_requested" &&
    expectedVersion === locked.orderVersion &&
    !(await findByKey(tx, locked.id, requestKey))
  ) {
    throw new CancellationRefusedError("ORDER_CANCELLATION_PENDING");
  }
  return applyOrderCommand(
    tx,
    { orderId, command: { type: "release" }, expectedVersion, requestKey, note },
    dp,
  );
}

/**
 * Cancels an order (spec 0023 AC-4), and so confirms a client's request (AC-6): with no `reason`
 * the words of the open request are the reason. Also on a repeat, when the order is cancelled
 * and nothing is open any more. The caller checks `orders.cancel`.
 */
export async function cancelOrder(
  tx: Tx,
  dp: DataProtection,
  input: AnswerInput & { reason?: string | undefined; visibleToClient?: boolean | undefined },
): Promise<{ order: OrderRow; repeated: boolean }> {
  const { orderId, expectedVersion, requestKey, visibleToClient } = input;
  let body = input.reason;
  if (body === undefined) {
    const locked = await lockOrder(tx, orderId);
    if (!locked) throw new OrderNotFoundError();
    const first = await findByKey(tx, locked.id, requestKey);
    const { reason } = first
      ? await standingHold(tx, locked.id, first.orderVersion)
      : { reason: locked.holdReason };
    if (reason === "cancellation_requested") body = await requestWords(tx, dp, locked.id);
    if (body === undefined) {
      // The first try had words of its own, and a repeat sends what was sent before.
      if (first) throw new OrderRequestKeyConflictError();
      if (expectedVersion !== locked.orderVersion) {
        throw new OrderVersionConflictError(locked.orderVersion);
      }
      throw new CancellationRefusedError("REASON_REQUIRED");
    }
  }
  return applyOrderCommand(
    tx,
    {
      orderId,
      command: { type: "cancel" },
      expectedVersion,
      requestKey,
      note: { body, visibleToClient },
    },
    dp,
  );
}

/**
 * Declines a client's cancellation request (spec 0023 AC-7), in the caller's transaction. The
 * order is released, and held again for its earlier reason when the request had taken the place
 * of one: a problem no check sees, such as a fraud check, may still be open. That hold keeps its
 * time and the person who placed it; the history says who declined. The client reads why. A repeated key writes nothing. The caller checks `orders.cancel`.
 */
export async function declineCancellation(
  tx: Tx,
  dp: DataProtection,
  input: AnswerInput & { reason: string },
): Promise<{ order: OrderRow; repeated: boolean }> {
  const { orderId, expectedVersion, requestKey, reason } = input;
  const locked = await lockOrder(tx, orderId);
  if (!locked) throw new OrderNotFoundError();
  // The key is on the release and on the client's note, which compares the reason on a repeat.
  const tellClient = () =>
    addOrderNote(tx, dp, {
      orderId: locked.id,
      type: "customer_issue",
      body: `${DECLINED_NOTE_PREFIX}${reason}`,
      visibleToClient: true,
      requestKey,
    });
  if (await findByKey(tx, locked.id, requestKey)) {
    await tellClient();
    return { order: locked, repeated: true };
  }
  if (expectedVersion !== locked.orderVersion) {
    throw new OrderVersionConflictError(locked.orderVersion);
  }
  if (locked.holdReason !== "cancellation_requested") {
    throw new CancellationRefusedError("NO_OPEN_REQUEST");
  }
  const { replaced } = await standingHold(tx, locked.id);
  let { order } = await applyOrderCommand(tx, {
    orderId: locked.id,
    command: { type: "release" },
    expectedVersion,
    requestKey,
  });
  if (replaced !== null) {
    await applyOrderCommand(
      tx,
      {
        orderId: locked.id,
        command: { type: "hold", reason: replaced.reason },
        note: { body: RETURNED_HOLD_NOTE, visibleToClient: false },
      },
      dp,
    );
    // Copied by the database: a `Date` drops the microseconds.
    const [kept] = await tx
      .update(orders)
      .set({
        heldAt: sql`(select e.occurred_at from order_events e where e.id = ${replaced.id})`,
        heldBy: replaced.by,
      })
      .where(eq(orders.id, locked.id))
      .returning();
    if (!kept) throw new Error("order update returned no row");
    order = kept;
  }
  await tellClient();
  return { order, repeated: false };
}
