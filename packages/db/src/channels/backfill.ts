import { noteBodySchema, NOTE_BODY_MAX } from "@pns/domain";
import type { ImportOrderInput } from "@pns/shared";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { emitEvent, recordAudit } from "../audit";
import type { Tx } from "../database";
import { importOrder } from "../orders/import";
import { addOrderNote } from "../orders/notes";
import type { DataProtection } from "../protection";
import { clients, skuMappings, stores, syncRuns, warehouses } from "../schema";
import type { StoreRef } from "./connection";
import { ChannelRefusedError } from "./errors";
import { reportException, resolveUnreadable } from "./exceptions";
import { insertRun, lockRunningRun, prepareRun, resolveRunFailure, type SyncRunRow } from "./runs";

/**
 * Without Shopify's extra approval an app reads the orders of the last 60 days, counted from now.
 * Of the 60th day a part is gone already, without a word, so the 59th is the first one allowed.
 */
const DAYS_BACK = 59;

/**
 * Starts bringing in a store's open orders from a day on (spec 0022 AC-14): the run row, its
 * audit row and the event its job comes from. The day is one of the warehouse's clock. When the
 * store's last backfill was for the same day and failed, the new one goes on from its place
 * (AC-18); any other starts at the beginning.
 */
export async function startBackfillRun(
  tx: Tx,
  ref: StoreRef,
  { fromDate, startedBy }: { fromDate: string; startedBy: string },
): Promise<SyncRunRow> {
  const { orgId, clientId, storeId } = ref;
  const [store] = await tx
    .select({
      daysBack: sql<number>`(now() at time zone ${warehouses.timezone})::date - ${fromDate}::date`,
    })
    .from(stores)
    .innerJoin(clients, eq(clients.id, stores.clientId))
    .innerJoin(warehouses, eq(warehouses.id, clients.warehouseId))
    .where(and(eq(stores.id, storeId), eq(stores.clientId, clientId)));
  if (!store) throw new ChannelRefusedError("STORE_NOT_FOUND");
  if (store.daysBack > DAYS_BACK) throw new ChannelRefusedError("FROM_TOO_OLD");
  if (store.daysBack < 0) throw new ChannelRefusedError("FROM_IN_FUTURE");
  await prepareRun(tx, ref);
  const [last] = await tx
    .select({
      status: syncRuns.status,
      fromDate: syncRuns.fromDate,
      cursor: syncRuns.cursor,
    })
    .from(syncRuns)
    .where(and(eq(syncRuns.storeId, storeId), eq(syncRuns.kind, "backfill")))
    .orderBy(desc(syncRuns.startedAt), desc(syncRuns.id))
    .limit(1);
  const cursor = last?.status === "failed" && last.fromDate === fromDate ? last.cursor : null;
  const run = await insertRun(tx, ref, { kind: "backfill", startedBy, fromDate, cursor });
  await recordAudit(tx, {
    action: "store.backfill_requested",
    orgId,
    clientId,
    targetId: storeId,
    details: { resumed: cursor !== null },
  });
  await emitEvent(tx, {
    type: "store.backfill_requested",
    orgId,
    clientId,
    payload: { storeId, runId: run.id },
  });
  return run;
}

/** Where a backfill stands: its first moment, and its place. Undefined once it has ended. */
export async function readBackfill(
  tx: Tx,
  ref: StoreRef,
  runId: string,
): Promise<{ since: Date; place: string | null } | undefined> {
  const run = await lockRunningRun(tx, ref, runId, "backfill");
  if (!run) return undefined;
  const [row] = await tx
    .select({
      // Midnight of that day where the warehouse is.
      since: sql`(${syncRuns.fromDate}::timestamp at time zone ${warehouses.timezone})`.mapWith(
        syncRuns.startedAt,
      ),
    })
    .from(syncRuns)
    .innerJoin(clients, eq(clients.id, syncRuns.clientId))
    .innerJoin(warehouses, eq(warehouses.id, clients.warehouseId))
    .where(eq(syncRuns.id, runId));
  if (!row) throw new Error("the warehouse of the store is not readable in this scope");
  return { since: row.since, place: run.cursor };
}

/** What became of the orders of a store that a run looked at. */
export interface BackfillCounts {
  created: number;
  alreadyThere: number;
  skipped: number;
  refused: number;
  unreadable: number;
}
export const NO_COUNTS: Readonly<BackfillCounts> = {
  created: 0,
  alreadyThere: 0,
  skipped: 0,
  refused: 0,
  unreadable: 0,
};

/**
 * Adds what was done to the run and moves its place from `from` to `next` (AC-15); with `done`
 * the run ends. Unreadable orders go on the list a person looks at, and one that was readable
 * this time leaves it. False when the run has ended meanwhile. When another try of the job has
 * moved the place it throws: that try counts the same orders.
 */
