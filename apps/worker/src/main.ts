import { assertAuthLogin, assertRestrictedLogin, createDataProtection, Database } from "@pns/db";
import { createShopifyConnector } from "@pns/integrations-shopify";
import { parseEnv } from "@pns/shared";
import { webhookAddress } from "./channel-connection";
import { workerEnvSchema } from "./env";
import { startWorker } from "./worker";

// Standalone worker process, for when the worker becomes its own service (ADR 0003). Not
// deployed yet: before it is, give it the API's scrubbed logger and Sentry reporter.
const log = (level: string) => (message: string, meta?: Record<string, unknown>) =>
  console.log(
    JSON.stringify({ level, time: new Date().toISOString(), service: "worker", message, ...meta }),
  );

async function main() {
  const env = parseEnv(workerEnvSchema);
  // Same boot check as the API (spec 0003): an owner or BYPASSRLS login would skip RLS.
  const probe = new Database({
    connectionString: env.DATABASE_URL,
    poolMax: 1,
    applicationName: "pns-worker-check",
    authConnectionString: env.DATABASE_AUTH_URL,
  });
  await assertRestrictedLogin(probe);
  // The daily auth sweep runs as pns_auth (ADR 0005).
  await assertAuthLogin(probe);
  await probe.close();
  const worker = await startWorker({
    connectionString: env.DATABASE_URL,
    poolMax: env.DATABASE_POOL_MAX,
    relayConnectionString: env.DATABASE_RELAY_URL,
    authConnectionString: env.DATABASE_AUTH_URL,
    channels: {
      protection: createDataProtection({
        encryptionKeys: env.DATA_ENCRYPTION_KEYS,
        indexKey: env.DATA_INDEX_KEY,
      }),
      connector: createShopifyConnector(),
      webhookAddress: webhookAddress(env.WEB_ORIGIN),
    },
    logger: { info: log("info"), error: log("error") },
  });
  const shutdown = async () => {
    await worker.stop();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : "worker failed to start");
  process.exit(1);
});
