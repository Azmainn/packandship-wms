import { ChannelRefusedError, storeAccess, StoreTokenRefusedError } from "@pns/db";
import { Client } from "pg";
import { z } from "zod";
import { type ChannelContext, renewalWith } from "./channel-connection";
import type { WorkerLogger } from "./worker";

const PAGE = 100;
/** A pair whose refresh token ends sooner is renewed (spec 0022 AC-10). */
const RENEW_WITHIN_MS = 30 * 86_400_000;

const storeSchema = z.object({ org_id: z.uuid(), client_id: z.uuid(), store_id: z.uuid() });

/**
 * `channels.renew-tokens` (spec 0022 AC-10): once a day every token pair whose refresh token
 * ends within 30 days gets a new one, so a quiet or paused store never has to be connected
 * again. The stores come from `app.store_tokens_to_renew()`, over every org, on a connection as
 * `pns_relay` that is closed before the first call to a store. One that fails is logged and
 * left for tomorrow; one that is refused is disconnected.
 */
export async function renewStoreTokens(
  { db, protection, connector }: ChannelContext,
  relayConnectionString: string,
  logger: WorkerLogger,
  signal?: AbortSignal,
): Promise<void> {
  const before = new Date(Date.now() + RENEW_WITHIN_MS);
  const due: z.infer<typeof storeSchema>[] = [];
  const client = new Client({
    connectionString: relayConnectionString,
    application_name: "pns-store-tokens",
    connectionTimeoutMillis: 5_000,
    statement_timeout: 60_000,
  });
  // A socket error must fail the job, not end the process.
  client.on("error", (err) =>
    logger.error("store tokens connection error", { error: err.message }),
  );
  await client.connect();
  try {
    for (;;) {
      const { rows } = await client.query(
        "select org_id, client_id, store_id from app.store_tokens_to_renew($1, $2::uuid, $3)",
        [before, due.at(-1)?.store_id ?? null, PAGE],
      );
      due.push(...z.array(storeSchema).parse(rows));
      if (rows.length < PAGE) break;
    }
  } finally {
    await client.end();
  }

  const count = { due: due.length, renewed: 0, refused: 0, failed: 0 };
  for (const { org_id: orgId, client_id: clientId, store_id: storeId } of due) {
    signal?.throwIfAborted();
    try {
      const ref = { orgId, clientId, storeId };
      await storeAccess(db, protection, ref, renewalWith(connector), { refreshEndsBefore: before });
      count.renewed++;
    } catch (error) {
      if (error instanceof StoreTokenRefusedError) count.refused++;
      // Disconnected since the list was read.
      else if (!(error instanceof ChannelRefusedError)) {
        count.failed++;
        logger.error("store token not renewed", {
          storeId,
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    }
  }
  logger.info("store tokens renewed", count);
}
