import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// packages/domain must stay pure. Until lint lands (feature 2), this test enforces
// the import rule: only relative imports and an allowlist of pure libraries (no node:*, no @pns/db).
const ALLOWED_PACKAGES = new Set(["zod"]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });
}

describe("packages/domain boundary", () => {
  it("imports nothing from apps, the database, integrations or I/O modules", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(join(__dirname))) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']([^"']+)["']/g)) {
        const spec = match[1]!;
        if (spec.startsWith(".")) continue;
        const pkg = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]!;
        if (ALLOWED_PACKAGES.has(pkg)) continue;
        offenders.push(`${file}: ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
