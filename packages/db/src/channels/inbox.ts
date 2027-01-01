import { and, eq, isNotNull, lt, sql } from "drizzle-orm";
import { emitEvent } from "../audit";
import type { Database, Tx } from "../database";
import type { DataProtection } from "../protection";
import { storeConnections, stores, webhookInbox } from "../schema";
import { decryptSecret, disconnectStore, type StoreRef } from "./connection";
import { reportException } from "./exceptions";

// The messages a store sends us (spec 0026 AC-1 to AC-3, AC-16). A message is stored once, after
// its signature was checked, and then only says which order to read again.

/** Names no org: `app.webhook_store` looks past row level security, and nothing else is read. */
const NO_ORG = "00000000-0000-0000-0000-000000000000";

/**
 * The store behind a shop domain with its app's secret, before there is a scope (AC-1). The one
 * caller checks a message's signature with it. Undefined for a shop we do not know.
 */
export async function findWebhookStore(
  db: Database,
  dp: DataProtection,
  shopDomain: string,
): Promise<{ ref: StoreRef; appSecret: string } | undefined> {
  const { rows } = await db.withScope({ orgId: NO_ORG, clientIds: [], userId: null }, (tx) =>
    tx.execute<{ store_id: string; org_id: string; client_id: string; app_secret_enc: string }>(
      sql`select store_id, org_id, client_id, app_secret_enc from app.webhook_store(${shopDomain})`,
    ),
  );
  const row = rows[0];
  if (!row) return undefined;
  const ref = { orgId: row.org_id, clientId: row.client_id, storeId: row.store_id };
  return { ref, appSecret: decryptSecret(dp, ref, "app_secret", row.app_secret_enc) };
}

/** Binds a payload to its store and message, so it can't be read from another place. */
const payloadContext = (ref: Pick<StoreRef, "orgId" | "storeId">, webhookId: string) =>
  `${ref.orgId}:webhook_inbox:${ref.storeId}:${webhookId}:payload`;

export interface ReceivedWebhook {
  webhookId: string;
  eventId: string | null;
  topic: string;
  triggeredAt: Date | null;
  apiVersion: string | null;
  payload: string;
}

/**
 * Stores a signed message once per webhook id and queues its one job, in the caller's
 * transaction (AC-2). False for a repeat, which writes nothing.
 */
export async function receiveWebhook(
  tx: Tx,
  dp: DataProtection,
  ref: StoreRef,
  { payload, ...message }: ReceivedWebhook,
): Promise<boolean> {
  const { orgId, clientId, storeId } = ref;
  const payloadEnc = dp.encryptField(payload, payloadContext(ref, message.webhookId));
  const [row] = await tx
    .insert(webhookInbox)
    .values({ orgId, clientId, storeId, ...message, payloadEnc })
    .onConflictDoNothing({ target: [webhookInbox.storeId, webhookInbox.webhookId] })
    .returning({ id: webhookInbox.id });
  if (!row) return false;
  await emitEvent(tx, {
    type: "webhook.received",
    orgId,
    clientId,
    payload: { storeId, inboxId: row.id },
  });
  return true;
}

/** A message that still waits for its work; undefined when that was done. */
export async function readWaitingWebhook(tx: Tx, dp: DataProtection, inboxId: string) {
  const [found] = await tx
    .select({ row: webhookInbox, status: stores.status, shopDomain: stores.shopDomain })
    .from(webhookInbox)
    .innerJoin(stores, eq(stores.id, webhookInbox.storeId))
    .where(eq(webhookInbox.id, inboxId));
  if (!found) throw new Error("the message is not readable in this scope");
  const { row } = found;
  if (row.status !== "received" && row.status !== "failed") return undefined;
  const { webhookId, topic, triggeredAt, payloadEnc } = row;
  const payload =
    payloadEnc === null ? null : dp.decryptField(payloadEnc, payloadContext(row, webhookId));
  const store = { storeActive: found.status === "active", shopDomain: found.shopDomain };
  return { webhookId, topic, triggeredAt, payload, ...store };
}

type Outcome = { status: "done" | "skipped" } | { status: "failed" | "dead"; errorCode: string };

/**
 * What became of one try at a message. One that is over stays so: of two tries at once the first
 * answer counts.
 */
export async function finishWebhook(tx: Tx, inboxId: string, outcome: Outcome): Promise<void> {
  const { status } = outcome;
  await tx
    .update(webhookInbox)
    .set({
      status,
      attempts: sql`${webhookInbox.attempts} + 1`,
      lastErrorCode: "errorCode" in outcome ? outcome.errorCode : null,
      processedAt: status === "failed" ? null : sql`now()`,
    })
    .where(
      and(eq(webhookInbox.id, inboxId), sql`${webhookInbox.status} in ('received', 'failed')`),
    );
}

/** A message we give up on, on the list a person looks at: one row per order (AC-9). */
export async function giveUpWebhook(
  tx: Tx,
  ref: StoreRef,
  { inboxId, sourceRef, errorCode }: { inboxId: string; sourceRef: string; errorCode: string },
): Promise<void> {
  await finishWebhook(tx, inboxId, { status: "dead", errorCode });
  await reportException(tx, ref, { kind: "webhook_dead", sourceRef, errorCode });
}

/** An order, or a message about one, that can't be read, on the same list (AC-3, AC-10). */
export const reportUnreadable = (tx: Tx, ref: StoreRef, sourceRef: string): Promise<void> =>
  reportException(tx, ref, { kind: "order_unreadable", sourceRef, errorCode: "BAD_INPUT" });

/**
 * The store's owner removed our app (AC-3): its tokens are worth nothing. A message from before
 * the store was last connected is about an earlier approval and changes nothing: then false. The
 * scope is every client of the org (`disconnectStore`).
 */
export async function removeUninstalledStore(
  tx: Tx,
  ref: StoreRef,
  triggeredAt: Date | null,
): Promise<boolean> {
  const { storeId } = ref;
  const [connection] = await tx
    .select({ connectedAt: storeConnections.connectedAt })
    .from(storeConnections)
    .where(eq(storeConnections.storeId, storeId));
  const connectedAt = connection?.connectedAt ?? null;
  if (connectedAt === null || (triggeredAt !== null && triggeredAt < connectedAt)) return false;
  await disconnectStore(tx, ref);
  const errorCode = "APP_UNINSTALLED";
  await tx
    .update(storeConnections)
    .set({ lastErrorCode: errorCode, lastErrorAt: sql`now()` })
    .where(eq(storeConnections.storeId, storeId));
  await reportException(tx, ref, { kind: "store_disconnected", sourceRef: storeId, errorCode });
  return true;
}

/** Empties a message that was received before `before` (AC-16). False when it was empty. */
export async function purgeWebhook(tx: Tx, inboxId: string, before: Date): Promise<boolean> {
  const rows = await tx
    .update(webhookInbox)
    .set({ payloadEnc: null })
    .where(
      and(
        eq(webhookInbox.id, inboxId),
        isNotNull(webhookInbox.payloadEnc),
        lt(webhookInbox.receivedAt, before),
      ),
    )
    .returning({ id: webhookInbox.id });
  return rows.length > 0;
}
