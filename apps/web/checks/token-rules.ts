/**
 * The token rule of spec 0008 AC-1, as a pure checker over one file's text. Every
 * colour, font size, radius, shadow and duration comes from a token in
 * app/globals.css; spacing is a whole 4 px step (or the 2 px `0.5` half step). A line
 * opts out only with a `token-exempt: <reason>` comment on it.
 *
 * Classes are judged one by one: each string literal is split into class names, each
 * class into its variant chain and its utility (on top level `:`, minding nested
 * brackets and `/name` modifiers). A bracket in the utility is an arbitrary value; a
 * bracket in a variant is fine when it holds a selector or a state, and refused when
 * it holds a bare number, length or colour (`min-[900px]:`).
 */

import ts from "typescript";

export type TokenViolation = { line: number; rule: string; text: string };

const EXEMPT = /token-exempt:\s*[a-z]{2,}/i;

/**
 * `#fff`, `#ffff`, `#ffffff` or `#ffffffff`. Not a numeric HTML entity (`&#160;`) and
 * not a fragment link (`href="#add"`). In TS and TSX it is checked inside string and
 * template literals only, where a style value would sit: JSX text such as
 * "Order #1001" is content, not a colour.
 */
const RAW_HEX =
  /(?<![&\w])(?<!href=["'])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![0-9a-z_-])/gi;

/** A colour function, checked on the whole line (comments left out). */
const RAW_COLOUR_FN = /\b(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color-mix)\(/i;

/** A named colour passed as a prop (`<HouseIcon color="red" />`). */
const COLOUR_PROP = /\b(?:color|fill|stroke)=["'](?!currentColor|none|inherit)[a-z]+["']/i;

/** An inline style in JSX, a style object, or a style written from script. */
const INLINE_STYLE =
  /\bstyle=\{|\bstyle\s*:\s*\{|\.style\s*(?:\.[a-z]|\[)|setAttribute\(\s*["']style["']|\.cssText\b/i;

const SPACING_KEYS = [
  "p", "px", "py", "pt", "pr", "pb", "pl", "ps", "pe",
  "m", "mx", "my", "mt", "mr", "mb", "ml", "ms", "me",
  "gap", "gap-x", "gap-y", "space-x", "space-y",
  "inset", "inset-x", "inset-y", "top", "right", "bottom", "left", "start", "end",
  "w", "h", "size", "min-w", "min-h", "max-w", "max-h", "basis",
  "translate", "translate-x", "translate-y", "indent", "leading",
  "border-spacing", "border-spacing-x", "border-spacing-y",
  "scroll-m", "scroll-mx", "scroll-my", "scroll-mt", "scroll-mr", "scroll-mb", "scroll-ml",
  "scroll-p", "scroll-px", "scroll-py", "scroll-pt", "scroll-pr", "scroll-pb", "scroll-pl",
].join("|"); // prettier-ignore
const SPACING_FRACTION = new RegExp(`^(?:${SPACING_KEYS})-(\\d+\\.\\d+)$`);
const SPACING_PX = new RegExp(`^(?:${SPACING_KEYS})-px$`);

/** Durations come from the motion token, never a bare number (`duration-200`). */
const RAW_DURATION = /^(?:duration|delay)-\d/;

/** The focus ring must stay visible (AC-12), unless the same classes draw another one. */
const HIDDEN_FOCUS = /(?:^|[\s:])outline-(?:none|hidden|0)(?=\s|$)/;
const OWN_RING = /:outline-ring(?=\s|$)/;
/** `outline-ring` is only a colour: without a width it draws nothing. */
const RING_WIDTH = /:outline-[1-9](?=\s|$)/;

/** Only the three breakpoints in globals.css exist; stock ones compile to nothing. */
const MISSING_BREAKPOINT = /^(?:max-)?(?:sm|2xl)$/;

/** A variant bracket holding a raw value rather than a selector or a state. */
const RAW_IN_BRACKET = /^-?\d*\.?\d+(?:px|rem|em|%|vh|vw|dvh|svh|ch|ms|s)?$|^#[0-9a-f]{3,8}$/i;

/**
 * The contents of every string and template literal in a file, grouped by the line
 * each piece sits on. The TypeScript parser finds them, so comments, regular
 * expressions and JSX text are never mistaken for strings, and every line of a multi
 * line template literal is checked.
 */
function literalsByLine(
  source: string,
  kind: "tsx" | "ts",
): { lines: string[][]; raw: string[][] } {
  const file = ts.createSourceFile(
    kind === "tsx" ? "x.tsx" : "x.ts",
    source,
    ts.ScriptTarget.Latest,
    false,
    kind === "tsx" ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const lines: string[][] = source.split("\n").map(() => []);
  const raw: string[][] = source.split("\n").map(() => []);
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      const first = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
      node.text.split("\n").forEach((piece, k) => lines[first + k]?.push(piece));
      // The raw source as well, for the hex check only: an escaped newline
      // (`"a\\n.b{color:#fff}"`) decodes into two pieces, which would move the hex
      // onto the next line and out of reach.
      node
        .getText(file)
        .split("\n")
        .forEach((piece, k) => raw[first + k]?.push(piece));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { lines, raw };
}

/** Splits a class on top level `:`, so `md:hover:p-4` gives `md`, `hover`, `p-4`. */
function splitClass(cls: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let paren = 0;
  let cur = "";
  for (const c of cls) {
    if (c === "[") depth++;
    else if (c === "]") depth--;
    else if (c === "(") paren++;
    else if (c === ")") paren--;
    if (c === ":" && depth === 0 && paren === 0) {
      parts.push(cur);
      cur = "";
    } else cur += c;
  }
  parts.push(cur);
  return parts;
}

/** Text between the outermost brackets of a variant (`data-[state=open]/x` gives `state=open`). */
function bracketContent(variant: string): string | null {
  const start = variant.indexOf("[");
  const end = variant.lastIndexOf("]");
  return start >= 0 && end > start ? variant.slice(start + 1, end) : null;
}

function classViolations(cls: string): string[] {
  const out: string[] = [];
  const parts = splitClass(cls);
  const utility = parts.pop() ?? "";
  for (const variant of parts) {
    const content = bracketContent(variant);
    if (content !== null && RAW_IN_BRACKET.test(content)) out.push(`raw value in a variant ${cls}`);
    if (MISSING_BREAKPOINT.test(variant)) out.push(`breakpoint that does not exist ${cls}`);
  }
  const bare = utility.replace(/^!/, "").replace(/^-/, "");
  if (bare.includes("[")) out.push(`arbitrary value in a class ${cls}`);
  if (/-\((?!--)/.test(bare)) out.push(`arbitrary value in a class ${cls}`);
  const frac = SPACING_FRACTION.exec(bare);
  if (frac && frac[1] !== "0.5") out.push(`fractional spacing ${cls}`);
  if (SPACING_PX.test(bare)) out.push(`1 px spacing ${cls}`);
  if (RAW_DURATION.test(bare)) out.push(`raw duration ${cls}`);
  return out;
}

/** Looks like a Tailwind class: letters, digits and Tailwind punctuation, no spaces. */
const CLASS_LIKE = /^[!-]?[a-z0-9@[&*]/i;

/** CSS outside globals.css: any raw length or time in a declaration. */
const CSS_RAW_SIZE = /:\s*[^;{]*(?<![\w-])(?!0(?:px|ms|s)?\b)\d*\.?\d+(?:px|rem|em|ms|s)\b/i;

/** The line without its comments (line, block, or a doc comment line), which hold no values. */
function withoutComments(line: string): string {
  if (/^\s*\*/.test(line)) return "";
  return line.replace(/\/\*.*?\*\//g, "").replace(/(^|\s)\/\/.*$/, "$1");
}

export function findTokenViolations(source: string, kind: "tsx" | "ts" | "css"): TokenViolation[] {
  const out: TokenViolation[] = [];
  const { lines: byLine, raw: rawByLine } =
    kind === "css" ? { lines: [], raw: [] } : literalsByLine(source, kind);
  source.split("\n").forEach((text, i) => {
    if (EXEMPT.test(text)) return;
    const line = i + 1;
    const add = (rule: string) => out.push({ line, rule, text: text.trim() });
    const code = withoutComments(text);
    const literals = byLine[i] ?? [];
    const rawLiterals = [...literals, ...(rawByLine[i] ?? [])];
    if (
      RAW_COLOUR_FN.test(code) ||
      [...code.matchAll(RAW_HEX)].some(
        ([hex]) => kind === "css" || rawLiterals.some((lit) => lit.includes(hex)),
      )
    ) {
      add("raw colour");
    }
    if (kind === "css") {
      if (CSS_RAW_SIZE.test(text)) add("raw value where a token belongs");
      return;
    }
    if (INLINE_STYLE.test(text)) add("inline style");
    if (kind === "tsx" && COLOUR_PROP.test(text)) add("named colour");
    for (const lit of literals) {
      if (HIDDEN_FOCUS.test(lit) && !(OWN_RING.test(lit) && RING_WIDTH.test(lit)))
        add("hidden focus ring");
      for (const cls of lit.split(/\s+/)) {
        if (!cls || !CLASS_LIKE.test(cls)) continue;
        for (const rule of classViolations(cls)) add(rule);
      }
    }
  });
  return out;
}
