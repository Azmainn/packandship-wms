# Review, phase-1/0028-address-item-edits (PR #164), 2026-12-29

**Reviewed by**: Fable 5.2, `claude-fable-5-2`, fresh context, read only (author: a `builder` agent, Opus 5.6 per `CLAUDE.md`; not verifiable from the diff)
**Scope**: 49 files, branch `origin/phase-1/0028-address-item-edits` (head 3e614a9) vs `origin/main` (merge base 232a169)
**Verdict**: Approve with nits

Read with `git diff origin/main...origin/phase-1/0028-address-item-edits` and `git show <branch>:<path>`. Nothing was checked out and no test was run by me. When I finished, every CI check on head 3e614a9 was green: "Typecheck, lint, tests", the four browser shards, the secret scan and the Docker job.

## Summary

The PR adds `order_lines.removed_at` and `order_events.changed_parts` (migration 0019), widens `PUT /orders/:id/ship-to`, adds `PUT /orders/:id/lines` behind one writer (`changeOrderLines`), teaches every reader of `order_lines` the mark, and adds the two drawer forms. I found no blocker and no major: the migration is forward only and the two function bodies differ from 0016 by exactly one condition each, stock is released once and reserved again under the existing locks, every status move goes through `transition()` with its `order_events` row, and the new route has role and isolation tests. Five minors are below; the first belongs with Ayaz's Q1 decision because it can only be fixed by a migration.

**Merge gates that are not code findings**: Q1 (section 3 of the migration) still waits for Ayaz, and this is a two key PR. A migration can't be amended after it merges, so Q1 and minor 1 must be settled before the merge, not after.

## What I checked, and the result

| Focus | Result |
| --- | --- |
| Migration forward only | Yes. No down step, no stored row changed. `orders` is locked first in the mode of 0016, `lock_timeout` set and reset as in 0013 to 0018. Journal idx 19 follows 18; snapshot `prevId` is 0018's `id`. |
| Partial unique key and partial index | Correct: `(order_id, source_line_id) WHERE source_line_id IS NOT NULL AND removed_at IS NULL` and `(sku_id, order_id) WHERE sku_id IS NOT NULL AND removed_at IS NULL`; the Drizzle schema says the same. No `ON CONFLICT` anywhere targets the old key, so narrowing it breaks no upsert. `order_lines_order_id_line_no_key` stays whole, which is what "a line number is never used twice" needs. |
| Section 3 against 0016 | I extracted both functions from 0016 and 0019 and diffed them. `app.stock_reservation_differences`: `CREATE` became `CREATE OR REPLACE`, and one line gained `AND l.removed_at IS NULL`. `app.reservation_guard`: the same, one added line. Name, arguments and default, return type, `LANGUAGE`, `STABLE`, `SECURITY DEFINER` and `SET search_path = pg_catalog, pg_temp` are restated identically. `CREATE OR REPLACE` keeps owner and ACL, and 0019 contains no `GRANT` or `REVOKE`, so the 0016 grants (`REVOKE ALL FROM PUBLIC` on both, `EXECUTE` to `pns_relay` on the first) stand. Neither function is redefined in 0017 or 0018. |
| Stock (rule 1) | A remove or resize always changes the live line set, so `writeOrderFact` passes `resetStock`; the order goes to `pending` and `order.stock_needed` is emitted (also for an order on hold that held stock, through `mustGiveBack`). `settleOrderStock` reads live lines, sees that its active rows no longer match, releases every active row of the order in one `UPDATE ... WHERE status = 'active'` (final by policy, so once), and reserves all live lines or none under `lockSkusForStock`. Until the job runs the old rows stay active, which over-holds and can't go negative. No balance is touched. |
| `transition()` and `order_events` (rule 3) | Every edit ends in `applyOrderCommand` with `recheck`/`edited`; the pre-existing rule "an edit is always in the history" guarantees the event and the version. `changed_parts` is guarded by two checks in the database. No status is written anywhere else. |
| Version and key | The person path passes `expectedVersion` and a prefixed key (`edit:address:`, `edit:lines:`); a stored key answers before the version is compared; the order row is locked first. The system path has neither, by AC-8, and is idempotent by comparing state. Tested for a race of two saves, a repeat, and a stale version. |
| Readers of `order_lines` | Searched all non test sources of `apps/`, `packages/` and `scripts/` at the PR head for `orderLines`/`order_lines`, not only the test's list. Every read filters live lines: `mappings.service.ts:158`, `order-detail.service.ts:186`, `order-list-query.ts:87`, `orders.service.ts:78` and `:118`, `channels/mappings.ts:228` and `:265` (both through `changesLine`), `edits.ts:141` and `:350`, `facts.ts:58` and `:76`, `reservations.ts:278`, `testing.ts:202`, and the two SQL functions. The one read without the filter, `edits.ts:278` (next line number), is unfiltered on purpose. `apps/worker` and `scripts/` read no lines directly. `app.orders_to_settle` reads none. By SKU (#161) and #157 are not on `main`; each must add the filter when it rebases, and `live-lines.test.ts` will fail until its file is listed. |
| Active label | Phase 1 has no label table, so the refusal is by status: Processing answers `ORDER_IN_PROCESS`, Shipped and Partially shipped answer `ORDER_HAS_ACTIVE_LABEL`. That is what AC-1 asks, and rule 4 (a label sets SHIPPED in the same transaction) makes the status a sound stand in. The real check is a Phase 2 follow-up in the spec. |
| Isolation and roles | New route: `@Can("orders.edit")`, scope from the session, six roles tested, 404 for another client's and another org's order, `404 SKU_NOT_FOUND` for a foreign product, forged `clientId` refused by the strict schema. The widened route keeps its spec 0019 role and isolation tests. |
| Spec 0019 tests changed | Each change is covered by AC-1, AC-2, AC-5 or AC-9 as edited by E1 to E9. The only assertions removed are `ADDRESS_ALREADY_COMPLETE`, `ORDER_NOT_EDITABLE` for a save on a Ready order, and the "Add address"/"Fix address" wording; the cancelled order's refusal moved into the new AC-1 test. I found no other test weakened. One change the PR body does not list, and which is a tightening: the address audit row now expects the changed field names instead of an empty list. |

