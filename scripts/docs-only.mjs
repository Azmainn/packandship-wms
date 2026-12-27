#!/usr/bin/env node
// Says whether a pull request changes documents only, so CI can skip the long jobs (ADR 0006).
// Usage: node scripts/docs-only.mjs <base-commit>; prints docs_only=true or docs_only=false.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

// Nothing we build or test reads these. Not design.md: a web test does.
const DOCUMENTS = new Set(["AGENTS.md", "ARCHITECTURE.md", "CLAUDE.md", "README.md"]);

/** False for an empty list: when it is unclear what changed, everything runs. */
export const isDocsOnly = (files) =>
  files.length > 0 && files.every((file) => file.startsWith("docs/") || DOCUMENTS.has(file));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Without renames, so a file moved into docs/ also counts where it came from. With -z, so
  // git never quotes a name.
  const args = ["diff", "--name-only", "--no-renames", "-z", process.argv[2], "HEAD"];
  const files = execFileSync("git", args, { encoding: "utf8" }).split("\0").filter(Boolean);
  process.stdout.write(`docs_only=${isDocsOnly(files)}\n`);
}
