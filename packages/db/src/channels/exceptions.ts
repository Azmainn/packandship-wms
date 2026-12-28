import type { ExceptionKind } from "@pns/shared";
import { sql } from "drizzle-orm";
import type { Tx } from "../database";
import { exceptions } from "../schema";
import type { StoreRef } from "./connection";

/** Puts one thing on the list a person looks at; the same thing again only counts (spec 0022). */
export async function reportException(
  tx: Tx,
  { orgId, clientId, storeId }: StoreRef,
  { kind, sourceRef, errorCode }: { kind: ExceptionKind; sourceRef: string; errorCode: string },
): Promise<void> {
  const details = { errorCode };
  await tx
    .insert(exceptions)
    .values({ orgId, clientId, storeId, kind, sourceRef, details })
    .onConflictDoUpdate({
      target: [exceptions.kind, exceptions.storeId, exceptions.sourceRef],
      targetWhere: sql`resolved_at is null`,
      set: { details, lastSeenAt: sql`now()`, timesSeen: sql`${exceptions.timesSeen} + 1` },
    });
}
