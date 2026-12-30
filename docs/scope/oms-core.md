# Phase 1: OMS core

Orders from manual entry, CSV and Shopify land once, in one normalized format, and reach Ready to Ship. The thread starts with a manual order (no external system involved), then thickens: the full queue, reservations, notes, holds, edits, then CSV and Shopify.

**Exit check:** Ayaz replays a Shopify webhook 5 times on staging, Alif imports a CSV with bad rows, and both see clean orders reach Ready to Ship. · not yet passed

Back to [index](index.md).

### 11. Client & store management · in-progress · Alif · two key
Store management screens: edit a client (name, return address, shipping only), change its status (activate, pause, resume, archive, restore) and manage its stores. Create, list and read exist since feature 10.
**Done when:** an admin can edit, pause and archive a client and its stores; an inactive client fails the readiness gate (proven by spec 0013); client roles cannot reach this screen.
spec [0015](../specs/0015-client-store-management/index.md) (approved by Ayaz, 25 Dec 2026) · [wave 1 plan](../reviews/2026-12-25-wave-1-plan.md)
- [x] Design it (spec): `/architect client & store management`
- [x] Build it: `/develop client & store management`
  - [x] Slice 1: the client (AC-1 to AC-9, AC-12 to AC-19, client parts); [verify ledger](../reviews/2026-12-25-clients-1-verify.md) PASS, [Fable review and independent review](../reviews/2026-12-25-clients-1.md) resolved
  - [x] Slice 2: the stores (AC-10, AC-11, AC-13 to AC-19, store parts); [verify ledger](../reviews/2026-12-26-stores-2-verify.md) PASS, [Fable review and independent review](../reviews/2026-12-26-stores-2.md) resolved
- [x] Verify it: `/check verify client & store management`
- [x] Test it: `/test client & store management`
- [x] Review it (fresh model): `/check review client & store management`
- [x] Document it: `/document client & store management` (CHANGELOG, phase 1 demo)

### 12. User management & invites · in-progress · Alif
Invite staff and client users, assign a role and its warehouse or client scope, deactivate users.
**Done when:** an invited user can accept and sign in with the right role and scope, MFA is enforced for privileged roles, and deactivating a user ends their sessions.
spec [0024](../specs/0024-user-management.md) (approved by Ayaz, 27 Dec 2026)
- [x] Design it (spec): `/architect user management & invites`
- [x] Build it: `/develop user management & invites`; code in `apps/api/src/users/`, `packages/domain/src/users/`, `apps/web/app/(app)/users/`
- [x] Verify it: `/check verify user management & invites` ([ledger](../reviews/2026-12-28-user-management-verify.md) PASS)
- [x] Test it: `/test user management & invites`
- [x] Review it (fresh model): `/check review user management & invites` ([Fable review](../reviews/2026-12-28-user-management.md) approve with nits, resolved)
- [x] Document it: `/document user management & invites` (CHANGELOG, phase 1 demo)

### 13. Product catalog (SKUs) · done · Ayaz · two key
SKUs per client: SKU code unique per client, name, barcodes, weight, dimensions, handling flags, reorder level and safety stock. Photos arrive with the sales channel connection (23), package presets with 30, archive after 14.
**Done when:** admins and supervisors can create and edit SKUs per client, duplicates within a client are rejected, the same SKU code works for two clients, and every other role only reads its own clients' products.
spec [0014](../specs/0014-product-catalog-skus/index.md) (approved by Ayaz, 25 Dec 2026) · [wave 1 plan](../reviews/2026-12-25-wave-1-plan.md)
- [x] Design it (spec): `/architect product catalog`
- [x] Build it: `/develop product catalog`; code in `apps/api/src/skus/`, `packages/domain/src/skus/`, `apps/web/app/(app)/inventory/`, `apps/web/components/app/product-*.tsx`
  - [x] Migration, permission, API and the first screen (AC-1 to AC-7, AC-9 to AC-15, AC-17)
  - [x] Edit and search (AC-6, AC-8, AC-13, AC-16)
  - [x] Isolation, role and browser tests (AC-11, AC-18, AC-19)
