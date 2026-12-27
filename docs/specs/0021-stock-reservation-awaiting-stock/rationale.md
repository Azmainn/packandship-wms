# 0021. Stock reservations and Awaiting stock: rationale

The build spec is [index.md](index.md). This file holds why: the problem, the options, the reasoning, the decision log and the sources. A build does not need it.

## Context

> ⚠️ Premise note: the scope row says "reserve stock atomically when an order is validated", which reads as if the reservation were part of the import. ADR 0006 decided otherwise: the import ends with `order.imported` and the reservation consumes it. This spec keeps that. "Atomically" is read as: the availability check, the reservation rows and the order's move happen in one transaction, a moment after the import. Two things this feature frees stock for cannot be shown on screen in wave 3, because their routes come later (cancel and hold, feature 20; edits of items, feature 21): they are proven by database and worker tests.

Since wave 2 a client with stock control can hold stock (spec 0017) and can have orders (spec 0016), but the two never meet. Spec 0013 made the stock gate real from the first day: a valid order waits in New with "Waiting for stock check" until the stock module answers, and nothing answers. So no order of a stock control client, which is the default (ADR 0006 item 4), can reach Ready to ship.

The forces:

- **Stock is a ledger and reservations are apart from it** (`CLAUDE.md` rule 1). On hand may not move when an order is promised stock. `ARCHITECTURE.md` section 7.1 defines available as sellable on hand, less active reservations, less safety stock, and asks for an "atomic availability check".
- **Two modules.** The order module owns the status, the stock module owns stock, and they talk through commands and persisted events. Spec 0013 fixed the port: three events ask (`order.imported`, `order.stock_needed`, `order.cancelled`), two commands answer (`stock_reserved`, `stock_short`), in the transaction of the reservation.
- **Locks already in force.** Spec 0017 set one lock order for everything that touches stock: the order row, then the product rows in one call, then the feature's own rows. `postStock` takes the same product locks.
- **Rules already decided.** A hold keeps its stock; an unpaid order waits; a paused client's orders keep their stock and new ones ask for none; shipping only skips the reservation and can change only with no open orders and no stock; a correction below what is reserved is never refused, and "available" never shows below zero.
- **Messages can be lost.** Events sent before this feature exists were marked sent with no job. During a deploy an old relay does the same. A job can run out of retries.
- **People.** A person who saves an order wants to know whether it can ship. A supervisor who sees an order wait wants to know which product is short. A client wants to see what is free.
- **The wave.** Specs 0019 and 0020 are built beside this one and share the order drawer, the Orders page and one migration slot. Feature 23 will import thousands of orders at once.
- **A leak that is open.** pg-boss stores what a failed handler throws for 7 days, a query's values included (review of 26 Dec 2026). The first consumer that handles orders must not start before that is closed.

Not deciding means each of features 20, 21, 23 and 31 invents how stock is promised and given back, and the first order that ships without stock has no owner.

## Options considered

### Option 1: one row per order line, one function that settles one order, run by the worker

A `reservations` row per order line while the order holds stock. One function looks at one order under the order lock and the product locks, gives back what no longer fits, and reserves for every line or answers short. The worker calls it from the three order events; a second job reacts to stock going in or out of a product; sweeps repeat it for orders a lost message left behind. The database refuses a row beyond what is available.

**Pros**:
- One code path for a new order, an ask, a cancel, an edit, a repair and a sweep, and every call is safe to repeat.
- Fits the port, the lock order and ADR 0006 as they stand.
- The rule that matters most (never promise a unit twice) is held twice, by the product lock and by the database.

**Cons**:
- The answer comes 1 to 3 seconds after the save, so the screen needs a watcher.
- A cancel gives its stock back a moment later.
- Four queues, two functions that read across orgs, and a nightly check to run and understand.

### Option 2: reserve inside the request that saves the order

The route that imports an order calls the reservation in its own transaction; the worker handles only what has no request (stock arriving, sweeps).

**Pros**:
- The person reads "Ready to ship" or "Not enough stock" in the save's own answer. No watcher.
- Tests of the save are simpler.

**Cons**:
- Two paths that must stay equal: a save reserves in the request, a CSV row, a store's order and every later ask in the worker.
- A save waits behind any stock post or reservation on its products, while it holds the lock on the order number counter that every other save needs.
- A fault in the reservation fails the save, unless it is caught and handed to the worker anyway, which is option 1 with more code.
- It goes against ADR 0006 ("the reservation step consumes `order.imported`").

