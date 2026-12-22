import { readdirSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

// A `loading.tsx` above a page makes Next send 200 before the page runs, so its
// `notFound()` can't answer 404 any more (spec 0008 A1). Every page here is guarded.
it("no loading.tsx above a guarded page", () => {
  const dir = path.join(import.meta.dirname, "..", "app", "(app)");
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" });
  expect(files).toContain("page.tsx");
  expect(files.filter((f) => path.basename(f) === "loading.tsx")).toEqual([]);
});
