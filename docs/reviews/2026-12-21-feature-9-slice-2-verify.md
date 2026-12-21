# Verify, feature 9 slice 2 (component set and full showcase), 2026-12-21

**Run by**: Claude Opus 5.5, against the real built app: `E2E_KEEP=1 pnpm e2e` (production builds; API :4100, web :3100, fresh database), then Playwright scripts driving Chromium by keyboard and mouse.
**Spec**: [0008](../specs/0008-design-system-app-shell/index.md), slice 2 (build plan steps 5 to 9).
**Verdict**: PASS for slice 2. Each acceptance criterion this slice covers has evidence below. The parts of AC-12 and AC-22 that need the shell are owed to slice 3 (listed at the end).

## Found and fixed during build and verify
- **Drawer focus did not return to the row.** Radix Dialog returns focus only to its own trigger, and a drawer opened from a row or a link has none, so focus fell to the page. The drawer now remembers what had focus when it opened and returns there (`onOpenAutoFocus` / `onCloseAutoFocus`). The e2e checks it after Esc.
- **A table box that scrolls sideways was not reachable by keyboard** (axe `scrollable-region-focusable`, serious, at 390 px). The box now takes focus, with a label and the focus ring, only while it overflows (a `ResizeObserver`).
- **A photo that failed before hydration showed the broken image.** Its error fired before React attached `onError`. The mount now checks `complete && naturalWidth === 0` as well.
- **Field labels drifted from their controls** in a two column grid when the neighbour had a hint (grid rows stretched). Field is now `content-start`.
- **The token checker took an order number for a colour**: `#1001` in JSX text is a valid 4 digit hex. In TS and TSX a hex now counts only inside a string or template literal (where a style value would sit); colour functions and CSS keep the whole line check. New fixtures cover both sides.

