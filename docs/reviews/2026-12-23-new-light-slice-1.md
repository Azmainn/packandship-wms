# Review, local/invite-notice (New light slice 1, spec 0011), 2026-12-23

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6 per `CLAUDE.md`; the commits are signed "Claude", so the repo itself does not show the model)
**Scope**: 46 files, 6 commits, branch `local/invite-notice` against `origin/main` (merge base `7c7bb51`). Slice 1 of spec 0011 (build plan tasks 1 to 5), plus the spec, the reference material in `design-refs/` and the `context-dev-taste` skill. Tasks 6 to 13 are not reviewed as missing.
**Verdict**: Changes requested

## Summary

The slice does what its five tasks say. The token tables are in `globals.css` value for value, the frame is drawn once in the shell, the sidebar is grey and never blue, and the tests pin all of it. I found no blocker and nothing wrong in the application code. No rule in the `CLAUDE.md` "never broken" list is touched: no endpoint, ledger, status, pricing, tenancy or migration code changes, and no file under `apps/api` or `packages/`.

The one major is not in the app. The branch commits an agent skill (`context-dev-taste`) that is not in `skills-lock.json`, which `AGENTS.md` forbids, and the skill tells agents to call an outside service and to follow instructions fetched from a URL. Four minors follow: the dark active nav row (the spec question), the spec still saying its calls are not owner approved, rule documents that contradict the code until slice 3, and a few test gaps.

## What I ran

| Check | Result |
| --- | --- |
| `npx vitest run checks lib components` in `apps/web` | 21 files, 442 tests passed |
| `npx tsc --noEmit` in `apps/web` | exit 0 |
| `npx eslint` on `apps/web` app, components, lib, checks and the three edited e2e files, `--max-warnings=0` | exit 0 |
| `npx prettier --check` on `apps/web` and every other changed path | clean |
| Contrast ratios of the nav and frame colours, with my own script | match the spec and `rationale.md` (numbers below) |
| Secret scan of the added text files (key, token, bearer and private key patterns) | nothing found |
| Six of the nine added pictures, looked at | made up data only (`example.com` addresses) |

Not run: the e2e suite (as instructed; the caller reports 78 passed), `knip`, and the whole `pnpm run ci`. Every finding that depends on the browser is read from code and says so.

## Major

### Major: an agent skill outside `skills-lock.json` that calls an outside service, `.claude/skills/context-dev-taste/SKILL.md:1` and `.agents/skills/context-dev-taste/SKILL.md:1`

**Problem**: The branch adds the `context-dev-taste` skill in two identical copies. It is not in `skills-lock.json` and not in the `AGENTS.md` "Agent skills" list. `AGENTS.md` says: "Skills come only from the sources and commits in `skills-lock.json` and are reviewed like code: they tell agents what to do." `pnpm-workspace.yaml` repeats the rule. That rule was written one day earlier to close finding SC-16 of `docs/reviews/2026-12-22-security-supply-chain.md`, which counted every committed skill as pinned.

What the skill tells an agent to do:
- Line 3 (the description): use it "instead of opening a browser whenever the user mentions a website, brand or aesthetic". That is a wide trigger.
- Lines 10 to 14: send requests to `api.context.dev` with a `CONTEXT_DEV_API_KEY`, or connect its MCP server.
- Line 12: "No key yet? Follow https://www.context.dev/auth.md to get a free key." That is an instruction to fetch a page and do what it says. The page can change at any time and nobody here reviews it.

It sits in `.claude/skills/`, beside the workflow skills, so Claude Code loads it in every session. The other third party skills are only in `.agents/skills/`.