- [x] Verify it: `/check verify product catalog` ([ledger](../reviews/2026-12-25-sku-catalog-verify.md) PASS)
- [x] Test it: `/test product catalog`
- [x] Review it (fresh model): `/check review product catalog` ([Fable review](../reviews/2026-12-25-sku-catalog.md) approve with nits, resolved)
- [x] Document it: `/document product catalog` (PR body)
- [x] Checked on staging (Ayaz, 25 Dec 2026, version 4fb2629)

### 14. Stock ledger core & opening stock · in-progress · Ayaz · two key
The append only stock movement ledger and the on hand balance the database keeps equal to it, one opening count per product, corrections with a reason, a Stock tab under Inventory, and a nightly check. Phase 3 adds locations, receiving and the other movement types.
**Done when:** an opening stock post inserts its movements and updates the balances in one transaction, a repeated request never posts twice, on hand can never go below zero, and a client with stock on hand can't be archived or switched to shipping only.
spec [0017](../specs/0017-stock-ledger-opening-stock/index.md) (approved by Ayaz, 26 Dec 2026) · [wave 2 plan](../reviews/2026-12-25-wave-2-plan.md)
- [x] Design it (spec): `/architect stock ledger core`
- [x] Build it: `/develop stock ledger core`
  - [x] Slice 1: migration 0012, `postStock`, opening stock, the Stock tab and the client rule; [verify ledger](../reviews/2026-12-26-stock-1-verify.md) PASS, [Fable review](../reviews/2026-12-26-stock-1.md) approved
  - [x] Slice 2: corrections, history, the nightly check, role and browser tests; [verify ledger](../reviews/2026-12-26-stock-2-verify.md) PASS, [Fable review](../reviews/2026-12-26-stock-2.md) approve with nits
- [x] Verify it: `/check verify stock ledger core`
- [x] Test it: `/test stock ledger core`
- [x] Review it (fresh model): `/check review stock ledger core`
- [x] Document it: `/document stock ledger core` (CHANGELOG, phase 1 demo)

### 15. Order lifecycle & status machine · in-progress · Ayaz · two key
The canonical order with versions, the pure `transition(order, command)` function, `order_events` written in the same transaction, the readiness gates, the one import step, and shipping only mode per client.
**Done when:** every move before a label works and every illegal one throws; the seven later moves are declared and refused; each change writes one `order_events` row; an order missing any gate stays out of Ready to Ship.
spec [0013](../specs/0013-order-lifecycle-status-machine/index.md) (approved by Ayaz, 25 Dec 2026) · [wave 1 plan](../reviews/2026-12-25-wave-1-plan.md)
- [x] Design it (spec): `/architect order lifecycle & status machine`
- [x] Build it: `/develop order lifecycle & status machine`
  - [x] Slice 1, its own PR and first to merge: lists, gates, migration, import to Ready; code in `packages/domain/src/orders/`, `packages/db/src/orders/`; [verify ledger](../reviews/2026-12-25-order-lifecycle-slice-1-verify.md) PASS, [Fable review](../reviews/2026-12-25-order-lifecycle-slice-1.md) approve with nits, resolved
  - [x] Slice 2: hold, release, cancel, versions and request keys; [verify ledger](../reviews/2026-12-25-order-lifecycle-slice-2-verify.md) PASS, [Fable review](../reviews/2026-12-25-order-lifecycle-slice-2.md) approve with nits, resolved
  - [x] Slice 3: the stock port, the recheck job and isolation tests; [verify ledger](../reviews/2026-12-25-order-lifecycle-slice-3-verify.md) PASS (all 24 criteria mapped), [Fable review](../reviews/2026-12-25-order-lifecycle-slice-3.md) approve with nits, resolved
- [x] Verify it: `/check verify order lifecycle & status machine` (one ledger per slice)
- [x] Test it: `/test order lifecycle & status machine`
- [x] Review it (fresh model): `/check review order lifecycle & status machine` (one Fable review per slice)
- [x] Document it: `/document order lifecycle & status machine` (PR bodies, `docs/runbooks/order-recheck.md`)

