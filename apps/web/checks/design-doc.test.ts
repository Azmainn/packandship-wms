import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * design.md names every component in the spec 0008 component set (AC-5, AC-6), so a
 * part is never built without its rules written down.
 */
const COMPONENTS = [
  "Button",
  "Input",
  "Select",
  "Checkbox",
  "Switch",
  "Combobox",
  "Field",
  "Tabs",
  "Tag",
  "StatusPill",
  "DataTable",
  "Pager",
  "BulkBar",
  "FilterBar",
  "TimeRange",
  "DetailDrawer",
  "ConfirmDialog",
  "Dropdown menu",
  "Tooltip",
  "Popover",
  "Toaster",
  "Progress",
  "Skeleton",
  "EmptyState",
  "ErrorState",
  "PageHeader",
  "Sheet",
  "Money",
  "Weight",
  "ProductPhoto",
  "ScanInput",
  "PlaceholderPage",
];

const doc = readFileSync(join(import.meta.dirname, "..", "..", "..", "design.md"), "utf8");
/** The first cell of every row of the component tables. */
const named = new Set(
  doc
    .slice(doc.indexOf("## Components"), doc.indexOf("## Where the rules are enforced"))
    .split("\n")
    .filter((l) => l.startsWith("| ") && !l.startsWith("| ---"))
    .flatMap((l) =>
      l
        .split("|")[1]!
        .split(",")
        .map((c) => c.trim()),
    ),
);

describe("design.md (AC-5)", () => {
  it.each(COMPONENTS)("names %s in its component tables", (name) => {
    expect(named).toContain(name);
  });

  it("repeats the three section 15 amendments", () => {
    expect(doc).toMatch(/Label grey/);
    expect(doc).toMatch(/Sheet shadow/);
    expect(doc).toMatch(/Control border/);
  });
});
