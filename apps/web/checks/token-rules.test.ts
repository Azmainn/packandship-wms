import { describe, expect, it } from "vitest";
import { findTokenViolations } from "./token-rules";

const rules = (src: string, kind: "tsx" | "ts" | "css" = "tsx") =>
  findTokenViolations(src, kind).map((v) => v.rule);
const cls = (classes: string) => rules(`<p className="${classes}" />`);

describe("findTokenViolations (spec 0008 AC-1)", () => {
  it("rejects raw colours in any form", () => {
    expect(rules(`<p className="text-[#333]" />`)).toContain("raw colour");
    expect(rules(`const c = "#1f5eff";`, "ts")).toEqual(["raw colour"]);
    expect(rules(`const c = "rgb(0 0 0)";`, "ts")).toEqual(["raw colour"]);
    expect(rules(`const c = "hsl(0 0% 0%)";`, "ts")).toEqual(["raw colour"]);
    expect(rules(`const c = "oklch(0.5 0 0)";`, "ts")).toEqual(["raw colour"]);
    expect(rules(`.x { color: #333; }`, "css")).toEqual(["raw colour"]);
    expect(rules(`<path fill="#333" />`)).toContain("raw colour");
    expect(rules("const c = `#${x} #abc`;", "ts")).toEqual(["raw colour"]);
    expect(rules(`<HouseIcon color="red" />`)).toEqual(["named colour"]);
  });

  it("does not take an entity or a fragment link for a colour", () => {
    expect(rules(`<p>a&#160;b</p>`)).toEqual([]);
    expect(rules(`<a href="#add">Add</a>`)).toEqual([]);
  });

  it("does not take an order number in JSX text for a colour", () => {
    expect(rules(`<p>Order #1001 and #abc123</p>`)).toEqual([]);
    expect(rules(`<p>{"Order #1001"}</p>`)).toEqual(["raw colour"]);
  });

  it("allows currentColor", () => {
    expect(rules(`<HouseIcon color="currentColor" />`)).toEqual([]);
  });

  it("finds a hex after an escaped newline in one literal", () => {
    expect(rules(String.raw`const css = "a{}\n.b{color:#fff}";`, "ts")).toEqual(["raw colour"]);
    expect(rules(String.raw`const css = "\n";`, "ts")).toEqual([]);
  });

  it("rejects an arbitrary value in a class, with or without variants", () => {
    expect(cls("w-[13px]")).toEqual(["arbitrary value in a class w-[13px]"]);
    expect(cls("text-[#333]")).toContain("arbitrary value in a class text-[#333]");
    expect(cls("[mask-type:alpha]")).toEqual(["arbitrary value in a class [mask-type:alpha]"]);
    expect(cls("w-(length:13px)")).toEqual(["arbitrary value in a class w-(length:13px)"]);
    expect(cls("hover:[color:red]")).toEqual(["arbitrary value in a class hover:[color:red]"]);
    expect(cls("md:[font-size:13px]")).toEqual(["arbitrary value in a class md:[font-size:13px]"]);
    expect(cls("bg-primary/[0.37]")).toEqual(["arbitrary value in a class bg-primary/[0.37]"]);
    expect(cls("min-[900px]:flex")).toEqual(["raw value in a variant min-[900px]:flex"]);
    expect(cls("sm:flex 2xl:grid")).toEqual([
      "breakpoint that does not exist sm:flex",
      "breakpoint that does not exist 2xl:grid",
    ]);
  });

  it("allows selector and state variants, including shadcn's named and nested forms", () => {
    expect(cls("data-[state=open]:bg-card [&_svg]:size-4")).toEqual([]);
    expect(cls("has-[>svg]:px-3 [&_svg:not([class*='size-'])]:size-4")).toEqual([]);
    expect(cls("group-data-[state=open]/collapsible:rotate-90")).toEqual([]);
    expect(cls("peer-data-[size=sm]/menu-button:top-1")).toEqual([]);
    expect(cls("has-[[data-variant=inset]]:bg-sidebar")).toEqual([]);
    expect(cls("w-(--sidebar-width) h-(--control-h) md:p-4")).toEqual([]);
  });

  it("ignores brackets in code and in plain text", () => {
    expect(rules(`const first = rows[0]!;`, "ts")).toEqual([]);
    expect(rules(`const re = /sku-[0-9]+/;`, "ts")).toEqual([]);
    expect(rules(`// see #123 for the history`, "ts")).toEqual([]);
  });

  it("checks every line of a multi line class list", () => {
    const src = ["const c = cn(`", "  flex gap-2", "  w-[13px] p-1.5 duration-200", "`);"].join(
      "\n",
    );
    expect(findTokenViolations(src, "tsx")).toEqual([
      { line: 3, rule: "arbitrary value in a class w-[13px]", text: "w-[13px] p-1.5 duration-200" },
      { line: 3, rule: "fractional spacing p-1.5", text: "w-[13px] p-1.5 duration-200" },
      { line: 3, rule: "raw duration duration-200", text: "w-[13px] p-1.5 duration-200" },
    ]);
  });

  it("is not thrown off by an apostrophe or a backtick in text or comments", () => {
    const src = [
      "// the `Button` has one primary; don't add two",
      "<p>Don't stop</p>",
      'const c = "w-[13px]";',
    ].join("\n");
    expect(findTokenViolations(src, "tsx").map((v) => [v.line, v.rule])).toEqual([
      [3, "arbitrary value in a class w-[13px]"],
    ]);
  });

  it("does not take a regular expression for a comment or a string", () => {
    const src = [
      "const separator = /[/*]/;",
      "const quote = /[\"']/;",
      'const classes = "w-[13px] p-1.5 duration-200";',
    ].join("\n");
    expect(findTokenViolations(src, "ts").map((v) => [v.line, v.rule])).toEqual([
      [3, "arbitrary value in a class w-[13px]"],
      [3, "fractional spacing p-1.5"],
      [3, "raw duration duration-200"],
    ]);
  });

  it("rejects inline styles in every form", () => {
    expect(rules(`<p style={{ color: "red" }} />`)).toEqual(["inline style"]);
    expect(rules(`el.style.color = x;`, "ts")).toEqual(["inline style"]);
    expect(rules(`el.style["color"] = x;`, "ts")).toEqual(["inline style"]);
    expect(rules(`const props = { style: { marginTop: 13 } };`, "ts")).toEqual(["inline style"]);
    expect(rules(`el.setAttribute("style", x);`, "ts")).toEqual(["inline style"]);
  });

  it("allows whole spacing steps and the 2 px half step only", () => {
    expect(cls("p-4 gap-2 mt-0.5 -mt-0.5 w-1/2")).toEqual([]);
    expect(cls("p-1.5")).toEqual(["fractional spacing p-1.5"]);
    expect(cls("md:gap-2.5")).toEqual(["fractional spacing md:gap-2.5"]);
    expect(cls("-mt-1.5")).toEqual(["fractional spacing -mt-1.5"]);
    expect(cls("scroll-mt-1.5 leading-4.5")).toEqual([
      "fractional spacing scroll-mt-1.5",
      "fractional spacing leading-4.5",
    ]);
    expect(cls("p-px")).toEqual(["1 px spacing p-px"]);
    expect(cls("focus:outline-none")).toEqual(["hidden focus ring"]);
    expect(cls("outline-hidden data-highlighted:outline-ring")).toEqual(["hidden focus ring"]);
    expect(cls("outline-hidden data-highlighted:outline-2 data-highlighted:outline-ring")).toEqual(
      [],
    );
  });

  it("rejects bare durations", () => {
    expect(cls("duration-200 delay-75")).toEqual([
      "raw duration duration-200",
      "raw duration delay-75",
    ]);
    expect(cls("transition-colors")).toEqual([]);
  });

  it("rejects raw sizes and times in other CSS files", () => {
    expect(rules(`.x { font-size: 13px; }`, "css")).toEqual(["raw value where a token belongs"]);
    expect(rules(`.x { padding: 13px; }`, "css")).toEqual(["raw value where a token belongs"]);
    expect(rules(`.x { transition: opacity 200ms; }`, "css")).toEqual([
      "raw value where a token belongs",
    ]);
    expect(rules(`.x { font-size: var(--text-sm); margin: 0; }`, "css")).toEqual([]);
  });

  it("lets a line opt out with a reason, and only with a reason", () => {
    expect(
      rules(`<p style={{ color: "red" }} /> {/* token-exempt: third party widget */}`),
    ).toEqual([]);
    expect(rules(`<p style={{ color: "red" }} /> {/* token-exempt: */}`)).toEqual(["inline style"]);
  });
});
