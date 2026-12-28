# Verify: stock reservations slice 3, the numbers on screen (spec 0021)

**Date**: 2026-12-28 · **Branch**: `phase-1/0021-stock-numbers-3` · **Verdict**: PASS for what this slice owns

Checked by the builder against the running app (built web and API with the worker inside it, a fresh database, Postgres 16, Windows 11) and by tests. All people and shops are made up. Slices 1 and 2 have their own ledger: [2026-12-28](2026-12-28-stock-reservation-12-verify.md).

Test files: **S-API** `apps/api/src/stock/stock.e2e.test.ts`, **O-API** `apps/api/src/orders/order-detail.e2e.test.ts`, **WEB** `apps/web/lib/*.test.ts` and `apps/web/components/app/*.test.tsx`, **R-E2E** `apps/web/e2e/stock-reservation.spec.ts`, **M-E2E** `manual-order.spec.ts`, **C-E2E** `order-complete.spec.ts`, **S-E2E** `stock.spec.ts`.

| AC | Evidence |
| --- | --- |
| AC-21 | S-API: 15 sellable, 4 in quarantine, two reservations of 3 and 2 and safety stock 2 read as on hand 19, reserved 5, available 8, equal to `availableUnits`, on the list and on the one product; a correction answers with the numbers after it; safety stock above the shelf gives 0 and not less |
| AC-22 | O-API: one product on two lines reads `{2, 3, 5}` and `{1, 3, 5}` (reserved, needed, available); a short order `{0, 8, 5}`; no product and shipping only are null; the answer of a product match (spec 0019) carries it |
| AC-23 | R-E2E: the row reads 5, 3 and 2, one not counted reads "Not counted", 0 and 0; the drawer's numbers and its line; the warning at 6 to 2, and none without a quantity. On a phone "2 on hand · 2 available". WEB: "Held back" only above zero, `reservedWarning` for every edge |
| AC-24 | WEB: `lineStockText` for each status and number. R-E2E: "Reserved", "Needs 3, 2 available"; a drawer opened on an order that awaits its answer shows it by itself, with no toast |
| AC-25 | WEB: `stock-answer.test.ts`: every 2 seconds, 15 reads at most, one watcher per order, a failed read goes on, an older read never replaces a newer order (also one that comes during the write), about 30 seconds at most on a connection that stalls, an early end on `401`, `403` and `404`; a toast that was closed stays closed, and one of a person who signed out goes away; the texts of both toasts. R-E2E and M-E2E: one toast from "Checking stock." to "is ready to ship." or "Not enough stock.", and the list changes without a reload. C-E2E: the same after "Address saved." |
| AC-26 | S-API and O-API: each of the six roles reads the numbers in its scope; another client's and another org's record is the same `404`. No route and no permission added; the policy table is untouched |
| AC-27 | R-E2E: the whole walk, with axe on the list, the stock drawer, the correction form and the order drawer, and on a phone in both themes |
| AC-28 | M-E2E and C-E2E wait for the answer in the toast; `orders.test.ts` has the new text. `createTestOrder` was done in slice 1 |

## Results

On Windows 11 with PostgreSQL 16 and Node 24. The database tests ran (none skipped).

- Typecheck, lint, format check, knip and the build: pass.
- Web unit tests: 36 files, 766 passed (after the review).
- API, `src/stock` and `src/orders` without the performance file: 7 files, 179 passed.
- `stock-reservation.spec.ts` 15 passed, `stock.spec.ts` 56 passed, `order-drawer.spec.ts` 34 passed, each with the sign in setup. `manual-order.spec.ts` and `order-complete.spec.ts` passed in one run of several files. After the review `stock-reservation.spec.ts`, `manual-order.spec.ts` and `order-complete.spec.ts` ran again with the sign in setup: 75 passed.

Two tests fail on this machine. Neither test was changed, and both pass in CI on the draft PR (Linux):

- `order-drawer.spec.ts` "pictures of every state, with axe › staff" (sideways overflow, expected 0, received 93), only when it runs after `manual-order.spec.ts` and `order-complete.spec.ts`. It fails on main on Windows too, with the same 93 in the same order of files.
- `orders-queue.perf.test.ts` (spec 0020) "AC-21: supervisor of 20 clients", target 2,000 ms. "search word of 1 in 7" is slow on main too: about 2,640 ms on main, 2,630 ms on this branch. In an earlier run on this branch it took 3,088 ms, and "skuId" 2,190 ms, with 79,150 orders read; the later run read 51,950 and took 1,232 ms, as main does (1,300 ms). The test's seed numbers products without an order, so its product has more orders in some runs. The Orders list uses nothing this slice changed.

## Differs from the spec

- File list only: the saves of spec 0019's two forms live in `useOrderEdit().save` (`apps/web/lib/order-edit-state.ts`), so the watcher starts there and the form components are not edited (allowed by the main session). The behaviour is that of AC-25.
- On a phone the product's code stays, on a line of its own under "2 on hand · 2 available": it has no column there.
- In AC-27 the removal of 4 leaves 2 on the shelf, and the older order needs 3. So both orders go back to Awaiting stock, the newest first (AC-15). The test checks both, and the warning reads "6 are reserved for orders."
- With one unit the warning says "1 is reserved for orders."
- A read that answers `401`, `403` or `404` ends the watcher early, with the "taking longer than usual" text when a save started it.
- The toast of a save asked again ("This order was already saved as ...") stays as it is; the watcher then only reads the lists again.
- The toast stays while the stock is checked. A deadline by the clock ends it: 30 seconds, and one more so that the 15th read can be answered.
- A save that joins a running watcher gets the full time again, but the watcher never makes more than 15 reads. So a save that joins late may hear "taking longer than usual" sooner than after 30 seconds.

## Review

The review of the draft PR (Fable) approved with nits. Fixed: a read that could put an older order over a newer one, a toast that came back after "View" or a swipe, the deadline by the clock, the cap of 15 reads, the toast that stayed after a sign out, and the files that imported each other (`awaitsStockAnswer` now lives in `order-detail.ts`, and `stock-answer.ts` still exports it). Known, with no change to the code:

- The correction warning compares with everything on hand, so it says nothing when the units left are in quarantine and can't fill the orders.
- The Stock tab's `reserved` and the one the reservation uses are two definitions. They agree while there is one warehouse.
- The new fields of the answers are required, so a page that is newer than the API fails to read them for the length of a deploy.
