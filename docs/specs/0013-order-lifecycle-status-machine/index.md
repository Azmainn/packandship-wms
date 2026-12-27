# 0013. Order lifecycle and status machine

**Date**: 2026-12-25
**Status**: In Progress

## Summary

This spec sets the one place where an order's status is decided and changed. An order is created once by a shared import step, and after that every status change goes through one pure function (`transition`, a function with no database access) and one writer that saves the new status and a history row together. Whether an order is New, Awaiting stock or Ready to ship is worked out from a short list of checks (the readiness gates), so an order with a failing check never shows as Ready. For building, it means one migration, a small domain module, one writer in the database package, three outbox events and one background job, with no new screen and no HTTP route of its own.

Scope row: feature 15 in `docs/scope/oms-core.md` (GitHub issue #4, gates from issue #8). Build approach: Tracer Bullet. Tier: GA. Two key (a migration plus the status machine), so every PR waits for Ayaz and Alif. Slice 1 is its own PR and holds the only migration; it merges before specs 0014 and 0015 generate theirs.

**Owner basis (Ayaz, 25 Dec 2026)**: an unpaid order from a sales channel waits in New until the store says paid; an order on hold keeps its reserved stock; staff and clients see the same status names; the data model below was confirmed; no recommended call was overruled. Later answers the same day, after the wave 1 plan check (`docs/reviews/2026-12-25-wave-1-plan.md`): when a client is paused only shipping stops, and an order that arrives during the pause reserves no stock until resume (AC-4); pausing a store stops its new orders, which are fetched when it resumes (AC-14); Shopify is only the first channel, so every rule here is written for any channel (AC-3, AC-14). After an independent second review the owner also decided that a cancellation request replaces the hold reason on an order that is already on hold (AC-6). The full list is in [rationale.md](rationale.md), "Decision log". Earlier answers are in ADR 0006.

## Requirements

**User stories**:
- As warehouse staff, I want an order to show as Ready to ship only when it is paid, has a full address, known products, stock and an active client, so that I never pick an order that cannot ship.
- As a supervisor, I want to hold, release and cancel an order with a record of who did it and when, so that nothing moves without a trace.
- As Ayaz (stock and data lane), I want one writer for order status and one history table, so that no feature can change a status on the side.
- As the builder of features 16, 18, 20, 21, 22, 23 and 24, I want one import step and one command entry point, so that every source and every screen behaves the same.
- As a client, I want my orders to stay where they are when my account is paused, so that nothing is lost or reshuffled while shipping is stopped.

**Acceptance criteria**:

- **AC-1**: `packages/domain/src/orders/` holds, written once: `ORDER_STATUSES` (the 10 values of CLAUDE.md rule 4, unchanged), `ORDER_SOURCES`, `DIRECT_ORDER_SOURCES` (`manual`, `csv`: orders we take in ourselves, with no sales channel and no store payment behind them), `OPEN_ORDER_STATUSES` (every status except `SHIPPED`, `DELIVERED`, `CANCELLED`, so 7 values), `EARLY_ORDER_STATUSES` (`NEW`, `AWAITING_STOCK`, `READY_TO_SHIP`, `ON_HOLD`: the only statuses a recheck may act on), `ORDER_STATUS_LABELS`, `HOLD_REASONS` with labels, `READINESS_BLOCKERS` with labels, `ADDRESS_PROBLEMS`, `STOCK_STATES` and `ORDER_COMMANDS` (values in Feature design). `packages/db/src/schema/orders.ts` imports the lists and no longer defines them. A unit test proves the open list equals all statuses minus those three. The lists and labels are also exported from `@pns/domain/browser`. `apps/web/lib/status.ts` takes its `OrderStatus` type and its labels from the domain (`ORDER_STATUS_LABELS`) and keeps only the tones; `ORDER_STATUS_DISPLAY` keeps its shape, and `status.test.ts` compares its keys with the domain's `ORDER_STATUSES`.
- **AC-2**: `transition(order, command)` in `packages/domain` is pure and is the only code that decides a status. A unit test walks every status against every command (10 by 11, so 110 cells): 20 cells are always legal and return exactly the result in the transition table; 1 cell (`hold` from `ON_HOLD`) depends on the current hold reason and is tested for every pair of reasons (AC-6); 6 cells are declared rows (AC-8); the other 83 always throw `IllegalTransitionError` with code `ILLEGAL_TRANSITION` and return nothing. A snapshot test pins the table, so any change shows as a reviewed diff.
- **AC-3**: The gate decision computes the failing gates (blockers) in this fixed order: `unpaid` (the source is not in `DIRECT_ORDER_SOURCES` and `channel_paid` is false; so every sales channel is gated, also one added later, and manual and CSV orders never get it), `address_incomplete` (`address_problems` is not empty), `sku_unmapped` (a line has no `sku_id`, or its SKU is not `active`), `client_inactive` (AC-4), then `stock_pending` or `stock_short` (the client is not shipping only and `stock_state` is `pending` or `short`). No blocker gives `READY_TO_SHIP`. Exactly `[stock_short]` gives `AWAITING_STOCK`. Anything else gives `NEW`. Unit tests cover each gate alone and in pairs. No code in this feature compares a source or a channel with `shopify`.
- **AC-4**: The client gate only stops forward moves. `client_inactive` is added when the client's status is not `active` (so `onboarding`, `paused` and `archived` all fail) and the decision starts from `NEW` or `ON_HOLD`. It is never added when the decision starts from `AWAITING_STOCK` or `READY_TO_SHIP`. So pausing a client moves no order: an order already Ready or Awaiting stock keeps its status and its reserved stock, an Awaiting stock order may still become Ready when stock arrives, and an order imported or released from hold during the pause waits in New with the reason "Client not active" and asks for no stock until the client is active again (owner, 25 Dec 2026). The same holds for an onboarding client. A test pauses a client that has one order in each of New, Awaiting stock, Ready to ship and On hold, runs a `recheck` on each and proves the Ready and Awaiting stock orders do not move back, then imports one more and proves it waits in New.
- **AC-5**: `normalizeShipTo` and `checkAddress` in `packages/domain` are pure. Normalizing trims every field, turns an empty value into none, puts country and state in capitals, maps `USA`, `UNITED STATES` and `UNITED STATES OF AMERICA` to `US`, maps a full state name to its two letter code in any letter case, and writes a 9 digit ZIP as `12345-6789`. The check returns codes from `ADDRESS_PROBLEMS`: `name_missing` (neither name nor company), `address1_missing`, `city_missing`, `region_missing`, `region_invalid` (not one of the 62 USPS codes: 50 states, DC, AS, GU, MP, PR, VI, FM, MH, PW, AA, AE, AP), `postal_code_missing`, `postal_code_invalid` (not 5 digits or ZIP+4), `country_not_us`. Phone and email are never required. The codes name fields and never hold values. The list holds one more code, `not_checked`, which `checkAddress` never returns: only the migration writes it, on orders that existed before this feature (AC-9).
- **AC-6**: `hold` with a reason from `HOLD_REASONS` moves `NEW`, `AWAITING_STOCK` or `READY_TO_SHIP` to `ON_HOLD` and sets `hold_reason`, `held_at` (now) and `held_by` (the transaction's user, or none for the system). One `hold` is legal on an order that is already `ON_HOLD` (owner, 25 Dec 2026): reason `cancellation_requested` over any other reason. The status stays `ON_HOLD`, the reason, time and person are replaced, one event with the new reason is written and the version rises by one; the earlier reason stays in `order_events`. The system may send it too (feature 24). Every other `hold` on a held order is illegal, including any reason over `cancellation_requested` and a second `cancellation_requested`, so a request is never overwritten by a later hold. `release` moves `ON_HOLD` to whatever the gate decision gives, never to a remembered status, and clears the three hold fields. `cancel` moves `NEW`, `AWAITING_STOCK`, `READY_TO_SHIP` or `ON_HOLD` to `CANCELLED`, clears the hold fields, and is final. While an order is `ON_HOLD`, `recheck`, `stock_reserved` and `stock_short` update `stock_state` and the blockers and leave the status alone. A hold changes no stock and emits no event.
- **AC-7**: `release` and `cancel` need a signed in user: issued by the system (a transaction with no user) they throw `IllegalTransitionError` with code `ACTOR_NOT_ALLOWED` and write nothing. `hold`, `recheck` and the stock answers may come from a user or the system. When two refusals apply, the table wins: a `release` or `cancel` from a status the table does not allow throws `ILLEGAL_TRANSITION` whoever sent it, and `ACTOR_NOT_ALLOWED` is thrown only when the move itself is legal.
- **AC-8**: The seven later moves of `ARCHITECTURE.md` section 8 are in the table as declared rows: `claim` (`READY_TO_SHIP` to `PROCESSING`), `label_purchased` (`PROCESSING` to `SHIPPED` or `PARTIALLY_SHIPPED`, and `PARTIALLY_SHIPPED` to `SHIPPED`), `label_voided` (`SHIPPED` to `READY_TO_SHIP`), `delivered` (`SHIPPED` to `DELIVERED`), `rma_created` (`SHIPPED` to `RETURN_IN_PROGRESS`). From its listed status each throws `IllegalTransitionError` with code `TRANSITION_NOT_WIRED`; from any other status it throws `ILLEGAL_TRANSITION`. No code in this feature issues them.
- **AC-9**: One forward only migration adds the `orders` columns, the foreign key to `clients`, the index and the `order_events` table exactly as in the data model, with every check and key listed there, and rebuilds `orders_org_own_number_key` on the direct sources. `order_events` is append only: `pns_app` holds `SELECT` and `INSERT` only, so an update, delete or truncate fails with permission denied. Row level security is on: a scope reads and inserts only rows of its org and its visible clients, and an insert whose `actor_user_id` differs from the transaction's user fails (`42501`). The table is classified as client owned in `schema.test.ts` and passes the catalog test in `rls.test.ts`. The migration writes one `import` event for every order that already exists, and brings existing rows in line before it adds the checks (Data model, "Existing rows"), so it cannot fail on old data. It is fail safe on addresses: an order from before the migration gets `address_problems = '{not_checked}'` and so cannot become Ready until its address is checked by an edit (feature 21). A migration test starts from the migration before this one with an order whose address is incomplete, runs this one, and proves the order is in New with `not_checked` and stays there after a `recheck`.
- **AC-10**: `applyOrderCommand(tx, input)` in `@pns/db` is the only code that writes `orders.status`, `order_version`, the hold fields, `stock_state` and `readiness_blockers` after an order is created. In the caller's transaction it locks the order row (`FOR UPDATE`), reads the gate facts, calls `transition`, and when something changed it updates the order, raises `order_version` by exactly one and inserts exactly one `order_events` row carrying that version. When nothing changed it writes nothing and the version stays. An illegal command throws before any write. An order outside the scope, in another org, or that does not exist throws `OrderNotFoundError` in all three cases. Its read of `skus` names its columns (`id`, `status`) and never selects every column.
- **AC-11**: `applyOrderCommand` takes an `expectedVersion`, required for `release` and optional for the other commands, and an optional `requestKey`. A release must name the version its user saw, so it can never clear a cancellation request that arrived meanwhile (review, 25 Dec 2026). A version that differs from the order's throws `OrderVersionConflictError` carrying the current version and writes nothing. A `requestKey` already stored on an event of that order returns that first event with `repeated: true` and writes nothing, even when the version has moved on, but only when the command type, for a hold its reason, and for a recheck its cause equal those of the stored event (`resetStock` is not stored, so it is not compared). A key used again for a different command throws `OrderRequestKeyConflictError` (`ORDER_REQUEST_KEY_CONFLICT`) and writes nothing. A test sends the same cancel 5 times with one key and finds one event, one audit row and one `order.cancelled` event.
- **AC-12**: The database itself refuses a status change with no history. For the `pns_app` login, a transaction that inserts an order or changes `orders.status` fails at commit with SQLSTATE `PO001` unless the same transaction also inserted an `order_events` row for that order with the matching `to_status` (and, for a change, the matching `from_status`). A test updates a status directly as `pns_app` and proves the commit fails and nothing is kept. The guard function runs with the caller's rights (`SECURITY INVOKER`): as a definer function it would see the table owner as the current user and never fire, and the test is what proves it fires.
- **AC-13**: `importOrder(tx, dp, input)` in `@pns/db` is the one way an order is created, for every source. It parses the input with `importOrderInputSchema`, normalizes and checks the address, creates the order once per `(store_id, source_id)`, writes the `import` event (no `from_status`, `to_status` `NEW`, version 1, the blockers the decision found), one `order.imported` audit row and one `order.imported` outbox event, all in the caller's transaction. A direct source (`DIRECT_ORDER_SOURCES`) gets its number from `nextOrderNumber()` and must send none; every other source must send the store's own order number. A repeat returns the existing order with `created: false` before any refusal is considered, and writes no event, no audit row, no outbox row and uses no order number. A test imports the same order 5 times in a row and 5 times at once and finds one order, one `import` event and one outbox row.
- **AC-14**: What `importOrder` refuses, and what it keeps:
  - (a) It throws `ImportRefusedError` for an unknown or out of scope store (`STORE_NOT_FOUND`), a source that does not fit the store (`SOURCE_STORE_MISMATCH`: a direct source may only go to the client's manual store, and any other source only to a store whose channel equals that source; the code compares the store's channel with `manual` and with the order's own source, never with one named channel), a store whose status is not `active` (`STORE_NOT_ACTIVE`) and an archived client (`CLIENT_ARCHIVED`).
  - (b) A refusal stores nothing. `importOrder` does its writes inside a savepoint (a nested transaction), so no order, no order number and no `(store_id, source_id)` entry is left even when the caller catches the error and carries on with other rows. The same order may be sent again later and is then treated as new.
  - (c) The read before the insert is only a fast refusal. After the order insert, `importOrder` reads again every client and store fact it uses (`stores.status`, `clients.status`, `clients.shipping_only`), refuses on those values, and runs the gate decision on those values. The order's foreign keys to its store and its client make the insert wait for any command of spec 0015 that holds the row `FOR UPDATE`, and make such a command wait for the import.
  - (d) Four tests each hold such a command open in a second transaction, start an import, and let the command commit: a client archive (the import fails with `CLIENT_ARCHIVED`, no order is left), a store pause (it fails with `STORE_NOT_ACTIVE`, no order is left), a client activation (the order is decided as active, with no `client_inactive`), and a shipping only switch (the order is decided under the new mode).
  - (e) A bad input throws `ImportInputError` (`ORDER_INPUT_INVALID`) naming field paths, never values; that includes a country that is still not two capital letters after normalizing (for example `Canada`), because the column cannot hold it, a number sent for a direct source or missing for any other, a `skuId` that does not exist or belongs to another client, and the same `sourceLineId` on two lines. The last two are checked before the insert, so the caller never sees a raw database error.
  - (f) An order for an `onboarding` or `paused` client is accepted and waits in New (AC-4). An order with an incomplete address, an unmatched product or an address outside the US (for example country `CA`) is accepted too and waits in New with its blockers; it is never dropped.
- **AC-15**: For a shipping only client (`clients.shipping_only` true, read at each decision, and at import after the insert) the stock gate always passes and nothing asks for stock. When no gate fails at import, the same transaction writes a second event (`recheck`, cause `imported`, `NEW` to `READY_TO_SHIP`, version 2), so every history starts at New.
- **AC-16**: For a stock control client the stock gate is real from the first day. A valid order waits in `NEW` with exactly `[stock_pending]` until an answer comes. `stock_reserved` sets `stock_state` to `reserved` and moves it to `READY_TO_SHIP`; `stock_short` sets `short` and moves it to `AWAITING_STOCK`; a later `stock_reserved` moves `AWAITING_STOCK` to `READY_TO_SHIP`; a `stock_short` on a Ready order moves it to `AWAITING_STOCK`. An answer equal to the stored state writes nothing, so a repeated `stock_short` cannot start a loop with the event of AC-18. `readOrderForStock(tx, orderId)` locks the order and returns its status, stock state, lines and `stockWanted`: true when the client is not shipping only and the order is `NEW` with exactly `[stock_pending]` or is `AWAITING_STOCK`. Until feature 18 exists nothing answers, and a test plays its part by calling these two functions.
- **AC-17**: Gates other than the client gate stay true for as long as an order is Ready. A `recheck` on a `READY_TO_SHIP` or `AWAITING_STOCK` order whose facts now fail (the address was edited to incomplete, a line lost its SKU, `channel_paid` went false, or `resetStock` was passed) moves it to `NEW` or `AWAITING_STOCK` as the decision says. A `recheck` with cause `edited` always writes an event and raises the version, even when the status stays. A Ready order never holds stock for the wrong product: `transition` sets `stock_state` to `pending` on every `recheck` with cause `sku_mapping`, flag or no flag, and any writer that changed a line's `sku_id` or `quantity` must pass `resetStock`. A test changes the SKU of a line on a Ready order and finds it in New with `[stock_pending]` and one `order.stock_needed`.
- **AC-18**: Outbox events: `order.imported` once per new order; `order.cancelled` once per cancel; `order.stock_needed` when a command turns `stockWanted` (AC-16) from false to true, or passes `resetStock` and leaves it true. Two kinds of command never emit it: the import with its own `recheck` of cause `imported` (`order.imported` already asks), and the stock answers (feature 18 sent them itself). So an order that was short and comes back to Awaiting stock, after a hold and a release, after its client is resumed, or after its address is fixed, asks for stock again and does not wait beside stock on the shelf. Tests: short, hold, release gives exactly one event; short, hold, client pause, release, resume gives exactly one; short, address broken, address fixed gives exactly one; a second `stock_short` gives none. All three carry ids and enums only and start with no route. Slice 1 also adds the registry entry `client.status_changed` (payload `clientId`, `from`, `to`, the last two from `CLIENT_STATUSES`) with no route, for spec 0015 to emit; slice 3 adds its route to `orders.recheck-client`. A reset that is not an edit and arrives while the first answer is still outstanding asks once more and writes no history row (AC-10 speaks of the order and its history, not of this ask).
- **AC-19**: The job `orders.recheck-client` consumes `client.status_changed`. When `to` is `active` it rechecks every `NEW` and `ON_HOLD` order of that client (cause `client_change`), oldest first (by `placed_at`, then `id`), one transaction per order, 100 per page, under a system scope limited to that client. Paging uses a keyset cursor (the next page starts after the last `(placed_at, id)` it saw), never an offset, because rechecked orders leave the list and an offset would skip the ones behind them; a test with 250 waiting orders proves every one is rechecked. Any other `to` does nothing. A second delivery of the same event changes nothing. One bad order does not block the rest: the job catches a failure on an order, carries on with the others, and at the end throws without marking the event handled, so the queue retries it and then dead letters it. A test puts an order that fails in the middle of five and proves the other four moved. A test activates an onboarding client with three waiting orders and proves a shipping only client's orders become Ready, a stock control client's orders each emit one `order.stock_needed` in `placed_at` order, and a held order stays held and loses the reason "Client not active".
- **AC-20**: Audit rows are written in the same transaction for `order.imported` (details `source`), `order.held` (details `reason`; a cancellation request that replaces another reason writes `order.held` again, with the new reason), `order.released` (details `toStatus`) and `order.cancelled` (details `fromStatus`), each with the order as target and its `client_id`. Automatic gate moves and stock answers write `order_events` only.
- **AC-21**: Two commands on the same order never interleave: 20 `hold` commands sent at once on one Ready order give one event and 19 `ILLEGAL_TRANSITION` errors, and the order's version rose by exactly one. A hold and a cancel sent at once both succeed in some order or the second fails cleanly; the history is gap free either way (`order_version` 1, 2, 3 with no repeat). One more test: an address hold and then a cancellation request give two hold events and leave the reason `cancellation_requested`; the same request again is an error; any other reason sent over it is an error.
- **AC-22**: Isolation, proved as `pns_app` under real scopes: a client scope reads the events of its own orders only; a warehouse scope reaches only its warehouses' clients; another org's order answers `OrderNotFoundError`; no scope can update or delete an event.
- **AC-23**: This feature adds no HTTP route, no new screen and no change to the permission table. Its only web edit is `apps/web/lib/status.ts` and its test (AC-1). Exports that only later features call carry the knip tag `@public` with the feature number that will use them. `@pns/db/testing` gains `createTestOrder`, which makes an order through the real functions, for this feature's own tests and those of features 16 to 24. It arrives in slice 1 (New and Ready), because `rls.test.ts` creates an order as `pns_app` and the guard would refuse a direct insert, and it learns each further Phase 1 status in the slice that wires it.
- **AC-24** (since spec 0019 AC-2 it also takes an optional `guard` with the version the person saw and a request key, checked after the lock and before `write`): `writeOrderFact(tx, orderId, write, recheck)` in `@pns/db` is the one way a later feature changes a gate fact of an order (payment, lines, address). It locks the order row first, runs the caller's `write`, and then calls `applyOrderCommand` with the given `recheck` only when the status is in `EARLY_ORDER_STATUSES`. For `CANCELLED` and every later status it saves the fact alone and returns `rechecked: false`, so a refund that arrives for a cancelled or shipped order is stored and never throws `ILLEGAL_TRANSITION`. A test writes `channel_paid = false` on a Ready order (it moves to New), on a cancelled order and on an order set to `SHIPPED` by the test (both keep their status, the fact is saved, no event is written).

## Decision

**Chosen option**: Option 2: a gate decision for the three early statuses, with hold and cancel as commands on top.

`NEW`, `AWAITING_STOCK` and `READY_TO_SHIP` are computed by one pure decision from stored facts each time a fact changes; `ON_HOLD` and `CANCELLED` come only from commands; one writer saves the status and its history row together, and the database refuses a status change that has no history row.

**Implementation skills**: `supabase-postgres-best-practices` (`supabase/agent-skills`, `.agents/skills/supabase-postgres-best-practices/`) for the policies, partial indexes and the constraint trigger · `nestjs-testing` (`nestjs/agent-skills`, `.agents/skills/nestjs-testing/`) for the integration tests on real Postgres.

## Rationale

Reasoning, options and the decision log: see [rationale.md](rationale.md).

## Feature design

**Where the code lives**

| Part | Home |
|---|---|
| Lists, labels, `normalizeShipTo`, `checkAddress`, `readiness`, `transition`, `IllegalTransitionError` | `packages/domain/src/orders/` (`statuses.ts`, `holds.ts`, `address.ts`, `readiness.ts`, `transition.ts`, `index.ts`), exported through `packages/domain/src/index.ts` and `browser.ts` |
| `importOrderInputSchema` | `packages/shared/src/orders.ts` |
| `importOrder`, `applyOrderCommand`, `readOrderForStock`, `writeOrderFact`, the error classes; the existing `createOrderOnce`, `nextOrderNumber` and source id helpers move in | `packages/db/src/orders/` (replaces `packages/db/src/orders.ts`) |
| `order_events` and the new columns | `packages/db/src/schema/orders.ts` plus one migration (the builder takes the next free number) |
| `createTestOrder` | `packages/db/src/testing.ts` |
| Outbox events, audit actions, the job | `packages/shared/src/events.ts`, `audit.ts`, `jobs.ts` |
| Queue and handler for `orders.recheck-client` | `apps/worker/src/queues.ts`, `apps/worker/src/orders-recheck.ts`, registered in `apps/worker/src/worker.ts` |
| Order status type and labels on the web | `apps/web/lib/status.ts`, `status.test.ts` (orders part only) |

Slice 1 creates `packages/domain/src/orders/statuses.ts` with every list of AC-1. Spec 0015 builds on a `main` that holds slice 1 and reuses the lists.

**Lists**

| List | Values (code, then the label people see) |
|---|---|
| `ORDER_STATUS_LABELS` | `NEW` New · `READY_TO_SHIP` Ready to ship · `PROCESSING` Processing · `SHIPPED` Shipped · `DELIVERED` Delivered · `ON_HOLD` On hold · `AWAITING_STOCK` Awaiting stock · `CANCELLED` Cancelled · `PARTIALLY_SHIPPED` Partially shipped · `RETURN_IN_PROGRESS` Return in progress |
| `DIRECT_ORDER_SOURCES` | `manual`, `csv`. Every other value of `ORDER_SOURCES` is a sales channel (today `shopify`) and carries the same value as its store's channel in `STORE_CHANNELS` |
| `EARLY_ORDER_STATUSES` | `NEW`, `AWAITING_STOCK`, `READY_TO_SHIP`, `ON_HOLD` |
| `ADDRESS_PROBLEMS` | the eight field codes of AC-5, plus `not_checked` (written only by the migration) |
| `HOLD_REASONS` | `address_problem` Address problem · `customer_request` Customer request · `cancellation_requested` Cancellation requested · `payment_or_fraud_check` Payment or fraud check · `stock_problem` Stock problem · `client_instruction` Client instruction · `other` Other |
| `READINESS_BLOCKERS` | `unpaid` Not paid on the store · `address_incomplete` Address incomplete · `sku_unmapped` Product not matched · `client_inactive` Client not active · `stock_pending` Waiting for stock check · `stock_short` Not enough stock |
| `STOCK_STATES` | `pending`, `reserved`, `short` |
| `ORDER_COMMANDS` | `import`, `recheck`, `stock_reserved`, `stock_short`, `hold`, `release`, `cancel`, `claim`, `label_purchased`, `label_voided`, `delivered`, `rma_created` |
| `RECHECK_CAUSES` | `imported`, `edited`, `sku_mapping`, `payment`, `client_change` |

The one list `DIRECT_ORDER_SOURCES` drives three rules: the paid gate (AC-3), who gets one of our own order numbers (AC-13), and which store a source may use (AC-14). A new channel is added to `ORDER_SOURCES` only, and is then gated, numbered by its store and kept off the manual store with no other change.

**Data model sketch**

`orders`, new columns:

| Column | Type | Rule |
|---|---|---|
| `hold_reason` | `text NULL` | CHECK in `HOLD_REASONS` |
| `held_at` | `timestamptz NULL` | |
| `held_by` | `uuid NULL` | FK `(held_by, org_id)` to `users (id, org_id)`, `ON DELETE RESTRICT`; none when the system placed the hold |
| `stock_state` | `text NOT NULL DEFAULT 'pending'` | CHECK in `STOCK_STATES`. The order module's own record of the last answer from feature 18. Not read once the order is `CANCELLED` |
| `address_problems` | `text[] NOT NULL DEFAULT '{}'` | CHECK every value in `ADDRESS_PROBLEMS`. Written at import and by address edits (feature 21). A new order is always checked at import, so its `'{}'` means complete; an order from before the migration carries `'{not_checked}'` |
| `readiness_blockers` | `text[] NOT NULL DEFAULT '{}'` | CHECK every value in `READINESS_BLOCKERS`. The gates failing at the last decision |

Checks on `orders`: `(status = 'ON_HOLD') = (hold_reason IS NOT NULL)`; `(hold_reason IS NULL) = (held_at IS NULL)`; `status <> 'READY_TO_SHIP' OR cardinality(readiness_blockers) = 0`; `status <> 'AWAITING_STOCK' OR readiness_blockers = ARRAY['stock_short']`.
New foreign key: `orders_client_fk` `(client_id, org_id)` to `clients (id, org_id)`, `ON DELETE RESTRICT`. It adds no column; it makes every order insert take a key share lock on its client row (AC-14).
Index: `orders_open_by_client_idx` on `(org_id, client_id, placed_at, id) WHERE status NOT IN ('SHIPPED', 'DELIVERED', 'CANCELLED')` (the recheck job, and the open order count of spec 0015).
Rebuilt index: `orders_org_own_number_key`, unique on `(org_id, number)`, is dropped and created again with `WHERE source IN ('manual', 'csv')`, the predicate built from `DIRECT_ORDER_SOURCES`. Today it reads `WHERE source <> 'shopify'`, which would force a second channel's own numbers to be unique per org.

`order_events`, new, client owned, append only:

| Column | Type | Rule |
|---|---|---|
| `id` | `uuid` | PK, default `gen_random_uuid()` |
| `org_id`, `client_id`, `order_id` | `uuid NOT NULL` | FK `(order_id, client_id, org_id)` to `orders (id, client_id, org_id)`, `ON DELETE RESTRICT` |
| `order_version` | `integer NOT NULL` | the order's version after this event; CHECK `>= 1`; unique `(order_id, order_version)` |
| `command` | `text NOT NULL` | CHECK in `ORDER_COMMANDS` |
| `cause` | `text NULL` | CHECK in `RECHECK_CAUSES`; set exactly when `command = 'recheck'` |
| `from_status` | `text NULL` | CHECK in `ORDER_STATUSES`; none exactly when `command = 'import'` |
| `to_status` | `text NOT NULL` | CHECK in `ORDER_STATUSES` |
| `reason_code` | `text NULL` | CHECK in `HOLD_REASONS`; set exactly when `command = 'hold'` |
| `blockers` | `text[] NOT NULL DEFAULT '{}'` | the blockers after the event; a check allows only the known codes, because a wrong value could never be corrected (review, 25 Dec 2026) |
| `actor_kind` | `text NOT NULL` | `user` or `system`, default as in `audit_log` |
| `actor_user_id` | `uuid NULL` | default the transaction's `app.user_id`; FK `(actor_user_id, org_id)` to `users`; CHECK `(actor_kind = 'user') = (actor_user_id IS NOT NULL)` |
| `request_key` | `text NULL` | unique `(order_id, request_key) WHERE request_key IS NOT NULL` |
| `xact_id` | `xid8 NOT NULL` | default `pg_current_xact_id()`; read by the guard |
| `occurred_at` | `timestamptz NOT NULL` | default `now()` |

No `updated_at` (rows never change). Grants: `SELECT, INSERT` to `pns_app`, nothing to `pns_relay`. Policies: `SELECT USING (org_id = app.org_id() AND app.client_visible(client_id))`; `INSERT WITH CHECK` the same plus `actor_user_id IS NOT DISTINCT FROM app.user_id()`.

Relationships: client 1 to N orders (now a direct foreign key); order 1 to N events; user 1 to N events and 1 to N holds. `order_lines` is unchanged. Events are kept forever.

Guard (AC-12): a function `app.order_status_guard()` (`SECURITY INVOKER`, so `current_user` is the login that made the change) and two constraint triggers on `orders`, `DEFERRABLE INITIALLY DEFERRED`, one `AFTER INSERT` and one `AFTER UPDATE OF status` with `WHEN (OLD.status IS DISTINCT FROM NEW.status)`. When `current_user = 'pns_app'` the function raises `PO001` unless a row exists in `order_events` with this `order_id`, `to_status = NEW.status`, `xact_id = pg_current_xact_id()` and, on update, `from_status = OLD.status`. The migrator login is exempt, as it is from row level security, so seed and test setup keep working.

Existing rows: no order could leave `NEW` through the app before this feature, so only rows made by hand can be in another status. SQL cannot check an address, because it is encrypted, so the migration is fail safe instead. Before it adds the checks it does three things to rows that already exist. (1) Every row gets `address_problems = '{not_checked}'`. (2) Every row in `NEW`, `AWAITING_STOCK` or `READY_TO_SHIP` is set to `NEW` with `readiness_blockers = '{address_incomplete}'`, so none of them shows as Ready on an unchecked address. (3) Every `ON_HOLD` row gets `hold_reason = 'other'` and `held_at = updated_at`. Rows in later statuses are left alone. It then inserts one `import` event per existing order (`from_status` none, `to_status` the status the row now has, `order_version` the current version, actor `system`). Such an order leaves `not_checked` only through an address edit (feature 21). Every existing order already has a client through its store, so the new foreign key holds. For information: `select count(*) from orders` on staging says how many rows this touches; 0 is expected, since no order was ever created through the app.

**State transitions** (Phase 1, wired)

| From | `recheck`, `stock_reserved`, `stock_short` | `hold` | `release` | `cancel` |
|---|---|---|---|---|
| `NEW` | gate decision | `ON_HOLD` | illegal | `CANCELLED` |
| `AWAITING_STOCK` | gate decision | `ON_HOLD` | illegal | `CANCELLED` |
| `READY_TO_SHIP` | gate decision | `ON_HOLD` | illegal | `CANCELLED` |
| `ON_HOLD` | stays `ON_HOLD`, facts and blockers updated | stays `ON_HOLD` with the new reason, only for `cancellation_requested` over another reason; otherwise illegal | gate decision | `CANCELLED` |
| `CANCELLED`, `PROCESSING`, `PARTIALLY_SHIPPED`, `SHIPPED`, `DELIVERED`, `RETURN_IN_PROGRESS` | illegal | illegal | illegal | illegal |

The gate decision gives `READY_TO_SHIP`, `AWAITING_STOCK` or `NEW` by AC-3 and AC-4. Before deciding, `stock_reserved` sets `stock_state` to `reserved`, `stock_short` sets it to `short`, and `recheck` with `resetStock` sets it to `pending`. A `recheck` with cause `sku_mapping` sets it to `pending` too (AC-17). An order is created by `importOrder` (no status to `NEW`), not by `transition`.

`hold` and `cancel` do not run the gate decision: they return the order's stored blockers unchanged, and their event carries those. Order of refusals in `transition`: first the table (`ILLEGAL_TRANSITION`), then a declared row (`TRANSITION_NOT_WIRED`), then the actor (`ACTOR_NOT_ALLOWED`).

Declared, not wired (AC-8):

| Command | From | To | Turned on by |
|---|---|---|---|
| `claim` | `READY_TO_SHIP` | `PROCESSING` | features 31, 36, 49. Its spec must check again that the client is `active` |
| `label_purchased` | `PROCESSING` | `SHIPPED` or `PARTIALLY_SHIPPED` | feature 31, which checks the client status again too |
| `label_purchased` | `PARTIALLY_SHIPPED` | `SHIPPED` | feature 31 |
| `label_voided` | `SHIPPED` | `READY_TO_SHIP` | feature 34 |
| `delivered` | `SHIPPED` | `DELIVERED` | the tracking feature of ADR 0004 |
| `rma_created` | `SHIPPED` | `RETURN_IN_PROGRESS` | feature 46 |

**API surface** (functions; this feature has no HTTP route)

| Function | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|
| `transition(order, command)` in `@pns/domain` | `order`: `status`, `holdReason`, `stockState`, `blockers`, `facts` (`source`, `channelPaid`, `addressComplete`, `allLinesMapped`, `clientActive`, `shippingOnly`); `command`: `type`, `actor` (`user` or `system`), `reason` (hold), `cause` and `resetStock` (recheck) | `changed`, `status`, `holdReason`, `stockState`, `blockers` | none (pure) | `IllegalTransitionError`: `ILLEGAL_TRANSITION`, `TRANSITION_NOT_WIRED`, `ACTOR_NOT_ALLOWED` |
| `readiness(facts, from)` in `@pns/domain` | the facts above, the starting status | `blockers`, `target` | none (pure) | none |
| `importOrder(tx, dp, input)` in `@pns/db` | `storeId` (req), `source` (req, one of `ORDER_SOURCES`), `sourceId` (req, 1 to 200), `number` (req for every source outside `DIRECT_ORDER_SOURCES`, not allowed for a direct source), `placedAt` (req), `shipTo` (req, every field an optional string; `country` 2 to 60 characters before normalizing, default `US`), `lines` (1 to 500: `title`, `quantity` 1 to 100000, optional `skuId`, `externalSku`, `sourceLineId`), optional `channelPaid`, `channelPaymentStatus`, `servicePromise`, `tags` | `order`, `created` | the caller's scope (row level security); the caller's route checks `orders.create` | `ImportInputError` `ORDER_INPUT_INVALID`; `ImportRefusedError` `STORE_NOT_FOUND`, `SOURCE_STORE_MISMATCH`, `STORE_NOT_ACTIVE`, `CLIENT_ARCHIVED` |
| `applyOrderCommand(tx, input)` in `@pns/db` | `orderId` (req), `command` (req, without `actor`), `expectedVersion` (req for `release`, else opt; from 1), `requestKey` (opt, 1 to 200, no U+0000) | `order`, `event` (none when nothing changed), `repeated` | the caller's scope; the caller's route checks its own action | `OrderCommandInputError` `ORDER_INPUT_INVALID` (field paths, never values); `OrderNotFoundError` `ORDER_NOT_FOUND`; `OrderVersionConflictError` `ORDER_VERSION_CONFLICT` (`currentVersion`); `OrderRequestKeyConflictError` `ORDER_REQUEST_KEY_CONFLICT`; `IllegalTransitionError` |
| `writeOrderFact(tx, orderId, write, recheck)` in `@pns/db` | `orderId` (req), `write` (req, a function given the locked order row that changes fact columns or lines in `tx`), `recheck` (req: `cause`, optional `resetStock`; the helper resets by itself when a line's SKU or quantity changed) | `order`, `event` (none when nothing changed or no recheck ran), `rechecked` | the caller's scope | `OrderNotFoundError`; whatever `write` throws |
| `readOrderForStock(tx, orderId)` in `@pns/db` | `orderId` | none when not visible, else `order` (`id`, `orgId`, `clientId`, `warehouseId`, `status`, `stockState`, `orderVersion`), `stockWanted`, `lines` (`id`, `skuId`, `quantity`); the row stays locked | the caller's scope | none |
| job `orders.recheck-client` | the relay's event job for `client.status_changed` | log line with the client id and the count moved | system scope for that one client | a failed order is retried by the queue, then dead lettered |

Suggested answers for the features that add routes: `ORDER_NOT_FOUND` 404, `ORDER_VERSION_CONFLICT`, `ORDER_REQUEST_KEY_CONFLICT` and `ILLEGAL_TRANSITION` 409, `TRANSITION_NOT_WIRED` and `ACTOR_NOT_ALLOWED` 409, `ORDER_INPUT_INVALID` and `SOURCE_STORE_MISMATCH` 422, `STORE_NOT_ACTIVE` and `CLIENT_ARCHIVED` 409.

Outbox events (all with `client_id`, routes empty until a consumer adds its queue): `order.imported` `{ orderId, storeId, source }` · `order.stock_needed` `{ orderId }` · `order.cancelled` `{ orderId }`. Slice 1 also registers `client.status_changed` `{ clientId, from, to }` with no route; spec 0015 emits it, and slice 3 here routes it to `orders.recheck-client`.

Audit actions (target type `order`): `order.imported` `{ source }` · `order.held` `{ reason }` · `order.released` `{ toStatus }` · `order.cancelled` `{ fromStatus }`.

**An import against a change to its client or store** (the one description; spec 0015 points here)

- Every order insert takes a key share lock (`FOR KEY SHARE`, taken by the foreign key check) on its store row through `orders_store_fk` and on its client row through the new `orders_client_fk`, and holds both until its transaction ends.
- Spec 0015 owns the other side: each command that changes `clients.status`, `clients.shipping_only` or `stores.status` first locks that row `FOR UPDATE`, which waits for those key share locks and makes a later insert wait for the command.
- So an import and such a command on the same client never overlap. If the command commits first, the insert waits, and the reads after the insert see the new values: a store that is no longer active or an archived client is refused and nothing is kept; a new status or a new mode is the one the decision uses. If the import commits first, the command sees the order: an archive or a shipping only switch counts it and refuses, and an activation's event reaches the recheck job, which finds the order in New.
- This feature does not depend on which of the two key locks an insert takes first. Spec 0015 orders its own locks so that a store command cannot deadlock with an import.
- A plain read before the insert cannot do this job, and a locking read of `clients` returns no rows under a client list scope (spec 0009), so the lock has to come from the foreign key.

**Write steps** (the order matters)

`importOrder`: (1) parse the input; (2) normalize the address and refuse a country that is not two capital letters; (3) open a savepoint; every write below is inside it, and any refusal rolls it back; (4) take the advisory lock on `(store_id, source_id)` and return the existing order if there is one; (5) fast refusal: read the store (`channel`, `status`) and its client (`status`) and refuse `STORE_NOT_FOUND`, `SOURCE_STORE_MISMATCH`, `STORE_NOT_ACTIVE` or `CLIENT_ARCHIVED`; then check that every `skuId` of the input is a SKU of that client (`skus.id`, `skus.client_id`), else `ORDER_INPUT_INVALID`; (6) take the number (the input's, or `nextOrderNumber()` for a direct source) and insert the order (status `NEW`, `address_problems`) and its lines; (7) read again, by plain reads, `stores.status`, `clients.status`, `clients.shipping_only`, and `skus.id` and `skus.status` for the lines; refuse `STORE_NOT_ACTIVE` or `CLIENT_ARCHIVED` on those values; (8) run the gate decision from `NEW` on those values and store the blockers on the order; (9) insert the `import` event (version 1) with those blockers; (10) write the audit row and the `order.imported` event; (11) when the decision found no blocker, call `applyOrderCommand` with `recheck`, cause `imported`.

`applyOrderCommand`: (1) lock the order row, else `OrderNotFoundError`; (2) if `requestKey` is given and an event of this order holds it, return that event with `repeated: true` when its command and hold reason match, else throw `OrderRequestKeyConflictError`; (3) compare `expectedVersion`; (4) read the facts: the order's lines joined to `skus` (columns `id` and `status` only), and `clients.status` and `clients.shipping_only` by a plain read; (5) `transition`; (6) if nothing changed, return; (7) update the order, insert the event, then the audit row and outbox events that the command calls for (AC-18, AC-20).

Job `orders.recheck-client`: (1) parse the event job; if `to` is not `active`, go to step 4; (2) read the ids of the client's `NEW` and `ON_HOLD` orders, 100 per page, ordered by `placed_at` then `id`, each page starting after the last `(placed_at, id)` of the page before (a keyset cursor, never an offset); (3) for each id, one transaction: `applyOrderCommand` with `recheck`, cause `client_change`; an order that was cancelled or is gone by then is skipped; any other failure is caught, logged with the order id, counted, and the loop goes on; (4) if any order failed, throw now, without the mark, so the queue delivers the event again; else in a last transaction record the event with `handleEventOnce` and an empty function. The work comes before the mark on purpose: a crash repeats harmless rechecks instead of losing them. Held orders are in the list so that one released at the very moment of the activation is not missed: the job's recheck waits for that release on the order's row lock and then decides with the new client status.

`writeOrderFact`: (1) lock the order row, else `OrderNotFoundError`; (2) run `write`; (3) if the status is in `EARLY_ORDER_STATUSES`, call `applyOrderCommand` with the `recheck` and return its result with `rechecked: true`; (4) else return the order with no event and `rechecked: false`.

**Value sourcing**

| Action | Value | Source |
|---|---|---|
| import | `org_id`, `client_id`, `warehouse_id` | the store row and its client (spec 0002), never the input |
| import | `number` | the input for every source outside `DIRECT_ORDER_SOURCES`; `nextOrderNumber()` (spec 0002) for a direct source |
| import | whether the source fits the store | a direct source needs `stores.channel = 'manual'`; any other source needs `stores.channel` equal to `input.source` |
| any command | whether to emit `order.stock_needed` | `stockWanted` before and after the command, the command's type and cause, and its `resetStock` |
| hold on a held order | whether it is legal | `orders.hold_reason` (the current reason) against the command's `reason` |
| repeated key | whether the repeat matches | `order_events.command` and `order_events.reason_code` of the stored event against the new command |
| fact write | whether to recheck | the locked order's status against `EARLY_ORDER_STATUSES` |
| one time address check | the address | the order's encrypted ship to columns through `decryptShipTo` (spec 0002) |
| recheck job | where the next page starts | the `(placed_at, id)` of the last order of the page before |
| import | `address_problems` | `checkAddress(normalizeShipTo(input.shipTo))` |
| import | stored ship to fields | the normalized address, through `encryptShipTo` |
| import | `channel_paid`, `channel_payment_status` | input; false and none when absent. What counts as paid is decided by each channel's own feature (feature 23 for Shopify) |
| import | facts for its decision and its refusals | `stores.status`, `clients.status`, `clients.shipping_only`, read after the order insert |
| any decision | `unpaid` | `orders.source` against `DIRECT_ORDER_SOURCES`, and `orders.channel_paid` |
| any decision | `address_incomplete` | `orders.address_problems` (no decryption) |
| any decision | `sku_unmapped` | `order_lines.sku_id` and `skus.status` of the order's lines |
| any decision | `client_inactive` | `clients.status` read in the same transaction, and the order's status before the command |
| any decision | shipping only | `clients.shipping_only` read in the same transaction |
| any decision | stock gate | `orders.stock_state`, changed only by `stock_reserved`, `stock_short` and `resetStock` |
| any command | `actor` | `user` when the transaction's `app.user_id` is set, else `system` |
| any event | `order_version` | `orders.order_version + 1` under the row lock; 1 for the import |
| any event | `actor_kind`, `actor_user_id`, `xact_id` | column defaults |
| any event | `occurred_at` | the clock after the order row is locked, so a later version never carries an earlier time |
| hold | `held_by` | the transaction's `app.user_id`; `held_at` is the same time as the event's `occurred_at` |
| hold | `reason_code` | the command's `reason` |
| stock read | `stockWanted` | client not shipping only, and the order is `NEW` with exactly `[stock_pending]` or is `AWAITING_STOCK` |
| import | `order.imported` payload and audit row | `orderId` and `client_id` from the new row; `storeId` and `source` from the input |
| recheck job | the client and org | the event job's `clientId` and `orgId`; `to` from its payload |
| recheck job | the order it takes first | `orders.placed_at`, then `orders.id` |
| labels | status, hold and blocker names | the label maps in `packages/domain/src/orders/` (owner, 25 Dec 2026: same names for all); the web keeps only the tones |

**Key invariants**
- A status changes only through `transition`, written only by `applyOrderCommand` or `importOrder`, with one event in the same transaction; the database guard backs this for the app login.
- `order_version` equals the highest `order_events.order_version` of the order, and versions have no gaps.
- `READY_TO_SHIP` means no blocker at the last decision; `AWAITING_STOCK` means only `stock_short`.
- `ON_HOLD` exactly when a hold reason is stored; one hold at a time. A cancellation request may replace another reason; nothing replaces a cancellation request.
- `CANCELLED` is final in Phase 1.
- A client that is not active stops forward moves only; it never moves an order back.
- One order per `(store_id, source_id)`; a repeat writes nothing; a refused import leaves nothing.
- No order is committed for an archived client or for a store that is not active.
- A direct source lives only on the manual store and carries one of our own numbers; a channel source lives only on a store of its own channel and carries the store's number.
- No other module writes `orders` or `order_events`. Code that changes a gate fact on an order (features 21, 23, 24) lives in `packages/db/src/orders/` and goes through `writeOrderFact`: lock the order first, write the fact, recheck only from the four early statuses, and for `CANCELLED` and later statuses save the fact alone.
- A change to a line's `sku_id` or `quantity` always resets the stock answer; a Ready order never holds stock for another product or quantity than its lines say.
- An order that wants stock has asked for it: every way into that state emits `order.imported` or `order.stock_needed`, or is itself an answer from feature 18.
- An address nobody checked never counts as complete.
- Lock order: the order row first, then anything else (stock rows in feature 18).

**Security model**
- No route, so no new action. The functions run inside the caller's `withScope` transaction, and row level security limits them to the caller's org and visible clients; anything else is "not found".
- Who may hold, release, cancel or import is checked by the routes of features 16 and 20 against the permission table. ADR 0006 item 2 (client admin leaves `orders.hold`) ships with feature 20.
- The actor on events and audit rows comes from the transaction, never from a parameter, and the insert policy rejects a forged one.
- Events hold ids, codes and field names only. Customer details stay encrypted on the order and are never decrypted by a decision.
- A client scope can read its own orders' events at the database layer; what a client sees of the history is decided by the read shape in feature 19.

**Configuration required**: none. No new environment variable or credential.

**Critical test scenarios**
- Happy path: import a manual order for a shipping only, active client and find `NEW` then `READY_TO_SHIP`, two events, one audit row, one outbox row, verifies **AC-13**, **AC-15**, **AC-20**.
- Table: every status against every command, plus the snapshot, verifies **AC-2**, **AC-6**, **AC-7**, **AC-8**.
- Gates: each blocker alone and in pairs; an unpaid channel order waits, a manual or CSV order never gets `unpaid`, and a source added to `ORDER_SOURCES` in the test is gated without another change, verifies **AC-3**. Address cases (full name of a state, 9 digit ZIP, military code, Canada), verifies **AC-5**, **AC-14**.
- Source and store: a manual order sent to a channel store and a channel order sent to the manual store are both refused; an unknown `skuId`, another client's `skuId` and a repeated `sourceLineId` are bad input; a channel order without a number and a manual order with one are bad input; two channel orders with the same number in one org are both kept, verifies **AC-14**, **AC-13**, **AC-9**.
- Refusal leaves nothing: after a refused import the caller's transaction commits other work; no order, no number and no key of the refused order exists, and sending it again after the store is active creates it, verifies **AC-14**.
- Races: the four held commands of AC-14 (d), verifies **AC-14**, **AC-15**.
- Pause: one order in each of the four early statuses, pause the client, nothing moves; import during the pause waits in New and asks for no stock; resume moves it, oldest first, verifies **AC-4**, **AC-19**.
- Stock port: valid order waits with `[stock_pending]`; fake answers move it to Ready, to Awaiting stock and back; answers on a held order keep it held, verifies **AC-16**, **AC-6**.
- Falling back: a Ready order with a fact that now fails moves to New; `edited` always writes an event; a changed SKU on a Ready order resets its stock, verifies **AC-17**.
- Asking again: short then hold then release; short, hold, pause, release, resume; short, address broken then fixed; each gives exactly one `order.stock_needed`, and a repeated `stock_short` gives none, verifies **AC-18**, **AC-16**.
- Facts on finished orders: a payment change on a cancelled and on a shipped order is saved, throws nothing and writes no event, verifies **AC-24**.
- Old orders: an order from before the migration with an incomplete address is in New with `not_checked` and cannot become Ready, verifies **AC-9**.
- Resume job: one failing order among five (four move, the job fails, the event is not marked, a second run moves nothing more); 250 waiting orders are all rechecked, verifies **AC-19**.
- Hold over hold: an address hold then a cancellation request (two hold events, reason replaced, two `order.held` audit rows); the request again, and another reason over it, are errors, verifies **AC-6**, **AC-21**, **AC-20**.
- Duplicates: the same import 5 times in a row and at once; the same cancel 5 times with one key; a hold sent with a key a cancel already used is a conflict, verifies **AC-13**, **AC-11**.
- Concurrency: 20 holds at once; hold against cancel, verifies **AC-21**, **AC-10**.
- Guard and append only: direct status update as `pns_app` fails at commit; update and delete of an event fail; the migration runs on a database that holds hand made `ON_HOLD` and `AWAITING_STOCK` rows, verifies **AC-12**, **AC-9**.
- Auth and isolation: client scope, warehouse scope, another org, forged actor, verifies **AC-22**, **AC-9**.
- Lists and exports: open list test, schema imports, the web status table and its test, knip clean, `createTestOrder`, verifies **AC-1**, **AC-23**.

## Build plan

Tracer Bullet: a thin thread from import to Ready first, then the commands, then the stock port and the job. One migration only, in slice 1, because migrations merge one at a time (ADR 0006 item 9).

**Slice 1 is its own PR and merges first.** It takes the first migration slot of the wave; spec 0015's builder starts from a `main` that holds it (the lists, the foreign key, the index, `importOrder` and the `client.status_changed` entry). Slices 2 and 3 carry no migration and follow as one or two PRs. Slice 3 (and so slice 2) merges before the build of feature 16 starts.

Slice 1, the thread (import to Ready for a shipping only client):
1. Create `packages/domain/src/orders/` with every list and label of AC-1, including `DIRECT_ORDER_SOURCES`; move `ORDER_STATUSES` and `ORDER_SOURCES` out of the db schema; export the browser safe parts; point `apps/web/lib/status.ts` and its test at the domain lists and labels, satisfies **AC-1**.
2. `normalizeShipTo` and `checkAddress` with unit tests, satisfies **AC-5**.
3. `readiness` and `transition` for `recheck` only, with the paid gate on the direct source list and the client gate rule, satisfies **AC-3**, **AC-4**.
4. The migration: new `orders` columns, the fail safe fix of existing rows (`not_checked`) with its migration test, the checks, `orders_client_fk`, `orders_open_by_client_idx`, the rebuilt `orders_org_own_number_key`, `order_events`, grants, policies, the guard function and triggers, the event backfill; update `schema.test.ts` and `rls.test.ts`, satisfies **AC-9**, **AC-12**.
5. `packages/db/src/orders/`: move the existing helpers in; in `createOrderOnce` replace the `shopify` literal union and the rule "only Shopify orders bring their own number" with `ORDER_SOURCES` and `DIRECT_ORDER_SOURCES`; add the error classes and `applyOrderCommand` (lock, facts, transition, write, event), satisfies **AC-10**, **AC-13**.
6. `createTestOrder` in `@pns/db/testing` for New and Ready, and move the tests that insert an order as `pns_app` (`rls.test.ts`) onto it, satisfies **AC-23**, **AC-12**.
7. `importOrderInputSchema`, `importOrder` with its savepoint, the source and store rule, the reads after the insert, the `order.imported` event and audit action, the `client.status_changed` registry entry with no route, and the refusal and race tests, satisfies **AC-13**, **AC-14**, **AC-15**, **AC-18**, **AC-20**.

Slice 2, the commands:
8. `hold` (with the one legal hold over a hold), `release`, `cancel`, the actor rule and the order of refusals in `transition`; hold fields in the writer; audit actions `order.held`, `order.released`, `order.cancelled`; the `order.cancelled` event, satisfies **AC-6**, **AC-7**, **AC-18**, **AC-20**.
9. `expectedVersion` and `requestKey` (with the match rule), with the repeat and concurrency tests, satisfies **AC-11**, **AC-21**.
10. The full table test, the declared rows and the snapshot, satisfies **AC-2**, **AC-8**.

Slice 3, the stock port and the job:
11. `stock_reserved`, `stock_short`, `resetStock` (always on for cause `sku_mapping`), `readOrderForStock`, the `order.stock_needed` rule on `stockWanted`, `writeOrderFact`, and the falling back and asking again tests, satisfies **AC-16**, **AC-17**, **AC-18**, **AC-24**.
12. The `orders.recheck-client` job: its entry in `jobs.ts`, its queue in `queues.ts`, its handler registered in `apps/worker/src/worker.ts`, the keyset paging, the route on `client.status_changed`, and the tests with a failing order and with 250 orders, satisfies **AC-19**, **AC-4**, **AC-18**.
13. Isolation tests under real scopes, the last statuses of `createTestOrder`, the `@public` tags, a last check that no route or policy row changed, satisfies **AC-22**, **AC-23**.

## Consequences

**Positive**:
- One writer and one history table; no feature can move an order on the side, and the database refuses it for the app login.
- An order shown as Ready has passed every gate at its last decision, and the reasons an order is not Ready are stored codes any list can filter on.
- Sources share one import step, so a duplicate is caught the same way everywhere.
- A new sales channel is one new value in `ORDER_SOURCES`: it is gated on payment, numbered by its store and kept off the manual store with no rule rewritten.
- Features 16 to 24 get fixed contracts: three events, two functions to call, one helper for tests.
- Pausing a client is cheap and safe: nothing is rewritten.

**Negative / tradeoffs**:
- Until feature 18 ships (wave 3), an order of a stock control client cannot reach Ready. Feature 16 (wave 2) must show its thread with a shipping only client, or wait for 18 (ADR 0006, build order).
- Events sent before feature 18 exists have no route and are marked sent. Feature 18 must sweep the orders already waiting when it first deploys.
- A Ready order of a paused client stays in the Ready list. Nothing in Phase 1 stops work on it; the stop arrives with the claim and label steps in Phase 2, which must check the client status again.
- An order that arrives while its client is paused or onboarding reserves no stock and shows "New, Client not active" until the client is active. Stock is per client, so no other client is affected.
- Blockers and status are stored, not computed on read, so they are only as fresh as the last decision. Every code path that changes a fact must end with a `recheck`; one that forgets leaves a stale order.
- One hold at a time. A cancellation request takes the place of the reason an order was held for; the earlier reason is then only in the history, and whoever declines the request must look there (feature 20). Any other second reason on a held order is a note, not a second hold.
- The version rises with every event, so a claim that checks versions (Phase 2) also fails after an unrelated hold and release. That is safe but stricter than needed.
- Every order insert now takes a key share lock on its client row. An import waits while that client or store is being changed by a command of spec 0015, and such a command waits for imports in flight. Both are short. The locks were tried with two sessions on PostgreSQL 16 for a client archive and a store archive, before any code existed; the four tests of AC-14 are the proof on the real code.
- A refused import is not remembered. A caller that pulls orders with a cursor must not move the cursor past a refused order, or the order is lost until a catch up (features 23 and 24). An order that is bad input is the opposite case: it can never succeed as sent, so the caller records it as an exception and moves on.
- A recheck with cause `sku_mapping` drops a Ready order back to New until feature 18 answers again, also when its lines did not really change. Feature 23 should send it only for orders whose lines it changed.
- An order coming back to Awaiting stock asks feature 18 again even when 18 still has it in its waiting line. The second ask is harmless, and 18 must treat it so.
- An order from before the migration stays blocked until someone runs the one time address check or edits its address. Staging should hold none.
- When a client becomes active, every held order of that client gets one more history row that only drops the reason "Client not active".
- The guard exempts the migrator login, so seed and fixtures can still write any status.
- No new screen: the first check by a person on staging comes with feature 16.

**Neutral**:
- `packages/db/src/orders.ts` becomes a folder; imports from `@pns/db` stay the same.
- A new SQLSTATE `PO001` and a new worker queue; `pnpm db:migrate` creates the queue.
- Existing tests that insert orders as `pns_app` must go through `createTestOrder`.
- `apps/web/lib/status.ts` is shared with spec 0015 (its stores part); this feature edits the orders part only.

## Follow-up

- [ ] Scope row 15 says every section 8 transition works. Read it as: the moves before a label are wired, the later seven are declared (issue #4 says the same). The main session edits the row.
- [ ] Feature 18: consume `order.imported`, `order.stock_needed`, `order.cancelled`; answer only through `stock_reserved` and `stock_short` in the transaction of its reservation; lock the order first; sweep waiting orders on first deploy; decide whether a held order in Awaiting stock keeps its place in line; sort its own waiting line if it needs an order other than `placed_at`.
- [ ] Features 20 and 24, from the reviews (25 Dec 2026): the note row of `CLAUDE.md` rule 4 needs one shared home in `packages/db/src/orders/`, because a hold by the system passes no route; request keys start with the caller's name, because users and the system share one key space per order; a second cancellation request answers `ILLEGAL_TRANSITION` and means "already asked"; several orders in one transaction are locked in one fixed order, by id; a release that gets `ORDER_VERSION_CONFLICT` reads the order again and asks the user.
- [ ] Feature 18: a repeated ask is harmless and must be treated so; its first deploy needs a list of the orders that want stock; a hold or a fall back to New sends no signal, so the reservation stays until a cancel.
- [ ] Feature 20: routes for hold, release, cancel and the cancellation request; the note row in the same transaction; the rule that "Other" needs a note; a cancellation request on a held order replaces the reason (AC-6), and this is binding for that spec: when staff decline the request they must be shown the earlier hold reason from the history, because a problem no gate checks (a payment or fraud check, for example) may still be open, and that spec decides whether declining puts the earlier hold back or releases the order; the permission change of ADR 0006 item 2; a cancel reason list if the owner wants one.
- [ ] Feature 21: edits go through `writeOrderFact` and end with `recheck` cause `edited`, with `resetStock` whenever a line's `sku_id` or `quantity` changed; an address edit replaces `not_checked` with the real codes; decide when the reservation of a held order with edited items is brought in line.
- [ ] Input limits of `importOrder`, set in slice 1 (25 Dec 2026; anything outside is `ORDER_INPUT_INVALID`): no U+0000 in any text; `number` 1 to 200; `placedAt` from 2000 to 2100; each address field 1,000; line `title` 1 to 2,000, `externalSku` 500, `sourceLineId` 1 to 500; `channelPaymentStatus` 200; `servicePromise` 500; at most 1,000 tags of 500 each. Address fields are left out when empty, never `null`.
- [ ] Features 22, 23 and 24: always send a line title. When the source has none, send the SKU or a fixed text, because an empty title is bad input and the order could never be imported.
- [ ] Feature 22: commit a long file in batches. Each import holds a lock and a savepoint until its transaction ends.
- [ ] Feature 23: decide how a US territory sent as the country (`PR`, `GU`, `VI`) becomes a US address. Until then such an order waits in New with `country_not_us`.
- [ ] Feature 22: a country the file gives as a name (`Canada`) is bad input here; show it as a row error in the preview and the error file.
- [ ] Features 23 and 24: a pull cursor never passes an order that `importOrder` refused, and a store's resume or reconnect starts a catch up that fetches what was refused or missed meanwhile; an order that is bad input (`ORDER_INPUT_INVALID`) is recorded as an exception for staff and the cursor passes it; SKU matching goes through `writeOrderFact` with cause `sku_mapping`, which always resets the stock answer, and only for orders whose lines it changed; payment changes go through `writeOrderFact` too, so a refund on a cancelled or shipped order is stored without a recheck; a storefront cancel on a held order may use the hold over hold of AC-6; feature 23 sets a store `active` before its first import; what counts as paid for a partly paid or authorized order on each channel; whether a storefront cancel becomes a cancellation request; fact writers for payment and SKU matching in `packages/db/src/orders/`.
- [ ] Features 31, 36, 49: check `clients.status = 'active'` again at claim and at label purchase; define the moves section 8 lacks (unclaim, hold or cancel from Processing, void from Partially shipped).
- [ ] Feature 46: Delivered to Return in progress, and how a return ends.
- [ ] Spec 0015 (its side of the contract in "An import against a change to its client or store"): every command that changes `clients.status`, `clients.shipping_only` or `stores.status` locks that row `FOR UPDATE` before it reads or counts; it emits `client.status_changed` with `{ clientId, from, to }` and reuses the registry entry of slice 1; its end to end race test calls the merged `importOrder` and expects `STORE_NOT_ACTIVE` or `CLIENT_ARCHIVED`.
- [ ] The first channel after Shopify: add the same value to `ORDER_SOURCES` and `STORE_CHANNELS` (the import compares the two) and their checks in one small migration; nothing else in this feature changes.
- [ ] Spec 0014 (products): it has no archive yet. When archive and restore of a product arrive, each ends with a recheck of the open orders that carry the product, so a restored product lets its waiting orders move again.
- [ ] Spec 0002 calls the unmatched product check "a readiness gate in feature 16"; `/sync` can correct it to feature 15.
- [ ] `AGENTS.md`: add the order rules (one writer, facts end with a recheck, `createTestOrder`, no comparison with a named channel) at `/sync`.