## Evidence ledger
| AC | Check | Command | Result |
| --- | --- | --- | --- |
| 1 | Every new file uses tokens only | `checks/tokens.test.ts` (one case per file) | all pass; the only exemption added is the Progress fill transform (a computed percentage) |
| 5 | `design.md` names every component, with states and rules | `checks/design-doc.test.ts`; file review | 32 of 32 names found in the component tables; the three amendments present |
| 6 | Primitives from shadcn source on Radix, restyled | file review | Select, Checkbox, Switch, Tabs, Dialog, AlertDialog, DropdownMenu, Tooltip, Popover, Progress, ToggleGroup from `radix-ui`; Command on `cmdk`; Phosphor icons only (token test `never imports Lucide`) |
| 6 | Keyboard and focus on every new control kind | live script, Tab onto each | 2 px solid `rgb(31, 94, 255)` ring on Select, Combobox, Checkbox, Switch, TimeRange, in-page tab, tab link and table row |
| 6 | Combobox, menu, tooltip and Select work from the keyboard | live script | Combobox: Enter, type "dune", Enter picks "Dune Skincare". Menu: Enter opens, Arrow moves, items Reprint, Copy, Archive (disabled), Void ([screenshot](evidence/2026-12-21-feature-9-slice-2/menu.webp)). Tooltip shows "Print packing slip" on focus. Select: Enter, ArrowDown, Enter picks UPS, then FedEx |
| 7 | Four states, Retry | e2e `shows loading, empty, and error with a Retry` | skeleton rows with `aria-busy`, "No orders match" with no pager, the error alert with its message, Retry loads the rows |
| 7 | Previous and Next only, money right aligned and tabular | e2e `pages with Previous and Next only` | buttons read exactly Previous and Next with no digits; Next twice then disabled; Previous back; Total cell `tabular-nums`, `text-align: right` |
| 7 | Selection by id across pages, the cap, the header checkbox, the bulk bar | e2e `keeps picks by id across pages` and `the header checkbox clears a fully picked page` | 2 picks on page 1 and 3 by the header on page 2 make 5 (cap); header goes mixed; the 4th row on page 2 is disabled and described by "You can select up to 5 orders at a time."; picks survive Previous; a fully picked page's header clears only that page (1 pick from another view kept); Clear empties and hides the bar |
| 7 | The bulk bar never covers the focused row | e2e, 600 px tall window, ten Tab stops (five rows), later measured for all eight rows and the pager | every focused element ends above the bar's top edge (`html[data-bulk-bar]` adds scroll padding and the bar's height) |
| 8 | URL state, Back, Esc, close button, focus | e2e `opens from a row into the URL` | Enter on a row opens "Order #1023" with `?order=o-1023`; Tab stays inside; Esc closes, clears the param, focus back on the row; Back closes; the Close button closes |
| 8 | Link, error with Retry, not available | e2e `a link opens it` | `/design-system?order=o-1013` opens straight away, fails once with Retry, then loads; `o-1009` shows "Not available" |
| 8 | Look in dark | live script | [screenshot](evidence/2026-12-21-feature-9-slice-2/drawer-dark.webp) |
| 9 | Primary in the bar, the rest one level down, count, Clear all, the time range | e2e `More filters counts its active filters` | Status filter narrows to 2 shipped rows; Carrier is not in the bar; More filters (a popover) holds Carrier and Notes; two changes read "More filters, 2 active"; Clear all resets Status and the rows and disappears; the range offers Today, Week, Month, Quarter, Lifetime |
| 10 | Confirm in a dialog, named action, first focus on Cancel | e2e `says what happens, names the action` | alertdialog "Void this label?" with a one sentence description; Cancel focused; the action button reads "Void label" in danger; a failure stays in the dialog as an alert |
| 11 | No target under 24 px; 36 px default; 44 px touch and under 768 px; scan 48 px | e2e `sizes (AC-11)` and the scan input test | no target under 24 by 24 on the showcase (a checkbox is a 24 px target round a 16 px box); Select, Combobox and range 36 px; touch density 44 px; at 390 px wide Select and Button 44 px; scan field 48 px |
| 12 | Axe, WCAG 2.2 A and AA, no serious or critical issue | e2e `a11y.spec.ts`: sign in, Overview and the showcase; light and dark; 1280 and 390 px | 8 of 8 pass after the scroll region fix |
| 20 | Every component in every state, both themes, made up data | live script, full page screenshots | [light](evidence/2026-12-21-feature-9-slice-2/showcase-light.webp), [dark](evidence/2026-12-21-feature-9-slice-2/showcase-dark.webp): choices (default, placeholder, invalid, disabled, long text), tabs, tags and all ten status pills plus failures, menus, progress 0/40/100, skeleton, money, weight, photos (with, without, failed), empty, error, three confirm dialogs, scan input, and the made up Orders screen |
| 24 | Formatters | `lib/format.test.ts` | `123456` → `$1,234.56`, `-500` → `-$5.00`; `20` → `1 lb 4 oz`, `12` → `12 oz`, `16` → `1 lb`, `0` → `0 oz`; dates in `America/New_York`, `America/Los_Angeles` and UTC give different days for the same instant |
| 25 | One status table, every database status | `lib/status.test.ts` | keys equal `ORDER_STATUSES` from `@pns/db`; every label non empty, every tone one of five; no order status uses red |

## Checks run
- `pnpm run ci`: green (web: 261 tests; api 124; db 67; worker 23; domain 20; shared 10; email 5).
- `pnpm e2e`: 31 of 31 (6 auth, 8 axe, 13 component, 4 showcase).

## Owed to slice 3 (not failures of slice 2)
- AC-12: the shell's skip link and the axe rerun on Overview once the shell exists.
- AC-22: `/design-system` at 390 px still scrolls sideways (602 of 390) because of the old 200 px nav column; the slice 3 shell replaces it. From 768 px up nothing scrolls sideways (768 of 768). The table itself scrolls inside its own box at 390 px (788 inside 320).
- PageHeader's menu button slot is in place; the shell fills it.

## For /check review
- `useDrawerParam`: opening pushes a history entry, closing goes back over it, or replaces when the drawer came from a link; moving between rows while open replaces.
- `DataTable` maps our simple column type onto TanStack `display` columns; selection lives outside TanStack in `lib/selection.ts` (pure, tested).
- The checker change (hex only inside literals in TS and TSX).