### Option 3: a reservation ledger with a reserved balance per product

Reservations as append only entries (plus and minus), with a `reserved` number per product kept by a trigger, as `stock_balances` is kept for on hand.

**Pros**:
- The same shape as the stock ledger; reading "reserved" is one column.
- A full history of every unit promised and given back.

**Cons**:
- Two things to keep equal (entries and balance) for a number that a small indexed sum gives exactly.
- "What does this order hold now" becomes a sum over its entries.
- `ARCHITECTURE.md` section 7 describes `reservations` as rows with a status, and the owner confirmed that table.

### Option 4: no table, the order's `stock_state` is the reservation

Reserved is the sum of the lines of orders whose stock answer is `reserved`.

**Pros**:
- No migration and no second record to keep equal to the order.

**Cons**:
- The stock module would compute stock from another module's table, and nothing would record a release.
- Label purchase, void and partial shipment (Phase 2) need a row per line to use up and bring back.
- The database could not refuse a second promise of the same unit.

## Rationale

Option 1 follows from what is already fixed. The port of spec 0013 and the build order of ADR 0006 are asynchronous by design, and spec 0017 handed over the lock order and the read that make one function enough. Because that function decides from the order's state alone and writes nothing when nothing changed, the answer to "messages can be lost" is cheap: call it again. That is what the two sweeps and the repair rule are, and it is why a failed job, a deploy with two versions and the first deploy need no code of their own.

Option 2's one gain, an answer in the save, is real, and the watcher of AC-25 is its price here. It was not taken because every other source of orders needs the worker path anyway, so the request path would be a second copy of the most delicate rule in the system, and because it would hold the order number counter across product locks. Option 3 builds a ledger where the rules ask for none: `CLAUDE.md` asks that reservations be apart from on hand, not that they be a ledger, and a released row with its reason and time is the history. Option 4 fails on module ownership and on Phase 2.

The owner's two answers shape the function and not the model. "Ship what can ship" makes a reservation all or nothing, so a waiting order holds no row and the waiting line is simply the orders in Awaiting stock, oldest first. "Orders never take safety stock" makes "available" one number that means the same on screen and in the check, and makes a change of a product's safety stock one more reason to look at its waiting orders.

## Decision log

### Owner answers (Ayaz, 27 Dec 2026)

| Question | Answer |
| --- | --- |
| Q1. When there is not enough stock for every order, who gets it? | A: fill what can ship. An order takes stock only when all its items are there; one that can't be filled is skipped, holds nothing and keeps waiting. |
| Q2. May an order take the safety stock? | A: no. Orders never take it. |
| Q3. The data model | Confirmed as shown: one row per order line with its product and quantity, released and never deleted. |

No recommended call was overruled. Settled before the questions and not asked again: stock control is the default and shipping only skips the reservation (ADR 0006 item 4); a hold keeps its stock, an unpaid order waits, an order that arrives during a client pause reserves nothing (spec 0013); a correction below what is reserved is never refused, with no database check "reserved is at most on hand" and no "available" below zero (spec 0017, wave 2 plan ruling 4); the reservation consumes `order.imported` (ADR 0006).

### Calls made by the architect, each with its runner up

1. The worker reserves, from the three order events; the screen says "Checking stock" and reads again. Runner up: reserve inside the save.
2. One function settles one order and is safe to repeat. Runner up: one handler per event.
3. One order per transaction; the rows and the order's answer commit together. Runner up: several orders per transaction.
4. "Oldest first" is `placed_at`, then `id`. Runner up: the time the order reached us.
5. When the shelf holds less than is reserved, the newest order gives its stock back first, on hold or not. Runner up: orders on hold first.
6. A hold frees nothing, and an order on hold without stock gets none while held. Runner up: set stock aside for held orders.
7. An order that falls back to New for payment or address keeps its stock; an order whose items change gives it back, which needs one more case in `applyOrderCommand`. Runner up: leave the stale rows until a cancel.
8. Raising safety stock never takes stock from an order; lowering it fills waiting orders. Runner up: take stock back.
9. Units given back emit a new event, `stock.released`. Runner up: emit `stock.changed`, whose meaning is "stock went in or out".
10. Reserved per product is a sum over active rows under the product lock. Runner up: a counter kept by a trigger.
11. The database refuses a row beyond what is available (`PS002`), and only `packages/db/src/stock/` writes the table. Runner up: the app's check alone.
12. Sweeps heal lost messages and are the first deploy's sweep. Runner up: a one time script.
13. The nightly stock check also compares reservations with orders, and only reports. Runner up: no check.
14. Two settle queues with batch settings. Runner up: one queue with the defaults.
15. First, as its own PR: the worker cleans every error before pg-boss stores it, with the cleaner in `@pns/db`. Runner up: clean inside each handler.
16. No new route and no new permission; the numbers ride on reads that exist, for every role that reads stock. Runner up: staff only.
17. Reserved and Available on the Stock tab and its drawer, a warning in the correction form, a tag per line in the order drawer. No new tab.
18. `createTestOrder` gives a stock control order real stock and real rows. Runner up: keep the stand in.

