# Review, phase-1/0021-reservations, 2026-12-28

**Reviewed by**: claude-fable-5-2, fresh context, no build conversation (author on Claude Opus 5.6, per the commit trailers)
**Scope**: 39 files, branch vs `origin/main` (merge base 792771a), read at 6ad9b2d, which holds the `burstWhenBatchFull` commit for `stock.settle-sku`; bd1fea4 (one browser test) landed while I read and is covered in M4. Spec 0021, slices 1 and 2.
**Verdict**: Approve with nits

## Summary

The branch adds the `reservations` table with its guard and two cross org functions (migration 0015), the one writer `settleOrderStock` / `takeBackOrderStock`, two settle queues, two sweeps and the extended nightly check. I found no blocker and no major: I could not construct a path that promises a unit twice, leaks a reservation without a healer, deadlocks, crosses a client or an org, or leaves an order waiting beside free stock without a later event or sweep picking it up. What is left is five minors (one fairness defect in the take back loop under a transient failure, one repair gap, two test robustness points, one browser test fixed after the verify note and not recorded there) and some nits.

What I ran: `node scripts/check-migrations.mjs 792771a` (ok). Nothing else: no finding below needed a test run to settle it, and the machine is shared. The verify note's test counts are the author's and were not repeated by me.

## Minor

### M1. A take back that fails moves on to an older order, `apps/worker/src/stock-settle.ts:144-164`
**Problem**: In the take back loop a failed attempt (for example `55P03`, the newest holder locked for more than 3 seconds) is added to `tried` and the loop continues with the next newest holder. With 6 on hand, orders A (older) and B (newer) holding 3 each, and 2 units removed: if B is locked at that moment, the job takes all stock from A, the reservations then fit the shelf, and the retry finds nothing left to take back. A waits in Awaiting stock and B keeps its units.
**Why it matters**: AC-15 and the owner's rule say the order placed last gives back first. No unit is lost or promised twice, but the wrong order is bumped, permanently, and nobody chose it. When every holder fails, line 151 also reports "stock reserved above the shelf", which reads as "nobody can give units back" although the cause was a lock.
**Suggested fix**: On a failed take back, stop taking back in this run (leave the loop, skip the report) and let the retry start again from the newest. The shelf stays over promised for the seconds until the retry, which harms nothing. Add a test: newest holder locked, older holder untouched after the first run.

### M2. An order that says `reserved` and has a line without a product is released but never answered, `packages/db/src/stock/reservations.ts:139-143, 185`
**Problem**: For an order whose `stock_state` is `reserved`, whose rows do not match and where one line has no `sku_id`, `reserve` is false: the rows are released (`order_changed`), the outcome is `released`, and no stock answer is written. The order keeps `stock_state = 'reserved'` (and `READY_TO_SHIP` if it was there) with no rows. Every later settle returns `skipped` (`rows.length === 0 && !reserve`), so `order_without_stock` is reported every night and the runbook's "the next sweep repairs it" is not true for it.
**Why it matters**: It breaks the invariant of AC-16 ("a wrong state repairs itself"), and such an order could be shipped with nothing set aside. I found no sanctioned writer that reaches it today (`writeOrderFact` resets the answer on any change of lines), so it needs a hand made state or a later bug; that is why it is not higher.
**Suggested fix**: When the order says `reserved` and can't be reserved for, answer `stock_short` after the release (or reset the answer), so the state is honest. One test with a line set to no product as the migrator.

### M3. Log watching API tests leave out only one of the worker's lines, `apps/api/src/orders/orders.e2e.test.ts:1023-1027`, `apps/api/src/orders/order-detail.e2e.test.ts:1043-1048`, `apps/api/src/stock/stock.e2e.test.ts:813`
**Problem**: The worker now logs by itself inside the API process: "order stock settled", "product stock settled" (after every stock post, which `createTestOrder` now makes for a Ready order), "stock sweep done" (every 5 minutes) and "order stock could not be settled". The two order test files filter only the first, the stock file only the second. Any of the others landing in a capture window fails a `toEqual` on the exact lines.
**Why it matters**: A timing dependent failure in CI on a two key PR, hard to reproduce. The filters themselves are strict (whole line, no other field, `failed: 0`), so they do not hide a real leak: this is about what they miss, not about loosened asserts.
**Suggested fix**: One helper in `worker-lines.ts` that recognises every unprompted worker line of this feature (the failure line excluded, so a failure still fails the test), used by all three files.

