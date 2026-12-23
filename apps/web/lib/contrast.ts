/**
 * WCAG 2.2 contrast between two colour tokens (spec 0011 AC-2). Shared by the
 * contrast test, which reads globals.css, and the showcase page, which reads the
 * live CSS variables, so both measure the same pairs the same way.
 */

export type ContrastPair = {
  fg: string;
  bg: string;
  /** 4.5 for text, 3 for non text (icons, control edges, focus ring, status dots). */
  min: 4.5 | 3;
};

const text = (fg: string, bgs: string[]): ContrastPair[] => bgs.map((bg) => ({ fg, bg, min: 4.5 }));
const nonText = (fg: string, bgs: string[]): ContrastPair[] =>
  bgs.map((bg) => ({ fg, bg, min: 3 }));

/** The stops of the main button's shade; axe cannot judge text on a gradient. */
const PRIMARY_STOPS = ["", "-hover", "-pressed"].flatMap((s) => [
  `--primary${s}-top`,
  `--primary${s}-bottom`,
]);

/** The pairs listed in spec 0011, checked in both themes. `white` means pure white. */
export const CONTRAST_PAIRS: readonly ContrastPair[] = [
  ...text("--foreground", [
    "--background",
    "--card",
    "--secondary",
    "--selected",
    "--nav-active",
    "--sidebar-accent",
  ]),
  ...text("--muted-foreground", [
    "--background",
    "--card",
    "--secondary",
    "--nav-active",
    "--sidebar-accent",
  ]),
  ...text("--nav-foreground", ["--background", "--sidebar-accent"]),
  ...text("--primary-foreground", ["--primary", ...PRIMARY_STOPS]),
  ...text("--destructive-text", ["--background", "--card"]),
  ...text("white", ["--destructive"]),
  ...nonText("--selected-foreground", ["--selected"]),
  // The chosen nav row against the others: a state shown by text colour needs 3 to 1.
  ...nonText("--foreground", ["--nav-foreground"]),
  ...nonText("--subtle", ["--background", "--card", "--secondary"]),
  ...nonText("--input", ["--background", "--card", "--secondary"]),
  ...nonText("--ring", ["--background", "--card"]),
  ...["--tone-grey", "--tone-blue", "--tone-green", "--tone-amber", "--tone-red"].flatMap((t) =>
    nonText(t, ["--card", "--secondary", "--selected", "--background"]),
  ),
];

const WHITE = "#ffffff"; // token-exempt: the reference white of the pair "white on --destructive"

/** The value of a pair's side: a token looked up in the given theme, or pure white. */
export function resolvePairColour(name: string, lookup: (token: string) => string): string {
  return name === "white" ? WHITE : lookup(name);
}

/** Three or six digit hex to 0..255 channels; anything else is refused. */
function parseHex(value: string): [number, number, number] {
  const v = value.trim().toLowerCase();
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v);
  if (!m?.[1]) throw new Error(`not a hex colour: ${value}`);
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Contrast ratio of two hex colours, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(parseHex(a));
  const lb = luminance(parseHex(b));
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}
