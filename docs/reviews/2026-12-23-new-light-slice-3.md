# Review, local/nl-slice3 (New light slice 3, spec 0011), 2026-12-23

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6: the three commits carry `Co-Authored-By: Claude Opus 5.6`)
**Scope**: 53 files (23 text files and 30 pictures), 3 commits, `e066f21..0c3e1e5`: slice 3 of spec 0011, build plan tasks 11 to 13. This is what `git diff local/nl-slice2...HEAD` gave when the review began. The base branch was rebuilt while I worked (see the major), so the same command now gives 109 files. I reviewed the three slice 3 commits.
**Verdict**: Changes requested

## Summary

The slice's own work is careful. Every Old and New line of R1 to R8 is in its file word for word, the Old lines are gone, and no other line changed in `CLAUDE.md`, `ARCHITECTURE.md`, `AGENTS.md`, ADR 0001, `design-refs/README.md` or spec 0008. `design.md`'s colour, type, size and shape tables match `globals.css` value for value, with one exception (the link underline). The 30 pictures exist and match the references on the points the spec names. No rule in the `CLAUDE.md` "never broken" list is in play: no file under `apps/api` or `packages/`, no migration, dependency, endpoint, ledger, status, tenancy or pricing code.

The one major is about the branch, not the code in it. During this review `local/nl-slice2` was rebuilt as one commit on `main` and took slice 3's page work with it (nine files are now the same on both branches). So this branch has to be rebased, one of its changes dropped, and its ledger and pictures redone, before it can merge. Five minors follow: the Blocked invites row hides who tried behind a sideways scroll at 1280 px, a component joined the set without the spec saying so, three places where `design.md` and `globals.css` disagree (one today, two after the rebase), one rule line changed that R6 does not list, and thin evidence where this work changed most.

## What I ran

| Check | Result |
| --- | --- |
| `npx vitest run checks lib components` in `apps/web` | 21 files, 447 tests passed |
| `npx tsc --noEmit` in `apps/web` | exit 0 |
| `npx eslint` on the changed web files, `--max-warnings=0` | exit 0 |
| `npx prettier --check` on the changed text files | clean |
| My own script: every quoted Old and New line of the spec's "Rule changes" section looked up in its file, at the branch point and at HEAD | every New line present, every Old line gone (table below) |
| A line by line diff of `design.md` with table padding removed | used for "no other rule changed" |
| A trial three way merge of this branch onto the new `local/nl-slice2` (`git merge-tree`, printed only, nothing written) | conflicts in 2 files (see the major) |
| All 30 pictures opened and compared by eye with `design-refs/new-light/`; one underline colour read from the pixels | notes below |
| Two static mocks of my own, in the repo's Playwright Chromium with the repo's Inter file: a table row with a 44 px button, and the Blocked invites row in a 1030 px box | numbers in the findings |

Not run: the e2e suite (as instructed; the caller reports 96 passed), `knip`, the whole `pnpm run ci`. The mocks are my own markup with the same sizes and paddings as the classes, not the running app.

## Major

### Major: the base branch was rebuilt and now holds this slice's page work; the branch, its ledger and its pictures are stale, `apps/web/components/app/data-table.tsx:290`, `docs/reviews/2026-12-23-new-light-slice-3-verify.md:17`, `:21`

