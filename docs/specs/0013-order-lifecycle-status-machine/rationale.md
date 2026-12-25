# 0013. Order lifecycle and status machine: rationale

## Context

> ⚠️ Premise note: the scope row asks that every transition of `ARCHITECTURE.md` section 8 works in this feature. Half of those moves need things that do not exist yet (a label, a wallet debit, a void, carrier tracking). Building them now would mean guessing their guards. This spec wires the moves before a label and only declares the later ones, as issue #4 already says. It also depends on no unwritten spec: the stock answer (feature 18) is a port this feature defines and tests with a stand in.

Feature 15 in the scope. Spec 0002 created `orders` and `order_lines` with a status column that nothing may change yet. CLAUDE.md rule 3 says a status changes only through a pure `transition()` with an `order_events` row in the same transaction, and that a storefront status never drives ours. Nine other Phase 1 features (16 to 24) all create or move orders, so the rule needs one home before any of them is built.

Forces:
- **Many sources, one order.** Manual entry, CSV and Shopify must land the same way and never twice (rule 11, the Phase 1 exit check). Shopify is only the first sales channel; Walmart, Etsy, Amazon and others follow, so no rule may be keyed on one channel's name (ADR 0006 item 5).
- **Module ownership.** OMS owns the order, WMS owns stock. They may talk only through commands and persisted events. Feature 18 (reservations) is built two waves after this one.
- **Gates.** Ready to ship means paid on the channel, a complete address, mapped SKUs, reserved stock, an active client and no hold. An order missing a gate must stay out, with a reason people can see.
- **The diagram in section 8 is incomplete.** It has no hold from New or Awaiting stock, no cancel from On hold or Awaiting stock, and no way back from Ready after an edit.
- **The blueprint and ARCHITECTURE.md differ.** Slide 08 lists Label Created, Awaiting payment and Shipped at dispatch; ADR 0001 and ADR 0002 record the owner's later choice, and the blueprint asks for a spec that reconciles them. Slide 07 lets an order through when "paid or approved terms"; ARCHITECTURE.md kept "paid on the channel".
- **Customer details are encrypted.** A check that runs in the background should not need to decrypt an address.
- **Two key, GA tier.** The status machine and its migration are reviewed by both developers, and a mistake here spreads to every later feature.

Not deciding means each feature writes its own status update, and the first disagreement between them shows up as an order that ships while on hold.

## Options considered

### Option 1: A hand written arrow for every cause

A classic table: each event names its target (`validated` to Ready, `stock_short` to Awaiting stock, `edited` back to New, and so on). A hold stores the status it came from and release puts it back.

**Pros**: every arrow is visible by name; closest to the section 8 diagram.
**Cons**: the causes multiply (edit, SKU matched, payment, client change, stock, each from three statuses) and every new one needs new arrows; a remembered status is wrong the moment a fact changed during the hold; two causes arriving together need an order of precedence written by hand.

### Option 2: A gate decision for the early statuses, commands on top (chosen)

New, Awaiting stock and Ready are one pure function of stored facts, run whenever a fact changes. Hold, release and cancel are explicit commands. One writer persists the result with one event.

**Pros**: one rule answers every cause, present and future; release cannot restore a stale status; "an order missing any gate stays out of Ready" holds by construction; the table stays small enough to test cell by cell.
**Cons**: status and blockers are stored results of a decision, so a code path that changes a fact and forgets to recheck leaves them stale; the history shows "recheck" with a cause instead of a named arrow; the client gate needed a special rule (forward only) once the owner said a pause moves nothing.

### Option 3: Do not store the early statuses, compute them on read

Keep only On hold, Cancelled and the later statuses in the column; derive New, Awaiting stock and Ready in a view from the facts.

**Pros**: never stale; no recheck to forget.
**Cons**: breaks rule 3 as written (a status column that changes through `transition()` with an event per change); no history of when an order became Ready; every queue, count and filter pays for joins on lines, SKUs and clients; the claim in Phase 2 could not lock a status it can trust.

