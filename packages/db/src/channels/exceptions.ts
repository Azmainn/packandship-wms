import { type ExceptionKind, RESOLVABLE_EXCEPTION_KINDS } from "@pns/shared";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { recordAudit } from "../audit";
import type { Tx } from "../database";
import { exceptions } from "../schema";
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
  }: { kind: ExceptionKind; sourceRef: string; errorCode: string; orderId?: string },
): Promise<void> {
  const details = { errorCode };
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

export type ExceptionRow = typeof exceptions.$inferSelect;

/**
 * A person is done with it (spec 0026 AC-15), in the caller's transaction and scope. One that was
 * done already stays as it is. Undefined when this scope has no such row.
 */
export async function resolveException(
  tx: Tx,
  id: string,
  userId: string,
): Promise<ExceptionRow | undefined> {
  const [row] = await tx.select().from(exceptions).where(eq(exceptions.id, id)).for("update");
  if (!row || row.resolvedAt !== null) return row;
  if (!(RESOLVABLE_EXCEPTION_KINDS as readonly ExceptionKind[]).includes(row.kind)) {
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
