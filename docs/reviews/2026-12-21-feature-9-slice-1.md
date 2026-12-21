# Review, claude/brave-tesla-kkynf2, 2026-12-21

**Reviewed by**: claude-fable-5-2 (author on claude-opus-5-5, per `CLAUDE.md` and the verify ledger)
**Scope**: 45 files, branch vs `origin/main` (2 commits, `cd04087` and `4a32aa4`), feature 9 slice 1 only
**Verdict**: Changes requested

Scope note: the local `main` is 3 commits behind `origin/main`, so `git diff main...HEAD` shows 59 files and pulls in PRs 87 to 89. This review covers `git diff origin/main...HEAD`, which is the two slice 1 commits. Slices 2 and 3 are not expected here and their absence is not flagged.

## Summary

Slice 1 adds Tailwind 4 with the spec 0008 token table, the theme provider, Button, Input, Label, Field, Sheet, Toaster and ThemeChoice, a restyled sign in page, the first part of `/design-system`, `design.md`, and the token, contrast and Lucide tests. The token values, the stock scale removal, the theme default and the font loading are sound and well tested. Three things need fixing before merge: the Toaster is not styled by our tokens at all (Sonner's own stylesheet wins the cascade, plainly visible in dark), links on the pages not yet moved lost their underline, and the token checker misses the most common form of an arbitrary value. None of the "rules that must never be broken" is touched: the diff has no API, schema, money, stock or tenancy change.

What I ran (read only on code): `pnpm --filter @pns/web test` (149 pass), `pnpm --filter @pns/web typecheck`, ESLint on `apps/web`, Prettier on the changed files (all clean), `pnpm --filter @pns/web e2e` against the existing build (10 of 10 pass), and two Playwright probe scripts against the kept stack for the measurements quoted below. The stack and its throwaway database were stopped and dropped afterwards. Not run: the full `pnpm run ci`, `pnpm audit`, and the Docker image build (no Docker daemon here).

## Major

### 🟠 Toasts are not styled by our tokens; Sonner's stylesheet wins, `apps/web/app/globals.css:229`
**Problem**: The block at lines 229 to 238 sets `--normal-bg`, `--normal-text`, `--normal-border`, `--border-radius`, `font-family` and the toast `box-shadow`, but none of it takes effect. Sonner injects its own unlayered `<style>` at the end of `<head>` when its module loads, after the app's CSS link. Its theme rule `[data-sonner-toaster][data-sonner-theme=light|dark]` has higher specificity (0,2,0) than our `[data-sonner-toaster]` (0,1,0), and where specificity is equal (`font-family`, `--border-radius`, and the toast `box-shadow`) Sonner wins by coming later. Measured on `/design-system` in the built app:
- Dark: toast background `rgb(0, 0, 0)` (token `--popover` is `#191919`), border `rgb(51, 51, 51)` (token `#2a2a2a`), text `rgb(252, 252, 252)`, shadow `rgba(0,0,0,.1) 0 4px 12px` (token says none in dark).
- Light: text `rgb(23, 23, 23)` (token `#111111`), border `rgb(237, 237, 237)`, Sonner's shadow, not `--shadow-sheet`.
- Both: `font-family` is Sonner's system stack, not Inter.

shadcn's own Toaster sets these variables through the `style` prop, which beats everything; moving them into CSS to satisfy the token rule dropped them below Sonner's rules.
**Why it matters**: AC-6 says toasts are "styled with our tokens" and section 15 says the same. In dark the toast is a pure black card on a `#0f0f0f` ground that matches no surface in the system, and toasts are the only text in the app not set in Inter. The verify ledger marks this row as passed ("white card") because in light Sonner's default happens to look like our tokens; no test reads the toast's style.
**Suggested fix**: Make the block win on specificity, not order: target `html [data-sonner-toaster][data-sonner-theme]` for the variables and the font, and `[data-sonner-toaster] [data-sonner-toast][data-styled="true"]` for the shadow. The other route is `toastOptions.classNames` on `<Sonner>`, but note Sonner's CSS is unlayered and so beats Tailwind's layered utilities unless they are marked important or `unstyled` is set. Add a Playwright assertion that reads the toast's computed background, text colour, border colour and font family in light and in dark, and correct the AC-6 row in the verify ledger.

### 🟠 Links on the pages not yet moved lost their underline, `apps/web/app/globals.css:215`
**Problem**: Importing Tailwind brings Preflight, which sets `a { color: inherit; text-decoration: inherit }`. The old stylesheet relied on the browser's default underline, and the new base rule at line 215 only sets `color: inherit`. Measured: "Send a new link" on `/reset-password` and "Back to the app" on `/account/security` now compute `text-decoration-line: none` with colour `rgb(17, 17, 17)`. The same applies to "Back to sign in" (`forgot-password/page.tsx:40`), "Sign in" (`reset-password/page.tsx:51`) and "Go to sign in" (`invite/page.tsx:64`). Preflight also removes the bullets and indent of the health list on Overview (`health-status.tsx:26`, `list-style-type: none`, `padding-left: 0`), which is cosmetic.
**Why it matters**: These are the way out of a dead end in the password and invite flows, and they now look exactly like body text, with only the pointer cursor to tell them apart. A user whose reset link has expired sees three plain sentences and no visible action. It also breaks the rule this very change writes into `design.md` ("links are near black and underlined"). The pages stay in this state on `main` and staging until slice 3 moves them. The auth e2e suite does not notice, because it finds links by role and name.
**Suggested fix**: Restore the underline in the base layer (the design rule is global, so `a` in base is the natural home, and `.nav a` already resets it), or, for the smallest blast radius, add `:where(.sheet) a` and `:where(.sheet) ul` rules to the legacy block that slice 3 deletes. If the base rule is chosen, check `Button asChild` around a link still shows no underline.

### 🟠 The token checker passes an arbitrary value once it has a variant in front, `apps/web/checks/token-rules.ts:24`
**Problem**: AC-1 says the test fails on "a raw arbitrary value in a class", and the spec's scope note adds that "a bracket that holds a raw length, number or colour is not" allowed. Run against the checker, all of these pass with no violation:
- `hover:[color:red]`, `md:[font-size:13px]`, `dark:[box-shadow:0_0_12px_blue]`: `ARBITRARY_PROPERTY` (line 24) only matches after whitespace or a quote, so any variant prefix (`:` before the bracket) hides it.
- `min-[900px]:flex`: `ARBITRARY_VALUE` (line 21) treats every bracket followed by `:` as a selector, so a raw breakpoint outside 768, 1024 and 1280 passes.
- `bg-primary/[0.37]`: a bracket after `/` is never looked at.
**Why it matters**: The checker is the only thing that makes "the look cannot decay quietly" true, and the hole is in the ordinary way people write these classes (responsive, hover and dark variants). Slice 2 brings in a large amount of generated shadcn source that the spec expects this test to police. Nothing in the tree uses these forms today, so this is a gap in the guard, not a live violation.
**Suggested fix**: Stop judging by what follows the bracket. Split each class into its variant chain and its utility (on top level `:`, respecting nested brackets and `/name` modifiers). Fail on any bracket in the utility part, on an arbitrary property wherever it sits, and on a variant bracket whose content is a bare number, length or colour. Add a fixture for each form above. The same tokenizer removes the false positives in the Minor finding below.

## Minor

### 🟡 Further gaps in the token checker, `apps/web/checks/token-rules.ts:30`
**Problem**: Also passing today: bare durations (`duration-200`, `delay-75`), although AC-1 says every duration comes from a token; fractional spacing on keys missing from `SPACING_KEYS` (`scroll-mt-1.5`, `translate-1.5`, `leading-4.5`, `border-spacing-1.5`) and the 1 px `p-px`, `m-px`, `gap-px`; named colours anywhere (`<HouseIcon color="red" />`, `color: red` in a CSS file); in `.css` files only five properties are checked, so `padding: 13px`, the `font:` shorthand and `box-shadow: 0 0 12px var(--primary)` (a coloured glow that contains `var(`) pass; an inline style that is not written as `style={` (`{ style: { marginTop: 13 } }` spread onto an element, `el.style["color"]`, `setAttribute("style", ...)`).
**Why it matters**: Each one is a way for a raw value to enter without the test noticing. The spec's own list for the test is narrower than the first sentence of AC-1, so some of these are a spec gap as much as a code gap.
**Suggested fix**: Add `duration-\d` and `delay-\d` (bare numbers) and the missing spacing keys now; decide with the owner whether named colours and CSS module declarations are in scope, and record it in the spec or `design.md` either way.

### 🟡 The checker rejects valid selector variants that slices 2 and 3 will need, `apps/web/checks/token-rules.ts:21`
**Problem**: False positives, all reported as "arbitrary value in a class": `group-data-[state=open]/collapsible:rotate-90`, `peer-data-[size=sm]/menu-button:top-1`, `data-[orientation=vertical]/tabs:flex-col` (a named group or peer puts `/name` between `]` and `:`), and `has-[[data-variant=inset]]:bg-sidebar` (nested brackets). The shadcn sidebar and tabs use exactly these. Also flagged as "raw colour": `#123` in a comment, numeric entities such as `&#160;`, `href="#add"`, and an id selector `#add {` in CSS; and a regex literal such as `/sku-[0-9]+/` is flagged as an arbitrary value.
**Why it matters**: The only escape is `token-exempt`, which silences every rule on that line. A long shadcn class string with one false positive then hides any real raw value on the same line, so false positives turn directly into blind spots.
**Suggested fix**: Covered by the tokenizer in the Major finding. For the colour rule, require the hex to stand where a value can stand (not after `&` and not inside `href="#…"`), and add fixtures for the shadcn forms.

### 🟡 The primary button's hover state drops its label below 4.5 to 1 in light, `apps/web/components/ui/button.tsx:16`
**Problem**: `hover:bg-primary/90` makes the fill 90 percent opaque, so it blends with what is behind it. On the white sheet the white label measures 4.35 to 1, on the grey ground 4.41 to 1 (5.12 at rest). Dark is fine (5.85), and the danger button is fine (5.60).
**Why it matters**: AC-3 holds text to 4.5 to 1, and this is the one main action on every screen. The contrast test cannot see it because the hover colour is not a token, and axe does not test hover.
**Suggested fix**: Hover should go darker, not lighter. Add a hover token for the accent (owner decision, since it adds a row to the token table) and include white on it in `CONTRAST_PAIRS`.

### 🟡 The selected theme pill is marked only by a 1.1 to 1 fill, `apps/web/components/app/theme-choice.tsx:27`
**Problem**: The checked option removes its border (`has-checked:border-transparent`) and takes `bg-selected`. Measured: `#eef3ff` on the white sheet is 1.11 to 1, `#18233d` on the dark sheet is 1.13 to 1. The radio itself is `sr-only`, so that fill is the whole state indicator. In forced colours mode backgrounds are replaced and the checked state disappears entirely.
**Why it matters**: WCAG 1.4.11 asks 3 to 1 for the visual information that identifies a control's state, and the spec's own amendment 3 is about control edges reaching 3 to 1. The selected option is the one a low vision user most needs to find, and it is the faintest of the three.
**Suggested fix**: Keep a visible mark on the checked pill: the spec's token table already names `--selected-foreground` for a "selected option mark", so a check icon or a `--selected-foreground` border would do, and both pass 3 to 1 in each theme.

### 🟡 Three showcase sections have a broken `aria-labelledby`, `apps/web/app/(app)/design-system/showcase.tsx:111`
**Problem**: The id is built as `ds-${title}`, and three titles contain spaces ("Colour roles", "Measured contrast", "Shape and shadow"). `aria-labelledby` is a space separated list of ids, so `ds-Colour roles` points at `ds-Colour` and `roles`, neither of which exists (confirmed in the browser).
**Why it matters**: Those sections have no accessible name, and axe reports references to missing ids under `aria-valid-attr-value`, which is in the serious and critical set AC-12 requires to be empty on this very page in slice 2.
**Suggested fix**: Derive the id from a slug of the title, or use `useId`.

### 🟡 A loading button drops keyboard focus to the page body, `apps/web/components/ui/button.tsx:55`
**Problem**: `loading` sets the native `disabled` attribute. A disabled element cannot hold focus, so when the user activates a focused button, focus falls to `<body>`. Measured on sign in: focus the Sign in button, press Enter with a wrong password, and after the error appears `document.activeElement` is `BODY`. The same happens on the showcase's "Click to load".
**Why it matters**: A screen reader user loses their place at the moment the form reports an error, and the button is not refocused when loading ends. Every form built on Button inherits this.
**Suggested fix**: For `loading`, keep the button focusable: set `aria-disabled="true"` and ignore clicks instead of setting `disabled` (the styles for `aria-disabled` are already in the class list). Keep the native attribute for a plain `disabled`.

### 🟡 The legacy styles do reach a new component placed inside an old sheet, `apps/web/app/globals.css:286`
**Problem**: The comment at line 240 says the legacy rules "never reach a new component". That holds only because no new component currently sits inside `.sheet` or `.nav`. The rules are in the base layer, so a utility wins only for a property the component sets. Measured by placing the new components inside a `.sheet`: the Button becomes 44 px tall (`min-height: 44px`, line 296), the primary and ghost buttons gain a 1 px `#8a8a8a` border (line 299), the ghost button gains a white fill (line 300), the Input becomes 44 px tall (line 292), and a `SheetTitle` heading gains a 24 px bottom margin (line 267).
**Why it matters**: No visible bug today. Slice 3 moves seven pages, and the natural way is one control at a time, which puts new Buttons and Inputs inside the old `Sheet` from `app/ui.tsx` and produces exactly these mismatches.
**Suggested fix**: Either reword the comment and note in the slice 3 plan that a page moves whole (wrapper first), or make the legacy element rules skip new components, for example `button:not([data-slot])` and `:is(input, select):not([data-slot])`.

### 🟡 A new Playwright spec file will silently not run, `apps/web/playwright.config.ts:13`
**Problem**: `testMatch: "*.spec.ts"` was replaced by two projects that each name one file. A third spec file matches no project and is skipped with no warning.
**Why it matters**: Slices 2 and 3 add several browser tests (axe, sizes, the six role sidebar, the URL guard). One forgotten config line and a required AC test never runs while CI stays green. The dependency setup itself is correct: `auth` runs first, and a failure there skips the rest.
**Suggested fix**: Give the second project `testMatch: "*.spec.ts"` with `testIgnore: "auth.spec.ts"`, so everything except the auth story lands in it by default.

### 🟡 The live contrast assertion can pass without measuring anything, `apps/web/e2e/design-system.spec.ts:49`
**Problem**: The test asserts that no cell reads "(fails)" (also at line 119). Before the token values are read, and whenever a value cannot be parsed, the cell shows "…" (`showcase.tsx:151`), which also satisfies the assertion. The values are read in a `requestAnimationFrame` after mount, so the check can run before them.
**Why it matters**: The ledger cites this as live evidence for AC-3 in dark. If the CSS minifier ever emits a form `parseHex` refuses, every row would show "…" and the test would still pass.
**Suggested fix**: Also assert that the number of rows showing a numeric ratio equals the number of pairs, and that no cell shows "…".

### 🟡 The dark sheet has no shadow only because the declaration is invalid, `apps/web/app/globals.css:149`
**Problem**: `shadow-raised` compiles to `box-shadow: var(--tw-inset-shadow), …, var(--tw-ring-shadow), var(--tw-shadow)`. With `--shadow-sheet: none` the list ends in `none`, which is not valid inside a list, so the whole declaration is dropped at computed value time and falls back to no shadow.
**Why it matters**: It gives the right picture today. But the same declaration carries Tailwind's ring and inset shadows, so an element with `shadow-raised` plus any `ring-*` or `inset-shadow-*` class loses those too in dark only. Overlays in slice 2 use this token and shadcn overlays commonly carry a ring.
**Suggested fix**: Use a value that is valid in a list for "no shadow" in dark (a zero size transparent shadow), and update the spec table row and the token test with it; or keep `none` and record the trap in `design.md` so nobody pairs a ring with `shadow-raised`.

## Nits

- ⚪ `apps/web/components/ui/button.tsx:51`, no default `type="button"`, so a secondary Button inside a form submits it.
- ⚪ `apps/web/components/ui/button.tsx:55`, with `asChild`, `disabled` and `loading` are silently ignored (no `aria-disabled`, no spinner, the link stays clickable).
- ⚪ `apps/web/components/ui/button.tsx:19`, the danger label uses `text-primary-foreground` while the contrast test pins literal white on `--destructive`; the two can drift apart.
- ⚪ `apps/web/components/ui/field.tsx:1`, `"use client"` plus a render function child means a Field can never be used from a server component; `useId` does not need the directive.
- ⚪ `apps/web/components/ui/label.tsx:13`, `peer-disabled:` can never match, because the Label comes before its input.
- ⚪ `apps/web/components/ui/input.tsx:11`, 14 px text at 44 px touch height makes iOS Safari zoom the page on focus; consider 16 px under touch density.
- ⚪ `apps/web/components/app/theme-choice.tsx:31`, the fixed `name="theme"` joins two instances on one page into a single radio group.
- ⚪ `apps/web/lib/showcase.ts:5`, the showcase is visible when `DEPLOY_ENV` is missing at run time (it defaults to `development`). This follows the spec, but it fails open.
- ⚪ `apps/web/app/globals.css:21`, with `--breakpoint-*: initial` the `sm:` and `2xl:` variants no longer exist and Tailwind drops them silently; pasted shadcn classes such as `sm:max-w-lg` will do nothing. The checker could flag them.
- ⚪ `apps/web/e2e/design-system.spec.ts:108`, the "no flash" probe reads the class at `DOMContentLoaded`, which can come after first paint. The mechanism is right (the theme script precedes the content in `<body>`), the probe is just weaker than the ledger says.
- ⚪ `design.md:103`, tells authors to mark Button icons with `data-icon="inline-start"`, but Button has no rule that reads it.
- ⚪ `docs/reviews/2026-12-21-feature-9-slice-1-verify.md:42`, says 9 of 9 e2e tests and 3 showcase tests; the suite is now 10 and 4.

## Strengths

- The token test proves the stock scales are gone by compiling `globals.css` with Tailwind and asking for `bg-red-500`, `text-lg` and the rest, and it pins every token value to the spec table in both themes. That is a real check, not a grep.
- `lib/contrast.ts` is shared by the unit test and the showcase, so the page and the test measure the same pairs the same way, and a guard case shows the old label grey failing.
- Theme handling is correct: Light by default whatever the device prefers (tested with a dark device), the theme script sits before the page content, `suppressHydrationWarning` is on `<html>` only, the font class survives the theme class change, and only a theme name is stored.
- Verify found two real accessibility bugs (the missing input focus ring and the loading button's lost name), fixed them and added e2e assertions for both.
- Scoping the old styles with `:where()` in the base layer keeps their specificity at zero, which is the right containment idea even though it needs the caveat above.
- Docker and Render: no finding. The image does a full install before the build (so Tailwind, a dev dependency, is present), the font resolves through `apps/web/node_modules` created inside the image, `.next/static` (which carries the font) is copied to the runtime stage, and none of the new packages has an install script, so `allowBuilds` needs no change. I could not build the image here; the CI images job is the proof.
- `cn` is taught the custom scale names, with a test that shows `text-grid` surviving next to a text colour.

## Test coverage

Test signal: configured. Unit: the checker has its own fixtures, every file in `app`, `components` and `lib` is scanned, token values, contrast pairs, the Lucide rule, `cn` and `showcaseVisible` are covered (149 tests pass). Browser: signed out redirect, no third party request, Inter from our origin, focus ring, loading button name, field error wiring, control heights, and the three theme behaviours (10 of 10 pass; CI runs `pnpm e2e`).

Gaps that let findings through: nothing reads the toast's computed style (first Major); nothing looks at the pages not yet moved beyond role and name selectors (second Major); the checker fixtures have no variant prefixed arbitrary property, no raw length in a variant bracket and no named group variant (third Major and the false positives); the hover state of the primary button is outside the contrast pairs; the live contrast check can pass empty. No tenant isolation or role visibility test is owed in this slice, since it adds no endpoint.

## Resolution (Opus 5.5, 21 Dec 2026)

Every major and minor is fixed or recorded; e2e 10 of 10 and `pnpm run ci` green after the fixes.

| Finding | Outcome |
| --- | --- |
| Major: Toaster not styled by tokens | Fixed. `globals.css` targets `html [data-sonner-toaster][data-sonner-theme]` and `html … [data-sonner-toast][data-styled="true"]`, one element more specific than Sonner. The e2e theme test now reads the toast's background, border, font and shadow in light and dark. Verify ledger AC-6 row corrected |
| Major: links lost their underline | Fixed in the base layer (`a` underlined, 4 px offset); Button adds `no-underline` for `asChild` links; the legacy sheet gets list bullets back. The e2e checks "Forgot password?" and "Send a new link" on `/reset-password` |
| Major: checker passes arbitrary values behind a variant | Fixed. `token-rules.ts` now splits each string literal into classes and each class into variants and utility on top level `:`. Fixtures for `hover:[color:red]`, `md:[font-size:13px]`, `bg-primary/[0.37]`, `min-[900px]:` |
| Minor: further checker gaps | Fixed: bare `duration-`/`delay-`, the missing spacing keys, `*-px`, named colour props, style objects, `el.style[…]`, `setAttribute("style")`, any raw length or time in other CSS files, and `sm:`/`2xl:` (nit). Recorded in `design.md` |
| Minor: false positives on shadcn variants, `&#160;`, `href="#…"`, comments | Fixed, with fixtures. `token-exempt` still mutes the whole line; recorded in `design.md` |
| Minor: primary hover contrast | Fixed without a new token: hover is `brightness-90` (darker), so white text only gains contrast. Danger likewise |
| Minor: selected theme pill 1.1 to 1 | Fixed: the checked pill has a `--selected-foreground` edge (5.12 light, 7.12 dark on the sheet); e2e reads it |
| Minor: broken `aria-labelledby` | Fixed with `useId` |
| Minor: loading button drops focus | Fixed: `loading` uses `aria-disabled` and refuses clicks, so the button keeps focus; e2e presses Enter on a focused Sign in with a wrong password and checks focus stays |
| Minor: legacy styles reach new components | Fixed: the element rules skip `[data-slot]`, and SheetTitle's heading carries one. Comment reworded; slice 3 still moves pages whole |
| Minor: a new spec file would not run | Fixed: the second project is `app`, matching every `*.spec.ts` except the auth story |
| Minor: live contrast check passes unmeasured | Fixed: the e2e requires every ratio cell to be a number and no "(fails)" |
| Minor: dark `--shadow-sheet: none` trap | Recorded in `design.md` (the value is pinned by the spec table; no element pairs a ring with `shadow-raised`) |
| Nits | Fixed: Button defaults to `type="button"`; `asChild` honours `disabled`; Field drops `"use client"`; Label drops the dead `peer-disabled`; Input uses 16 px text on a coarse pointer; ThemeChoice radio name from `useId`; `design.md` icon wording; ledger counts. Left as is: danger label colour token (same value as the pinned white), showcase visible when `DEPLOY_ENV` is unset (the spec's rule; staging and production set it), the `DOMContentLoaded` no flash probe (mechanism confirmed correct by the reviewer) |
