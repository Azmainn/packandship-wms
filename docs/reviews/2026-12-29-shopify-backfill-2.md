# Review, phase-1/0022-shopify-backfill-2 (PR #157), 2026-12-29

**Reviewed by**: claude-fable-5-2 (author: builder A on Opus 5.6)
**Scope**: 45 files, `origin/phase-1/0022-shopify-backfill-2` at `39f81e3` vs `origin/main` at `8721c87`
**Verdict**: Changes requested

Read only: no code was run by the reviewer. CI on `39f81e3` is green on all 8 checks. Shopify's Admin GraphQL reference for version `2026-10` was read on 29 Dec 2026 for every field, filter and limit named below.

## Summary

The PR brings in a store's open orders page by page, each order in its own transaction through `importOrder`, with the store's hold as a new gate, the store's note as the first note, and a keyed hash of the address the store sent. The build is careful: no blocker was found, each order is stored once, no store status sets one of ours, a 401 is the only refusal, and no secret or customer detail reaches a log, an audit row or an error. The one major is not a confirmed bug: the units of a line come from `unfulfilledQuantity` alone, and Shopify's reference does not say that this number leaves out refunded or removed units, so it must be proven on the real store (and capped meanwhile) before merge. Six minors follow: throttling uses up the job's tries, a lost run keeps the screen busy for ever, one lock is taken out of order, the address hash covers the email, the 60th day can be partly missing, and one guard has no test.

## Major

### Unproven, not a confirmed bug: a line's units come from `unfulfilledQuantity` alone, `packages/integrations/shopify/src/connector.ts:409`

**Problem**: lines 409 to 417 keep a line when `requiresShipping && unfulfilledQuantity > 0` and import `unfulfilledQuantity` units. The spec names this field, so the code follows the spec. But the `2026-10` reference says only "The number of units not yet fulfilled" for it, while two sibling fields are the ones documented to know about refunds: `currentQuantity` ("the number of units ordered, excluding refunded and removed units") and `nonFulfillableQuantity` ("units that can't be fulfilled, such as refunded units"). Nothing in the reference promises that `unfulfilledQuantity` already leaves those units out. The connector tests and `FakeShopify` are fed the number, so they can't show it either way.

**Why it matters**: an order of 3 units where 1 was refunded before shipping, or removed by an order edit. If Shopify answers `unfulfilledQuantity: 3`, we import 3, reserve 3 and ship a unit the customer got money back for. A line that was removed completely would arrive as a line to ship. This is the "partly fulfilled and refunded lines" case of the import, and the only proof planned is step 5 of the real store check, which today names the cases loosely.

**Suggested fix**: (a) ask `currentQuantity` and `nonFulfillableQuantity` with each line (scalars, they cost nothing), import `min(unfulfilledQuantity, currentQuantity)` units and drop the line at 0: this is right under either reading of the field. (b) Make step 5 of the verify note name four lines: partly fulfilled; partly refunded before any fulfilment; removed by an order edit; partly fulfilled and partly refunded together. Write the numbers Shopify returned for `quantity`, `currentQuantity`, `unfulfilledQuantity` and `nonFulfillableQuantity` into the verify file, and change the rule if they show refunded units inside `unfulfilledQuantity`. (c) Add a connector test for the cap.

## Minor

### Throttling ends the try, and the job's tries are the only budget, `packages/integrations/shopify/src/connector.ts:292`

**Problem**: `THROTTLED` becomes `UNAVAILABLE`, `endingRun` (`apps/worker/src/channel-run.ts:64` to 70) throws, and the queue tries again after a pause that doubles from 5 seconds to 15 minutes (`apps/worker/src/queues.ts:25`, 13 tries). The verify note says there is no wait in the job (difference 14) but not what follows. Shopify needs a query's whole requested cost free before it runs; a standard plan holds 2,000 points and restores 100 a second. The comment at `connector.ts:34` plans about 750 points a page. If that is near the truth, pages that are worked through fast drain the bucket in three or four pages: a second import where every order is "Already here", or a store that does not archive fulfilled orders, where most orders are "Nothing to ship" and cost no transaction at all. pg-boss also fails a try after its default 15 minutes, so a long first import uses tries the same way.

