# 0021. Stock reservations and Awaiting stock

**Date**: 2026-12-27
**Status**: Accepted (Ayaz, 27 Dec 2026)

## Summary

Today an order of a client with stock control waits in New with "Waiting for stock check", because nothing answers that check. This spec builds the answer: a background job sets stock aside for the order (a reservation, which lowers what other orders can take and leaves the count on the shelf alone) and moves it to Ready to ship, or to Awaiting stock when the shelf can't fill it. Later the same code gives the stock back on a cancel, fills waiting orders when stock arrives, and takes stock back from the newest orders when a correction leaves less on the shelf than was promised. For building, it means one migration with one table, one writer beside the stock ledger, two worker queues with two sweeps, three read shapes that grow, and small additions to the Stock tab and the order drawer. No new route and no new permission.

**Owner basis (Ayaz, 27 Dec 2026, ADR 0006 "Answers for wave 3")**: ship what can ship. An order takes stock only when all its items are there; an order that can't be filled is skipped, holds nothing and keeps waiting (Q1 A). Orders never take safety stock (Q2 A). The `reservations` table was confirmed as shown (Q3). No recommended call was overruled. Settled earlier and built on here: stock control is the default and shipping only skips the reservation (ADR 0006 item 4); a hold keeps its stock, an unpaid order waits, a paused client's orders keep their stock (spec 0013); a correction below what is reserved is never refused (spec 0017). The full list is in [rationale.md](rationale.md), "Decision log".