**Why it matters**: Skills steer the agents that write and merge this code. An unpinned one with a remote "follow these steps" line is the path the supply chain review named ("an agent session steered by text it read"). It can also send a URL we did not mean to share (a client's store, staging) to a third party. The spec itself says "this build does not need it" (`docs/specs/0011-new-light-look/index.md:447`), so it has no reason to ride in on a restyle PR.

**Suggested fix**: Take both copies out of this PR. If the owner wants the skill, bring it in on its own PR the way the others came: from a named source and commit recorded in `skills-lock.json`, listed in `AGENTS.md`, in `.agents/skills/` only unless it must auto load, with line 12 removed and the description narrowed to "only when the owner asks". The key, if any, is the owner's to create and belongs in the environment.

## Minor

### Minor: the dark active nav row is the weakest state signal in the app (the spec question), `apps/web/app/globals.css:213` and `:233`, `apps/web/components/shell/sidebar.tsx:90`

**Problem**: Measured from the values in `globals.css`:

| Pair | Light | Dark |
| --- | --- | --- |
| Active text against inactive text | 3.54 | 2.25 |
| Active icon against inactive icon | 5.47 | 3.30 |
| Active fill against the ground | 1.10 | 1.22 |
| Active fill against the hover fill | 1.03 | 1.11 |

**My view**: This is not a failure and it does not block slice 1. AC-16 asks that a chosen item differ "by text colour and weight as well as by its fill", and it does. WCAG 1.4.1 is met because colour is not the only cue: weight 500 against 400, a Regular icon against a Light one, and `aria-current="page"` for assistive technology. The icon step is 3.30, above 3 to 1, and the icon is present in both the open sidebar and the rail.

It is still weak. By the spec's own reading of 1.4.11 in `rationale.md` ("the mark that shows a control's state needs 3 to 1 against what is next to it") the dark text step of 2.25 falls short, the fill is close to invisible, and the two weight cues are small at 13 px and 16 px. One more thing follows from AC-4 as written: a hovered inactive row takes the same text and icon colour as the active row and a fill within 1.03 (light) or 1.11 (dark) of it, so while the pointer is on a row, two rows differ by weight alone.

**Suggested fix**: A spec change, not a slice 1 code change. Keep the owner's rules (no blue, no bar, no glow) and dim the inactive nav text in dark only, through a token of its own (say `--nav-foreground`: `#6b6b6b` in light as today, about `#8a8a8a` in dark). `#f2f2f2` against `#8a8a8a` is 3.08, and `#8a8a8a` is 5.55 on the dark ground and 5.04 on the hover fill, so it stays readable text. Add the pair to `lib/contrast.ts`. Raising the dark fill instead (to `#2e2e2e`, 1.41 against the ground) helps the eye but moves no measured pair past a bar. Decide it before the AC-20 dark screenshots go to the owner, so the owner approves the final dark sidebar once.

### Minor: the spec still says its calls are not owner approved, `docs/specs/0011-new-light-look/index.md:55`, `:441`, `:442`

**Problem**: `docs/scope/foundation.md:135` records "owner approved spec 0011 with its rule changes, 23 Dec 2026". The spec says the opposite in three places: line 55 ("not owner approved yet"), the unticked Follow-up at line 441 ("The owner confirms or overrules the 24 calls ... and gives the go for R1 to R8 by name"), and the heading "The calls (not owner approved)" at `rationale.md:102`. Follow-up line 442 (add the scope row) is done but unticked.

**Why it matters**: R1 to R8 rewrite lines in `CLAUDE.md`, `ARCHITECTURE.md`, ADR 0001 and `design.md`, and the spec says the owner's go covers each "by name". A later reader, or `/sync` applying R1, R2, R3 and R5, finds a spec that says the go was never given.

**Suggested fix**: Record the approval in the spec: the date, that it covers the 24 calls and R1 to R8, and any call the owner overruled. Tick lines 441 and 442 and change the heading in `rationale.md`.

### Minor: rule documents contradict the code from this merge until slice 3, `CLAUDE.md` (Conventions, "Look"), `design.md:44`, `:74`, `:85`, `:93` to `:95`, `:168`

**Problem**: After this slice the code has a `#f8f8f8` ground, a grey active nav item, 32 px controls and no `text-grid` or `rounded-sheet`. `CLAUDE.md` still says `#f4f4f4` and "a flat faint fill on the active nav item"; `design.md` still lists `text-grid`, `rounded-sheet`, 36 px controls, the blue active item and the "`--shadow-sheet` is `none` in dark" trap that no longer exists. The build plan accepts "a mix of the two looks" on screen. It puts the documents in slice 3, but it does not say the written rules may contradict the code for two PRs.

**Why it matters**: `CLAUDE.md` is loaded into every agent session and says "If they disagree, stop and ask." `design.md` says spec 0008 wins where they differ. A teammate or agent working between slices is told to use two class names that now build to nothing (the token test proves it) and to keep the nav item blue.

**Suggested fix**: The owner's go is given, so do the cheap part now: apply R6a (the opening paragraph of `design.md`, which makes spec 0011 win on the look) in this slice, and let `/sync` apply R1 and R5 when slice 1 merges, not after slice 3. If that is not wanted, say in the PR body that the rule documents lag until slice 3 and spec 0011 wins meanwhile.

### Minor: test gaps in what slice 1 added, `apps/web/e2e/shell.spec.ts:178` to `:336`, `apps/web/components/app/app-page.tsx:39`

**Problem**:
- The frame's look (`shell.spec.ts:196` to `:203`) is asserted in light only. AC-15 ("dark has the same shape as light") rests on the eye for the frame; the dark line `rgb(42, 42, 42)` and fill `rgb(25, 25, 25)` are not pinned. The nav row test does cover both themes.
- AC-4's hover state (the `--sidebar-accent` fill, `--foreground` text and icon through `group-hover`, `sidebar.tsx:92` and `:100`) has no assertion.
- `flush` (`app-page.tsx:39`) and the description beside the title (`page-header.tsx:32` to `:34`) are new branches with no user and no test. The ledger says so for the description; `flush` is not mentioned.
- The invite page and the root error page are not measured (the ledger says so), and the 24 px tiles and the collapse button size are not asserted.

**Why it matters**: These are the parts slices 2 and 3 build on. A dark only regression in the frame, or a broken `flush`, would pass this suite.

**Suggested fix**: In `/test` for this slice: run the frame `look()` once in dark; hover an inactive row and read its fill and colours; add `/invite` (the "link doesn't work" card) to the card loop. Cover `flush` and the description when slice 3 gives them a user, and say so in the ledger.

## Nits

- `apps/web/components/app/app-page.tsx:42`: the `sheets` wrapper has side and bottom padding but none on top, so on a `flush` page the first section would touch the list. No page combines the two yet.
- `apps/web/components/shell/app-shell.tsx:109`: the frame has 12 px corners and does not clip. A `flush` child with a fill (a hovered or selected last row) would paint square over the bottom corners. Check it when slice 3 turns `flush` on.
- `apps/web/lib/contrast.ts:2`, `apps/web/components/shell/shell-context.tsx:7`, `apps/web/app/globals.css:239`: comments still say "spec 0008 AC-3", "title strip" and "AC-11". In `apps/web/checks/tokens.test.ts` the describe names "(AC-2)" and "(AC-3)" are spec 0008 numbers, while spec 0011 uses AC-1 and AC-2 for the same things.
- `apps/web/components/shell/user-menu.tsx:38`: class order (`text-xs text-background font-semibold`).
- `apps/web/lib/utils.test.ts`: edited, but not in the spec's list of tests AC-18 allows to change. The edit is needed (it pinned `text-grid`); add the file to that list.
- `design-refs/new-light/orders.webp` and `order-drawer.webp`: the owner view shows carrier cost and margin ("$5.44 cost + $1.44", "$2.51 margin"). Fine as a picture of the admin view; the Phase 1 specs must keep those to `admin` and `finance` (rule 8).
- `design-refs/linear/*.webp`: screenshots of another company's site with its logo. Fine as a private study and marked "do not copy"; remove them if `design-refs/` is ever shared outside the team. `design-refs/new-light/prototype-looks.css` holds Linear's own values (weights 510 and 590); the README already calls it a sketch, and nothing imports it.
- The branch is named `local/invite-notice`, which says nothing about this work.

## Verify ledger, checked against the code

| Claim in `2026-12-23-new-light-slice-1-verify.md` | What I found |
| --- | --- |
| AC-1: every colour and shadow row pinned in both themes, sizes, the type and shape scales; removed names build to nothing; no use left | True. I compared `TOKEN_TABLE` with the spec table row by row, and the multi line shadow values match once white space is collapsed. No `text-grid`, `rounded-sheet` or `size="page"` is left in `apps/web`. No new `token-exempt` line |
| AC-2: every pair passes; the two failure cases fail | True. The pair list in `lib/contrast.ts` equals the spec list. `#6b6b6b` on `#e8e8e8` is 4.35 and white on `#3d74ff` is 4.09 |
| AC-3: the frame test | The test asserts what the ledger lists. Light only (see the test gaps finding) |
| AC-4, AC-14: the active row test, both themes | True for fill, text, weight, icon colour, height and corner. Hover and icon weight are not asserted |
| AC-5 (tokens), AC-6 | True: 32 px and 44 px are measured in two specs, `body` is 13/20 at both widths |
| AC-13: four auth pages and account security | True; invite and the root error page are honestly marked as not measured |
| AC-15, AC-16 | Not re-run. AC-15's frame in dark is by eye only |
| AC-18 | True: the diff has no file under `apps/api`, `packages/` or a migrations folder and no `package.json` change |
| `pnpm run ci` exit 0, `pnpm e2e` 78 passed | Partly re-run (see "What I ran"); the parts I ran pass |

## Interim seams the build plan accepts (not findings, listed so slice 2 picks them up)

- Floating layers that have both a border and `shadow-raised` now show two lines, because the new shadow carries its own 1 px edge in both themes: Dialog, dropdown menu, Select list, Popover, the drawer's left edge and the toast (task 9).
- The bulk bar still runs to the right window edge and over the frame's 8 px bottom gap, with the old shadow class (task 8).
- On `/design-system` the two `PageHeader` examples now sit inside padded boxes with their own line and inset, the page has no title bar, and the colour list does not show the new tokens or the new role names (task 10).
- The main button tokens exist but no rule uses them yet; the primary button is still flat (task 6).

## Strengths

- The token test is strict in the right way: it pins both themes, collapses white space so a wrapped shadow still matches, pins the type and radius scales with "and nothing else in them", and proves the two removed class names build to nothing.
- One pair list feeds both the contrast test and the live table on the showcase, and the showcase reads every token the pairs name, so the new pairs showed up there with no extra work.
- The frame is drawn once in the shell, so every page under it gets it, including the not found and error pages. Its test measures geometry (gaps, the rail, a 300 px tall window, the phone) and not class names.
- The sidebar test asserts exact grey values in both themes, which is stronger than "no blue".
- The verify ledger says what was not measured.
- AC-18 holds: behaviour, routes, guards and the API are untouched.

## Test coverage

Unit: token values, scales, class names and all contrast pairs in both themes are covered, with the two failure cases. Browser: the frame, the title bar, the active nav row in both themes, the card outside the shell and the body text size have new tests; existing role, rail, slide over and axe tests are unchanged. Not covered: the frame in dark, the nav hover state, `flush`, the description, the invite and root error cards (see the test gaps finding). The e2e suite was not re-run for this review.

## What was done (23 Dec 2026)

| Finding | Result |
| --- | --- |
| Major: the `context-dev-taste` skill | Fixed. Both skill copies are gone; the text the owner asked to save is `design-refs/context-dev-taste.md`, marked as reference, which agents do not load |
| Minor 1: the dark active nav row | Recorded in the spec's Follow-up with the suggested value. A look decision, so the owner makes it with the dark screenshots |
| Minor 2: the spec said "not owner approved" | Fixed in `index.md` and `rationale.md` |
| Minor 3: rule documents lag | R6a applied now, so `design.md` says spec 0011 wins on the look. The other rows land in slice 3 as planned; the PR body says so |
| Minor 4: test gaps | The dark frame, the nav hover and the invite card now have checks. `flush` and the title bar description get theirs with their first users (slices 2 and 3), the root error card in slice 3 |
| Nits | Comments, class order and the AC-18 test list fixed. `flush` with `sheets`, and clipping at the frame's corners: slice 3, where `flush` is first used. The reference pictures stay |
