# 0011. New light look

**Date**: 2026-12-23
**Status**: Accepted

## Summary

The owner did not like the feel of today's app, was shown three clickable looks, and picked "New light". This spec restyles what exists today (the design tokens, the shell, the shared parts and the Phase 0 screens) to that look: one framed white work panel on a light grey ground, a quiet sidebar with a grey active row, smaller controls and text, and hairline edges in place of dark outlines. Blue stays the only accent colour, and the one main button gets a slightly physical feel (a soft shade and a small shadow, and it sinks a little when pressed). Nothing changes in how the app behaves, and no table, API or package changes. It is built in three slices, and it changes a handful of written look rules, which are listed line by line so the owner's go covers each one by name.

## Requirements

**User stories**:
- As the owner, I want the app to look like the "New light" pictures I picked, so that it has the calm feel I asked for.
- As the owner, I want no extra colours, only the blue, and main buttons that feel a little analogue, so that the app is calm and its one important action still invites a press.
- As a warehouse operator, I want scan targets and touch controls to stay large, so that the new look does not slow me down on a tablet.
- As a low vision or keyboard user, I want every field edge, focus ring and text pair to stay readable, so that the calmer look costs me nothing.
- As the teammate who builds Phase 1, I want the shared parts already in the new look, so that my screens match the pictures without me restyling anything.
- As a reviewer, I want every changed look rule written as an old line and a new line, so that I can check the documents against the build.

**Acceptance criteria** (the contract; each is checked on its own):