### Decided while writing (for the owner to confirm)

Each can be overruled as an update to the spec.

1. **The sweeps read across orgs through a database function** that only `pns_relay` may run (`app.orders_to_settle`), as the ledger check does. The app login sees one org at a time, so a job with no org has no other way to find its orders. `pns_relay` gains two functions.
2. **The nightly sweep also settles orders whose rows and stock answer disagree** (rows on a cancelled order, rows without a `reserved` answer, a `reserved` answer without its rows), by the same definition as the check, and runs at 08:07 UTC, half an hour before it, so the check reports only what did not heal.
3. **An order that says `reserved` without matching rows is settled like one that wants stock** (AC-16). The runner up, only reporting it, would leave an order Ready with no stock behind it.
4. **The database also refuses a row that differs from its order line** (`PS003`), so a reservation can never name another product or quantity than the line it is for.
5. **The update policy makes a release final**: only an active row can be changed, and only to released. No trigger is needed for it.
6. **Settling leaves orders in Processing and later alone.** Nothing can reach those statuses before Phase 2, and what a shortage does to an order in work is for feature 31 to decide.
7. **A cancelled order that still holds rows is settled, not taken back**, when the product job meets it.
8. **`StockItem` gains `safetyStock`** beside `reserved` and `available`, so the stock drawer can say why available is lower than on hand less reserved. Every role that reads stock already reads it on the product.
9. **A line's `stock` carries `needed`** (the order's quantity of that product over all its lines), so two lines of one product show the same, true sentence.
10. **How a quietly waiting order is seen**: the tag "Needs 8, 5 available" on the short product in the drawer, the reason "Not enough stock" on the row, and Available 5 on the Stock tab. Nothing is shown on a line whose product is there.
11. **One watcher for the stock answer** (AC-25), started by the New order form, the two forms of spec 0019 and the drawer. It gives up after 30 seconds with "The stock check is taking longer than usual."
12. **The toast of spec 0019 gets one case**: "is being checked for stock." in place of "still can't ship: Waiting for stock check."
13. **Queue settings**: 20 jobs per fetch and a half second poll for `stock.settle-order`; 12 retries with a pause that grows to 15 minutes for both settle queues; a 3 second lock limit per transaction; at most 2,000 orders per run of the 5 minute sweep.
14. **`createTestOrder` keeps the direct short answer for Awaiting stock**, because a short order holds no rows, and posts real stock only for Ready.
15. **No audit row** for a reservation or a release: spec 0013 keeps automatic moves out of the audit log, and the rows with their reason and time are the record.
16. **The index on `order_lines` is spec 0020's** (`order_lines_sku_idx` on `(sku_id, order_id)`), created by its migration 0014.

### Conflicts found and their fixes

| Conflict | Fix |
| --- | --- |
| `ARCHITECTURE.md` section 7 and the blueprint agree: `reservations` hangs on `fulfillment_line_id`. No fulfillment table exists before Phase 2. | The row hangs on the order line now; the column joins as nullable with Phase 2. Flagged for `/sync`. |
| Section 7.1: a cancel releases "after verification". | Nothing is picked in Phase 1, so the release is immediate. The verification step belongs to pick tasks (feature 41). |
| Scope row 18: "reserve atomically when an order is validated"; ADR 0006: the reservation consumes `order.imported`. | The premise note above. The row gets a note. |
| Scope row 18: "arriving stock releases waiting orders in order". | Oldest first, and an order that can't be filled is skipped (owner, Q1 A). |
| Spec 0013 AC-18 emits `order.stock_needed` only when the order wants stock afterwards. | One more case (AC-13), built here as this feature's own task, as spec 0017 AC-19 did for spec 0015. Flagged for `/sync` and for the owner. |
| Spec 0017 decided "no Reserved, Available or Bin yet" on the Stock tab; spec 0018 left "reservations per line" to feature 18. | Both are taken here; Bin stays with feature 37. |
| Tests of specs 0016, 0018 and 0019 expect a stock control order to stay on "Waiting for stock check". | They change with this feature (AC-28). |
| `AGENTS.md`: the worker runs inside the API "until the first real order". | Not changed here. Staging is one container; the consequence is named in the spec. |
| `ARCHITECTURE.md` and the blueprint on this feature. | They agree with each other: available is sellable on hand, less reservations, less safety stock; quarantine and damaged stock is never available; clients see only their own numbers. |

