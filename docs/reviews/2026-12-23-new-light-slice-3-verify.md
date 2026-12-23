# Verify: New light look, slice 3 (spec 0011)

**Date**: 2026-12-23, on top of slice 2 with its review fixes. **Verdict**: PASS. The owner approved the look from the pictures on 23 Dec 2026, with dimmer inactive menu text in dark (build amendment 9); the pictures were taken again after it.

**How**: the built app on a throwaway database, driven by Playwright in Chromium; made up data only. `apps/web/e2e/look.spec.ts` takes the pictures (set `E2E_SCREENSHOT_DIR` to keep them). 34 are saved in [`evidence/2026-12-23-new-light/`](evidence/2026-12-23-new-light/): the 30 the spec asks for and the Invites tab.

| AC | Evidence | Result |
| --- | --- | --- |
| AC-3 | Overview, Store management and its drawer, Users, Invites, Settings, a screen not built yet, not found and `/design-system`: each opens at 1280 and 390 px in both themes with no sideways scroll (`e2e/look.spec.ts`). The app error page was not pictured; it uses the same `AppPage` | PASS |
| AC-9 | the lists edge to edge with 44 px rows (`e2e/new-light.spec.ts`, landed with slice 2) | PASS |
| AC-15 | the dark pictures have the same shape as the light ones | PASS |
| AC-16 | the whole axe scan: nothing serious or critical | PASS |
| AC-18 | no file under `apps/api`, `packages/` or migrations, no dependency change, behaviour suites pass. One exception, recorded as build amendment 5: `PersonCell` joined the component set and Blocked invites gained the column "Last try" | PASS with the exception |
| AC-19 | R1 to R8 read as their New lines; each was applied by copying it from the spec (R6a already in slice 1). The independent review compared every row and found no other line changed. The design doc test passes with its new names | PASS |
| AC-20 | pictures saved, compared below | PASS, approved by the owner on 23 Dec 2026 |

**Suites**: `pnpm run ci` exit 0. `pnpm e2e` 107 passed.

**Compared by eye with `design-refs/new-light/`**: the frame and corners, the title bar inside it, the dim sidebar with a grey active row, control and text size, hairline buttons, pill tabs, one line 44 px rows, outlined tags with a dot, the floating drawer and the main button in its three states match. Differences:
- Expected by the spec: fields keep a thin grey outline, inactive tabs are grey text, the main button has no text shadow, and the Phase 1 parts are not there, so most real screens are still nearly empty.
- On a phone the reference shows two line rows; the build shows one line rows (AC-9), so the Users list shows the person first and the rest after a sideways scroll.

**Fixed after the review**: the link underline is now the softer grey the spec asks for (it was the text colour).
