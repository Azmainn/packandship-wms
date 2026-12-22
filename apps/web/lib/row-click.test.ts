import { expect, it } from "vitest";
import { opensRow } from "./row-click";

const row = (inside: boolean) => ({ contains: () => inside });
/** An element inside a `tag`, as `closest` sees it (there is no DOM in these tests). */
const within = (tag: string | null) =>
  ({ closest: (s: string) => (tag && s.split(", ").includes(tag) ? {} : null) }) as Element;

it("a click on plain cell content opens the row", () => {
  expect(opensRow(row(true), within(null))).toBe(true);
});

it("a click on a control, or in a dialog opened from a cell, does not", () => {
  expect(opensRow(row(true), within("button"))).toBe(false);
  expect(opensRow(row(true), within("a"))).toBe(false);
  expect(opensRow(row(false), within(null))).toBe(false);
});
