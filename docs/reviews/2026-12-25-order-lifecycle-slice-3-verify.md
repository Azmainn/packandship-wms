# Verify, order lifecycle slice 3 and the whole of spec 0013, 2026-12-25

**Run by**: Claude Opus 5.6 (builder). Checks: `pnpm run ci`, `pnpm e2e`, and a live run on the kept browser test stack, where the API's own worker handled the job.
**Spec**: [0013](../specs/0013-order-lifecycle-status-machine/index.md), build plan tasks 11 to 13, plus the fixes from the reviews of [slice 2](2026-12-25-order-lifecycle-slice-2.md) and [slice 3](2026-12-25-order-lifecycle-slice-3.md). No migration.
**Verdict**: PASS for slice 3, and every criterion of the spec is met across the three slices (last table).

Test files: `packages/domain/src/orders/*.test.ts` (D), `packages/db/src/orders/orders.test.ts` (O), `apps/worker/src/orders-recheck.test.ts` (W), and from slice 1 `migrations.test.ts` (M), `rls.test.ts` (R), `schema.test.ts` (S), all in `packages/db/src/`. O, W, M, R and S ran on real Postgres, not skipped.

## Slice 3

| AC | Evidence | Result |
| --- | --- | --- |
| 16 | O "answers move the order", "readOrderForStock gives", "want no stock", "an answer on a held order", "read and answer in one transaction"; D "stockWanted"; live | Short, reserved, short, reserved move the order there and back. The same answer again writes nothing. The read locks the order, and an order out of scope is null |
| 17 | O "a new SKU on a Ready order", "a changed quantity resets the answer", "a fact written on a held order", "a Ready order whose facts fail"; D | A new SKU drops Ready to New with `[stock_pending]` and one ask. An edit is always in the history. `sku_mapping` resets with no flag. `writeOrderFact` sees by itself that a line changed |
| 18 | O the three "asks once more" tests, "a second short answer"; live | See below. `client.status_changed` is routed to `orders.recheck-client` |
| 19 | W, 12 tests; live | See below |
| 22 | O "each role reaches the orders and history of its own clients only" | Supervisor, operator, client admin and client viewer with the scopes `resolveScope` gives them; another warehouse's, client's and org's orders are not found; no role updates or deletes an event |
| 23 | `git diff origin/main -- apps/api packages/domain/src/policy apps/web/app apps/web/components` is empty; knip clean; `createTestOrder` | No route, screen or permission change. The helper makes all five Phase 1 statuses |
| 24 | O "a payment change is saved on every order", "a hidden order is not found" | Ready goes to New. Cancelled and Shipped keep their status, the fact is saved, no event is written. The write never runs for a hidden order |

### Asking for stock again (AC-18)
Each sequence ends in Awaiting stock with exactly one `order.stock_needed`. Every rule was taken out of the code, the tests were run, and the code was put back:

| Taken out | Tests that failed |
| --- | --- |
| Ask when the order comes to want stock | all three sequences |
| ... for a release only | short, hold, release |
| ... for the client recheck only | short, hold, client pause, release, resume |
| ... for an edit only | short, address broken, address fixed (and the new SKU test) |
| Ask again after a reset | the new SKU test |
| A short answer never asks | "answers move the order" |
| Recheck from the early statuses only (AC-24) | the payment test |

### The recheck job (AC-19)
W covers: Ready for shipping only; one ask per order, oldest first, for stock control; a held order stays held and loses "Client not active"; a release that overlaps the activation; any other status; another client and another org; one failing order among five; an order locked by someone else; a shutdown; the same event again, with no second ask; 250 orders; and outbox to queue to orders, with a failed job in state `retry` and done after the repair.

The 250 orders lie within one millisecond, 10 at each microsecond, and 150 of them are held, so they stay in the list while the others leave it.

| Taken out | Result |
| --- | --- |
| The cursor, for an offset | the 250 test fails: orders are left in New |
| The microseconds of the cursor | the 250 test never ends (60 second limit): the held orders fill the same page again |
| Held orders in the list | the held order and the overlapping release fail |
| The catch around one order | the failing order test fails |
| The lock limit | the locked order test never ends |
| "Only when it comes to want stock" | the second delivery asks again |
| The comparison of lines in `writeOrderFact` | the two tests that change a line |

