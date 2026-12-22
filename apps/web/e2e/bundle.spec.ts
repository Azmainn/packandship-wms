import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

// CLAUDE.md rule 8: only `@pns/domain/browser` may reach the browser. The lint rule
// stops a direct import of the whole package; this also catches one that comes in
// through another package. `permissionsFor` stands for the whole package: it is
// exported there and nothing in the browser uses it.
test("the browser bundle holds the browser part of @pns/domain and no more", () => {
  const dir = join(__dirname, "../.next/static/chunks");
  const chunks = readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".js"))
    .map((f) => ({ f, code: readFileSync(join(dir, f), "utf8") }));
  const holding = (name: string) => chunks.filter((c) => c.code.includes(name)).map((c) => c.f);
  expect(holding("suggestClientCode")).not.toEqual([]); // names survive the build
  expect(holding("permissionsFor")).toEqual([]);
});
