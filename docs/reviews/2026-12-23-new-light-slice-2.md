# Review, local/nl-slice2 (New light slice 2, spec 0011), 2026-12-23

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6: the two build commits carry `Co-Authored-By: Claude Opus 5.6`)
**Scope**: 29 files, 3 commits, branch `local/nl-slice2` against `local/invite-notice` (merge base `e0c8065`). Slice 2 of spec 0011: build plan tasks 6 to 10. Slice 3 work (the remaining pages with `flush`, `design.md` and the rule documents, the screenshots) is not reviewed as missing.
**Verdict**: Changes requested

## Summary

The slice does what tasks 6 to 10 say on the showcase page, and the code is clean: the main button is one block in `globals.css` built only from its tokens, the three one line fields share one class constant, the floating layers lost their second edge, and the new browser tests read computed values in both themes. No rule in the `CLAUDE.md` "never broken" list is touched: no file under `apps/api` or `packages/`, no migration, no dependency, no endpoint, ledger, status, tenancy or pricing code.

One major. The table cells lost their vertical padding and now never wrap. That is right for the showcase's one line rows, but two existing lists do not have one line rows: on Blocked invites the Resend and Revoke buttons leave the screen at 1280 px, and at phone width the in row buttons fill the whole row and the last row's focus ring is cut. The verify ledger looked at the showcase only, so it did not see this. Four minors follow: shadow only edges vanish in forced colours, decisions made in the build are not written into the spec that `design.md` will be rewritten from, the bulk bar hides its last actions on a phone, and a few test gaps.

## What I ran

| Check | Result |
| --- | --- |
| `npx vitest run checks lib components` in `apps/web` | 21 files, 444 tests passed |
| `npx tsc --noEmit` in `apps/web` | exit 0 |
| `npx eslint app components lib checks` and the three e2e files of the diff, `--max-warnings=0` | exit 0 |
| `npx prettier --check` on every changed path | clean |
| A static harness of my own (not in the repo): the markup `DataTable` produces for the Blocked invites and Users lists, old cell classes beside new, styled by the real `globals.css` compiled with the repo's Tailwind and the repo's Inter file, measured in the repo's Playwright Chromium at 1280, 1024 and 390 px. Made up data | numbers in the major finding |
| The same harness with `forcedColors: "active"` | numbers in the first minor |
| Tab width at weight 400 and 500, same harness | 81.28 px and 81.86 px |
| Contrast of `#8a8a8a` on `#ffffff` and `#6b6b6b` on `#f2f2f2`, by hand | 3.45 and 4.76 |

Not run: the e2e suite (as instructed; the caller reports 93 passed), `knip`, the whole `pnpm run ci`. The harness is a reproduction, not the running app: it has no shell, no data and no React. It is at `/tmp/claude-0/s/561566714179/scratchpad/review-harness/` (`harness.mjs`, `harness2.mjs`, `harness3.mjs`, `harness4.mjs`, with the pictures they saved).

## Major

### Major: the table's new cells break the two lists that are not one line rows, `apps/web/components/app/data-table.tsx:59` and `:287` to `:289`

**Problem**: Body cells went from `px-3 py-2 align-middle` to `px-3 first:pl-4 last:pr-4 align-middle whitespace-nowrap`. So a cell has no padding above or below, and nothing in it wraps (the rule is inherited by everything inside the cell). The showcase orders table has only one line cells and no button in a row, so its test passes. Two existing lists are different.

Blocked invites (`apps/web/app/(app)/users/invites/blocked-invites.tsx:32`, `:43` to `:50`, `:62`). Its cells are several lines by design: a list of client names, and one entry per attempt with a "Last: date, name (email), as role" line under it. Measured, old classes against new, with two made up rows (one attempt, then two attempts and three client names):

| Frame | Old: table width, row heights, air above and below | New: table width, row heights, air |
| --- | --- | --- |
| 1280 px window, sidebar open (1000 px box) | 1000, 69 and 129 px, 8.5 px | 1305, 49 and 81 px, 0.5 px |
| 1024 px window (744 px box) | 744, 101 and 193 px, 8.5 px | 1305, 49 and 81 px, 0.5 px |

