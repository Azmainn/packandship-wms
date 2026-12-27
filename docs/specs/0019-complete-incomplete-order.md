# 0019. Complete an incomplete order

**Date**: 2026-12-27
**Status**: Accepted (Ayaz, 27 Dec 2026)

## Summary

A manual order may be saved with an address that has a gap or with a typed line that names no product, and until now nothing could finish it. This spec adds two small actions to the order drawer: save a complete address, and match a typed line to a product of the catalog. Each save runs the order's checks again, so the order moves to Ready to ship by itself once nothing else fails. For building, it means two routes, two writers beside the order code, one new permission and two forms in the drawer. No table changes.

**Owner basis (Ayaz, 27 Dec 2026, ADR 0006 "Answers for wave 3")**: admins, supervisors and client admins may complete an order. The address of any incomplete order can be fixed, whatever its source; products are matched by hand only on orders entered by hand or from a file. The new address must be complete to be saved. A match changes the product only, never the quantity. No recommended call was overruled.

Scope row: 21a in `docs/scope/oms-core.md`, first in wave 3. Build approach: Tracer Bullet. Tier: GA. Two PRs. Slice 1 is two key (`packages/db/`, `packages/domain/src/policy/`): it waits for Ayaz and goes on the Owed list of ADR 0006 for Alif. Slice 2 is judged by its paths and, as planned, touches no two key path. No migration, so it takes no migration slot. Editing what is already complete stays with row 21 (wave 5).

## Context

Spec 0016 lets a person save an order that can't ship yet, on purpose, and warns that it can't be changed afterwards. Such an order waits in New with "Address incomplete", "Product not matched" or both, and the only way out today is to enter it again. Store orders (feature 23) arrive in this same wave and can carry the same address gaps.

The order code has firm rules this feature must keep. A status changes only through `applyOrderCommand`. A fact the checks look at (address, lines, payment) changes only through `writeOrderFact`, which locks the order and rechecks it. Customer details are encrypted and never reach a log, an error or the audit log. Every write route takes an idempotency key and follows the form rules of 25 Dec 2026.

Two things were open. Row 21a and spec 0016 ask for "the version the person saw", but `writeOrderFact` takes no version and no request key (spec 0013 AC-24). And nobody had decided who may complete an order, or whether a new permission is needed.

Reservations (feature 18) and the store mapping (feature 23) are built in the same wave, so this feature must stay out of their way: it reserves nothing, and it does not match a store's products.

## Requirements

**User stories**:
- As a supervisor, I want to add the missing ZIP to an order, so that it ships without being entered twice.
- As a client admin, I want to match what I typed to one of my products, so that my order moves on without a call to the warehouse.
- As warehouse staff, I want a completed order to appear under Ready to ship by itself, so that I never have to move it by hand.
- As the owner, I want to see who completed an order and when, so that a wrong address can be traced.
- As the builders of features 18, 21 and 23, I want one guarded way to change an order's facts, so that nothing is written beside it.

**Acceptance criteria**:

The writers and the routes (slice 1)

