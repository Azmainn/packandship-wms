# Verify: New light look, slice 1 (spec 0011)

**Date**: 2026-12-23. **Verdict**: PASS for the slice 1 criteria. Slices 2 and 3 are not built yet, so main shows a mix of the two looks until they land (accepted in the spec's build plan).

**How**: the built app (web and API) on a throwaway database, driven by Playwright in Chromium; screens looked at by eye in light and dark at 1280 and 390 px against `design-refs/new-light/overview.webp`. Made up data only.

| AC | Evidence | Result |
| --- | --- | --- |
| AC-1 | `checks/tokens.test.ts` pins every colour and shadow row in both themes, every size, and the whole type and shape scale; `text-grid` and `rounded-sheet` build to nothing; no use left in `app`, `components`, `lib`, `e2e` | PASS |
| AC-2 | every listed pair passes in both themes; `--nav-active` at `#e8e8e8` and `--primary-top` at `#3d74ff` fail | PASS |
| AC-3 | `e2e/shell.spec.ts`, "the page sits in one frame": 8 px gaps, flush to the open sidebar and the rail, 12 px corners, 1 px line, no shadow, grows with a long page, 52 px title bar, 14/20/600 title, no edge at 390 px. The description has no user yet in Phase 0, so it was read in code only | PASS |
| AC-4, AC-14 (sidebar and link) | `e2e/shell.spec.ts`, "the active nav row is grey": fill, text, weight, icon, height, corner in both themes, 44 px in the phone menu; the six role tests pass unchanged. Active tab: slice 2 | PASS |
| AC-5 (tokens) | 32 px controls and 44 px under touch measured on the showcase; the full size test is slice 2 | PASS |
| AC-6 | body is 13/20 at 1280 and 390 px; the type scale has six names. The 16 px coarse pointer rule is unchanged code; its test is slice 2 | PASS |
| AC-13 | `e2e/shell.spec.ts`, "outside the shell a page is one framed card": sign in, code, forgot, reset (420 px) and account security (880 px). Invite and the root error page use the same Sheet and were not measured | PASS |
| AC-15 | dark shows the same frame, sidebar and sizes; reload with no flash (existing test) | PASS |
| AC-16 | axe on sign in, Overview, the showcase, the drawer and open overlays, both themes and widths: nothing serious or critical | PASS |
| AC-18 | no file under `apps/api`, `packages/` or a migrations folder, no `package.json` change | PASS |

**Suites**: `pnpm run ci` exit 0. `pnpm e2e` 78 passed. No page scrolls sideways at 390 px (eight pages checked).

**Seen, left for later slices**: on a phone the clients and people tables still wrap onto two lines (AC-9, slice 2 and 3); outline buttons and tabs still have the old edges (slice 2); `design.md` still describes the old look (slice 3).