With the new classes the table is 305 px wider than its box at 1280 px, so the box scrolls sideways and Resend and Revoke start fully off screen (their right edge is 289 px past the box). The text sits against the row lines. The rows are 49 and 81 px, not the 44 px of AC-9. With only the one short row the table is still 11 px too wide at 1280 px.

Users and Invites (`users-list.tsx:56`, `invite-actions.tsx:40` and `:49`, used at `invites-list.tsx:44`). At 1280 px they are fine: 44 px rows, 4 px of air. At 390 px a small button is 44 px tall (the touch rule), the row is 45 px, and the cell has no padding, so each button fills its row from line to line and the buttons of neighbouring rows touch. The old rows were 61 px with 8.5 px of air. The focus ring of such a button reaches 4 px past it: it overlaps the rows above and below, and on the last row 3 px of it is cut off by the table's scroll box (`data-table.tsx:169`; a box that scrolls sideways clips downwards too).

**Why it matters**: Blocked invites exists so an admin can resend or revoke an invite (spec 0010). After this slice the admin has to scroll the table sideways to find those two buttons on a normal laptop, where before they were on screen. The phone and zoomed layout is the one the "touch sizes never shrink" invariant protects: a low vision user at 400 percent zoom gets the under 768 px sizes with a keyboard, and loses part of the focus ring on the last row. AC-9 says a row is 44 px at every density and holds one line; these lists show the AC did not think of a cell that is a list, or of a 44 px control in a 44 px row. None of this was looked at: the ledger says the checks were done on `/design-system`.

**Suggested fix**: Decide the two cases the AC missed, then fix in the shared part and the one page, in this slice (the cause is this slice's change, not slice 3's page move):
- A cell that holds more than one line. Let a row that is taller than one line keep air: 4 px above and below on body cells keeps every one line and two line row at exactly 44 px on a desktop (20 px and 36 px of content), so the showcase test still passes. Let the Blocked invites cells wrap again (a `whitespace-normal` and a max width on those two cell roots is enough), since that table is a notice, not a list.
- A row that holds a control under the touch rule. Either such a row may be 52 px (44 px plus the 4 px of air), written into AC-9 by name, or in row actions become something that is not a 44 px pill. That is a spec call; ask the spec writer or the owner.
- Extend the AC-9 test past the showcase: the Users list at 390 px with a Reset two factor button, and the Blocked invites table at 1280 px (its actions inside the box, no sideways scroll).
If the owner prefers to leave it for slice 3, say so in the PR body and in the spec's slice 3 task, with these numbers, so the mix is a known one.

## Minor

### Minor: edges drawn only by a shadow vanish in forced colours, `apps/web/components/ui/button.tsx:21`, `dialog.tsx:33`, `dropdown-menu.tsx:28`, `popover.tsx:29`, `select.tsx:52`, `apps/web/components/app/detail-drawer.tsx:59`, `apps/web/app/globals.css:367`

**Problem**: The secondary button's edge was a 1 px border and is now `shadow-control`. The menu, Select list, popover, dialog, drawer and toast each had a border and now have only `shadow-raised`. Browsers drop every `box-shadow` (and the gradient) when the user turns on a contrast theme. Measured with `forcedColors: "active"`: the secondary button, the menu panel and the main button all compute to `box-shadow: none`, border width 0. Fields, tabs and tags keep their borders. So "Print" reads as loose text beside "Cancel", and an open menu or popover has no outline against the page behind it. Before this slice the secondary button and every floating layer kept a visible edge in that mode. (The main and ghost buttons had no edge there before either; that part is not new.)

**Why it matters**: The spec's own user story: "As a low vision or keyboard user, I want every field edge, focus ring and text pair to stay readable, so that the calmer look costs me nothing." Contrast themes are what some of those users run. The axe scan does not test this mode, so AC-16 stays green.

