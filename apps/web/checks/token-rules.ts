/**
 * The token rule of spec 0008 AC-1, as a pure checker over one file's text. Every
 * colour, font size, radius, shadow and duration comes from a token in
 * app/globals.css; spacing is a whole 4 px step (or the 2 px `0.5` half step). A line
 * opts out only with a `token-exempt: <reason>` comment on it.
 */

export type TokenViolation = { line: number; rule: string; text: string };

const EXEMPT = /token-exempt:\s*[a-z]{2,}/i;

/** `#fff`, `#ffff`, `#ffffff`, `#ffffffff`, or a colour function. */
const RAW_COLOUR =
  /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![0-9a-z_-])|\b(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color-mix)\(/i;

/**
 * An arbitrary value in a class: `w-[13px]`, `text-[#333]`. A bracket that holds a
 * selector or a state is a variant and ends with `:` (`data-[state=open]:`), so it is
 * allowed.
 */
const ARBITRARY_VALUE = /[a-z0-9]-\[[^\]\s]+\](?!:)/i;

/** An arbitrary property: `[mask-type:alpha]` standing alone as a class. */
const ARBITRARY_PROPERTY = /(?:^|[\s"'`])!?\[[a-z-]+:[^\]\s]+\](?!:)/i;

/** A value in the paren form that is not a token variable: `w-(length:13px)`. */
const PAREN_VALUE = /[a-z0-9]-\((?!--)[^)\s]*\)/i;

/** Spacing with a fraction other than the 2 px half step: `p-1.5`, `gap-2.5`. */
const SPACING_KEYS =
  "p|px|py|pt|pr|pb|pl|ps|pe|m|mx|my|mt|mr|mb|ml|ms|me|gap|gap-x|gap-y|space-x|space-y|inset|inset-x|inset-y|top|right|bottom|left|start|end|w|h|size|min-w|min-h|max-w|max-h|basis|translate-x|translate-y|indent|scroll-m|scroll-p";
const FRACTION_SPACING = new RegExp(
  `(?<![\\w-])-?(?:${SPACING_KEYS})-(\\d+\\.\\d+)(?![\\w.])`,
  "g",
);

/** An inline style in JSX, or a style written from script. */
const INLINE_STYLE = /\bstyle=\{|\.style\.[a-z]/i;

/** CSS declarations that must use a token variable outside globals.css. */
const CSS_TOKEN_PROPS =
  /(?:^|[{;\s])(font-size|border-radius|box-shadow|transition|transition-duration|animation-duration)\s*:(?![^;]*var\()/i;

export function findTokenViolations(source: string, kind: "tsx" | "ts" | "css"): TokenViolation[] {
  const out: TokenViolation[] = [];
  source.split("\n").forEach((text, i) => {
    if (EXEMPT.test(text)) return;
    const line = i + 1;
    const add = (rule: string) => out.push({ line, rule, text: text.trim() });
    if (RAW_COLOUR.test(text)) add("raw colour");
    if (kind === "css") {
      if (CSS_TOKEN_PROPS.test(text)) add("raw value where a token belongs");
      return;
    }
    if (ARBITRARY_VALUE.test(text) || ARBITRARY_PROPERTY.test(text) || PAREN_VALUE.test(text))
      add("arbitrary value in a class");
    for (const m of text.matchAll(FRACTION_SPACING)) {
      if (m[1] !== "0.5") add(`fractional spacing ${m[0].trim()}`);
    }
    if (kind === "tsx" && INLINE_STYLE.test(text)) add("inline style");
    if (kind === "ts" && /\.style\.[a-z]/i.test(text)) add("inline style");
  });
  return out;
}
