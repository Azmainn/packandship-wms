# 0017. Stock ledger core and opening stock

**Date**: 2026-12-25
**Status**: In Progress

## Summary

This spec gives the warehouse a stock record it can trust: a permanent ledger (a list of every stock change that is never edited or deleted) and, beside it, the on hand number of each product, which the database itself keeps equal to the ledger and never lets drop below zero. Staff enter a first count of each product (opening stock) in a table on screen, and a supervisor or admin can correct a number later with a reason. Everyone sees on hand per product on a new Stock tab under Inventory; clients see only their own. For building, it means one migration with three tables, one writer function that every later stock feature calls, five API endpoints, one nightly check, and a small change to two client commands so that a client with stock on the shelves cannot be archived or switched to shipping only.

**Owner basis (Ayaz, 25 Dec 2026)**: opening stock is the first count, once per product, and every later change is a correction with a reason (Q1 A); the full list of eight reasons (Q2 A); operators, supervisors and admins enter opening stock, supervisors and admins correct, in one step (Q3 A); a table on screen, up to 200 products per post (Q4 A); a client with stock on hand cannot be archived or switched to shipping only (Q5 A); the data model was confirmed as drafted. No recommended call was overruled. Settled earlier: stock control is the default and shipping only is a switch per client (ADR 0006 item 4), one warehouse at launch, no negative stock, and product archive comes after this feature. The full list is in [rationale.md](rationale.md), "Decision log".

