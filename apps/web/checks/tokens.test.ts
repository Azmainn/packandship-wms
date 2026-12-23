import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { compile } from "tailwindcss";
import { describe, expect, it } from "vitest";
import { CONTRAST_PAIRS, contrastRatio, resolvePairColour } from "../lib/contrast";
import { findTokenViolations } from "./token-rules";

// Spec 0008 AC-1, AC-2, AC-3 and AC-6, with the values and pairs of spec 0011 AC-1 and
// AC-2: tokens are the only source of colour, type, shape and motion; their values
// match the spec; the listed pairs reach contrast; no Lucide anywhere.

const WEB = join(__dirname, "..");
const GLOBALS = join(WEB, "app", "globals.css");
const css = readFileSync(GLOBALS, "utf8");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** The token test scope: app, components and lib, without tests and globals.css. */
const scanned = ["app", "components", "lib"]
  .flatMap((d) => walk(join(WEB, d)))
  .filter((p) => /\.(tsx?|css)$/.test(p))
  .filter((p) => !/\.test\.tsx?$/.test(p) && p !== GLOBALS);

/**
 * `--name: value;` pairs of the first block opened by `selector {` at the start of a
 * line. White space is collapsed, so a value wrapped over two lines still matches.
 */
function block(selector: string): Map<string, string> {
  const start = css.search(new RegExp(`^${selector.replace(".", "\\.")} \\{`, "m"));
  if (start < 0) throw new Error(`no ${selector} block in globals.css`);
  const body = css.slice(start, css.indexOf("\n}", start));
  return new Map(
    [...body.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].map((m) => [
      m[1]!,
      m[2]!.replace(/\s+/g, " "),
    ]),
  );
}
const themes = { light: block(":root"), dark: block(".dark") };

/** Spec 0011 token table: [variable, light, dark]. */
const TOKEN_TABLE: [string, string, string][] = [
  ["--background", "#f8f8f8", "#0f0f0f"],
  ...["--foreground", "--card-foreground", "--popover-foreground", "--secondary-foreground"].map(
    (v): [string, string, string] => [v, "#111111", "#f2f2f2"],
  ),
  ["--accent-foreground", "#111111", "#f2f2f2"],
  ["--card", "#ffffff", "#191919"],
  ["--popover", "#ffffff", "#191919"],
  ["--sheet-line", "#e4e4e4", "#2a2a2a"],
  [
    "--shadow-sheet",
    "0 0 0 1px rgb(0 0 0 / 0.08), 0 8px 24px rgb(0 0 0 / 0.1)",
    "0 0 0 1px #2c2c2c, 0 8px 32px rgb(0 0 0 / 0.45)",
  ],
  [
    "--control-shadow",
    "0 0 0 1px rgb(0 0 0 / 0.09), 0 1px 1px rgb(0 0 0 / 0.05)",
    "0 0 0 1px rgb(255 255 255 / 0.09)",
  ],
  ["--primary-top", "#2b67ff", "#2b67ff"],
  ["--primary-bottom", "#1a55ee", "#1a55ee"],
  ["--primary-hover-top", "#2560f6", "#2560f6"],
  ["--primary-hover-bottom", "#154ee2", "#154ee2"],
  ["--primary-pressed-top", "#184fe0", "#184fe0"],
  ["--primary-pressed-bottom", "#1d58ee", "#1d58ee"],
  [
    "--primary-shadow",
    "inset 0 1px 0 rgb(255 255 255 / 0.25), inset 0 -1px 0 rgb(11 47 156 / 0.35), 0 0 0 1px #1a4fdb, 0 1px 1px rgb(0 0 0 / 0.16), 0 2px 4px rgb(0 0 0 / 0.18)",
    "inset 0 1px 0 rgb(255 255 255 / 0.2), inset 0 -1px 0 rgb(11 47 156 / 0.45), 0 0 0 1px #1a4fdb, 0 1px 1px rgb(0 0 0 / 0.4), 0 2px 4px rgb(0 0 0 / 0.35)",
  ],
  [
    "--primary-shadow-pressed",
    "inset 0 1px 3px rgb(8 32 112 / 0.55), inset 0 0 0 1px rgb(11 47 156 / 0.2), 0 0 0 1px #1a4fdb",
    "inset 0 1px 3px rgb(8 32 112 / 0.65), inset 0 0 0 1px rgb(11 47 156 / 0.3), 0 0 0 1px #1a4fdb",
  ],
  ["--primary", "#1f5eff", "#1f5eff"],
  ["--primary-foreground", "#ffffff", "#ffffff"],
  ["--secondary", "#f2f2f2", "#232323"],
  ["--muted", "#f2f2f2", "#232323"],
  ["--accent", "#f2f2f2", "#232323"],
  ["--sidebar-accent", "#f0f0f0", "#1a1a1a"],
  ["--nav-active", "#ededed", "#232323"],
  ["--nav-foreground", "#6b6b6b", "#8a8a8a"],
  ["--overlay", "rgb(17 17 17 / 0.3)", "rgb(0 0 0 / 0.6)"],
  ["--muted-foreground", "#6b6b6b", "#a3a3a3"],
  ["--subtle", "#8a8a8a", "#858585"],
  ["--selected", "#eef3ff", "#18233d"],
  ["--selected-foreground", "#1f5eff", "#7ea2ff"],
  ["--border", "#ececec", "#2a2a2a"],
  ["--input", "#8a8a8a", "#858585"],
  ["--ring", "#1f5eff", "#7ea2ff"],
  ["--destructive", "#b42318", "#b42318"],
  ["--destructive-text", "#b42318", "#ff8a7a"],
  ["--tone-grey", "#8a8a8a", "#858585"],
  ["--tone-blue", "#1f5eff", "#7ea2ff"],
  ["--tone-green", "#178a48", "#3ecf7a"],
  ["--tone-amber", "#b86e00", "#f0a83a"],
  ["--tone-red", "#d92d20", "#ff6b5c"],
  ["--sidebar", "#f8f8f8", "#0f0f0f"],
  ["--sidebar-foreground", "#111111", "#f2f2f2"],
];

