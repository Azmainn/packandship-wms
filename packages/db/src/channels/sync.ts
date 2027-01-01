import type { SourceLine, StoreSyncKind } from "@pns/shared";
import { and, eq, sql } from "drizzle-orm";
import { emitEvent, recordAudit } from "../audit";
import type { Tx } from "../database";
import { changeOrderLines } from "../orders/edits";
import { ImportInputError } from "../orders/errors";
import { lockOrder } from "../orders/facts";
import { parseOrderInput, readOpenStore } from "../orders/import";
import {
  askToCancel,
  isEarly,
  noteStoreChange,
  storeLinesDiffer,
  takeStoreAddress,
  takeStoreHold,
  takeStorePayment,
} from "../orders/store-facts";
import type { DataProtection } from "../protection";
import { orders, storeConnections, stores, syncRuns } from "../schema";
import {
  type BackfillCounts,
  importStoreOrder,
  productsOfVariants,
  type StoreOrderInput,
} from "./backfill";
import type { StoreRef } from "./connection";
import { ChannelRefusedError } from "./errors";
import { reportException, resolveUnreadable } from "./exceptions";
import { insertRun, lockRunningRun, prepareRun, resolveRunFailure, type SyncRunRow } from "./runs";

/** An order a store has now, with what only a sync asks: when it changed, and whether it is over. */
export type ChangedStoreOrder = StoreOrderInput & { channelUpdatedAt: Date; cancelled: boolean };

/**
 * `created`: it is new here. `updated`: the store had something newer, which was looked at.
 * `unchanged`: we had it already. `skipped`: not here, and nothing of it is to be shipped.
 */
export type StoreOrderOutcome = "created" | "updated" | "unchanged" | "skipped";

/**
 * Brings one order in line with its store (spec 0026 AC-4 to AC-8), in the caller's transaction:
 * the one path of a webhook, the poll and the button. The scope is the order's own client,
 * without a user. An order older than what we took over last changes nothing, and that is asked
 * with the order locked, so the newest state wins whatever the order of arrival.
 *
 * Throws `ImportRefusedError` when the store may take no order now and `ImportInputError` when
 * this one can't be read as an order. Both leave nothing behind.
 */
export async function syncStoreOrder(
  tx: Tx,
  dp: DataProtection,
  ref: StoreRef,
  { cancelled, ...input }: ChangedStoreOrder,
): Promise<StoreOrderOutcome> {
  const { storeId } = ref;
  const { sourceId, channelUpdatedAt: updatedAt } = input;
  await readOpenStore(tx, storeId, input.source);
  const gone = cancelled ? "cancelled" : input.lines.length === 0 ? "fulfilled" : null;
  const find = () =>
    tx
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.storeId, storeId), eq(orders.sourceId, sourceId)));
  let [found] = await find();
  if (!found) {
    if (gone) return "skipped";
    const { created, orderId } = await importStoreOrder(tx, dp, ref, input);
    if (created) {
      await resolveUnreadable(tx, storeId, [sourceId]);
      return "created";
    }
    // Another job was first. What it brought may be older than this.
    found = { id: orderId };
  }

  const order = await lockOrder(tx, found.id);
  if (!order) throw new Error("the store's order is not readable in this scope");
  if (order.channelUpdatedAt !== null && updatedAt <= order.channelUpdatedAt) return "unchanged";

  // Bad input is refused before anything is written. Of an order that is over only the payment
  // and the store's hold are taken, and it has no lines to check.
  const read = gone ? null : parseOrderInput({ ...input, storeId, lines: [...input.lines] });
  // The store names every line; without its name it can't be told from a new one.
  if (read?.lines.some((line) => line.sourceLineId === undefined)) {
    throw new ImportInputError(["lines.sourceLineId"]);
  }
  const payment = { paid: input.channelPaid ?? false, status: input.channelPaymentStatus ?? null };
  await takeStorePayment(tx, order, payment, updatedAt);
  await takeStoreHold(tx, order, input.channelHold ?? false, updatedAt);
  if (isEarly(order.status)) {
    // The two above may have moved it, but never out of the early statuses.
    if (gone) await askToCancel(tx, dp, order, gone);
    else if (read) {
      await takeStoreAddress(tx, dp, order, read.shipTo, updatedAt);
      if (await storeLinesDiffer(tx, order.id, read.lines)) {
        const skuOf = await productsOfVariants(tx, storeId, read.lines);
        const sourceLines = read.lines.map(({ sourceLineId, ...line }): SourceLine => ({
          ...line,
          sourceLineId: sourceLineId!,
          skuId: skuOf.get(line.externalVariantId ?? ""),
        }));
        await changeOrderLines(tx, { orderId: order.id, sourceLines });
        await noteStoreChange(tx, dp, order.id, "Items changed in the store");
      }
    }
  } else if (
    order.status !== "CANCELLED" &&
    (cancelled || (await storeLinesDiffer(tx, order.id, input.lines)))
  ) {
    // It is in work, or further: a person decides (AC-8).
    await reportException(tx, ref, {
      kind: "items_changed_in_store",
      sourceRef: sourceId,
      orderId: order.id,
      errorCode: gone === null ? "ITEMS_CHANGED" : `ORDER_${gone.toUpperCase()}`,
    });
  }
  await tx.update(orders).set({ channelUpdatedAt: updatedAt }).where(eq(orders.id, order.id));
  await resolveUnreadable(tx, storeId, [sourceId]);
  return "updated";
}

