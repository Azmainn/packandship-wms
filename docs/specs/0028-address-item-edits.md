# 0028. Address and item edits before a label

**Date**: 2026-12-27
**Status**: Accepted (Ayaz, 27 Dec 2026)
**Changed on 29 Dec 2026**: edits E1 to E9 of the wave 6 plan (`docs/reviews/2026-12-29-wave-6-plan.md`). The migration is 0019, this spec merges before both PRs of spec 0026, and AC-2, AC-4, AC-5, AC-8 and the data model say more. The part marked Q1 waits for Ayaz.

## Summary

Spec 0019 lets a person fill a gap in an order. This spec lets the same people change what is already complete, as long as no label exists: the delivery address of any order, and the items of an order that was entered by hand or came from a file. Every save makes a new version of the order with a line in its history, and the stock reserved for it is brought in line with the new items. The line writer built here is also what the Shopify sync uses when items change in the store. For building, it means one new route, one widened route, two small columns (migration 0019) and two forms in the drawer.

**Owner basis (Ayaz, 27 Dec 2026, ADR 0006)**: the items of a store order change only in the store and arrive here by sync; its address may be fixed here; manual and CSV orders are fully editable here. The same people who create orders edit them (admins, supervisors, client admins). The tables were confirmed.

Scope row: 21 in `docs/scope/oms-core.md`. Build approach: Tracer Bullet. Tier: GA. One PR, two key (`packages/db/`, a migration). Migration 0019. It merges before both PRs of spec 0026 (the swap, Ayaz, 29 Dec 2026).

## Context

A typo in a street, a customer who wants two instead of one, a wrong product picked at entry: today each of these means cancelling the order and typing it again. Spec 0019 built the guarded writer (`writeOrderFact` with the version the person saw and a request key) and the route for the address, limited on purpose to orders that are incomplete.

Reservations hang on order lines (spec 0021: one row per line, released, never deleted), so a line can't simply be deleted. Spec 0013 asked that an edit ends with a recheck of cause `edited` and resets the stock answer whenever a product or a quantity changed. Spec 0019 asked whether earlier addresses are kept and whether the history names what changed.

No label exists in Phase 1, but the rule "no edit while a label is active" must already be in place for Phase 2.

## Requirements

**User stories**:

- As a supervisor, I want to correct an address or the items of an order that has not shipped, so that I don't cancel and type it again.
- As a client admin, I want to do the same for my own manual and CSV orders.
- As the builder of the Shopify sync, I want one writer for line changes, so that a change in the store goes through the same rules.

**Acceptance criteria**:

- **AC-1 (who and when)**: Holders of `orders.edit` (admin, supervisor, client admin within their clients) may edit an order in New, Awaiting stock, Ready to ship or On hold. In Processing the answer is `409 ORDER_IN_PROCESS`; in Shipped or Partially shipped `409 ORDER_HAS_ACTIVE_LABEL` with the text "This order has a label. Void the label first, then edit."; in any other status `409 ORDER_NOT_EDITABLE`. A test sets each status and checks the answer.
- **AC-2 (address)**: `PUT /api/v1/orders/:id/ship-to` (spec 0019) now also accepts an order whose address is complete or outside the area; `ADDRESS_ALREADY_COMPLETE` is no longer answered. The new address must be complete, as before. Its country is the country of the order's warehouse, read from `warehouses.country`, not a constant. This works for every source. For a store order `channel_address_hash` is left alone, so a later change of the address in the store still wins (spec 0026). The test sets the hash by hand and shows the edit leaves it alone, because nothing writes it on `main` until #157.
- **AC-3 (items)**: `PUT /api/v1/orders/:id/lines` takes the full wanted list for a manual or CSV order: a line with its `id` is kept, with its quantity changed if sent; a line without an `id` is added and must name an active product of that client; a line of the order that is not in the list is removed. At least one line must remain, at most 500. The same product may not appear on two lines (`SKU_ON_ORDER`). A store order answers `409 ITEMS_CHANGE_IN_STORE`.
- **AC-4 (removed lines stay)**: A removed line gets `removed_at` and is never deleted. Every reader leaves removed lines out: the drawer, the list's item column and Product filter, the gate "every line has a product", the reservation code, and the By SKU view. The list row's first item is the line with the lowest live `line_no`, not `line_no = 1`. A test lists these readers: it lives in `apps/api/src/orders/` (`live-lines.test.ts`) and scans the non test sources of `apps/` and `packages/`, so a new reader is noticed. Of spec 0027 and this spec, the PR that merges second adds `removed_at IS NULL` to the By SKU query and to `onlySku`, with a test, and adds those files to the reader list. The readers of `order_lines` on `main` that this spec teaches:
  - `apps/api/src/orders/order-detail.service.ts`
  - `apps/api/src/orders/orders.service.ts` (two places)
  - `apps/api/src/orders/order-list-query.ts`
  - `apps/api/src/channels/mappings.service.ts`
  - `packages/db/src/channels/mappings.ts` (two places)
  - `packages/db/src/orders/edits.ts`
  - `packages/db/src/orders/facts.ts` (two places)
  - `packages/db/src/stock/reservations.ts`
  - `packages/db/src/testing.ts`
  - the two SQL functions named in the data model (`app.stock_reservation_differences`, `app.reservation_guard`)
- **AC-5 (version and history)**: Each save needs the version the person saw and an `idempotency-key`. It writes, in one transaction, the change, one `order_events` row (`recheck`, cause `edited`) with `changed_parts` (`address`, `lines` or both), a version one higher, an audit row (`order.address_changed` or `order.lines_changed`, with counts and field names, never values), and the outbox event `order.edited` (`orderId`, `version`, `changedParts`). Every save through the widened address route writes `order.address_changed`; `order.address_replaced` stays in the registry for the rows that exist. `matchOrderLine` only gains the live line filter. A save that changes nothing answers the order as it is and writes nothing: `writeOrderFact` ends without a recheck when `write` reports no change, and its other callers behave as before. The history reads "Address changed" or "Items changed" with who and when, for staff and for the client.
- **AC-6 (stock)**: When a product or a quantity changed, or the address crossed the area line (spec 0022), the save passes `resetStock`. The stock code then releases what no longer fits and reserves again (spec 0021 AC-13), so the reservations match the new lines. The order keeps its place in the waiting line (`placed_at`). An order on hold gets its stock when it is released (spec 0021 AC-12).
- **AC-7 (earlier values)**: The earlier address is not kept. Removed lines are (AC-4), so the earlier items can be read.
- **AC-8 (the system writer)**: `changeOrderLines(tx, input)` in `packages/db/src/orders/edits.ts` (no `dp`: nothing it handles is encrypted) is the one writer behind AC-3 and is exported for spec 0026; the export carries `@public` with "spec 0026 PR 1", and that builder drops the tag once the export is used. Called by the system it takes no version, matches lines by `source_line_id`, accepts lines with no product, and is the only way a store order's lines change. Its lines are `{ sourceLineId, title, quantity, skuId?, externalSku?, externalVariantId? }`, the line shape of `importOrderInputSchema`. The caller resolves the product and writes its own note. Of a line it already knows, only the quantity is taken; product, title and codes stay with the store mapping. Called by the system on a manual or CSV order it throws (agent default, Ayaz to confirm; review minor 5 of #164). It works in the same four statuses as AC-1 and throws the AC-1 refusals otherwise. An empty list is refused.
- **AC-9 (the drawer)**: The drawer shows "Edit address" on every editable order and "Edit items" on manual and CSV orders; on a store order it shows the text "Change items in the store" in its place. The item form uses the product picker of spec 0019, a quantity field per line and a remove button, and warns before saving that stock is checked again. An unclear save follows the rule of `AGENTS.md` (keep the form, offer "Check again", never send by itself).
- **AC-10 (roles and isolation)**: Operators, finance and client viewers get `403`; an order outside the caller's scope answers `404`; a product of another client answers `404 SKU_NOT_FOUND`.

