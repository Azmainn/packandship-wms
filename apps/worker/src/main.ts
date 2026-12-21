import { Database } from "@pns/db";
import { parseEnv } from "@pns/shared";
import { workerEnvSchema } from "./env";
import { startWorker } from "./worker";

// Standalone worker process, for when the worker becomes its own service (not used yet). Structured logging (pino) arrives with feature 8.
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
  });
  const { login, problems } = await probe.checkLogin().finally(() => probe.close());
  if (problems.length > 0) {
    throw new Error(
      `DATABASE_URL must use the app login (pns_app); "${login}" ${problems.join(", ")}`,
    );
  }
  const worker = await startWorker({
    connectionString: env.DATABASE_URL,
    poolMax: env.DATABASE_POOL_MAX,
    relayConnectionString: env.DATABASE_RELAY_URL,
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
