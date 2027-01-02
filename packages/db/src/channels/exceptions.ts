import { type ExceptionKind, isResolvableException } from "@pns/shared";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { recordAudit } from "../audit";
import type { Tx } from "../database";
import { exceptions, stores } from "../schema";
import type { StoreRef } from "./connection";
import { ChannelRefusedError } from "./errors";

/** Puts one thing on the list a person looks at; the same thing again only counts (spec 0022). */
export async function reportException(
  tx: Tx,
  { orgId, clientId, storeId }: StoreRef,
  {
    kind,
    sourceRef,
    errorCode,
    orderId,
    changedAt,
  }: {
    kind: ExceptionKind;
    sourceRef: string;
    errorCode: string;
    orderId?: string;
    /** The store's time of the change it is about. */
    changedAt?: string;
  },
): Promise<void> {
  const details = { errorCode, ...(changedAt !== undefined && { changedAt }) };
  await tx
    .insert(exceptions)
    .values({ orgId, clientId, storeId, kind, sourceRef, details, orderId })
    .onConflictDoUpdate({
      target: [exceptions.kind, exceptions.storeId, exceptions.sourceRef],
      targetWhere: sql`resolved_at is null`,
      set: {
        details,
        orderId,
        lastSeenAt: sql`now()`,
        timesSeen: sql`${exceptions.timesSeen} + 1`,
      },
    });
}

/** Whether this very change of an order was listed before, also when a person is done with it. */
export async function wasReported(
  tx: Tx,
  storeId: string,
  change: { kind: ExceptionKind; sourceRef: string; errorCode: string; changedAt: string },
): Promise<boolean> {
  const { kind, sourceRef, errorCode, changedAt } = change;
  const count = await tx.$count(
    exceptions,
    and(
      eq(exceptions.storeId, storeId),
      eq(exceptions.kind, kind),
      eq(exceptions.sourceRef, sourceRef),
      sql`${exceptions.details} @> ${JSON.stringify({ errorCode, changedAt })}::jsonb`,
    ),
  );
  return count > 0;
}

/** The store's order ids, or other things at the source, that could be read this time. */
export async function resolveUnreadable(
  tx: Tx,
  storeId: string,
  sourceRefs: readonly string[],
): Promise<void> {
  if (sourceRefs.length === 0) return;
  await tx
    .update(exceptions)
    .set({ resolvedAt: sql`now()` })
    .where(
      and(
        eq(exceptions.storeId, storeId),
        eq(exceptions.kind, "order_unreadable"),
        inArray(exceptions.sourceRef, [...sourceRefs]),
        isNull(exceptions.resolvedAt),
      ),
    );
}

type ExceptionRow = typeof exceptions.$inferSelect;

/**
 * A person is done with it (spec 0026 AC-15; any kind once the store is archived or disconnected),
 * in the caller's transaction and scope. One that was
 * done already stays as it is. Undefined when this scope has no such row.
 */
export async function resolveException(
  tx: Tx,
  id: string,
  userId: string,
): Promise<ExceptionRow | undefined> {
  const [row] = await tx.select().from(exceptions).where(eq(exceptions.id, id)).for("update");
  if (!row || row.resolvedAt !== null) return row;
  const [store] = await tx
    .select({ status: stores.status })
    .from(stores)
    .where(eq(stores.id, row.storeId));
  if (!isResolvableException(row.kind, store?.status ?? "")) {
    throw new ChannelRefusedError("RESOLVES_ITSELF");
  }
  const [resolved] = await tx
    .update(exceptions)
    .set({ resolvedAt: sql`now()`, resolvedBy: userId })
    .where(eq(exceptions.id, id))
    .returning();
  await recordAudit(tx, {
    action: "exception.resolved",
    orgId: row.orgId,
    clientId: row.clientId,
    targetId: id,
    details: { kind: row.kind, storeId: row.storeId },
  });
  return resolved;
}
