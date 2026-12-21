import { sql } from "drizzle-orm";
import {
  auditActions,
  type AuditAction,
  type AuditDetails,
  type EventPayload,
  events,
  type EventType,
  isAuditAction,
  isEventType,
} from "@pns/shared";
import type { Tx } from "./database";
import { auditLog, outbox, processedEvents } from "./schema/platform";

/** A refused audit or event write: unknown name or a payload outside its schema. */
export class RegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistryError";
  }
}

export interface AuditEntry<A extends AuditAction> {
  action: A;
  /** The scope's org; RLS checks it matches. */
  orgId: string;
  clientId?: string | null;
  targetId?: string | null;
  /** Field names only, never values (spec 0006 AC-3). */
  changedFields?: readonly string[];
  details?: AuditDetails<A>;
}

const FIELD_NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;

/**
 * Writes one audit row inside the caller's transaction (spec 0006 AC-2). The actor is
 * the transaction's `app.user_id` (a column default that RLS pins), never a parameter.
 */
export async function recordAudit<A extends AuditAction>(
  tx: Tx,
  entry: AuditEntry<A>,
): Promise<void> {
  if (!isAuditAction(entry.action)) throw new RegistryError("unknown audit action");
  const spec = auditActions[entry.action];
  const parsed = spec.details.safeParse(entry.details ?? {});
  if (!parsed.success) throw new RegistryError(`audit details refused for ${entry.action}`);
  const fields = [...(entry.changedFields ?? [])];
  if (fields.some((f) => !FIELD_NAME.test(f))) throw new RegistryError("bad changed field name");
  if (spec.targetType === null && entry.targetId) throw new RegistryError("action has no target");
  await tx.insert(auditLog).values({
    orgId: entry.orgId,
    clientId: entry.clientId ?? null,
    action: entry.action,
    targetType: spec.targetType,
    targetId: entry.targetId ?? null,
    changedFields: fields,
    details: parsed.data,
  });
}

export interface OutboxEvent<T extends EventType> {
  type: T;
  orgId: string;
  clientId?: string | null;
  payload: EventPayload<T>;
}

/** Writes one outbox row inside the caller's transaction (spec 0006 AC-7). Returns the event id. */
export async function emitEvent<T extends EventType>(
  tx: Tx,
  event: OutboxEvent<T>,
): Promise<string> {
  if (!isEventType(event.type)) throw new RegistryError("unknown event type");
  const parsed = events[event.type].payload.safeParse(event.payload);
  if (!parsed.success) throw new RegistryError(`event payload refused for ${event.type}`);
  const [row] = await tx
    .insert(outbox)
    .values({
      orgId: event.orgId,
      clientId: event.clientId ?? null,
      type: event.type,
      payload: parsed.data,
    })
    .returning({ id: outbox.id });
  return row!.id;
}

/**
 * Runs `fn` only the first time `consumer` sees `eventId` (spec 0006 AC-9), in the
 * caller's transaction, so the mark and the consumer's writes commit together.
 * Returns false for a repeat delivery.
 */
export async function handleEventOnce(
  tx: Tx,
  consumer: string,
  event: { eventId: string; orgId: string },
  fn: () => Promise<void>,
): Promise<boolean> {
  const added = await tx
    .insert(processedEvents)
    .values({ orgId: event.orgId, consumer, eventId: event.eventId })
    .onConflictDoNothing()
    .returning({ eventId: processedEvents.eventId });
  if (added.length === 0) return false;
  await fn();
  return true;
}

/** The scope's user, or null for a system job (for tests and logs). */
export async function currentActor(tx: Tx): Promise<string | null> {
  const r = await tx.execute<{ u: string | null }>(sql`select app.user_id() as u`);
  return r.rows[0]?.u ?? null;
}