### 16. Manual order to Ready to Ship · in-progress · Alif · two key (slice 1)
The first OMS thread: staff and client admins enter a manual order for a client (ship to, products or typed lines), it is checked and shows under Ready to ship or, with its reason, under All orders. It may be saved incomplete on purpose.
**Done when:** a valid manual order reaches Ready to Ship and shows in the list for its client only; an incomplete address or a line with no product keeps it out with a visible reason.
spec [0016](../specs/0016-manual-order-ready-to-ship/index.md) (approved by Ayaz, 26 Dec 2026) · [wave 2 plan](../reviews/2026-12-25-wave-2-plan.md)
- [x] Design it (spec): `/architect manual order to ready to ship`
- [x] Build it: `/develop manual order to ready to ship`
  - [x] Slice 1: the data keys, the API, the first page, and the form's rules for lost answers; [verify ledger](../reviews/2026-12-26-manual-orders-1-verify.md) PASS, [Fable review](../reviews/2026-12-26-manual-orders-1.md) approve with nits, resolved
  - [x] Slice 2: All orders, incomplete orders and typed lines; [verify ledger](../reviews/2026-12-26-manual-orders-2-verify.md) PASS, [Fable review](../reviews/2026-12-26-manual-orders-2.md) approve with nits
  - [x] Slice 3: what is left of the roles and browser tests (most of it came with slice 1)
- [x] Verify it: `/check verify manual order to ready to ship`
- [x] Test it: `/test manual order to ready to ship`
- [x] Review it (fresh model): `/check review manual order to ready to ship`
- [x] Document it: `/document manual order to ready to ship` (CHANGELOG, phase 1 demo)

### 17. Orders queue: tabs, columns, filters, saved views · in-progress · two key (slice 2)
The full Orders queue: tabs Ready to ship, On hold, Shipped, All orders; the 5 default columns; store and time filters visible, SKU and service under More filters; saved presets; server side pagination; bulk bar after a selection.
**Done when:** each tab shows the right orders, filters and the time range are reflected in the URL, a saved view reloads exactly, status shows only on All orders, and the grid stays paginated on the server.
spec [0020](../specs/0020-orders-queue/index.md) (approved by Ayaz, 27 Dec 2026) · [wave 3 plan](../reviews/2026-12-27-wave-3-plan.md)
- [x] Design it (spec): `/architect orders queue`
- [x] Build it: `/develop orders queue`
  - [x] Slice 1: the four tabs in their order, with counts; [verify ledger](../reviews/2026-12-27-orders-queue-13-and-completion-verify.md) PASS
  - [x] Slice 2: the database, migration 0014 (two key), PR #139
  - [x] Slice 3: filters and search (same PR and ledger as slice 1)
  - [x] Slice 4: saved views and the proofs; [verify ledger](../reviews/2026-12-28-orders-queue-4-verify.md) PASS
- [x] Verify it: `/check verify orders queue`
- [x] Test it: `/test orders queue`
- [ ] Review it (fresh model): `/check review orders queue`
- [x] Document it: `/document orders queue` (CHANGELOG, phase 1 demo)

