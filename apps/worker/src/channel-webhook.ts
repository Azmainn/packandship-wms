import {
  ChannelRefusedError,
  finishWebhook,
  giveUpWebhook,
  ImportRefusedError,
  readWaitingWebhook,
  removeUninstalledStore,
  reportUnreadable,
  StoreTokenRefusedError,
} from "@pns/db";
import { ConnectorError } from "@pns/integrations-shopify";
import { events, jobs } from "@pns/shared";
import type { ChannelContext } from "./channel-connection";
import { askStore, type JobTry } from "./channel-run";
import { applyStoreOrder } from "./channel-sync";
import type { WorkerLogger } from "./worker";

/** Why a try failed, as a code; `later` when another one may work. */
function failureOf(error: unknown): { errorCode: string; later: boolean } {
  if (error instanceof ConnectorError) {
    return { errorCode: error.code, later: error.code === "UNAVAILABLE" };
  }
  if (error instanceof StoreTokenRefusedError) return { errorCode: error.code, later: false };
  return { errorCode: "INTERNAL", later: true };
}

/**
 * `channels.process-webhook` (spec 0026 AC-3, AC-9): does what one message of a store asks for. A
 * message about an order only says which one: it is read fresh from the store, so messages may
 * come late, twice and in any order. `skipped` is a message there is nothing to do for; `dead`
 * one we gave up on, which a person looks at. The poll brings in what a message could not.
 */
export async function processWebhook(
  context: ChannelContext,
  data: unknown,
  logger: WorkerLogger,
  { signal, lastTry }: JobTry,
): Promise<void> {
  const { db, protection, connector } = context;
  const ev = jobs.channelsProcessWebhook.payload.parse(data);
  const { storeId, inboxId } = events["webhook.received"].payload.parse(ev.payload);
  const { orgId, clientId } = ev;
  if (clientId === null) throw new Error("the event names no client");
  const ref = { orgId, clientId, storeId };
  const scope = { orgId, clientIds: [clientId], userId: null };

  const waiting = await db.withScope(scope, (tx) => readWaitingWebhook(tx, protection, inboxId));
  if (!waiting) return;
  const { webhookId, triggeredAt, storeActive } = waiting;
  const end = async (status: "done" | "skipped") => {
    await db.withScope(scope, (tx) => finishWebhook(tx, inboxId, { status }));
    logger.info("store message handled", { storeId, inboxId, status });
  };

  const message = connector.readMessage(waiting.topic, waiting.payload ?? "");
  if (message.kind === "other" || !storeActive) return end("skipped");
  const orderId = message.kind === "order" ? message.orderId : null;
  try {
    if (message.kind === "uninstalled") {
      // The whole org: it locks the client and the store.
      const removed = await db.withScope({ ...scope, clientIds: "all" }, (tx) =>
        removeUninstalledStore(tx, ref, triggeredAt),
      );
      return await end(removed ? "done" : "skipped");
    }
    if (orderId === null) {
      await db.withScope(scope, (tx) => reportUnreadable(tx, ref, webhookId));
      return await end("skipped");
    }
    const order = await askStore(context, ref, (access) =>
      connector.getOrder(access, orderId, signal),
    );
    if (!order) return await end("skipped");
    const outcome = await applyStoreOrder(context, ref, order, logger);
    return await end(outcome === "unreadable" ? "skipped" : "done");
  } catch (error) {
    // The store or its client may take no order now; the poll brings it in once it may.
    if (error instanceof ImportRefusedError || error instanceof ChannelRefusedError) {
      return end("skipped");
    }
    const { errorCode, later } = failureOf(error);
    const over = !later || lastTry;
    logger.error("store message failed", { storeId, inboxId, code: errorCode, over });
    await db.withScope(scope, (tx) =>
      over
        ? giveUpWebhook(tx, ref, { inboxId, sourceRef: orderId ?? webhookId, errorCode })
        : finishWebhook(tx, inboxId, { status: "failed", errorCode }),
    );
    // The queue tries again, and says so when it gives up.
    if (later) throw error;
  }
}