### M4. A browser test of an earlier spec depended on the width of the status column; the fix landed while I read and is not in the verify note, `apps/web/e2e/manual-order.spec.ts:1246-1250`
**Problem**: "a cancelled order gives no reason to wait, and its quantity follows its name" needs the product's name to wrap on a phone. Whether it wrapped depended on the status text of the other rows, which this branch changes from "New / Waiting for stock check" to "Awaiting stock / Not enough stock" a moment after the save. So up to 6ad9b2d the test could pass or fail depending on whether the worker had answered yet. Commit bd1fea4 (after the verify note) gives the line a longer title so it wraps either way. The verify note still says the browser tests passed and does not list this test among the AC-28 changes.
**Why it matters**: The fix is right in kind (it removes the dependence instead of waiting for a state), but nothing on record shows the spec file green after it, and the note is what the owner reads.
**Suggested fix**: Run `manual-order.spec.ts` once at bd1fea4 or later and add the test to the AC-28 line of the verify note. Not run by me.

### M5. The time limit in the new burst test, `apps/worker/src/stock-settle.test.ts:508-533`
**Problem**: The test asserts that the remaining jobs finish in under half a second each, measured with `performance.now()` through the real relay and queue. The margin is wide (about 20 ms against 500 ms a job), but an empty fetch puts the worker back on its 1 second poll, so a slow relay on a loaded runner eats the margin in whole seconds.
**Why it matters**: A timing assertion on shared CI is a known source of red builds that say nothing about the code.
**Suggested fix**: Assert the mechanism instead of the clock where possible (for example that no two "product stock settled" lines of the backlog are a second apart is still a clock; simpler: keep the test but compare against the count of fetches, or raise the bound to just under one second a job, which still tells "back to back" from "one a second").

## Nits

- `packages/db/src/stock/reads.ts:98` with `packages/db/src/stock/reservations.ts:97-103`: `readSellableOnHand` keys its map by the ids as passed and looks up lower case; `readStockNumbers` then keys by the database's id. An upper case UUID from a caller gives `sellableOnHand` 0 and a miss on `.get(id)`. Every caller today passes ids read from the database; slice 3 will pass a route parameter, so lower the ids once at the top of `readStockNumbers`.
- `packages/db/migrations/0015_reservations.sql:146-159`: the `pending` and `awaiting` lists have no org in their filter, so `orders_org_status_placed_idx` can't serve them; the planner can fall back to the partial `orders_open_by_client_idx`, which keeps the cost at the number of open orders. Fine now; if the 5 minute sweep ever shows in `pg_stat_statements`, a partial index on `(placed_at, id) WHERE status IN ('NEW', 'AWAITING_STOCK')` settles it.
- `apps/worker/src/stock-sweep.ts:53-56` with `apps/worker/src/worker.ts:235-242`: the nightly `awaiting` kind has no limit and the queue gives a job up after 15 minutes (pg-boss default). At some tens of thousands of waiting orders every run would start again from the oldest and never reach the newest. Far away; a line in the runbook is enough.
- `apps/worker/src/stock-settle.ts:167-181`: every stock event of a product walks all its waiting orders while any unit is free, one transaction each, also those that need more than is free. Correct and as specified; a `needed <= available` filter in `listOrdersWaitingForSku` would save the walk when a product has many large waiting orders.
- `packages/db/src/database.ts:81` with `apps/worker/src/stock-settle.ts:27`: the pool of 2 gives a waiter up after 5 seconds, and one settle transaction can wait 3 seconds per lock (the order, then each product). Two such transactions at once make a third job fail with a connection timeout. Every job is safe to repeat, so this only costs a retry; worth one sentence in the runbook next to `55P03`.
- `packages/db/migrations/0015_reservations.sql:69-87`: if the guard ever found no `skus` row, `held_back` would be null and the `PS002` comparison would be null, which passes. The foreign key makes that impossible today (and no table uses `FORCE ROW LEVEL SECURITY`); `coalesce` or a `NOT FOUND` raise would make the guard fail closed.
- `packages/db/src/stock/reservations.ts:164`: `wanted.sort()` sorts the array it was given in place; harmless here, a copy reads clearer.
- `apps/worker/src/stock-check.ts:115-117`: the last comment line was not rewrapped.

