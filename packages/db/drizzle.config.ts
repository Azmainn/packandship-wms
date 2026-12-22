import { defineConfig } from "drizzle-kit";

// drizzle-kit drafts SQL from the schema; a human reviews every file before it merges
// (CLAUDE.md rule 13). Migrations are forward only.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema/index.ts",
  out: "./migrations",
});