## Options considered

### Option 1: Edit in place, removed lines kept and marked

The order row and its lines are changed; a removed line is marked; the history names the part that changed.

**Pros**:

- Reservations, events and notes keep pointing at the same order and lines.
- Small: two columns, one writer.

**Cons**:

- The earlier address is gone after an edit.
- Every reader of lines must know about the mark.

### Option 2: A full copy of the order per version

Each edit stores a complete copy of address and lines under the new version number.

**Pros**:

- Any earlier state can be shown exactly.

**Cons**:

- Customer addresses multiply in the database, against the rule to keep as little as needed.
- Every reader must pick the newest copy; much more to build and test.

## Decision

**Chosen option**: Option 1: edit in place, with removed lines kept and marked.

**Implementation skills**: `nestjs` · `nestjs-feature` · `nestjs-testing` · `supabase-postgres-best-practices` · `shadcn` · `tanstack-query` (`.agents/skills/`)

**Calls made by the spec writer** (the owner may overrule):

- Earlier addresses are not kept; the history says who changed which part and when (runner up: encrypted copies).
- An edited order keeps its place in the stock waiting line (runner up: it goes to the end).
- Changing a line's product is a remove and an add (runner up: change it in place).
- `order.edited` is emitted now with no consumer, so that Phase 2 can drop quotes of an edited order without touching this code.
- A store order's quantity can't be reduced here even in an emergency; staff hold the order and the client changes it in the store.

## Rationale

The version, the lock and the request key already live in `writeOrderFact`, so an edit is one more fact written through it. Marking a removed line, as spec 0014 does for barcodes, is what lets spec 0021's reservations stay rows that are released and never deleted. Keeping copies of old addresses would hold more customer data than any screen needs.

One writer for lines, used by people and by the sync, means the store's changes can't take a path with fewer checks.

## Feature design

**Data model sketch** (migration 0019):

| Table | Columns |
| --- | --- |
| `order_lines` (add) | `removed_at timestamptz` (empty for a live line). The unique key on `(order_id, source_line_id)` and the product index become partial on live lines |
| `order_events` (add) | `changed_parts text[]` (empty, or values from `address`, `lines`), with a check; set only on a recheck of cause `edited` |
| two functions (bodies replaced) | `app.stock_reservation_differences` and `app.reservation_guard` read live lines only (`removed_at IS NULL`); the name, arguments, owner, grants and `search_path` of each stay |

Two SQL functions of migration 0016 read `order_lines` and know nothing of `removed_at`, so `app.stock_reservation_differences` would report every order with a removed line as `order_without_stock`. Migration 0019 therefore also replaces the body of `app.stock_reservation_differences` (needed for AC-4) and of `app.reservation_guard` (a guard for the invariant) with `removed_at IS NULL` (Q1, Ayaz to confirm).

**State transitions**: none of its own. After the save the order's status is whatever `readiness()` gives (spec 0013): for example Ready to ship back to New while stock is checked again, then Ready to ship or Awaiting stock.

**API surface** (under `/api/v1/orders`, header `idempotency-key`, answers `orderDetailSchema`):

| Endpoint | Method | Key inputs | Auth | Key errors |
| --- | --- | --- | --- | --- |
| `/:id/ship-to` (exists, widened) | PUT | `expectedVersion`, `shipTo` | `orders.edit` | `409 ORDER_VERSION_CONFLICT`, `ORDER_IN_PROCESS`, `ORDER_HAS_ACTIVE_LABEL`, `ORDER_NOT_EDITABLE`; `422 ADDRESS_INCOMPLETE` |
| `/:id/lines` (new) | PUT | `expectedVersion`, `lines` (1 to 500 of `id?`, `skuId?`, `quantity`) | `orders.edit` | the same `409`s, plus `ITEMS_CHANGE_IN_STORE`, `SKU_ON_ORDER`, `SKU_NOT_ACTIVE`; `404 LINE_NOT_FOUND`, `SKU_NOT_FOUND`; `422` |