**Problem**: This branch was cut from `local/nl-slice2` at `e066f21`. Since then `local/nl-slice2` was reset to `main` (slice 1 merged as #105) and rebuilt as one commit, `ed934f9`, which answers the slice 2 review by moving the slice 3 page work into slice 2. Read from the repository:
- Nine files are byte for byte the same on both branches: `stores/page.tsx`, `users/page.tsx`, `users/users-list.tsx`, `users/invites/page.tsx`, `invites-list.tsx`, `blocked-invites.tsx`, `components/app/person-cell.tsx`, `components/ui/button.tsx`, `e2e/blocked-invites.spec.ts`. Both of this slice's new browser tests are in slice 2's `new-light.spec.ts` too.
- A trial merge conflicts in `apps/web/e2e/new-light.spec.ts` and `docs/scope/foundation.md`.
- `data-table.tsx:290` (`[&_button]:-my-0.5`) merges cleanly but is superseded. Slice 2 now draws a button in a row 36 px tall under touch with an unseen 44 px target (`globals.css`, spec 0011 build amendment 6). On this branch the negative margin only makes the number 44: in my mock the 44 px button fills the row from line to line and the buttons of neighbouring rows touch. After the rebase the line and its comment would be dead.
- The ledger describes the old stack: "96 passed" (`:17`), and both "found and fixed while verifying" items (`:22`, `:23`) are now slice 2's, one of them fixed a different way.
- The pictures were taken before slice 2's later fixes. At least the four `design-system-*` pictures differ now (the main button shadow swatches are shown on blue).
- The spec file on this branch lacks slice 2's "Build amendments" section and its two corrected table cells, and task 11 is ticked here although its work now ships in slice 2.

**Why it matters**: As it stands the branch can't merge after slice 2, and the proof it carries (suite count, pictures, ledger) is of a build that will never ship. AC-20 asks the owner to approve the look from these pictures.

**Suggested fix**: Rebase onto `ed934f9`. Keep only what is still slice 3's: the six rule documents, `design.md`, `checks/design-doc.test.ts`, the scope lines, the task ticks, the ledger and the pictures. Drop the nine duplicate files, this branch's two tests and the `data-table.tsx` line. Then run `pnpm run ci` and `pnpm e2e` again, retake the 30 pictures from the rebased build, and rewrite the ledger from that run. Reword task 11 (or the scope line) to say the page work shipped in slice 2.

## Minor

### Minor: at 1280 px the Blocked invites row hides who tried behind a sideways scroll; two or more clients that tried is untested, `apps/web/app/(app)/users/invites/blocked-invites.tsx:18`, `:39`, `:50`

**Problem**: Everything spec 0010 AC-9 asks for is still rendered: the person (name, email), the role, the status, the clients of the open invite, and per client that tried its name, the count, when last, who tried last (name, email) and the role asked for, with Resend and Revoke. Row ids are unique (`invite id:client id`) and the order is kept. Three things are weak:
- Width. My mock of the e2e scenario's row (same text, sizes and paddings, the repo's Inter) is 1468 px wide in the 1030 px the frame leaves at 1280 px. The columns are 287, 283, 162, 145 and 591 px, so "Last try" starts at 877 px: the date shows, and the name, email and role of who tried are cut off until the admin scrolls the table sideways. At 1024 px "Also tried" is cut too. Resend and Revoke stay in view at both widths; at 390 px they do not, so the comment at `:40` holds only from tablet up.
- An invite with two clients that tried gives two rows, each with its own Resend and Revoke for the same invite and the same person and open invite text. Nothing groups them, so it reads as two open invites.
- That case is the reason for `attemptsOf` (`:19`), and no test has it: the browser test has one client that tried, and the function sits in the component file, where `AGENTS.md` asks for a component's decisions in `lib/` with a unit test.

**Why it matters**: The notice exists so an admin sees who holds the email and who wants it. On a normal laptop the second half now needs a scroll nobody is told about. The file is the same on the new slice 2, so this ships with whichever branch merges first.

