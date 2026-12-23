# Verify: New light look, slice 2 (spec 0011)

**Date**: 2026-12-23. **Verdict**: PASS for the slice 2 criteria.

**How**: the built app on a throwaway database, driven by Playwright in Chromium, reading computed styles and boxes on `/design-system` in both themes; screens looked at by eye in light, dark and at 390 px against `design-refs/new-light/` (`orders`, `order-drawer`, `main-button`). Made up data only. The checks live in `apps/web/e2e/new-light.spec.ts`.

| AC | Evidence | Result |
| --- | --- | --- |
| AC-5 | 32, 28 and 44 px measured at 1280 px, at 390 px, in a touch area and on a coarse pointer in a wide window; scan field 48 px; no target under 24 px | PASS |
| AC-6 | fields hold 16 px text on a coarse pointer (Input, Select and Combobox triggers; the last two were 14 px before) | PASS |
| AC-7 | secondary button, both tab kinds, tag, time range and the checked theme pill read in both themes | PASS |
| AC-8 | every field kind has the field edge, inside and outside a FilterBar, in both themes; the toolbar fill turns to the card fill in use; every filter has a visible label | PASS |
| AC-9 | every body row 44 px and the header 32 px at both widths, long text included. The edge to edge pages are slice 3 | PASS |
| AC-10 | the drawer is 8 px from three edges, 480 and 640 px wide, fills a phone; the existing drawer tests pass | PASS |
| AC-11 | menu, popover, Select list, dialog, drawer and toast: one shadow, no border, 8 or 12 px corners, both themes | PASS |
| AC-12 | 56 px, in line with the frame at 1280 px, full width at 390 px, never over the focused row | PASS |
| AC-14 | active tab reads grey in both themes (nav row and link: slice 1) | PASS |
| AC-16 | axe on the showcase, Overview, sign in and the open layers: nothing serious or critical | PASS |
| AC-17 | the showcase is on `AppPage`; a unit test fails if a token of `globals.css` is missing from it; the live contrast table has no failing pair | PASS |
| AC-18 | no file under `apps/api`, `packages/` or migrations, no dependency change, no component added to or taken from the set | PASS |
| AC-21 | shade, shadow, 1 px sink, hover, 3 px ring, flat when disabled or loading, in both themes; no move under reduced motion; no other element on the page has a gradient | PASS |

**Suites**: `pnpm run ci` exit 0. `pnpm e2e` 100 passed (93 before the review fixes).

**Found and fixed while verifying**
- On a phone the bulk bar's actions wrapped to a second line and stuck out of the 56 px bar. It now keeps one line and scrolls sideways.
- On a phone the time range wrapped inside its pill. Same fix.

- (From the review) In "Blocked invites" Resend and Revoke were off screen at 1280 px. The page work planned for slice 3 fixes it, so it moved into this slice: the lists run edge to edge, one line per row, buttons in view (`e2e/new-light.spec.ts`, `e2e/blocked-invites.spec.ts`).
- "New client" was flat while the other main buttons had the shade: a dialog's trigger replaced the `data-slot` the CSS looks for. The Button now sets it last; a test covers it.

**Not looked at in the first pass**: the existing pages that use the restyled parts. Since then Store management with its drawer, Users, Invites, Settings, Overview and not found were looked at in both themes and at 390 px.

**Two places where the spec's text pulls two ways, and what was built**
- Component table: tabs are weight 500. AC-16: a chosen item differs by weight too. Built: the active tab is 500, the others 400.
- Component table: a Select or Combobox with nothing chosen shows its text in `--subtle`. That is 3.45 to 1 for real text and the axe scan would refuse it, so it stays `--muted-foreground` as today. An Input's own placeholder is `--subtle`.