**Suggested fix**: One block in `globals.css` under `@media (forced-colors: active)` that gives `[data-slot="button"]` and the floating layers a 1 px solid outline or border in a system colour (`ButtonBorder`, `CanvasText`). It changes nothing in the normal look, so AC-7 and AC-11 ("no border of their own") and their tests stand. Add one browser check with `forcedColors: "active"`.

### Minor: decisions made in the build are in the verify ledger only, not in the spec, `docs/specs/0011-new-light-look/index.md:162`, `:159`, `:33`, `:164`

**Problem**: The diff ticks tasks 6 to 10 in the spec and changes nothing else in it. But the build settled five things the spec does not say, or says otherwise:
1. Tabs: the active tab is weight 500 and the others 400 (the component table says "weight 500" for all).
2. A Select or Combobox with nothing chosen shows `--muted-foreground` text (the component table says placeholder in `--subtle`).
3. The bulk bar keeps one line and scrolls sideways (it wrapped before).
4. The time range keeps one line and scrolls sideways (it wrapped before).
5. `FilterBar` has a new `label` prop (`filter-bar.tsx:43`), where the spec says props are "as spec 0008".

**Why it matters**: Slice 3 rewrites the `design.md` tables "from this spec's tables" (R6). As the spec stands, that rewrite will say all tabs are 500 and Select placeholders are `--subtle`, which is not what the code does, and AC-19 will then pin the wrong text. A verify ledger is not where the next builder looks for a rule.

**Suggested fix**: Add a short "Build amendments (slice 2)" list to the spec with these five lines and fix the two component table cells, before slice 3 starts.

### Minor: on a phone the bulk bar hides its last actions with no sign that there are more, `apps/web/components/app/bulk-bar.tsx:40`

**Problem**: The bar is now one line with `overflow-x-auto`. When the actions do not fit, the count and Clear stay in view and the actions at the right end are cut off; the user must swipe the bar sideways to find them. Nothing shows that the bar scrolls except a button cut in half. On the showcase the action that ends up hidden is "Cancel orders". On the Phase 1 Orders screen the bar will hold more actions, and the right end is where the main one usually sits.

**Why it matters**: This is a change in how the part behaves on the device the warehouse uses, found and fixed inside verify, with no owner or spec call behind it. `CLAUDE.md` asks for "the essentials first, the rest one click away", which points to a menu for the overflow, not a sideways scroll. The old wrap had its own fault (it grew past 56 px), so the fix was needed; the choice of fix was not checked.

**Suggested fix**: Keep it for this slice, but write it into the spec (see the finding above) and hand the real decision to the Orders spec (feature 17): an overflow menu for what does not fit, or the main action pinned in view. Same note, lighter, for the time range at `filter-bar.tsx:139`: five short items fit a 390 px phone today, so it only bites with larger text.

### Minor: test gaps in what slice 2 added, `apps/web/e2e/new-light.spec.ts`

**Problem**:
- The AC-9 row test (`:352`) measures the showcase table only, which has no cell of more than one line and no button in a row. That is why the major above passes the suite.
- AC-5: a small button and a tab at 28 px, and an option at 32 px, are not measured at 1280 px. The 28 px is read from the time range item only (`components.spec.ts:470`); a tab is measured only on a coarse pointer (`new-light.spec.ts:414`).
- AC-9: the row line, selected row and hover colours are not asserted in the new look.
- The gradient check (`:136`) runs in light only and on the showcase only.
- The time range at 390 px (one line, no page overflow) has no assertion, though the ledger lists it as fixed. The bulk bar does (`:387` to `:397`).
- `flush` changed in this slice (`app-page.tsx:39`, it now keeps 16 px under the list) and still has no user and no test. The slice 1 review left it for its first user; note that the first user is now slice 3.
- The unit test for AC-17 (`checks/tokens.test.ts:166`) looks for each token name as text in `showcase.tsx`, from the first `:root` block only. It would pass if the name sat in a comment. It is a fair tripwire, not proof that the token is drawn.

**Why it matters**: The first gap let a regression on two real pages through. The others are the parts Phase 1 builds on.