### Live run
Run on the final code, after the move onto `main`.

One stock control order on the running stack: import (New, `[stock_pending]`), short (Awaiting stock), hold, client paused (handled, nothing moved), release (New, client not active), client active again: the API's worker moved it to Awaiting stock with 1 ask, then reserved: Ready to ship. Both jobs `completed`. `EXPLAIN` shows the page query on `orders_open_by_client_idx`.

### Fixes from the review of slice 2
A release needs `expectedVersion`; `held_at` and `occurred_at` are taken after the row lock; the missing tests are in. Taking the clock back to `now()` fails the new time test. Details are in the review's Resolution.

## The whole spec: where each criterion is proven

| AC | Slice | Where |
| --- | --- | --- |
| 1 | 1 | D `statuses.test.ts`, `browser.test.ts`, `apps/web/lib/status.test.ts` |
| 2 | 2 | D "the status table": 110 cells and the snapshot |
| 3 | 1 | D "readiness"; O "an unpaid channel order waits" |
| 4 | 1, 3 | D "an inactive client stops"; O "pausing a client moves no order", since slice 3 with orders made by the real commands |
| 5 | 1 | D `address.test.ts` |
| 6 | 2, 3 | D every pair of hold reasons; O "hold, release and cancel", "an answer on a held order" |
| 7 | 2 | D and O "the system may hold" |
| 8 | 2 | D the declared cells |
| 9 | 1, 3 | M "0009 brings old orders in line"; O "order_events", "an unchecked address"; R, S |
| 10 | 1 | O "applyOrderCommand" |
| 11 | 2, 3 | O the version and key tests; a release without a version is bad input |
| 12 | 1 | O "the status guard" |
| 13 | 1 | O "importOrder" |
| 14 | 1 | O the refusals, bad input and the race tests |
| 15 | 1 | O "goes New, then Ready" |
| 16, 17, 24 | 3 | above |
| 18 | 1, 2, 3 | O: import (1), cancel (2), asking again (3) |
| 19 | 3 | above |
| 20 | 1, 2 | O: the import, then hold, release and cancel |
| 21 | 2 | O "20 holds at once", "a hold and a cancel at once", the hold over hold test |
| 22 | 1, 2, 3 | O: events and orders, commands, real roles |
| 23 | all | above |

The ledgers of [slice 1](2026-12-25-order-lifecycle-slice-1-verify.md) and [slice 2](2026-12-25-order-lifecycle-slice-2-verify.md) hold their detail.

## For the reviewer
- **A reset asks for stock even when nothing else changed.** AC-10 says a command that changes nothing writes nothing; AC-18 says a `resetStock` that leaves stock wanted asks. Where they meet (New, still waiting for the first answer, and the quantity changes again), the code follows AC-18: one `order.stock_needed`, no history row, no new version. The spec calls a second ask harmless.
- **The time in the page cursor is text**, because a `Date` drops the microseconds.
- **The job logs an error's name and SQLSTATE and never its message**, which can hold the values of a query.
- **`@pns/db` also exports `IllegalTransitionError`**, because the worker has no dependency on `@pns/domain`.

## Before the deploy
When the job runs out of retries: [order recheck runbook](../runbooks/order-recheck.md).

`pnpm db:migrate` creates the queue `orders.recheck-client`. The worker refuses to start without it, so a developer runs it once after this merges; the deploy's own step already does.

## Checks run

On `6899719`, after the move onto `main` (`f471b50`, which holds slice 1). Only text in this file and in two reviews came after.

- `TURBO_CONCURRENCY=1 pnpm run ci`: exit 0. domain 124, shared 14, db 166, worker 39, web 460, email 5, api 281 passed and 2 skipped (`launch.test.ts`, Linux only); knip, lint and format clean.
- The run before it failed one test this change does not touch: `backup.test.ts`, "a dump that hangs". It gives the backup 1 second in all, and with other work on the Mac the check before the dump used that up. It passed 3 of 3 alone and in the full run after.
- `E2E_PORT_OFFSET=10 pnpm e2e`: 107 of 107, exit 0.
- No file under `packages/db/migrations` or `packages/db/src/schema` differs from `main`, and the lockfile is unchanged.