/**
 * Starts taking over what changed in a store (spec 0026 AC-10, AC-13): the run row, the event
 * its job comes from and, for a person, the audit row. Only an active store; one that is paused
 * goes on from its place once it is active again (AC-12).
 */
export async function startSyncRun(
  tx: Tx,
  ref: StoreRef,
  { kind, startedBy }: { kind: StoreSyncKind; startedBy: string | null },
): Promise<SyncRunRow> {
  const { orgId, clientId, storeId } = ref;
  await prepareRun(tx, ref);
  const [store] = await tx
    .select({ status: stores.status })
    .from(stores)
    .where(eq(stores.id, storeId));
  if (store?.status !== "active") throw new ChannelRefusedError("STORE_NOT_CONNECTED");
  const run = await insertRun(tx, ref, { kind, startedBy });
  await tx
    .update(storeConnections)
    .set({ lastPollAt: sql`now()` })
    .where(eq(storeConnections.storeId, storeId));
  if (startedBy !== null) {
    await recordAudit(tx, { action: "store.sync_requested", orgId, clientId, targetId: storeId });
  }
  await emitEvent(tx, {
    type: "store.sync_requested",
    orgId,
    clientId,
    payload: { storeId, runId: run.id, kind },
  });
  return run;
}

/** Changes this much older than the place are asked for again: one may show up late (AC-10). */
const OVERLAP = "10 minutes";

/** From when on a run asks for changes. Undefined once it has ended. */
export async function readSyncWindow(
  tx: Tx,
  ref: StoreRef,
  run: { runId: string; kind: StoreSyncKind },
): Promise<Date | undefined> {
  if (!(await lockRunningRun(tx, ref, run.runId, run.kind))) return undefined;
  const [connection] = await tx
    .select({
      since: sql`coalesce(${storeConnections.syncedThrough} - ${OVERLAP}::interval,
        ${storeConnections.connectedAt})`.mapWith(storeConnections.connectedAt),
    })
    .from(storeConnections)
    .where(eq(storeConnections.storeId, ref.storeId));
  // A store with a token was connected once.
  if (!connection) throw new Error("the store of the run has no connection");
  return connection.since;
}

/**
 * Adds what was done to the run and moves the store's place to `through`, never back (AC-10).
 * With `done` the run ends well: the store was synced now, and an earlier failure is over
 * (AC-14). False when the run has ended meanwhile.
 */
export async function saveSyncProgress(
  tx: Tx,
  ref: StoreRef,
  run: { runId: string; kind: StoreSyncKind },
  { through, counts, done }: { through: Date | null; counts: BackfillCounts; done: boolean },
): Promise<boolean> {
  const { storeId } = ref;
  const row = await lockRunningRun(tx, ref, run.runId, run.kind);
  if (!row) return false;
  const { created, alreadyThere, skipped, refused, unreadable } = counts;
  await tx
    .update(syncRuns)
    .set({
      seen: row.seen + created + alreadyThere + skipped + refused + unreadable,
      created: row.created + created,
      alreadyThere: row.alreadyThere + alreadyThere,
      skipped: row.skipped + skipped,
      refused: row.refused + refused,
      unreadable: row.unreadable + unreadable,
      ...(done && { status: "done" as const, finishedAt: sql`now()` }),
    })
    .where(eq(syncRuns.id, run.runId));
  if (through !== null) {
    await tx
      .update(storeConnections)
      .set({
        // `greatest` passes over an empty place.
        syncedThrough: sql`greatest(${storeConnections.syncedThrough}, ${through.toISOString()}::timestamptz)`,
      })
      .where(eq(storeConnections.storeId, storeId));
  }
  if (done) {
    await tx
      .update(stores)
      .set({ lastSyncedAt: sql`now()` })
      .where(eq(stores.id, storeId));
    await resolveRunFailure(tx, storeId, run.kind);
  }
  return true;
}

/** The store's webhook subscriptions are as we want them (AC-11). */
export async function markWebhooksChecked(tx: Tx, storeId: string): Promise<void> {
  await tx
    .update(storeConnections)
    .set({ webhooksCheckedAt: sql`now()` })
    .where(eq(storeConnections.storeId, storeId));
}