**Suggested fix**: In `/test` for this slice: the two real list checks named in the major; a tab, a small button and an open option measured at 1280 px; the time range at 390 px; the gradient check once in dark.

## Nits

- `apps/web/components/ui/checkbox.tsx:25`, `switch.tsx:13`: AC-8 read word for word puts the checkbox box and the switch track among the fields that turn `--secondary` inside a FilterBar and are `--card` elsewhere. Built: the box is `--card` everywhere and the track `--secondary` everywhere, and the test's `inside` list has the three text fields only. I think the build is the sensible reading; say so in the spec amendment.
- `apps/web/components/app/detail-drawer.tsx:59`: the drawer has 12 px corners and does not clip. With no footer the scrolling body reaches the bottom corners, so a classic scrollbar (Windows, Linux) paints square over the round corner. `md:overflow-hidden` on the drawer would close it. Same family as the frame corner nit of slice 1.
- `apps/web/app/(app)/design-system/showcase.tsx:87` and `:92`: the two main button shadow tokens are shown on a white pill, where the light inner edge cannot be seen. Show them on the `--primary` fill, or point to the Buttons section.
- `apps/web/e2e/new-light.spec.ts`: a new file, where the spec's list of allowed test changes names `components.spec.ts` for the main button test. Add the file to that list (AC-18).
- `apps/web/app/(app)/your-clients.tsx:11`: the table's 16 px end inset is right for an edge to edge list, but inside a padded Sheet the cell text now sits 16 px further in than the section's heading. Give that Sheet the `p-0` treatment the showcase orders Sheet got, in slice 3.
- `apps/web/components/app/bulk-bar.tsx:8`: a 107 character comment line.
- `docs/scope/foundation.md:138`: slice 2 is ticked before this review; add the review link and its result when the findings are closed, as the slice 1 line does.

## The two spec conflicts the ledger names

**1. Tabs: weight 500 for all (component table), or a chosen tab that differs by weight (AC-16).** Built: active 500, others 400. I agree with the build. The acceptance criteria are "the contract", and the same rule is also a key invariant ("a chosen item never differs from its neighbours by a faint fill alone"). It matches the nav row (400 and 500) and the time range (chosen 500), so the three chosen states read alike. The other way to meet both lines, 500 and 600, would make tabs heavier than the nav for no gain. The cost is small: I measured the tab "Packages" at 81.28 px wide at 400 and 81.86 px at 500, so the tabs beside it move by about half a pixel when the choice changes. Fix the table cell at `index.md:162`.

**2. Select and Combobox with nothing chosen: `--subtle` (component table), or `--muted-foreground`.** Built: `--muted-foreground` (`select.tsx:28`, `combobox.tsx:62`); an Input's own placeholder stays `--subtle`. I agree with the build, and the ledger's number is right: `#8a8a8a` on white is 3.45 to 1, and it is 3.08 on the toolbar fill. The accepted exception of spec 0008 AC-3 is for the placeholder of a text input, which axe does not judge. The words in an empty Select or Combobox trigger are real text in a button, they often are the only thing that says what the control will do ("Any supplier"), and axe would report them as serious, which AC-16 forbids. `--muted-foreground` is 4.76 on the toolbar fill. The one visible cost: in a toolbar, an empty Input and an empty Select sit side by side in two greys. Fix the table cell at `index.md:159`.

## Verify ledger, checked against the code

