import { baseEnvSchema, databaseEnvSchema, envFlag, parseEnv } from "@pns/shared";
import { z } from "zod";

export const apiEnvSchema = baseEnvSchema.extend(databaseEnvSchema.shape).extend({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  /** Express `trust proxy` hop count; 1 behind one reverse proxy, 0 locally. */
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  /** The one allowed browser origin (used by the CSRF guard and Better Auth later). */
  WEB_ORIGIN: z.url(),
  /**
   * Run the queue handlers inside the API process. On by default (ADR 0003: one API
   * service until the first real order). Set false once apps/worker runs as its own
   * Render service; the API then only sends jobs.
   */
  WORKER_IN_PROCESS: envFlag.default(true),
});

export type ApiEnv = z.infer<typeof apiEnvSchema>;

/** `ConfigModule` validate hook: fail fast at boot, naming bad variables only. */
export function validateApiEnv(raw: Record<string, unknown>): ApiEnv {
  const strings = Object.fromEntries(
    // process.env holds strings only; anything else is dropped rather than stringified.
    Object.entries(raw).map(([k, v]) => [k, typeof v === "string" ? v : undefined]),
  );
  return parseEnv(apiEnvSchema, strings);
}