describe("token rule (AC-1)", () => {
  it("scans the app, component and lib sources", () => {
    expect(scanned.length).toBeGreaterThan(10);
  });

  it.each(scanned.map((p) => [relative(WEB, p), p]))("%s uses tokens only", (_name, path) => {
    const kind = path.endsWith(".css") ? "css" : path.endsWith(".tsx") ? "tsx" : "ts";
    expect(findTokenViolations(readFileSync(path, "utf8"), kind)).toEqual([]);
  });

  it("removes Tailwind's stock colour, text size, radius and shadow scales", async () => {
    const require = createRequire(import.meta.url);
    const twDir = dirname(require.resolve("tailwindcss/package.json"));
    const compiler = await compile(css, {
      base: dirname(GLOBALS),
      loadStylesheet: (id, base) => {
        const path = id === "tailwindcss" ? join(twDir, "index.css") : join(base, id);
        return Promise.resolve({ path, base: dirname(path), content: readFileSync(path, "utf8") });
      },
    });
    const stock = [
      "bg-red-500",
      "text-white",
      "text-lg",
      "rounded-md",
      "shadow-md",
      "bg-black",
      // Names of spec 0008 that spec 0011 removed.
      "text-grid",
      "rounded-sheet",
    ];
    for (const cls of stock) {
      expect(compiler.build([cls]), cls).not.toContain(`.${cls}`);
    }
    const ours = [
      "bg-primary",
      "bg-nav-active",
      "text-nav-foreground",
      "text-md",
      "rounded-frame",
      "rounded-row",
      "rounded-box",
      "shadow-raised",
      "shadow-control",
      "text-tone-red",
    ];
    for (const cls of ours) {
      expect(compiler.build([cls]), cls).toContain(`.${cls}`);
    }
  });
});