**Why it matters**: a rate limit is normal work for a paged reader, yet each one costs a try meant for an outage. With about 2,500 quickly passed orders the run ends `failed` with `UNAVAILABLE` after roughly 80 minutes of waiting, writes `store_sync_failed`, and a person must start it again (it carries on, so nothing is lost). Small stores never see it. How soon it bites depends on the true requested cost, which I could not measure: Shopify's own table lists "50 orders" at 9 points, so "one point per object" may not be how it plans.

**Suggested fix**: in step 9 of the real store check read `extensions.cost.requestedQueryCost` and `throttleStatus` and write them into the verify note. On `THROTTLED`, wait inside the connector for the missing points (`(requested - currentlyAvailable) / restoreRate` seconds, capped at about 20, ended by the abort signal) and ask once more before answering `UNAVAILABLE`. Correct the comment at lines 34 to 37 with the measured figure.

### A lost run keeps the screen busy for ever, `apps/web/components/app/store-backfill.tsx:56`

**Problem**: the 2 hour rule runs only inside a start request (`prepareRun`, `packages/db/src/channels/runs.ts:32` to 41). The screen never sends one while any run is `running`: line 56 computes `running`, line 69 returns early, lines 125 and 139 disable the field and keep the button loading, and `apps/web/lib/store-backfill-query.ts:16` polls every 3 seconds without end. `GET sync-runs` shows the row as `running` too.

**Why it matters**: a job killed on its last try, or an event that goes to the dead letter queue because it fails before `endingRun` (`apps/worker/src/channel-backfill.ts:60` to 63), leaves the run `running`. The admin then sees "Importing orders…" and a busy button for good, so AC-18's "no longer blocks the store" can't be reached from this window. For a lost backfill the ways out are not obvious: "Refresh products" in the other window (its button looks only at the last products run), or a disconnect, which costs the client a new approval. For a lost products run both windows are stuck; that half came with PR 1.

**Suggested fix**: let `GET sync-runs` answer a `running` row without progress for 2 hours as `failed` with `RUN_LOST` (a reading only; the start still does the real change), or add `updatedAt` to `syncRunSchema` and let `importLine` and `running` treat such a run as stopped. Add a line for `RUN_LOST` in `failureText`, a unit test in `store-backfill.test.ts`, and a browser test with a `sync_runs` row whose `updated_at` is 3 hours old.

### `prepareRun` changes a run row before any store lock, `packages/db/src/channels/runs.ts:32`

**Problem**: `prepareRun` updates a lost run (a row lock on `sync_runs`), and only then does `insertRun` (line 50) take the store row `FOR KEY SHARE` through the foreign key. `disconnectStore` goes the other way: the store `FOR UPDATE`, then every running run of it (`connection.ts:300`). AGENTS.md asks for the store first, as `lockRunningRun` does. The order came with PR 1's `startProductsRun`; this PR makes it the shared path of every kind of run.

**Why it matters**: an admin starts an import for a store that has a lost run while another admin disconnects it, or while a job disconnects it after a refused renewal. Each holds what the other waits for; Postgres ends one after a second. The start then answers 500, or the disconnect fails and its job is tried again. Rare, since it needs a lost run, but it is the deadlock the lock rule exists to prevent.

**Suggested fix**: at the top of `prepareRun` read the store `FOR KEY SHARE` (the same statement as `lockRunningRun`, lines 94 to 98), then mark the lost runs. Add a db test that runs a start and a disconnect at once over a lost run.

### The address hash covers the email and carries no version, `packages/db/src/orders/create.ts:117`

**Problem**: `channelAddressHash` hashes ten fields, `email` among them (line 129). This PR never passes an email for a Shopify order (difference 6), so the stored hash is made with `email` empty. The hash is also bare: nothing says which normalization made it.

**Why it matters**: spec 0026 reuses the function to tell "address changed in the store". If 0026 starts to pass the order's email in `shipTo`, which is the natural cure for "a search by email finds no Shopify order", every backfilled order hashes differently on its first sync and reads as changed: the exact fault C3 of the wave 5 plan set out to prevent. The same happens to every stored hash on the day `normalizeShipTo` learns a new rule.