## Differences from the spec

| # | Difference | Does it matter |
|---|---|---|
| 1 | `stock.settle-sku` runs with `burstWhenBatchFull: true` (commit 6ad9b2d); the spec first said one job a second | No. Approved by Ayaz on 28 Dec 2026, spec table updated in the same commit, tested. I checked pg-boss 12.43.0: the option exists and with `batchSize` 1 it means "next job at once while one was found"; a failed job waits for its retry delay, so there is no hot loop |
| 2 | `@pns/db` also exports `readClientStockNumbers` and the type `SettleResult`; AC-4 says the exports are those of the function surface | No. Add both to the spec's table at `/sync` |
| 3 | AC-26: no test with a warehouse scope ("a warehouse scope reaches only its warehouses' clients"); the verify note says so | Little. By the time a scope reaches row level security it is a list of client ids, which the test covers. Slice 3's API tests per role should close it |
| 4 | AC-19: the API tests that now make real reservations through `createTestOrder` (`orders.e2e`, `orders-queue.e2e`) do not end with `expectReservationsMatch` and `expectLedgerMatches` | Little. The database and worker tests do. Add with slice 3 |
| 5 | Step 4 of "How `settleOrderStock` works" says a line with no product returns `skipped`; the code first releases the rows it finds and returns `released` | See M2: the release is right by the state table, the missing answer is the gap |
| 6 | Step 3 of the product job: take back "newest first"; the code passes over a holder that failed | See M1 |
| 7 | `reservations.status` has `DEFAULT 'active'`; the data model names no default | No. The insert policy allows only `active` anyway |
| 8 | A holder in a later status is passed to `takeBackOrderStock`, which returns `skipped`; the spec says the job skips it | No. Same result, one short transaction more |
| 9 | "No transaction of this feature calls `postStock`": `createTestOrder` posts and settles in one transaction | No. Test helper only, and in the right lock order (order, then products) |
| 10 | `listOrdersWaitingForSku` returns cursors (`id`, `placedAt`), the spec says ids | No |

Checked and found as specified: the grants and policies of AC-2 and AC-3, the guard's two refusals, `EXECUTE` for `pns_relay` only, the routes and queues of AC-20, the lock timeout, work before mark in the product job, the sweeps' limits and order, the nightly check's report shape, the one new case in `applyOrderCommand` and the one changed count in `orders.test.ts`.

## What I looked for and did not find

