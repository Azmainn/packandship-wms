import { z } from "zod";
import { parseEnv } from "@pns/shared";
import { runSeed } from "../seed";
import { migratorUrl } from "./env";

const env = parseEnv(
  z.object({
    SEED_ORG_SLUG: z
      .string()
      .regex(/^[a-z0-9-]{2,40}$/)
      .optional(),
    SEED_ORG_NAME: z.string().min(1).max(120).optional(),
  }),
);

runSeed(migratorUrl(), {
  ...(env.SEED_ORG_SLUG !== undefined && { orgSlug: env.SEED_ORG_SLUG }),
  ...(env.SEED_ORG_NAME !== undefined && { orgName: env.SEED_ORG_NAME }),
}).then(
  () => console.error("db:seed: done"),
  (error: unknown) => {
    console.error("db:seed failed:", error instanceof Error ? error.message : "unknown error");
    process.exit(1);
  },
);
