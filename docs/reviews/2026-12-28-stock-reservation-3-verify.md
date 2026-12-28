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
| AC-25 | WEB: `stock-answer.test.ts`: every 2 seconds, 15 reads at most, one watcher per order, a failed read goes on, an older read never replaces a newer order, nothing after sign out; the texts of both toasts. R-E2E and M-E2E: one toast from "Checking stock." to "is ready to ship." or "Not enough stock.", and the list changes without a reload. C-E2E: the same after "Address saved." |
| AC-26 | S-API and O-API: each of the six roles reads the numbers in its scope; another client's and another org's record is the same `404`. No route and no permission added; the policy table is untouched |
| AC-27 | R-E2E: the whole walk, with axe on the list, the stock drawer, the correction form and the order drawer, and on a phone in both themes |
| AC-28 | M-E2E and C-E2E wait for the answer in the toast; `orders.test.ts` has the new text. `createTestOrder` was done in slice 1 |

## Results

RESULTS

## Differs from the spec

- File list only: the saves of spec 0019's two forms live in `useOrderEdit().save` (`apps/web/lib/order-edit-state.ts`), so the watcher starts there and the form components are not edited (allowed by the main session). The behaviour is that of AC-25.
- On a phone the product's code stays, on a line of its own under "2 on hand · 2 available": it has no column there.
- In AC-27 the removal of 4 leaves 2 on the shelf, and the older order needs 3. So both orders go back to Awaiting stock, the newest first (AC-15). The test checks both, and the warning reads "6 are reserved for orders."
- With one unit the warning says "1 is reserved for orders."
- A read that answers `401`, `403` or `404` ends the watcher early, with the "taking longer than usual" text when a save started it.
- The toast of a save asked again ("This order was already saved as ...") stays as it is; the watcher then only reads the lists again.