Scope row: feature 14 in `docs/scope/oms-core.md` (GitHub issue #8, first slice). Lane: Ayaz (ADR 0006). Build approach: Tracer Bullet. Tier: GA. Both PRs here are two key PRs (stock, a migration, the worker, the clients module): each waits for Ayaz and Alif. It builds on spec 0014, which is merged (PR 119: `sku_barcodes`, the column grants on `skus`, the Inventory page). The PR of slice 1 needs the client slice of spec 0015 (migration 0011) on `main`, for its migration number and for the client rule of AC-19. The spec was checked by the wave 2 plan (`docs/reviews/2026-12-25-wave-2-plan.md`) and by an independent second opinion (`docs/reviews/2026-12-25-spec-0017-second-opinion.md`); what they changed is listed in [rationale.md](rationale.md).

## Requirements

**User stories**:
- As an operator, I want to type the first count of a client's products into one table, so that the system knows what is on the shelf before any order asks for it.
- As a supervisor, I want to add or remove units of a product with a reason, so that a typo, a broken unit or a late delivery is put right without anyone overwriting a number.
- As Ayaz (stock lane), I want every change to be one ledger row and the on hand number to follow from it inside the database, so that no code path can make the two disagree.
- As an admin, I want a repeated click or a retried request to post nothing twice, so that a slow network never doubles the stock.
- As a client user, I want to see how many units of each of my products the warehouse holds, and nobody else's.
- As the owner, I want a client's stock cleared before the client is archived or switched to shipping only, so that no stock is left hanging.
- As the builder of reservations (feature 18), I want one lock order, one read of sellable on hand and one event per stock change, so that reservations add rows and not rework.

**Acceptance criteria**:

- **AC-1 (tables)**: One forward only migration (it takes the next free number when its PR is ready, see Build plan) creates `locations`, `stock_movements` and `stock_balances` as in the data model, each with row level security, its policies and its grants in the same file. It inserts one location for every existing warehouse (code `GENERAL`, name "General stock", type `sellable`, `is_default` true), and creates the trigger of AC-3 and the function of AC-17. `pnpm db:seed` gives a new org's warehouse the same location, and a second run adds nothing. The catalog tests (`schema.test.ts`, `rls.test.ts`) list `locations` as an org table and the other two as client owned, and pin the grants of AC-2.
- **AC-2 (the database holds the rules)**: As `pns_app`: `UPDATE`, `DELETE` and `TRUNCATE` on `stock_movements` fail with `permission denied`; `INSERT`, `UPDATE` and `DELETE` on `stock_balances` and on `locations` fail with `permission denied`; a movement whose `actor_user_id` is not the transaction's user is refused by its policy (`42501`); a movement for a product of another client fails with a foreign key violation (`23503`); a second `opening` for the same product and location fails with a unique violation (`23505`); a quantity of 0, an `adjustment` without a reason, an `opening` with a `from` side, a reason on a side it does not allow, reason `other` without a note, and a `scan_id` with no prefix each fail a check (`23514`). `pns_relay` holds nothing on the three tables. A read from another client's scope returns no row of `stock_movements` or `stock_balances`.
- **AC-3 (the database applies each movement)**: In the transaction that inserts a row into `stock_movements`, a trigger adds `qty` to the balance of `(sku_id, to_location_id)`, creating the row when there is none, and subtracts `qty` from the balance of `(sku_id, from_location_id)`. A subtraction with no balance row fails with SQLSTATE `PS001`; one that would go below zero fails the check `on_hand >= 0`. Either way the whole transaction is lost. After any committed transaction each balance equals the sum of its movements.
- **AC-4 (one writer, nothing left behind)**: `postStock(tx, input)` in `@pns/db` is the only code that inserts into `stock_movements`. It runs the steps of "How `postStock` works", in that order, inside a savepoint of the caller's transaction (`tx.transaction`, as `importOrder` does). A post is all or nothing: a refusal on any line, also one thrown after the inserts, undoes every movement, balance change and event of the post, even when the caller catches the error and commits other work. A test catches a late refusal (the client was archived while the post waited), commits, and finds no movement, no balance row and no event. A test fails when a file outside `packages/db/src/stock/` (test files aside) inserts into `stock_movements`.
- **AC-5 (key and repeats)**: Both write routes need the header `idempotency-key`, and it must be a UUID, as on spec 0016's `POST /api/v1/orders`; missing or malformed answers `422 VALIDATION_FAILED` at `idempotency-key` and writes nothing. The key is stored on every movement of the post as `scan_id`: the text `request:` followed by the key in small letters, with `line_no` 1, 2 and so on in the order the lines were sent. The prefix keeps keys that come from a browser apart from the keys later features make themselves (a shipment, a scan), which get their own prefix; no route lets a caller choose the prefix. A second request with the same key (in any letter case) and the same content answers `200` with `repeated: true` and the first result, and writes no movement, no audit row and no event. The same key with other content (another client, product, quantity, kind, side, reason or note, or another number of lines) answers `409 STOCK_REQUEST_KEY_CONFLICT` and writes nothing. Twenty requests with one key at the same moment give one post and nineteen repeats.
- **AC-6 (lock order)**: `postStock` locks the `skus` rows of its lines with `FOR NO KEY UPDATE`, in ascending `id`, before it reads any balance, and inserts its movements in ascending `sku_id`, so the balance rows are locked in the same order. A caller that holds an order row has locked it before the call. Tests: two `adjustment` posts made through `postStock`, each with two lines that name the same two products in opposite order, run together 50 times, never deadlock (an opening cannot be repeated, so it is not used here); two removals that together exceed the on hand, run together, give one success and one `INSUFFICIENT_STOCK`, and the balance is never below zero.
- **AC-7 (who and what is refused)**: Every post, of any kind, is refused with nothing written for a client that is out of the caller's scope, of another org or missing (`404 NOT_FOUND`, "Client not found"), and for a product that is out of scope, missing or of another client than the post names (`404 NOT_FOUND`, "Product not found", with `details.index` when the body has lines). Three more refusals are a rule per movement kind, held in `STOCK_KIND_RULES` (the table in Feature design): an archived client (`409 CLIENT_ARCHIVED`), a shipping only client (`409 CLIENT_SHIPPING_ONLY`) and an archived product (`409 SKU_ARCHIVED`, same `details.index`). All three are on for `opening` and `adjustment`, the only kinds of this spec. A kind added later declares its own, so a reversal such as a void is not refused by a rule it never chose. A client that is `onboarding`, `active` or `paused` is accepted. Ids are compared in small letters, so an id sent in capitals finds its row. The org and the actor never come from the request.
- **AC-8 (opening stock)**: `POST /api/v1/stock/opening` (needs `stock.work`) takes a strict body `{ clientId, lines: [{ skuId, quantity }] }`: 1 to 200 lines, no product twice (a rule of this route, not of `postStock`), `quantity` a whole number from 1 to 1,000,000. A body that breaks a rule answers `422 VALIDATION_FAILED` naming the field and writes nothing. It posts one `opening` movement per line into the default location of the client's warehouse and answers `201` with `{ repeated: false, lineCount, unitCount }`. One transaction writes the movements (and through them the balances), one `stock.opening_posted` audit row and one `stock.changed` event per product.
- **AC-9 (once per product)**: Opening stock is the first count. A line for a product that already has any movement at that location answers `409 OPENING_ALREADY_POSTED` with `details: { index, skuId }`, and the whole post is refused. Two posts with different keys for the same product at the same moment give one `201` and one `409`.
- **AC-10 (correction)**: `POST /api/v1/stock/adjustments` (needs `stock.approve`) takes a strict body `{ skuId, direction, quantity, reason, note? }`: `direction` is `add` or `remove`; `quantity` a whole number from 1 to 1,000,000; `reason` one of the eight in `STOCK_REASON_CODES`; `direction` must be one the reason allows (the table in Feature design); `note` is trimmed, 1 to 500 characters, visible characters and line breaks only, and required for `other`. It posts one `adjustment` movement at the default location of the client's warehouse (`to` side for `add`, `from` side for `remove`) and answers `201` with `{ repeated: false, item }`, where `item` is the product's `StockItem` after the change. One transaction writes the movement, one `stock.adjusted` audit row and one `stock.changed` event. A product with no opening stock can be corrected (stock that arrives before a count); it then counts as counted, so AC-9 refuses a later opening.
- **AC-11 (never below zero)**: A removal larger than the on hand at that location answers `409 INSUFFICIENT_STOCK` with `details: { skuId, onHand }` and writes nothing. No request, test or race in this spec leaves a balance below zero.
- **AC-12 (permissions)**: The permission table does not change. `POST /stock/opening` carries `@Can("stock.work")` (admin, supervisor, operator); `POST /stock/adjustments` carries `@Can("stock.approve")` (admin, supervisor); `GET /stock` and `GET /stock/:skuId` carry `@Can("stock.read")` (all six roles); `GET /stock/:skuId/movements` carries `@Can("stock.work")`. A role without the action gets `403 FORBIDDEN`, the usual `authz.denied` audit row, and nothing else is written. No controller, service or page checks a role name.
- **AC-13 (list)**: `GET /api/v1/stock` lists one `StockItem` per product in the caller's scope, newest product first, with the keyset cursor (`common/cursor.ts`) and the usual `limit` (1 to 100, default 50). Scope per role is that of spec 0014 AC-6. `clientId` narrows to one client (a client outside the scope gives an empty list). `q` searches as in spec 0014 AC-6 (code or name contains it, or a live barcode equals it). `filter=uncounted` keeps only products with no movement. Left out: archived products, products of archived clients and products of shipping only clients. `onHand` is the sum of the product's balances over every location; `counted` is true when the product has at least one movement. No field carries money or customer details.
- **AC-14 (one product)**: `GET /api/v1/stock/:skuId` returns the `StockItem` of one product in the caller's scope, also when the product is archived or its client is archived or shipping only; `postable` is then false. A product outside the scope, of another org, or missing gets `404 { code: "NOT_FOUND", message: "Product not found" }` with no audit row.
- **AC-15 (history)**: `GET /api/v1/stock/:skuId/movements` lists the product's movements, newest first, with the keyset cursor on `(created_at, id)` and the usual `limit` (1 to 100, default 50). Each item has `id`, `type`, `direction` (`in` when the movement has a `to` side, `out` when it has a `from` side), `quantity`, `reason` (or null), `note` (or null), `actor` (`{ id, name }`, or null for the system) and `createdAt`. A product outside the scope answers the AC-14 `404`.
- **AC-16 (audit and event)**: The registries gain: audit actions `stock.opening_posted` (target type `client`, details `{ lineCount, unitCount }`) and `stock.adjusted` (target type `sku`, details `{ reason, direction, quantity }`) in `packages/shared/src/audit.ts`; event `stock.changed` (payload `{ skuId }`, no route) in `packages/shared/src/events.ts`. `postStock` emits one `stock.changed` per distinct product of a post, with the product's `client_id`, in the same transaction; a repeat emits none. No audit row, event or log line holds a SKU code, a product name or a note; logs carry ids and counts only.
- **AC-17 (ledger equals balances)**: The function `app.stock_ledger_differences()` returns one row per product and location whose balance differs from the sum of its movements, a missing side counting as zero, over every org. Only the owner and `pns_relay` may execute it. `expectLedgerMatches` in `@pns/db/testing` calls it and fails on any row; every stock test in `packages/db` and `apps/api` calls it when it ends. The job `stock.check-ledger` runs every day at 08:37 UTC on its own connection as `pns_relay`: with no row it logs `stock ledger checked`; with one or more it reports `stock ledger differs from balances` through the worker's error reporter (log line plus Sentry) with the number of rows and of orgs and no other value, and logs the org, product and location ids of at most 20 rows. The job ends normally in both cases. A test makes a balance differ as the migrator and finds the report.
- **AC-18 (a post against a change to its client)**: `stock_movements` carries a foreign key to `clients`, so a movement insert waits for a client command of spec 0015 that holds the client row `FOR UPDATE`. After its inserts `postStock` reads the client's `status`, `archived_at` and `shipping_only` again and refuses on those values. Two tests each hold such a command open in a second transaction, start a post, and let the command commit: a client archive (the post fails with `CLIENT_ARCHIVED` and no movement is left) and a switch to shipping only (it fails with `CLIENT_SHIPPING_ONLY` and no movement is left). Nothing is left either when the caller catches the refusal and commits (AC-4).
- **AC-19 (a client with stock stays)**: Built in slice 1, as its last task, so the rule is live in the first deploy that can hold stock and no client is ever archived with units on the shelf. Two commands of spec 0015 gain one refusal, checked under the `FOR UPDATE` lock on the client row they already take and after their open order count: `POST /api/v1/clients/:id/archive`, and `PATCH /api/v1/clients/:id` when it changes `shippingOnly` from false to true. While the client has a balance above zero in any location, each answers `409 CLIENT_HAS_STOCK` with `details.count` (the number of products with stock on hand) and the message "This client still has stock on hand. Send it back and remove it first.", and writes nothing. When open orders also exist, `CLIENT_HAS_OPEN_ORDERS` is the answer. The count comes from `countClientStockOnHand(tx, clientId)` in `@pns/db`; the clients module reads stock and never writes it. A switch from shipping only to stock control, and restore, pause, resume and activate, do not look at stock. A test runs an archive and an opening stock post for one client at the same moment, at least 50 times, and always finds one of two outcomes: the stock is posted and the archive got `409 CLIENT_HAS_STOCK`, or the client is archived and the post got `409 CLIENT_ARCHIVED` and left no movement. The same test runs for the switch to shipping only (`CLIENT_SHIPPING_ONLY`). The web shows the refusal where it shows the one for open orders: `clientEditErrors` in `apps/web/lib/clients.ts` puts `CLIENT_HAS_STOCK` under the Shipping only field (with its unit test in `apps/web/lib/clients.test.ts`), and the archive dialog shows its message. These files belong to spec 0015: the task is done after the builder has rebased onto a `main` that holds 0015's client slice, and slice 1 is never open at the same time as 0015's slice 2 (stores).
- **AC-20 (what feature 18 gets)**: `@pns/db` exports `lockSkusForStock(tx, skuIds)` (locks the visible `skus` rows `FOR NO KEY UPDATE` in ascending `id` and returns `id`, `orgId`, `clientId`, `status`, `archivedAt` and `safetyStock` of each) and `readSellableOnHand(tx, { warehouseId, skuIds })` (for each product, the sum of `on_hand` over balances whose location has type `sellable` in that warehouse; 0 when there is none). `postStock` uses the first itself. A test puts stock of one product in a `sellable` and in a `quarantine` location and finds only the first in the read.
- **AC-21 (Stock tab)**: Inventory gets two tabs, "Products" (`/inventory`, the page of spec 0014) and "Stock" (`/inventory/stock`), shown to every role holding `stock.read`. Stock lists products in a `DataTable` with the columns Product (photo and name, the link that opens the drawer), SKU, Client and On hand (right aligned, tabular digits; "Not counted" in grey when `counted` is false), newest first, paged, with loading, empty and error states. The Client column follows the rule of spec 0014 AC-13. The search field (kept in the URL as `?q=`) sends `q`; the sidebar's client pick is sent as `clientId`. The empty state says "No products to show" with the line "Products of shipping only clients are not listed.", or "No products match your search" when a search is active. The page's one main action, "Enter opening stock", shows only to a caller holding `stock.work` and opens `/inventory/stock/opening`.
- **AC-22 (opening stock page)**: `/inventory/stock/opening` answers "not found" for a caller without `stock.work`. It asks for one client (the sidebar's pick, or a searchable choice from the caller's clients; fixed when the caller has one), then lists that client's products that are not counted yet (`GET /stock?clientId=&filter=uncounted`, 100 per page) with a quantity field beside each, a search field that sends `q`, and "Load more" for the next page, so every product can be reached however many there are. Quantities already typed are kept while the person searches or loads more. An empty field means "skip"; a field accepts whole numbers from 1 to 1,000,000 and shows its error inline. A zero cannot be recorded: a product with none on the shelf is left empty and keeps showing "Not counted". A footer shows the number of products filled in and the total units, whether or not the search shows them. With more than 200 filled in, the main action is disabled and a line says "At most 200 products per post. Post these first." The one main action, "Review and post", opens a `ConfirmDialog` that names the client, the number of products and the units; confirming sends the filled in products with the dialog's key as `idempotency-key`. On success a toast says "Opening stock posted" and the Stock tab opens. A `409` that carries `details.index` shows its message in a notice above the table with that product's SKU code, and at the product's row when the row is in view; any other refusal shows in the dialog. An unanswered request (`ApiTimeout`) keeps the dialog open; trying again sends the same key.
- **AC-23 (drawer, history, correction)**: A row of the Stock tab opens a drawer (`?sku=<id>`) that shows the name once, as its title (owner, 25 Dec 2026, as in spec 0014 AC-14), then the photo, SKU code, client and the on hand number ("Not counted" when `counted` is false). A link naming a product outside the caller's scope opens the drawer in its "not available" state. For a caller holding `stock.work` the drawer shows the history from AC-15: date, kind ("Opening stock", or "Correction" with the reason's label), the signed quantity (`+40`, `-3`), the note and who did it ("System" when there is no actor), with "Load more". Other callers see no history and no request for it is sent. For a caller holding `stock.approve`, and only when `postable` is true, the drawer's one footer action is "Correct stock". It opens a form with Reason, Add or Remove (fixed and shown as text when the reason allows one direction), Quantity and Note (required for "Other", with the hint "No customer details"), and a line "On hand 40 to 37". "Review" opens a `ConfirmDialog` that says the same in one sentence; confirming sends the correction with the dialog's key. On success a toast says "Stock corrected" and the drawer, the history and the list show the new number. `INSUFFICIENT_STOCK` shows in the dialog as "Only N on hand". An unanswered request (`ApiTimeout`) keeps the dialog open, and trying again sends the same key. If the person closes it instead, the drawer reads the on hand number and the history again and shows the line "Check the history before you correct again", because a new dialog makes a new key and a correction that did land would be entered twice.
- **AC-24 (isolation and roles, API)**: A test inside `pnpm run ci`, with two orgs and two clients of org A on two warehouses, calls the five endpoints as each of the six org A roles and checks every line of the role table in Feature design: who lists what, who gets `404` for which product or client, who may post, that a forged body key (`orgId`, `locationId`, `actorUserId`, `type`) is refused with `422`, that a signed out caller gets `401`, and that a refused read writes no audit row. It also checks AC-2 directly as `pns_app` and `pns_relay`. The warehouses the test makes get their `GENERAL` location from `ensureTestStockLocation` in `@pns/db/testing`, because a test database is migrated while it is still empty.
- **AC-25 (browser)**: A test inside `pnpm e2e` walks the thread. It uses the two clients the browser setup already makes, ACME as client A and BOLT as client B, both with stock control, and changes neither client's mode; it makes its own products through the API and invites its own supervisor. The operator opens Inventory, Stock, enters opening stock for two products of client A and sees both numbers; a second try for one of them is refused at its row. The operator sees the history and no "Correct stock". The supervisor removes 3 units of one product as "Damaged", sees the new number and both movements in the history, and is told "Only N on hand" when removing too many. The client admin of A sees A's on hand numbers, no history, no "Enter opening stock" and no "Correct stock", and the link `/inventory/stock?sku=<B's product id>` shows "not available". The pages pass the axe check.