## Rationale

Option 2 fits the forces. The gates are already a list of facts, and the docs ask for the property "missing a gate, not Ready", which a decision function gives for free while a hand written table has to earn arrow by arrow (basis: `ARCHITECTURE.md` section 8, readiness gates; scope row 15). Storing the result is required by rule 3 and by the queue screens, so the usual advice against stored derived values gives way here; the cost is contained by having one writer and by the database guard (basis: CLAUDE.md rule 3; `AGENTS.md`, lists and writers live in one place).

The stock gate is modelled as the order module's own record of the last answer from the stock module. That keeps module ownership intact: feature 18 never writes `orders`, it calls two commands inside its own reservation transaction, and the two modules commit together because they share one database (basis: CLAUDE.md, Module ownership; spec 0006, outbox and `handleEventOnce`). Making the gate real before feature 18 exists means no order is ever shown as Ready on a promise; the price is that feature 16 shows its thread with a shipping only client.

Address problems are stored as field codes at the moment the plain address is in memory, so no later decision decrypts customer data (basis: spec 0002, ship to fields are decrypted only on request).

## Decision log

Owner answers (Ayaz, 25 Dec 2026), all the recommended picks:

| Question | Answer |
|---|---|
| May an unpaid order from a sales channel ship ("approved terms" in the blueprint)? | No. It waits in New until the store says paid. The blueprint's "approved terms" is dropped with prepaid only (ADR 0001 item 3) |
| Does an order on hold keep its reserved stock? | Yes. A hold touches no stock |
| Which status names do people see? | The names already in the docs, the same for staff and clients |
| Data model | Confirmed as drafted. One enum value was added while writing: recheck cause `imported` |
| A paused client (asked for spec 0015) | Only shipping stops. Open orders keep their status and stock, new orders still arrive, no label until resume |
| Does an order that arrives during a client pause reserve stock? | No, not until the client is resumed |
| A paused store | Keep both meanings: a client pause stops shipping, a store pause stops new orders, which are fetched when it resumes |
| Is Shopify the only channel? | No, only the first. The channel changes of the wave 1 plan check are accepted, with the new wording of ADR 0006 item 5 |
| May a cancellation request land on an order that is already on hold? (raised by the second opinion) | Yes. It replaces the hold reason. Nothing replaces a cancellation request |

Calls made by the spec writer (pick, then runner up). None was overruled; calls 5 and 16 were revised to fit the pause answer.

| # | Pick | Runner up |
|---|---|---|
| 1 | No HTTP route in this feature | `POST /api/v1/orders/import` as issue #6 sketched |
| 2 | One `importOrder` for all sources; a repeat writes nothing | each source writes its own tail |
| 3 | Pure parts in `packages/domain/src/orders/`, the writer in `packages/db/src/orders/` so API and worker share it | a new `packages/oms` |
| 4 | Early statuses decided by one `readiness` function | one arrow per cause (Option 1) |
| 5 | Gates stay true while an order is Ready, **except the client gate, which stops forward moves only** (revised) | check gates only on the way in |
| 6 | Stock gate real before feature 18; stock control orders wait in New | let every order pass until 18 lands |
| 7 | `stock_state` on `orders`, changed only by the stock answers | read `reservations` live |
| 8 | One hold at a time, fields on `orders` (ARCHITECTURE section 7). **Revised by the owner: a cancellation request may replace the reason of a held order; the earlier reason stays in the history** | an `order_holds` table with several holds at once |
| 9 | Release runs the gates again | remember the status before the hold |
| 10 | Cancelled is final | an admin reopen |
| 11 | The system may hold and recheck; release and cancel need a user (automation cannot bypass a hold) | system cancel for storefront cancels |
| 12 | `order_version` rises with every event; user commands may send the version they saw and a request key | raise the version on content edits only |
| 13 | Later moves declared, refused with `TRANSITION_NOT_WIRED` | build them now with guessed guards |
| 14 | A deferred database trigger refuses a status change with no event, for the app login | a code scan test only |
| 15 | Address gate: name or company, line 1, city, a USPS state code, ZIP, country US; phone and email optional; format only | require a phone; 50 states and DC only |
| 16 | Only an `active` client passes the client gate. `shipping_only` is read at each decision, and at import after the order insert; **spec 0015 lets it change only while the client has no open orders and under a row lock the import waits for, so no sweep is needed** (revised twice) | freeze the mode per order at import |
| 17 | SKU gate: every line has a SKU and the SKU is active (spec 0014 has no archive yet, so the active part is ready but unused) | mapped is enough |
| 18 | Outbox events `order.imported`, `order.stock_needed`, `order.cancelled`, each with a named consumer in feature 18 | one generic `order.status_changed` |
| 19 | Audit rows for import, hold, release, cancel; automatic moves in `order_events` only | audit every status change |
| 20 | The import event lands on New; a second event moves to Ready when no gate fails | one event straight to Ready |
| 21 | No cancel reason code here; the reason is the note feature 20 writes | a cancel reason list in this feature |
| 22 | References: project sources and named practices, no web links (no outside API in this feature) | none |

