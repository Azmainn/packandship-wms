# Verify, order lifecycle slice 2 (spec 0013), 2026-12-25

**Run by**: Claude Opus 5.6 (builder). Checks: `pnpm run ci`, `pnpm e2e`, and a live run of the real functions as `pns_app` on the kept browser test stack (API, relay and Postgres 16 running).
**Spec**: [0013](../specs/0013-order-lifecycle-status-machine/index.md), build plan tasks 8 to 10. No migration. Built on slice 1 (PR 115, `0181758`).
**Verdict**: PASS for slice 2. What slice 3 owes is listed below and is not claimed.

Test files: `packages/domain/src/orders/transition.test.ts` (D) and `packages/db/src/orders/orders.test.ts` (O, on real Postgres as `pns_app`, not skipped).

## Evidence

| AC | Evidence | Result |
| --- | --- | --- |
| 2 | D "the status table": the expected table is written by hand in the test, apart from the code's own | 110 cells: 20 always legal (each checked against three outcomes of the gates), 1 by reason, 6 declared, 83 illegal. An inline snapshot pins the table |
| 6 | D every pair of the 7 hold reasons; O "hold, release and cancel"; live | Only `cancellation_requested` over another reason is legal (6 of 49 pairs). It replaces reason, time and person; the first reason stays in the history. A release asks the gates of that moment (paused client: New). Cancelled takes no command. A hold emits no event and changes no stock |
| 7 | D and O "the system may hold"; live | Release and cancel by the system: `ACTOR_NOT_ALLOWED`, nothing written. From a status the table refuses: `ILLEGAL_TRANSITION`, whoever asks |
| 8 | D | The six declared cells throw `TRANSITION_NOT_WIRED`, everywhere else `ILLEGAL_TRANSITION`. `applyOrderCommand` does not accept these commands at all |
| 11 | O "another version", "the same cancel 5 times" (in a row and at once), "a key answers with its own event"; live | Conflict names the current version. One event, one audit row, one `order.cancelled`. A key used for another command or hold reason: `ORDER_REQUEST_KEY_CONFLICT`. A repeat is answered even when the version moved on |
| 18 (cancel) | O; live | `order.cancelled` once per cancel; live: the relay marked it sent, 0 jobs |
| 20 | O; live | `order.held` with the reason (again for the request), `order.released` with `toStatus`, `order.cancelled` with `fromStatus`, each with the order as target and its client |
| 21 | O "20 holds at once", "a hold and a cancel at once" (10 rounds) | One event and 19 `ILLEGAL_TRANSITION`; the history has no gap either way |
| 22 (commands) | O "a hold of another client's or org's order" | `ORDER_NOT_FOUND`, nothing written |
| 23 (in part) | `createTestOrder` makes On hold and Cancelled through the real commands | Awaiting stock follows in slice 3 |

### Live run
One order: hold `address_problem` (version 3), cancellation request by the system (4), `other` over it refused, release by the system refused, release with version 2 refused (`current 4`), release with version 4 (5), the same cancel 5 times at once with one key (6, four of them `repeated`), a hold with that key refused. The history reads 1 to 6 with no gap.

### Tests that can fail
The code was broken on purpose and put back.

| Broken on purpose | Tests that failed |
| --- | --- |
| No row lock on the order | 10 rechecks at once, 5 cancels at once, 20 holds at once, hold against cancel |
| A key matches any command | "a key answers with its own event" |
| The hold fields are not cleared | four of the hold, release and cancel tests |

## For the reviewer
- **The stock answers are in `transition` already.** The table test of this slice needs their 12 cells. `applyOrderCommand` still refuses `stock_reserved` and `stock_short`; their writer, `readOrderForStock` and `order.stock_needed` are slice 3.
- **Bad input to `applyOrderCommand`** throws a new `OrderCommandInputError` with the spec's code `ORDER_INPUT_INVALID` and field paths. The spec names no error for this. `requestKey` is 1 to 200 characters without U+0000; `expectedVersion` is a whole number from 1.
- **A command that changes nothing stores no key**, as the spec has it (it writes nothing). Only a recheck can do that.

## Left to slice 3
AC-16, AC-17, AC-19 and AC-24, the rest of AC-18 (`order.stock_needed`, the route) and of AC-22 and AC-23. Until then an order that comes back to wanting stock after a release asks for none.

## Checks run
On `00c764d` (`1584040` after the move onto `main`); only this file came after.
- `TURBO_CONCURRENCY=1 pnpm run ci`: exit 0. domain 121, shared 14, db 146, worker 27, web 460, email 5, api 281 passed and 2 skipped (`launch.test.ts`, Linux only); knip, lint and format clean.
- `E2E_PORT_OFFSET=10 pnpm e2e`: 107 of 107, exit 0.
- `git diff 0181758 -- packages/db/migrations packages/db/src/schema`: empty.
