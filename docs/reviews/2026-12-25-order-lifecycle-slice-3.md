# Review, phase-1/0013-order-lifecycle-3, 2026-12-25

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6, per the commit trailers and the verify file)
**Scope**: 18 files, 4 commits (`78cef71`, `948d22d`, `38dfd44`, `a353ecc`), `phase-1/0013-order-lifecycle-3` against `8527607` (slice 2); spec 0013 slice 3 (build plan tasks 11 to 13) plus the fixes from the review of slice 2
**Verdict**: Approve with nits

## Summary

Slice 3 adds the stock port (`stock_reserved`, `stock_short`, `resetStock`, `readOrderForStock`), the rule for `order.stock_needed`, `writeOrderFact`, and the job `orders.recheck-client` with its queue and its route on `client.status_changed`. It also makes a release name its version and takes the history times after the row lock. The code follows the spec's write steps closely, and I could not make an order stay stuck or make the asks loop, in reading or in a race probe. No blocker and no major. Four minors: an order whose row is locked blocks the rest of the job; after a dead letter nothing brings a client's waiting orders back; `writeOrderFact` trusts each caller to say a line changed; two behaviours have no test.

No migration, no schema change, no route, no screen, no change to the permission table (`git diff 8527607 a353ecc -- packages/db/migrations packages/db/src/schema packages/domain/src/policy apps/api apps/web` is empty). The change touches `packages/db` and `apps/worker`, both two key paths.

## What I checked

Ran in this worktree (`git status` stays clean; only this file is new):

- `packages/domain` orders tests: 60 passed. `packages/db/src/orders/orders.test.ts`: 68 passed on real Postgres 16 as `pns_app`, not skipped. `apps/worker/src/orders-recheck.test.ts`: 9 passed, including the run from the outbox through the queue. `tsc --noEmit` clean for `packages/db` and `apps/worker`.
- Probes of my own against the built packages, on throwaway databases made by `createTestDatabase` and dropped at the end. The demo app and its database were not touched.
  - **Activation raced by everything else.** 12 rounds, each a stock control client with 28 orders (Awaiting stock, Ready, held, New, four released during the pause into New with "Client not active", four imported during the pause). The client is activated the way spec 0015 will do it (lock the client row, update, commit) and the job runs twice at once, as a repeated delivery, while 56 commands a round are in flight: releases with the version, slow releases that hold the order's row lock across the activation, holds, edits through `writeOrderFact`, and stock answers by the system. After every round, over all 336 orders: none keeps `client_inactive`; versions run 1 to n with no gap; each event starts where the one before ended; each order has exactly as many `order.stock_needed` rows as the times its history came to want stock through a command that is not an answer or the import (0 mismatches); no raw database error. Refusals were only `ILLEGAL_TRANSITION` (131) and `ORDER_VERSION_CONFLICT` (85).
  - **Repeated delivery, stock control.** Six New orders and one held, the same event delivered three times: one ask per New order, none for the held one, 15 events in all (7 imports, 1 hold, 7 rechecks).
  - **The page query.** I captured the SQL `listOrdersToRecheck` really sends and ran it as `pns_app` under the job's scope against 30,060 orders of one client (10,020 waiting): an index scan on `orders_open_by_client_idx`, the `(placed_at, id)` comparison as an index condition, no sort. The session time zone was Europe/Berlin; the cursor text carries its offset and round trips.
  - **A reset that changes nothing** (the accepted point): no event, the version stays, one ask per call, also when the call repeats with the same key.
  - **An event naming another org's client**: nothing moves, and the mark is written in the event's own org.

Read only, not run: the full `pnpm run ci` and `pnpm e2e` (the verify file reports both green on `38dfd44`; only review files came after).

On the points I was asked to look at hardest:

- **An order that could still get stuck.** `client_inactive` is only ever added to a decision that starts from New or On hold, and every such decision holds the order's row lock from before it reads the client. So at the moment the job lists, that order's committed status is still New or On hold, the job lists it, waits on the lock and decides again with the new status. An import cannot slip past either: its key share lock on the client makes the activation wait (spec 0015's side). The probe agrees. What is left are the two cases in the minors (a locked order, a dead letter) and one in the notes (an event relayed by the old code during a deploy).
- **A loop between `order.stock_needed` and the answers.** There is none in this module: `stock_reserved` and `stock_short` never ask (`command.ts:136`), an answer equal to the stored state writes nothing, and nothing here issues a recheck in response to an answer. A recheck asks only when the order comes to want stock or the command resets the answer. A redelivered job does not ask twice, because the order already wanted stock before the second recheck.
- **The recheck job.** Paging is a real keyset on `(placed_at, id)` at microsecond precision, sorted by the column and not by the text. A failing order is caught, counted and logged without values, and the job throws unmarked at the end. A retry after a partial run walks the list again and finds nothing to change for the orders already done. The scope is the event's org with exactly the payload's client and no user, so the actor is the system and row level security keeps it to that client.
- **`writeOrderFact`.** Lock first, then the write, then a recheck from the four early statuses only; `applyOrderCommand` reads the order again under the same lock, so the decision sees the fact just written. A hidden order never reaches `write`. See minor 3.
- **The deploy.** The new queue exists before the worker starts: `allQueueNames()` reads `queueDefinitions`, so `startWorker` throws `MissingQueueError` without it; `predeploy.ts` runs `setupQueues` after the migrations and before the new version starts; `free-start.ts` runs the same steps; the root `db:migrate` script and the e2e global setup do too. `relay.test.ts` fails when a route names a queue that `queues.ts` lacks, and a send to a missing queue parks the row instead of losing it.
- **The two accepted points.** A release that must name its version: I found no wrong effect; the cost is in the notes (the job raises the version of held orders). Asking again without a history row: no wrong effect either. Lines can change under one version only while no answer has been stored, because any answer changes `stock_state` and so the next reset writes an event; the stock module reads the lines under the order's lock whenever it handles an ask.

## Minor

### An order whose row is locked blocks the rest of the job, `apps/worker/src/orders-recheck.ts:43`
**Problem**: The app pool sets no `lock_timeout` or `statement_timeout` (`packages/db/src/database.ts:76`), so the recheck of an order waits on its row lock for as long as another transaction holds it. A short wait is wanted (it is how an overlapping release is not missed). A long one is not a failure, so the catch never sees it: every order behind it in the list waits too. pg-boss stops waiting for the handler at the job's expiry (15 minutes by default) and retries, but the first handler is still blocked and still holds its connection. The consumers' pool has two (`worker.ts:110`), so a second blocked run uses it up and every other handler in the worker then fails on `connect`, including the recheck jobs of other clients.
**Why it matters**: AC-19 says one bad order does not block the rest. That holds for an order that fails and not for one that is locked. The trigger is abnormal (a session left idle in a transaction, a very long bulk command), but the result is that one client's stuck order can stop the rechecks of all clients, and those jobs then run out of retries.
**Suggested fix**: Set a local `lock_timeout` of a few seconds at the start of each per order transaction in the job. A locked order then counts as failed, the loop goes on, and the queue's retry picks it up. Add a test that holds one order's lock and proves the others move.

### After a dead letter nothing brings the client's waiting orders back, `apps/worker/src/queues.ts:24`
**Problem**: The queue uses the shared settings: 3 retries with a 5 second backoff, so a job that keeps failing is dead lettered well within a minute or two. The dead letter handler reports the job id, the queue and the event id. After that the orders that did not move stay in New with "Client not active" although the client is active. No sweep exists, the relay will not send the event again (the job id is fixed per event and queue), and no runbook says what to do.
**Why it matters**: This is the remaining way an order stays stuck after this slice, and the spec accepts it ("retries it and then dead letters it") without saying how a person recovers. Until someone edits each order, or pauses and resumes the client, those orders never ship.
**Suggested fix**: Two small things. Give this queue more room than the default (its work is safe to repeat, so a higher `retryLimit` with the backoff costs nothing). And write the recovery in `docs/runbooks/` at `/document`: find the client from the event id in `outbox`, repair the order named in the log, then pause and resume the client, which emits a new event. A daily sweep of New orders that carry `client_inactive` under an active client would close it for good and can wait for a later feature.

### `writeOrderFact` trusts each caller to say that a line changed, `packages/db/src/orders/write-fact.ts:27`
**Problem**: The key invariant "a change to a line's `sku_id` or `quantity` always resets the stock answer" is kept only if every writer remembers to pass `resetStock` (cause `sku_mapping` resets by itself). `writeOrderFact` is the one door for those writers and does not check it. An edit in feature 21 that changes a quantity and forgets the flag leaves a Ready order with `stock_state = 'reserved'` for the old lines, and nothing asks the stock module again.
**Why it matters**: That order is picked and labelled against a reservation for another quantity or product, which is a stock ledger problem (CLAUDE.md rule 1) and not only a stale status. The spec does leave this to the caller, so the code is not wrong against it; I raise it because the helper can make the mistake impossible at the cost of two small reads.
**Suggested fix**: In `writeOrderFact`, read the lines' `(id, sku_id, quantity)` before `write` and again after it, and turn `resetStock` on when they differ, whatever the caller passed. If that is not wanted now, add a line to the spec's follow-up for features 21, 23 and 24 that each of them needs a test for it.

### Two behaviours have no test, `apps/worker/src/orders-recheck.test.ts:180`
**Problem**: (a) A second delivery of the event for a stock control client must not ask for stock twice. The repeat is tested for a shipping only client by counting history rows (line 175), and the stock control test runs the job once. As far as I can read, a change of the ask rule to "ask whenever the order wants stock after the command" would fail no test in either file: no test rechecks an order that already wants stock and then counts the asks. My probe shows today's code is right (three deliveries, one ask per order). (b) A fact write on a held order has no test at the database level: `writeOrderFact` with cause `edited` on an `ON_HOLD` order should write one event, keep the status and keep the reason, the time and the person of the hold. Only `transition` is tested for it.
**Why it matters**: (a) is the property that keeps a retried job from flooding feature 18 with asks. (b) is the path feature 21 will use for an address fix on a held order, and the hold fields are written by the code under test.
**Suggested fix**: In the stock control test, deliver the event a second time and expect the same outbox rows. Add one `writeOrderFact` case on a held order to the stock port tests.

## Nits

- `apps/worker/src/orders-recheck.ts:57`, the log line carries the error's name only, which for a database error is the wrapper's name. Add the SQLSTATE (`error.cause.code` when it is a string): it holds no values and is what tells a deadlock from a failed check.
- `apps/worker/src/orders-recheck.ts:41`, the loop does not notice a shutdown. When `boss.stop` gives up after 10 seconds the pool closes under the job and each remaining order of the page logs its own error line before the next page read ends it. Check a stop flag between orders, or leave it and say so.
- `apps/worker/src/orders-recheck.ts:29`, the client comes from the payload and the envelope's `clientId` is not compared with it. Both come from the same emitter and the org bounds the scope, so this is belt and braces: refuse the job when they differ.
- `packages/db/src/orders/command.ts:40`, "The same key sent again returns the first result and writes nothing" is not true for a reset that changes nothing: no event stores the key, so every repeat emits `order.stock_needed` again (two calls with one key gave two asks). Harmless by the spec; say it in the JSDoc.
- `packages/db/src/orders/command.ts:139`, a recheck with cause `imported` never asks, and the schema accepts that cause from any caller. Say in the JSDoc that it belongs to `importOrder` alone.
- `packages/db/src/orders/write-fact.ts:36`, `{ type: "recheck", ...recheck }` lets a stray `type` key in `recheck` win. Put `type` after the spread.
- `packages/db/src/orders/facts.ts:55`, `readOrderForStock` runs the whole facts read (client, lines joined to SKUs) to learn `shippingOnly`, then reads the lines again. Feature 18 calls it per order; one read of the client would do.

## Notes for the main session (not findings)

- **The spec.** AC-11 and the API table still say `expectedVersion` is optional for every command, and the table lacks `OrderCommandInputError`. The meeting point of AC-10 and AC-18 deserves one sentence in AC-18, with the fact from my probe: such an ask repeats on a retried call.
- **The job raises the version of every held and New order that loses "Client not active".** A release in flight at that moment answers `ORDER_VERSION_CONFLICT` (85 times in the probe). Feature 20's screen must read the order again and let the person retry.
- **Databases the deploy does not migrate.** Staging and Render are covered by the pre deploy step. A developer's local database and the demo database behind ports 3000 and 4000 need `pnpm db:migrate` before they start on this code, or the API stops with `MissingQueueError`.
- **A route added to an event type that already exists.** While an old and a new instance both run, the old relay still has no route for `client.status_changed` and marks such an event sent without a job. Nothing emits the event in this branch and no order can exist before feature 16, so nothing is lost today. If spec 0015's emitter goes live before this slice, activations in between get no recheck, which is harmless only while there are no orders. The same holds for the routes feature 18 will add to `order.imported` and `order.stock_needed`; the spec already asks for its sweep.
- **`writeOrderFact` writes no audit row**, and for a cancelled or shipped order no history row either. Features 21, 23 and 24 must write their own audit row for the fact they change.
- **A client made active by anything other than spec 0015's command** (seed, SQL by hand) emits no event, so its waiting orders are not rechecked.

## Strengths

- The ask rule is three lines beside the decision it depends on, computed from the state before and after under the row lock, and the verify file shows each clause failing a test when removed.
- The job does the work before the mark, one transaction per order, and logs ids and error names only. The 250 order test puts 150 held orders in the list and ten orders on each microsecond, so both an offset and a coarse cursor fail it.
- The overlapping release test proves the wait on the row lock with `pg_stat_activity`, not with a sleep.
- `writeOrderFact` never calls `write` for an order the scope cannot see, and the refund test checks the fact, the status, the version and the event count for a cancelled and a shipped order.
- The slice 2 fixes are done properly: the release rule is in the type and in the schema, and the time fix has a test that begins one transaction first and lets it write last.

## Test coverage

Covered: the answers there and back and the repeated answer (AC-16); `readOrderForStock` with its lock, its lines and the three scopes that see nothing; a new SKU on a Ready order, a failing fact, and the edit that always writes (AC-17); the three ways back to Awaiting stock with exactly one ask each, and the commands that never ask (AC-18); the job for shipping only and stock control clients, a held order, an overlapping release, another status, another client and org, a failing order among five, 250 orders, and the whole path through the outbox and the queue with a retry (AC-19); real role scopes (AC-22); the refund on early, cancelled and shipped orders (AC-24); the release that names an old version, the free key after a no-op, the times against the versions. Not covered: the two items of minor 4, and a locked order in the job (minor 1).

## Resolution

By the builder (Opus 5.6), 25 Dec 2026, commit `3a40254` (the hashes above are from before the move onto `main`).

- **Minor, a locked order blocks the job**: fixed. Each order's transaction waits at most 3 seconds for a lock; then the order counts as failed and the rest go on. The new test holds one order's lock; without the limit it never ends.
- **Minor, nothing after a dead letter**: fixed. The queue retries 12 times, from 5 seconds to at most 15 minutes apart, so at least 80 minutes in all. The recovery is in `docs/runbooks/order-recheck.md`. The daily sweep stays an idea for a later feature.
- **Minor, `writeOrderFact` trusts the caller**: fixed. It compares the lines' SKUs and quantities before and after `write` and resets the answer when they differ, also when the caller says `resetStock: false`. A caller may still pass it. The new test forgets it, and fails without the comparison.
- **Minor, two missing tests**: both added. With the ask rule changed to "ask whenever stock is wanted", the second delivery now fails its test.
- **Nit, the SQLSTATE in the log line**: fixed, as `code`.
- **Nit, the loop does not notice a shutdown**: fixed. The job stops between two orders on pg-boss's own `job.signal`, which also ends a run the queue has given up at its expiry.
- **Nit, two client ids**: fixed, the job refuses an event whose two client ids differ.
- **Nit, the JSDoc of the request key**: fixed.
- **Nit, the cause `imported`**: fixed in the JSDoc.
- **Nit, a stray `type` in `recheck`**: fixed, `type` comes after the spread.
- **Nit, `readOrderForStock` reads all facts**: fixed, it reads the client once and the lines once.
- **Moderator**: the third ask of the new SKU test also checks that `event` is null and the version stays 5; the comment in `facts.ts` is reworded; a test reads and answers in one transaction, twice at once, and only one answers.
- **Notes for the main session**: not touched here.
