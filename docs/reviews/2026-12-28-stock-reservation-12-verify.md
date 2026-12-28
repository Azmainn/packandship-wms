# Verify: stock reservation and Awaiting stock, slices 1 and 2 (spec 0021)

**Date**: 2026-12-28 · **Branch**: `phase-1/0021-reservations` · **Verdict**: PASS for what these slices own so far; the full suites run on GitHub

Checked by the builder with tests on a real PostgreSQL 16, as the app's own login under real scopes, and in a real browser against the built web app and API. All people and shops are made up. Not part of this change: slice 3, the numbers and words on screen (AC-21 to AC-25, AC-27, and the API part of AC-26). AC-1 merged earlier.

Test files, named by their short names below: **D** `packages/domain/src/stock/reservation.test.ts`, **R** `packages/db/src/stock/reservations.test.ts`, **O** `packages/db/src/orders/orders.test.ts`, **CAT** the catalog tests `schema.test.ts`, `rls.test.ts` and `auth-schema.test.ts` in `packages/db/src`, **S** `apps/worker/src/stock-settle.test.ts`, **SW** `stock-sweep.test.ts`, **C** `stock-check.test.ts`, **M-E2E** `apps/web/e2e/manual-order.spec.ts`, **C-E2E** `order-complete.spec.ts`.

| AC | Evidence |
| --- | --- |
| AC-2 | Migration 0016, one file: table, policies, grants, guard, two functions. CAT: the grants, column by column, and who may run each function |
| AC-3 | R, as `pns_app`: `DELETE`, `TRUNCATE` and an update of another column are denied; a release is final; a second active row, a line of another order, a product of another client, a quantity of 0 and a release without a reason are each refused; `PS002` above the shelf less the safety stock; `PS003` for another product, quantity or warehouse. A row that keeps the rules is taken, so each refusal is about its rule |
| AC-4 | R: a search of `apps` and `packages` finds one writer, `packages/db/src/stock/reservations.ts`, and proves its pattern sees four ways to write |
| AC-5 | R: one row per line, `READY_TO_SHIP`, `reserved`, one order event, the stock ledger and the audit log unchanged. S: the same from the outbox through the real relay and queue |
| AC-6 | D and R: one missing product holds back the whole order and the next order gets the other product; 8 wanted and 5 there; one product on two lines is added up |
| AC-7 | D: `availableUnits`. R: safety stock and quarantined stock are never taken |
| AC-8 | See "Races" |
| AC-9 | R: shipping only, unpaid, address gap, unknown product, inactive client, on hold without stock |
| AC-10 | S: one event 5 times, one set of rows and one order event. R: an ask of a Ready or a still short order writes nothing |
| AC-11 | R: every row released once, one event per product; an order without rows writes nothing. S: 5 deliveries; the freed units go to the next waiting order |
| AC-12 | R: hold and release keep the same rows and ask nothing. R and S: an order held without stock gets none until its release asks |
| AC-13 | R: a Ready order that loses its product frees the units for another order; one that still wants stock gets rows for its new lines or the answer short; one that falls back for its payment keeps its rows. O: the new event |
| AC-14 | S: 5 units for 8, 3 and 3; 250 orders and 250 units; a paused client; safety stock lowered; a change of another field does nothing. R: oldest first, page by page |
| AC-15 | S: when the newest order is locked, no older one gives back in its place. 6 on hand, 3 and 3 promised, 2 damaged: the newer order waits again, 1 unit is free; on hold stays on hold. R: a raised safety stock takes nothing back |
| AC-16 | R: an order with a line without a product is answered short; `reserved` without rows, and rows for another quantity, both repaired |
| AC-17 | S: one failing order among five in each job; a locked order fails after 3 seconds and blocks nothing; the dead letter names its queue |
| AC-18 | SW: see "Lost messages"; the app login can't run the function; the limit per run; more orders than one page |
| AC-19 | C: each of the three kinds made as the migrator, and the report holds counts only. `expectReservationsMatch` and `expectLedgerMatches` run after the tests of R, S and SW |
| AC-20 | S and SW: queue settings and schedules, the whole way from the outbox, no private value in a log line or a report. No audit action added |
| AC-26, database part | R: a client scope reads, settles, releases and inserts only its own; another client's and another org's order is "not found"; an empty scope sees nothing. S: an event of one org or client reaches nothing of another. A warehouse user's scope is the list of clients of that person's warehouses, so the same list of client ids carries it; there is no separate warehouse test |
| AC-28 | R: a Ready test order has real units and rows; the error names `ensureTestStockLocation`. M-E2E and C-E2E wait for the stock answer; the API tests give their warehouse a stock location. One test of M-E2E, "a cancelled order gives no reason to wait", got a longer product name, because its line wrapped or not by the status text beside it |