| Claim in `2026-12-23-new-light-slice-2-verify.md` | What I found |
| --- | --- |
| AC-5: 32, 28 and 44 px at both widths, in a touch area, on a coarse pointer; scan 48 px; no target under 24 px | True as far as it goes. The 28 px is the time range item; a tab and a small button are not measured at 1280 px |
| AC-6: fields hold 16 px on a coarse pointer | True (`new-light.spec.ts:403`); the Select and Combobox triggers gained `pointer-coarse:text-base` through `fieldClass` |
| AC-7 | True; the test reads fill, edge, colour and weight of both tab kinds, the tag, the time range and the checked theme pill in both themes |
| AC-8 | True for the edge on all six field kinds, inside and outside the bar, both themes. The fill is tested on the three text fields (see the first nit) |
| AC-9: every body row 44 px, header 32 px, long text included | True on the showcase. Not true on Users at 390 px (45 px, with the button filling the row) or on Blocked invites (49 and 81 px); see the major. The long text row is held by the page's own `truncate` |
| AC-10, AC-11 | True; menu, popover, Select list, alert dialog, drawer in `new-light.spec.ts`, the toast in `design-system.spec.ts`. The slice 1 double lines are gone |
| AC-12 | True: 56 px, the frame's left and right edges, no shadow, full width at 390 px |
| AC-14 | True for the active tab in both themes |
| AC-16 | Not re-run. The scan list in `a11y.spec.ts` matches the claim. Forced colours are outside it (first minor) |
| AC-17 | True: the page is on `AppPage`, the colour, shadow and size tokens are listed with live values. The unit test is a text search (test gaps) |
| AC-18 | True: nothing under `apps/api`, `packages/` or a migrations folder, no `package.json` change, no component added or removed. `field-classes.ts` is a class constant like `tab-classes.ts`. `FilterBar` gained one optional prop |
| AC-21 | True, and stronger than the spec asks: the gradient check walks every element on the page, the shell included |
| `pnpm run ci` exit 0, `pnpm e2e` 93 passed | Partly re-run (see "What I ran"); what I ran passes |
| "Screens looked at by eye ... on `/design-system`" | This is the gap. Unlike the slice 1 ledger, this one does not say what was not looked at: the existing pages that use the restyled parts (Users, Invites with a blocked invite, Store management, Overview) |

## Strengths

- The main button is exactly what the spec describes: one unlayered block on `[data-slot="button"][data-variant="primary"]`, tokens only, the hover inside `(hover: hover) and (pointer: fine)`, and the flat rule last at equal weight so a loading button under the pointer shows neither hover nor press. The test presses a loading button to prove that.
- `fieldClass` gives Input, Select and Combobox one source for height, edge, coarse pointer text size and the toolbar fill, and the fill comes from the FilterBar's own marker, so no page passes anything.
- The new tests assert exact computed values in both themes (fill, edge, colour, weight, shadow layer), and the gradient test checks every element under `body`, which is more than AC-21 asks.
- Focus rings were thought about where a box now clips: the time range items and the table's scroll box ring inwards.
- The ledger names the two spec conflicts openly and says what was changed while verifying.
- AC-18 holds, and no rule of the `CLAUDE.md` "never broken" list is in play.

## Test coverage

Unit: 444 pass; one new test ties the token names to the showcase file. Browser (read, not re-run): the main button in both themes with press, hover, focus offset, disabled, loading and reduced motion; edges of buttons, tabs, tags, time range and theme pill; the field edge and toolbar fill; the floating layers; the drawer's place and size; the bulk bar; 44 px rows on the showcase; coarse pointer sizes. Not covered: a real list with a button in a row or a cell of several lines, a tab and a small button at 28 px on a desktop, an option at 32 px, the table's line, selected and hover colours, the time range at 390 px, forced colours, `flush`.

## What was done (23 Dec 2026)

| Finding | Result |
| --- | --- |
| Major: rows with a list or a button | Fixed. The slice 3 page work moved here: every row is one line, Resend and Revoke stay in view at 1280 px, and a button in a row is drawn 36 px with a 44 px target on touch. Tests on the real lists |
| Minor 1: forced colours | Fixed in `globals.css`, with a browser test |
| Minor 2: build decisions not in the spec | Recorded as "Build amendments" in spec 0011, and the two table cells corrected |
| Minor 3: bulk bar on a phone | Recorded in the spec; the Orders spec (feature 17) decides |
| Minor 4: test gaps | Added: a tab, a small button and an option on a desktop, the time range at 390 px, the gradient check in dark, `flush` through the real lists |
| Nits | Done: the drawer clips its corners, the main button shadows are shown on blue, "Your clients" lines up with its heading, the comment, the test list. Checkbox and Switch fill: recorded in the spec |