Calls added while writing, each a consequence of a contract with spec 0015 or of the model:

| Pick | Why |
|---|---|
| `importOrder` refuses an archived client and a store that is not `active` (`STORE_NOT_ACTIVE`) | spec 0015 refuses to archive a client with open orders, and a paused or disconnected store means "stop pulling new orders". Manual and CSV orders use the manual store, which spec 0015 keeps active by a check, so they are never refused for this |
| A foreign key from `orders` to `clients` (no new column) | an order insert must lock its client row for the race below to close; today `orders` points only at `stores`. A locking read cannot do it, because it returns no rows under a client list scope |
| The recheck job acts only when a client becomes `active` | no status change of a client moves an order back, so there is nothing else to do |
| The job uses one transaction per order and tolerates a repeat | a recheck that changes nothing writes nothing, so a second delivery is harmless; one large transaction for thousands of orders would hold locks too long. This departs from the usual single `handleEventOnce` wrapper on purpose |
| The guard exempts the migrator login | seed and test fixtures insert orders directly, as they already bypass row level security |
| `OPEN_ORDER_STATUSES` lives in `packages/domain/src/orders/statuses.ts` | shared with spec 0015 for its "no open orders" checks; slice 1 of this feature creates the file |

Changes after the wave 1 plan check (moderator, `docs/reviews/2026-12-25-wave-1-plan.md`, 25 Dec 2026). Every finding that names this spec was applied; none was judged wrong.

| Finding | What changed |
|---|---|
| Ruling 1: one owner for the race between an import and a client or store command | This spec owns the import side and the one description (index, "An import against a change to its client or store"). `importOrder` reads the store's status, the client's status and `shipping_only` again after the insert and decides on those values; the read before the insert is only a fast refusal |
| Ruling 2: a refusal | Stores nothing, uses no dedupe key and may be sent again. To make "stores nothing" true even when a caller catches the error and carries on (a CSV file of many rows), `importOrder` writes inside a savepoint |
| Ruling 3: arrivals during a client pause | Kept, now with the owner's answer |
| Ruling 4: merge order | Slice 1 is its own PR, creates `statuses.ts` and the `client.status_changed` registry entry with no route; slice 3 adds the route. The "whichever is built first" text is gone |
| Channel check | One list, `DIRECT_ORDER_SOURCES`, drives the paid gate, own order numbers and which store a source may use. `createOrderOnce` and the index `orders_org_own_number_key` lose their `shopify` literals |
| Conflict 2 | The read of `skus` names `id` and `status` |
| Conflict 3 | `apps/worker/src/worker.ts`, `apps/web/lib/status.ts` and its test are in the file list; the web table takes its labels from the domain map and keeps only the tones |
| Conflict 4 | Stated in the header and the build plan |
| Existing rows against the new checks | The migration brings hand made rows in line before it adds the checks (later made fail safe, see the PR 114 findings below) |
| Recheck order | Oldest first: `placed_at`, then `id`; the index gained `placed_at` |
| `Canada` as a country | Unchanged; a Follow-up line tells feature 22 to show it as a row error |

