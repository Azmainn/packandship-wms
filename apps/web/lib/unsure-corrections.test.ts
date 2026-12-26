import { expect, it } from "vitest";
import { openAfterSaved } from "./unsure-corrections";

it("a saved correction ends itself and the older open ones, never a newer one", () => {
  expect(openAfterSaved(["a", "b", "c"], "b")).toEqual(["c"]);
  expect(openAfterSaved(["a"], "a")).toEqual([]);
  // Already ended by a newer one: what is open since then stays.
  expect(openAfterSaved(["c"], "a")).toEqual(["c"]);
});
