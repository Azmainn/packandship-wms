import type { SyncRunKind } from "@pns/shared";
import { and, eq, sql } from "drizzle-orm";
import { emitEvent, recordAudit } from "../audit";
import type { Tx } from "../database";
import { storeConnections, stores, syncRuns } from "../schema";
import type { StoreRef } from "./connection";
import { ChannelRefusedError } from "./errors";
import { reportException } from "./exceptions";

/**
 * A run of products that made no progress for this long has no job any more (its last retry was
 * killed, not failed), so it may not block the next one.
 */
const LOST_AFTER = "2 hours";

export type SyncRunRow = typeof syncRuns.$inferSelect;

/**
 * Starts reading a store's products (spec 0022 AC-12): the run row, its audit row and the event
 * its job comes from. One run per store at a time. The person is the transaction's user.
 */
export async function startProductsRun(
  tx: Tx,
  { orgId, clientId, storeId }: StoreRef,
  startedBy: string,
): Promise<string> {
  const [connection] = await tx
    .select({
      connected: sql<boolean>`${storeConnections.accessTokenEnc} is not null
        and ${stores.status} in ('active', 'paused')`,
    })
    .from(storeConnections)
    .innerJoin(stores, eq(stores.id, storeConnections.storeId))
    .where(and(eq(storeConnections.storeId, storeId), eq(storeConnections.clientId, clientId)));
  if (!connection?.connected) throw new ChannelRefusedError("STORE_NOT_CONNECTED");
  await tx
    .update(syncRuns)
    .set({ status: "failed", errorCode: "RUN_LOST", finishedAt: sql`now()` })
    .where(
      and(
        eq(syncRuns.storeId, storeId),
        eq(syncRuns.kind, "products"),
        eq(syncRuns.status, "running"),
        sql`${syncRuns.updatedAt} < now() - ${LOST_AFTER}::interval`,
      ),
    );
  // The unique index on running runs decides between two at once: no row back means taken.
  const [run] = await tx
    .insert(syncRuns)
    .values({ orgId, clientId, storeId, kind: "products", startedBy })
    .onConflictDoNothing()
    .returning({ id: syncRuns.id });
  if (!run) throw new ChannelRefusedError("SYNC_RUNNING");
  await recordAudit(tx, {
    action: "store.products_requested",
    orgId,
    clientId,
    targetId: storeId,
  });
  await emitEvent(tx, {
    type: "store.products_requested",
    orgId,
    clientId,
    payload: { storeId, runId: run.id },
  });
  return run.id;
}

/**
 * The run while it still runs, locked; undefined once it has ended. The store first, as in every
 * writer of `stores`: a new row about the store waits for a disconnect, which waits for the run.
 * So the caller's scope is every client of the org; a scope that lists clients locks no store.
 */
export async function lockRunningRun(
  tx: Tx,
  ref: StoreRef,
  runId: string,
  kind: SyncRunKind,
): Promise<SyncRunRow | undefined> {
  await tx
    .select({ id: stores.id })
    .from(stores)
    .where(and(eq(stores.id, ref.storeId), eq(stores.clientId, ref.clientId)))
    .for("key share");
  const [run] = await tx
    .select()
    .from(syncRuns)
    .where(
      and(
        eq(syncRuns.id, runId),
        eq(syncRuns.storeId, ref.storeId),
        eq(syncRuns.kind, kind),
        eq(syncRuns.status, "running"),
      ),
    )
    .for("update");
  return run;
}

/** Ends a run that cannot go on, with a code, and puts it on the list a person looks at. */
export async function failRun(
  tx: Tx,
  ref: StoreRef,
  { runId, kind, errorCode }: { runId: string; kind: SyncRunKind; errorCode: string },
): Promise<void> {
  if (!(await lockRunningRun(tx, ref, runId, kind))) return;
  await tx
    .update(syncRuns)
    .set({ status: "failed", errorCode, finishedAt: sql`now()` })
    .where(eq(syncRuns.id, runId));
  await reportException(tx, ref, { kind: "store_sync_failed", sourceRef: kind, errorCode });
}
