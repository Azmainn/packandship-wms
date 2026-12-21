import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { compile } from "tailwindcss";
import { describe, expect, it } from "vitest";
import { CONTRAST_PAIRS, contrastRatio, resolvePairColour } from "../lib/contrast";
import { findTokenViolations } from "./token-rules";

// Spec 0008 AC-1, AC-2, AC-3 and AC-6: tokens are the only source of colour, type,
// shape and motion; their values match the spec; the listed pairs reach contrast; no
// Lucide anywhere.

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

/** `--name: value;` pairs of the first block opened by `selector {` at the start of a line. */
function block(selector: string): Map<string, string> {
  const start = css.search(new RegExp(`^${selector.replace(".", "\\.")} \\{`, "m"));
  if (start < 0) throw new Error(`no ${selector} block in globals.css`);
  const body = css.slice(start, css.indexOf("\n}", start));
  return new Map([...body.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].map((m) => [m[1]!, m[2]!]));
}
const themes = { light: block(":root"), dark: block(".dark") };

/** Spec 0008 token table: [variable, light, dark]. */
const TOKEN_TABLE: [string, string, string][] = [
  ["--background", "#f4f4f4", "#0f0f0f"],
  ...["--foreground", "--card-foreground", "--popover-foreground", "--secondary-foreground"].map(
    (v): [string, string, string] => [v, "#111111", "#f2f2f2"],
  ),
  ["--accent-foreground", "#111111", "#f2f2f2"],
  ["--card", "#ffffff", "#191919"],
  ["--popover", "#ffffff", "#191919"],
  ["--sheet-line", "transparent", "#2a2a2a"],
  ["--shadow-sheet", "0 1px 2px rgb(0 0 0 / 0.04), 0 8px 24px rgb(0 0 0 / 0.06)", "none"],
  ["--primary", "#1f5eff", "#1f5eff"],
  ["--primary-foreground", "#ffffff", "#ffffff"],
  ["--secondary", "#f2f2f2", "#232323"],
  ["--muted", "#f2f2f2", "#232323"],
  ["--accent", "#f2f2f2", "#232323"],
  ["--sidebar-accent", "#e8e8e8", "#232323"],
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
  ["--sidebar", "#f4f4f4", "#0f0f0f"],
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
    const stock = ["bg-red-500", "text-white", "text-lg", "rounded-md", "shadow-md", "bg-black"];
    for (const cls of stock) {
      expect(compiler.build([cls]), cls).not.toContain(`.${cls}`);
    }
    const ours = ["bg-primary", "text-grid", "rounded-sheet", "shadow-raised", "text-tone-red"];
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

  it("sets the sizes the spec names", () => {
    expect(themes.light.get("--control-h")).toBe("36px");
    expect(themes.light.get("--scan-h")).toBe("48px");
    expect(themes.light.get("--sidebar-width")).toBe("240px");
    expect(themes.light.get("--sidebar-rail-width")).toBe("56px");
    expect(css).toMatch(/\[data-density="touch"\] \{\s*--control-h: 44px;/);
    expect(css).toMatch(/--radius-sheet: 4px;/);
    expect(css).toMatch(/--radius-control: 8px;/);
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
