import { checkAddress, EARLY_ORDER_STATUSES, type OrderStatus } from "@pns/domain";
import { eq } from "drizzle-orm";
import { recordAudit } from "../audit";
import type { Tx } from "../database";
import type { DataProtection } from "../protection";
import { orderLines, orders } from "../schema";
import { encryptShipTo } from "../ship-to";
import { applyOrderCommand } from "./command";
import { channelAddressHash, type OrderRow } from "./create";
import { changedAddressFields } from "./edits";
import { liveLinesOf, readCountries } from "./facts";
import type { parseOrderInput } from "./import";
import { addOrderNote } from "./notes";
import { type FactChange, writeOrderFact } from "./write-fact";

// What a store says about an order that is here already (spec 0026 AC-5 to AC-8), one writer per
// kind of fact, each in the caller's transaction with the order locked. None sets a status: the
// facts do, through `writeOrderFact`, and the one hold through `applyOrderCommand`. Each compares
// with what we have first, so the same state again writes nothing. They take no request key: one
// of the store's time, which has whole seconds, would swallow a second change in that second.

/** Whether the store has the money, and its own word for it (AC-5). */
export async function takeStorePayment(
  tx: Tx,
  order: OrderRow,
  next: { paid: boolean; status: string | null },
): Promise<boolean> {
  if (order.channelPaid === next.paid && order.channelPaymentStatus === next.status) return false;
  await writeOrderFact(
    tx,
    order.id,
    async () => {
      await tx
        .update(orders)
        .set({ channelPaid: next.paid, channelPaymentStatus: next.status })
        .where(eq(orders.id, order.id));
    },
    { cause: "payment" },
  );
  return true;
}

/** Whether the store holds the whole order back (AC-5). */
export async function takeStoreHold(tx: Tx, order: OrderRow, held: boolean): Promise<boolean> {
  if (order.channelHold === held) return false;
  await writeOrderFact(
    tx,
    order.id,
    async () => {
      await tx.update(orders).set({ channelHold: held }).where(eq(orders.id, order.id));
    },
    { cause: "store_change" },
  );
  return true;
}

type ShipTo = ReturnType<typeof parseOrderInput>["shipTo"];

/** What is different in the store's address. It has no email. */
const fieldsToTake = (dp: DataProtection, order: OrderRow, shipTo: ShipTo) =>
  changedAddressFields(dp, order, shipTo).filter((field) => field !== "email");

/**
 * Whether the store has another address than the one it gave us before, and than ours. For an
 * order in work, which keeps its address: the hash stays too, so that the change is still taken
 * over should the order come back.
 */
export const storeAddressDiffers = (dp: DataProtection, order: OrderRow, shipTo: ShipTo): boolean =>
  order.channelAddressHash !== channelAddressHash(dp, order.orgId, shipTo) &&
  fieldsToTake(dp, order, shipTo).length > 0;

/**
 * The store's address in place of ours, as the store sent it, also an incomplete one or one
 * outside our area (AC-6). Only when the store's own address changed since we last took it: one
 * that was fixed here stays until then. The email we hold is no part of a store's address and is
 * kept.
 */
export async function takeStoreAddress(
  tx: Tx,
  dp: DataProtection,
  order: OrderRow,
  shipTo: ShipTo,
): Promise<boolean> {
  const hash = channelAddressHash(dp, order.orgId, shipTo);
  if (order.channelAddressHash === hash) return false;
  const { event } = await writeOrderFact(
    tx,
    order.id,
    async (locked): Promise<FactChange> => {
      // Our address may be the new one already, when it was fixed here first.
      const changedFields = fieldsToTake(dp, locked, shipTo);
      const { warehouse } = await readCountries(tx, locked.id);
      const owner = { orgId: locked.orgId, orderId: locked.id };
      const {
        shipToEmailEnc: _email,
        shipToEmailBidx: _bidx,
        ...columns
      } = encryptShipTo(dp, owner, shipTo);
      await tx
        .update(orders)
        .set({
          ...(changedFields.length > 0 && {
            ...columns,
            addressProblems: checkAddress(shipTo, warehouse),
          }),
          channelAddressHash: hash,
        })
        .where(eq(orders.id, locked.id));
      if (changedFields.length === 0) return { changedParts: [] };
      await recordAudit(tx, {
        action: "order.address_changed",
        orgId: locked.orgId,
        clientId: locked.clientId,
        targetId: locked.id,
        changedFields,
      });
      return { changedParts: ["address"] };
    },
    { cause: "edited" },
  );
  if (event === null) return false;
  await noteStoreChange(tx, dp, order.id, "Address changed in the store");
  return true;
}

/** A note of the system on what a store changed. Staff read it; the history tells the client. */
export async function noteStoreChange(
  tx: Tx,
  dp: DataProtection,
  orderId: string,
  body: string,
): Promise<void> {
  await addOrderNote(tx, dp, { orderId, type: "internal", body });
}

/** Whether the lines a store still wants shipped are not the ones we have (AC-8). */
export async function storeLinesDiffer(
  tx: Tx,
  orderId: string,
  lines: readonly { sourceLineId?: string | undefined; quantity: number }[],
): Promise<boolean> {
  const ours = await tx
    .select({ sourceLineId: orderLines.sourceLineId, quantity: orderLines.quantity })
    .from(orderLines)
    .where(liveLinesOf(orderId));
  const quantityOf = new Map(lines.map((line) => [line.sourceLineId, line.quantity]));
  return (
    ours.length !== lines.length ||
    ours.some((line) => quantityOf.get(line.sourceLineId ?? undefined) !== line.quantity)
  );
}

const GONE = {
  cancelled: { key: "shopify:cancelled", body: "Cancelled in the store" },
  fulfilled: { key: "shopify:fulfilled", body: "Fulfilled in the store" },
} as const;

/**
 * The store cancelled the order, or has nothing of it left to ship: staff decide (AC-7). The
 * system only holds it, over an earlier hold. The key is one per order, so staff are asked once,
 * also when they decline and the order changes again. False when nothing was asked.
 */
export async function askToCancel(
  tx: Tx,
  dp: DataProtection,
  order: OrderRow,
  why: keyof typeof GONE,
): Promise<boolean> {
  if (!isEarly(order.status) || order.holdReason === "cancellation_requested") return false;
  const { key, body } = GONE[why];
  const { repeated } = await applyOrderCommand(
    tx,
    {
      orderId: order.id,
      command: { type: "hold", reason: "cancellation_requested" },
      requestKey: key,
      note: { body },
    },
    dp,
  );
  return !repeated;
}

/** New, Awaiting stock, Ready to ship or On hold: a store may still change it. */
export const isEarly = (status: OrderStatus): boolean =>
  (EARLY_ORDER_STATUSES as readonly OrderStatus[]).includes(status);
