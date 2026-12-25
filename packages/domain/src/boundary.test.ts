import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// packages/domain must stay pure. eslint (no-restricted-imports) checks static imports;
// this test also covers dynamic import() and require(), which that rule misses. It enforces
// the import rule: only relative imports and an allowlist of pure libraries (no node:*, no @pns/db).
const ALLOWED_PACKAGES = new Set(["zod"]);

/** Every module specifier in `text`: static, side-effect, re-export, dynamic and require. */
export function importSpecifiers(text: string): string[] {
  const patterns = [
    /\bfrom\s*["']([^"']+)["']/g, // import x from "a", export * from "a"
    /(?<!["'])\bimport\s*["']([^"']+)["']/g, // import "a" (side effect), not the text "import"
    /\bimport\s*\(\s*["']([^"']+)["']/g, // import("a")
    /\brequire\s*\(\s*["']([^"']+)["']/g, // require("a")
  ];
  return patterns.flatMap((re) => [...text.matchAll(re)].map((m) => m[1]!));
}

export function forbidden(spec: string): boolean {
  if (spec.startsWith(".")) return false;
  const pkg = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]!;
  return !ALLOWED_PACKAGES.has(pkg);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });
}

describe("packages/domain boundary", () => {
  it("finds every import form", () => {
    const fixture = [
      'import { a } from "./a";',
      'import "@pns/db";',
      'import type { B } from "node:fs";',
      'export * from "pg";',
      'const c = await import("@pns/worker");',
      'const d = require("http");',
      'import { z } from "zod";',
      'const LIST = ["import", "recheck"];', // text, not an import
    ].join("\n");
    expect(importSpecifiers(fixture).filter(forbidden).sort()).toEqual(
      ["@pns/db", "@pns/worker", "http", "node:fs", "pg"].sort(),
    );
  });

  it("imports nothing from apps, the database, integrations or I/O modules", () => {
    const offenders = sourceFiles(join(__dirname)).flatMap((file) =>
      importSpecifiers(readFileSync(file, "utf8"))
        .filter(forbidden)
        .map((spec) => `${file}: ${spec}`),
    );
    expect(offenders).toEqual([]);
  });
});
