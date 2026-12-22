#!/usr/bin/env node
// CLAUDE.md rule 13: migrations are forward only. A change may add new files under
// packages/db/migrations but must never edit, rename or delete one that already exists.
// Drizzle's journal (meta/_journal.json) may only grow: its old entries must stay an
// unchanged prefix of the new list.
// (packages/db/src/database.test.ts checks that the journal is in time order.)
// Usage: node scripts/check-migrations.mjs <base-sha>
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const DIR = "packages/db/migrations";
const JOURNAL = `${DIR}/meta/_journal.json`;
const base = process.argv[2];

if (!base || /^0+$/.test(base)) {
  console.error("check-migrations: no base commit (first push); nothing to compare.");
  process.exit(0);
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });

/** Journal entries at a commit; none when the journal didn't exist yet (first migration). */
function readJournalAt(commit) {
  const exists = git("ls-tree", "--name-only", commit, "--", JOURNAL).trim() !== "";
  return exists ? (JSON.parse(git("show", `${commit}:${JOURNAL}`)).entries ?? []) : [];
}

const problems = git("diff", "--name-status", "--no-renames", `${base}...HEAD`, "--", DIR)
  .split("\n")
  .filter(Boolean)
  .map((line) => line.split("\t"))
  .filter(([status, file]) => status !== "A" && !(status === "M" && file === JOURNAL))
  .map(([status, file]) => `${status} ${file}`);

const journalChanged = git("diff", "--name-only", `${base}...HEAD`, "--", JOURNAL).trim() !== "";
if (journalChanged && !problems.some((p) => p.endsWith(JOURNAL))) {
  const mergeBase = git("merge-base", base, "HEAD").trim();
  const before = readJournalAt(mergeBase);
  const after = JSON.parse(readFileSync(JOURNAL, "utf8")).entries ?? [];
  before.forEach((entry, i) => {
    if (JSON.stringify(entry) !== JSON.stringify(after[i])) {
      problems.push(`journal entry ${i} (${entry.tag}) was changed or removed`);
    }
  });
}

if (problems.length > 0) {
  console.error("Existing migrations must not change (forward only). Add a new migration instead:");
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.error("check-migrations: ok");
