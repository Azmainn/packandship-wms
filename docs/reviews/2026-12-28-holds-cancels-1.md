# Review, phase-1/0023-holds-cancels-1, 2026-12-28

**Reviewed by**: claude-fable-5-2 (author on Claude Opus 5.6, from the commit trailers)
**Scope**: 13 files, `origin/phase-1/0023-holds-cancels-1` (head ab260fd) vs `origin/main` (merge base 35a116f), PR #151
**Verdict**: Changes requested

## Summary

PR 1 of spec 0023 adds seven routes (hold, release, cancel, cancellation request, decline, bulk hold, bulk release), four permission rows, and two writers in `packages/db/src/orders/cancellation.ts`. The work is careful: every status change goes through `applyOrderCommand`, the policy rows match AC-1, keys are checked under the order's lock, and the tests cover roles, isolation, repeats and bulk well. No blocker. One major: a plain release, single or bulk, can end an open cancellation request, so the client gets no answer and an earlier hold (a fraud check, for example) is not put back. The code follows the letter of the spec's table there, so this needs the owner's decision more than a builder fix. The rest are minors and nits.

How this was checked: by reading the diff, each changed file in full, and the code they call (`command.ts`, `notes.ts`, `facts.ts`, `transition.ts`, `reservations.ts`, `query-error.ts`, the error filter, the Sentry scrubber). I did not run the tests myself. GitHub shows all eight CI checks green on ab260fd.

## Major

### A plain release ends an open cancellation request, `apps/api/src/orders/order-actions.service.ts:108` and `:182`

**Problem**: `release` and `bulkRelease` send a `release` command for any order On hold, also when the hold reason is `cancellation_requested`. The only guard is the version. A person who sends the current version (the On hold tab shows it) ends the request with no reason typed, no "Cancellation declined" note, and no return of the hold the request replaced. No test pins this either way.

**Failure scenario**: An order is held for `payment_or_fraud_check`. The client asks to cancel, so the reason becomes `cancellation_requested` (spec 0013 AC-6). A supervisor selects every row on the On hold tab and presses Release, or calls `POST /orders/:id/release`. The version matches, the order goes to Ready to ship and can ship. The client is told nothing, and the fraud hold is gone. Decline exists to stop exactly this: AC-7 puts the earlier hold back and tells the client, and spec 0013 (Follow-up, feature 20) calls that binding "because a problem no gate checks may still be open".

**Why it matters**: The spec is not of one mind. Its transition table says "release | On hold" and its invariant says "A release never clears a request it did not see", which allows this. But ADR 0006 item 2 says a request holds the order "until staff confirm or decline it", and AC-7 promises the client an answer. The verify note plans to hide the buttons in PR 2. A hidden button is not a rule: the route is the contract PR 2 and any later caller build on, and bulk release makes it one click for up to 100 orders. `orders.release` and `orders.cancel` have the same roles today; if they ever differ, release becomes a way around the cancel permission.

**Suggested fix**: Ask the owner one question before merge. Recommended answer: the server refuses a release of a hold whose reason is `cancellation_requested`, on both routes, with a `409` and its own code (per order in bulk), checked under the order's lock after the repeat check and the version check. A small `releaseOrder` writer next to `cancelOrder` and `declineCancellation` keeps `transition` unchanged. Add a test for the single and the bulk route, and a line in spec 0023's table. If the owner accepts today's behaviour instead, record it in ADR 0006 and spec 0023, add a test that pins it, and put the UI filter in PR 2's plan.

## Minor

### A hold put back after a decline starts its clock again, `packages/db/src/orders/cancellation.ts:169`

**Problem**: The returned hold is a new `hold` command, so `held_at` and `held_by` are the decline's time and the person who declined (`command.ts:246`).

**Failure scenario**: A fraud hold is 30 hours old and marked Overdue. The client asks to cancel, staff decline. The hold is back with the right reason, but it is zero hours old and shows the supervisor as the one who placed it. A client can clear every Overdue mark on its orders by asking again and again.

**Why it matters**: AC-9's purpose is that no hold is forgotten. The verify note lists this under "Worth knowing", but the spec's Consequences do not, so the owner has not accepted it.

**Suggested fix**: Either carry the time and the actor of the earlier hold event (`order_events.occurred_at`, `actor_user_id`) into the hold that comes back, which needs `applyOrderCommand` to take them from this one caller, or get the owner's yes and add it to spec 0023's Consequences.

### The earlier hold reason is not served, so its rule would live twice, `packages/db/src/orders/cancellation.ts:44`

**Problem**: AC-7 says the dialog shows the earlier reason before the person decides. `standingHold` knows it, but the order detail does not carry it (`order-detail.service.ts:190`). The verify note points PR 2 at `GET /orders/:id/history`.

**Failure scenario**: PR 2 rebuilds "the newest hold before the request with no release between" in the browser from a paged history. The dialog then shows one reason and the server puts back another as soon as the two copies differ.

**Suggested fix**: Serve it from the one rule: a staff only field on the order detail's `hold` (for example `replaced`), filled by the same function the decline uses. Decide in this PR or as the first task of PR 2.

### A repeat answers the order as it is now, not the first result, `apps/api/src/orders/order-actions.service.ts:214`

**Problem**: AC-11 says "The same key sent again answers the first result". `#act` drops `repeated` and reads the order after the commit. This difference is not in the verify note. (Spec 0013 AC-11 does say "the order as it is now", so the two specs differ.)