One change the plan check did not ask for, made by the same reasoning as its finding (b): the recheck job also takes the client's `ON_HOLD` orders. A release from hold reads the client's status without any lock on the client row, so a release that overlaps an activation could land the order in New with "Client not active" after the job had already listed the New orders, and nothing would recheck it. With held orders in the list, the job's recheck waits on that order's row lock and then decides with the new status. The cost is one extra history row per held order on activation. Runner up: leave it and accept a rare stuck order that the next edit or stock answer would free.

The lock reasoning (which lock waits for which) was first read from Postgres's rules, then tried on PostgreSQL 16 by the main session and by the second opinion (archive cases and the deadlock case). The four tests of AC-14 are the proof, and the build should treat a failing one as a finding against this design, not as a flaky test.

Second opinion (an independent Opus review of the approved spec on PR 114, passed on by the main session, 25 Dec 2026). The owner had approved the spec; these edits close gaps and change no owner answer. Every item was applied; none was judged wrong.

| Finding | What changed |
|---|---|
| A short order that was held, or released during a client pause, or lost and regained its address, came back to Awaiting stock with no event and waited beside stock on the shelf | `order.stock_needed` now follows `stockWanted`: it fires when a command other than the import or a stock answer turns it from false to true, or passes `resetStock` and leaves it true. A repeated short answer writes nothing, so there is no loop (AC-16, AC-18) |
| A fact change on a cancelled or shipped order (a refund, for example) would throw `ILLEGAL_TRANSITION`, roll the fact back and dead letter | One shared helper, `writeOrderFact`: lock the order, write the fact, recheck only from the four early statuses, else save the fact alone (AC-24) |
| A Ready order could keep stock reserved for a product its line no longer names | Cause `sku_mapping` always resets the stock answer, and any change to a line's `sku_id` or `quantity` must pass `resetStock` (AC-17) |
| One bad order would stop the resume job for every order behind it | The job catches a failure per order, carries on, and throws at the end without marking the event handled (AC-19) |
| A request key reused for a different command returned the wrong stored result | A repeat is honoured only when the command and the hold reason match; otherwise `ORDER_REQUEST_KEY_CONFLICT` (AC-11) |
| Smaller points | The guard function is `SECURITY INVOKER` (AC-12). Bad input is recorded as an exception and the cursor passes it, unlike a refusal (Follow-up, features 23 and 24). An unknown or foreign `skuId` and a repeated `sourceLineId` are `ORDER_INPUT_INVALID` (AC-14). A source that is not direct must equal the store's channel (AC-14). A restored product triggers a recheck (Follow-up, spec 0014). `hold` and `cancel` return the stored blockers unchanged, and the table wins over the actor rule (AC-7 and the transition notes). `createTestOrder` moves to slice 1 (AC-23). Slice 3 merges before feature 16 |
| A second hold on a held order was always illegal, so a client's cancellation request on a held order had nowhere to go | Left for the owner, who answered the same day: a cancellation request replaces the reason; every other hold on a held order stays illegal (AC-6, AC-2, AC-20, AC-21). Binding note for feature 20 in Follow-up: whoever declines the request must see the earlier reason |

Notes on how three items were read:
- "A restored product triggers a recheck (feature 14 Follow-up)" was taken as spec 0014, the product catalog (feature 13 in the scope), since that is where archive and restore of a product will live.
- Cause `sku_mapping` always resetting has a cost: a recheck sent for an order whose lines did not change drops it from Ready to New until feature 18 answers again. The spec says so and tells feature 23 to send it only for orders it changed.
- "A source that is not direct must equal the store's channel" ties the two lists `ORDER_SOURCES` and `STORE_CHANNELS` together: a new channel must use the same value in both. The Follow-up for the first new channel says so.