### 18. Stock reservation & Awaiting stock · in-progress · Ayaz · two key
Reserve stock atomically when an order is validated; orders without enough available stock wait in Awaiting stock and move to Ready to Ship when stock arrives. Available = sellable on hand minus reservations minus safety stock.
**Done when:** two orders competing for the last unit give one reservation and one Awaiting stock; arriving stock releases waiting orders in order; shipping only clients skip reservation.
spec [0021](../specs/0021-stock-reservation-awaiting-stock/index.md) (approved by Ayaz, 27 Dec 2026) · [wave 3 plan](../reviews/2026-12-27-wave-3-plan.md)
- [x] Design it (spec): `/architect stock reservation`
- [x] Build it: `/develop stock reservation`
  - [x] PR 0: the worker's error cleaning (may start first)
  - [x] Slice 1: reserve when an order arrives, migration 0016; [verify ledger](../reviews/2026-12-28-stock-reservation-12-verify.md)
  - [x] Slice 2: arriving stock, cancels, corrections, sweeps and the nightly check; the same ledger
  - [x] Slice 3: the numbers on screen (#150); [verify ledger](../reviews/2026-12-28-stock-reservation-3-verify.md)
- [ ] Verify it: `/check verify stock reservation`
- [ ] Test it: `/test stock reservation`
- [ ] Review it (fresh model): `/check review stock reservation`
- [x] Document it: `/document stock reservation` (CHANGELOG, phase 1 demo)

### 19. Order detail drawer & order notes · in-progress · Alif · two key (slice 1)
The order drawer (items, ship to, what it waits for, notes, history) and append only, encrypted, typed notes with a per note client visibility choice; the latest note shows on the order row; every hold and cancel writes its note by itself.
**Done when:** staff can add each note type they may pick, the others are written with a hold or a cancel; notes can never be edited or deleted; a client sees only notes marked visible; and the latest note appears in the queue row.
spec [0018](../specs/0018-order-drawer-notes/index.md) (approved by Ayaz, 26 Dec 2026) · [wave 2 plan](../reviews/2026-12-25-wave-2-plan.md)
- [x] Design it (spec): `/architect order detail drawer & order notes`
- [x] Build it: `/develop order detail drawer & order notes`
  - [x] Slice 1: notes in the database and the writer, and the two notes routes; [verify ledger](../reviews/2026-12-26-order-notes-1-verify.md) PASS, [Fable review](../reviews/2026-12-26-order-notes-1.md) approve with nits, resolved
  - [x] Slice 2: the drawer, the note form and the latest note on the row; [verify ledger](../reviews/2026-12-26-order-drawer-2-verify.md) PASS, [Fable review](../reviews/2026-12-26-order-drawer-2.md) approve with nits, resolved
  - [x] Slice 3: history for staff and clients, role and browser tests (same PR and files)
- [x] Verify it: `/check verify order detail drawer & order notes`
- [x] Test it: `/test order detail drawer & order notes`
- [x] Review it (fresh model): `/check review order detail drawer & order notes`
- [x] Document it: `/document order detail drawer & order notes` (CHANGELOG, phase 1 demo)

### 20. Holds, cancellations & exception queue · in-progress · two key (PR 1)
Hold and release with reason, owner and time; cancel before a label (release stock, cancel tasks); client cancellation requests that staff confirm; an exception queue with owner, reason and SLA that later phases also feed.
**Done when:** a held order cannot buy a label and shows in the exception queue; every hold and cancel writes an `order_notes` row; a cancel releases its reservation exactly once.
spec [0023](../specs/0023-holds-cancels-exceptions.md) (approved by Ayaz, 27 Dec 2026)
- [x] Design it (spec): `/architect holds, cancellations & exception queue`
- [ ] Build it: `/develop holds, cancellations & exception queue`
  - [x] PR 1: the permissions, the seven routes and the decline writer (#151); code in `packages/db/src/orders/cancellation.ts`, `apps/api/src/orders/order-actions.*.ts`, `apps/api/src/orders/order-bulk.controller.ts`; [verify ledger](../reviews/2026-12-28-holds-cancels-1-verify.md), [Fable review](../reviews/2026-12-28-holds-cancels-1.md) (fixes landed in #151)
  - [x] PR 2: the screens, the list item's `orderVersion` and `hold.by`, the Overdue mark (#158); [verify ledger](../reviews/2026-12-29-holds-cancels-2-verify.md)

### 21a. Complete an incomplete order · in-progress · first in wave 3 · two key (slice 1)
Split from 21 (Ayaz, 25 Dec 2026), because a manual order may be saved incomplete: fill in a missing address, or match a typed line to a product. Only on an order that is incomplete, both through `writeOrderFact`. No migration expected.
**Done when:** an order that waits for its address or a product can be completed in the drawer, its checks run again, and it moves on when nothing else fails; an order that is complete can't be changed here.
spec [0019](../specs/0019-complete-incomplete-order.md) (approved by Ayaz, 27 Dec 2026) · [wave 3 plan](../reviews/2026-12-27-wave-3-plan.md)
- [x] Design it (spec): `/architect complete an incomplete order`
- [x] Build it: `/develop complete an incomplete order`
  - [x] Slice 1: the two routes and the guarded writer (two key); code in `packages/db/src/orders/edits.ts`, `apps/api/src/orders/order-edit.*.ts`
  - [x] Slice 2: the two forms in the drawer; [verify ledger](../reviews/2026-12-27-orders-queue-13-and-completion-verify.md) PASS
- [x] Verify it: `/check verify complete an incomplete order`
- [ ] Test it: `/test complete an incomplete order`
- [ ] Review it (fresh model): `/check review complete an incomplete order`
- [x] Document it: `/document complete an incomplete order` (CHANGELOG, phase 1 demo)

### 21. Address & item edits · in-progress · wave 6 · two key
Edit the ship to address or items before a label: bump the order version, release and reserve again the affected items, invalidate quotes; blocked while a label is active.
**Done when:** an edit creates a new order version with its event, stock reservations match the new lines, and an edit on an order with an active label is refused with a clear message.
spec [0028](../specs/0028-address-item-edits.md) (approved by Ayaz, 27 Dec 2026; migration 0019 since the swap of 29 Dec 2026) · [wave 6 plan](../reviews/2026-12-29-wave-6-plan.md)
- [x] Design it (spec): `/architect address & item edits`
- [x] Build it: `/develop address & item edits` (#164, migration 0019); [verify ledger](../reviews/2026-12-29-address-item-edits-verify.md), [Fable review](../reviews/2026-12-29-address-item-edits.md)

### 22. CSV order import · in-progress · two key
Upload a CSV, preview the column mapping and row errors, create draft or ready orders with a unique import key, download an error file. No row is ever silently dropped.
**Done when:** the same file imported 5 times creates each order once; bad rows appear in the preview and the error file; good rows reach Ready to Ship.
spec [0025](../specs/0025-csv-order-import.md) (approved by Ayaz, 27 Dec 2026)
- [x] Design it (spec): `/architect csv order import`
- [ ] Build it: `/develop csv order import`
  - [x] PR 1: upload, preview, mapping and error file, migration 0018 (#156); code in `packages/db/src/imports/`, `apps/api/src/imports/`; [verify ledger](../reviews/2026-12-29-csv-import-1-verify.md), [Fable review](../reviews/2026-12-29-csv-import-1.md)
  - [x] PR 2: the worker job, the start route, the screens, the purge (#162); [verify ledger](../reviews/2026-12-29-csv-import-2-verify.md), [Fable review](../reviews/2026-12-29-csv-import-2.md)

### 23. Shopify connect, SKU mapping & backfill · in-progress · Ayaz · two key
Connect a client's Shopify store (credentials encrypted, server side), map Shopify variants to SKUs (with product photos), and backfill orders by date into the canonical order.
**Done when:** a dev store connects, unmapped variants are listed for mapping, a backfill imports each order once with its note as the first order note, and the storefront status never drives an internal state.
spec [0022](../specs/0022-shopify-connect-backfill.md) (approved by Ayaz, 27 Dec 2026)
- [x] Design it (spec): `/architect shopify connect & backfill`
- [ ] Build it: `/develop shopify connect & backfill`
  - [x] PR 1: connect, products and matching, outside our area, migration 0017 (#152); code in `packages/integrations/shopify/`, `packages/db/src/channels/`, `apps/api/src/channels/`, `apps/worker/src/channel-*.ts`; [verify ledger](../reviews/2026-12-28-shopify-connect-1-verify.md), [Fable review](../reviews/2026-12-28-shopify-connect-1.md) (fixes landed in #152)
  - [ ] PR 2: the backfill; merges only after the check against the real test store passes (Ayaz, 28 Dec 2026)

### 24. Shopify webhooks, polling & reconciliation · planned · Ayaz
Signature verified webhooks on the raw body into a deduped inbox, processed in the worker with retries and a dead letter queue; periodic polling with cursors; a Sync orders button; cancel and edit events reconciled before fulfillment; failed syncs in the exception queue.
**Done when:** the same webhook delivered 5 times gives one order, a forged signature is rejected, a missed webhook is caught by polling, and a failed sync shows last successful sync time.
spec [0026](../specs/0026-shopify-webhooks-polling.md) (approved by Ayaz, 27 Dec 2026)
- [x] Design it (spec): `/architect shopify webhooks & reconciliation`

### 25. By SKU view (groups only) · in-progress · Alif
The By SKU view of the Orders queue: one card per SKU with photo, order count, units, and single vs multi unit split. Listing only; Phase 4 adds batches.
**Done when:** cards group eligible orders by SKU per client, counts match the list view, and mixed SKU orders are not counted in a single SKU card.
spec [0027](../specs/0027-by-sku-view.md) (approved by Ayaz, 27 Dec 2026)
- [x] Design it (spec): `/architect by sku view`
- [x] Build it: `/develop by sku view` (#161); code in `apps/api/src/orders/order-by-sku.service.ts`, `apps/web/components/app/orders-by-sku.tsx`; [verify ledger](../reviews/2026-12-29-by-sku-view-verify.md)
- [x] Verify it: `/check verify by sku view`