## The builder's differences from the spec

| # | Difference | Judgement |
| --- | --- | --- |
| 1 | `changeOrderLines(tx, input)` has no `dp` | **Contradicts the letter of AC-8**, which writes `changeOrderLines(tx, dp, input)`. Harmless: nothing it touches is encrypted. The spec should be corrected so the builder of 0026 PR 2 codes against the real signature (minor 5). |
| 2 | For the system a known source line changes only its quantity; a system call on a manual or CSV order throws | Fills silence, and fits the spec's call "changing a line's product is a remove and an add". One consequence for 0026: a `skuId`, title or variant sent for a known line is dropped without a word (minor 5). |
| 3 | `matchOrderLine` stays New/On hold, `ORDER_NOT_EDITABLE`, "Order updated." | Agrees with the spec (E7: it only gains the live line filter). |
| 4 | "Edit address" is the only label | Agrees with AC-9. |
| 5 | On a clash the address form keeps what was typed and warns; the items form restarts from the order | Fills silence. Sensible: the items list is sent whole, so an old list would undo the other person's change. |
| 6 | An unreadable address counts as changed in every field | Fills silence, on the safe side (names only, no values). |
| 7 | The stock warning shows only for clients whose stock we keep | Narrows the letter of AC-9 ("warns before saving that stock is checked again"), but is the accurate reading: a shipping only client has no stock check. An agent default for Ayaz to confirm. |
| 8 | "Change items in the store" only for people who may edit, while editable | Fills silence. |
| 9 | The web form checks by US rules; the server uses the warehouse's country | The server satisfies AC-2. The form does not (minor 4). Harmless while the scope is US only. |

## Minor

### Minor 1. The nightly check can no longer see an active reservation on a removed line, `packages/db/migrations/0019_address_item_edits.sql:33-47`
**Problem**: Before 0019 the three legs of `app.stock_reservation_differences` were complete: a reservation's line belongs to its order and each line has at most one active row, so "every line has its matching row" implied "no other active row". With removed lines that no longer holds. An order that says `reserved`, whose live lines all have their rows, and which also holds an active row on a removed line is reported by no leg: `order_without_stock` looks at live lines only, and `stock_without_order` needs the order to be cancelled or not `reserved`. `settleOrderStock` would repair it (`rowsMatchLines` compares the row count), but the `stale` sweep takes its orders from this function, so it would never be asked to.
**Why it matters**: I could not find a path that produces this state today. Every remove resets the stock answer in the same transaction, and guard 3b refuses a new row for a removed line. But this check exists to catch what the code should not do, the spec states the invariant ("a removed line has no active reservation after the stock code ran"), and units held this way would be held without any signal. The function can only be changed by a migration and another two key review.
**Suggested fix**: Decide it with Q1, while 0019 is still open: widen `stock_without_order` to also report an active row whose line has `removed_at` set (under the same `p_settled_for` rule), with a test next to the existing AC-6 ones. If Ayaz prefers to keep section 3 to "one condition each", record it as a follow-up with the reason.

