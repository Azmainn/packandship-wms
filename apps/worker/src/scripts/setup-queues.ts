import { z } from "zod";
import { parseEnv, pgUrlSchema } from "@pns/shared";
import { setupQueues } from "../setup";

// Part of `pnpm db:migrate`: runs as the migrator, after the SQL migrations.
const env = parseEnv(z.object({ DATABASE_MIGRATOR_URL: pgUrlSchema }));

setupQueues(env.DATABASE_MIGRATOR_URL).then(
  () => console.error("queues:setup: pg-boss installed, queues up to date"),
  (error: unknown) => {
    console.error("queues:setup failed:", error instanceof Error ? error.message : "unknown error");
    process.exit(1);
  },
);
