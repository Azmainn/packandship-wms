import { defineConfig } from "drizzle-kit";

// drizzle-kit drafts SQL from the schema; a human reviews every file before it merges
// (CLAUDE.md rule 13). Migrations are forward only. Tables arrive with feature 4.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema/index.ts",
  out: "./migrations",
  dbCredentials: { url: process.env.DATABASE_MIGRATOR_URL ?? process.env.DATABASE_URL ?? "" },
});