**Suggested fix**: leave `email` out of the hashed parts (it is the customer's contact, not part of the delivery address the store sent) and say in the function's comment which fields a caller must pass. Put a short version in front of the hashed text or the stored value (`v1:`), so a later change of the rule can tell an old hash from a changed address. Add a test that an email does not change the hash.

### The first allowed day can be partly missing, `packages/db/src/channels/backfill.ts:39`

**Problem**: a day exactly 60 days back is accepted, and `since` is midnight of that day on the warehouse's clock (line 81). Shopify's reference says only the last 60 days of orders can be read without `read_all_orders`, counted from now, and it leaves older ones out without an error.

**Why it matters**: an admin picks the oldest allowed day at 15:00. Orders placed between 00:00 and 15:00 of that day are not in Shopify's answer, the run ends "done", and nothing says some are missing.

**Suggested fix**: accept at most 59 days back in `startBackfillRun` and in the field's hint, or keep 60 and say in the hint that the oldest day may be incomplete. Add the case to the real store check if a store with orders that old exists.

### The guard against two tries at once has no test, `packages/db/src/channels/backfill.ts:132`

**Problem**: `saveBackfillProgress` throws when another try has moved the run's place, and pg-boss can start a second try while the first still works (it fails a job after 15 minutes and aborts its signal). No db or worker test reaches the branch, and no test runs two tries of one backfill at once.

**Why it matters**: the orders themselves are safe (the advisory lock and the unique key of `importOrder`), but this branch is what keeps the counts and the place from being written twice. It is concurrency logic that ships untested.

**Suggested fix**: a db test that saves progress with a stale `from` and expects the throw and unchanged counts; a worker test that runs `backfillOrders` twice at once for one event and expects each order and each note once, with the run's `seen` equal to the store's orders.

## Nits

- `apps/worker/src/channel-backfill.ts:118`, the save of the partial progress swallows its own error without a log line; when it fails, orders made in this try are counted "Already here" by the next one. Log the code.
- `packages/integrations/shopify/src/connector.ts:370`, an ignored `created_at` or `id` filter is caught, an ignored `status:open` is not. Ask `closed` and treat a closed order as `BAD_ANSWER` in the same line.
- `packages/integrations/shopify/src/connector.ts:373`, `hasNextPage` true with `endCursor` null reads the first lines again, the line ids repeat and the order ends up "unreadable". Answer `BAD_ANSWER` instead.
- `packages/db/src/orders/create.ts:117`, the function is exported from its file only; spec 0026 needs it from `@pns/db` (`orders/index.ts` is in builder A's row).
- `docs/reviews/2026-12-29-shopify-backfill-2-verify.md:20`, "the same however it is spaced or cased" says more than the code does: only outer spaces, the case of state and country, the ZIP+4 form and country names are evened out. "1 main st" and "1 Main St" are two hashes.
- For the PR body and spec 0026: the place is an order id, so an order that is reopened, or indexed late, with a lower id is not seen by a run that carries on; the later poll must go by `updated_at`, never from the backfill's last id. And until 0026 lands, an order imported as `unpaid` or "On hold in the store" stays so, because a repeated import writes nothing.

## Differences from the spec, judged

The verify note lists 15. All are acceptable; none hides a rule break.

- 1 to 4 (place by id, `BAD_ANSWER` for an answer to another question, the place after a refusal, which run is carried on): sound, and safer than the spec's wording. Sorting by id with the filter `id:>=` is in Shopify's reference (`OrderSortKeys.ID`, "Filter by `id` range").
- 5: `422 FROM_IN_FUTURE` and `409 STORE_NOT_CONNECTED` are new codes; the spec's API table should gain them at `/sync`.
- 6, 8, 10, 13 are product choices the owner should see once: no email is stored for a Shopify order; Shopify's test orders are imported and can become Ready to ship (needed for the check on a development store, whose orders are all test orders); `stores.last_synced_at` stays empty; an import may be started for a paused store and ends "failed" at its first new order.
- 7, 9, 11, 12, 14, 15: fine. 14 is the first minor above.

Not in the note: lost runs are marked only at the next start (second minor); the 60th day (fifth minor); the hash covers name, company, phone and email (fourth minor).

Paths: only `apps/web/components/app/store-connect.test.tsx` lies outside builder A's row, and it is disclosed. `require-store.ts` and `channel-run.ts` are inside the row (`apps/api/src/channels/**`, `apps/worker/src/channel-*.ts`). The tests of the job sit in `channel-jobs.test.ts`, not in a file of their own, which is fine. No migration, no package file, no policy table, no schema file was touched.

C2 of the plan is still open: PR #156 is not on `main`, so whichever of the two merges second adds `channelHold: false` to the preview's call of `readiness()`. The type check on the merged head will show it.

## Rule 14: what was checked against Shopify's reference (version 2026-10)

- `orders(first, sortKey: ID, query)`; filters `status` (values `open`, `closed`, `cancelled`, `not_closed`), `created_at` (time), `id` (ranges, `id:>=1234`); `OrderSortKeys.ID`.
- `Order`: `id`, `legacyResourceId` (UnsignedInt64, non-null), `name`, `createdAt`, `cancelledAt`, `displayFinancialStatus` (may be null), `displayFulfillmentStatus` (non-null), `note` (at most 5,000 characters), `tags`, `shippingLine { title }`, `shippingAddress` (null for an order that needs no shipping), `lineItems`.
- `MailingAddress`: `name`, `company`, `address1`, `address2`, `city`, `provinceCode`, `province`, `zip`, `countryCodeV2`, `phone`. `name`, `address1`, `address2`, `zip` and `phone` are protected customer data, as the verify note says.
- `LineItem`: `id`, `name`, `sku`, `requiresShipping`, `unfulfilledQuantity`, `variant { legacyResourceId }`.
- `OrderDisplayFinancialStatus` and `OrderDisplayFulfillmentStatus`: the two lists in the connector test are complete; `ON_HOLD` is "all of the unfulfilled items are on hold", `SCHEDULED` is "all of the unfulfilled items are scheduled for a later time", which is what `channel_hold` means.
- Limits: a single query may ask for at most 1,000 points; a standard plan holds 2,000 and restores 100 a second; 60 days of orders without `read_all_orders`.

Nothing invented was found. Open after reading: what `unfulfilledQuantity` counts (the major), and the query's true cost (first minor). The `created_at` filter is listed without an example on the orders page; steps 1 and 3 of the real store check prove it.

## Strengths

- One order, once: the place is the store's order id, the connector refuses an answer that ignores the day or the place, and `importOrder` keeps its advisory lock and unique key, so five runs and a retry in the middle of a page give each order once (db and worker tests).
- No store status sets one of ours: the connector turns payment and fulfillment words into two facts, `readiness()` gains `channel_hold` right after `unpaid`, and the status still moves only through `applyOrderCommand`. A cancelled order is counted and never stored.
- The note is written in the order's own transaction only when the order is new, by the system, through `addOrderNote`; the cut to 2,000 never splits a character pair and never stops the order.
- The share lock on `sku_mappings` during an import (`backfill.ts:214` to 224) closes the gap with a match made by hand, and a test proves it.
- Refusals are exact: only `REFUSED` renews, once; a refused renewal alone disconnects; `BLOCKED`, `ACCESS_MISSING`, `BAD_ANSWER` keep the tokens and fail the run; `UNAVAILABLE` is tried again; the last try always ends the run.
- Logs, audit details and exception rows hold ids, codes, counts and field names only, and both test files check the collected log lines for names, addresses and tokens.
- The connector tests assert the exact query text and filter, order ids above 2^53, every value of both status lists, and the error for an app without access to customer details in both documented forms.

## Test coverage

Covered: the routes (roles, two factor, another org's store, bad bodies, two starts at once, the audit row and the event), the day limit in two far time zones, where a run starts, lost runs of both kinds, counts and place over pages, the paused store and the archived client with a second run that finishes, bad input counted and listed, an error in the middle of a page, a shutdown between two orders, every connector error code, a job message that names another org's store, the address hash for channel and direct sources, the gate in `transition.test.ts` and `orders.test.ts`, and the window in the browser with axe in both themes.

Not covered: the cap of a line's units by `currentQuantity` (the major); two tries of one job at once and the moved place guard (sixth minor); a lost run on the screen (second minor); a start and a disconnect at once over a lost run (third minor); an email not changing the hash (fourth minor). No real shop has been called, as the verify note states; the merge waits for that check (Ayaz, 28 Dec 2026).
