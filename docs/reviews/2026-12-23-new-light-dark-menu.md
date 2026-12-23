# Review, local/nl-dark-nav (New light, dark menu text, spec 0011 build amendment 9), 2026-12-23

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6: the commit carries `Co-Authored-By: Claude Opus 5.6`)
**Scope**: 10 files, 1 commit (`487b262`), `local/nl-dark-nav` against `origin/main` (`5f7d27a`); 23 lines added, 12 removed
**Verdict**: Approve with nits

## Summary

Inactive sidebar text gets its own token, `--nav-foreground`: `#6b6b6b` in light (the value it had through `--muted-foreground`, so light does not change) and `#8a8a8a` in dark (was `#a3a3a3`). The code, the token test, the contrast list, the spec's token table and contrast list, `design.md`'s table and the showcase all say the same thing, and the three numbers in amendment 9 are right. Nothing outside the look changed: no file under `apps/api`, `packages/` or migrations, no dependency, no behaviour. No blocker and no major. Three minors, all about the written record: two lines of the spec still give the old number, the ledger speaks of pictures and a browser run this commit does not hold yet, and the repo cannot show that the owner's approval covered this change.

## What I ran

| Check | Result |
| --- | --- |
| `npx vitest run checks lib components` in `apps/web` | 21 files, 454 tests, all pass |
| Contrast by hand (WCAG 2.2 formula, my own script, not `lib/contrast.ts`) | see below |
| The built CSS in `apps/web/.next` (built after the change) | holds `.text-nav-foreground{color:var(--nav-foreground)}`, `.bg-nav-foreground`, and the token as `#6b6b6b` and `#8a8a8a` |
| `git diff --check` | clean |
| `pnpm e2e` | not run (I was asked not to) |

| Pair | Light | Dark | Bar |
| --- | --- | --- | --- |
| Active text against inactive text (`--foreground`, `--nav-foreground`) | 3.54 | 3.08 (was 2.25) | 3 |
| `--nav-foreground` on `--background` (same value as `--sidebar`) | 5.02 | 5.55 | 4.5 |
| `--nav-foreground` on `--sidebar-accent` | 4.68 | 5.04 | 4.5 |

The amendment's "3.08", "2.25" and "5.55" are all correct. The dark step has little room: `#8c8c8c` gives 3.004 and `#8d8d8d` fails, so the value is pinned for a reason. The slide over menu is drawn on `bg-sidebar` too, so the same pairs cover it. In the rail the label is hidden, so no text pair applies there.

## Minor

### Minor: two lines of the spec still give the old dark number, `docs/specs/0011-new-light-look/index.md:423`, `docs/specs/0011-new-light-look/rationale.md:189`

**Problem**: Consequences still reads "in dark by only 2.25 to 1 ... A reviewer may ask for a stronger mark in dark", and `rationale.md` lists active against inactive nav text under "Not pairs in the test" with `#a3a3a3` and 2.25. AC-4, the token table, the pair list and amendment 9 were edited in place, so a reader of the spec now finds two numbers for the same thing, and a pair called "not in the test" that is in it.
**Why it matters**: The task was that the spec, `design.md`, the CSS, the list and the tests agree. These two lines are the only place they do not.
**Suggested fix**: Add a short pointer to each line ("3.08 since build amendment 9, and now a pair in the test"), or rewrite the two sentences.

### Minor: the ledger is ahead of the commit, `docs/reviews/2026-12-23-new-light-slice-3-verify.md:3`, `:17`

**Problem**: The ledger now says "the pictures were taken again after it". At this commit the 34 pictures in `docs/reviews/evidence/2026-12-23-new-light/` are still the ones from slice 3 (last touched by `5f7d27a`), so the dark ones show the old `#a3a3a3` menu. The line "`pnpm e2e` 107 passed" is also from before this change, and the one browser assertion that changed (`apps/web/e2e/shell.spec.ts:275`) has not been run by me.
**Why it matters**: The ledger is the proof the owner's approval rests on. As written it claims evidence the branch does not hold.
**Note**: while I worked, nine pictures in that folder changed in the working tree, uncommitted (seven dark, and both light design system pages, which gained the new swatch). I was asked to leave them out, so I have not judged them; they are the right set to commit.
**Suggested fix**: Land the retaken pictures in this same PR, and run `pnpm e2e` on this commit (the shell, design system and axe specs at least) before merge. The value follows from the built CSS, so I expect it to pass; it still needs the run.

### Minor: the repo cannot show that the owner's approval covered this change, `docs/specs/0011-new-light-look/index.md:452`, `:458`, `docs/reviews/2026-12-23-new-light-slice-3-verify.md:3`, `:15`

**Problem**: Three places record "the owner approved the look, this change included". The spec's follow-up left this exact call to the owner, "with the AC-20 dark screenshots". The only owner words passed to me are "Approve the look", which do not mention the dark menu, and the dark pictures in the repo at this commit show the old grey. I cannot tell whether the owner asked for the dimmer text, agreed to it, or approved the pictures as they stood. I am not saying the record is wrong; I am saying nothing here proves it.
**Why it matters**: Spec decisions are the one thing that waits for the owner, and a recorded owner decision should be one the owner made.
**Suggested fix**: If the owner chose or agreed to the dimmer text, nothing to do. If the approval was of the pictures as they were, word the record that way (approved on 23 Dec 2026; amendment 9 then applied on the slice 1 reviewer's recommendation), and name the change, with the retaken dark picture, in the report so the owner can overrule it.

## Nits

- `design.md:77`: the Contrast paragraph does not name the two new pairs (menu text on the ground; the active row against the others). `design.md:184` describes the active row only, never the inactive one.
- `apps/web/checks/tokens.test.ts:146`: `text-nav-foreground` is not in the list of classes the compiler must produce. The build has it and the browser test reads the colour, so this is belt and braces.
- `apps/web/components/shell/client-switcher.tsx:56`, `user-menu.tsx:50`: in dark the second lines here stay `#a3a3a3`, now a little brighter than the menu rows above and below them (`#8a8a8a`). A matter for the owner's eye in the retaken pictures, not a defect.

## Strengths

- The change is the smallest that does the job: one token, one class swap, and every pinned copy of the value moved with it (token test, pair list, showcase swatch, browser test, spec, `design.md`).
- The active against inactive step is now a tested pair in both themes, so the weak spot the slice 1 review found cannot come back unnoticed.
- Light is truly unchanged: the same `#6b6b6b`, and the light assertion in `shell.spec.ts` was not touched.

## Test coverage

Covered: the token's two values (`tokens.test.ts:90`), its three pairs in both themes (`lib/contrast.ts:41`, `:47`), its swatch on the showcase (the "shows every token" test), and the computed colour of an inactive row in both themes (`shell.spec.ts:268`, `:275`). The unit checks pass; the browser run on this commit is still owed (second minor). No rule in `CLAUDE.md`'s "must never be broken" list is touched.

## What was done (23 Dec 2026)

- Minor 1: both lines point to build amendment 9.
- Minor 2: the retaken dark pictures are committed, and `pnpm e2e` ran on this change: 107 passed.
- Minor 3: the spec now records exactly what the owner was told and what they answered.
- Nits: `design.md` names the new pairs and the class is in the compiler test. The client switcher and user menu keep their grey: they are not nav rows.
