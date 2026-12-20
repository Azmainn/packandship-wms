import { z } from "zod";
import { parseEnv } from "@pns/shared";

/** Privileged connection for migrate and seed; falls back to DATABASE_URL for local dev. */
export function migratorUrl(): string {
  const env = parseEnv(
    z.object({
      DATABASE_MIGRATOR_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
      DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
    }),
  );
  const url = env.DATABASE_MIGRATOR_URL ?? env.DATABASE_URL;
  if (!url) {
    console.error("Set DATABASE_MIGRATOR_URL (or DATABASE_URL for local dev).");
    process.exit(1);
  }
  return url;
}