- **Units promised twice**: both writers lock the order, then every product in one ascending `FOR NO KEY UPDATE`, and read the numbers in a later statement, so the second of two sees the first's rows; the guard repeats the sum as the owner. A product edit takes the same row lock, so a raised safety stock can't slip in between.
- **Units leaked**: every release path either emits `stock.released` or runs inside the product job that fills next; a lost `order.cancelled` is healed by the `stale` sweep; `takeBackOrderStock` leaves out the event for its own product on purpose and has one caller.
- **Orders left beside free stock**: a release takes the product locks, so an order being told "short" commits before the release's event exists; a stock post waits for a settle in flight and its event comes after. I walked hold, release, payment fallback, a second edit before the first settle, and a paused client: each ends with an ask or with rows that match.
- **Deadlocks**: no transaction here locks a second order; product locks are taken once, ascending; the guard's lock and the foreign keys' key share locks are already held or do not conflict; no client or product command locks an order afterwards. The migration takes `orders` in `EXCLUSIVE` first and never raises it; its `ACCESS EXCLUSIVE` on `order_lines` and `SHARE ROW EXCLUSIVE` on `skus` and `warehouses` wait only for transactions that do not then ask for `orders`.
- **Crash or repeat between steps**: each order is one transaction with its mark; the product job marks last; five deliveries write once.
- **Crossing clients or orgs**: the row's tenant columns come from the locked order, the three composite foreign keys and the insert policy repeat it, the job's scope is the event's org and client, the sweeps take both from the definer function. The two functions return ids and enums, pin `search_path` to `pg_catalog, pg_temp`, qualify every table, and use no dynamic SQL.
- **Existing data**: no stored row changes; the new unique key can refuse none; orders waiting with `stock_pending` are answered by the first sweep; `0014` and `0015` in one batch take the stronger lock first.
- **Pool of 2**: no handler opens a transaction inside another, so no handler waits for a connection it holds itself; the pool hands out in arrival order, so a burst on one queue does not starve the others.
- **Loosened tests**: the edits to existing tests are the one count AC-13 names, the stock location for Ready orders, the second info line of the check, and the log filters of M3. None weakens an assertion about behaviour.

## Strengths

- The lock order is one rule, written at the writer, kept by every caller, and proven by tests on separate connections that also show the wait itself in `pg_stat_activity`.
- The database refuses what the code should never do (`PS002`, `PS003`, release only, no delete), and the tests show a rule keeping row first, so each refusal is about its rule.
- Work before mark in the product job, with the reason written next to it, and a sweep behind every message that can be lost.
- `worker-lines.ts` filters by a strict shape, so a line with one more field, or with a failure, still fails the test.
- The verify note says plainly what was not run and what is not in these slices.

## Test coverage

Covered well: the pure rules, every database refusal, all or nothing, the two races 50 times each, repeats, cancel, hold, changed items, take back, the sweeps including the first deploy, the nightly check per kind, isolation under client scopes, the queue settings, and one walk through the real relay and queue. Not covered: a failed take back (M1), a reserved order with a line without a product (M2), a warehouse scope (difference 3). The whole of `pnpm run ci` and `pnpm e2e` was not run by the author locally nor by me; the PR's CI is the first full run, and M4 names one browser test that changed after the verify note.

## What was done (builder, 28 Dec 2026)

- **M1**: fixed. The walk ends at the first holder that fails, with no report, and the next delivery starts again from the newest. Test: the newest holder locked, the older one untouched, then the retry takes from the newest. Step 3 of the product job in the spec says so.
- **M2**: fixed. Such an order gives back what it holds and is answered `stock_short`, also when it holds nothing. Test with a line set to no product, with and without rows; a second look writes nothing. Spec step 4 says so.
- **M3**: fixed. One matcher, `isWorkerLine`, for every line the worker writes unasked about work that went well, used by the three files. Each line is matched whole; one that counts a failure, and every error line, still fails the test. Checks for private values still read every line.
- **M4**: the coordinator ran the whole of `manual-order.spec.ts` at bd1fea4: 53 passed. The verify note says so under AC-28.
- **M5**: fixed. The jobs are in the queue before the worker starts, and the test reads when each one started. A pause would lie between every two of them on any machine, so one pair without it proves the point.
- **Nits taken**: lower case ids in `readStockNumbers`; a copy before the sort; the comment in `stock-check.ts`; two sentences in the runbook (the nightly sweep's 15 minutes, the shared connections).
- **Nits left**: an index for the sweeps and a filter in `listOrdersWaitingForSku`, until a measurement asks for them; the guard's `coalesce`, which the foreign key makes unreachable, so it can go into the next migration that touches the guard.
- **Differences 2, 3 and 4**: the two names go into the spec's table at `/sync`; the warehouse scope and the two match checks in the API tests come with slice 3.
