# Phase 1: OMS core

Orders from manual entry, CSV and Shopify land once, in one normalized format, and reach Ready to Ship. The thread starts with a manual order (no external system involved), then thickens: the full queue, reservations, notes, holds, edits, then CSV and Shopify.

**Exit check:** Ayaz replays a Shopify webhook 5 times on staging, Alif imports a CSV with bad rows, and both see clean orders reach Ready to Ship. · not yet passed

Back to [index](index.md).

### 11. Client & store management · in-progress · Alif · two key
Store management screens: edit a client (name, return address, shipping only), change its status (activate, pause, resume, archive, restore) and manage its stores. Create, list and read exist since feature 10.
**Done when:** an admin can edit, pause and archive a client and its stores; an inactive client fails the readiness gate (proven by spec 0013); client roles cannot reach this screen.
spec [0015](../specs/0015-client-store-management/index.md) (approved by Ayaz, 25 Dec 2026) · [wave 1 plan](../reviews/2026-12-25-wave-1-plan.md)
- [x] Design it (spec): `/architect client & store management`
- [ ] Build it: `/develop client & store management`
  - [ ] Slice 1: the client (AC-1 to AC-9, AC-12 to AC-19, client parts)
  - [ ] Slice 2: the stores (AC-10, AC-11, AC-13 to AC-19, store parts)
- [ ] Verify it: `/check verify client & store management`
- [ ] Test it: `/test client & store management`
- [ ] Review it (fresh model): `/check review client & store management`
- [ ] Document it: `/document client & store management`

### 12. User management & invites · planned · needs a decision · Alif
Invite staff and client users, assign a role and its warehouse or client scope, deactivate users.
**Done when:** an invited user can accept and sign in with the right role and scope, MFA is enforced for privileged roles, and deactivating a user ends their sessions.
- [ ] Design it (spec): `/architect user management & invites`

### 13. Product catalog (SKUs) · in-progress · Ayaz · two key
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

### 14. Stock ledger core & opening stock · planned · needs a decision · Ayaz · two key
The append only stock movement ledger and `stock_balances` with locked, ordered updates and no negative stock, enough for an opening stock posting per SKU and location so reservations have something to reserve. Phase 3 adds the full movement types.
**Done when:** an opening stock posting inserts a movement and updates the balance in one transaction, a repeated `scan_id` never posts twice, and on hand can never go below zero.
- [ ] Design it (spec): `/architect stock ledger core`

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

### 16. Manual order to Ready to Ship · planned · needs a decision · Alif
The first OMS thread: staff enter a manual order for a client (ship to, SKU lines), it is validated and appears in a thin Ready to ship list.
**Done when:** a valid manual order reaches Ready to Ship and shows in the list for its client only; an invalid address or unmapped SKU keeps it out with a visible reason.
- [ ] Design it (spec): `/architect manual order to ready to ship`

### 17. Orders queue: tabs, columns, filters, saved views · planned · needs a decision · Alif
The full Orders queue: tabs Ready to ship, On hold, Shipped, All orders; the 5 default columns; store and time filters visible, SKU and service under More filters; saved presets; server side pagination; bulk bar after a selection.
**Done when:** each tab shows the right orders, filters and the time range are reflected in the URL, a saved view reloads exactly, status shows only on All orders, and the grid stays paginated on the server.
- [ ] Design it (spec): `/architect orders queue`

### 18. Stock reservation & Awaiting stock · planned · needs a decision · Ayaz · two key
Reserve stock atomically when an order is validated; orders without enough available stock wait in Awaiting stock and move to Ready to Ship when stock arrives. Available = sellable on hand minus reservations minus safety stock.
**Done when:** two orders competing for the last unit give one reservation and one Awaiting stock; arriving stock releases waiting orders in order; shipping only clients skip reservation.
- [ ] Design it (spec): `/architect stock reservation`

### 19. Order detail drawer & order notes · planned · needs a decision · Alif
The order drawer (items, ship to, history, notes) and append only typed notes (customer issue, cancellation request, hold reason, OK to dispatch, internal) with a per note client visibility choice; the latest note shows on the order row.
**Done when:** staff can add each note type, notes can never be edited or deleted, a client sees only notes marked visible, and the latest note appears in the queue row.
- [ ] Design it (spec): `/architect order detail drawer & order notes`

### 20. Holds, cancellations & exception queue · planned · needs a decision
Hold and release with reason, owner and time; cancel before a label (release stock, cancel tasks); client cancellation requests that staff confirm; an exception queue with owner, reason and SLA that later phases also feed.
**Done when:** a held order cannot buy a label and shows in the exception queue; every hold and cancel writes an `order_notes` row; a cancel releases its reservation exactly once.
- [ ] Design it (spec): `/architect holds, cancellations & exception queue`

### 21. Address & item edits · planned · needs a decision
Edit the ship to address or items before a label: bump the order version, release and reserve again the affected items, invalidate quotes; blocked while a label is active.
**Done when:** an edit creates a new order version with its event, stock reservations match the new lines, and an edit on an order with an active label is refused with a clear message.
- [ ] Design it (spec): `/architect address & item edits`

### 22. CSV order import · planned · needs a decision · Alif
Upload a CSV, preview the column mapping and row errors, create draft or ready orders with a unique import key, download an error file. No row is ever silently dropped.
**Done when:** the same file imported 5 times creates each order once; bad rows appear in the preview and the error file; good rows reach Ready to Ship.
- [ ] Design it (spec): `/architect csv order import`

### 23. Shopify connect, SKU mapping & backfill · planned · needs a decision · Ayaz
Connect a client's Shopify store (credentials encrypted, server side), map Shopify variants to SKUs (with product photos), and backfill orders by date into the canonical order.
**Done when:** a dev store connects, unmapped variants are listed for mapping, a backfill imports each order once with its note as the first order note, and the storefront status never drives an internal state.
- [ ] Design it (spec): `/architect shopify connect & backfill`

### 24. Shopify webhooks, polling & reconciliation · planned · needs a decision · Ayaz
Signature verified webhooks on the raw body into a deduped inbox, processed in the worker with retries and a dead letter queue; periodic polling with cursors; a Sync orders button; cancel and edit events reconciled before fulfillment; failed syncs in the exception queue.
**Done when:** the same webhook delivered 5 times gives one order, a forged signature is rejected, a missed webhook is caught by polling, and a failed sync shows last successful sync time.
- [ ] Design it (spec): `/architect shopify webhooks & reconciliation`

### 25. By SKU view (groups only) · planned · needs a decision · Alif
The By SKU view of the Orders queue: one card per SKU with photo, order count, units, and single vs multi unit split. Listing only; Phase 4 adds batches.
**Done when:** cards group eligible orders by SKU per client, counts match the list view, and mixed SKU orders are not counted in a single SKU card.
- [ ] Design it (spec): `/architect by sku view`
