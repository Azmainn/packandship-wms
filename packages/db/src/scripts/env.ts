import { z } from "zod";
import { parseEnv } from "@pns/shared";

/**
 * The privileged login for migrate, seed and roles. `DATABASE_URL` is the app's
 * `pns_app` login since spec 0003, so there is no fallback to it.
 */
export function migratorUrl(): string {
  const env = parseEnv(z.object({ DATABASE_MIGRATOR_URL: z.url({ protocol: /^postgres(ql)?$/ }) }));
  return env.DATABASE_MIGRATOR_URL;
}
