#!/usr/bin/env node
// CLAUDE.md rule 13: migrations are forward only. A change may add new files under
// packages/db/migrations but must never edit, rename or delete one that already exists.
// Usage: node scripts/check-migrations.mjs <base-sha>
import { execFileSync } from "node:child_process";

const DIR = "packages/db/migrations";
const base = process.argv[2];

if (!base || /^0+$/.test(base)) {
  console.error("check-migrations: no base commit (first push); nothing to compare.");
  process.exit(0);
}

const out = execFileSync(
  "git",
  ["diff", "--name-status", "--no-renames", `${base}...HEAD`, "--", DIR],
  {
    encoding: "utf8",
  },
);
const changed = out
  .split("\n")
  .filter(Boolean)
  .map((line) => line.split("\t"))
  .filter(([status, file]) => status !== "A" && !file.endsWith("/meta/_journal.json"));

if (changed.length > 0) {
  console.error("Existing migrations must not change (forward only). Add a new migration instead:");
  for (const [status, file] of changed) console.error(`  ${status} ${file}`);
  process.exit(1);
}
console.error("check-migrations: ok");