- **AC-1**: The permission table gains `orders.edit` with `admin`, `supervisor` and `client_admin`, placed after `orders.create`. Both new routes carry `@Can("orders.edit")`. `finance`, `operator` and `client_viewer` get `403 FORBIDDEN` with the usual `authz.denied` audit row and nothing else written. No controller, service or page checks a role name.
- **AC-2**: `writeOrderFact(tx, orderId, write, recheck, guard?)` takes an optional fifth argument `guard` with `expectedVersion` and `requestKey`. After the lock and before `write` runs: (1) when `requestKey` is given and an event of this order holds it, a stored `recheck` with the same cause returns `{ order, event, rechecked: true, repeated: true }` and runs nothing, and any other stored event throws `OrderRequestKeyConflictError`; (2) when `expectedVersion` is given and differs from the order's, it throws `OrderVersionConflictError` with the current version. It then passes `requestKey` on to `applyOrderCommand`. The result always carries `repeated`. A call without `guard` behaves as before, and every test of spec 0013 passes unchanged. This changes spec 0013 AC-24 on purpose.
- **AC-3**: `PUT /api/v1/orders/:id/ship-to` replaces the whole address. The body is strict: `expectedVersion` (whole number from 1) and `shipTo`, the same nine optional text fields as in `manualOrderInputSchema` (no `country`). In one `withScope` transaction the service calls `replaceOrderAddress` (`@pns/db`), which normalizes the address with country `US`, writes every column of `encryptShipTo` (the encrypted fields, the search hashes, the country) and sets `address_problems` to empty, through `writeOrderFact` with cause `edited`. A field left empty is stored as none, also when it held a value before. The answer is `200` with the order as `orderDetailSchema`.
- **AC-4**: The address route refuses, in this order after the shared checks of AC-7: an order whose `address_problems` is empty with `409 ADDRESS_ALREADY_COMPLETE`; a new address that still has a problem with `422 ADDRESS_INCOMPLETE` and `details.addressProblems` (the codes of `checkAddress`, never a value). There is no flag to save an incomplete address. An order marked `not_checked` is completed by saving its address, changed or not.
- **AC-5**: `PUT /api/v1/orders/:id/lines/:lineId/sku` gives a product to a line that has none. The body is strict: `expectedVersion` and `skuId` (UUID). The service calls `matchOrderLine` (`@pns/db`), which sets `order_lines.sku_id` and nothing else: `title`, `quantity`, `external_sku` and `line_no` stay. Because the line's product changed, `writeOrderFact` resets the stock answer by itself. The answer is `200` with the order as `orderDetailSchema`.
- **AC-6**: The match route refuses, in this order after the shared checks of AC-7: a line that is not a line of this order with `404 NOT_FOUND` ("Order line not found"); an order whose source is not in `DIRECT_ORDER_SOURCES` with `409 LINE_MATCH_NOT_ALLOWED`; a line that already has a product with `409 LINE_ALREADY_MATCHED`; then `422 VALIDATION_FAILED` at `skuId` with the issue code `sku_not_found` (not a product of the order's client, unknown or out of scope), `sku_not_active` (archived) or `sku_on_order` (on another line of this order). No code compares a source with a named channel.
- **AC-7**: Both routes share these checks, in this order: `401`; `403`; an id that is not a UUID `400`; a missing or malformed `idempotency-key` header or a body that breaks its schema `422 VALIDATION_FAILED` with field paths; an order out of scope, of another org or missing `404 NOT_FOUND`; a repeated key (AC-8); a version that moved on `409 ORDER_VERSION_CONFLICT` with `details.currentVersion`; a status other than `NEW` or `ON_HOLD` `409 ORDER_NOT_EDITABLE`. The address route accepts an order of any source. A refusal writes nothing and stores no key, so the same key may come again with a corrected body.
- **AC-8**: The key is stored on the event as `edit:address:<key>` or `edit:line:<lineId>:<key>`. A save whose key is already stored answers `200` with the order as it is now and writes nothing, before the version is compared. Tests: the same save 5 times in a row and 5 times at once with one key gives one event and one audit row; 5 saves at once with 5 keys and the same version give one `200` and four `409 ORDER_VERSION_CONFLICT`, and the version rose by exactly one.
- **AC-9**: Every accepted save writes exactly one `order_events` row (`recheck`, cause `edited`) and raises the version by one, and the order's status and blockers are what the checks then say. For an active, shipping only client the save that fills the last gap moves the order to `READY_TO_SHIP` in the same transaction. For a stock control client it leaves `NEW` with exactly `[stock_pending]` and emits one `order.stock_needed`. An order with a second gap stays `NEW` with the blocker that is left. An order `ON_HOLD` stays held with its hold fields untouched and its blockers updated.
- **AC-10**: Each accepted save writes one audit row in the same transaction, never on a repeat: `order.address_replaced` (no details) or `order.line_matched` (`lineId`, `skuId`), with the order as target and its `client_id`. `describeOrderEvent` reads a `recheck` with cause `edited` for staff as "Order updated." followed by the result ("All checks passed. Ready to ship.", "Can't ship yet: ...", "Nothing is failing."); what a client reads does not change. The earlier address is overwritten and kept nowhere. No customer detail reaches a log line, an error, an audit row or an event.
- **AC-11**: An API test inside `pnpm run ci`, with two orgs and two clients of org A on two warehouses, calls both routes as each of the six roles and checks the role table in Feature design: who gets `200`, who `403`, who `404` for which client, that a forged body key (`country`, `status`, `clientId`, `quantity`, `title`) is refused, that a signed out caller gets `401`, and that a refusal leaves the order, its version and its history as they were.

The drawer (slice 2)

- **AC-12**: `OrderDrawer` and `OrderDetailBody` take `canEdit` (false when left out), which `orders/page.tsx` and `orders-panel.tsx` pass on from `meCan(me, "orders.edit")`. With it, and only while the status is New or On hold: Ship to shows a plain button when `addressProblems` is not empty, "Add address" when no address field is stored or it can't be read, else "Fix address"; each line with no product on an order from a direct source shows a plain button "Match product". Without `canEdit`, and on every other order, the drawer is as it was. While one of the two forms is open, no other opener shows. One pure function in `apps/web/lib/order-edit.ts` decides all of this.
- **AC-13**: The address form opens in place of the address, with the nine fields of the New order form (State is the same list), filled from `order.shipTo`. State starts empty when the stored value is not one of the codes; every field starts empty when the address can't be read. The browser runs the same checks as the server and shows each problem at its field in the words of `ADDRESS_PROBLEM_LABELS` (for the ZIP: "Enter a 5 digit ZIP, or ZIP+4"); nothing is sent while a problem is left. The buttons are "Save address" (the main button) and "Cancel". There is no country field and no "Save anyway".
- **AC-14**: "Match product" opens in the line's place the product search of the New order form, for the order's client, without the choice to use the text as a description. The search moves to `apps/web/components/app/product-picker.tsx` and the New order form uses it from there with no change in what it does. A product already on the order reads "Already on this order" and can't be picked. A search with no result adds "Not in the catalog yet? Add the product under Inventory first." A pick leads to one confirm step: `Match "<line title>" to <SKU code>, <product name>?`, the line "This can't be undone here.", and the buttons "Match product" (the main button), "Back" and "Cancel".
- **AC-15**: Both forms follow the form rules of `design.md` ("Forms and lists"). Their state lives with the order in the page's memory (`apps/web/lib/order-edit-state.ts`, on the pattern of `note-state.ts`), never in the browser's storage, and goes at a save, at Cancel, at sign out and at a reload. One key is made per opening and sent with every save of it. `expectedVersion` is the `orderVersion` of the order on screen when the button is pressed, and "Check again" sends the same body. While a save runs every field and button is inert, and the drawer does not close. A save with no clear answer (no answer in 30 seconds, a lost connection, an unreadable answer, a `5xx`) shows "The address may not be saved." or "The match may not be saved." and leaves "Check again" only. A `409 ORDER_VERSION_CONFLICT` reads the order again: when the part is still open the form stays with what was typed and says "This order changed. Check it and save again."; otherwise, and for every other `409`, the form closes and a toast says "This order was changed by someone else. Nothing was saved." A `422` shows at its field; a refused product says "This product can't be used. Pick another." and leads back to the search. A `403` or a `404` shows on the form, which stays. A session that ended keeps the form and what was typed. A form with typed text or a pick counts as an open form (`useOpenForm`).
- **AC-16**: After a save the form closes, the order, its history and the Orders lists are read again (the lists by `orderKeys`), and one toast says what happened: "Address saved." or "Product matched.", then `Order PS-000123 is ready to ship.`, `Order PS-000123 stays on hold.` or `Order PS-000123 still can't ship: <blocker labels>.`, built from the answer's `number`, `status` and `blockers` by one function, `editSavedToast` in `apps/web/lib/order-edit.ts` (spec 0021 adds a case to it). In Items, a line whose product's name differs from its title shows the SKU code and the product's name under the title; the typed words stay the title.
- **AC-17**: The warning of spec 0016 (`INCOMPLETE_WARNING`) ends "You can complete it later from the order. It can't be cancelled yet." in place of its last sentence. The "saved as incomplete" toast and its "View" action stay as they are.
- **AC-18**: A browser test inside `pnpm e2e` (`apps/web/e2e/order-complete.spec.ts`) makes its own clients through the API: A active and shipping only, B active with stock control. The admin saves an order for A with no ZIP and one typed line, opens it, chooses "Fix address", sees the ZIP error with nothing sent, adds the ZIP and reads "still can't ship: Product not matched"; then matches the line through the confirm step and reads "is ready to ship". The order is on Ready to ship, its drawer shows no opener, and its history reads "Order updated." twice. The same for B ends in "Waiting for stock check". An operator sees no opener. The client admin of A completes an order of A. The drawer with each form open passes the axe check in both themes at two widths.
- **AC-19**: Nothing else changes: no migration, no table, column, index, grant or policy, no event type, no queue, no environment variable. `writeOrderFact` loses its `@public` knip tag, and `pnpm knip` is clean.

## Options considered

### Option 1: Two small saves, each with its own route and writer

One route for the address and one for a line, each through `writeOrderFact`, each offered where its gap shows in the drawer.

**Pros**:
- A person saves what they know today; the rest can follow tomorrow.
- Each rule (must be complete, must be a typed line) sits in one writer and one test.

**Cons**:
- An order with two gaps takes two saves and two history rows.

### Option 2: One "Complete order" form and route

One form with the address and every typed line, saved together.

**Pros**:
- One save, one history row.

**Cons**:
- A person who lacks one answer can save nothing.
- One route with two sets of rules and a mixed error answer; a store order would need half of it switched off.

### Option 3: Build the general edit of row 21 now, limited to incomplete orders

**Pros**:
- No second pass in wave 5.

**Cons**:
- It has to settle reservations, quantities, removed lines and kept addresses now, while feature 18 is still being built. The first feature of the wave would become the largest.

## Decision

**Chosen option**: Option 1: two small saves, each with its own route and writer.

An incomplete order is completed part by part: a complete address or a product for a typed line, each saved alone through `writeOrderFact` with the version the person saw, and only while that part has a gap.

**Implementation skills**: `nestjs` · `nestjs-feature` · `nestjs-testing` · `supabase-postgres-best-practices` · `shadcn` · `tanstack-query` · `playwright-cli` (all in `.agents/skills/`)

## Rationale

The rule "fill a gap, never change what is complete" keeps this feature clear of reservations: an incomplete order has not asked for stock yet, so nothing has to be released. That is why the rule is per part and why the quantity stays out.

The calls made here, each with its runner up:

- The gap rule is per part, not per order. Runner up: everything stays open while the order waits for either. It would make a typo fixable only when an unrelated line happens to be unmatched.
- New and On hold may be completed; a held order stays held. Runner up: New only, which would leave an "Address problem" hold with no way to fix the address.
- A new permission `orders.edit`. Runner up: reuse `orders.create`. Row 21 needs the action anyway, and the two may differ later.
- The version and the key are checked inside `writeOrderFact`, before the write. Runner up: check the version in the `write` callback and have no key. Then a lost answer would read as "the order changed" and the form rules could not give a clear "Check again".
- The stored key starts with the action and, for a line, its id (spec 0013 asks that keys start with the caller's name). So a key used again for another part is a new request, never a false repeat.
- One history sentence, "Order updated.", and two audit actions. Runner up: a column that says which part changed. It needs a migration, in a wave where features 17, 18 and 23 each wait for the one migration slot.
- The typed words stay as the line's title, as a store's line keeps the store's title. Runner up: replace it with the product's name, which would lose what the person asked for.
- A match asks once more before it saves, because it can't be undone here. Runner up: save on pick.
- The blue main button shows only inside an open form; the openers are plain. An incomplete order has no other main action, and Buy label (Phase 2) can never apply to it. Runner up: all plain, as the note form.
- The answer is read by `OrderDetailService.get` after the commit, so `order-detail.service.ts` and `order-reader.ts` are not edited. Runner up: read inside the transaction with a second copy of the reader.
- Decided while writing: the hint about the catalog is plain text with no link, so only one new prop (`canEdit`) passes through the Orders page, which feature 17 rebuilds.

## Feature design

**Data model sketch**:

No table, column, index, grant or policy changes. What is written:

| Table | Written by | What |
| --- | --- | --- |
| `orders` | `replaceOrderAddress` | the nine `ship_to_*_enc` columns, the five search hashes, `ship_to_country = 'US'`, `address_problems = '{}'` |
| `order_lines` | `matchOrderLine` | `sku_id` of one line |
| `orders` | `applyOrderCommand` only | `status`, `order_version`, `readiness_blockers`, `stock_state` |
| `order_events` | `applyOrderCommand` only | one row per save: `recheck`, cause `edited`, `request_key` |
| `audit_log` | the two writers | `order.address_replaced`, `order.line_matched` |
| `outbox` | `applyOrderCommand` only | `order.stock_needed`, when the order comes to want stock |

Read only: `skus` (`id`, `status`, by name), `order_lines` of the order. One event per `(order_id, request_key)` is the existing unique index.

**State transitions**:

None of its own. Every save ends in a `recheck` with cause `edited`:

| Before | After the save | When |
| --- | --- | --- |
| `NEW` | `READY_TO_SHIP` | no check fails any more (shipping only client) |
| `NEW` | `NEW` | another gap is left, the client is not active, or the stock check has not answered (`stock_pending`) |
| `NEW` | `AWAITING_STOCK` | only when the stored stock answer is `short` and nothing else fails |
| `ON_HOLD` | `ON_HOLD` | always; the blockers update |
| any other status | refused | `409 ORDER_NOT_EDITABLE` |

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/orders/:id/ship-to` | PUT | header `idempotency-key` (UUID, req); body `expectedVersion` (int, req), `shipTo` (object, req: `name`, `company`, `address1`, `address2`, `city`, `region`, `postalCode`, `email`, `phone`, each optional text up to 1,000) | `200` the order (`orderDetailSchema`) | `@Can("orders.edit")` | `400`; `401`; `403`; `404 NOT_FOUND`; `409 ORDER_VERSION_CONFLICT`, `ORDER_NOT_EDITABLE`, `ADDRESS_ALREADY_COMPLETE`, `ORDER_REQUEST_KEY_CONFLICT`; `422 VALIDATION_FAILED`, `ADDRESS_INCOMPLETE` |
| `/api/v1/orders/:id/lines/:lineId/sku` | PUT | header `idempotency-key` (UUID, req); body `expectedVersion` (int, req), `skuId` (UUID, req) | `200` the order (`orderDetailSchema`) | `@Can("orders.edit")` | `400`; `401`; `403`; `404 NOT_FOUND` (order or line); `409 ORDER_VERSION_CONFLICT`, `ORDER_NOT_EDITABLE`, `LINE_MATCH_NOT_ALLOWED`, `LINE_ALREADY_MATCHED`, `ORDER_REQUEST_KEY_CONFLICT`; `422 VALIDATION_FAILED` (`skuId`: `sku_not_found`, `sku_not_active`, `sku_on_order`) |

Functions in `@pns/db` (`packages/db/src/orders/edits.ts`), both in the caller's transaction:

- `replaceOrderAddress(tx, dp, { orderId, shipTo, expectedVersion, requestKey })`
- `matchOrderLine(tx, { orderId, lineId, skuId, expectedVersion, requestKey })`

Each returns `{ order, repeated }` and throws `OrderNotFoundError`, `OrderVersionConflictError`, `OrderRequestKeyConflictError` or `OrderEditRefusedError` (new, in `errors.ts`: a `code` from `ORDER_NOT_EDITABLE`, `ADDRESS_ALREADY_COMPLETE`, `ADDRESS_INCOMPLETE`, `LINE_NOT_FOUND`, `LINE_MATCH_NOT_ALLOWED`, `LINE_ALREADY_MATCHED`, `SKU_NOT_FOUND`, `SKU_NOT_ACTIVE`, `SKU_ON_ORDER`, and `problems` for an incomplete address). The service maps them to the answers above; anything else is a `500`.

**Write steps** (the order matters; inside `writeOrderFact`):

1. Lock the order row, else not found.
2. The stored key is found: return the repeat. Nothing below runs.
3. Compare the version.
4. In `write`: the status is `NEW` or `ON_HOLD`, else refuse. Then the part's own checks (AC-4 or AC-6). Then the one update.
5. Write the audit row.
6. `applyOrderCommand` with `recheck`, cause `edited`, and the key.

**Value sourcing**:

| Action | Value produced or shown | Source |
| --- | --- | --- |
| both | the order's org and client | the locked order row, never the body |
| both | `expectedVersion` | the body; the web sends `orderVersion` of the order on screen |
| both | the request key | header `idempotency-key`, read by `common/idempotency-key.ts`; the web makes one UUID per opening of a form |
| both | the stored key | `edit:address:<key>`, or `edit:line:<lineId>:<key>` with the path's `lineId` |
| both | the actor on the event and the audit row | the transaction's `app.user_id` |
| both | status, blockers, version after the save | `applyOrderCommand` |
| both | the answer | `OrderDetailService.get(auth, id)` after the commit |
| address | the country | the constant `US` |
| address | whether the new address is complete | `checkAddress(normalizeShipTo({ ...shipTo, country: "US" }))` is empty |
| address | whether the address may be replaced | `orders.address_problems` of the locked row is not empty |
| address | the stored columns | `encryptShipTo(dp, { orgId, orderId }, the normalized address)` |
| match | whether the order may be matched by hand | `isDirectOrderSource(orders.source)` |
| match | the line | `order_lines` where `id` is the path's `lineId` and `order_id` is the order |
| match | the product | `skus` (`id`, `status`) where `id` is the body's `skuId` and `client_id` is the order's client |
| match | whether the product is on the order | another `order_lines` row of the order with that `sku_id` |
| match | the stock reset | `writeOrderFact`, which sees that the line's product changed |
| drawer | who sees the openers | `meCan(me, "orders.edit")` as `canEdit`, `order.status`, `order.addressProblems`, each line's `sku`, `isDirectOrderSource(order.source)` |
| address form | the first values | `order.shipTo`; State only when it is a code of `SHIP_TO_REGIONS` |
| address form | the text of a problem | `ADDRESS_PROBLEM_LABELS` by the codes of `checkAddress` or of `details.addressProblems` |
| match step | the product choices | `GET /api/v1/skus?clientId=<order.client.id>&q=` |
| match step | products already on the order | `order.lines[].sku.id` |
| confirm step | the title, code and name | `line.title`; the picked product's `sku` and `name` |
| toast | the number and the result | `number`, `status`, `blockers` of the answer; labels from `READINESS_BLOCKER_LABELS` |
| Items | code and name under the title | `line.sku.sku`, `line.sku.name`, shown when the name differs from `line.title` |

**Role table** (what AC-11 checks):

| Role | Both routes |
| --- | --- |
| admin | yes, any client of the org |
| supervisor | yes, the clients of its warehouses; any other client `404` |
| client admin | yes, its granted clients; any other client `404` |
| finance, operator, client viewer | `403` |

**Key invariants**:
- An address is replaced only while it has a problem, and only by a complete one. A line gets a product only while it has none.
- A match never changes a title or a quantity, and a product is on one line of an order at most.
- A line is matched by hand only on an order from a direct source; a store's lines are matched by that store's mapping (feature 23).
- Every save goes through `writeOrderFact`, names the version it saw, writes one history row and one audit row, and raises the version by one. A repeat writes nothing.
- Nothing here writes a status, reserves stock or decrypts an address.

**Security model**:
- Action `orders.edit` (admin, supervisor, client admin), deny by default through `@Can`; a refusal writes `authz.denied`.
- Both routes run inside `withScope`, so row level security limits the order, its lines and the products to the caller's org and visible clients. What a caller can't see is "not found".
- The address is personal data: encrypted by `encryptShipTo` with the order's id bound in, never logged (`shipTo` is a name the redaction already censors), never in an error or an audit row. Errors carry field paths and codes only.
- No public route and no rate limit of its own.

**Critical test scenarios**:
- Happy path, address: an order with no ZIP for a shipping only client gets a full address and answers `READY_TO_SHIP`, with one event, one audit row and readable stored fields, verifies **AC-3**, **AC-9**, **AC-10**.
- Happy path, match: a typed line gets a product; title and quantity stay; a stock control client's order ends in `NEW` with `[stock_pending]` and one `order.stock_needed`, verifies **AC-5**, **AC-9**.
- Address refusals: a complete address can't be replaced; an address that still lacks a field is `422` with its codes and nothing stored; a `not_checked` order is completed by an unchanged address, verifies **AC-4**.
- Match refusals: a line of another order, a store order, a matched line, a product of another client, an archived product, a product already on the order, verifies **AC-6**.
- Shared checks: each of `READY_TO_SHIP`, `AWAITING_STOCK` and `CANCELLED` is `409 ORDER_NOT_EDITABLE`; a held order is completed and stays held; a store order's address is accepted, verifies **AC-7**, **AC-9**.
- Version and repeats: a stale version is `409` with the current one; the tests of AC-8; a key used for the address and then for a line is two saves, verifies **AC-8**, **AC-2**.
- The guard: `writeOrderFact` without `guard` as before; with a stored key `write` never runs; the tests of spec 0013 unchanged, verifies **AC-2**.
- Permissions and isolation: the role table over two orgs and two warehouses; the permission snapshot shows the one new row, verifies **AC-1**, **AC-11**.
- History and audit: the sentence for every result, for staff and for a client, with no raw code; no customer detail in any row, verifies **AC-10**.
- Drawer: which openers show for each role, status, source and gap; one form at a time, verifies **AC-12**.
- Forms: the field errors, the confirm step, a held back answer, "Check again" with the same key and body, a version conflict with the part still open and with it closed, verifies **AC-13**, **AC-14**, **AC-15**.
- After a save: each toast text, the refreshed lists, the code and name under a matched title, the new warning text, verifies **AC-16**, **AC-17**.
- The browser walk with axe, verifies **AC-18**. No migration, no new event, knip clean, verifies **AC-19**.

## Build plan

Tracer Bullet in two PRs. Slice 1 is a thread through the database, the domain and the API that a test can drive end to end. Slice 2 puts the drawer on it. Slice 2 starts from a `main` that holds slice 1.

**Slice 1 (two key PR)**:
1. `orders.edit` in the permission table, with its snapshot, satisfies **AC-1**.
2. The fifth argument of `writeOrderFact` and its tests, satisfies **AC-2**.
3. `replaceOrderAddress`, `matchOrderLine` and `OrderEditRefusedError`, the two audit actions, and the history sentence, with their tests, satisfies **AC-3** to **AC-10**.
4. The two body schemas, the two routes with their error mapping, and the API test of roles and isolation, satisfies **AC-3** to **AC-8**, **AC-11**.

Files slice 1 owns (new): `packages/db/src/orders/edits.ts`, `edits.test.ts`; `apps/api/src/orders/order-edit.controller.ts`, `order-edit.service.ts`, `order-edit.e2e.test.ts`.
Files slice 1 edits: `packages/db/src/orders/write-fact.ts`, `errors.ts`, `index.ts`; `packages/domain/src/policy/table.ts` and its test; `packages/domain/src/orders/history.ts` and its test; `packages/shared/src/audit.ts` and its test; `packages/shared/src/orders.ts` (two schemas added at the end); `apps/api/src/orders/orders.module.ts` (two lines).

**Slice 2 (ordinary PR)**:
5. The product search moved to its own file; the pure parts in `lib/order-edit.ts` with their tests, satisfies **AC-12**, **AC-14**.
6. The openers, the address form and the match step in the drawer, with the state per order, satisfies **AC-12** to **AC-15**.
7. The toasts, the refreshes, the matched line in Items and the new warning text, satisfies **AC-16**, **AC-17**.
8. The browser test, and a last check that nothing else changed, satisfies **AC-18**, **AC-19**.

Files slice 2 owns (new): `apps/web/components/app/product-picker.tsx`, `order-address-form.tsx`, `order-line-match.tsx`; `apps/web/lib/order-edit.ts`, `order-edit.test.ts`, `order-edit-state.ts`; `apps/web/e2e/order-complete.spec.ts`.
Files slice 2 edits: `apps/web/components/app/order-drawer.tsx` (Items, Ship to, `canEdit`, the close rule) and its test; `order-form-dialog.tsx` (the search is imported); `orders-panel.tsx` and `app/(app)/orders/page.tsx` (one prop each); `apps/web/lib/orders.ts` and `orders.test.ts` (one text); `apps/web/e2e/manual-order.spec.ts` (one line).

Not touched by either slice: `orders.service.ts`, `orders.controller.ts`, `order-detail.service.ts`, `order-reader.ts`, `orders-table.tsx`, `packages/db/src/testing.ts`, the worker, any migration.

## Consequences

**Positive**:
- An order saved incomplete can be finished where it is read, and reaches Ready to ship with no extra step.
- A store order with an address gap has a fix on the day feature 23 lands.
- `writeOrderFact` now guards the version and the key for every later writer (features 21, 23, 24).
- No migration, so the first feature of the wave waits for nothing.

**Negative / tradeoffs**:
- A mistake can't be undone here. A wrong match, or a typo in an address that is otherwise complete, waits for cancel (feature 20, wave 4) or row 21 (wave 5). The confirm step says so.
- A typed line can't be matched to a product that is already on the order, and its quantity can't be changed. Such an order stays incomplete until then.
- A client admin can match only what the catalog holds; staff add a missing product first.
- The history says "Order updated." and not which part. The audit log has the exact action, and only admins read it.
- The earlier address is gone after a save.
- An address fixed here on a store order may differ from the store's. What a later update from the store does to it is feature 24's call.
- Every save raises the version, so a second person with the same order open gets "This order changed" on their next save.
- A store order's line with no product shows no button until feature 23 gives it one.
- On hold can be reached only in tests until feature 20, so that path has no check by a person on staging yet.
- The drawer file is shared with feature 18 (reservations per line in Items), and the Orders page files with feature 17. `orders-panel.tsx`, `orders/page.tsx` and `apps/web/lib/orders.ts` belong to spec 0020: slice 2 starts from a `main` that holds the follow-ups PR (#134), adds one prop to each of the first two and only the `INCOMPLETE_WARNING` text to the third, and rebases if slice 1 of spec 0020 merged first.

**Neutral**:
- These change on purpose: spec 0013 AC-24 (the guard), spec 0016 (the warning text), spec 0018 AC-16 (the sentence for an edit), AC-19 (the drawer is no longer read only but for notes, and has a main button inside an open form) and AC-20 (code and name under a matched title), and the table of spec 0005 (one new row).
- `GET /api/v1/me` lists one more permission for three roles.
- The New order form's search lives in its own file; what it does is the same.

## Follow-up

- [ ] Scope row 21a: link this spec, add the mark "two key (slice 1)", and write the two slices as its tasks. The main session edits the row.
- [ ] ADR 0006 "Owed": add the slice 1 PR to Alif's list when it merges.
- [x] Moderator (`docs/reviews/2026-12-27-wave-3-plan.md`): check this spec's file lists against specs 0020 and 0021. Shared files are `order-drawer.tsx`, `orders-panel.tsx`, `orders/page.tsx`, `apps/web/lib/orders.ts`, `packages/shared/src/orders.ts`, `orders.module.ts` and the policy table.
- [ ] Feature 18: a completed order asks for stock through the existing `order.stock_needed`; add reservations to Items from a `main` that holds slice 2.
- [ ] Feature 23: build its mapping and payment writers on the guarded `writeOrderFact`; give a store's unmatched line its own way to a product, and reuse `product-picker.tsx`.
- [ ] Feature 24: decide what a store's update does to an address fixed here.
- [ ] Feature 21: reuse `orders.edit`; edit what is complete, quantities and lines; decide whether earlier addresses are kept and whether the history names the part that changed (a column on `order_events`).
- [ ] Feature 20: when cancel ships, remove the last sentence of the warning.
- [ ] `/sync`: spec 0013 (AC-24, and feature 21a as the one that clears `not_checked`), `AGENTS.md` (edits go through `replaceOrderAddress` and `matchOrderLine`; `orders.edit`), `ARCHITECTURE.md` section 13 (the two routes), `design.md` (the main button inside an open form of a drawer).
