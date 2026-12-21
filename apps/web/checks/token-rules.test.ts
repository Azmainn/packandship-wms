import { describe, expect, it } from "vitest";
import { findTokenViolations } from "./token-rules";

const rules = (src: string, kind: "tsx" | "ts" | "css" = "tsx") =>
  findTokenViolations(src, kind).map((v) => v.rule);

describe("findTokenViolations (spec 0008 AC-1)", () => {
  it("rejects raw colours in any form", () => {
    expect(rules(`<p className="text-[#333]" />`)).toContain("raw colour");
    expect(rules(`const c = "#1f5eff";`, "ts")).toEqual(["raw colour"]);
    expect(rules(`const c = "rgb(0 0 0)";`, "ts")).toEqual(["raw colour"]);
    expect(rules(`const c = "hsl(0 0% 0%)";`, "ts")).toEqual(["raw colour"]);
    expect(rules(`const c = "oklch(0.5 0 0)";`, "ts")).toEqual(["raw colour"]);
    expect(rules(`.x { color: #333; }`, "css")).toEqual(["raw colour"]);
  });

  it("rejects an arbitrary value in a class", () => {
    expect(rules(`<p className="w-[13px]" />`)).toEqual(["arbitrary value in a class"]);
    expect(rules(`<p className="text-[#333]" />`)).toContain("arbitrary value in a class");
    expect(rules(`<p className="[mask-type:alpha]" />`)).toEqual(["arbitrary value in a class"]);
    expect(rules(`<p className="w-(length:13px)" />`)).toEqual(["arbitrary value in a class"]);
  });

  it("allows variant brackets and token variables", () => {
    expect(rules(`<p className="data-[state=open]:bg-card [&_svg]:size-4" />`)).toEqual([]);
    expect(rules(`<p className="has-[>svg]:px-3 [&_svg:not([class*='size-'])]:size-4" />`)).toEqual(
      [],
    );
    expect(rules(`<p className="w-(--sidebar-width) h-(--control-h)" />`)).toEqual([]);
  });

  it("rejects inline styles", () => {
    expect(rules(`<p style={{ color: "red" }} />`)).toEqual(["inline style"]);
    expect(rules(`el.style.color = x;`, "ts")).toEqual(["inline style"]);
  });

  it("allows whole spacing steps and the 2 px half step only", () => {
    expect(rules(`<p className="p-4 gap-2 mt-0.5 -mt-0.5 w-1/2" />`)).toEqual([]);
    expect(rules(`<p className="p-1.5" />`)).toEqual(["fractional spacing p-1.5"]);
    expect(rules(`<p className="md:gap-2.5" />`)).toEqual(["fractional spacing gap-2.5"]);
    expect(rules(`<p className="-mt-1.5" />`)).toEqual(["fractional spacing -mt-1.5"]);
  });

  it("rejects raw sizes for token properties in CSS", () => {
    expect(rules(`.x { font-size: 13px; }`, "css")).toEqual(["raw value where a token belongs"]);
    expect(rules(`.x { font-size: var(--text-sm); }`, "css")).toEqual([]);
  });

  it("lets a line opt out with a reason, and only with a reason", () => {
    expect(
      rules(`<p style={{ color: "red" }} /> {/* token-exempt: third party widget */}`),
    ).toEqual([]);
    expect(rules(`<p style={{ color: "red" }} /> {/* token-exempt: */}`)).toEqual(["inline style"]);
  });
});
