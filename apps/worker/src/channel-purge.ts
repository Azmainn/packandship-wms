import { type Database, purgeWebhook } from "@pns/db";
import { z } from "zod";
import { findOverAllOrgs } from "./channel-run";
import type { WorkerLogger } from "./worker";

/** How long the payload of a message is kept (spec 0026 AC-16). */
const KEPT_MS = 30 * 86_400_000;

const dueSchema = z.object({ org_id: z.uuid(), client_id: z.uuid(), webhook_id: z.uuid() });

/**
 * `channels.purge-payloads` (spec 0026 AC-16): once a day the messages received over 30 days ago
 * are emptied, each under its own org and client, from `app.webhooks_to_purge()`. One that fails
 * does not stop the others; the job then fails, so the queue tries again and says so when it
 * gives up: a customer's details must not stay unseen.
 */
export async function purgePayloads(
  db: Database,
  relayConnectionString: string,
  logger: WorkerLogger,
  signal?: AbortSignal,
): Promise<void> {
  const before = new Date(Date.now() - KEPT_MS);
  const due = await findOverAllOrgs(relayConnectionString, logger, {
    name: "pns-webhook-purge",
    text: "select org_id, client_id, webhook_id from app.webhooks_to_purge($3, $1::uuid, $2)",
    params: [before],
    row: dueSchema,
    idOf: (row) => row.webhook_id,
  });
  const count = { due: due.length, purged: 0, failed: 0 };
  for (const { org_id: orgId, client_id: clientId, webhook_id: inboxId } of due) {
    signal?.throwIfAborted();
    try {
      const scope = { orgId, clientIds: [clientId], userId: null };
      if (await db.withScope(scope, (tx) => purgeWebhook(tx, inboxId, before))) count.purged++;
    } catch (error) {
      count.failed++;
      logger.error("store message not purged", {
        inboxId,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  logger.info("store messages purged", count);
  if (count.failed > 0) throw new Error(`${count.failed} store messages could not be purged`);
}