export async function saveBackfillProgress(
  tx: Tx,
  ref: StoreRef,
  runId: string,
  progress: {
    from: string | null;
    next: string | null;
    done: boolean;
    counts: BackfillCounts;
    /** The store's ids of the orders that are here now, and of those that could not be read. */
    stored: readonly string[];
    unreadable: readonly string[];
  },
): Promise<boolean> {
  const { from, next, done, counts, stored, unreadable } = progress;
  const run = await lockRunningRun(tx, ref, runId, "backfill");
  if (!run) return false;
  if (run.cursor !== from) throw new Error("another try of the job has moved the run's place");
  const { created, alreadyThere, skipped, refused, unreadable: unread } = counts;
  const total = {
    seen: run.seen + created + alreadyThere + skipped + refused + unread,
    created: run.created + created,
    alreadyThere: run.alreadyThere + alreadyThere,
    skipped: run.skipped + skipped,
    unreadable: run.unreadable + unread,
  };
  await tx
    .update(syncRuns)
    .set({
      ...total,
      refused: run.refused + refused,
      cursor: next,
      ...(done && { status: "done" as const, finishedAt: sql`now()` }),
    })
    .where(eq(syncRuns.id, runId));
  for (const sourceRef of unreadable) {
    await reportException(tx, ref, { kind: "order_unreadable", sourceRef, errorCode: "BAD_INPUT" });
  }
  await resolveUnreadable(tx, ref.storeId, stored);
  if (done) {
    await resolveRunFailure(tx, ref.storeId, "backfill");
    await recordAudit(tx, {
      action: "store.backfill_done",
      orgId: ref.orgId,
      clientId: ref.clientId,
      targetId: ref.storeId,
      details: total,
    });
  }
  return true;
}

/** An order as its store has it now, in our words: only facts, never a status (AC-19). */
export type StoreOrderInput = Pick<
  ImportOrderInput,
  | "sourceId"
  | "number"
  | "placedAt"
  | "shipTo"
  | "channelPaid"
  | "channelPaymentStatus"
  | "channelHold"
  | "channelUpdatedAt"
  | "servicePromise"
  | "tags"
> & {
  source: "shopify";
  note: string | null;
  lines: readonly Pick<
    ImportOrderInput["lines"][number],
    "title" | "quantity" | "sourceLineId" | "externalSku" | "externalVariantId"
  >[];
};

/**
 * The products the store's variants of these lines are matched to. Held until the transaction
 * ends: a match by hand made meanwhile waits, and then its job finds this order.
 */
export async function productsOfVariants(
  tx: Tx,
  storeId: string,
  lines: readonly { externalVariantId?: string | undefined }[],
): Promise<Map<string, string | undefined>> {
  const variants = [...new Set(lines.flatMap((line) => line.externalVariantId ?? []))];
  const mappings =
    variants.length === 0
      ? []
      : await tx
          .select({ variantId: skuMappings.externalVariantId, skuId: skuMappings.skuId })
          .from(skuMappings)
          .where(
            and(eq(skuMappings.storeId, storeId), inArray(skuMappings.externalVariantId, variants)),
          )
          .orderBy(asc(skuMappings.id))
          .for("share");
  return new Map(mappings.map((row) => [row.variantId, row.skuId ?? undefined]));
}

/**
 * Imports one order of a store with the products its lines are matched to and, when it is new,
 * the store's note as its first one (AC-16, AC-17), in the caller's transaction. The scope is the
 * order's own client, without a user, so the note is the system's.
 */
export async function importStoreOrder(
  tx: Tx,
  dp: DataProtection,
  { storeId }: Pick<StoreRef, "storeId">,
  { note, lines, ...order }: StoreOrderInput,
): Promise<{ orderId: string; created: boolean }> {
  const skuOf = await productsOfVariants(tx, storeId, lines);
  const { order: stored, created } = await importOrder(tx, dp, {
    ...order,
    storeId,
    lines: lines.map((line) => ({ ...line, skuId: skuOf.get(line.externalVariantId ?? "") })),
  });
  const body = created ? channelNoteText(note) : null;
  if (body !== null) {
    await addOrderNote(tx, dp, {
      orderId: stored.id,
      type: "channel_note",
      body,
      visibleToClient: true,
    });
  }
  return { orderId: stored.id, created };
}

/**
 * A store's note as ours: one longer than a note may be is cut, with "…" as its last character,
 * never through a character pair (AC-17). Null when it has no words. It never stops its order.
 */
export function channelNoteText(note: string | null): string | null {
  const text = (note ?? "").replaceAll("\u0000", "").replace(/\r\n/g, "\n").trim();
  const body =
    text.length <= NOTE_BODY_MAX
      ? text
      : `${text.slice(0, NOTE_BODY_MAX - 1).replace(/\p{Surrogate}$/u, "")}…`;
  const parsed = noteBodySchema.safeParse(body);
  return parsed.success ? parsed.data : null;
}