**Value sourcing**:

| Action | Value | Source |
| --- | --- | --- |
| address | country | `warehouses.country` of `orders.warehouse_id` |
| address | problems | `checkAddress` on the new address; `not_checked` is replaced by the real result |
| lines | a new line's title | the product's `name` |
| lines | a new line's `line_no` | the highest `line_no` of the order, removed ones counted, plus 1 |
| lines | which source may edit | `isDirectOrderSource(orders.source)` |
| event | `changed_parts` | what the save changed, compared field by field before writing |
| stock | `resetStock` | true when a product or quantity differs, or `isInsideArea` gives another answer than before |
| history | the sentence | `describeOrderEvent` from `changed_parts` |

**Key invariants**:

- Every edit goes through `writeOrderFact`; nothing else writes address or lines of an existing order.
- A line is never deleted and never brought back; a removed line has no active reservation after the stock code ran.
- An order always has at least one live line.
- The version rises by one per save that changed something.

**Security model**: `orders.edit`; client admins inside their own clients; customer details stay encrypted and masked as in spec 0016; audit and events hold ids, counts and field names only.

**Critical test scenarios**:

- A quantity raised from 1 to 3 on a Ready order with one unit free: the order goes to Awaiting stock, its reservation is released, and a new version and history line exist, verifies **AC-3**, **AC-5**, **AC-6**.
- A removed line leaves the drawer, the list, the gate and (once spec 0027 is on `main`) the By SKU count, and its reservation is released, verifies **AC-4**, **AC-6**.
- Two people save at once: the second gets `ORDER_VERSION_CONFLICT`, verifies **AC-5**.
- An address moved from another country into the warehouse's country lets the order leave "Outside our area", verifies **AC-2**, **AC-6**.
- Each status outside the four answers its own refusal; a store order refuses an item edit, verifies **AC-1**, **AC-3**.
- A retry with the same key writes nothing twice, verifies **AC-5**.
- An operator gets `403`; another client's order `404`, verifies **AC-10**.

## Build plan

1. Migration 0019 and every reader of lines taught the mark (the list under AC-4; By SKU by whichever PR merges second), satisfies **AC-4**.
2. `changeOrderLines`, the widened address writer, the two routes, the audit and outbox entries, with integration tests, satisfies **AC-1** to **AC-3**, **AC-5** to **AC-8**, **AC-10**.
3. The two forms in the drawer, the history sentence and browser tests, satisfies **AC-9**.

Some existing tests of spec 0019 change on purpose: `ADDRESS_ALREADY_COMPLETE`, `order.address_replaced`, and `ORDER_NOT_EDITABLE` for Processing and Shipped. The PR body lists them.

## Consequences

**Positive**:

- A mistake is fixed in place, with a record of who changed what.
- The Shopify sync gets its line writer.

**Negative / tradeoffs**:

- After an edit the old address can't be shown.
- An item edit drops a Ready order back until stock answers again, usually within seconds; if stock is short the order now waits.
- Every later reader of `order_lines` must filter on `removed_at`; a test lists the readers so a new one is noticed.

**Neutral**:

- The refusals for Processing and for an active label can only be reached in tests until Phase 2.

## Follow-up

- [ ] Spec 0019: its rule "an order that is complete can't be changed here" ends with this spec; `ADDRESS_ALREADY_COMPLETE` leaves the route, and the country constant in `edits.ts` becomes the warehouse's country.
- [ ] Spec 0021: the reservation code reads live lines only.
- [ ] Specs 0020 and 0027: their line queries leave removed lines out (0027 as AC-4 says: the PR that merges second does it).
- [ ] Phase 2: the real check for an active label, and a consumer of `order.edited` that drops quotes.