### Minor 2. The person path of `changeOrderLines` trusts its caller for the shape of `lines`, `packages/db/src/orders/edits.ts:192-203` and `:333`
**Problem**: The system path parses its input inside the writer (`parseSourceLines`). The person path does not. `wantedByPerson` silently skips a line that has no `id` and lacks `skuId` or `quantity` (the `else if` at `:198`), and takes the last of two entries with one `id`. The type allows both, because the route schema's refinements are not in `OrderLinesInput`. A caller that passes `[{ skuId }]` gets every line of the order removed and none added. Only `lines.length === 0` is refused at `:333`.
**Why it matters**: The route validates, so nothing is wrong over HTTP today. But the writer is exported from `@pns/db` as the one writer of lines, and the invariant "an order always has at least one live line" has no guard below the route: not in the writer, not in the database.
**Suggested fix**: Parse `lines` with `orderLinesInputSchema.shape.lines` inside the writer as the system path does, or throw `OrderCommandInputError` for a line that is neither kept nor added and when no live line would remain. Add the two cases to the refusal table in `edits.test.ts`.

### Minor 3. A CSV order that already has one product on two lines can't be saved until one is removed, `packages/db/src/orders/edits.ts:239-243`
**Problem**: `checkPersonsProducts` counts the products of kept lines against each other, not only added products against the rest. `packages/db/src/imports/plan.ts:108-117` turns each CSV row into a line and does not refuse or merge two rows of one order with the same product. For such an order every items save that keeps both lines answers `409 SKU_ON_ORDER`, even a save that only changes another line's quantity.
**Why it matters**: The person is refused for something they did not do in this save. It is recoverable (remove one line, raise the other), and the message says what the rule is, so this is an edge, not a dead end. It becomes reachable when 0025 PR 2 creates orders from files.
**Suggested fix**: Either check only what the save adds (added against kept, and added against added), or keep the strict rule and say so in the spec and the form. Add a test with a two line, one product order either way.

### Minor 4. The address form still checks by US rules, `apps/web/lib/order-edit.ts:84`
**Problem**: `readShipTo` calls `checkAddress(normalizeShipTo({ ...draft, country: "US" }), "US")`. AC-2 says the country is the warehouse's, "not a constant". The server does that (`edits.ts:98-100`); the form would refuse, before sending, an address that is valid for a warehouse in another country.
**Why it matters**: Nothing today: the scope is US domestic with one warehouse. It is the builder's difference 9 and should not be forgotten when a second country appears.
**Suggested fix**: Record it as a follow-up in the spec, or carry the warehouse's country in `orderDetailSchema` and use it in the form.

### Minor 5. AC-8 and the code disagree on the signature, and the system path drops fields without saying so, `packages/db/src/orders/edits.ts:206-214` and `:324-329`
**Problem**: The spec says `changeOrderLines(tx, dp, input)`; the code is `changeOrderLines(tx, input)`. And for a line the order already knows by `sourceLineId`, only `quantity` is taken: a `skuId`, `title`, `externalSku` or `externalVariantId` in the same entry is ignored. The doc comment says so, the spec does not.
**Why it matters**: Spec 0026 PR 2 is built against the spec by a builder with no memory of this PR. A sync that resolves a product for a known line and passes it here would see a `200` and no change.
**Suggested fix**: In `/sync`, correct AC-8 (the signature, "of a known line only the quantity is taken", and "a system call on a manual or CSV order throws"). No code change needed.

## Nits