- **AC-1**: `apps/web/app/globals.css` holds exactly the values in the token tables in Feature design, in light and in dark. `--radius-sheet` and the `text-grid` size are gone, with no use left anywhere. `apps/web/checks/tokens.test.ts` pins every row of both tables. The token rule of spec 0008 AC-1 still passes, and this work adds no new `token-exempt` line.
- **AC-2**: The contrast test checks every pair listed under "Contrast pairs" in both themes: text pairs at 4.5 to 1 or better, non text pairs at 3 to 1 or better. Setting `--nav-active` to `#e8e8e8` in light makes it fail, and so does setting `--primary-top` to `#3d74ff`.
- **AC-3**: From 768 px up, every page under the shell is drawn inside one frame: `--card` fill, a 1 px `--sheet-line` edge, 12 px corners, no shadow, 8 px from the top, right and bottom of the window, flush against the sidebar, and at least the window height minus 16 px tall. The page scrolls; the frame grows with it. The title bar is the first thing inside the frame: at least 52 px tall, a 1 px `--border` line under it, the title as the page's `h1` at 14/20 weight 600, the description (when there is one) beside it at 13 px in `--muted-foreground`, and the one main action at the right. Below 768 px the frame fills the screen with no edge, no corners and no gap, and the description sits on its own line under the title.
- **AC-4**: The sidebar sits on the ground with no panel, border or shadow of its own. A nav row is `--control-h` tall (32 px, 44 px under touch) with 6 px corners and a 16 px icon. An inactive row has `--nav-foreground` text at weight 400 and a `--subtle` icon in Light weight; on hover it gets the `--sidebar-accent` fill and `--foreground` text and icon. The active row has the `--nav-active` fill, `--foreground` text at weight 500, a `--foreground` icon in Regular weight and `aria-current="page"`. No blue, glow or edge bar appears in the sidebar outside a focus ring. Order, items per role, collapse and rail, slide over menu, client switcher and user menu behave as spec 0008 AC-13 to AC-18, and the existing shell browser tests pass.
- **AC-5**: Controls are 32 px tall by default and 44 px when the pointer is coarse, when the window is narrower than 768 px, or inside `data-density="touch"`. Small buttons and tabs are 28 px (44 px under touch). Menu, Select and combobox options are 32 px (44 px under touch). The scan input is 48 px. No interactive target on the showcase page is smaller than 24 by 24 px. A Playwright test measures all of this on the showcase page.
- **AC-6**: Interface text is 13 px with a 20 px line at every window width (the computed font size of `body` is 13 px at 1280 px and at 390 px). Text inside a field is 16 px when the pointer is coarse. Scan screens keep 16/24. Only the six sizes in the type table exist as classes. Only the weights 400, 500 and 600 are used, and no letter spacing or font feature rule is added.
- **AC-7**: Buttons are pills with 12 px side padding. Primary is the main button of AC-21. Secondary is a `--card` fill with no border and the `--control-shadow` hairline; its hover is the `--accent` fill. Ghost and danger keep their flat fills. Tabs are 28 px pills: an inactive tab has a 1 px `--sheet-line` edge and `--muted-foreground` text; the active tab has the `--nav-active` fill, no edge and `--foreground` text. A Tag is a 24 px pill with no fill, a 1 px `--sheet-line` edge and `--foreground` text; a StatusPill is that Tag plus one tone dot. TimeRange is a `--secondary` pill track whose chosen item is `--card` with the `--control-shadow` hairline and `--foreground` text at weight 500. ThemeChoice keeps its pill radios and keeps the `--selected-foreground` edge on the checked pill.
- **AC-8**: Every field (Input, Select trigger, Combobox trigger, ScanInput, the Checkbox box, the Switch track) has a 1 px `--input` edge in every place it is used, in both themes, including inside a FilterBar. A field inside a FilterBar has the `--secondary` fill and turns to `--card` on focus; everywhere else a field is `--card`. FilterBar keeps a visible label over every filter. A Playwright test reads the computed edge colour of each field kind on the showcase page, inside and outside the FilterBar, in both themes.
- **AC-9**: A table body row is 44 px tall at every density and holds one line: cells do not wrap. The header row is 32 px with no fill and 12 px `--muted-foreground` sentence case labels. Row lines are `--border`, a selected row is `--selected`, and hover on a row that opens a record is `--accent`. On Store management and User management the table runs from edge to edge of the frame, and its first and last cells keep a 16 px inset. A Playwright test finds every body row of the showcase orders table 44 px tall at 1280 px and at 390 px, including a row with long made up text.
- **AC-10**: From 768 px up the detail drawer floats: 8 px from the top, right and bottom of the window, 12 px corners, the floating layer shadow, 480 px wide and 640 px when wide. Its header is at least 52 px tall. Below 768 px it fills the screen with no corners. It behaves as spec 0008 AC-8, and the existing drawer tests pass, including the 480 and 640 px width test.
- **AC-11**: Floating layers share one look: `--popover` or `--card` fill, the `--shadow-sheet` shadow (class `shadow-raised`) and no border of their own. Dialogs have 12 px corners. Menus, Select lists, the combobox list, popovers and toasts have 8 px corners. `--shadow-sheet` is a real shadow in both themes, so nothing depends on it being `none`.
- **AC-12**: The bulk bar is fixed to the bottom of the window, 56 px tall, `--card` with a 1 px `--sheet-line` line on top and no shadow. From 768 px up its left edge is at `--shell-inset` and its right edge is 8 px in, so it lines up with the frame. Below 768 px it is full width. It appears only with a selection and reserves its height, as spec 0008 AC-7.
- **AC-13**: The pages outside the shell (sign in, sign in code, forgot password, reset password, invite, the root error page, account security) show one card centred on the ground: `--card` fill, a 1 px `--sheet-line` edge, 12 px corners, no shadow, 420 px wide at most (880 px for account security). The existing auth browser tests pass.
- **AC-14**: Blue (`--primary`, `--ring`, `--selected`, `--selected-foreground`, `--tone-blue`) appears only on the one main button, a selected row or option, a checked checkbox, a switch that is on, the checked theme pill's edge, the More filters count, a focus ring, a progress fill and a blue status dot. No other colour is added: no tinted status pill, no colour per client, no coloured groups in the menu. The five status dots and the danger red stay exactly as spec 0008 has them, because they carry meaning. A Playwright test reads the computed colours of the active nav row, its icon, the active tab and a link, and finds no blue.
- **AC-15**: Settings still offers Light, Dark and Match device, a new browser still starts Light, and the choice still survives a reload with no flash (spec 0008 AC-4 stands). Dark has the same shape as light (frame, hairlines, sizes, floating drawer) with the dark column of the token tables.
- **AC-16**: The axe scan of spec 0008 AC-12 (the showcase, Overview and sign in pages, light and dark, 1280 and 390 px wide, WCAG 2.2 level A and AA rules) finds no serious or critical issue. Every interactive element still shows the 2 px `--ring` focus ring and can be used with the keyboard alone, and the skip link still works. A chosen item (active nav row, active tab, chosen time range) always differs from the others by text colour and weight as well as by its fill, never by the fill alone.
- **AC-17**: `/design-system` renders inside the frame through `AppPage`, shows every token in the token tables (the new ones too) and every component in every state in the new look, in both themes, and its live contrast table lists every pair of AC-2 with none failing. Its made up orders screen is built only from the shared parts and has no search box, no counts beside nav items and no keyboard hint chips.
- **AC-18**: Behaviour does not change. The work touches no file under `apps/api` or `packages/`, adds no migration, adds or removes no dependency, adds no environment variable, and adds or removes no component from the spec 0008 component set. The nav table, role matrix, routes and guards are untouched. Every existing unit and browser test passes; a test is edited only where it pins an old look value (the list is in Feature design).
- **AC-19**: `design.md` and `design-refs/README.md` read as this spec says, and `apps/web/checks/design-doc.test.ts` passes with its names updated. After the owner's go, every row of the "Rule changes" section reads as its New line in the named file, and no other rule line in those files has changed.
- **AC-20**: Full page screenshots are saved with the verify ledger: `/design-system`, Overview, Store management (the list, and the list with a client's drawer open), User management and sign in, each in light and in dark, at 1280 px and at 390 px wide (24 pictures), plus a close picture of the main button at rest, on hover and pressed, in light and in dark (6 pictures). The ledger compares the light ones by eye with `design-refs/new-light/` on the points in "What to compare", and the main button with `design-refs/new-light/main-button.webp`, and the owner approves the look from them.
- **AC-21**: The main button (Button `variant="primary"`, at every size) feels physical, in both themes. At rest it has a top to bottom shade from `--primary-top` to `--primary-bottom`, the `--primary-shadow` layers (a 1 px light inner top edge, a 1 px darker inner lower edge, a 1 px outer edge and a small neutral drop shadow) and white text. On hover, with a pointer that can hover, the shade is `--primary-hover-top` to `--primary-hover-bottom`. While pressed it moves down 1 px, the shade is `--primary-pressed-top` to `--primary-pressed-bottom`, and the shadow is `--primary-shadow-pressed` (an inner shadow, no drop shadow). Disabled and loading are flat: the plain `--primary` fill, no shadow, no movement. When the device asks for reduced motion it does not move. Its focus ring sits 3 px out, so it clears the outer edge. Nothing else has any of this: a Playwright test finds a gradient background on the primary button only, and none on the secondary, ghost and danger buttons, a tab, a tag, a nav row and the frame; it also reads the 1 px move while the mouse is held down, and no move under reduced motion or when disabled.

## Decision

**Chosen option**: Option 2: restyle the tokens and the shared parts in place, to our own measured values (see [rationale.md](rationale.md)).

The existing tokens, shell and components are changed where they stand; no second theme, flag or parallel set of parts is added. The values are ours: the sketch in `design-refs/new-light/prototype-looks.css` is followed for shape and feel, and each value is then set on our 4 px grid, in our own neutral greys, and measured for contrast. (basis: spec 0008, one token file and one component set; `design-refs/README.md`, "the CSS is a sketch, not code to paste")

**What the owner decided (all on 23 Dec 2026)**:
1. The direction: "New light".
2. "Nope, the colour added looks slop. back to the new light. no need colours. maybe make the important CTA buttons little analogue. thats it. only the blue is fine." So: blue is the only accent; tinted status pills and a colour per client were tried and turned down; the main button, and only it, gets a physical feel (AC-21, reference `design-refs/new-light/main-button.webp`).
3. The dark theme gives the main button the same treatment, with values measured for dark.

**The rest.** Every other detail in this spec (the 24 numbered calls in `rationale.md`, and the values that follow from them) was made by the spec writer. The owner gave the go for the build and for the rule changes R1 to R8 on 23 Dec 2026 ("Build New light") and overruled none. The result still gets the owner's eye on the AC-20 screenshots.

**Implementation skills**: `shadcn` (`shadcn-ui/ui`, `.agents/skills/shadcn/`; `customization.md` and `design-system.md`) · `vercel-react-best-practices` (`vercel-labs/agent-skills`, `.agents/skills/`) · `playwright-cli` (`microsoft/playwright-cli`, `.agents/skills/`). For the table, copy `apps/web/components/app/data-table.tsx` as it stands (the `tanstack-table` skill teaches an older version). Also read `apps/web/AGENTS.md` (this Next.js differs from older ones).

## Feature design

### What changes and what does not

- **Changes**: token values, the shell's layout, the look of the shared parts, the Phase 0 pages that use them, `design.md`, `design-refs/README.md`, the look values pinned in tests.
- **Does not change**: any behaviour (collapse and rail, slide over menu, client switcher, user menu, role matrix, routes and guards, the drawer's URL state, table paging and selection, filters, dialogs, the scan input, the theme choice), any text on screen, any API, table or package.
- **Not built here, though the pictures show it**: the search icon in the sidebar, counts beside nav items, keyboard hint chips, KPI cards and work queues, the content of the order drawer, the Orders toolbar and its search box, Dispatch. They belong to Phase 1 and later (`CLAUDE.md`, Scope guard; the owner's standing rule in `docs/handoff.md`).

**Data model sketch**: no table, column or migration. The three browser values of spec 0008 (theme, `pns_sidebar`, `pns_client`) are untouched.

**State transitions**: none.

**API surface**: none. No endpoint is added or changed.

### Token table: colours and shadows

Rows marked "same" keep today's value. The test pins every row.

| Role | Variable | Light | Dark | Change |
| --- | --- | --- | --- | --- |
| Ground | `--background` | `#f8f8f8` | `#0f0f0f` | light was `#f4f4f4` |
| Text | `--foreground`, `--card-foreground`, `--popover-foreground`, `--secondary-foreground`, `--accent-foreground` | `#111111` | `#f2f2f2` | same |
| Panel, card and floating layers | `--card`, `--popover` | `#ffffff` | `#191919` | same |
| Frame line (frame, card, section, tab and tag edges, bulk bar top line) | `--sheet-line` | `#e4e4e4` | `#2a2a2a` | light was `transparent` |
| Floating layer shadow (class `shadow-raised`) | `--shadow-sheet` | `0 0 0 1px rgb(0 0 0 / 0.08), 0 8px 24px rgb(0 0 0 / 0.1)` | `0 0 0 1px #2c2c2c, 0 8px 32px rgb(0 0 0 / 0.45)` | both changed; no longer used on the page surface |
| Control hairline (class `shadow-control`) | `--control-shadow` | `0 0 0 1px rgb(0 0 0 / 0.09), 0 1px 1px rgb(0 0 0 / 0.05)` | `0 0 0 1px rgb(255 255 255 / 0.09)` | new |
| Accent fill (checked box, switch on, progress, the main button when disabled or loading) | `--primary` | `#1f5eff` | `#1f5eff` | same |
| Main button shade at rest, top and bottom | `--primary-top`, `--primary-bottom` | `#2b67ff`, `#1a55ee` | `#2b67ff`, `#1a55ee` | new |
| Main button shade on hover | `--primary-hover-top`, `--primary-hover-bottom` | `#2560f6`, `#154ee2` | `#2560f6`, `#154ee2` | new |
| Main button shade while pressed | `--primary-pressed-top`, `--primary-pressed-bottom` | `#184fe0`, `#1d58ee` | `#184fe0`, `#1d58ee` | new |
| Main button edges and shadow at rest | `--primary-shadow` | `inset 0 1px 0 rgb(255 255 255 / 0.25), inset 0 -1px 0 rgb(11 47 156 / 0.35), 0 0 0 1px #1a4fdb, 0 1px 1px rgb(0 0 0 / 0.16), 0 2px 4px rgb(0 0 0 / 0.18)` | `inset 0 1px 0 rgb(255 255 255 / 0.2), inset 0 -1px 0 rgb(11 47 156 / 0.45), 0 0 0 1px #1a4fdb, 0 1px 1px rgb(0 0 0 / 0.4), 0 2px 4px rgb(0 0 0 / 0.35)` | new |
| Main button shadow while pressed | `--primary-shadow-pressed` | `inset 0 1px 3px rgb(8 32 112 / 0.55), inset 0 0 0 1px rgb(11 47 156 / 0.2), 0 0 0 1px #1a4fdb` | `inset 0 1px 3px rgb(8 32 112 / 0.65), inset 0 0 0 1px rgb(11 47 156 / 0.3), 0 0 0 1px #1a4fdb` | new |
| Main action text | `--primary-foreground` | `#ffffff` | `#ffffff` | same |
| Quiet fill (toolbar field fill, hover inside the frame, tracks) | `--secondary`, `--muted`, `--accent` | `#f2f2f2` | `#232323` | same |
| Hover fill on the ground (sidebar) | `--sidebar-accent` | `#f0f0f0` | `#1a1a1a` | was `#e8e8e8`, `#232323` |
| Active fill (active nav row, active tab) | `--nav-active` | `#ededed` | `#232323` | new |
| Inactive nav row text | `--nav-foreground` | `#6b6b6b` | `#8a8a8a` | new (build amendment 9) |
| Label text (small) | `--muted-foreground` | `#6b6b6b` | `#a3a3a3` | same |
| Subtle (icons, placeholders, large text, link underline) | `--subtle` | `#8a8a8a` | `#858585` | same |
| Selected fill (selected row or option) | `--selected` | `#eef3ff` | `#18233d` | same value; no longer the nav item |
| Blue mark on a selection (option check, checked theme pill edge, More filters count) | `--selected-foreground` | `#1f5eff` | `#7ea2ff` | same value; no longer the nav icon |
| Line (rows and dividers, title bar line) | `--border` | `#ececec` | `#2a2a2a` | same |
| Field edge (inputs, Select and combobox triggers, scan input, checkbox box, switch track) | `--input` | `#8a8a8a` | `#858585` | same value; no longer on buttons |
| Focus ring | `--ring` | `#1f5eff` | `#7ea2ff` | same |
| Danger fill, with white text | `--destructive` | `#b42318` | `#b42318` | same |
| Danger text | `--destructive-text` | `#b42318` | `#ff8a7a` | same |
| Status dots | `--tone-grey`, `--tone-blue`, `--tone-green`, `--tone-amber`, `--tone-red` | `#8a8a8a`, `#1f5eff`, `#178a48`, `#b86e00`, `#d92d20` | `#858585`, `#7ea2ff`, `#3ecf7a`, `#f0a83a`, `#ff6b5c` | same |
| Dim layer behind a drawer or dialog | `--overlay` | `rgb(17 17 17 / 0.3)` | `rgb(0 0 0 / 0.6)` | same |
| Sidebar surface and text | `--sidebar`, `--sidebar-foreground` | same as ground and text | same as ground and text | follows the ground |

In the `@theme inline` block add `--color-nav-active: var(--nav-active)` and, beside `--shadow-raised`, `--shadow-control: var(--control-shadow)`, so `bg-nav-active` and `shadow-control` exist as classes (the variable is named `--control-shadow` so the theme name does not point at itself). `shadow-control` is never combined with a Tailwind `ring-*` class on one element (both write `box-shadow`).

**The main button's look lives in `globals.css`**, as one block of rules on `[data-slot="button"][data-variant="primary"]` (the Button already sets both marks), built only from the main button tokens above: the shade as a `linear-gradient` of two tokens, the two shadow tokens, the 1 px move, the 90 ms press, the hover rule inside `@media (hover: hover) and (pointer: fine)`, the flat disabled and loading state (`:disabled` and `[aria-disabled="true"]`), the 3 px focus offset, and no move under `prefers-reduced-motion`. `globals.css` is the one file allowed to hold raw values, so this needs no `token-exempt` and no gradient class in a component. The Button's primary variant drops `hover:brightness-90`. The blue stops are the same in both themes (white text measures the same on them); dark differs only in the strength of the highlight and of the neutral shadow, because a faint black shadow does not show on a dark panel. The token test compares shadow values with runs of white space collapsed, so a wrapped line still matches.

### Token table: type, shape and size

| Kind | Tokens |
| --- | --- |
| Type | Inter, weights 400, 500, 600. `text-xs` 12/16 (labels, table header, tabs, tags, meta); `text-sm` 13/20 (the body default, controls, nav, table cells); `text-md` 14/20 (title bar title, brand mark, section titles inside the frame); `text-base` 16/24 (scan screens, fields on a coarse pointer, drawer and dialog titles); `text-xl` 20/28 (the title of a card outside the shell); `text-2xl` 28/36 (large numbers). `text-grid` is removed and every use becomes `text-sm` |
| Shape | `--radius-frame` 12 px (frame, drawer, dialog, cards outside the shell); `--radius-control` 8 px (fields, sections, menus, popovers, toasts, the collapse button); `--radius-row` 6 px (nav rows, the client switcher row, the user menu row, option rows in menus and lists); `--radius-box` 4 px (the checkbox box only); buttons, tabs, tags and tracks are pills (`rounded-full`). `--radius-sheet` is removed |
| Control height | `--control-h` 32 px; `--control-sm-h` 28 px; `--option-h` 32 px; all three 44 px under the touch rule. `--scan-h` 48 px |
| Table | `--row-h` 44 px in every density; header row 32 px (`h-8`) |
| Title bar and drawer header | at least 52 px (`min-h-13`) |
| Sidebar | `--sidebar-width` 240 px, `--sidebar-rail-width` 56 px (both as today); nav icons 16 px |
| Drawer | `--drawer-width` 480 px, `--drawer-wide-width` 640 px (both as today); 8 px from the window edges from 768 px up |
| Bulk bar | `--bulk-bar-h` 56 px |
| Spacing, motion, breakpoints | as today (4 px base with the 2 px half step; 150 ms ease out; 768, 1024, 1280 px). One addition: the main button's press is 90 ms ease out on its move and shadow, written in its own block in `globals.css` |

`apps/web/lib/utils.ts` teaches `tailwind-merge` the new names: text `xs`, `sm`, `md`, `base`, `xl`, `2xl`; radius `frame`, `control`, `row`, `box`; shadow `raised`, `control`.

### Contrast pairs (AC-2)

`apps/web/lib/contrast.ts` holds the list; the test and the showcase both read it. Checked in both themes.

- **Text, 4.5 to 1**: `--foreground` on `--background`, `--card`, `--secondary`, `--selected`, `--nav-active`, `--sidebar-accent`; `--muted-foreground` on `--background`, `--card`, `--secondary`, `--nav-active`, `--sidebar-accent`; `--nav-foreground` on `--background`, `--sidebar-accent`; `--primary-foreground` on `--primary`, and on each of the six main button stops (`--primary-top`, `--primary-bottom`, `--primary-hover-top`, `--primary-hover-bottom`, `--primary-pressed-top`, `--primary-pressed-bottom`); `--destructive-text` on `--background`, `--card`; white on `--destructive`.
- **Non text, 3 to 1**: `--foreground` against `--nav-foreground` (the active nav row against the others); `--selected-foreground` on `--selected`; `--subtle` on `--background`, `--card`, `--secondary`; `--input` on `--background`, `--card`, `--secondary`; `--ring` on `--background`, `--card`; each `--tone-*` on `--card`, `--secondary`, `--selected`, `--background`.

New against spec 0008: white on the six main button stops (axe cannot judge text on a gradient, so the test measures the stops; the lightest, `--primary-top`, is 4.68), every pair with `--nav-active` or `--sidebar-accent`, `--subtle` on `--background` (inactive nav icons), `--input` on `--secondary` (a field edge against its own toolbar fill), and each tone on `--selected` and `--background` (a tag has no fill of its own now, so its dot sits on whatever is behind it). All were measured with the values above and pass; the tightest are `--muted-foreground` on `--nav-active` at 4.55 and `--subtle` and `--input` on `--secondary` at 3.08 in light (full numbers in `rationale.md`). Placeholder text stays the one accepted exception of spec 0008 AC-3.

### Shell and frame (AC-3, AC-4, AC-12)

| Part | File | New look |
| --- | --- | --- |
| AppShell | `components/shell/app-shell.tsx` | `<main id="content">` has 8 px padding top, right and bottom and none on the left from 768 px up, and none at all below. Inside it the shell draws the frame (`data-slot="frame"`) around every page. The skip link, the slide over menu and the rail are as today |
| AppPage | `components/app/app-page.tsx` | Fills the frame: the title bar, then the tabs row when the page has tabs (16 px inset, 12 px above and below), then the body. Same props as today plus one: `flush`. Without it the body has 16 px padding and `children` sit in it with no surface of their own. With it the body has no side padding, for a page whose body is a list. Each entry of `sheets` is a Sheet section under the body |
| PageHeader | `components/app/page-header.tsx` | The title bar of AC-3: 20 px padding on the left, 16 px on the right, the menu button first below 768 px. Still ONE action slot |
| Sidebar | `components/shell/sidebar.tsx` | AC-4. The brand mark is `text-md` weight 600. The collapse button is `--control-h` square with a 16 px icon. Padding and the order of the blocks are as today |
| ClientSwitcher, UserMenu | `components/shell/` | No border or fill at rest, `--sidebar-accent` on hover, 6 px corners. The switcher's tile and the user's letter tile are 24 px. Menus follow AC-11 |
| Sheet | `components/app/sheet.tsx` | Three sizes. `section` (the default): a group inside the frame, `--card`, 1 px `--sheet-line` edge, 8 px corners, no shadow, 16 px padding. `narrow` and `wide`: the card of AC-13, 12 px corners, 420 px and 880 px wide at most, padding as today. The old `page` size is removed |
| BulkBar | `components/app/bulk-bar.tsx` | AC-12 |
| `/design-system` | `app/(app)/design-system/` | Moves onto `AppPage` with the title "Design system"; its own production check stays and it still calls no `requireNav` |

Store management and User management (both tabs' lists) use `flush`. Every other Phase 0 page keeps the padded body.

### Component set (AC-7 to AC-11)

Only the look is listed. Anything not named (props, states, behaviour, accessible names) is as spec 0008 and `design.md`.

| Component | New look |
| --- | --- |
| Button | AC-7 and AC-21. `text-sm`. The small size keeps its own padding. Loading, disabled and `asChild` behave as today. Only `primary` has a shade, a shadow and a press move; `secondary`, `ghost` and `danger` are flat and do not move when pressed |
| Input, Select, Combobox, ScanInput | AC-8. `--control-h` (ScanInput `--scan-h`), 8 px corners, `text-sm` (16 px on a coarse pointer), an Input's placeholder in `--subtle` (an empty Select or Combobox shows real text, so `--muted-foreground`). The toolbar fill comes from the FilterBar's own `data-slot="filter-bar"` marker, so a page passes nothing; fields inside the More filters popover are `--card` |
| Checkbox, Switch | AC-8. Sizes as today (16 px box in a 24 px target, `--radius-box`; 24 by 40 px track). Checked and on stay the accent |
| Field, Label | As today (12 px `--muted-foreground` label above the control) |
| Tabs, TabLinks | AC-7. `--control-sm-h`, 12 px side padding, `text-xs`; the active one weight 500, the others 400 |
| Tag, StatusPill | AC-7. A section label inside a drawer or a card is plain `text-xs` `--muted-foreground` text, not a Tag |
| TimeRange | AC-7. Track `--secondary` with 2 px padding; items `--control-sm-h` tall, `text-sm`, `--muted-foreground` until chosen |
| ThemeChoice | Pill radios as today at the new control height: `--input` edge, and the checked pill keeps the `--selected-foreground` edge and `--selected` fill |
| DataTable, Pager | AC-9. The pager sits under the table with a 16 px inset |
| DetailDrawer | AC-10. Header line and footer line are `--border` |
| Dialog, ConfirmDialog | AC-11, 12 px corners. Behaviour as today |
| Dropdown menu, Select list, Combobox list, Popover | AC-11, 8 px corners. Option rows `--option-h` with 6 px corners; the highlighted row keeps the 2 px inset focus ring; the picked option keeps the `--selected` fill and blue check |
| Tooltip | As today |
| Toaster | AC-11: `--popover` fill, 8 px corners, `--shadow-sheet`, no border colour of its own, `text-sm`. Still one, bottom right, Phosphor icon by type |
| EmptyState, ErrorState, Skeleton, Progress, Money, Weight, ProductPhoto, PlaceholderPage | As today, in the new text size. EmptyState keeps its icon, title, sentence and optional action; no illustration is added (call 24) |
| Links | Still `--foreground` and underlined; the underline colour is `--subtle` |

**Value sourcing**:

| Action | Value produced or displayed | Source |
| --- | --- | --- |
| Paint any screen | every colour, shadow, radius, size and text size | the two token tables above, written into `globals.css` |
| Contrast test and showcase table | the pairs and their bars | "Contrast pairs" above, written into `lib/contrast.ts` |
| Draw the frame | which pages get it | every page under `app/(app)/`, from the shell layout |
| Title bar | title, description, tabs, action | the page's existing `AppPage` props |
| Body padding | padded or edge to edge | the page's `flush` prop; set on Store management and User management only |
| Sidebar | active row | `activeNav(pathname, items)` in `lib/nav.ts` (unchanged) |
| Controls | 32 or 44 px | `--control-h` under the three touch conditions (unchanged rule) |
| Main button | shade, edges, shadow, pressed look | the main button tokens, applied by the one block in `globals.css` to `data-variant="primary"` |
| Main button | flat or physical | `:disabled` or `aria-disabled="true"` (which loading sets) makes it flat |
| Field in a toolbar | quiet fill | the enclosing `data-slot="filter-bar"` element |
| Theme | light or dark | `next-themes`, `light` when nothing is stored (unchanged) |
| Showcase | data | the made up data already in the showcase files |
| Evidence | where screenshots go | `E2E_SCREENSHOT_DIR` when set, else the test's output folder (as `e2e/design-system.spec.ts` does today) |
| Evidence | which screens, themes and widths | AC-20 |
| Documents | the new wording | the "Rule changes" section below |

**Key invariants**:
- One accent. Blue appears only where AC-14 lists it. The sidebar, tabs and links never use it. No other colour is added for decoration (no tinted status pill, no colour per client); status dots and danger red are meaning, not decoration.
- A field always has a 3 to 1 edge. A hairline is for buttons, tabs, tags and surfaces only.
- A chosen item never differs from its neighbours by a faint fill alone (AC-16).
- One frame per page under the shell. No card inside a card: inside the frame use lines, or one level of Sheet sections.
- Shadows only under floating layers and on the main button, and every drop shadow is neutral. No gradient, glow or coloured shadow, with one exception: the main button (AC-21). No other button, tab, tag or surface may copy it.
- White text on the main button stays at 4.5 to 1 or better on its lightest stop, in every state.
- Touch sizes never shrink: 44 px controls under the touch rule and the 48 px scan input.
- Every value still comes from a token; no raw value outside `globals.css`.
- Nothing of Linear's is used: no name, logo, artwork, text, the weights 510 and 590, or its font feature settings. `design-refs/linear/` stays a study.
- Made up data only on the showcase and in screenshots.

**Security model**: no change. The work adds no data, no call and no permission. Hiding in the sidebar is still only for comfort; the API decides (spec 0005). No compliance scope is triggered.

**Configuration required**: none.

**Tests that pin the old look** (the only test edits AC-18 allows):
- `apps/web/checks/tokens.test.ts`: the token table, the sizes block (`36px`, `--radius-sheet: 4px`), the class lists (`text-grid`, `rounded-sheet`).
- `apps/web/lib/contrast.ts` and its use in the contrast test; `apps/web/lib/utils.test.ts` (it used `text-grid`).
- `apps/web/checks/design-doc.test.ts`: the three amendment names become `Label grey`, `Frame`, `Field edge`, `Active nav item`.
- `apps/web/e2e/components.spec.ts`: 36 px becomes 32 px (the time range item becomes 28 px), rows at least 40 px becomes exactly 44 px.
- `apps/web/e2e/design-system.spec.ts`: the toast's look in both themes (shadow and border values). The checked theme pill's blue edge check stays as it is.
- `apps/web/e2e/shell.spec.ts`: add the active row colour checks of AC-4 and AC-14.
- New checks, not edits: `apps/web/e2e/new-light.spec.ts` (the look of the shared parts, the main button test of AC-21 included), and the six stop pairs in the contrast test.

**What to compare** (AC-20, by eye against `design-refs/new-light/`): the frame and its corners; the title bar inside it; the dim sidebar and the grey active row; control height and text size; hairline buttons; pill tabs; one line 44 px rows; outlined tags with a dot; the floating drawer; the main button at rest, on hover and pressed (against `main-button.webp`). Known differences to expect: fields keep a thin grey outline, inactive tabs are grey text, the main button has no text shadow, and the Phase 1 parts are absent.

**Critical test scenarios**:
- Tokens: every row of both tables matches in light and dark; `text-grid` and `rounded-sheet` build to nothing; verifies **AC-1**.
- Contrast: all pairs pass in both themes, the six main button stops among them; `--nav-active` at `#e8e8e8` fails, and `--primary-top` at `#3d74ff` fails; verifies **AC-2**.
- Frame: at 1280 px the frame's box is 8 px from three window edges and touches the sidebar, has 12 px corners, a 1 px edge and no shadow; with the rail on it still touches the sidebar; at 390 px it has no edge or corners; the `h1` is 14 px; verifies **AC-3**.
- Sidebar: each of the six roles still sees its items (existing test); the active row's fill, text and icon colours are the `--nav-active` and `--foreground` values and contain no blue; a nav row is 32 px at 1280 px and 44 px at 390 px; verifies **AC-4**, **AC-14**.
- Sizes: measured heights on the showcase at default and touch density, and no target under 24 px; verifies **AC-5**.
- Type: computed `body` font size is 13 px at both widths; an input is 16 px on a coarse pointer; verifies **AC-6**.
- Buttons, tabs, tags: a secondary button has no border and the hairline shadow; an inactive tab has the edge and grey text, the active one the fill; a tag has no fill; the checked theme pill has the blue edge; verifies **AC-7**.
- Main button: at rest its background is a gradient of the two rest stops and its shadow has the inner and drop layers; held down it sits 1 px lower with the pressed shade and shadow; disabled and loading are the flat fill with no shadow and no move; with reduced motion it does not move; in dark the same, with the dark shadow values; the secondary, ghost and danger buttons, a tab and a tag have no gradient; verifies **AC-21**.
- Fields: each field kind has the `--input` edge inside and outside the FilterBar, in both themes; the toolbar fill turns white on focus; every filter still has a visible label; verifies **AC-8**.
- Table: every body row is 44 px at both widths, with long text; Store management's table touches both sides of the frame; verifies **AC-9**.
- Drawer: at 1280 px it is 8 px from three edges and 480 or 640 px wide; at 390 px it fills the screen; Esc, Back and focus return still work; verifies **AC-10**.
- Floating layers: dialog, menu, popover and toast have the shadow and corner sizes in both themes; verifies **AC-11**.
- Bulk bar: 56 px, lines up with the frame at 1280 px, full width at 390 px, never covers the focused row; verifies **AC-12**.
- Outside the shell: the sign in card's edge, corners and width; the auth suite passes; verifies **AC-13**.
- Theme: pick Dark, reload, first paint is dark and the frame, hairlines and drawer are there; verifies **AC-15**.
- Accessibility: axe on the three pages in both themes and both widths; tab through the shell from the skip link and see the ring on every stop; verifies **AC-16**.
- Showcase: shows the new tokens and all pairs, none failing; verifies **AC-17**.
- Failure case: the diff holds no file under `apps/api`, `packages/` or a migrations folder and no change to `package.json` dependencies; the whole existing suite passes; verifies **AC-18**.
- Auth and permission: an operator opening `/billing` still gets the not found page inside the frame (existing test); verifies **AC-18**.
- Documents: the design doc test passes; each "Rule changes" row is found as its New line; verifies **AC-19**.
- Evidence: the 30 pictures exist and the ledger records the comparison; verifies **AC-20**.

## Rule changes (old line, new line)

Each row is a written rule that this look changes. The owner's go on this spec is the go for these rows by name. Nothing here is edited before that go. After it: the build applies R4, R6, R7 and R8, and `/sync` applies R1, R2, R3 and R5 (it owns `CLAUDE.md`, `ARCHITECTURE.md` and `AGENTS.md`). Old lines are copied as they stand today, with their own punctuation.

**R1. `CLAUDE.md`, Conventions, the "Look" bullet**

Old:
> - Look: follow `ARCHITECTURE.md` section 15. Light by default, invoice-style monochrome (white sheets on `#f4f4f4`, grey labels, pill buttons and tags, thin lines, Inter), one accent `#1F5EFF` used sparingly (main button, a flat faint fill on the active nav item, selection, focus, progress). No gradients, glows or coloured shadows. Icons: Phosphor, Light weight (Regular at most for the active item); not Lucide. Notifications: Sonner toasts only. Show the essentials first, the rest one click away.

New:
> - Look: follow `ARCHITECTURE.md` section 15 ("New light", spec 0011). Light by default, monochrome: one framed white work panel (12 px corners, a thin line, no shadow) on a `#f8f8f8` ground, grey labels, pill buttons, tabs and tags with hairline edges, thin lines, Inter, 13 px interface text. One accent `#1F5EFF` used sparingly (main button, selection, focus, progress) and no other colour for decoration (no tinted status pills, no colour per client); the active nav item is a neutral grey fill, not blue. Fields keep an edge that reaches 3 to 1. No gradients, glows or coloured shadows, with one exception: the main button has a slight top to bottom shade of the blue, a light top edge, a firm lower edge and a small neutral drop shadow, and sinks 1 px when pressed (owner, 23 Dec 2026). Icons: Phosphor, Light weight (Regular at most for the active item); not Lucide. Notifications: Sonner toasts only. Show the essentials first, the rest one click away.

**R2. `ARCHITECTURE.md`, section 15, the "Look" paragraph**

Old:
> **Look (decided 15 Dec 2026), modelled on the clean invoice reference:** light mode by default (dark mode is an option in Settings); white sheets on a light grey ground (`#f4f4f4`), near-black text, grey labels (`#6b6b6b` for small label text; `#8a8a8a` only for icons, placeholders and large text, because it is under 4.5 to 1 on white), thin `#ececec` lines for rows and dividers, Inter; a sheet has 4 px corners, no border and one soft neutral shadow (in dark mode a thin line and no shadow); inputs, checkboxes and outline buttons have a 1 px `#8a8a8a` edge (`#858585` in dark) so a control reaches 3 to 1 against the sheet and the ground (amendments of spec 0008, 21 Dec 2026; full detail in `design.md`); rounded pill buttons, tabs and tags; status as a small coloured dot on a neutral pill. One accent, **`#1F5EFF`**, used sparingly: the one main button per screen, the active sidebar item (a flat, faint blue fill with a blue icon; no glow, no side bar), selected rows and options, focus rings, progress bars and a chart's highlighted bar. No gradients, glows, coloured shadows or decorative effects on buttons or anywhere else (decided 16 Dec 2026).

New:
> **Look (decided 15 Dec 2026; changed to "New light" on 23 Dec 2026, spec 0011), modelled on `design-refs/new-light/`:** light mode by default (dark mode is an option in Settings); one framed white work panel (12 px corners, a 1 px `#e4e4e4` line, no shadow) on a light grey ground (`#f8f8f8`), with the page's title bar inside the frame and the sidebar on the ground beside it; near black text, grey labels (`#6b6b6b` for small label text; `#8a8a8a` only for icons, placeholders and large text, because it is under 4.5 to 1 on white), thin `#ececec` lines for rows and dividers, Inter; shadows only under floating layers (drawer, dialog, menu, toast), always neutral; fields and checkboxes have a 1 px `#8a8a8a` edge (`#858585` in dark), in toolbars too, so a field reaches 3 to 1 against the panel and the ground; buttons, tabs and tags are pills with a hairline edge, not a dark outline (full detail in `design.md`); status as a small coloured dot on a neutral pill. One accent, **`#1F5EFF`**, used sparingly: the one main button per screen, selected rows and options, focus rings, progress bars and a chart's highlighted bar. No other colour is added for decoration: no tinted status pills and no colour per client (tried and turned down by the owner, 23 Dec 2026). The active sidebar item is a flat neutral grey fill with near black text and icon (no blue, no glow, no side bar). No gradients, glows, coloured shadows or decorative effects on buttons or anywhere else (decided 16 Dec 2026), with one exception the owner asked for on 23 Dec 2026: the one main button has a slight top to bottom shade of the blue, a light inner top edge, a firm lower edge and a small neutral drop shadow, and it sinks 1 px when pressed (flat when disabled, no movement under reduced motion). No other button or surface has any of this.

**R3. `ARCHITECTURE.md`, section 15, the first sentence of the paragraph that starts "14–16 px body"**

Old:
> 14–16 px body, 12–14 px grid, 44 px scan/mobile targets, visible focus, readable contrast; one primary action per screen.

New:
> 13 px interface text (16 px in fields on touch screens and on scan screens), 12 px labels, 44 px scan/mobile targets, visible focus, readable contrast; one primary action per screen.

The rest of that paragraph stays.

**R4. `docs/adr/0001-dispatch-prepaid-sku-view-design.md`** (two additions; no existing word is removed)

Add to the header list, after the line that starts "- Amended 15 Dec 2026":
> - Amended 23 Dec 2026: the owner picked the "New light" look; item 9's reference and its active sidebar item change, and the main button becomes the one exception to "no gradients" (spec 0011)

Item 9 today:
> 9. **Design direction:** the clean invoice reference (light default, monochrome, pill shapes, thin lines) with one accent `#1F5EFF` used sparingly, including a flat, faint fill on the active sidebar item (amended 16 Dec 2026: the earlier soft glow is removed); no gradients or glows; Phosphor Light icons (16 Dec 2026); progressive disclosure, five default order columns.

Item 9 after (the old text word for word, then the added sentences):
> 9. **Design direction:** the clean invoice reference (light default, monochrome, pill shapes, thin lines) with one accent `#1F5EFF` used sparingly, including a flat, faint fill on the active sidebar item (amended 16 Dec 2026: the earlier soft glow is removed); no gradients or glows; Phosphor Light icons (16 Dec 2026); progressive disclosure, five default order columns. Amended 23 Dec 2026 (spec 0011): the reference is now `design-refs/new-light/` (one framed white panel on a `#f8f8f8` ground, hairline edges), and the active sidebar item is a flat neutral grey fill, not the accent. One exception to "no gradients" (owner, 23 Dec 2026): the main button, and only it, has a slight shade of the blue and a small neutral shadow so it feels physical. Tinted status pills and a colour per client were tried and turned down by the owner the same day; blue stays the only accent. The rest stands: light default, monochrome, pill shapes, thin lines, one accent `#1F5EFF`, Phosphor Light icons.

**R5. `AGENTS.md`, Conventions, the start of the "Web UI" bullet**

Old:
> - Web UI (spec 0008, `design.md`): Tailwind 4 with every value a token in `apps/web/app/globals.css`

New:
> - Web UI (specs 0008 and 0011, `design.md`; the look is "New light": the shell draws one framed panel and `AppPage` fills it, fields keep the `border-input` edge, buttons use `shadow-control`, tabs and tags use `border-sheet-line`): Tailwind 4 with every value a token in `apps/web/app/globals.css`

The rest of that bullet stays.

**R6. `design.md`** (the build rewrites its colour, type, size, shape and component tables from this spec's tables; these rule lines change as written)

R6a, the opening paragraph. Old:
> The look and the rules every screen follows. Source: `ARCHITECTURE.md` section 15, ADR 0001, and spec 0008 (`docs/specs/0008-design-system-app-shell/`). The values themselves live in **one file, `apps/web/app/globals.css`**; this document names them and says how to use them. If the two disagree, `globals.css` and spec 0008 win; fix this file.

New:
> The look and the rules every screen follows. Source: `ARCHITECTURE.md` section 15, ADR 0001, spec 0008 (`docs/specs/0008-design-system-app-shell/`) for the parts and how they behave, and spec 0011 (`docs/specs/0011-new-light-look/`) for the look. The values themselves live in **one file, `apps/web/app/globals.css`**; this document names them and says how to use them. If they disagree, `globals.css` and spec 0011 win on the look and spec 0008 on behaviour; fix this file.

R6b, the section "Amendments to `ARCHITECTURE.md` section 15". Its heading becomes "What changed from `ARCHITECTURE.md` section 15 as first written", its intro line names spec 0011 beside spec 0008, item 1 (Label grey) stays word for word, and items 2 and 3 are replaced. Old:
> 2. **Sheet shadow.** A sheet is white with 4 px corners, no border and one soft neutral shadow, as the invoice reference shows. In dark mode a sheet has a thin line and no shadow. Coloured shadows stay banned.
> 3. **Control border.** Inputs, checkboxes and outline buttons have a 1 px `#8a8a8a` edge (`#858585` in dark), so a control's edge reaches 3 to 1 against the sheet and the ground. The thin `#ececec` lines stay for rows and dividers.

New:
> 2. **Frame.** Every page under the shell sits in one framed white panel: 12 px corners, a 1 px `#e4e4e4` line (`#2a2a2a` in dark), no shadow, on a `#f8f8f8` ground. Shadows are only for floating layers (drawer, dialog, menu, popover, toast). Coloured shadows stay banned.
> 3. **Field edge.** Inputs, Selects, the combobox, the scan input, checkboxes and the switch have a 1 px `#8a8a8a` edge (`#858585` in dark) wherever they are used, toolbars included, so a field's edge reaches 3 to 1. Buttons, tabs and tags have a hairline, not this edge. The thin `#ececec` lines stay for rows and dividers.
> 4. **Active nav item.** The active sidebar row is a neutral grey fill (`#ededed`, `#232323` in dark) with near black text at weight 500 and a Regular weight icon. It is not blue.
> 5. **Text size.** Interface text is 13/20 at every width. Fields are 16 px on a coarse pointer and scan screens stay 16/24.

R6c, under "Do". Old:
> - Keep blue for the places section 15 lists: the one main button, the active nav item, selected rows and options, focus rings, progress bars, a chart's highlighted bar. Status dots are the only other colours, plus red for danger.

New:
> - Keep blue for the places section 15 lists: the one main button, selected rows and options, focus rings, progress bars, a chart's highlighted bar. The active nav item, tabs and links are never blue. Status dots are the only other colours, plus red for danger.

R6d, under "Spacing, size and breakpoints": the first sentence of the "Controls" bullet (the rest of that bullet stays), then the "Table rows" bullet. Old:
> - Controls are `--control-h`: 36 px by default, 44 px when the pointer is coarse, the window is under 768 px, or inside `data-density="touch"` (scan screens set it).

New:
> - Controls are `--control-h`: 32 px by default, 44 px when the pointer is coarse, the window is under 768 px, or inside `data-density="touch"` (scan screens set it).

Old:
> - Table rows at least 40 px (`--row-h`), 44 px under touch density; header with no fill, grey sentence case labels.

New:
> - Table rows 44 px (`--row-h`) in every density, one line each; header 32 px with no fill, grey sentence case labels.

R6e, under "Shape, shadow and motion". Old:
> - Sheet corners 4 px (`rounded-sheet`). Controls and nav items 8 px (`rounded-control`). Buttons, tabs and tags are pills (`rounded-full`).
> - One shadow, `shadow-raised`, for sheets and overlays in light; none in dark (a thin `--sheet-line` instead).

New:
> - Frame, drawer, dialog and cards outside the shell 12 px (`rounded-frame`). Fields, sections, menus, popovers and toasts 8 px (`rounded-control`). Nav rows and option rows 6 px (`rounded-row`). The checkbox box 4 px (`rounded-box`). Buttons, tabs and tags are pills (`rounded-full`).
> - Two shadows, in both themes: `shadow-raised` for floating layers only (drawer, dialog, menu, popover, toast) and `shadow-control` for the hairline on buttons and on the chosen item of a segmented control. The frame, cards and sections have a 1 px `--sheet-line` edge and no shadow.

The bullet that starts "Trap: in dark `--shadow-sheet` is `none`" is removed (the shadow is a real value in dark now) and replaced by:
> - Trap: `shadow-raised` and `shadow-control` write `box-shadow`, and so does a Tailwind `ring-*`. Never put a ring on the same element; put it on a child, or use a border.

R6f, in the shell table, the SidebarContents row. Old sentence:
> The active item (longest route prefix; Overview only on `/`) has the faint blue fill, a blue icon in Regular weight and `aria-current="page"`; no glow, no edge bar.

New sentence:
> The active item (longest route prefix; Overview only on `/`) has the neutral grey fill (`--nav-active`), near black text at weight 500, a near black icon in Regular weight and `aria-current="page"`; no blue, no glow, no edge bar.

R6g, under "Don't". Old:
> - No gradients, glows or coloured shadows, anywhere.

New:
> - No gradients, glows or coloured shadows, with one exception: the primary Button has a slight top to bottom shade of the blue, a light inner top edge, a firm lower edge and a small neutral drop shadow, and sinks 1 px when pressed. Its look is one block in `globals.css` built from the `--primary-*` tokens. Never copy it to another button, tab, tag or surface.
> - No colour for decoration: no tinted status pills, no colour per client. Blue is the only accent; status dots and danger red carry meaning.

**R7. `design-refs/README.md`**

Old:
> # Design references (feature 9, spec 0008)

New:
> # Design references (feature 9, specs 0008 and 0011)

Old:
> - `invoice-reference.webp`: the look. White sheet on a light grey ground, grey labels over dark values, pill tags ("From", "To", "Payment"), thin row lines, right-aligned money, no colour except content.

New:
> - `invoice-reference.webp`: the look until 23 Dec 2026, kept for history; `new-light/` replaced it. White sheet on a light grey ground, grey labels over dark values, pill tags ("From", "To", "Payment"), thin row lines, right-aligned money, no colour except content.

Old (the last sentence of the `sidebar-inspiration.png` line):
> Its dark theme and pink glow are NOT the look: `ARCHITECTURE.md` section 15 and ADR 0001 decide that (light, flat faint `#1F5EFF` fill on the active item, no glows).

New:
> Its dark theme and pink glow are NOT the look: `ARCHITECTURE.md` section 15 and ADR 0001 decide that (light, a flat neutral grey fill on the active item since spec 0011, no glows).

Old (the last sentence of the `new-light/` line):
> The spec that adopts it decides the final values; the CSS is a sketch, not code to paste.

New:
> Spec 0011 adopts it and sets the final values (our own greys, the 4 px grid, measured contrast); the CSS is a sketch, not code to paste. Screens in the pictures that belong to Phase 1 or later are not built by spec 0011.

**R8. `docs/specs/0008-design-system-app-shell/index.md`** (one added bullet at the end of "Build amendments (21 Dec 2026)"; its status stays `Accepted` and no existing line changes)

> - **Look changed by spec 0011 (23 Dec 2026, "New light").** Spec [0011](../0011-new-light-look/index.md) replaces this spec's token values, the contrast pair list of AC-3, the sizes of AC-11 (36 px becomes 32 px; rows are 44 px), the active item of AC-13 (a neutral grey fill, not blue), amendment 2 (the sheet and its shadow) and the part of amendment 3 about outline buttons. The invariant "No gradient, glow or coloured shadow anywhere" gains one exception, the primary button (spec 0011 AC-21). Everything else here stands: the nav table and role matrix, the routes and guards, the API, the context rules, how every component behaves, and the tests of all of it.

Not a rule, noted for `/sync`: the feature 9 row in `docs/scope/foundation.md` still says "invoice style light theme", and `docs/scope/index.md` still shows feature 9 as in progress.

## Build plan

Tracer Bullet (the project default): slice 1 proves the look end to end once, from a token to two real pages with their tests, and the next two slices thicken it. Each slice is one PR. Between slice 1 and slice 3 the main branch shows a mix of the two looks; that is accepted because nothing is in production and staging holds made up data. No migration plan is needed: no data changes, and each slice is undone by reverting its PR.

**Slice 1: tokens, the frame and sidebar, proven on sign in and Overview**
1. [x] Write both token tables into `globals.css` for light and dark; remove `--radius-sheet` and `text-grid` and move every use to the new names (a mechanical pass over every file that used them); update `lib/utils.ts`; update the token table, sizes and class lists in `checks/tokens.test.ts`, satisfies **AC-1**, **AC-5**, **AC-6**, **AC-15**.
2. [x] Update the pair list in `lib/contrast.ts` and the contrast test, with the `--nav-active` and `--primary-top` failure cases, satisfies **AC-2**.
3. [x] Draw the frame in `AppShell`; rebuild `AppPage` and `PageHeader` as the title bar and body with the `flush` prop; give `Sheet` its three sizes, satisfies **AC-3**, **AC-13**.
4. [x] Restyle the sidebar, the collapse button, the client switcher and the user menu, satisfies **AC-4**, **AC-14**.
5. [x] Move sign in, sign in code, forgot and reset password, invite, the root error page, account security and Overview onto the new parts; add the frame, sidebar and active row checks to `e2e/shell.spec.ts`; run the auth suite and axe on Overview and sign in, satisfies **AC-3**, **AC-13**, **AC-16**.

**Slice 2: the component set and the showcase**
6. [x] Restyle Button, Tabs and TabLinks, Tag, StatusPill and TimeRange; bring ThemeChoice to the new height with its checked mark kept; add the main button block to `globals.css` with its browser test, satisfies **AC-7**, **AC-14**, **AC-21**.
7. [x] Restyle Input, Select, Combobox, ScanInput, Checkbox and Switch, and the FilterBar's toolbar fill, satisfies **AC-8**.
8. [x] Restyle DataTable, Pager and BulkBar, satisfies **AC-9**, **AC-12**.
9. [x] Restyle DetailDrawer, Dialog, ConfirmDialog, the menus and lists, Popover and the Toaster, satisfies **AC-10**, **AC-11**.
10. [x] Move `/design-system` onto `AppPage`, show the new tokens and pairs, and rebuild its made up orders screen from the restyled parts; update the pinned values in `e2e/components.spec.ts` and `e2e/design-system.spec.ts` and add the field edge, row height, drawer and floating layer checks, satisfies **AC-5**, **AC-17**, **AC-16**.

**Slice 3: the remaining pages, the documents and the proof**
11. [x] Move Store management (with its drawer and New client dialog), User management (Users, Invites and the blocked invite notice), Settings, the placeholders, not found and the app error page onto the new parts, with `flush` where named, satisfies **AC-3**, **AC-9**, **AC-18**.
12. [x] Rewrite `design.md` from this spec (R6), update `design-refs/README.md` (R7) and `checks/design-doc.test.ts`; add the ADR 0001 lines (R4), the spec 0008 pointer (R8); R1, R2, R3 and R5 (`/sync`) landed in the same PR, satisfies **AC-19**.
13. [x] Run the whole existing suite and the full axe scan; check the diff against AC-18; save the 30 pictures and write the comparison into the verify ledger, satisfies **AC-16**, **AC-18**, **AC-20**.

## Consequences

**Positive**:
- The app gets the feel the owner picked, and Phase 1 inherits it with no restyle of its own.
- One page surface in place of stacked sheets, so pages need less layout code.
- The look is still pinned by tests: token values, contrast pairs, sizes, field edges.
- Dark keeps working, and its shadow is a real value now, which removes a known trap.
- No schema, API, package or environment change.

**Negative / tradeoffs**:
- The search box and other fields will not match the pictures exactly: they keep a thin grey outline. That is the price of the 3 to 1 field edge.
- The active sidebar row is a weaker signal than the old blue fill. In light the active and inactive text differ by 3.54 to 1; in dark by only 2.25 to 1, so there the row leans on weight, icon weight and the fill. A reviewer may ask for a stronger mark in dark. (Dark is 3.08 since build amendment 9.)
- 13 px text and 32 px controls are denser. Desktop users with weaker sight lose a little; touch and scan sizes do not change.
- Inactive tabs are grey text, where the picture shows them dark, so the active tab is told apart by more than a faint fill.
- Every pinned look value in the tests changes at once, and for two PRs the main branch shows a mix of looks.
- The pictures the owner approved show Phase 1 screens. The real Phase 0 screens were never shown in this look, so the owner's approval of the result still has to happen on the screenshots of AC-20.
- Dark keeps today's colours, not the "New dark" the owner was shown. If the owner wants that palette later it is a token change, but it must be measured again.
- Four written rule sources change (R1 to R4), which the teammates studying Phase 0 must read again.
- The "no gradients" rule now has an exception. One exception invites a second; the rule lines, the invariant and the AC-21 test (a gradient on the primary button only) are what hold the line.
- axe cannot judge text on a gradient, so the main button's contrast rests on the stop pairs in our own test, not on the scan.
- The main button's look is a block of CSS in `globals.css`, not classes on the component, so a reader of `button.tsx` has to know to look there.
- In dark the main button's fill is close to the panel in brightness at its bottom stop (3.00 to 1 at rest, 2.70 on hover). Its white label identifies it, and its top stop is 3.76.

**Neutral**:
- `docs/learn/phase-0.html` has its own styles and is not touched.
- The `page` size of Sheet and the `text-grid` and `rounded-sheet` classes disappear; anything written against them on another branch needs the new names.
- The Orders toolbar without labels, the search box, nav counts and keyboard chips are left for the Phase 1 specs to decide on top of these parts.

## Build amendments (23 Dec 2026)

Made while building slice 2 and answering its review.

1. **Tabs.** The active tab is weight 500 and the others 400, so AC-16 holds (a chosen item differs by weight too).
2. **Empty Select and Combobox.** Their text is `--muted-foreground`, not `--subtle`: it is real text in a button and needs 4.5 to 1.
3. **Bulk bar and time range** keep one line and scroll sideways when they do not fit (wrapping broke the 56 px bar on a phone). The Orders spec (feature 17) decides what a phone shows when a bar has many actions.
4. **FilterBar** has an optional `label` prop, so a page with two bars can name each.
5. **A row is one line, always.** A person's email sits beside the name. In "Blocked invites" each client that tried has its own row (the open invite repeats), and Resend and Revoke sit beside the open invite so they stay in view. `PersonCell` (name and email) joins the component set for this, and that table gains the column "Last try". At 1280 px its last words need a sideways scroll inside the table; who tried, how often and when are in view.
6. **A button in a row** is drawn 36 px tall under touch and keeps a 44 px target.
7. **Contrast themes** drop shadows, so buttons and floating layers get a 1 px line there.
8. **Checkbox and Switch** keep their own fill inside a FilterBar; only the text fields turn quiet.
9. **Inactive nav text in dark** is `#8a8a8a`, through its own token `--nav-foreground`, so the active row stands out: 3.08 to 1 against it (it was 2.25), and still 5.55 on the ground. Light is unchanged. The owner was told that approving the look would include this change unless they said no, and answered "Approve the look" on 23 Dec 2026.

## Follow-up

- [x] (23 Dec 2026) The owner confirms or overrules the 24 calls in `rationale.md`, and gives the go for R1 to R8 by name.
- [x] The main session adds a scope row for this work under "Phase 0 close out" in `docs/scope/foundation.md` and links this spec, so its status follows the build.
- [x] (23 Dec 2026) The owner approves the result from the AC-20 screenshots; changes come back as an update to this spec.
- [ ] The Orders spec (feature 17, Phase 1) decides whether its toolbar may drop the visible labels (a search box marked by an icon, a dropdown showing its value). Until then FilterBar keeps them (owner rule of 21 Dec 2026, spec 0008 AC-3).
- [ ] If the owner later wants the "New dark" colours, write them as an update here with our own measured values.
- [x] The dark active row was weak (2.25 to 1). Done: build amendment 9.
- [x] `context-dev-taste` was installed as a skill but not listed in `skills-lock.json`. It is now a plain reference file, `design-refs/context-dev-taste.md`, that agents do not load.
- [ ] If `www.w3.org` becomes reachable, check the reading of WCAG 1.4.11 in `rationale.md` against the page and add the link.

## Rationale

Reasoning, options, the 24 calls with their runners up, and the measured contrast: see [rationale.md](rationale.md).