Scope row: feature 18 in `docs/scope/oms-core.md`, wave 3. Lane: Ayaz. Build approach: Tracer Bullet. Tier: GA. Four PRs, all two key (`packages/db/`, `apps/worker/`, `apps/api/src/stock/`): each waits for Ayaz and goes on the Owed list of ADR 0006 for Alif. The first PR (the worker's error cleaning) needs nothing and can start at once. Slice 1 holds the one migration. Slice 3 starts from a `main` that holds slice 2 of spec 0019 (the order drawer) and slice 1 of spec 0020.

## Requirements

**User stories**:
- As warehouse staff, I want an order to show as Ready to ship only when its units are set aside, so that I never pick for an order whose stock went to another one.
- As a supervisor, I want waiting orders to move by themselves when stock arrives, oldest first, so that nobody has to look for them.
- As a supervisor, I want to see on an order which product is short and by how much, so that I know what to bring in.
- As a client user, I want to see how many of my units are on hand, reserved and available, and nobody else's.
- As Ayaz (stock lane), I want one writer for reservations, one lock order and the database refusing a reservation beyond what is available, so that two orders can never both get the last unit.
- As the owner, I want a lost background message to heal by itself, so that no order waits beside stock on the shelf.
- As the builder of features 20, 21, 23 and 31, I want fixed contracts (three order events in, one function that settles an order, one event out), so that cancels, edits and labels add rows and not rework.

**Acceptance criteria**:

- **AC-1 (the worker cleans its errors, first PR)**: The cleaner of failed queries moves from `apps/api/src/observability/query-error.ts` to `packages/db/src/query-error.ts`, with its test, and is exported from `@pns/db`; the API imports it from there and behaves as before. Every handler given to `boss.work` in `apps/worker/src/` runs through one wrapper, `cleanHandler` (`apps/worker/src/clean-handler.ts`), which passes whatever the handler throws through `withoutQueryValues` before pg-boss stores it, and throws it on. A test makes a job fail with a query error that carries values and with a PostgreSQL error that carries `detail`, and finds neither a value nor the detail in `pgboss.job.output`, while the SQLSTATE and the constraint name are still there. The stricter rule of PR 132 holds: an error counts as PostgreSQL's only by its shape (`severity` plus a five character `code`) or when it stands right behind a query error, and an object with a `code` alone is left as it is. A test fails when a `boss.work` call in `apps/worker/src/` (test files aside) does not use the wrapper.
- **AC-2 (table and migration)**: One forward only migration (0016, see Build plan) creates `reservations` as in the data model, with row level security, its policies and its grants in the same file; adds the unique key `order_lines_id_order_id_key` (the index `order_lines_sku_idx` comes from spec 0020's migration 0014); creates the trigger `app.reservation_guard()` and the functions `app.orders_to_settle()` and `app.stock_reservation_differences()`, and grants `EXECUTE` on those two to `pns_relay` only. The catalog tests (`schema.test.ts`, `rls.test.ts`) list `reservations` as client owned and pin its grants: `pns_app` holds `SELECT`, `INSERT` and `UPDATE (status, release_reason, released_at)`; `pns_relay` holds nothing.
- **AC-3 (the database holds the rules)**: As `pns_app`: `DELETE` and `TRUNCATE` on `reservations` fail with `permission denied`; so does an `UPDATE` of any other column than the three granted. An update of a released row changes no row. An update that leaves a row `active`, and an insert with status `released`, are refused by the policy (`42501`). A second active row for one order line fails with a unique violation (`23505`, `reservations_one_active_per_line`). A row whose line belongs to another order, or whose product belongs to another client, fails with a foreign key violation (`23503`). A quantity of 0, and a released row without a reason or a time, each fail a check (`23514`). An insert that takes the active total of a product in a warehouse above its sellable on hand less its safety stock fails with SQLSTATE `PS002`. A row whose product, quantity or warehouse differs from its order line and its order fails with `PS003`. A read from another client's scope returns no row.
- **AC-4 (one writer)**: `packages/db/src/stock/reservations.ts` is the only code that inserts into or updates `reservations`. A test fails when a file outside `packages/db/src/stock/` (test files aside) writes the table. Its exports are those of the function surface in Feature design.
- **AC-5 (an order gets its stock)**: An order of an active client with stock control whose other checks pass is imported, and its `order.imported` event reaches the job `stock.settle-order`. When every product of the order has enough available units, one transaction writes one active row per order line (the line's product and quantity, the order's warehouse), sends `stock_reserved`, and the order is `READY_TO_SHIP` with `stock_state` `reserved` and one new `order_events` row. On hand does not change, no stock movement and no audit row is written.
- **AC-6 (all or nothing)**: When one product of the order lacks units, no row is written for any of its lines, and the answer is `stock_short`: the order is `AWAITING_STOCK` with exactly `[stock_short]`. Quantities of one product on several lines are added up before the comparison. Tests: an order for product X (on the shelf) and product Y (not there) holds nothing, and a later order for X alone gets X; an order for 8 with 5 available stays in Awaiting stock and the 5 stay available.
- **AC-7 (what is available)**: Available units of a product in a warehouse are its sellable on hand (`readSellableOnHand`), less the quantity of its active reservations there, less the product's `safety_stock`, and never count as less than zero. `availableUnits` in `packages/domain/src/stock/` is the one definition, with unit tests. Stock in a `quarantine` location is not available. With 5 on hand and safety stock 5, an order for 1 goes to Awaiting stock.
- **AC-8 (the last unit)**: Two orders for the last unit of a product, settled at the same moment, give one active reservation and one Ready order; the other order is in Awaiting stock. The test runs 50 times and never sees `PS002`, a deadlock or two Ready orders. A second test settles, 50 times, two orders that each name the same two products in opposite line order, and never deadlocks.
- **AC-9 (who gets no reservation)**: The case of AC-16 aside, settling writes no row and sends no answer for: an order of a shipping only client; an order with another failing check (not paid, address incomplete, product not matched, client not active), which is how an unpaid order waits without stock; an order on hold that holds no stock; and an order in a status after the early four. Such an order is settled when spec 0013 makes it ask (`order.stock_needed`).
- **AC-10 (repeats)**: The same event delivered 5 times gives one set of rows and one order event. A later ask for an order that is Ready with rows that match its lines writes nothing. An ask for an order that is still short writes nothing: no row, no event, the version stays.
- **AC-11 (a cancel gives the stock back, once)**: When `order.cancelled` is handled, every active row of the order becomes `released` with reason `order_cancelled` and its time, in one transaction, with one `stock.released` event per distinct product. Five deliveries release once. The freed units then go to the oldest waiting order that they fill (AC-14). A cancel of an order without rows writes nothing.
- **AC-12 (a hold keeps its stock)**: A hold on a Ready order changes no row, and its release brings it back to Ready with the same rows and no new ask. An order on hold without stock gets none while it is held, also when stock arrives; after its release it asks and is settled like any other order.
- **AC-13 (changed items give the stock back)**: `applyOrderCommand` (spec 0013) gains one case: a recheck that resets the stock answer of an order whose stored answer was `reserved`, and that leaves the order not wanting stock, also emits `order.stock_needed`. Settling an order whose items changed releases its rows with reason `order_changed`; when the order wants stock it then reserves for the new lines, or answers short. An order that falls back to New for its payment or its address, with no reset, keeps its rows and returns to Ready without asking. Test: a Ready order loses the product of one line; its rows are released, and another waiting order gets the units.
- **AC-14 (stock arrives)**: The job `stock.settle-sku` handles `stock.changed`, `stock.released` and `sku.updated` (only when its `changedFields` holds `safety_stock`). When the product has free units it settles the orders of that client in Awaiting stock that have a line of the product, oldest first (`placed_at`, then `id`), one transaction per order, paged by a keyset cursor. An order that still can't be filled is skipped and holds nothing. It stops when no unit is free. Tests: 5 units arrive while three orders wait for 8, 3 and 3 units, oldest first; the second becomes Ready, the first and the third stay, and 2 units stay available. 250 waiting orders of one unit and 250 arriving units give 250 Ready orders. A waiting order of a paused client becomes Ready (spec 0013 AC-4). Lowering a product's safety stock fills its waiting orders; a `sku.updated` for another field does nothing.
- **AC-15 (the shelf holds less than was promised)**: A correction is never refused because of reservations (spec 0017). When afterwards the active reservations of a product exceed its sellable on hand, `stock.settle-sku` takes stock back before it fills anything: the order placed last among those that hold the product (`placed_at` descending, then `id`), on hold or not, loses all its active rows with reason `stock_short` and gets the answer `stock_short`; then the next, until the reservations fit the shelf. A Ready order is then in Awaiting stock, an order on hold stays on hold, and each of its other products emits `stock.released`. Raising a product's safety stock takes nothing back. Test: 6 on hand, an older and a newer order with 3 each, 2 units removed as damaged: the newer order is in Awaiting stock with no rows, the older keeps its rows, 3 are reserved and 1 is available.
- **AC-16 (an order that says reserved without its rows)**: An order in an early status whose `stock_state` is `reserved` while its active rows do not match its lines is settled as if it wanted stock: stale rows are released, and it gets rows for its lines or the answer `stock_short`. So a wrong state repairs itself the next time the order is looked at.
- **AC-17 (failures)**: In `stock.settle-sku` one failing order does not stop the others: the failure is caught, logged with the order id, the error's name and SQLSTATE, and counted; at the end the job throws without marking the event, so the queue delivers it again. A test puts one failing order among five. In `stock.settle-order` each order has its own transaction and a failure undoes only that one; the handler goes on with the rest of its batch and throws after the last, so the queue delivers the batch again. A test puts one failing job first among five. Every transaction of both jobs sets `lock_timeout` to 3 seconds, so an order or a product locked for longer counts as a failure and blocks nothing. A job out of retries is reported as a dead letter with its queue's name.
- **AC-18 (sweeps and the first deploy)**: The job `stock.sweep-pending` runs every 5 minutes and settles each order that is `NEW` with exactly `[stock_pending]`, whose client has stock control, and that has not changed for 2 minutes, oldest first, at most 2,000 per run. The job `stock.sweep-nightly` runs at 08:07 UTC, half an hour before the nightly check, and settles each order whose rows and stock answer have disagreed for 15 minutes (it holds rows it should not hold, or says `reserved` without its rows), then each order in Awaiting stock. Both read their orders over every org through `app.orders_to_settle()` as `pns_relay`, and settle each under a system scope limited to the order's client. Test: three orders whose events were marked sent with no job (as on the first deploy) are answered by one sweep in `placed_at` order. `pns_app` cannot run the function.
- **AC-19 (the nightly check)**: The job `stock.check-ledger` also runs `app.stock_reservation_differences()`. With no row it logs `stock reservations checked`. With one or more it reports `stock reservations differ from orders` through the worker's error reporter with the number of rows per kind and of orgs and no other value, and logs the ids of at most 20 rows. The job ends normally either way. `expectReservationsMatch` in `@pns/db/testing` calls the function with no waiting time and fails on any row; every reservation test in `packages/db`, `apps/worker` and `apps/api` calls it and `expectLedgerMatches` when it ends. A test makes each of the three kinds as the migrator and finds the report.
- **AC-20 (registries, queues, logs)**: `packages/shared/src/events.ts` routes `order.imported`, `order.stock_needed` and `order.cancelled` to `stock.settle-order`, and `stock.changed`, `sku.updated` and the new `stock.released` (payload `{ skuId }`) to `stock.settle-sku`. `jobs.ts` gains `stock.settle-order`, `stock.settle-sku`, `stock.sweep-pending` and `stock.sweep-nightly`; `queues.ts` gains their queues, retry settings and the two schedules, created by `pnpm db:migrate`. No audit action is added: an automatic move is in `order_events` only (spec 0013 AC-20), and the reservation rows are its record. Log lines, events and reports of this feature carry ids, counts and outcome codes only.
- **AC-21 (stock numbers over the API)**: `StockItem` (`GET /api/v1/stock`, `GET /api/v1/stock/:skuId`, the answer of a correction) gains `reserved` (the quantity of the product's active reservations), `available` (AC-7, never below zero) and `safetyStock`. Who may call what, and what is in scope, stay as in spec 0017. A test compares the numbers with `availableUnits` for a product with stock in a sellable and a quarantine location, reservations and safety stock.
- **AC-22 (an order's lines over the API)**: Each line of `GET /api/v1/orders/:id` gains `stock`: null when the client is shipping only or the line has no product; else `{ reserved, needed, available }`, where `reserved` is the quantity of the line's active row (0 without one), `needed` is the order's quantity of that product over all its lines, and `available` is what a new reservation could take now (AC-7). Spec 0019's two routes answer through the same reader (`OrderDetailService.get`), so they carry it too with no edit there.
- **AC-23 (Stock tab, drawer, correction form)**: The Stock tab gains the columns Reserved and Available after On hand (right aligned, tabular digits); on a phone the line under the product's name reads "40 on hand · 37 available". The stock drawer shows On hand, Reserved, Safety stock (only when above zero, as "Held back") and Available, with the line "Available is what a new order can take." The correction form adds one warning under "On hand goes from 6 to 2" when a removal leaves less than is reserved: "5 are reserved for orders. The newest of those orders will go back to Awaiting stock." The server still decides.
- **AC-24 (the order drawer)**: In Items, a line with `stock.reserved` above zero shows the tag "Reserved". While the order is New, Awaiting stock or On hold, a line that holds nothing and whose product has fewer available units than the order needs shows the tag "Needs 8, 5 available" with its numbers; a line whose product is there shows no tag. So an order that waits quietly because it needs more than the shelf holds says so on the product that is short. The rule is the pure function `lineStockText` in `apps/web/lib/order-detail.ts`, with unit tests. A drawer that shows an order which still awaits its stock answer starts the watcher of AC-25 for it, with no toast.
- **AC-25 (the stock answer on screen)**: An order "awaits its stock answer" while it is New with exactly `[stock_pending]` (`awaitsStockAnswer` in `apps/web/lib/stock-answer.ts`). A save that returns such an order no longer reads "It waits in New: Waiting for stock check.": the toast function of `apps/web/lib/orders.ts` says `Order PS-000123 saved. Checking stock.`, and the toast of spec 0019 says `Order PS-000123 is being checked for stock.` after its "Address saved." or "Product matched." The watcher (`watchStockAnswer`, same file) then reads `GET /api/v1/orders/:id` every 2 seconds, at most 15 times. When the order no longer awaits, it puts the answer in the order's cache, invalidates `orderKeys.lists` (the place spec 0020 names: every tab, every search and the counts read again) and the order's history, and, when a save started it, replaces that save's toast with the text the same toast function gives for the new answer (`Order PS-000123 is ready to ship.`, or `Order PS-000123 saved. It waits in Awaiting stock: Not enough stock.`). After 30 seconds without an answer the toast reads `Order PS-000123 saved. The stock check is taking longer than usual.` and the reading stops; the sweep of AC-18 answers the order later. One watcher runs per order, and none survives a sign out. It is started in three places: the New order form after a save, the two forms of spec 0019 after a save, and the drawer (AC-24).
- **AC-26 (isolation and roles)**: A test inside `pnpm run ci`, with two orgs and two clients of org A, proves as `pns_app` under real scopes: a client scope reads and settles only its own orders' reservations; a warehouse scope reaches only its warehouses' clients; another org's order is "not found" to `settleOrderStock`; and the lines of AC-3. Through the API, each of the six roles reads `reserved` and `available` for the products in its scope and `stock` on the lines of its orders, and gets the `404` of specs 0017 and 0018 for the rest. No route is added and the permission table's snapshot does not change.
- **AC-27 (browser)**: A test inside `pnpm e2e` (`apps/web/e2e/stock-reservation.spec.ts`) makes its own active client with stock control and two products through the API. A supervisor enters opening stock of 5, saves an order for 3, reads "Checking stock", then sees the order under Ready to ship and "Reserved" in its drawer; the Stock tab shows 5, 3 and 2. A second order for 3 shows under All orders as Awaiting stock, and its drawer says "Needs 3, 2 available". The supervisor adds 1 as "Stock received" and the second order is Ready. The supervisor removes 4 as "Damaged", reads the warning, and the second order is back in Awaiting stock. The client admin sees the client's numbers and no numbers of another client. The pages pass the axe check.
- **AC-28 (test helpers and the tests of earlier specs)**: `createTestOrder` gives a `READY_TO_SHIP` order of a client with stock control real stock and real rows: it posts the units through `postStock` and calls `settleOrderStock`; `AWAITING_STOCK` keeps the direct `stock_short` answer. A warehouse without a default location fails with a message that names `ensureTestStockLocation`. Tests of specs 0013, 0016, 0018 and 0019 that read a stock control order after its save and expect `stock_pending` are changed to wait for the answer or to assert on the save's own answer (`apps/web/e2e/manual-order.spec.ts`, the walk of client B in `apps/web/e2e/order-complete.spec.ts`, `apps/web/lib/orders.test.ts`, and any API test in which the worker consumes; the API starts the worker in its own process by default).

## Decision

**Chosen option**: Option 1: one row per order line, written by one function that settles one order, run by the worker from outbox events (see [rationale.md](rationale.md)).

Stock is set aside only by `settleOrderStock`, which locks the order, then its products, compares what the order needs with what is available, and writes the rows and the order's answer in one transaction; the database refuses a row beyond what is available, and two sweeps repeat any settle a lost message would have caused. (basis: `CLAUDE.md` rule 1; `ARCHITECTURE.md` section 7.1; ADR 0006, build order; spec 0013, the stock port; spec 0017, "What this gives feature 18")

**Implementation skills**: `supabase-postgres-best-practices` (the policies, the partial indexes, the trigger) · `nestjs-data` · `nestjs-testing` · `tanstack-query` · `tanstack-table` (it teaches v8; copy `apps/web/components/app/data-table.tsx`) · `playwright-cli` (all in `.agents/skills/`)

## Feature design

### Where things live

| What | Where (follow what is in place) |
| --- | --- |
| `RESERVATION_STATUSES`, `RESERVATION_RELEASE_REASONS`, `availableUnits`, `planReservation` (pure, unit tested) | `packages/domain/src/stock/reservation.ts`, exported from the package |
| The table | `packages/db/src/schema/stock.ts`; the key and index on `order_lines` in `schema/orders.ts`; the migration |
| `settleOrderStock`, `takeBackOrderStock`, `readStockNumbers`, the two lists | `packages/db/src/stock/reservations.ts`, exported from `@pns/db` |
| `expectReservationsMatch`, the new `createTestOrder` | `packages/db/src/testing.ts` |
| The cleaner | `packages/db/src/query-error.ts` (moved) |
| The one new case of `order.stock_needed` | `packages/db/src/orders/command.ts` |
| Event routes, the new event, job names | `packages/shared/src/events.ts`, `jobs.ts` |
| Handlers | `apps/worker/src/stock-settle.ts` (both settle jobs), `stock-sweep.ts` (both sweeps), `stock-check.ts` (the nightly check, extended), `clean-handler.ts`; queues and schedules in `queues.ts`; wired in `worker.ts` |
| Read shapes | `packages/shared/src/stock.ts` (`stockItemSchema`), `packages/shared/src/orders.ts` (`orderDetailSchema`) |
| API reads | `apps/api/src/stock/stock.service.ts`, `apps/api/src/orders/order-detail.service.ts` |
| Screens | `apps/web/components/app/stock-table.tsx`, `stock-drawer.tsx`, `stock-correction-dialog.tsx`, `order-drawer.tsx`; pure parts in `apps/web/lib/stock.ts` and `apps/web/lib/order-detail.ts`; the watcher in `apps/web/lib/stock-answer.ts`; one toast case in `apps/web/lib/orders.ts` |
| Runbook | `docs/runbooks/stock-reservations.md` |

### Data model

`reservations` (new, client owned, rows never deleted; confirmed by the owner):

| Field | Type | Rule |
| --- | --- | --- |
| `id` | uuid | primary key, default `gen_random_uuid()` |
| `org_id`, `client_id` | uuid, required | tenant columns |
| `order_id` | uuid, required | foreign key `(order_id, client_id, org_id)` to `orders (id, client_id, org_id)`, `ON DELETE RESTRICT` |
| `order_line_id` | uuid, required | foreign key `(order_line_id, order_id)` to `order_lines (id, order_id)`, `ON DELETE RESTRICT` |
| `sku_id` | uuid, required | foreign key `(sku_id, client_id, org_id)` to `skus (id, client_id, org_id)`, `ON DELETE RESTRICT` |
| `warehouse_id` | uuid, required | foreign key `(warehouse_id, org_id)` to `warehouses (id, org_id)`; the order's warehouse |
| `qty` | integer, required | check: 1 to 100,000 (the line's quantity) |
| `status` | text, required | one of `RESERVATION_STATUSES`: `active`, `released` |
| `release_reason` | text, optional | one of `RESERVATION_RELEASE_REASONS`: `order_cancelled`, `stock_short`, `order_changed`; check: set exactly when `status = 'released'` |
| `created_at` | timestamptz, required | when it was reserved; set by the writer |
| `released_at` | timestamptz, optional | check: set exactly when `status = 'released'` |

Indexes: unique `(order_line_id) WHERE status = 'active'` (`reservations_one_active_per_line`); `(sku_id, warehouse_id, qty) WHERE status = 'active'` (`reservations_active_by_sku_idx`, the reserved total of a product); `(order_id)` (`reservations_order_id_idx`). No `updated_at`: a row changes once, and that change has its own time.

Row level security on. `SELECT`: `org_id = app.org_id() AND app.client_visible(client_id)`. `INSERT`: the same, plus `status = 'active'`. `UPDATE`: `USING` the same plus `status = 'active'`, `WITH CHECK` the same plus `status = 'released'`; so only an active row can be changed, only to released, and a released row is final. Grants to `pns_app`: `SELECT`, `INSERT`, `UPDATE (status, release_reason, released_at)`. Nothing to `pns_relay`. The checks on `status` and `release_reason` are built from the domain lists.

`order_lines` gains the unique key `(id, order_id)` (`order_lines_id_order_id_key`, the target of the foreign key above). The waiting orders of a product are found through `order_lines_sku_idx` on `(sku_id, order_id) WHERE sku_id IS NOT NULL`, which spec 0020's migration 0014 creates. `orders`, `skus`, `stock_movements`, `stock_balances` and `locations` do not change.

Relationships: order 1 to many reservations; order line 1 to many (one active at a time); product 1 to many; warehouse 1 to many. No location on a reservation: stock is set aside per warehouse, and bins come with picking (features 37, 41). No `fulfillment_line_id`: it joins as a nullable column with the fulfillment tables of Phase 2.

The guard (in the migration, hand written): `app.reservation_guard()`, `AFTER INSERT ON reservations FOR EACH ROW`, `SECURITY DEFINER`, `search_path` pinned to `pg_catalog, pg_temp`, owned by the migrator, `EXECUTE` revoked from `PUBLIC`. It locks the product's `skus` row `FOR NO KEY UPDATE` (already held by the writer), raises `PS003` unless the row's `sku_id` and `qty` equal its order line's and its `warehouse_id` equals its order's, and raises `PS002` when the active total of that product in that warehouse is above the sum of `on_hand` in the warehouse's `sellable` locations less `skus.safety_stock`.

The two functions, both `STABLE`, `SECURITY DEFINER`, pinned `search_path`, `EXECUTE` revoked from `PUBLIC` and granted to `pns_relay` only:

- `app.orders_to_settle(p_kind text, p_after_placed_at timestamptz, p_after_id uuid, p_limit integer)` returns `(org_id, client_id, order_id, placed_at)` over every org, ordered by `placed_at`, then `id`, after the given pair. `pending`: status `NEW`, `readiness_blockers = ARRAY['stock_pending']`, the client not shipping only, `updated_at` older than 2 minutes. `awaiting`: status `AWAITING_STOCK`. `stale`: the orders that the first two kinds of `app.stock_reservation_differences()` name, so the sweep and the check share one definition.
- `app.stock_reservation_differences(p_settled_for interval DEFAULT '15 minutes')` returns `(kind, org_id, client_id, order_id, sku_id)`. `order_without_stock`: an order in an early status of a client with stock control whose `stock_state` is `reserved` and whose active rows do not match its lines (one row per line, same product and quantity). `stock_without_order`: an active row whose order is `CANCELLED` or whose `stock_state` is not `reserved`. Both only when the order's `updated_at` is older than `p_settled_for`. `reserved_above_shelf`: a product and warehouse whose active total is above its sellable on hand, when its balance's `updated_at` is older than `p_settled_for`.

Migration order inside the file: the key on `order_lines`; `reservations` with its checks, indexes, policies and grants; the guard; the two functions and their grants. It starts as migration 0013 and spec 0020's migration do, with `SET LOCAL lock_timeout = '10s'` and `LOCK TABLE orders IN EXCLUSIVE MODE`, so it can't deadlock with an order write in flight and gives up after 10 seconds (`docs/runbooks/deploy.md`). No existing row is touched.

### State transitions

A reservation: `active` to `released`, once, with its reason. Nothing else. A later feature adds `consumed` (the label purchase, feature 31).

The order's moves are those of spec 0013 and are not changed here: `stock_reserved` and `stock_short` through `applyOrderCommand`, in the transaction that wrote or released the rows.

| The order | What settling does |
| --- | --- |
| not visible, or in a status after the early four and not cancelled | nothing |
| `CANCELLED` with active rows | releases them (`order_cancelled`) |
| early status, `stock_state` `reserved`, rows match the lines | nothing |
| wants stock (`stockWanted` of spec 0013), or says `reserved` without matching rows | releases stale rows (`order_changed`), then reserves for every line and answers `stock_reserved`, or reserves nothing and answers `stock_short` |
| anything else with active rows (its answer was reset and it does not want stock now) | releases them (`order_changed`) |
| anything else without rows | nothing |

### API surface

HTTP: no new route. Three answers grow.

| Endpoint | Method | What grows | Auth | Key errors |
| --- | --- | --- | --- | --- |
| `/stock`, `/stock/:skuId` | GET | each `StockItem`: `reserved`, `available`, `safetyStock` (whole numbers, zero or more) | `stock.read` | as spec 0017 |
| `/stock/adjustments` | POST | `item` in the answer, the same three fields | `stock.approve` | as spec 0017 |
| `/orders/:id` (and the two routes of spec 0019) | GET | each line: `stock` (`{ reserved, needed, available }` or null) | `orders.read` | as spec 0018 |

Function surface in `@pns/db`:

| Export | Key inputs | Key outputs | Throws |
| --- | --- | --- | --- |
| `settleOrderStock(tx, orderId)` | an order id; a scoped transaction | `{ outcome: "reserved" \| "short" \| "released" \| "kept" \| "skipped", freedSkuIds }` | what `applyOrderCommand` throws; a database refusal (`PS002`, `PS003`) as it is |
| `takeBackOrderStock(tx, { orderId, skuId })` | an order that holds the product | `{ outcome: "taken" \| "not_needed" \| "skipped" }` | the same |
| `readStockNumbers(tx, { warehouseId, skuIds })` | a warehouse and product ids | a map from product id to `{ sellableOnHand, reserved, safetyStock, available }`; exact only after `lockSkusForStock` | none |
| `listOrdersWaitingForSku(tx, { orgId, clientId, skuId }, after, limit)` | a keyset cursor `(placedAt, id)` | ids of the client's `AWAITING_STOCK` orders with a line of the product, oldest first | none |
| `newestHoldersOfSku(tx, { orgId, clientId, skuId }, limit)` | | `(orderId, status)` of the orders with an active row for the product, newest `placed_at` first | none |
| `withoutQueryValues`, `dropQueryValues`, `sqlStateOf` and the rest of the cleaner | as today | as today | as today |

Events (all with `client_id`):

| Event | Payload | Emitted by | Routed to |
| --- | --- | --- | --- |
| `order.imported`, `order.stock_needed`, `order.cancelled` | `{ orderId }` (the first also `storeId`, `source`) | spec 0013; `order.stock_needed` gains the case of AC-13 | `stock.settle-order` |
| `stock.changed` | `{ skuId }` | `postStock` (spec 0017) | `stock.settle-sku` |
| `sku.updated` | `{ skuId, changedFields }` | spec 0014 | `stock.settle-sku` |
| `stock.released` (new) | `{ skuId }` | `reservations.ts`, once per distinct product whose rows of an order were released and not reserved again in the same transaction | `stock.settle-sku` |

Jobs and queues:

| Job | Payload | Queue settings | `boss.work` options |
| --- | --- | --- | --- |
| `stock.settle-order` | the relay's event job | shared options, `retryLimit: 12`, `retryDelayMax` 15 minutes (as `orders.recheck-client`) | `batchSize: 20`, `pollingIntervalSeconds: 0.5`, `burstWhenBatchFull: true` |
| `stock.settle-sku` | the relay's event job | the same | `pollingIntervalSeconds: 1`, `burstWhenBatchFull: true`: still one job at a time, the next at once while jobs wait (Ayaz, 28 Dec 2026) |
| `stock.sweep-pending` | empty | shared options, `retryLimit: 1`, `retryDelay: 60`; schedule `*/5 * * * *` | defaults |
| `stock.sweep-nightly` | empty | the same; schedule `7 8 * * *` (UTC) | defaults |

A throw fails the whole batch, so one bad job must not keep the ones behind it from running: the handler settles every job of its batch, each in its own transaction, catches a failure per job, and throws after the last. The others are then repeats that write nothing (AC-10).

### How `settleOrderStock` works

In the caller's transaction, which runs under a scope that sees the order's client:

1. `readOrderForStock(tx, orderId)` locks the order and returns its status, stock answer, lines and `stockWanted`. No order: return `skipped`.
2. Read the order's active rows. Decide by the table in "State transitions". "Rows match the lines" means: one active row per line, with the line's product and quantity, and no other active row.
3. To release: update the rows to `released` with the reason and one time (step 6). Return `released`, or go on to step 4 when the order is to be reserved for.
4. To reserve: a line with no product means nothing can be reserved: an order that says `reserved` gets the answer `stock_short`, so that it never says so with nothing set aside, any other returns `released` when step 3 gave something back and else `skipped`. Call `lockSkusForStock` once with every product of the lines and of the rows released in step 3. Then `readStockNumbers` for the order's `warehouse_id`; the rows released in step 3 no longer count.
5. `planReservation` adds up the quantities per product and compares each with `available`. If every product fits, insert one row per line, in ascending `sku_id` and then `line_no`, and call `applyOrderCommand` with `stock_reserved`. Else insert nothing and call it with `stock_short`. Neither command sends a version or a request key.
6. Times: `clock_timestamp()` is read once, after the product locks when there are any, and used for `created_at` and `released_at`.
7. Emit one `stock.released` per distinct product of which this transaction released more units than it reserved again. Return the outcome and those product ids.

`takeBackOrderStock`: lock the order (step 1); return `skipped` when it is gone, holds no active row for the product, or is not in an early status; lock the products of all its active rows; read the product's numbers and return `not_needed` when its reserved total is not above its sellable on hand; else release all the order's active rows with reason `stock_short`, call `applyOrderCommand` with `stock_short`, and emit `stock.released` for each of its other products. Safety stock plays no part here.

### The two settle jobs

`stock.settle-order`, per job: parse the event job; the event must carry a `clientId`. One transaction under the scope `{ orgId, clientIds: [clientId], userId: null }`: set `lock_timeout`, then `handleEventOnce(tx, "stock.settle-order", ev, () => settleOrderStock(tx, payload.orderId))`. Log `order stock settled` with the order id and the outcome.

`stock.settle-sku`, per job, under the same kind of scope:

1. Parse. A `sku.updated` whose `changedFields` lacks `safety_stock` goes straight to step 5.
2. Read the client's `warehouse_id` and the product's numbers (plain reads).
3. Take back, while the reserved total is above the sellable on hand: walk `newestHoldersOfSku`, newest first, each order at most once per job. For a `CANCELLED` holder call `settleOrderStock` (it releases), for one in an early status call `takeBackOrderStock`, each in its own transaction; skip any other. Read the numbers again after each. An order that fails ends the walk, with no report: the next one was placed earlier and may not give back in its place, so the job's next delivery starts again from the newest. When the list ends and the total is still above the shelf, report `stock reserved above the shelf` with the product id and go on.
4. Fill, while `available` is above zero: page through `listOrdersWaitingForSku` (100 per page, keyset), and call `settleOrderStock` for each in its own transaction. After an outcome `reserved` read the numbers again and stop at zero.
5. If any order failed, throw now, unmarked (AC-17). Else record the event in a last transaction with `handleEventOnce` and an empty function, as `orders.recheck-client` does. The work comes before the mark on purpose: a repeat finds nothing to do.

It checks the job's `signal` between two orders. It logs `product stock settled` with the product id and the counts taken back, filled, skipped and failed.

### The sweeps and the nightly check

`stock.sweep-pending` and `stock.sweep-nightly` open one `pg` connection on the worker's `relayConnectionString`, as the stock check does, and read `app.orders_to_settle()` page by page (100 per page): the first with kind `pending`, the second with `stale` and then `awaiting`. Each order is settled in its own transaction on the consumers' `Database` under the scope of its org and client, with the 3 second `lock_timeout`. A failure is caught, logged and counted, and the sweep goes on; a failed order is tried again by the next run. `stock.sweep-pending` ends after 2,000 orders. Both check the job's `signal` between two orders and log `stock sweep done` with the kind and the counts.

The first deploy: orders that wait with `stock_pending` were asked for by events that had no route and are marked sent. The first run of `stock.sweep-pending` answers them, oldest first, within 5 minutes of the deploy. The same job covers the minutes in which an old and a new instance both run and the old relay marks an event sent without a job.

The nightly check runs the second function after the ledger's, on the same connection and under the same 5 minute limit, and reports as AC-19 says. It repairs nothing. `docs/runbooks/stock-reservations.md` says what each kind means, that `stock.sweep-nightly` ran half an hour earlier and settles the first two kinds by itself, so a row that is still reported was not healed and needs a person, that nobody settles an order by hand (the sweeps do, and a correction of the stock starts the product's job), where dead letters of the two settle queues show, and that a reservation row is never edited by hand.

### The change to `applyOrderCommand`

Today it emits `order.stock_needed` when a command other than the import and the stock answers turns `stockWanted` from false to true, or resets the stock answer and leaves it true. It gains one more case: the command resets the stock answer (`resetsStock`), the stored answer was `reserved`, and the order does not want stock afterwards. Without it, an order whose items change while another check fails would keep units reserved for products it no longer names until it is cancelled. The event's meaning becomes "the order's stock must be looked at again". A test of spec 0013 that resets a reserved answer on an order which then fails another check, and counts no ask, now counts one; the builder changes that count and nothing else in those tests.

### Lock order

For every transaction of this feature: the order row first (`readOrderForStock`), then every product of that transaction in one `lockSkusForStock` call, then the order's `reservations` rows, then the order's update through `applyOrderCommand` (the same row lock). One order per transaction. No transaction of this feature calls `postStock`. The guard's own lock on the product is one the writer already holds. A stock post and a reservation for one product therefore never overlap: stock that arrives while an order is being decided waits for that decision, and its `stock.changed` then finds the order in Awaiting stock (spec 0017).

### Screens

Design source: `design.md` and the components in place. No new component kind, no new colour, tags with hairline edges.

- **Stock tab** (`stock-table.tsx`): columns Product, SKU, Client, On hand, Reserved, Available. A product that is not counted shows "Not counted" under On hand and 0 in grey in the other two. Phone: "40 on hand · 37 available" under the name, as AC-23.
- **Stock drawer** (`stock-drawer.tsx`): the four numbers of AC-23 and the line under them.
- **Correction form** (`stock-correction-dialog.tsx`): the warning of AC-23, from `item.reserved`, `item.onHand` and the typed quantity; the pure rule is in `apps/web/lib/stock.ts`.
- **Order drawer, Items** (`order-drawer.tsx`): the tag of AC-24 under the product's code, after the tags that are there ("Not in catalog", "Product archived"). Spec 0019 adds "Match product" to the same section and merges first.
- **The stock answer.** One watcher, in a file of its own (`apps/web/lib/stock-answer.ts`), as AC-25 says. It adds nothing to `orders-panel.tsx` or `orders-table.tsx`: the rows, the tab counts and a searched list read again because it invalidates `orderKeys.lists`, which is where spec 0020 keeps them all. The texts come from the toast function of `apps/web/lib/orders.ts` and from `editSavedToast` of spec 0019 (`apps/web/lib/order-edit.ts`), each with one new case. An order that waits for stock is found under All orders with the Status filter "Awaiting stock" (spec 0020).

### Value sourcing

| Action | Value produced or shown | Source |
| --- | --- | --- |
| Settle | which order | the event's `orderId`; for a sweep, `app.orders_to_settle()` |
| Settle | the scope | the event job's `orgId` and `clientId` (the sweep: the function's columns); `userId` null, so the actor is the system |
| Settle | `org_id`, `client_id`, `order_id`, `warehouse_id` of a row | the locked order (`readOrderForStock`) |
| Settle | `order_line_id`, `sku_id`, `qty` of a row | the order's lines (`readOrderForStock`) |
| Settle | what a product needs | the sum of the order's line quantities for that product |
| Settle | sellable on hand | `readSellableOnHand` for the order's warehouse, after the product locks |
| Settle | reserved | the sum of `qty` over active rows of the product in that warehouse |
| Settle | safety stock | `skus.safety_stock`, returned by `lockSkusForStock` |
| Settle | available | `availableUnits(sellableOnHand, reserved, safetyStock)`: the difference, or 0 when it is below zero |
| Settle | `created_at`, `released_at` | `clock_timestamp()`, read once in the transaction |
| Settle | `release_reason` | `order_cancelled` when the order is `CANCELLED`; `stock_short` in `takeBackOrderStock`; else `order_changed` |
| Settle | the order's answer | `stock_reserved` when every product fits, else `stock_short`; written by `applyOrderCommand` |
| Settle | `stock.released` products | the products of which more units were released than reserved again in the transaction |
| Product job | which product and client | the event's `skuId` and the job's `clientId` |
| Product job | the warehouse | `clients.warehouse_id` of that client |
| Product job | who gives stock back first | `orders.placed_at` descending, then `orders.id`, among orders with an active row for the product |
| Product job | who gets stock first | `orders.placed_at`, then `orders.id`, among the client's `AWAITING_STOCK` orders with a line of the product |
| Product job | whether a `sku.updated` matters | `changedFields` of the payload holds `safety_stock` |
| Sweep | "has not changed for 2 minutes" | `orders.updated_at`, kept by the existing trigger |
| `StockItem` | `reserved` | the sum of `qty` over the product's active rows |
| `StockItem` | `available` | the product's sellable on hand over the client's warehouse, less `reserved`, less `safety_stock`, not below zero (in SQL; a test compares it with `availableUnits`) |
| `StockItem` | `safetyStock` | `skus.safety_stock` |
| Order line | `stock.reserved` | `qty` of the line's active row, else 0 |
| Order line | `stock.needed` | the sum of the order's line quantities for the line's product |
| Order line | `stock.available` | `readStockNumbers` for the order's warehouse and products, read with the order |
| Order line | `stock` is null | `clients.shipping_only`, or the line's `sku_id` is null |
| Items tag | "Reserved", "Needs 8, 5 available" | `lineStockText`: `stock.reserved`, `stock.needed`, `stock.available` and the order's status |
| Watcher | whether an order awaits its answer | `awaitsStockAnswer`: status `NEW` and blockers exactly `stock_pending` (a shipping only client's order never has that blocker) |
| Watcher | the texts | the save's answer for "Checking stock."; `GET /api/v1/orders/:id` for the result, through the toast function that made the first text |
| Watcher | what reads again | `orderKeys.lists` (spec 0020), the order's detail and history keys |
| Correction form | the warning and its number | `item.reserved`, and `item.onHand` less the typed quantity |
| Nightly check | which orgs | none needed: the function reads every org |
| Nightly check | what counts as settled | `p_settled_for`: 15 minutes in the job, zero in `expectReservationsMatch` |
| `createTestOrder` | the units it posts | the order's line quantities per product, as a `received` correction with a `request:` key it makes |

### Key invariants

- An order in an early status says `reserved` exactly when it holds one active row per line with that line's product and quantity. Held by `settleOrderStock`, by `PS003` at the insert, repaired by AC-16 and the nightly sweep, watched by the nightly check.
- The active reservations of a product never exceed its sellable on hand less its safety stock at the moment a row is inserted. Held by the product locks and by `PS002`. A correction or a raised safety stock may break it afterwards; `stock.settle-sku` then takes stock back for a correction, and for a raised safety stock nothing is taken back.
- An order has all its stock or none. No row is ever written for part of an order.
- A waiting order holds nothing, so it can never keep another order from shipping.
- A reservation is released once, with a reason, and never deleted or changed again. Held by grants and the update policy.
- A hold, a pause of the client and a fall back to New for payment or address touch no reservation (spec 0013).
- Only `packages/db/src/stock/` writes `reservations`; no route does.
- Lock order: the order, then its products in one call, then its rows.
- Every settle is safe to repeat.
- "Available" on screen is never below zero, and is exactly what a new order could take.
- No log line, event or report of this feature carries a SKU code, a name or a customer detail.

### Security model

- No route and no action is added. The numbers ride on reads that exist: `stock.read` (all six roles) for `reserved`, `available` and `safetyStock`; `orders.read` for the lines' `stock`. Scope comes from the session and row level security, as in specs 0017 and 0018; a record outside it answers `404`.
- A client user sees the three numbers of the client's own products. They hold no money and no customer detail, so `project()` and masking do not apply.
- Reservations are written by the worker under a system scope limited to one client. The policies allow any scope that sees the client to write, as on `stock_movements`; that no route does is held by AC-4.
- The two functions that read across orgs are kept off the app login: only `pns_relay` may run them, and they return ids and enums.
- `pgboss.job.output` no longer holds a query's values (AC-1).
- No compliance scope is touched.

### Configuration required

None. No new environment variable, secret or outside account. The sweeps and the check use `DATABASE_RELAY_URL`, which the worker already needs.

### Critical test scenarios

- Happy path: a manual order of a client with stock control and enough stock becomes Ready with one row per line, through the real relay and queue. Verifies **AC-5**, **AC-20**.
- Database rules as `pns_app` and `pns_relay`, one by one. Verifies **AC-2**, **AC-3**.
- One writer: the search for writes outside `packages/db/src/stock/`. Verifies **AC-4**.
- All or nothing: two products with one missing; the same product on two lines; 8 wanted and 5 there. Verifies **AC-6**.
- Availability: the pure function; quarantine stock; safety stock equal to on hand. Verifies **AC-7**.
- Races: the last unit 50 times; opposite line order 50 times. Verifies **AC-8**.
- Not reserved: shipping only, unpaid, incomplete address, unmatched line, inactive client, on hold without stock. Verifies **AC-9**.
- Repeats: one event 5 times; an ask for a Ready order; an ask for a short order. Verifies **AC-10**.
- Cancel: rows released once over 5 deliveries, the next waiting order filled. Verifies **AC-11**, **AC-14**.
- Hold: hold and release a Ready order; stock arriving for an order on hold. Verifies **AC-12**.
- Changed items: a reset on a Ready order that then fails another check; a reset that leaves it wanting stock. Verifies **AC-13**.
- Stock arrives: 8, 3 and 3 against 5; 250 orders; a paused client; safety stock lowered; another field changed. Verifies **AC-14**.
- Shelf below reserved: the newest order goes back, an order on hold keeps its hold, safety stock raised takes nothing. Verifies **AC-15**.
- Repair: an order set to `reserved` without rows is settled. Verifies **AC-16**.
- Failures: one bad order among five in the product job; a locked order past 3 seconds. Verifies **AC-17**.
- Sweeps: events marked sent with no job, then one sweep; a cancelled order that kept its rows; `pns_app` refused. Verifies **AC-18**.
- Nightly check: each kind made as the migrator; clean after every test. Verifies **AC-19**.
- Error cleaning: the failed job's stored error; the wrapper on every handler. Verifies **AC-1**.
- Reads: the stock numbers and the lines' `stock` for each of the six roles; another client's and another org's records. Verifies **AC-21**, **AC-22**, **AC-26**.
- Web rules: `lineStockText`, `awaitsStockAnswer`, the toast texts for each answer and for no answer, the correction warning. Verifies **AC-23**, **AC-24**, **AC-25**.
- Browser: the AC-27 walk with axe. Verifies **AC-23**, **AC-24**, **AC-25**, **AC-27**.
- Helpers: `createTestOrder` makes a Ready order with rows; the changed tests of earlier specs pass. Verifies **AC-28**.

## Build plan

Tracer Bullet: first the thread from a saved order to Ready to ship or Awaiting stock, then what happens to the reservation later, then the numbers on screen. One migration, in slice 1.

**The migration slot** (ruled by the moderator, `docs/reviews/2026-12-27-wave-3-plan.md`): this migration is 0016 (0015 is the missing right of spec 0024, which merged first). Spec 0019 has none; spec 0020 slice 2 is 0014 and creates `order_lines_sku_idx`. If this one is ready first they swap: it takes 0014 and creates the index in the same shape. Either way the builder keeps a provisional file in its worktree to run tests, and makes the file number, the journal entry and the snapshot again after the rebase. Feature 23 queues behind both.

**PR 0, the worker's error cleaning (two key; can start at once, merges before any other handler is added):**

1. Move the cleaner to `@pns/db`, wrap every handler, add the two tests. Satisfies **AC-1**.

Owns (new): `packages/db/src/query-error.ts`, `query-error.test.ts`, `apps/worker/src/clean-handler.ts`, `clean-handler.test.ts`. Edits: `packages/db/src/index.ts`, `apps/worker/src/worker.ts`, `apps/api/src/observability/sentry.ts`, `redact.ts`, `scrub.ts`, `logging.ts`, `apps/api/src/common/error.filter.ts` (imports only). Removes: `apps/api/src/observability/query-error.ts`. Its test is split: what tests the cleaner itself moved, and what reads the log, the error filter and Sentry stays in `apps/api/src/observability/query-error.test.ts`, because `@pns/db` has none of the three. Two key paths: `packages/db/`, `apps/worker/`.

**Slice 1, the thread (two key; holds the migration):**

2. The lists and the pure functions in `packages/domain/src/stock/reservation.ts` with unit tests. Satisfies **AC-6**, **AC-7**.
3. The migration, the schema, the catalog tests. Satisfies **AC-2**, **AC-3**.
4. `settleOrderStock` and `readStockNumbers`, `expectReservationsMatch`, the new `createTestOrder`, with the integration tests for the thread, all or nothing, the races, who gets none, repeats and the repair; change the tests of earlier specs. Satisfies **AC-4**, **AC-5**, **AC-6**, **AC-8**, **AC-9**, **AC-10**, **AC-16**, **AC-28**.
5. The routes of the three order events, the type of `stock.released` (registered with no route until slice 2), the job `stock.settle-order`, its queue and handler, and the end to end test through the relay. Satisfies **AC-5**, **AC-20**.

Owns (new): `packages/domain/src/stock/reservation.ts`, `reservation.test.ts`; the migration file and its snapshot; `packages/db/src/stock/reservations.ts`, `reservations.test.ts`; `apps/worker/src/stock-settle.ts`, `stock-settle.test.ts`. Edits: `packages/domain/src/stock/index.ts`; `packages/db/src/schema/stock.ts`, `schema/orders.ts` (one line on `order_lines`), `schema.test.ts`, `rls.test.ts`, `stock/index.ts`, `testing.ts`, the migration journal; `packages/shared/src/events.ts`, `jobs.ts`; `apps/worker/src/queues.ts`, `worker.ts`; test files of earlier specs (AC-28). Two key paths: `packages/db/`, `packages/domain/src/stock/`, `apps/worker/`.

**Slice 2, what happens later (two key; no migration):**

6. The new case in `applyOrderCommand` and its tests; release on cancel; hold. Satisfies **AC-11**, **AC-12**, **AC-13**.
7. `takeBackOrderStock`, the two lists, the job `stock.settle-sku` with its routes, also for `stock.released` (its type is registered in slice 1, with no route). Satisfies **AC-14**, **AC-15**, **AC-17**, **AC-20**.
8. The two sweeps, the extended nightly check, the runbook. Satisfies **AC-18**, **AC-19**.
9. The isolation tests under real scopes. Satisfies **AC-26** (the database part).

Owns (new): `apps/worker/src/stock-sweep.ts`, `stock-sweep.test.ts`, `docs/runbooks/stock-reservations.md`. Edits: `packages/db/src/stock/reservations.ts` and its test, `packages/db/src/orders/command.ts`, `orders.test.ts` (new cases only), `packages/shared/src/events.ts`, `jobs.ts`, `apps/worker/src/stock-settle.ts`, `stock-check.ts` and its test, `queues.ts`, `worker.ts`. Two key paths: `packages/db/`, `apps/worker/`.

**Slice 3, the numbers on screen (two key through `apps/api/src/stock/`; from a `main` that holds spec 0019 slice 2 and slice 1 of spec 0020):**

10. `StockItem` and the lines' `stock` in the shapes and the two services, with the API tests for the six roles. Satisfies **AC-21**, **AC-22**, **AC-26**.
11. The Stock tab, the stock drawer, the correction warning. Satisfies **AC-23**.
12. The Items tags, the watcher with its three callers, the toast texts. Satisfies **AC-24**, **AC-25**.
13. The browser test and the axe check; the changed lines of `manual-order.spec.ts` and `order-complete.spec.ts`. Satisfies **AC-27**, **AC-28**.

Owns (new): `apps/web/lib/stock-answer.ts`, `stock-answer.test.ts`, `apps/web/e2e/stock-reservation.spec.ts`. Edits: `packages/shared/src/stock.ts`, `packages/shared/src/orders.ts` (one field on a line); `apps/api/src/stock/stock.service.ts`, `stock.e2e.test.ts`; `apps/api/src/orders/order-detail.service.ts`, `order-detail.e2e.test.ts`; `apps/web/components/app/stock-table.tsx`, `stock-drawer.tsx`, `stock-correction-dialog.tsx` and their tests; `order-drawer.tsx` (the tag in Items, one call of the watcher) and its test; `order-form-dialog.tsx` and the two forms of spec 0019 (one call of the watcher each); `apps/web/lib/stock.ts`, `order-detail.ts`, `orders.ts` (one toast case), `apps/web/lib/order-edit.ts` (`editSavedToast`, one case), and their tests; `apps/web/e2e/manual-order.spec.ts`, `order-complete.spec.ts`, `stock.spec.ts`. Two key path: `apps/api/src/stock/`.

Shared with the other wave 3 specs, so keep these edits small and rebase: `order-drawer.tsx`, the forms of spec 0019, `apps/web/lib/orders.ts`, `packages/shared/src/orders.ts`, `apps/web/e2e/manual-order.spec.ts` (specs 0019 and 0020); `packages/db/src/schema/orders.ts`, `schema.test.ts`, `rls.test.ts` and the migration journal (spec 0020, feature 23); `packages/shared/src/events.ts` and `jobs.ts`, `apps/worker/src/queues.ts` and `worker.ts`, `packages/db/src/testing.ts` (feature 23). Not touched: `orders.service.ts`, `orders.controller.ts`, `order-reader.ts`, `orders-panel.tsx`, `orders-table.tsx`, `orders/page.tsx`, the policy table, `packages/db/src/orders/edits.ts`, `packages/db/src/schema/views.ts`.

## Consequences

**Positive**:
- An order of a client with stock control can reach Ready to ship, which ends the stand in of wave 2.
- Two orders can't both get the last unit: the product lock decides, and the database refuses the second.
- Stock never sits reserved for an order that can't ship.
- A lost message, a failed job or a deploy with two versions running heals by itself within minutes, and a nightly check says so if it did not.
- Features 20, 21, 23 and 31 get one function to call or one event to emit, and no rule of their own to write.
- The worker's stored errors hold no values any more.

**Negative / tradeoffs**:
- A large or old order can be passed again and again by smaller ones, because it holds nothing while it waits (owner, Q1 A). Nothing lets staff put one order first.
- An order can wait in Awaiting stock while units of its product sit on the shelf: the safety stock (owner, Q2 A), or fewer units than it needs. The drawer says which ("Needs 8, 5 available"); a supervisor lowers the safety stock to free units.
- The answer comes 1 to 3 seconds after a save, from the worker, not in the save. The screen says "Checking stock" and reads again by itself.
- A cancel gives its stock back a moment later, not in the cancel's own transaction.
- A correction can send a Ready order back to Awaiting stock with nobody choosing which one: the newest goes first.
- An order that drops to New because its payment was taken back keeps its stock until it is cancelled (spec 0013).
- An edit of an order's items after a product's safety stock was raised can lose the order its stock: the old rows are released and the new ones no longer fit.
- Three lines of spec 0013's writer change after that spec was approved (AC-13), and `createTestOrder` changes under the tests of four earlier specs (AC-28).
- `pns_relay` gains the right to run two more functions.
- Every reservation and every stock post of one product run one after the other, and each `stock.changed` now starts a job. Fine for a warehouse; a product with hundreds of orders a minute would feel it.
- The first deploy sends every waiting order of every stock control client through the sweep at once, 2,000 per run.
- The worker now does real order work inside the API process (`WORKER_IN_PROCESS`), on a pool of 2 connections.

**Neutral**:
- Reservations are per warehouse, not per bin, until picking exists.
- `reservations` hangs on the order line, not on a fulfillment line as `ARCHITECTURE.md` section 7 says; that column joins in Phase 2.
- `order.stock_needed` now also means "give back what the order no longer needs".
- Four new queues and two schedules, created by `pnpm db:migrate`; two new SQLSTATEs, `PS002` and `PS003`.
- No cancel or hold route exists before feature 20, so AC-11 and AC-12 are proven by database and worker tests in this wave.

## Follow-up

- [ ] Scope row 18: link this spec, add the four PRs as its tasks, and note that "atomically" means the check, the rows and the order's move in one transaction, a moment after the import. The main session edits the row.
- [x] Moderator (`docs/reviews/2026-12-27-wave-3-plan.md`): rule on the migration order between this spec and spec 0020, and check the file lists of specs 0019, 0020 and 0021 against each other.
- [ ] Feature 20: the cancel route makes AC-11 visible end to end; nothing more is needed for a hold. Its exception queue may list the report "stock reserved above the shelf".
- [ ] Feature 21 and feature 24: an edit of items goes through `writeOrderFact` and so resets the stock answer; this spec then releases and reserves again by itself. Decide there whether an edit that shrinks an order should keep its place.
- [ ] Feature 23: a changed mapping that changes lines of orders that hold stock is covered by AC-13. A backfill of thousands of orders is what the batch settings of `stock.settle-order` are for.
- [ ] Features 31, 34 and 36: add the status `consumed` and the user's right to write it; an order in Processing or later is never settled or taken back here, so decide what a shortage does to it; a void brings the reservation back as a new row, which `PS002` will check.
- [ ] Feature 37: when a warehouse has more than one sellable location, nothing here changes; a reservation per bin is picking's call.
- [ ] Feature 47: the store must hear when what is available changes. `stock.changed` and `stock.released` cover stock going in and units given back; a reservation that is made emits nothing yet.
- [ ] Feature 48: the Awaiting stock count and "insufficient stock" list read `orders.status` and need nothing from here.
- [ ] Product archive (its own spec): an archive is refused while the product has an active reservation.
- [ ] Not in any scope row, for the owner to place: a way to put one order first; a list in the stock drawer of the orders that hold a product; shipping the part of an order that is there.
- [ ] `/sync`: `AGENTS.md` (the reservation rules: one writer, the lock order, `expectReservationsMatch`, `cleanHandler` on every handler, the cleaner's new home); `ARCHITECTURE.md` section 7 (`reservations` columns); spec 0013 (AC-18 gains the case of AC-13); spec 0017 (`StockItem` grew; its Follow-up line on `pgboss.job.output` is done with PR 0); `docs/runbooks/connection-budget.md` if the sweeps' short lived connection should be listed.
- [ ] When the worker becomes its own service: check the two settle queues' batch settings against real traffic.

## Rationale

Reasoning, options, the decision log and references: see [rationale.md](rationale.md).