**Suggested fix**: Shorten "Last try" so the row fits 1030 px (for example the date and the name, with the email and role in the row's title or a second column that can truncate), or let that one cell truncate with the full text on hover and focus. Add a browser case with two clients that tried, asserting two rows and that the last column's text is inside the table box at 1280 px. Move `attemptsOf` to `lib/` with a unit test. Whether the second row should repeat the buttons is a small design call for the owner.

### Minor: a component joined the set, which AC-18 forbids, and the ledger's AC-18 row leaves that clause out, `apps/web/checks/design-doc.test.ts:37`, `design.md:147`, `docs/reviews/2026-12-23-new-light-slice-3-verify.md:13`

**Problem**: AC-18 says the work "adds or removes no component from the spec 0008 component set" and changes no text on screen. This slice adds `PersonCell` to `components/app/`, to the `COMPONENTS` list the test pins and to `design.md`'s component table. It also adds the column header "Last try" and drops the "Last:" prefix. The ledger marks AC-18 PASS and lists only the file and dependency clauses; the list change is a note at the foot. Slice 2's build amendment 5 (on the new base) records the one line rows and the Blocked invites layout, but not that a component joined the set.

**Why it matters**: The acceptance criteria are the contract the owner approved. The change is sensible (three copies of one cell became one part), but a PASS that skips a clause is how a contract drifts.

**Suggested fix**: After the rebase add one sentence to build amendment 5: `PersonCell` joins the component set, and the Blocked invites table gains the "Last try" column. Make the ledger's AC-18 row say so.

### Minor: `design.md` and `globals.css` disagree in one place today and two more after the rebase, `design.md:64`, `:96`, `:156`, `apps/web/app/globals.css:306`

**Problem**:
- Today: `design.md:64` (and the spec's token table and its Links row, `index.md:173`) say the link underline is `--subtle`. `globals.css:306` to `:310` sets no underline colour, and nothing else does. In `stores-1280-light.webp` the underline under "Beta Thread Co" is `#0d0d0d`, the text colour. Slices 1 and 2 did not build that row and this slice wrote it into `design.md` as done.
- After the rebase: `globals.css` on the new base has two blocks `design.md` does not describe. A button in a table row is drawn 36 px under touch with a 44 px target, while `design.md:96` says small buttons "become 44 px under the same touch rule" with no exception and the DataTable rules (`:156`) do not mention it. And buttons and floating layers get a 1 px line in a contrast theme (forced colours).

**Why it matters**: `design.md` is what the Phase 1 builders read, and AC-19 pins it to the spec. A Phase 1 table with a button in a row would be built or tested against the wrong height.

**Suggested fix**: Either add `text-decoration-color: var(--subtle)` to the `a` rule (it belongs to slice 2's `globals.css`; check it in both themes) or take "link underline" out of the spec and `design.md` rows. After the rebase add the in row button rule to the Controls bullet and the DataTable section, and one line on contrast themes under "Shape, shadow and motion".

### Minor: one rule line changed that R6 does not list, `design.md:38`

**Problem**: Under "Don't", "No uppercase except the small eyebrow over a sheet title." became "...over a card title." R6 lists the rule lines that change, and AC-19 says no other rule line changes. It is the only one I found. The other edited bullets (nav icons 16 px, the floating drawer, the title bar height, the 90 ms press, the contrast paragraph) restate the spec's own tables, which R6 allows.

**Why it matters**: The owner's go covered the rule changes by name. The meaning is the same here, so the cost is only that the list and the file differ.

**Suggested fix**: Put "sheet" back, or add the line to R6 as R6h.

### Minor: the evidence is thin where this work changed most, and can't be made again from the repo, `docs/reviews/2026-12-23-new-light-slice-3-verify.md:9`, `:14`, `:19`

**Problem**:
- No file in the repo takes the 30 pictures. The spec's value table expects a test that writes to `E2E_SCREENSHOT_DIR`; `e2e/design-system.spec.ts` still saves only its two showcase pictures. The rule script the ledger names (`:14`) is not in the repo either.
- No picture shows the Invites tab, which is where the layout changed (Blocked invites, the form, the Sent list). The owner approves the look from the pictures, so this change is not in front of them.
- AC-3 (`:9`) names Settings, a placeholder, not found and the app error page, with no test or picture behind the claim for this slice. The existing sideways scroll test covers `/`, `/inventory` and `/settings` only.
- The comparison (`:19`) says everything matches and lists two of the spec's expected differences. It leaves out that the main button has no text shadow, and one real difference: `design-refs/new-light/phone.webp` shows two line rows about 64 px tall, and the build shows one line 44 px rows, so on a phone the Users list shows only the Person column until scrolled (`users-390-light.webp`). AC-9 asks for exactly that, but the owner should be told.
- `:14` says the script stopped unless each Old line was there exactly once. R6a's Old line was not there: the opening paragraph of `design.md` already read as its New line at the branch point (changed in slice 1's review fixes).

**Why it matters**: The spec leaves the owner's approval to these pictures, and says changes "come back as an update to this spec", which means taking them again.

**Suggested fix**: When the pictures are retaken after the rebase, do it from a committed Playwright file (skipped unless `E2E_SCREENSHOT_DIR` is set), add the Invites tab with a blocked invite at 1280 and 390 px, and name the phone row difference in the ledger. Correct the R6a sentence.

## Nits

- `design.md:11`: "3.14 to 1 on `#f4f4f4`" is the old ground; on `#f8f8f8` it is 3.25. The spec says item 1 stays word for word, so this follows the spec. Worth a follow-up line.
- `design.md:138`: the FilterBar row does not name the optional `label` prop (`filter-bar.tsx:43`, build amendment 4 on the new base).
- `docs/specs/0011-new-light-look/index.md:408`: task 12 says R1, R2, R3 and R5 are handed to `/sync`; the build commit applied them. The texts are exact, so only the task line is off.
- `apps/web/app/(app)/users/invites/blocked-invites.tsx:20`: the API never returns an item with no attempts (spec 0010 AC-5), but the schema allows an empty list, and such an item would now vanish with its Resend and Revoke. A `.min(1)` in a later API change, or a comment, would close it.
- `apps/web/components/ui/button.tsx:78`: the order fix has a browser test only. A static markup unit test (`renderToStaticMarkup` of a Button given `data-slot="x"`) would catch a reorder in milliseconds.
- `docs/scope/foundation.md:139`: add this review's link and result when the findings are closed, as the slice 1 and 2 lines do.

## Rule changes, checked line by line

| Row | File | Result |
| --- | --- | --- |
| R1 | `CLAUDE.md`, the "Look" bullet | New line present, Old gone; no other line changed |
| R2, R3 | `ARCHITECTURE.md` section 15 | Both New lines present, Old gone; the rest of the second paragraph stands; no other line changed |
| R4 | ADR 0001 | Header line added after "Amended 15 Dec 2026"; item 9 keeps its old text word for word, then the added sentences |
| R5 | `AGENTS.md`, the "Web UI" bullet | Start replaced; the rest of the bullet stands |
| R6a to R6g | `design.md` | All New lines present, Old gone; the heading and intro of R6b as described; the "Trap" bullet replaced. R6a was already applied before this slice. One unlisted line changed (minor above) |
| R7 | `design-refs/README.md` | All four New lines present |
| R8 | spec 0008 | One bullet added at the end of "Build amendments"; status and every other line unchanged |

The values in the new rule lines match the build: `#f8f8f8`, `#e4e4e4`, `#ededed` and `#232323`, 12 px, 13 px, `shadow-control`, `border-sheet-line`, `border-input`.

## `design.md` against `globals.css` and the components

Colour and shadow rows: all 28 rows (43 variables) match in light and dark, checked by script. Type, radius and size tokens: all match (`--control-h` 32, `--control-sm-h` 28, `--option-h` 32, `--row-h` 44, `--scan-h` 48, sidebar 240 and 56, drawer 480 and 640, bulk bar 56, `min-h-13` on the title bar and the drawer header, nav icons `size-4`). Component rows read against the code and found true: Button, Input and `fieldClass`, Checkbox, Switch, Tabs and `tab-classes.ts`, Tag, Dialog, Dropdown menu, Tooltip, Sheet, ThemeChoice, PageHeader, AppPage and `flush`, DataTable's 16 px end inset, BulkBar, DetailDrawer, the shell rows. The gaps are the ones in the third minor and the second nit.

## The Button attribute order

Sound. `data-slot` and `data-variant` now come after `{...props}`, so a trigger that passes its own `data-slot` through `asChild` (`DialogTrigger`, `PopoverTrigger`, `DropdownMenuTrigger`, `TooltipTrigger`) no longer hides the button from the `globals.css` block. Nothing in `app`, `components`, `lib`, `checks` or `e2e` selects on a trigger's slot name, and no caller passes either attribute to a Button, so nothing else changes. `aria-*`, `data-state` and the handlers still pass through. A Button with `asChild` still lets its child's own attributes win, as before.

## Verify ledger, checked

| Claim | What I found |
| --- | --- |
| AC-3 | True in the pictures for Store management and User management. Settings, placeholder, not found and error: read in code (all on `AppPage`), no artefact |
| AC-9 | True as tested: the three lists at 1280 and 390 px, the blocked row at 1280 px with one client that tried. See the first minor for what the test does not see |
| AC-15 | True by eye: frame, hairlines, tabs, drawer and button are the same shape in dark |
| AC-16 | Not re-run |
| AC-18 | The file and dependency clauses are true. The component clause is not (second minor) |
| AC-19 | True, with the R6a wording and the one unlisted line |
| AC-20 | 24 screens and 6 close ups are there, made up data only (`example.com`). Stale after the rebase (major) |
| `pnpm run ci` exit 0, `pnpm e2e` 96 passed | Partly re-run; what I ran passes. The count belongs to the old stack |

## The pictures, by eye

Against `orders.webp`, `overview.webp`, `order-drawer.webp`, `phone.webp` and `main-button.webp`: the frame, its 12 px corners and 8 px gap; the title bar inside it; the dim sidebar and the grey active row; 32 px controls and 13 px text; hairline buttons; pill tabs with a grey active fill; one line 44 px rows at 1280 px; outlined tags with a dot; the drawer floating 8 px in with its own corners, full screen on the phone; the sign in card. All match. The main button at rest, on hover and pressed matches `main-button.webp` in light and dark: lit top edge, firm lower edge, small shadow, and sunk with no drop shadow when pressed. Differences: the expected ones (field outlines, grey inactive tabs, no text shadow, no Phase 1 parts), plus the two named above (near black link underline, one line rows on the phone).

## Strengths

- The rule documents are exact. Every New line is the spec's, character for character, and the old text of ADR 0001 item 9 is kept whole.
- `design.md` was rewritten from the token tables without a single wrong value, and the new test refuses a class or variable that no longer exists.
- The flat "New client" button was found by looking at a real page, fixed at the cause in one place, and given a test on that page.
- The edge to edge test measures the real lists at both widths against the frame's own box, not a number.
- The ledger says openly that a list now reads differently.

## Test coverage

Unit: 447 pass; `design-doc.test.ts` now pins the five amendment names and the gone names. Browser (read, not re-run): the three lists against the frame at 1280 and 390 px with 44 px rows and 16 px end cells; the main button on a dialog trigger; the blocked row's height and its buttons in view at 1280 px. Not covered: an invite with two clients that tried, the last column at 1280 px, `PersonCell` and `attemptsOf` at unit level, the link underline colour, any check that the rule lines stay as R1 to R8 wrote them.

Reviewed on `claude-fable-5-2`.

## What was done (23 Dec 2026)

| Finding | Result |
| --- | --- |
| Major: slice 2 took this slice's page work | Fixed. This slice was rebuilt on the final slice 2 and holds only the documents, the picture test, the underline and the evidence. Suites run again, pictures taken again |
| Minor 1: Blocked invites is wide | Recorded in the spec (build amendment 5): who tried, how often and when are in view at 1280 px, the rest scrolls inside the table. A browser test now covers two clients that tried. The repeated buttons stay: both rows act on the same invite |
| Minor 2: `PersonCell` joined the set | Recorded in the spec and in the ledger's AC-18 row |
| Minor 3: `design.md` against `globals.css` | Fixed: the underline is `--subtle`; the button in a row and the contrast theme line are in `design.md` |
| Minor 4: an unlisted rule line | Put back word for word |
| Minor 5: thin evidence | Fixed: a committed test takes the pictures, the Invites tab is among them, and the ledger names the phone rows and R6a |
| Nits | The FilterBar `label`, the task 12 line and the scope link done. The `#f4f4f4` ratio in item 1 stays, as the spec keeps that item word for word. The API schema and a Button unit test: not taken, the browser test covers the button |
