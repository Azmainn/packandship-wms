import assert from "node:assert/strict";
import { test } from "node:test";
import { isDocsOnly } from "./docs-only.mjs";

test("documents alone skip the long jobs", () => {
  assert.equal(isDocsOnly(["docs/specs/0001/index.md", "docs/reviews/a.webp"]), true);
  assert.equal(isDocsOnly(["CLAUDE.md", "AGENTS.md", "ARCHITECTURE.md", "README.md"]), true);
});

test("anything else runs them, also beside a document", () => {
  for (const file of [
    "apps/api/src/main.ts",
    "apps/web/AGENTS.md",
    "design.md", // read by a web test
    ".github/workflows/ci.yml",
    ".claude/agents/reviewer.md",
    "packages/db/migrations/0014_x.sql",
    "scripts/docs-only.mjs",
    "pnpm-lock.yaml",
    "docs",
    "docs.ts",
  ]) {
    assert.equal(isDocsOnly(["docs/a.md", file]), false, file);
  }
});

test("an unknown change runs them", () => assert.equal(isDocsOnly([]), false));