describe("token values (AC-2)", () => {
  it.each(TOKEN_TABLE)("%s matches the spec in light and dark", (name, light, dark) => {
    expect(themes.light.get(name)).toBe(light);
    expect(themes.dark.get(name)).toBe(dark);
  });

  it("shows every token on the showcase page (spec 0011 AC-17)", () => {
    const showcase = readFileSync(join(WEB, "app/(app)/design-system/showcase.tsx"), "utf8");
    const missing = [...themes.light.keys()].filter((name) => !showcase.includes(`"${name}"`));
    expect(missing).toEqual([]);
  });

  it("sets the sizes the spec names", () => {
    const sizes = {
      "--control-h": "32px",
      "--control-sm-h": "28px",
      "--option-h": "32px",
      "--row-h": "44px",
      "--scan-h": "48px",
      "--sidebar-width": "240px",
      "--sidebar-rail-width": "56px",
      "--drawer-width": "480px",
      "--drawer-wide-width": "640px",
      "--bulk-bar-h": "56px",
    };
    for (const [name, value] of Object.entries(sizes))
      expect(themes.light.get(name), name).toBe(value);
    const touch = "--control-h: 44px;\\s*--control-sm-h: 44px;\\s*--option-h: 44px;\\s*\\}";
    expect(css).toMatch(new RegExp(`\\[data-density="touch"\\] \\{\\s*${touch}`));
    expect(css).toMatch(
      new RegExp(`\\(pointer: coarse\\), \\(width < 768px\\) \\{\\s*:root \\{\\s*${touch}`),
    );
  });

  it("sets the type and shape scales, and nothing else in them", () => {
    const scale = (kind: string) =>
      Object.fromEntries(
        [...css.matchAll(new RegExp(`^  --${kind}-([\\w-]+): ([^;]+);`, "gm"))].map((m) => [
          m[1]!,
          m[2]!,
        ]),
      );
    expect(scale("text")).toEqual({
      xs: "12px",
      "xs--line-height": "16px",
      sm: "13px",
      "sm--line-height": "20px",
      md: "14px",
      "md--line-height": "20px",
      base: "16px",
      "base--line-height": "24px",
      xl: "20px",
      "xl--line-height": "28px",
      "2xl": "28px",
      "2xl--line-height": "36px",
    });
    expect(scale("radius")).toEqual({ frame: "12px", control: "8px", row: "6px", box: "4px" });
    expect(css).toMatch(/--spacing: 4px;/);
    expect(css).toMatch(/--default-transition-duration: 150ms;/);
  });
});

describe("contrast (AC-3)", () => {
  for (const [theme, tokens] of Object.entries(themes)) {
    it.each(CONTRAST_PAIRS.map((p) => [p.fg, p.bg, p.min] as const))(
      `${theme}: %s on %s reaches %s to 1`,
      (fg, bg, min) => {
        const lookup = (t: string) => {
          const v = tokens.get(t);
          if (!v) throw new Error(`${t} is not set in ${theme}`);
          return v;
        };
        const ratio = contrastRatio(resolvePairColour(fg, lookup), resolvePairColour(bg, lookup));
        expect(ratio).toBeGreaterThanOrEqual(min);
      },
    );
  }

  // The two values nearest their bar: a step further and the listed pair fails (AC-2).
  it.each([
    ["--nav-active", "#e8e8e8", "--muted-foreground"],
    ["--primary-top", "#3d74ff", "--primary-foreground"],
  ])("would fail with %s at %s", (bg, worse, fg) => {
    const pair = CONTRAST_PAIRS.find((p) => p.fg === fg && p.bg === bg)!;
    expect(contrastRatio(themes.light.get(fg)!, worse)).toBeLessThan(pair.min);
  });

  it("would fail with the old label grey", () => {
    expect(contrastRatio("#8a8a8a", "#ffffff")).toBeLessThan(4.5);
  });
});

describe("icons (AC-6)", () => {
  it("never imports Lucide", () => {
    const sources = ["app", "components", "lib", "checks", "e2e"]
      .flatMap((d) => walk(join(WEB, d)))
      .filter((p) => /\.(tsx?|mts|css)$/.test(p) && !p.endsWith("tokens.test.ts"));
    const offenders = sources.filter((p) => /lucide/i.test(readFileSync(p, "utf8")));
    expect(offenders.map((p) => relative(WEB, p))).toEqual([]);
    const pkg = readFileSync(join(WEB, "package.json"), "utf8");
    expect(pkg).not.toMatch(/lucide/i);
  });
});