## Evidence: what exists and what is missing

Read on `origin/main` at 16dbd3b and 9e5bd20 (27 Dec 2026).

- `packages/db/src/stock/reads.ts`: `lockSkusForStock` (returns `safetyStock`) and `readSellableOnHand` are there and tagged for this feature. No `reservations` table in `packages/db/src/schema/`.
- `packages/db/src/orders/facts.ts`: `readOrderForStock` locks the order and returns `stockWanted` and the lines. `command.ts` accepts `stock_reserved` and `stock_short` from the system and emits `order.stock_needed` by the rule of spec 0013 AC-18.
- `packages/shared/src/events.ts`: `order.imported`, `order.stock_needed`, `order.cancelled`, `stock.changed` and `sku.updated` exist with no route. `sku.updated` names `safety_stock` in `changedFields`.
- `apps/worker/src/worker.ts`: five `boss.work` calls, none wrapped; the comment says a queue with real traffic sets `batchSize` and `burstWhenBatchFull`. `orders-recheck.ts` is the pattern for a job that settles many orders (work before the mark, a failure per order, a 3 second lock limit).
- `apps/worker/src/stock-check.ts`: the pattern for a job that runs a function across orgs as `pns_relay` on its own short lived connection.
- `apps/api/src/observability/query-error.ts`: the cleaner, with the stricter test for a PostgreSQL error from PR 132 (`isPostgresError` needs `severity` and a five character `code`). It is imported by five files of the API and by nothing the worker can reach.
- pg-boss 12.43 as installed: `WorkOptions` has `batchSize`, `pollingIntervalSeconds` (0.5 or more, default 2) and `burstWhenBatchFull`.
- `packages/db/src/testing.ts`: `createTestOrder` reaches Ready by sending `stock_reserved` itself, with no stock behind it.
- `apps/api/src/config/env.ts`: `WORKER_IN_PROCESS` defaults to true, so API tests that start the app may consume.
- `apps/web/lib/orders.ts`: `savedToast` and `orderKeys.lists`. Spec 0020 keeps every list and the counts under that key and names it as the place for this feature's refresh.
- No index on `order_lines (sku_id)`; spec 0020 adds `order_lines_sku_idx`.

## References

**Project sources** (in this repo):
- `CLAUDE.md`: rules 1, 3, 9, 10 and 13, module ownership, the scope guard.
- `ARCHITECTURE.md` (v3): section 7 (tables), 7.1 (stock rules), 8 (order lifecycle), 13 (release scenarios: two orders compete for the last unit).
- `docs/blueprint.md`: slides 14 and 15 (stock model, the Inventory screen with Reserved and Available).
- `docs/adr/0006-phase-1-owner-answers.md`: items 4, 8 and 9, the build order, "Answers for wave 3".
- `docs/scope/oms-core.md`, row 18.
- Spec 0013 (the stock port, `order.stock_needed`, the recheck job, its Follow-up lines for feature 18).
- Spec 0014 (`safety_stock`, `sku.updated`).
- Spec 0017 ("What this gives feature 18", the lock order, the nightly check, its Follow-up line on `pgboss.job.output`) and its reviews `docs/reviews/2026-12-26-stock-1.md` and `2026-12-26-stock-2.md`.
- `docs/reviews/2026-12-25-wave-2-plan.md`, ruling 4.
- Spec 0018 (the order drawer, its Follow-up line "reservations per line").
- Specs 0019 and 0020 (the files shared in wave 3, `orderKeys.lists`, `order_lines_sku_idx`).
- `AGENTS.md`: the stock, order, audit and event conventions.
- pg-boss 12.43 as installed in this repo (`WorkOptions`).

**Practices & standards**:
- One lock order for every writer of a shared resource, to rule out deadlocks.
- Idempotent consumers behind an outbox: a handler that decides from current state and can be called again.
- Reconciliation by a periodic sweep, so that an at least once message system that loses a message still converges.
- A constraint in the database behind every invariant the business cannot afford to break.