## Races (AC-8)

On separate connections, committed for real, in R:

- Two orders for the last unit, settled at the same moment, 50 times: always one Ready and one Awaiting stock, never `PS002`, never a deadlock.
- Two orders with the same two products in opposite line order, 50 times: never a deadlock.
- The wait itself is seen: with the first transaction open, the second stands in PostgreSQL's lock wait, and answers only after the commit.
- One order settled 8 times at once is reserved once.
- An order told "short" while another gives units back is seen by the job that hands them on. That is why a release locks the products too.

## Lost messages, and two versions side by side

- Events marked sent with no job (the first deploy, or an old version of the relay that does not know the new queues): one sweep answers the orders, oldest first (SW).
- A lost cancel, a wrong answer and a lost arrival are healed by the nightly sweep (SW).
- One order that fails in a sweep is logged and left for the next run; the rest go on (SW).
- An old version never writes a reservation, and an event type it does not know stays unsent until a new version reads it (an existing relay test).

## Results on this branch

Run on the builder's machine; none was skipped.

| What | Result |
| --- | --- |
| Domain, stock | 32 passed |
| `packages/db`: stock, orders and the catalog tests | 288 passed |
| `packages/shared`, all | 19 passed |
| `apps/worker`, all | 93 passed |
| `apps/api`: orders (list, queue, drawer, completing) and stock | 168 passed, twice in a row |
| Browser: `manual-order.spec.ts` again at bd1fea4 (run by the coordinator) | 53 passed |
| Browser: manual order, completing an order, orders queue | 80 passed |
| Typecheck, lint, format check, knip, migration check | clean |

After the review's fixes, on `main` at b381989:

| What | Result |
| --- | --- |
| `packages/db`: stock and orders, file by file | 234 passed. "Two orders for the last unit, 50 times" first timed out while the Mac slept, then passed on its own |
| `apps/worker`, all | 93 of 94 passed. "From the outbox to the orders" timed out in each of its runs. The Mac slept in the middle of them (lid closed, on battery; its power log has the times). GitHub's run of all tests at fe016eb, with the fixes in, passed: all 8 checks |
| `apps/api`: order list, order drawer and stock | 142 passed, after one test was corrected: its count of history rows caught the worker's answer to an earlier test's order. It now waits until no order awaits its answer, and also compares its own order row by row |
| Typecheck, lint, format check, knip | clean |

Not run here: the whole of `pnpm run ci` and `pnpm e2e`. GitHub runs them on the pull request, and the result belongs there.

## Worth knowing

- `stock.settle-sku` works off waiting jobs back to back, one at a time, and looks once a second when none waits (Ayaz, 28 Dec 2026; the spec first had one job a second, which made the jobs behind a count of 200 lines wait over 3 minutes). S reads when each waiting job started: without the setting a second lies between every two.
- `stock.settle-order` takes up to 20 orders at a time. When one fails, all of its batch is delivered again, as AC-17 says; those already done write nothing the second time.
- Until slice 3, no screen shows what is reserved: an order only moves to Ready to ship or Awaiting stock.
