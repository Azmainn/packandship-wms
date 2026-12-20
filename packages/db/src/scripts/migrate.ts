import { runMigrations } from "../migrate";
import { migratorUrl } from "./env";

runMigrations(migratorUrl()).then(
  () => console.error("db:migrate: up to date"),
  (error: unknown) => {
    console.error("db:migrate failed:", error instanceof Error ? error.message : "unknown error");
    process.exit(1);
  },
);