## Decision

**Chosen option**: Option 1: an append only ledger whose rows the database itself applies to the balances, behind one writer function (see [rationale.md](rationale.md)).

Stock changes only by inserting a row into `stock_movements` through `postStock`; a database trigger applies that row to `stock_balances` in the same transaction, the app login cannot write a balance at all, and every stock writer locks the product rows first in one fixed order. (basis: `CLAUDE.md` rule 1; `ARCHITECTURE.md` section 7.1; issue #8; spec 0013, the one writer and its lock order; ADR 0006)

**Implementation skills**: `nestjs` · `nestjs-data` · `nestjs-testing` · `supabase-postgres-best-practices` · `shadcn` · `tanstack-query` · `tanstack-table` (it teaches v8; copy `apps/web/components/app/data-table.tsx`) · `playwright-cli` (all in `.agents/skills/`)

## Feature design

### Where things live

| What | Where (suggested; follow what is in place) |
| --- | --- |
| `STOCK_MOVEMENT_TYPES`, `STOCK_KIND_RULES`, `STOCK_SCAN_PREFIXES`, `STOCK_REASON_CODES` with labels and allowed directions, `LOCATION_TYPES`, the limits, the two input schemas, the pure line rules | `packages/domain/src/stock/` (unit tested), exported from `browser.ts` so the forms use the same rules |
| Answer shapes (`stockItemSchema`, `stockListSchema`, `stockMovementListSchema`, the two results) | `packages/shared/src/stock.ts` (the web imports `@pns/shared/stock`) |
| Audit actions, event, job name | `packages/shared/src/audit.ts`, `events.ts`, `jobs.ts` |
| Tables | `packages/db/src/schema/stock.ts` and the migration |
| `postStock`, its errors, `requestScanId`, `lockSkusForStock`, `readSellableOnHand`, `countClientStockOnHand`, `defaultStockLocation` | `packages/db/src/stock/`, exported from `@pns/db`; `expectLedgerMatches` and `ensureTestStockLocation` in `packages/db/src/testing.ts` |
| API | `apps/api/src/stock/` (`stock.controller.ts`, `stock.service.ts`, `stock.module.ts`, `stock.e2e.test.ts`), on the pattern of `apps/api/src/skus/`. This folder is not a two key path today (`.github/CODEOWNERS` names `/apps/api/src/wms/`), so slice 1 adds the line `/apps/api/src/stock/` under "Stock ledger" in that file |
| The key header | `apps/api/src/common/idempotency-key.ts`, owned by slice 1 of spec 0016. If this spec's API task is reached before that file is on `main`, the header is parsed inline to the same rule, and the PR that merges second removes the copy |
| The `CLIENT_HAS_STOCK` refusal (AC-19) | `apps/api/src/clients/clients.service.ts` (in `edit` and `command`) and its API test; `apps/web/lib/clients.ts` (`clientEditErrors`) and `apps/web/lib/clients.test.ts`. Files of spec 0015, edited in the last task of slice 1 only |
| Nightly job | `apps/worker/src/stock-check.ts`, its queue and schedule in `apps/worker/src/queues.ts`, wired in `worker.ts` beside the auth cleanup |
| Pages | `apps/web/app/(app)/inventory/` (`tabs.tsx`, `stock/page.tsx`, `stock/opening/page.tsx`), on the pattern of `app/(app)/users/` |
| Components | `apps/web/components/app/` (`stock-panel.tsx`, `stock-table.tsx`, `stock-drawer.tsx`, `stock-correction-dialog.tsx`, `opening-stock-form.tsx`) |
| Pure web parts (URLs, query keys, quantity parsing, totals, signed text, the direction a reason allows) | `apps/web/lib/stock.ts` with unit tests |
| Runbook | `docs/runbooks/stock-ledger-check.md` |

Files shared with other wave 2 builders: the three registries, `apps/worker/src/queues.ts` and `worker.ts`, `packages/db/src/schema/index.ts`, `packages/db/src/index.ts`, `packages/db/src/testing.ts`, the catalog tests, `packages/domain/src/index.ts` and `browser.ts`, `apps/api/src/app.module.ts`, `apps/web/app/(app)/inventory/page.tsx` and the browser test users. Keep those edits small; the later PR rebases.

### Data model

`locations` (new, org table):

| Field | Type | Rule |
| --- | --- | --- |
| `id` | uuid | primary key, default `gen_random_uuid()` |
| `org_id` | uuid, required | foreign key to `organizations`, `ON DELETE RESTRICT` |
| `warehouse_id` | uuid, required | foreign key `(warehouse_id, org_id)` to `warehouses (id, org_id)`, `ON DELETE RESTRICT` |
| `code` | citext, required | unique `(warehouse_id, code)`; check: 1 to 40 characters, no space at either end |
| `name` | text, required | check: 1 to 120 characters |
| `type` | text, required | one of `LOCATION_TYPES`: `receiving`, `sellable`, `packing`, `quarantine`, `damaged`, `staging` |
| `is_default` | boolean, required, default false | unique index `(warehouse_id) WHERE is_default`; check `NOT is_default OR type = 'sellable'` |
| `created_at`, `updated_at` | timestamptz, required | default `now()`; the `set_updated_at` trigger |

Also unique `(id, org_id)`, the key the other two tables point at. Row level security on, one `SELECT` policy for `pns_app` (`org_id = app.org_id()`), grant `SELECT` only. Zone, aisle, rack, bin, barcode and status arrive with feature 37 as nullable columns.

`stock_movements` (new, client owned, append only):

| Field | Type | Rule |
| --- | --- | --- |
| `id` | uuid | primary key, default `gen_random_uuid()` |
| `org_id`, `client_id`, `sku_id` | uuid, required | foreign key `(sku_id, client_id, org_id)` to `skus (id, client_id, org_id)`; foreign key `(client_id, org_id)` to `clients (id, org_id)` (AC-18); both `ON DELETE RESTRICT` |
| `type` | text, required | one of `STOCK_MOVEMENT_TYPES`: `opening`, `adjustment` |
| `from_location_id`, `to_location_id` | uuid, optional | each a foreign key `(…, org_id)` to `locations (id, org_id)`; check: `opening` has `to` only; `adjustment` has exactly one of the two |
| `qty` | integer, required | check: 1 to 1,000,000 |
| `reason_code` | text, optional | check: set exactly when `type = 'adjustment'`; one of `STOCK_REASON_CODES`; `received` and `found` only with a `to` side; `damaged`, `lost` and `returned_to_client` only with a `from` side |
| `note` | text, optional | check: 1 to 500 characters when set; required when `reason_code = 'other'` |
| `scan_id` | text, required | check: at most 200 characters, and it starts with a prefix of small letters and a colon followed by at least one character (`request:<uuid>` today); the key of the request or scan that caused the row |
| `line_no` | integer, required, default 1 | check: 1 or more; unique `(org_id, scan_id, line_no)` |
| `actor_user_id` | uuid, optional | foreign key `(actor_user_id, org_id)` to `users (id, org_id)`; null for the system; pinned by the insert policy |
| `created_at` | timestamptz, required | set by `postStock` (see Value sourcing); no `updated_at` |

Indexes: unique `(sku_id, to_location_id) WHERE type = 'opening'` (named `stock_movements_one_opening_key`; the unique on `(org_id, scan_id, line_no)` is named `stock_movements_scan_key`); `(sku_id, created_at DESC, id DESC)` for the history. Row level security on: a `SELECT` policy (`org_id = app.org_id() AND app.client_visible(client_id)`) and an `INSERT` policy with the same check plus `actor_user_id IS NOT DISTINCT FROM app.user_id()`, as on `order_events`. Grants to `pns_app`: `SELECT, INSERT`. The checks on `type` and `reason_code` are built from the domain lists.

`stock_balances` (new, client owned, written only by the trigger):

| Field | Type | Rule |
| --- | --- | --- |
| `id` | uuid | primary key, default `gen_random_uuid()` |
| `org_id`, `client_id`, `sku_id` | uuid, required | foreign key `(sku_id, client_id, org_id)` to `skus`, `ON DELETE RESTRICT` |
| `location_id` | uuid, required | foreign key `(location_id, org_id)` to `locations (id, org_id)` |
| `on_hand` | integer, required | check `on_hand >= 0` |
| `created_at`, `updated_at` | timestamptz, required | default `now()`; the `set_updated_at` trigger |

Unique `(sku_id, location_id)`; the check on `on_hand` is named `stock_balances_on_hand_check`; index `(client_id) WHERE on_hand > 0` for AC-19. Row level security on, one `SELECT` policy as on `stock_movements`, grant `SELECT` only.

Relationships: warehouse 1 to many locations; product 1 to many balances (one per location) and 1 to many movements; location 1 to many balances and movements; client 1 to many of both through the tenant columns. No change to `skus`. `reservations` belongs to feature 18.

The trigger (in the migration, hand written): `app.apply_stock_movement()`, `AFTER INSERT ON stock_movements FOR EACH ROW`, `SECURITY DEFINER`, `search_path` pinned to `pg_catalog, pg_temp`, owned by the migrator, `EXECUTE` revoked from `PUBLIC`. It first subtracts on the `from` side (`UPDATE … SET on_hand = on_hand - NEW.qty`; no row found raises `PS001`), then adds on the `to` side (`INSERT … ON CONFLICT (sku_id, location_id) DO UPDATE SET on_hand = stock_balances.on_hand + NEW.qty`), copying `org_id`, `client_id` and `sku_id` from the movement. It runs as the table owner, so row level security does not stop it; the movement itself was checked by its policy and its foreign keys. The tables do not use `FORCE ROW LEVEL SECURITY`, like every other table.

The check function: `app.stock_ledger_differences()` returns `(org_id, client_id, sku_id, location_id, on_hand, ledger)`: the movements summed per product and location (`+qty` for a `to` side, `-qty` for a `from` side), full joined to `stock_balances`, keeping the rows where the two numbers differ with a missing side as zero. `STABLE`, `SECURITY DEFINER`, pinned `search_path`; `EXECUTE` revoked from `PUBLIC` and granted to `pns_relay` only.

Migration order (one file, hand reviewed): `locations` with its checks, indexes, trigger, policy and grant; the insert of one `GENERAL` location per warehouse; `stock_movements`; `stock_balances`; the apply trigger; the check function and its grant. The job's queue and schedule are created by `pnpm db:migrate` from `queues.ts`, as today.

State transitions: none. A movement is never changed. A product goes from "not counted" to "counted" with its first movement and never back.

`STOCK_REASON_CODES` (owner, 25 Dec 2026), stored value, label and the directions it allows:

| Stored | Label | Direction |
| --- | --- | --- |
| `entry_mistake` | Entry mistake | add or remove |
| `count_correction` | Count correction | add or remove |
| `received` | Stock received | add only |
| `damaged` | Damaged | remove only |
| `lost` | Lost | remove only |
| `found` | Found | add only |
| `returned_to_client` | Returned to client | remove only |
| `other` | Other | add or remove; needs a note |

"Stock received" is how stock that arrives before receiving exists (feature 38) gets in. Kind labels: `opening` is "Opening stock", `adjustment` is "Correction".

`STOCK_KIND_RULES`, what each kind refuses beyond the two refusals every post has (a client or a product that is missing or out of scope):

| Kind | Archived client | Shipping only client | Archived product |
| --- | --- | --- | --- |
| `opening` | refused | refused | refused |
| `adjustment` | refused | refused | refused |
| a later kind (an issue, its reversal, a receipt, a return, a transfer) | set by the spec that adds the kind | set by that spec | set by that spec |

The list has one entry per kind in `STOCK_MOVEMENT_TYPES`, and the types make a kind without an entry fail to compile. This spec does not decide for voids and returns: a label may be voided after its client or product was archived, and whether that reversal posts anyway, or whether a label that can still be voided blocks the archive, is for the specs of features 31, 34 and 46 and of product archive.

`STOCK_SCAN_PREFIXES` lists the prefixes a `scan_id` may start with. Today it holds `request` only, for a key that came in the `idempotency-key` header. A later feature adds its own (for a shipment, for a scanner), so a key typed into a browser can never equal a key the system makes.

Not added here: zone to bin, barcodes and location create or edit (37); `receipt`, `transfer`, `issue` and the other kinds, and a `ref` to an order, receipt or count (38, 39, 31); a pending approval flow (39, 40); `reservations` (18).

### API surface

All under `/api/v1`, session cookie, privileged roles need two factor (existing guards). Errors are `{ code, message, details? }`.

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/stock` | GET | `clientId` uuid (opt), `q` string up to 100 (opt), `filter` `uncounted` (opt), `cursor` (opt), `limit` 1 to 100 (opt) | `{ items: StockItem[], nextCursor }` | `stock.read` | `401`, `422 VALIDATION_FAILED` |
| `/stock/:skuId` | GET | `skuId` uuid | `StockItem` | `stock.read` | `401`, `404 NOT_FOUND` |
| `/stock/:skuId/movements` | GET | `skuId` uuid, `cursor` (opt), `limit` 1 to 100 (opt) | `{ items: StockMovement[], nextCursor }` | `stock.work` | `401`, `403`, `404 NOT_FOUND` |
| `/stock/opening` | POST | header `idempotency-key` (UUID, req); `clientId` uuid (req), `lines` 1 to 200 of `{ skuId uuid, quantity int }` (req) | `201` (or `200` for a repeat), `{ repeated, lineCount, unitCount }` | `stock.work` | `403`, `404 NOT_FOUND` (client, or product with `details.index`), `409 CLIENT_ARCHIVED`, `409 CLIENT_SHIPPING_ONLY`, `409 SKU_ARCHIVED`, `409 OPENING_ALREADY_POSTED`, `409 STOCK_REQUEST_KEY_CONFLICT`, `422` |
| `/stock/adjustments` | POST | header `idempotency-key` (UUID, req); `skuId` uuid (req), `direction` `add` or `remove` (req), `quantity` int (req), `reason` (req), `note` string (req for `other`) | `201` (or `200` for a repeat), `{ repeated, item: StockItem }` | `stock.approve` | `403`, `404 NOT_FOUND`, `409 CLIENT_ARCHIVED`, `409 CLIENT_SHIPPING_ONLY`, `409 SKU_ARCHIVED`, `409 INSUFFICIENT_STOCK`, `409 STOCK_REQUEST_KEY_CONFLICT`, `422` |

`StockItem` (one shape for every role, a plain `z.object`, parsed on the way out and again by the web):

```
sku { id, sku, name, imageUrl (string or null) }, client { id, code, name },
onHand (whole number), counted (boolean), postable (boolean)
```

`StockMovement`:

```
id, type ("opening" | "adjustment"), direction ("in" | "out"), quantity,
reason (a reason code or null), note (string or null),
actor ({ id, name } or null), createdAt (ISO with offset)
```

Function surface in `@pns/db`:

| Export | Key inputs | Key outputs | Throws |
| --- | --- | --- | --- |
| `postStock(tx, input)` | `clientId`, `scanId` (1 to 200 characters, starting with a prefix from `STOCK_SCAN_PREFIXES`), `lines` (1 to 200): `skuId`, `type`, `fromLocationId` or `toLocationId`, `quantity`, `reasonCode` (opt), `note` (opt). The same product may be on several lines | `{ repeated, movements }` (the rows, by `line_no`) | `StockInputError` (`STOCK_INPUT_INVALID`, field paths), `StockRefusedError` (`CLIENT_NOT_FOUND`, `CLIENT_ARCHIVED`, `CLIENT_SHIPPING_ONLY`, `SKU_NOT_FOUND`, `SKU_ARCHIVED`, `LOCATION_NOT_FOUND`, `OPENING_ALREADY_POSTED`; with `index` for a line), `InsufficientStockError` (`skuId`, `onHand`, `index`), `StockRequestKeyConflictError` |
| `requestScanId(key)` | the UUID of the `idempotency-key` header | `request:` plus the key in small letters | none |
| `lockSkusForStock(tx, skuIds)` | product ids | the visible rows, by `id`: `id`, `orgId`, `clientId`, `status`, `archivedAt`, `safetyStock`; the rows stay locked | none |
| `readSellableOnHand(tx, { warehouseId, skuIds })` | a warehouse and product ids | a map from product id to units; 0 when there is none | none |
| `countClientStockOnHand(tx, clientId)` | a client id | the number of the client's products with a balance above zero | none |
| `defaultStockLocation(tx, warehouseId)` | a warehouse id | the warehouse's default location (`id`, `code`, `name`) | a plain error when there is none (a broken setup: `500`, Sentry) |

How the API maps the errors: `STOCK_INPUT_INVALID` is `422 VALIDATION_FAILED`; `CLIENT_NOT_FOUND` and `SKU_NOT_FOUND` are `404 NOT_FOUND` with their message; the other refusals, `INSUFFICIENT_STOCK` and `STOCK_REQUEST_KEY_CONFLICT` are `409` with the same code. `LOCATION_NOT_FOUND` cannot come from these two routes (they pass the default location) and is a `500`.

Messages (the web shows them through `messageOf`; none holds a value from the request):

| Code | Message |
| --- | --- |
| `CLIENT_ARCHIVED` | This client is archived |
| `CLIENT_SHIPPING_ONLY` | This client is shipping only, so its stock is not tracked |
| `SKU_ARCHIVED` | This product is archived |
| `OPENING_ALREADY_POSTED` | This product already has stock on record. Correct it instead. |
| `INSUFFICIENT_STOCK` | Not enough stock on hand (the web says "Only N on hand" from `details.onHand`) |
| `STOCK_REQUEST_KEY_CONFLICT` | This request was already used for another stock change |
| `CLIENT_HAS_STOCK` | This client still has stock on hand. Send it back and remove it first. |

Registry entries: `stock.opening_posted` details are `lineCount` (whole number, 1 to 200) and `unitCount` (1 to 200,000,000); `stock.adjusted` details are `reason` (one of `STOCK_REASON_CODES`), `direction` (`add` or `remove`) and `quantity` (1 to 1,000,000); `stock.changed` carries `skuId` only. The job `stock.check-ledger` has an empty payload.

### How `postStock` works

1. Parse the input with Zod and with the pure line rules of `packages/domain/src/stock/` (kind against sides, reason against direction, the note rule, a `scanId` with a known prefix). Every id is put in small letters here, before anything is compared. A failure throws `StockInputError` naming field paths, never values. "No product twice" is not a rule here: it belongs to the opening route's body.
2. Open a savepoint (`tx.transaction`). Steps 3 to 11 run inside it, so any throw below undoes the whole post and leaves the caller's transaction usable (AC-4).
3. Take a transaction level advisory lock on a hash of the org id and `scanId` (as `importOrder` does for a store and its source id), so two requests with one key run one after the other.
4. Read the movements that hold this `(org_id, scan_id)`, by `line_no`. If there are any: when their number and, line by line, their product, kind, sides, quantity, reason and note equal the input's, return `{ repeated: true, movements }`; otherwise throw `StockRequestKeyConflictError`. A unique violation on `stock_movements_scan_key` at step 9 (the key was used on rows this scope cannot see) throws the same error.
5. Call `lockSkusForStock` for the distinct products of the lines. A product that is not returned, or whose `clientId` is not the input's, throws `SKU_NOT_FOUND` with the line's index. An archived one (either mark) throws `SKU_ARCHIVED` when the line's kind refuses archived products (`STOCK_KIND_RULES`).
6. Read the client by a plain read (`status`, `archived_at`, `shipping_only`, `warehouse_id`): no row throws `CLIENT_NOT_FOUND`. Archived throws `CLIENT_ARCHIVED`, and shipping only throws `CLIENT_SHIPPING_ONLY`, when a kind among the lines refuses that. A locking read is not possible from a scope that lists clients (spec 0009), which is why step 10 exists.
7. Read the locations the lines name: each must exist in the org with `warehouse_id` equal to the client's, else `LOCATION_NOT_FOUND`.
8. Walk the lines in their order, keeping a running on hand number per product and location that starts from the stored balance (no row counts as 0) and takes in each earlier line of this post. For an `opening`, throw `OPENING_ALREADY_POSTED` when any stored movement, or an earlier line of this post, has that product with that location on either side. For a line with a `from` side, throw `InsufficientStockError` when the running number is less than the quantity; so two removals of one product in one post are added up. The product locks of step 5 keep these reads true until the commit.
9. Read `clock_timestamp()` once, then insert the movements in ascending `sku_id` and, within one product, ascending `line_no`, each with its `line_no` from the input's order, that time as `created_at`, and `actor_user_id` as `app.user_id()`. The trigger applies each row. A database refusal here is mapped by the name of the constraint, never by the SQLSTATE alone, because several rules share one: `stock_balances_on_hand_check` (`23514`) and `PS001` give `InsufficientStockError`; `stock_movements_one_opening_key` (`23505`) gives `OPENING_ALREADY_POSTED`; `stock_movements_scan_key` (`23505`) gives `StockRequestKeyConflictError`. Under the locks the first two should not happen. Any other violation is a bug and is thrown as it is (`500`).
10. When a kind among the lines refuses an archived or a shipping only client, read the client's `status`, `archived_at` and `shipping_only` again and throw as in step 6 (AC-18).
11. Emit one `stock.changed` per distinct product, then return `{ repeated: false, movements }`.

The savepoint is why a caller may catch a refusal: a later worker or saga that records the failure and commits keeps nothing of the post. The audit row is the caller's job, because later callers (a label, a receipt) have their own.

The two API commands, each in one `withScope` transaction:

- Opening: read the client's `warehouse_id` (no row is the `404`), take `defaultStockLocation`, call `postStock` with `scanId` from `requestScanId` and one `opening` line per body line (`toLocationId` the default). On a repeat answer `200` with the counts of the stored rows. Otherwise write the audit row and answer `201`.
- Correction: read the product by a plain read in scope (no row is the `404`) to learn its client, then the client's warehouse and default location; call `postStock` with `scanId` from `requestScanId` and one `adjustment` line (`toLocationId` for `add`, `fromLocationId` for `remove`). On a repeat answer `200` with the product's current `StockItem`. Otherwise write the audit row and answer `201`.

### The nightly check

`stock.check-ledger` is listed in `packages/shared/src/jobs.ts`, gets a queue in `apps/worker/src/queues.ts` with the shared options and the retry settings of the auth cleanup, and a schedule entry `37 8 * * *` (UTC). Its handler opens one `pg` connection on the worker's `relayConnectionString`, as the auth cleanup does with its own login, runs `select * from app.stock_ledger_differences()`, closes the connection, and reports as AC-17 says. It writes nothing. The runbook says what to do on a report: do not edit a balance; find the product's movements, find how the balance was changed outside the ledger (a hand run statement or a migration), and put it right with a reviewed migration or a correction. It also says: never restore `stock_movements` or `stock_balances` data only with the trigger on (the trigger would apply every restored movement on top of the restored balances, and on hand would double); the documented full restore is safe; run `app.stock_ledger_differences()` after any restore.

### What this gives feature 18 (reservations)

- **Lock order**, for every code path that touches stock: the order row first (`readOrderForStock` of spec 0013 locks it), then `lockSkusForStock` for all the products at once, then feature 18's own rows. Because `postStock` takes the same product locks, a reservation and a stock post for one product never overlap: stock that arrives while an order is being decided waits for that decision, and its `stock.changed` event then finds the order in Awaiting stock.
- **The read**: `readSellableOnHand`, called after the product locks, is true until the commit. Available is that number, less 18's active reservations, less `safetyStock` (returned by `lockSkusForStock`).
- **The event**: `stock.changed { skuId }` with the product's `client_id`, once per product per post, for stock going in and for stock going out. 18 adds its queue to the event's routes and wraps its handler in `handleEventOnce`.
- **A correction below what is reserved** (wave 2 plan, ruling 4): a correction for damaged, lost, returned or miscounted stock describes the shelf, so refusing it would leave the ledger wrong. `postStock` therefore never refuses a correction because of reservations. 18's handler of `stock.changed` puts it right by moving reserved orders back to Awaiting stock (spec 0013 allows `stock_short` on a Ready order); which order goes first is 18's call. It follows that 18 may not add a database check "reserved is at most on hand", and that "available" is never shown below zero.

### What this records for product archive (its own follow up spec)

Archive of a product is refused while it has a balance above zero in any location, or a line on an order whose status is in `OPEN_ORDER_STATUSES`. The command takes `FOR UPDATE` on the product row before it reads either, which waits for any stock post in flight (they hold `FOR NO KEY UPDATE`) and makes a later one wait and then meet `SKU_ARCHIVED`. A restore ends with the recheck spec 0013 asks for. It needs no migration: `skus.status` and `archived_at` are in the column grant since spec 0014. That spec, with features 31 and 34, also settles the case the second opinion found: a product archived after its last unit shipped, whose label is then voided. Either the reversal's kind does not refuse an archived product, or a label that can still be voided blocks the archive.

### Screens

Design source: `design.md` and the components already in `apps/web/components/` (owner brief, as specs 0014 and 0015). No new component kind is needed.

- **Tabs**: `inventory/tabs.tsx` renders `TabLinks` ("Inventory sections") with Products and Stock, passed to `AppPage` through `tabs` on both pages. Both pages call `requireNav("inventory")`.
- **`/inventory/stock`**: `AppPage` with the title "Inventory", `flush`, the main action "Enter opening stock" (a link, only with `stock.work`, through `meCan`). Body: a `FilterBar` with the search field, then `DataTable` through `usePagedList`; the query key holds `q` and `clientId`.
- **Stock drawer**: `DetailDrawer` on `useDrawerParam("sku")`, states loading, ready, error, unavailable; the product's name is its title and shows nowhere else in it. `ProductPhoto` at 64 px. The history is its own paged query (50 per page), asked only when `meCan(me, "stock.work")`; dates show through `LocalDate` and the person through `PersonCell`. Footer: "Correct stock" (AC-23).
- **Correction form**: one `Dialog`, checked with the same Zod schema as the API, then `ConfirmDialog`. Changing the reason to one with a single direction sets the direction.
- **`/inventory/stock/opening`**: `requireNav("inventory", "stock.work")`. `AppPage` with the title "Opening stock" and the main action "Review and post" (disabled until one quantity is filled in, and above 200). The client choice comes from `GET /api/v1/me/context`. The table loads 100 products per page through the list's cursor, with a search field and "Load more". The typed quantities live in the page's state by product id, with the product's SKU code and name, so they outlast a search and can be named in a notice. The post sends them in the order they were first filled in, and the page keeps that array, so `details.index` of a refusal names a product. When the client has no product left to count the page says "Nothing to count" with the line "Every product of this client has a count, or the client is shipping only." Leaving the page drops the typed quantities.
- Numbers show with a thousands separator and tabular digits. The quantity fields are 16 px on touch screens (spec 0011).

### Value sourcing

| Action | Value produced or shown | Source |
| --- | --- | --- |
| Any post | `org_id` of a movement | the locked `skus` row (equal to the session scope's org by row level security) |
| Any post | `client_id` | the locked `skus` row; must equal the post's `clientId` (step 5) |
| Opening | the post's `clientId` | body `clientId`, accepted only when the scoped read of `clients` finds it |
| Correction | the post's `clientId` | `skus.client_id` of the product named by `skuId`, read in scope |
| Any post | `scan_id` | `requestScanId` of the `idempotency-key` header: `request:` plus the UUID in small letters; in the web, the UUID `ConfirmDialog` makes per opening of the dialog |
| Any post | which of the three kind refusals apply | `STOCK_KIND_RULES` by each line's `type` |
| Any post | `line_no` | the line's position in the request, from 1; a correction is line 1 |
| Opening, correction | location | `defaultStockLocation` of `clients.warehouse_id`; never the request |
| Opening | `to_location_id`, `from_location_id` | the default location; null |
| Correction | which side | `direction`: `add` sets `to_location_id`, `remove` sets `from_location_id` |
| Any post | `qty`, `reason_code`, `note` | body `quantity`, `reason`, `note` (trimmed; an empty note is stored as null) |
| Any post | `actor_user_id` | `app.user_id()` of the transaction (the session's user; null for a system job), pinned by the insert policy |
| Any post | `created_at` | `clock_timestamp()` read once in step 9, after the product locks, so a product's history is in the order its posts took the lock |
| Any post | the new `on_hand` | the trigger: the old balance plus or minus `qty` |
| Opening answer | `lineCount`, `unitCount` | the number of movements of the post and the sum of their `qty`; on a repeat, of the stored rows |
| Correction answer | `item` | the product's `StockItem`, read after the insert in the same transaction |
| `StockItem` | `onHand` | `sum(stock_balances.on_hand)` of the product over every location; 0 when there is no row |
| `StockItem` | `counted` | whether a `stock_movements` row exists for the product |
| `StockItem` | `postable` | the product is not archived (either mark) and its client is not archived and not shipping only |
| `StockItem` | `sku`, `client` | `skus` joined to `clients` in the caller's scope |
| List | which products | the session scope through row level security; `clientId`, `q` and `filter` only narrow |
| List | `nextCursor` | `skus.created_at` at full precision plus `skus.id` (`common/cursor.ts`) |
| History | `direction` | `in` when `to_location_id` is set, else `out` |
| History | `actor.name` | `users.name` by `actor_user_id` (users are readable org wide, spec 0003); null actor gives null |
| History | `nextCursor` | `stock_movements.created_at` plus `id` |
| Audit `stock.opening_posted` | target, `lineCount`, `unitCount` | the client id; the same counts as the answer |
| Audit `stock.adjusted` | target, `reason`, `direction`, `quantity` | the product id; the body's values |
| Event `stock.changed` | `skuId`, `client_id` | each distinct product of the post; the product's client |
| `CLIENT_HAS_STOCK` | `details.count` | `countClientStockOnHand`: distinct `sku_id` in `stock_balances` with `on_hand > 0` for the client |
| `INSUFFICIENT_STOCK` | `details.onHand` | the running on hand number of step 8 for that product and location |
| Nightly job | which orgs | none needed: the function reads every org and returns `org_id` with each row |
| Nightly job | its connection | `DATABASE_RELAY_URL`, the worker's `relayConnectionString`, one connection opened for the job and closed after |
| Stock tab | `clientId` sent | the sidebar's pick (`pns_client`, accepted only when in the caller's list, spec 0008) |
| Stock tab, drawer | who sees the actions and the history | `meCan(me, "stock.work")` and `meCan(me, "stock.approve")` from `/me` |
| Opening page | client choices | `GET /api/v1/me/context` |
| Opening page | products | `GET /stock?clientId=&filter=uncounted&limit=100`, with `q` from the page's search field and `cursor` from "Load more" |
| Opening page | the lines of the post | the filled in quantities in the page's state, in the order they were first filled in |
| Opening page | the product a refusal names | `details.index` into the array the page sent |
| Opening page | footer totals | the filled in fields, counted in the browser |
| Correction form | "On hand 40 to 37" | `item.onHand` and the typed quantity, in the browser; the server decides again |
| Correction form | which directions | the directions table beside `STOCK_REASON_CODES` |
| History | kind and reason labels | the label maps beside the two lists |

### Key invariants

- A movement is never changed or deleted. Held by grants.
- A balance changes only when a movement is inserted, by the same amount, in the same transaction. Held by the trigger and by the app login having no write on `stock_balances`.
- On hand is never below zero. Held by a check; `postStock` refuses first with a clear answer.
- One request key posts once. Held by the unique `(org_id, scan_id, line_no)` and the advisory lock. A key from a browser can never equal a key the system makes: each kind of key has its own prefix.
- One opening per product and location, and none after any other movement there. Held by the partial unique index and by step 8 under the product lock.
- Every stock writer locks product rows first, in ascending id, after any order row. Held by `lockSkusForStock` being the only way in.
- A movement's actor is the transaction's user. Held by the insert policy.
- A movement, its product and its balance belong to one client and one org. Held by the composite foreign keys.
- A shipping only client and an archived client have no stock on hand, for the two kinds of this spec. Held by AC-7, AC-18 and AC-19 together, from the first deploy. A later kind that posts for such a client (a void's return) must say what it does about this.
- No stock write comes from outside `packages/db/src/stock/`. Other modules call `postStock`.
- A refused post leaves nothing, whatever its caller does next. Held by the savepoint.
- No error, log line, audit row or event carries a SKU code, a name or a note.

### Security model

| Role | Stock tab and one product | History | Opening stock | Correction |
| --- | --- | --- | --- | --- |
| `admin` | every client of the org | yes | yes | yes |
| `finance` | every client of the org | no, `403` | no, `403` | no, `403` |
| `supervisor` | clients of their warehouses | yes | yes, for those clients | yes, for those clients |
| `operator` | clients of their warehouses | yes | yes, for those clients | no, `403` |
| `client_admin` | their granted clients | no, `403` | no, `403` | no, `403` |
| `client_viewer` | their granted clients | no, `403` | no, `403` | no, `403` |

- Scope comes from the session and is enforced by row level security on `stock_movements` and `stock_balances`; the API adds the action check. A record outside the scope answers `404`, never `403`.
- The database cannot tell a supervisor's scope from a client admin's (both list clients), so "client roles do not post" rests on `stock.work` and `stock.approve` alone, the central policy every write uses. AC-24 tests it for each role.
- `locations` is readable org wide, like `warehouses`. It holds a code, a name and a type, nothing of a client.
- The stock shapes hold no money and no customer details, so `project()` and masking do not apply. A note is free text typed by staff, shown only to holders of `stock.work`, and never logged or audited; the form asks for no customer details.
- The cross org read of the nightly check is kept off the app login: only `pns_relay` may run the function, and it returns ids and two numbers.
- Every route carries exactly one `@Can`. No route is public, so no new rate limit is needed. No compliance scope is touched.

### Configuration required

None. No new environment variable, secret or outside account. The nightly job uses `DATABASE_RELAY_URL`, which the worker already needs.

### Critical test scenarios

- Happy path: an operator posts opening stock for three products, reads the list and one product, and finds three movements, three balances, one audit row and three events. Verifies **AC-8**, **AC-13**, **AC-14**, **AC-16**.
- Database rules as `pns_app` and `pns_relay`: each line of AC-2, one by one. Verifies **AC-1**, **AC-2**.
- The trigger: a `to` movement creates and adds, a `from` movement subtracts, one too large fails and leaves nothing, a `from` with no balance row fails with `PS001`. Verifies **AC-3**.
- One writer: the search for inserts outside `packages/db/src/stock/`; a late refusal that the caller catches and commits past leaves no movement, balance or event. Verifies **AC-4**.
- Repeats: same key and content (`200`, nothing written), the same key in capitals (a repeat), same key with another quantity (`409`), a missing header and a header that is no UUID (`422` at `idempotency-key`), twenty at once (one post); the stored `scan_id` starts with `request:`. Verifies **AC-5**.
- Locks: two line `adjustment` posts in opposite order 50 times with no deadlock; two removals for the last units; one post with two removals of one product that together exceed the on hand is refused. Verifies **AC-6**, **AC-11**.
- Refusals: client out of scope, of another org, archived, shipping only; product missing, of another client, archived; paused and onboarding clients accepted; ids sent in capitals find their rows; `STOCK_KIND_RULES` has an entry for every kind. Verifies **AC-7**.
- Opening once: a second opening, an opening after a correction, two at the same moment. Verifies **AC-9**.
- Corrections: each reason with each direction (the wrong side is `422`), `other` without a note, a note of 501 characters, a correction on a product with no opening. Verifies **AC-10**.
- History: order after three posts, the actor's name, paging over rows that share a time, `403` for finance and the client roles. Verifies **AC-15**, **AC-12**.
- The ledger check: clean after every test; a balance changed as the migrator is found by the function and reported by the job; `pns_app` cannot run the function. Verifies **AC-17**.
- A post against a client command: the two held lock tests. Verifies **AC-18**.
- A client with stock: archive and the switch to shipping only refused with the count, open orders reported first, the other commands untouched, the 50 run race. Verifies **AC-19**.
- For feature 18: `lockSkusForStock` returns rows by id and holds the lock (a second transaction waits); `readSellableOnHand` counts sellable locations only. Verifies **AC-20**.
- Permissions and isolation: each of the six roles on each endpoint. Verifies **AC-12**, **AC-24**.
- Browser: the AC-25 walk and the axe check; on the opening page, a product beyond the first page is reached by search and by "Load more" with the typed quantities kept. Verifies **AC-21**, **AC-22**, **AC-23**, **AC-25**.

## Build plan

Tracer Bullet: a thin thread from an opening stock post to a number on the Stock tab, with the client rule in the same slice so no deploy can hold stock without it; then the correction, the history and the nightly check. One migration, in slice 1. There is no slice 3 any more: the second opinion showed that a separate, later client rule left a window in which a client could be archived with stock and nothing would repair it.

Merge order (wave 2 plan, ruling 2): ADR 0006 item 9 allows one open migration at a time. Slice 1 of spec 0015 holds 0011 and merges first. Slice 1 here takes 0012, and slice 1 of spec 0018 (order notes) takes 0013; the two share no table. Swap rule: if this slice is held up and 0018's is ready, 0018 takes 0012 and this one makes its files again as 0013. The builder never fixes the number early: it may keep a provisional migration in its worktree to run tests, and after the PR ahead merges it rebases and makes the file number, the journal entry and the snapshot again.

Seats and files (this changes three rows of the plan, for the moderator to confirm): seat B runs slice 1 here, then 0018 slice 1, then slice 2 here, then 0015 slice 2. Slice 1 can start now; its PR, and its task 7, need 0015's client slice on `main`. Task 7 edits files of spec 0015, so slice 1 is never open at the same time as 0015's slice 2, which then starts from a `main` that holds this slice.

Slice 1, the thread and the client rule (its own PR, holds the migration):

1. Add the lists (`STOCK_KIND_RULES` and `STOCK_SCAN_PREFIXES` among them), limits, input schemas and pure line rules in `packages/domain/src/stock/` with unit tests, exported through `browser.ts`; the answer shapes in `packages/shared/src/stock.ts`. Satisfies **AC-7**, **AC-8**, **AC-10**, **AC-13**, **AC-15**.
2. Add the two audit actions, the event and the job name to their registries. Satisfies **AC-16**, **AC-17**.
3. Write the migration and `packages/db/src/schema/stock.ts`, add the default location to the seed, and extend the catalog tests (`TABLE_CLASSES`, `GRANTS`, the new checks and their names). Satisfies **AC-1**, **AC-2**, **AC-3**, **AC-17**.
4. Build `packages/db/src/stock/`: `postStock` with its savepoint and its errors, `requestScanId`, `lockSkusForStock`, `readSellableOnHand`, `countClientStockOnHand`, `defaultStockLocation`, plus `expectLedgerMatches` and `ensureTestStockLocation` in the testing file, with the integration tests for the trigger, repeats, locks, refusals, the caught refusal, opening once and the held lock tests. Satisfies **AC-3**, **AC-4**, **AC-5**, **AC-6**, **AC-7**, **AC-9**, **AC-11**, **AC-18**, **AC-20**.
5. Thread, API: `apps/api/src/stock/` with `POST /stock/opening`, `GET /stock` and `GET /stock/:skuId`, registered in `app.module.ts`, the key header through `common/idempotency-key.ts` (or the inline copy described in "Where things live"), the line `/apps/api/src/stock/` in `.github/CODEOWNERS`, and the happy path e2e test. Satisfies **AC-5**, **AC-7**, **AC-8**, **AC-12**, **AC-13**, **AC-14**, **AC-16**.
6. Thread, web: the Inventory tabs, the Stock tab with its table and search, and the opening stock page with its search and "Load more"; pure parts in `lib/stock.ts` with unit tests. Satisfies **AC-21**, **AC-22**.
7. The client rule, after the rebase onto 0015's client slice: add the `CLIENT_HAS_STOCK` refusal to `edit` (only when `shippingOnly` goes from false to true) and to the `archive` command in `apps/api/src/clients/clients.service.ts`, after the open order count; map the code in `clientEditErrors` (`apps/web/lib/clients.ts`) with its unit test; add the API tests and the 50 run race test. Satisfies **AC-19**.

Slice 2, thicken (no migration):

8. `POST /stock/adjustments` and `GET /stock/:skuId/movements`. Satisfies **AC-10**, **AC-11**, **AC-15**, **AC-16**.
9. The stock drawer, the history and the correction form. Satisfies **AC-23**.
10. The nightly job: `apps/worker/src/stock-check.ts`, its queue and schedule, its test, and `docs/runbooks/stock-ledger-check.md`. Satisfies **AC-17**.
11. The isolation and role test for all six roles and the direct database checks. Satisfies **AC-24**, **AC-12**, **AC-2**.
12. The browser test and the axe check. Satisfies **AC-25**.

## Consequences

**Positive**:
- A balance cannot drift from the ledger through app code: there is one way to change it, and it lives in the database.
- Every later stock feature (reservations, receiving, the issue at label purchase, the void, counts) calls one function and inherits the key, the lock order and the event.
- A wrong first count can be fixed the same day, with a reason and a name on it.
- Stock that arrives before Phase 3 has a way in, so a stock control client can run before receiving exists.
- A client cannot be archived or made shipping only with units still on the shelf, from the first deploy that can hold stock.
- A refused post leaves nothing behind even when a later caller catches the error, and a browser's key can never collide with a key the system makes.

**Negative / tradeoffs**:
- The balance update is not visible in the app code: a developer reading `postStock` sees only an insert. `AGENTS.md` must say so (Follow-up).
- All stock work on one product runs one after the other, and also waits for an edit of that product. Fine for a warehouse; a product with hundreds of labels a minute would feel it.
- "Stock received" as a correction stands in for receiving until feature 38. Only supervisors and admins can enter it, and reports must later treat those rows as receipts.
- A correction changes on hand by an amount, not to a counted number. Two supervisors correcting one product at once both apply. The count flow of feature 40 brings "expected against counted".
- The opening stock table keeps nothing until it is posted: a closed tab loses the typed numbers. At most 200 products per post. A true zero cannot be recorded, so a product with none on the shelf stays "Not counted" until its first units arrive as "Stock received".
- A leaving client's stock is removed one product at a time. There is no "return everything" action.
- The nightly check reads the whole ledger. Fine for years at this size; it will need a checkpoint one day.
- `pns_relay` gains one right beyond the outbox: to run the check function.
- A note is stored as plain text. It is meant for the warehouse's own words, and the form says so, but nothing stops a name being typed.
- A correction can take on hand below what feature 18 will have reserved, on purpose: the shelf decides. 18 must move orders back to Awaiting stock and may never show "available" below zero.
- AC-19 changes two commands of spec 0015 after that spec was approved, and it puts files of that spec into slice 1 here, so 0015's slice 2 waits for this slice.
- The archived and shipping only refusals cover only the two kinds of this spec. A void or a return for such a client is an open point that features 31, 34 and 46 and product archive must each close.
- The closing task of slice 1 cannot be built until 0015's client slice is on `main`, so slice 1 is a little larger and ends on another spec's files.

**Neutral**:
- All stock sits in one location per warehouse until feature 37. The blueprint's "Stock by location" tab waits for it.
- The history is in the order the posts took the product lock, by a clock time, not by commit time.
- The idempotency key lives on the ledger rows, not in `idempotency_keys`, which stays unused.
- A new warehouse needs its default location; today only the seed creates warehouses.
- Two PRs, each two key. `.github/CODEOWNERS` gains one line.

## Changed while building

Slice 1 (26 Dec 2026). Where this differs from the text above, this wins:
- People read "Save", never "Post": "Review and save", "Save opening stock", "Nothing was saved" (Ayaz). Code, API and database names keep `post`.
- Above 200 products the page says "You can save 200 products at a time. Clear 3 for now, save, then enter those 3." with the real number (Ayaz).
- `OPENING_ALREADY_POSTED` reads "This product already has stock on record." until slice 2 brings the correction screen; then "Correct it instead." comes back (Ayaz).
- A refusal shows in full beside the product only. One action leaves out every filled in product that already has a count.
- On a phone the Stock tab leaves out the SKU and On hand columns; both are under the product's name (Ayaz).
- The hint under Shipping only ends "no open orders and no stock on hand" (Ayaz).
- After a save with no answer the page keeps the request key for the same client and counts, and says the counts may be saved already.
- Saving one client keeps the counts typed for another, and moves to that client.
- A transaction that posts more than once first calls `lockSkusForStock` once with every product of all its posts.

Slice 2 (26 Dec 2026):
- "Correct it instead." is back on the opening page, with a "Correct it" button for who may correct and "See its stock" for operators. The drawer opens over the page, so typed counts stay.
- The history shows the person as a plain name; the answer holds no email, so `PersonCell` isn't used.
- The correction form itself refuses to remove more than the number on screen and asks for a fresh number. The server still decides.
- A lost connection or a server fault reads like a timeout: the save may have landed. The product then keeps a warning to check its history, also after leaving the page, until a later correction of that product is saved; a reload forgets it, and reads the history afresh. It can't be settled from the history, because a movement doesn't say which request made it.
- The nightly check ends after 5 minutes, and its query is cancelled on the server when its job is over, so two scans never overlap.
- The Products and Stock tabs share one product search.
- The values of a failed query are taken out of the error itself before the API logs or reports it.
- A history row shows only the reason, such as "Damaged" or "Count correction", without "Correction:" in front. "Opening stock" stays (Ayaz).
- "Only 6 on hand" is an error of the quantity: red, directly under it, tied to it for screen readers, and the field marked wrong. The line lower down is empty then (Ayaz).
- That line reads "On hand goes from 6 to 5", not "On hand 6 to 5" (Ayaz).

## Follow-up

- [x] (Done with PR 0 of spec 0021.) Before feature 18's consumer: pg-boss keeps the error of a failed job in `pgboss.job.output` for 7 days, with a query's values. Clean it like the API's log.
- [x] Slice 2: a wrong first count and leftover stock can be removed only then, so until it ships a client with any stock can't be archived or switched to shipping only. Also two small wordings on the opening page (last section of `docs/reviews/2026-12-26-stock-1.md`), and one shared product search for the Products and Stock tabs.
- [ ] Owner: AC-19 adds a refusal to two commands of the approved spec 0015 (`archive`, and `PATCH` when it turns shipping only on). It is written here as this feature's own task, the last of slice 1, built after spec 0015's client slice merges. `/sync` then adds a note to spec 0015 (AC-3, AC-5).
- [x] Owner: the one way reasons ("Stock received" and "Found" only add; "Damaged", "Lost" and "Returned to client" only remove) were shown to the owner, who raised no objection (25 Dec 2026). The other calls are in [rationale.md](rationale.md), "Added while writing".
- [ ] Moderator: the migration order is set (0011 of spec 0015, then 0012 here, then 0013 of spec 0018, with the swap rule). Moving the client rule into slice 1 changes three rows of the wave 2 plan: seat B has no "0017 slice 3"; the file table's "slice 3 only" paths become "task 7 of slice 1 only"; the rule "0015 slice 2 is never open with 0017 slice 3" becomes "never open with 0017 slice 1". Confirm, or fall back to a separate slice 3 with a one time query at its deploy that lists archived or shipping only clients with a balance above zero.
- [ ] `/sync`: `docs/scope/warehouse.md` row 39 no longer owns the simple correction or the nightly check (it keeps transfers, the other kinds and the approval flow); `docs/phases.md` can tick "adjustment reason codes and approvers" for the one step rule; spec 0002 gets a note that the stock key lives on `stock_movements.scan_id` and `idempotency_keys` is not used by feature 14.
- [ ] `/sync`: `AGENTS.md` gains the stock conventions: `postStock` is the only writer and runs in a savepoint, the trigger applies the balance, the lock order, a prefix on every `scan_id`, a rule entry for every movement kind, `expectLedgerMatches` at the end of every stock test, `ensureTestStockLocation` for a warehouse a test makes.
- [ ] Product archive and restore: its own small spec right after this one, on the contract in "What this records for product archive". It has no scope row yet; the owner or `/scope` places one.
- [ ] Feature 18: take the lock order, `readSellableOnHand` and `stock.changed` as written; move reserved orders back to Awaiting stock when a correction takes on hand below the reserved quantity, with no database check "reserved is at most on hand" and no "available" below zero; sweep waiting orders on first deploy (spec 0013).
- [ ] Features 31, 34 and 46, and product archive: the issue at label purchase, its reversal and a return go through `postStock` with a key that has its own prefix (made from the shipment or the return), so each posts once and no browser key can collide with it. Each new kind adds its entry to `STOCK_KIND_RULES`. Decide there what a void or a return does for a client or product that was archived, or a client switched to shipping only, after the label was bought: let the reversal post, or make a label that can still be voided block the archive and the switch.
- [ ] Feature 37: create and edit of locations, zone to bin, barcodes and labels; a `locationId` on the stock routes; "Stock by location"; whatever creates a warehouse also creates its default location.
- [ ] Feature 38: the `receipt` kind and a `ref` column; then take "Stock received" out of the correction form.
- [ ] Feature 39: transfers apply their two sides in a fixed order of location; a post may name one product on several lines (two bins), which `postStock` already allows; the approval flow; a checkpoint for the nightly check if the ledger has grown.
- [ ] Feature 55: decide what a client sees of the history (today: nothing).
- [ ] Not in any scope row, for the owner to place: opening stock from a CSV file, and one action that returns all of a leaving client's stock.

## Rationale

Reasoning, options, the decision log and references: see [rationale.md](rationale.md).