- `packages/db/src/orders/write-fact.ts:63-73`, a stored key answers as a repeat whatever the body is, so a reused key with another list returns `200` and changes nothing. This is spec 0019's design and the web makes one key per intent; with a whole-list body it is worth one sentence in the route's doc.
- `apps/api/src/orders/live-lines.test.ts:52-69`, the counts are per file, not per read: a file with two reads and two filters on one of them passes. Good enough to notice a new file; say so in its comment.
- `packages/db/src/schema/orders.ts:249-251`, `order_lines_unmatched_variant_idx` still holds removed lines. Harmless (its readers filter), but it could be narrowed with the other two while 0019 is open.
- `packages/shared/src/orders.ts:447`, the limit of 500 is on live lines; stored lines of one order can grow without bound over many edits. Fine for now.
- `apps/api/src/orders/order-detail.service.ts:245` and `apps/web/components/app/order-drawer.tsx` (the drawer's doc comment), comment lines run far past the wrap width after the edit.
- `packages/db/migrations/0019_address_item_edits.sql:59-60`, if Ayaz drops 3b, the test "the database refuses a reservation for a line that was taken off" and the list in `auth-schema.test.ts` must go with it. One argument for keeping 3b: during a deploy an old worker that still reads all lines would be refused loudly (`PS003`) instead of reserving for a removed line.

## Strengths

- The section 3 bodies are a true minimal change; a reviewer can prove it with one `diff`, and `auth-schema.test.ts` now fails if any function that reads `order_lines` forgets the filter.
- Stock needed no new code path. The edit only changes facts and resets the answer; the existing "release all, reserve all or nothing" settle does the rest, so there is one place where reservations are written, as before.
- `writeOrderFact` gained the "nothing changed" exit without changing its other callers (`void` still means "changed a fact"), and the test pins it.
- `live-lines.test.ts` requires every file that names the table to be listed, so the two open PRs that add readers can't merge around the rule.
- The refusal tests compare everything written (lines, events, audit, outbox) before and after, not just the status code.
- The list's first line moved from a join to a per row subquery, with numbers in the verify file showing it made the search faster than `main`.

## Test coverage

Covered: every status for both routes and for the system path; keep, resize, add and remove in one version; the line number rule; the no change exit for address and lines; the race of two saves; a repeated key; `channel_address_hash` left alone; the warehouse's country; crossing the area line; stock for a raise, a remove, an order found by its current products, and an order on hold; the guard in the database; six roles and both walls on the new route; the client's and staff's history words; the drawer forms in the browser, including a lost answer and someone else's change.

Not covered: the three cases named in minors 1 to 3 (an active row on a removed line is invisible to the nightly check; a type valid but malformed person list given to the writer directly; a CSV order with one product on two lines). No test drives the outbox event through the worker's job for an edit specifically; the browser test "the order waits for what is short" exercises that wiring end to end.

The verify file lists the full browser suite and `apps/api` as a whole after the speed fix as not run locally; both ran green in CI on head 3e614a9.

## Fixes (builder, 2026-12-29, after the rebase on `main` 78fe32f)

| Finding | What was done |
| --- | --- |
| E5 (0027 merged first) | `order-by-sku.service.ts` joins live lines only, and `onlySku` in `order-list-query.ts` looks past removed ones. Both are in `live-lines.test.ts`. Test in `order-by-sku.e2e.test.ts`: a mixed order that loses a line moves from the mixed orders to its product's group, and leaves the other product's lists |
| Minor 1 | The last commit of the branch and nothing else, so that Ayaz can take it or drop it with Q1. `stock_without_order` in section 3a also reports an active row on a line that was taken off, under the same 15 minutes. Signature and properties stay. If it is dropped, this stays a follow-up |
| Minor 2 | Fixed. The writer checks a person's list by the route's own schema. Six malformed lists, the empty one among them, are refused with `ORDER_INPUT_INVALID` and write nothing |
| Minor 3 | Fixed. Only an added product is checked, against the kept lines and the other added ones. Tested with a CSV order that has one product on two lines |
| Minor 4 | Recorded, no code: the form keeps the US rules while the scope is US only. A second country needs the warehouse's country in `orderDetailSchema` |
| Minor 5 | Recorded, no code: the main session corrects AC-8 (the signature, "of a known line only the quantity is taken", and the error for a manual or CSV order) |
| Nit: a reused key | Fixed: said in the doc of `OrderEditController` |
| Nit: counts per file | Fixed: said in the comment of `live-lines.test.ts` |
| Nit: `order_lines_unmatched_variant_idx` | Recorded, not changed: its readers filter, and migration 0019 should not grow beyond Q1 |
| Nit: stored lines can grow | Recorded: the limit of 500 is on live lines. No limit on removed ones for now |
| Nit: long comment lines | Fixed in both files |
| Nit: tests that go with 3b | Recorded: without 3b, remove "the database refuses a reservation for a line that was taken off", and take `reservation_guard` off the list in `auth-schema.test.ts` or give it an exception |