Greptile on PR 114 (25 Dec 2026), both applied:

| Finding | What changed |
|---|---|
| Orders that exist before the migration got an empty `address_problems`, which a later recheck would read as "address complete" | Fail safe: the migration writes the code `not_checked` on them and puts any early status back to New, so they stay blocked until the address is checked. SQL cannot check an encrypted address. New orders keep the default and are always checked at import (AC-5, AC-9) |
| The resume job paged through a list that its own work shrinks | A keyset cursor on `(placed_at, id)`, never an offset, with a test of 250 orders (AC-19) |

A one time check for old orders (`checkStoredAddress`) was drafted here and struck by the main session the same day: nothing in the app could create an order before this feature, so there is nothing to check, and a row made by hand stays blocked until its address is edited (feature 21).

Conflicts found between sources, and how each was settled:

| Conflict | Settled by |
|---|---|
| Blueprint slide 08 statuses against ARCHITECTURE v3 | ADR 0001 and ADR 0002 (owner). This spec is the record the blueprint note asks for, for the status list only; stock issue and void stay with Phase 2 |
| Blueprint "paid or approved terms" against "paid on the channel" | owner answer above, and ADR 0006 item 5 (reworded 25 Dec 2026: the gate is for orders that come from a sales channel) |
| The paid gate, own order numbers and the own number index were keyed on `shopify` | `DIRECT_ORDER_SOURCES` (AC-1, AC-3, AC-13, AC-9) |
| Scope row 15 against issue #4 on the later moves | issue #4 followed; see Follow-up in the spec |
| `ORDER_STATUSES` defined in the db schema against the `AGENTS.md` convention | moved to `packages/domain` (AC-1) |
| Permission table gives `client_admin` the `orders.hold` action | ADR 0006 item 2; ships with feature 20 |
| Call 5 against the owner's pause answer | AC-4 |

## References

**Project sources** (verifiable, in this repo):
- `CLAUDE.md`: rule 3 (status only through `transition()`), rule 4 (statuses, holds and cancels write a note), rule 9 (tenant isolation), rule 11 (imports dedupe), Module ownership
- `ARCHITECTURE.md` sections 7, 8, 8.1 and 13
- `docs/blueprint.md` slides 07, 08 and 13
- ADR 0001 (prepaid only), ADR 0002 (Shipped at label purchase), ADR 0004 (Delivered from tracking), ADR 0006 (Phase 1 owner answers, build order, one migration at a time)
- Spec 0002 (orders, `createOrderOnce`, encrypted ship to), spec 0003 (row level security), spec 0005 (permission table), spec 0006 (`recordAudit`, `emitEvent`, `handleEventOnce`, registries)
- `AGENTS.md`: lists written once in `packages/shared` or `packages/domain`; a new table enables RLS and lists its grants in the same migration; knip and the `@public` tag
- GitHub issues #4, #6, #8, #12, #19
- `docs/scope/oms-core.md`, rows 15 to 24
- `docs/reviews/2026-12-25-wave-1-plan.md` (the wave 1 plan check and the owner's answers at its end)
- PR 114: the independent second opinion on this spec and Greptile's two findings, as passed on by the main session
- Spec 0015 (client and store commands, the other side of the import race); spec 0009 (locking reads of `clients` under a client list scope)

**Practices & standards**:
- Optimistic concurrency with a version number, plus a row lock for the write itself
- Idempotency keys for commands that touch stock
- Transactional outbox, with consumers that tolerate a repeat
- Append only history enforced by grants
- Derived state behind a single writer
- Read the facts again after taking the lock, never before it
- A savepoint around a unit of work that must leave nothing on refusal
