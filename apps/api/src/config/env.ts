import { baseEnvSchema, databaseEnvSchema, envFlag, parseEnv } from "@pns/shared";
import { z } from "zod";

export const apiEnvSchema = baseEnvSchema.extend(databaseEnvSchema.shape).extend({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  /** Express `trust proxy` hop count; 1 behind one reverse proxy, 0 locally. */
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  /** The one allowed browser origin (used by the CSRF guard and Better Auth later). */
  WEB_ORIGIN: z.url(),
  /**
   * Run the queue handlers inside the API process. Off by default: on Render the worker
   * is its own service (apps/worker). Turn on only for a single-process setup.
   */
  WORKER_IN_PROCESS: envFlag.default(false),
});

export type ApiEnv = z.infer<typeof apiEnvSchema>;

/** `ConfigModule` validate hook: fail fast at boot, naming bad variables only. */
export function validateApiEnv(raw: Record<string, unknown>): ApiEnv {
  const strings = Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [k, v === undefined ? undefined : String(v)]),
  );
  return parseEnv(apiEnvSchema, strings);
}