**Failure scenario**: A hold with key K succeeds, the order is released later, and a late retry of K (a queued request, a proxy) answers `200` with status Ready to ship and no hold. The caller can't tell that nothing was done, or that this was a repeat.

**Suggested fix**: Tell the caller it was a repeat, for example with a response header, since the writers already return `repeated`. Or change AC-11's sentence to match spec 0013 and say so in the verify note.

### Bulk: one fault can write 100 error lines, and none names its order, `apps/api/src/orders/order-actions.service.ts:241`

**Problem**: Every order whose transaction fails with an SQLSTATE is logged and sent to Sentry by itself, and the loop goes on. The log line and the Sentry event carry no order id, org or batch key.

**Failure scenario**: A statement timeout or a permission error hits every order of a bulk hold. One click gives 100 log lines and 100 Sentry events, the answer is `200` with 100 times `INTERNAL_ERROR`, and nobody can tell from the log which order each line is about.

**Suggested fix**: Log `{ event, orgId, orderId, sqlState }` with the cleaned error (ids are not PII). Stop the loop after a few `INTERNAL_ERROR` results in a row and fail the request; a retry with the same key is safe.

### Tests that are missing, `apps/api/src/orders/order-actions.e2e.test.ts:726` and `packages/db/src/orders/cancellation.test.ts:404`

**Problem**: Four paths have no test.

- `order-actions.service.ts:244`: an error without an SQLSTATE in the middle of a bulk run. The orders before it are committed, the answer is a `500`, and the same request should finish the job.
- The `INTERNAL_ERROR` test holds without a note and only counts the log calls. It does not show that the logged error is free of values when the failed query carried a note's stored text. Use reason `other` with a note and look at what was logged.
- A cancel of an On hold order that holds stock. AC-4 names On hold as a source and AC-2 says a held order keeps its stock; the test frees a Ready order only.
- The release of an open request with the right version (see the major).

**Suggested fix**: Add them in `/test`.

## Nits

- `packages/db/src/orders/cancellation.ts:63`, `requestWords` pages through the order's notes and decrypts each one until it finds the request. The note of the standing hold event (`order_notes.order_event_id`) is one row and is exactly the open request.
- `packages/db/src/orders/cancellation.ts:44`, which hold comes back is a business rule that lives in `packages/db`. A pure function in `packages/domain` over the last two hold and release events would get a unit test (CLAUDE.md, Conventions).
- `packages/db/src/orders/cancellation.ts:109`, a true repeat of a confirm whose stored words can't be decrypted answers `ORDER_REQUEST_KEY_CONFLICT`, although key and body are the same.
- `packages/db/src/orders/cancellation.ts:37`, for a hold with reason `other` the note is the reason. After a decline the newest hold note says only "Hold put back..."; the real words are in an older note.
- `apps/api/src/orders/order-actions.service.ts:118`, a release drops `showToClient` without a word when the note is missing or blank.
- `apps/api/src/orders/order-actions.service.ts:38`, `toApiError` has no answer for `NoteInputError` and `OrderCommandInputError`. They can't happen today because the shared schemas match the writers' limits (`DECLINE_REASON_MAX`), but if the two drift apart it is a `500`, not a `422`.
- `apps/api/src/orders/order-actions.e2e.test.ts:730`, the trigger is dropped, the function `public.refuse_one()` is not.
- `docs/specs/0005-roles-authorization-policy/index.md:70`, the table still has one `orders.hold` row with client admin in it. It is on spec 0023's follow-up list; `/sync` should take it.

## Strengths

- No route decides a status. Every change is a command of `applyOrderCommand`, with its event, note and audit row in one transaction; a decline is a release and a hold in the same transaction, as the spec chose.
- The policy rows match AC-1 exactly, each route carries the right `@Can`, and the tests walk all six roles over all seven routes: `403` with an `authz.denied` row and nothing written, and the same `404` for another client, another warehouse's client, another org and no order at all.
- Idempotency is sound. The key is looked up under the order's lock before the version is compared, keys start with the action's name, three calls at once and one in capitals give one change, and another body is a `409`.
- A cancel emits one `order.cancelled` event and the stock is freed from the stored state (`settleOrderStock`), so a repeated event can't free twice.
- Bulk is one transaction per order in id order, 1 to 100 orders, no order named twice (also in capitals), and `INTERNAL_ERROR` tells the caller a code and nothing else. Errors go through `withoutQueryValues` before the log and Sentry.
- The bulk controller is listed before the `:id` controllers and a test proves the path. If the order were ever wrong, `ParseUUIDPipe` would answer `400`; no wrong handler would run.
- The earlier hold is found correctly: an On hold order leaves that status only by `release` or `cancel` (`transition.ts:79`), and an import never creates a held order, so "the hold or release event just before the request" is the spec's rule.
- The verify note is honest about what was not run and what is open.

## Test coverage

Good for a server PR. Policy snapshot (P), 15 integration tests on Postgres for cancel, confirm and decline (D), and 21 API tests through the real guards (E). Covered: roles, isolation, the key on every route, repeats and races, each hold reason, the version on release, cancel from four statuses, the request and its second try, decline with and without an earlier hold, two declines in a row, bulk 97 of 100 in the order sent, and one order the database refuses. Not covered: the four paths under "Tests that are missing". The E tests run with `shipping_only` clients except one case, so stock is exercised in D only.
