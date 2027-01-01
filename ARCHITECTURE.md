# OMS-first WMS: Architecture and Build Spec (v3)

> Audience: Claude Code. Read this file and `CLAUDE.md` before every task.
> Source of truth for scope and workflow: `docs/Blueprint_OMS_WMS.pdf` (Product Blueprint v1.0, November 2026). Keep that PDF in the repo. If this file and the blueprint disagree, stop and ask.
> If the spec is silent, choose the simplest option and record it in `docs/adr/NNNN-title.md`.
> v3 (15 Dec 2026) applies the founder decisions in `docs/adr/0001-dispatch-prepaid-sku-view-design.md`. Where v3 differs from the blueprint, that ADR records the owner's decision. ADR 0002 (15 Dec 2026) supersedes ADR 0001 item 2: buying a label marks the order Shipped, and Calatonship is the shipping provider.

## 1. Product in one paragraph

An **OMS-first** warehouse platform for a multi-client 3PL, US domestic parcel MVP. The **OMS** is the operational home: it captures every client's orders (Shopify, manual, CSV), keeps one order record, and buys labels from one Orders queue, either order by order or as a batch of one SKU (the By SKU view). The **WMS** owns physical stock (receiving, locations, reservations, pick, pack, dispatch with USPS SCAN forms, returns). **Shipping + pricing** rate-shops a carrier API, applies the 3PL's markup (zone × weight), and buys labels. **Billing** runs a prepaid wallet per client plus warehouse service fees. Every client is prepaid; there is no credit or postpaid billing. A **client portal** shows each client its own orders, stock and statements. One warehouse at launch ("Pack and Ship" is the default), many clients; the data model supports more warehouses from day one.

Module ownership (the main architectural rule):
- **OMS** owns the order lifecycle.
- **WMS** owns physical stock.
- **Shipping** owns packages and labels.
- **Billing** owns money.

Modules talk through commands and persisted events (outbox), never by writing into each other's tables.

## 2. Scope

**MVP (build this):** Shopify and manual/CSV orders; multi-client tenancy; one Orders queue with a By SKU view for batches; order notes; stock and reservation; receiving and pick/pack; carrier rate shopping; labels, tracking, voids; dispatch with scan-to-verify and USPS SCAN forms (PS Form 5630); returns (RMA); shipping markup and prepaid client billing; user and client management; warehouse locations; client portal essentials.

**Next:** WooCommerce, Amazon, eBay and Walmart connectors; replenishment; cycle-count scheduling; advanced batch picking; automation rules; client self-service and API access; combine orders.

**Later:** EDI/B2B, POS, Magento; multi-warehouse routing optimization; lot/expiry and serial scanning; international customs; carrier claims; accounting integrations.

**Design principles:** one action at a time (default queue is Ready to Ship, minimal columns, saved presets, bulk review, an exception queue); show only what most people need first and keep the rest one click away (never more than two levels); no hidden inventory or money moves (every change has an actor, timestamp, reference and an immutable ledger or event); permissions separate client price from carrier cost.

**Financial model:** the 3PL buys postage on an approved carrier/provider account and charges each client a contract rate. Each client has its own prepaid wallet; **all clients are prepaid** (decided 15 Dec 2026), so there is no postpaid billing or Awaiting payment state. There are no cross-client wallet transfers. The 3PL's provider funding is separate from client wallets.

## 3. Stack (defaults; change only through an ADR)

| Concern | Choice | Notes |
|---|---|---|
| Language | TypeScript (strict) everywhere | |
| Repo | pnpm workspaces monorepo | Section 4 |
| Database | PostgreSQL 16+ | Tenant data and all ledgers |
| ORM / migrations | Drizzle + SQL migrations in git | |
| API | NestJS modular monolith, REST, OpenAPI from Zod | One module per domain; one application and database at first |
| Validation | Zod on every boundary | Shared in `packages/shared` |
| Web UI | Next.js + React + Tailwind, responsive | Reusable table and detail-drawer components. Define the design system before pages (section 15). Living reference: `design.md` and the `/design-system` page (the HTML prototypes were waived, 21 Dec 2026). |
| Jobs | Postgres queue (pg-boss) + a Postgres **outbox** table, no Redis (ADR 0003) | Retries, dead-letter queue, schedules; batch progress in our own rows |
| Files | S3-compatible object storage | Label PDFs; private, signed expiring URLs |
| Auth | Better Auth (sessions, TOTP MFA); confirm in an ADR | No hand-rolled password handling |
| Shopify | GraphQL Admin API: orders, fulfillment-order flow, webhooks | |
| Shipping provider | **Calatonship** (decided 15 Dec 2026; Shippo is not used for now) behind the `ShippingProvider` adapter, on our own Calatonship vendor account | The adapter covers rates, labels, voids, tracking and SCAN forms (section 10); a SCAN form can only include labels bought through the same vendor account. Other providers can be added behind the same interface later. |
| Payments | Stripe hosted Checkout / PaymentIntents for wallet top-ups | No card data touches our servers |
| Printing | PDF 4x6 labels; optional signed local print bridge later | Scale: manual entry or USB bridge |
| Testing | Vitest, Testcontainers (real Postgres), Playwright | Section 13 |
| Delivery | Docker, GitHub Actions, dev/staging/prod, automated migrations, encrypted backups, Sentry, structured logs (pino) | Section 14 |

## 4. Repository layout

```
apps/
  api/            NestJS API (thin controllers; logic in modules and packages/domain)
  web/            Next.js UI (staff app and client portal, role-scoped)
  worker/         Queue consumers: imports, sync, quotes, label saga, outbox relay, reconciliation
packages/
  db/             Drizzle schema, migrations, RLS policies, seed
  shared/         Zod schemas, enums, status machines, types
  domain/         Pure logic, no I/O: order transitions, reservation, grouping, markup calculator, wallet math
  integrations/
    channels/     ChannelConnector interface + Shopify adapter (+ CSV importer)
    shipping/     ShippingProvider interface + one adapter per provider
    payments/     Stripe adapter
docs/
  Blueprint_OMS_WMS.pdf
  adr/  runbooks/
ARCHITECTURE.md  CLAUDE.md
```

`packages/domain` imports nothing from apps or the database. Modules in `apps/api` call each other only through exported services and events.

## 5. System overview

```mermaid
flowchart LR
  CH[Channels: Shopify / CSV / manual] --> OMS
  subgraph APP[One application, modular]
    OMS[OMS core: orders, allocation, fulfillment]
    WMS[Warehouse: receiving, stock, pick, pack, dispatch, returns]
    SHP[Shipping + pricing: rates, zones, markup, labels]
    BIL[Billing: wallet, fees, invoices]
    PRT[Client portal: orders, stock, statements]
  end
  OMS <--> WMS
  OMS <--> SHP
  SHP <--> BIL
  APP --> PG[(PostgreSQL: tenant data + ledgers)]
  APP --> Q[[Queue + outbox: retries, integrations, events]]
  Q --> EXT[External: carrier API, Stripe, channels]
```

## 6. Tenancy, roles and navigation

Hierarchy (ADR 0007): **Platform** (Pack and Ship as the software company; "Master Control") → **Organization** (a 3PL; Pack and Ship's own Florida 3PL is the house organization) → **Warehouses** → **Clients** → stores, SKUs, orders, wallets. A platform person is house 3PL staff holding a platform grant and switches between "Master Control" and "3PL mode" (spec 0032). Each client is assigned to one warehouse (default "Pack and Ship") and holds a contract and a carrier markup plan.

- Every tenant table has `org_id`; client-owned tables also have `client_id`. **Postgres RLS is on for all of them.** The app connects as a non-owner role and sets `app.org_id` (and client/warehouse scope) with `SET LOCAL` per transaction. Migrations use a separate privileged role.
- **Roles:** `admin`, `finance`, `supervisor`, `operator`, `client_admin`, `client_viewer`. Scopes (warehouse, client) are enforced on every query and object. MFA is required for privileged roles. Authorization is a central deny-by-default policy checked on the server.
- **Visibility rules:** client users see only their own records, balances, client prices and invoice lines. Warehouse (operator/supervisor) users never see carrier cost, markup or margin. Only `admin`/`finance` see cost, markup and margin. Mask PII for roles without need.
- **Navigation (stable left nav, hide what a role can't use):** Overview · Orders (tabs: Ready to ship | On hold | Shipped | All orders; the Shipped tab shows each package's dispatch stage and can filter to Not handed off; views: list or By SKU; time filter: since 12 AM, week, month, quarter, lifetime) · Dispatch (scan packages, SCAN forms, handoff) · Inventory (products, stock by location, adjustments, counts) · Warehouse (receiving, pick tasks, pack station, locations) · Shipments (labels, batches, tracking, voids) · Returns · Store management (accounts, contracts, stores, onboarding, markup) · User management · Billing (wallet, transactions, invoices, shipping markup) · Reports / Settings.
- **Overview dashboard:** actionable queues, not charts. KPIs: Ready to ship, Awaiting stock, Ready to dispatch (shipped, not yet handed off), Exceptions; queues for Ready to ship, Incoming ASNs, Awaiting carrier, Returns to inspect; a "Needs attention" list (invalid addresses, insufficient stock, low client balance, failed store sync). Every KPI links to its filtered queue.

## 7. Data model

Conventions: UUID primary keys; tenant-scoped foreign keys; immutable events; `timestamptz` UTC; **money as integer cents + currency (USD at launch)**; US MVP units: **ounces and inches** stored as decimals, converted to lb/oz only for display; percentages as basis points; `created_at`/`updated_at` on every table.

| Group | Tables (key columns and rules) |
|---|---|
| Tenancy | `organizations`; `users` (role, mfa); `user_scopes` (warehouse/client); `warehouses` (is_default; default row "Pack and Ship"); `clients` (warehouse_id required, status, return_address, markup_plan_id, contract_version) |
| Channels | `stores` (client_id, channel, credentials_ref [encrypted], status, last_sync_at); `sku_mappings` (store_id, external variant/product id → sku_id); `webhook_inbox` (**unique (store_id, event_id)**, raw payload ref); `import_jobs` (CSV, row errors file) |
| Catalog | `skus` (client_id, sku unique per client, name, image_url (from Shopify product/variant media), barcodes, dims_in, weight_oz, package_preset_id, handling flags, reorder_level, safety_stock); `package_presets` |
| Locations | `locations` (warehouse_id, code and barcode unique per warehouse, zone, aisle, rack, bin, type: `receiving`/`sellable`/`packing`/`quarantine`/`damaged`/`staging`) |
| Stock | `stock_movements` (**append-only ledger**: sku_id, from/to location, qty, type, reason_code, ref, scan_id, actor, at); `stock_balances` (sku, location, on_hand; CHECK on_hand >= 0); `reservations` (sku_id, fulfillment_line_id, qty, status) |
| Orders | `orders` (client_id, store_id, source_id; **unique (store_id, source_id)**; order_version; status; payment_state (the channel's paid flag only); ship_to; service_promise; tags; hold fields); `order_lines`; `order_events` (append-only status history with actor/reason); `order_notes` (**append-only**: order_id, type `customer_issue`/`cancellation_request`/`hold_reason`/`ok_to_dispatch`/`internal`, body, visible_to_client, author, at; the channel's order note imports as the first row) |
| Fulfillment | `fulfillments` (order_id, warehouse_id, state, owner); `fulfillment_lines` (order_line_id, qty; no quantity double-fulfillment); `tasks` (pick/pack, claimed_by); `batches` (type `REGULAR`/`SKU_GROUP`, grouping_key, status, frozen order ids, limit); `batch_items` (**an order or fulfillment line can be in only one active batch**) |
| Shipping | `packages` (fulfillment_id, dims_in, weight_oz, preset, measured); `rate_quotes` (frozen package inputs, provider rate id, base_cost_cents, sell_price_cents, rule_version, zone, billable weight basis, expires_at); `label_attempts` (**unique idempotency_key**, status `started`/`succeeded`/`failed`/`unknown`); `labels` (package_id, tracking, provider_shipment_id, file_key, status; **partial unique index: one active label per package**); `dispatches` (client_id, carrier, ship_date, status `open`/`handed_off`, handed_off_by, handed_off_at); each package's dispatch stage (`awaiting_scan`/`scanned`/`on_scan_form`/`handed_off`) is derived from these rows, never stored on the order; `dispatch_scans` (**unique scan_id**, dispatch_id, label_id, result `ok`/`duplicate`/`wrong_dispatch`/`unknown`); `scan_forms` (dispatch_id, provider, provider_form_ref, form_number, file_key, status `requested`/`created`/`failed`/`cancelled`); `scan_form_labels` (**a label can be on only one active SCAN form**) |
| Pricing | `markup_plans` (client_id or default, version, status `draft`/`published`, effective_at); `markup_rules` (carrier, service, optional origin warehouse, zone set, weight interval with exact boundaries, method, flat_cents, percent_bp, min_markup_cents, fixed_sell_cents, priority) |
| Billing | `wallets` (client_id, currency); `wallet_ledger` (**unique event_key**, type, cents, status, refs); `wallet_holds`; `payments` (**unique provider payment id**); `charges` (fee type, event ref, quantity, contract/rate version, status `pending`/`approved`/`posted`); `invoices`, `invoice_lines` |
| Inbound / returns | `asns`, `asn_lines`, `receipts`, `discrepancies` (photos); `rmas`, `rma_lines` (linked to the original order and shipment; disposition) |
| Control | `exceptions` (type, owner, reason, SLA, resolution); `outbox` (events committed with state); `audit_log` (append-only; no UPDATE/DELETE grant for the app role); `saved_views` (a person's own filters of a list; only that person reads or changes them) |

Relationships: client 1:N stores, SKUs, orders, wallets (by currency); order 1:N fulfillments; fulfillment 1:N packages; package 1:N label attempts (one active label); SKU/location 1:N stock events.

### 7.1 Stock rules (critical)

On hand = physically held. **Available = sellable on hand − active reservations − safety stock.** Quarantine and damaged stock is never available.

| Event | On hand | Reservation | Rule |
|---|---|---|---|
| Receive + put away | + qty on receipt; bin transfer nets to zero | none | Receipt and transfer events; stock is not sellable until put away / QA policy allows |
| Allocate order | no change | + qty | Atomic availability check |
| Pick / pack | bin transfer nets to zero (bin → staging/packing) | held until the label is bought | Scan order, SKU, location |
| Label bought (order Shipped) | − qty | − fulfilled qty | **One issue event per shipment**, in the same transaction as the label and debit |
| Void before handoff | + qty back to the packing location | + qty | Reverses the issue exactly once |
| Cancel before label | no change; return picked stock to bin | − qty | Release after verification |
| Return accepted | + qty into quarantine, then transfer by disposition | none | RMA disposition |

1. Never overwrite stock. Each change inserts a ledger row and updates `stock_balances` in the same transaction, locking balance rows in a consistent order.
2. Adjustments require a reason code and supervisor permission. Cycle counts record expected vs counted, then post an approved variance.
3. A nightly job checks that balances equal the ledger sum and alerts on any difference.
4. Scans carry a `scan_id` so a repeated scan never double-posts.

## 8. Order lifecycle (OMS)

User-facing status stays simple. Fulfillment, shipment and payment states are kept separately inside.

```mermaid
stateDiagram-v2
  [*] --> NEW
  NEW --> READY_TO_SHIP: validated and stock reserved
  NEW --> AWAITING_STOCK: insufficient stock
  AWAITING_STOCK --> READY_TO_SHIP: stock arrives
  READY_TO_SHIP --> PROCESSING: claim task or batch
  PROCESSING --> SHIPPED: package valid, fresh quote, funds authorized, provider confirms label
  SHIPPED --> READY_TO_SHIP: void confirmed before handoff (label not on an active SCAN form)
  SHIPPED --> DELIVERED: carrier confirms
  READY_TO_SHIP --> ON_HOLD
  ON_HOLD --> READY_TO_SHIP: released
  NEW --> CANCELLED
  READY_TO_SHIP --> CANCELLED
  SHIPPED --> RETURN_IN_PROGRESS: RMA created
  PROCESSING --> PARTIALLY_SHIPPED: labels bought for only some fulfillments
  PARTIALLY_SHIPPED --> SHIPPED: remaining labels bought
```

Rules:
- Transitions live in ONE pure function in `packages/domain` (`transition(order, command)`) and are the only way to change status. Each transition writes an `order_events` row in the same transaction. Illegal transitions throw.
- **Never let an external storefront status drive an internal state.** Normalize first.
- **Readiness gates** for `READY_TO_SHIP`: paid on the channel, complete address, mapped SKUs, sufficient reserved stock, active client, no holds. A client can be set to an explicit **shipping-only mode** that skips stock reservation.
- **Wallet short:** there is no payment state. If the client's wallet can't cover a label, the order stays `READY_TO_SHIP`, the buy is blocked, and the UI says how much to top up.
- `PROCESSING` locks the fulfillment lines against other operators. **Buying a label sets `SHIPPED`** (owner rule of 29 Nov 2026, confirmed 15 Dec 2026): the same transaction stores the label, posts the wallet debit, issues the stock and writes the outbox event that posts the channel fulfillment with tracking. There is no `LABEL_CREATED` order status. Physical dispatch is tracked on the package, not the order: Awaiting scan → Scanned → On SCAN form → Handed off (section 10); the UI calls packages that are shipped but not handed off **Ready to dispatch**. `DELIVERED` comes from carrier tracking.
- **Void before handoff** (label not on an active SCAN form, no carrier acceptance scan): a confirmed void moves the order back to `READY_TO_SHIP`, returns the stock, refunds the wallet and cancels or updates the channel fulfillment. A re-label sends the new tracking to the channel.
- **Edit address/items:** version the order, release and re-reserve affected items, invalidate quotes. Stop if a label is active; void and reopen first.
- **Hold/release:** reason, owner, timestamp, visible in the exception queue. Held orders cannot buy labels. A hold or a cancel always writes an `order_notes` row with the reason.
- **Order notes:** replace the sheet's Comments/Note columns. Typed (customer issue, cancellation request, hold reason, OK to dispatch, internal), append-only, staff choose per note whether the client sees it. Client users can add notes and request a cancellation; staff confirm it. The latest note shows on the order row.
- **Split / partial ship:** allocate quantities to fulfillment records, keep source line linkage, no double-fulfillment. The order shows `PARTIALLY_SHIPPED` until every fulfillment has a label. **Cancel:** before the label, release stock and cancel tasks; after the label but before handoff, void first (which reverses the Shipped status), then cancel. After handoff use an RMA; never "unship".
- **After shipment** the original shipment is never erased. Returns create an RMA or replacement fulfillment.
- Automation rules can never bypass holds or permissions.

### 8.1 Channel capture

Pipeline: capture (webhook / CSV / manual) → normalize (map SKUs and addresses) → deduplicate (unique source order ID) → validate (payment, address, stock) → allocate (reserve owned stock) → ready (shows in the OMS queue).

- Shopify: initial backfill by date, then incremental webhooks plus periodic polling with cursors. Verify signatures on the raw body, store the raw event reference, retry with exponential backoff, dead-letter queue.
- Canonical mapping: external order ID, store, client, line IDs, SKU mapping, quantities, ship-to, service promise, paid status, timestamps, tags, notes.
- Manual/CSV: preview column mapping and row errors, unique import key, create draft or ready orders, downloadable error file. Never silently discard invalid rows.
- Inventory sync: push available-to-sell per mapped channel/location using the client's safety stock; retry failures; show last successful sync.
- Channel conflict: before fulfillment, reconcile cancellation and edit events. After handoff, flag for support instead of rewriting the shipment.
- Scheduled reconciliation catches missed webhooks; failed syncs appear in the exception queue.

## 9. Fulfillment paths

Both paths use the same order record and the same shipping and warehouse services. There is no separate Express tab (decided 15 Dec 2026): SKU batches start from the **By SKU** view of the Orders queue.

**Regular fulfillment** (Orders, list view): single or bulk selection; filters for store and time, with SKU and service behind More filters. A right-side drawer runs four steps: Orders → Package (preset, dimensions, weight; "apply to selected orders" only for compatible orders) → Rates → Review. Mixed contents need per-order weights or measured packages. Keep per-order edits, validate before fetching rates, re-rate after any change.

**SKU batches** (Orders → By SKU): one card per SKU with its product photo, order count, units and single- vs multi-unit split. Selecting a card selects every eligible order of that SKU; the batch then follows the rules below.
- **Exact grouping key:** `client_id + warehouse_id + item signature (SKU IDs and quantities) + package profile + required service/handling`. Exclude holds, backorders, active batches and already-labeled lines. Mixed-SKU orders are excluded unless an explicit fixed kit signature matches.
- Flow: select SKU group → claim batch (freeze order IDs) → dimensions (preset or edit) → weight (verify sample or each) → quotes per destination → buy labels → review and dispatch.
- **Pick and pack:** create an aggregate pick list; scan SKU and quantities; assign each package to exactly one order; print one label per shipment. Never treat 42 orders as one parcel.
- **Rate strategy:** compute zones and rates for every destination; default to the lowest eligible service that meets the promise; show total client price and per-order exceptions.
- **Revalidate before buying:** order revision, reserved stock, package details, available funds. If an order changed, exclude it and show why.
- **Partial success:** persist each result independently; successful labels stay purchased; failed rows retry without duplicate charges.
- **Limits:** max 100 orders per batch (configurable); asynchronous jobs with per-row progress; cancel unstarted work only.

Both paths create a `batches` row (`REGULAR` or `SKU_GROUP`) so one claim, locking and progress model serves both. Creating or claiming a batch is ONE transaction that verifies expected order versions and row counts, and fails with a clear list if any order changed.

## 10. Warehouse module

- **Receiving:** inbound shipments use an ASN or an approved manual receipt. Receive actual units into receiving or quarantine, record discrepancies with photos, scan the destination bin to put away. Do not make stock sellable until putaway/QA policy allows. Partial receipts supported.
- **Locations:** warehouse > zone > aisle > rack > bin, with a unique barcode per location. Types: receiving, sellable, packing, quarantine, damaged, staging. Products of different clients are assigned to locations so every SKU's location is always known.
- **Pick:** scan bin, scan item, confirm quantity; shortage goes to exceptions. Picked stock transfers to staging.
- **Pack:** scan order and each SKU, select packaging, weigh, create label, match tracking to the order. **Reprint never buys a new label.**
- **Dispatch** (its own screen, admin and warehouse roles): one dispatch per client, carrier and ship date, because the USPS form prints the shipper's name.
    1. Ready to dispatch: every package of a `SHIPPED` order for that client and carrier that isn't handed off yet.
    2. Scan: scan each tracking barcode (keyboard-wedge scanner, 48 px input). A repeat scan counts once; a package of another client, carrier or dispatch is rejected with a message. Show scanned vs expected.
    3. SCAN form (USPS): create one PS Form 5630 from the **scanned** labels only, through the provider that sold those labels; store the form number and PDF. Unscanned packages wait for the next dispatch. A label on an active form can't be voided until the form is cancelled. UPS/FedEx have no SCAN form: scan, then hand off.
    4. Handoff: Mark handed off (or the first carrier acceptance scan) records `handed_off_at` on the dispatch and its packages. The order is already `SHIPPED` and its stock already issued at purchase, so handoff changes neither; after handoff a label can no longer be voided (RMA only).
    - Provider notes (checked 15 Dec 2026): Calatonship `POST /api/order/scan-form` takes Calatonship order IDs or numbers and returns the form number and PDF link; it needs our own `vendor-token` and API domain from their business manager and only covers orders printed through Calatonship under the same vendor. Calatonship also has rate, print, cancel, label, tracking and batch APIs. Read the current docs before coding (rule 14).
    - A daily cut-off time per warehouse (to confirm) decides which ship date a label belongs to.
- **Returns / RMA:** create an RMA linked to the order and quantities; optional return label; receive into quarantine; inspect with reason and photos; disposition: restock, refurbish, scrap or return to vendor. Track credit and fees separately.
- **Exceptions:** lost/damaged package, wrong pick, count variance, late shipment, failed label or sync. Each has an owner, reason, SLA and resolution. Replacement shipments are recorded without overwriting the original.
- Scanner-friendly screens: keyboard barcode input, 44 px targets, minimal typing.

## 11. Shipping, pricing and wallet

### 11.1 Markup engine (deterministic, explainable, independent of the UI)

Flow: rate request (origin + destination + parcel) → carrier quote (cost, service, delivery estimate) → resolve zone → weight band → match rule (client contract version) → client quote (price + disclosed fees).

- **Rules:** client or default plan; carrier; service; optional origin warehouse; zone set; weight interval with exact boundaries; effective date; method: flat cents, percent of carrier cost, hybrid, minimum markup, or fixed selling rate. Integer cents only; reject selling below cost unless approved.
- **Formula:** `markup = max(min_markup, flat_cents + round(base_cost × percent))`; `client price = base cost + markup + disclosed shipping fees`. Taxes, if any, are separate. Rounding is half-up on integer cents.
- **Resolution priority:** most specific client + carrier/service + origin rule; then client wildcard; then default plan. Explicit priority for same-level matches; **reject ambiguous overlaps at publish**.
- **Missing zone or weight:** never assume a zone or silently apply zero markup. Use an approved fallback rule, or block the quote and create a resolution task.
- **Billable weight:** use carrier-reported billable weight/zone when available, else verified carrier/service rules. Record actual weight, dimensional weight, rounded billable weight and zone source.
- **Versioning:** draft → validate → publish with an effective date and audit history. At purchase, **freeze** the rule version, quote inputs, base cost and selling price. Never rewrite charges retroactively. The admin UI is a matrix per carrier service (weight bands down, zones 1–2, 3 … 9 across), with clone plan, preview of affected client prices, and a test quote. Markup is set by zone and weight, not one percent per carrier. **Each cell holds both a percent of carrier cost and a dollar amount** (decided 15 Dec 2026), shown as "10% + $0.30"; the plan's minimum markup still applies.
- **Base cost:** provider shipping cost plus included carrier surcharges/insurance, counted exactly once. Optional client fees are disclosed separately. Re-rate if package or service changes.
- **Carrier adjustments** after purchase are a separate ledger entry linked to the label (pass through or absorb per contract); never recalculate the original markup.

**Two layers (ADR 0007, spec 0029):** the formula above runs twice. The platform layer takes the carrier cost as base (grid per 3PL, optional override per warehouse); the 3PL layer takes, per a platform-set base, the platform price (default) or the carrier cost (grid per client, else the 3PL's default). When the carrier reports no billable weight, the band weight is the larger of package weight and dimensional weight from one platform-set divisor list. An optional "Other zones" column is the only fallback. A void reverses all layers. The house 3PL's platform layer is a recorded zero.

Worked examples (illustrative, use as unit tests): carrier $5.10 + flat $0.75 → $5.85; $8.40 + flat $1.55 → $9.95; $10.00 with 12% + $0.50 → markup $1.70, price $11.70; $16.20 with 10% min $2.00 → markup $2.00, price $18.20.

### 11.2 Wallet and charges

**Who holds the money (ADR 0007):** every client's top-up goes to Pack and Ship's (the platform's) Stripe account; the platform pays the carriers and owes each 3PL its markup share (a separate share ledger, paid monthly by bank). Warehouse service fees stay out of the wallet: the 3PL bills them itself. Details: spec 0030.

Prepaid only, per client and currency. Available balance = posted credits − posted debits − active holds. The wallet never goes negative through label purchases: a purchase that doesn't fit is blocked before any hold. Each client has its own Stripe customer profile (saved card or bank account in Stripe's hosted portal) for top-ups and auto-reload.

| Ledger entry | Rule |
|---|---|
| Top-up credit | Credit once, only after a verified, confirmed Stripe payment (webhook signature verified, unique provider payment id) |
| Authorization hold | Reserve the client quote amount atomically; not a posted debit; expire or reconcile unknown jobs |
| Label debit | One debit per successful label; release the hold for failed rows |
| Void refund | Credit the approved refundable amount; keep a pending state |
| Carrier adjustment | Separate entry with provider event ID, reason and dispute status |

Auto-funding is opt-in, capped, with payment-failure notices. Chargebacks create compensating entries. Review client totals before any spend and require explicit confirmation.

### 11.3 Service billing (event-based)

The 3PL collects these fees itself; the software records them and keeps the statements (ADR 0007 item 5). Operational events create unique **pending** charge records, storing the rate contract version and quantity. Finance reviews, approves and posts; period close locks lines. Fees: receiving (accepted units/cartons/pallets), pick and pack (first + additional items), packaging (consumed packaging SKU), storage (daily snapshot of occupied bins/pallet positions), returns (completed inspection/disposition), special work (approved labor/kitting). Postage and warehouse services stay distinct on statements. Prepaid statements summarize charges already paid; postpaid invoicing is not planned.

## 12. Label purchase saga (the hard part)

A carrier call and a database commit cannot be one transaction. Use an idempotent saga, the outbox, and a reconciliation worker.

```mermaid
sequenceDiagram
  participant U as Operator
  participant A as API
  participant W as Worker
  participant P as Shipping provider
  U->>A: claim lines + review quotes + approve total (request key)
  A->>A: Claim: lock lines and order versions
  A->>A: Authorize: wallet hold for client quote amount
  W->>W: Submit: persist label_attempt (started) BEFORE the call
  W->>P: buy label (stored rate id, idempotency key)
  P-->>W: label + tracking
  W->>W: Confirm: one tx stores label, posts debit, releases hold, sets SHIPPED, issues stock once, writes outbox event (channel fulfillment)
  U->>A: Print: reuse the stored label file (never rebuy)
  U->>A: Dispatch: scan tracking into the dispatch
  A->>P: create SCAN form for the scanned labels
  U->>A: Mark handed off
  A->>A: tx: record handoff on dispatch and packages
```

Rules:
1. **Persist the attempt before calling the provider.** Idempotency key per package. Unique active label per package.
2. **Unknown outcome** (timeout, lost response): mark the attempt `unknown`, keep the funds held, and query the provider by the stored reference or reconcile manually. **Never blindly buy again.**
3. **Definite failure:** record the reason, release the hold, retry only failed rows after fresh validation.
4. **Partial success** inside a batch is normal: each row persists independently; the download/print covers the successful subset.
5. Use row locks or serializable checks on wallet, stock and claims. Ledger uniqueness by business event. Never trust prices or client IDs from the UI.
6. Outbox events commit in the same transaction as the state and the debit. Event delivery is retried; consumers deduplicate.
7. Void: allowed only before handoff and while the label is on no active SCAN form. A confirmed void reverses everything the purchase did, in one transaction: order back to `READY_TO_SHIP`, stock returned once, wallet refund entry, outbox event to cancel or update the channel fulfillment. A handed-off package goes through the RMA flow instead.
8. Daily reconciliation report: provider labels vs local labels, carrier debits vs expected cost, wallet ledger vs payment provider, unresolved voids and holds.
9. **Do not enable live bulk label buying until the wallet and unknown-outcome recovery are tested.** A shipping-only pilot (no inventory control) is an acceptable first step.

## 13. API conventions and testing

**API:** REST under `/v1`, OpenAPI from Zod, errors `{ code, message, details? }`, cursor pagination. Build endpoints around business commands, not unrestricted status edits. Every operation is authorized server-side. Money- or stock-changing endpoints take an idempotency/request key.

| Endpoint (illustrative) | Purpose | Emitted event |
|---|---|---|
| `POST /orders/import` | source, external ID, lines, address | `order.imported` |
| `POST /fulfillments/claim` | order IDs + expected versions, or a SKU group | `fulfillment.claimed` |
| `POST /inventory/receive` | ASN, SKU, qty, location, scan ID | `inventory.received` |
| `POST /tasks/{id}/scan` | location, barcode, qty, scan ID | `task.progressed` |
| `POST /quotes` | package, client, service options | `quote.created` |
| `POST /label-batches` | quote IDs, request key, approved total | `label.purchased` / `label.failed` |
| `POST /labels/{id}/void` | reason, version, request key | `label.void_requested` / `label.void_confirmed` |
| `POST /orders/{id}/notes` | type, body, visible_to_client | `order.note_added` |
| `PUT /orders/{id}/ship-to` | expected version, the whole address, request key | `order.stock_needed` when it now wants stock |
| `PUT /orders/{id}/lines/{lineId}/sku` | expected version, product, request key | the same |
| `POST /dispatches/{id}/scans` | tracking barcode, scan ID | `dispatch.scanned` |
| `POST /dispatches/{id}/scan-form` | request key | `scan_form.created` / `scan_form.failed` |
| `POST /dispatches/{id}/handoff` | request key | `dispatch.handed_off` |
| `POST /wallet/topups` | amount, currency; hosted session | `wallet.credited` (via webhook) |
| `POST /markup-plans/{id}/publish` | validated draft, effective time | `pricing.published` |

**Testing:** unit tests for pure domain code (transitions, reservation, grouping, markup, wallet math); integration tests with Testcontainers (locking, RLS, idempotency, races); Playwright e2e for the main flows; sandbox carrier and Stripe test mode with isolated test clients. **Minimum release sign-off scenarios:**

| Area | Scenario | Expected |
|---|---|---|
| Import | Same webhook/CSV retried 5 times | One order; duplicate recognized |
| Isolation | Client A requests Client B's order, label or balance | Denied, no leakage |
| Inventory | Two orders compete for the last unit | One reservation; the other awaits stock |
| SKU batch | Same SKU but mixed quantities/client/warehouse | Separate groups; mixed items excluded |
| Pricing | Boundary 1 lb, new rate plan, unknown zone | Correct interval; quote version frozen; block or fallback |
| Wallet | Two simultaneous purchases exceed the balance | Only affordable charges authorized |
| Label retry | Provider succeeds but response times out | Unknown state; reconcile; no second label or debit |
| Batch | 40 successes, 2 failures; retry failed rows | 40 preserved, 2 retried, no duplicate charges |
| Void / return | Void before handoff vs a handed-off package | Void reverses status, stock, debit and channel fulfillment exactly once; handed-off order uses RMA |
| Label = Shipped | Buy a label; channel sync fails | One tx sets Shipped, one stock issue, one debit; channel sync retries independently |
| Dispatch | Same tracking scanned twice | One scan; handoff changes no status or stock |
| SCAN form | 30 scanned, 2 unscanned; void a label on the form | Form has 30; 2 wait for the next form; void refused until the form is cancelled |
| Wallet short | Batch total exceeds available balance | No hold, no attempt; orders stay Ready to ship; top-up prompt |
| Reconcile | Carrier later adjusts label cost; refund pending | Separate auditable entry; correct statement |

Also test per role: warehouse users never see carrier cost or margin; client users see only their own data.

## 14. Security and delivery

- **Identity:** server-side sessions, Argon2id hashing, MFA for privileged roles, login rate limiting, secure cookies, CSRF protection, least-privilege credentials.
- **Data:** encrypt secrets and PII; provider and channel credentials encrypted at rest and kept server-side; signed expiring URLs for label files; redact logs; retention and deletion policy; audit access. Stripe-hosted UI means we never collect card data.
- **Transport and web:** HTTPS only, HSTS, CSP and security headers, CORS limited to our web origin, input validated with Zod, parameterized queries only.
- **Webhooks:** verify signatures on the raw body (constant-time compare), replay protection by unique event id, size limits.
- **Supply chain:** lockfile, Dependabot, `pnpm audit`, secret scanning, pinned base images, non-root containers.
- **Environments:** dev, staging, production, each with its own database, secrets and buckets. CI on every PR: typecheck, lint, unit, integration, e2e smoke, audit, secret scan, migration check. Migrations are forward-only, reviewed, run before the new version starts, and **never run on production without a fresh backup**. Encrypted daily backups with point-in-time recovery; restore tested and documented in `docs/runbooks`.
- Aim for OWASP ASVS Level 2 and review the OWASP Top 10 before the pilot.
- **Pre-launch gates (not code, but blockers):** (a) carrier contract: confirm resale/markup permission, account funding, void rules, rates, zone and billable-weight data availability; (b) payment/legal review: processor approval for prepaid service credits, auto-funding, chargebacks, sales tax and contract disclosures. No cash transfer or withdrawal is assumed.

## 15. UI standards and targets

**Look (decided 15 Dec 2026; changed to "New light" on 23 Dec 2026, spec 0011), modelled on `design-refs/new-light/`:** light mode by default (dark mode is an option in Settings); one framed white work panel (12 px corners, a 1 px `#e4e4e4` line, no shadow) on a light grey ground (`#f8f8f8`), with the page's title bar inside the frame and the sidebar on the ground beside it; near black text, grey labels (`#6b6b6b` for small label text; `#8a8a8a` only for icons, placeholders and large text, because it is under 4.5 to 1 on white), thin `#ececec` lines for rows and dividers, Inter; shadows only under floating layers (drawer, dialog, menu, toast), always neutral; fields and checkboxes have a 1 px `#8a8a8a` edge (`#858585` in dark), in toolbars too, so a field reaches 3 to 1 against the panel and the ground; buttons, tabs and tags are pills with a hairline edge, not a dark outline (full detail in `design.md`); status as a small coloured dot on a neutral pill. One accent, **`#1F5EFF`**, used sparingly: the one main button per screen, selected rows and options, focus rings, progress bars and a chart's highlighted bar. No other colour is added for decoration: no tinted status pills and no colour per client (tried and turned down by the owner, 23 Dec 2026). The active sidebar item is a flat neutral grey fill with near black text and icon (no blue, no glow, no side bar). No gradients, glows, coloured shadows or decorative effects on buttons or anywhere else (decided 16 Dec 2026), with one exception the owner asked for on 23 Dec 2026: the one main button has a slight top to bottom shade of the blue, a light inner top edge, a firm lower edge and a small neutral drop shadow, and it sinks 1 px when pressed (flat when disabled, no movement under reduced motion). No other button or surface has any of this.

**Icons (decided 16 Dec 2026):** Phosphor Icons (`@phosphor-icons/web` or `@phosphor-icons/react`), Light weight everywhere; Regular at most for the active nav item. Not Lucide.

**Notifications (decided 16 Dec 2026):** every toast and transient notification uses **Sonner** (`sonner`, the toast component shadcn/ui ships): one `<Toaster />` at the bottom right, styled with our tokens (white card, thin border, neutral shadow, Phosphor icon by type: success, error, info). Blocking errors and confirmations for money or destructive changes stay in dialogs or inline, not toasts.

**Simplicity rules:** show what most people need first and put the rest behind one click, never more than two levels (Orders: store and time filters visible, SKU and service under More filters; order page: the 3 best rates, the rest behind Show more). Orders list defaults to 5 columns: Order (with the latest note when there is one), Item (photo, SKU × qty, weight), Ship to, Store, Best rate or Label; status only on All orders. Bulk actions appear only after a selection, in a bar fixed at the bottom. Text left-aligned, money right-aligned with tabular digits. Product photos on order rows, SKU cards, the order page and Dispatch.

13 px interface text (16 px in fields on touch screens and on scan screens), 12 px labels, 44 px scan/mobile targets, visible focus, readable contrast; one primary action per screen. Persistent client/warehouse context, saved filters, inline validation, empty and error states, progress and retry, accessible confirmations for money or destructive changes. Build the design system (table, drawer, filters, status chips) before adding pages.

Pilot targets (proposed, to measure): order grid < 2 s p95 (server-side pagination, indexed filters); no duplicate labels or charges (reconciliation shows zero unexplained discrepancies); a 100-order batch with per-row progress and no UI lockup; every adjustment, charge and refund traceable to an event and user. Reports: daily order volume by client, aging and SLA, shipped orders, pick accuracy, stock movements and counts, inbound variances, label spend vs price, margin, charge adjustments, invoices.

## 16. Client portal and onboarding

Portal essentials: orders, inventory, inbound ASN submission, tracking, returns, wallet/top-up, invoices, CSV exports, ticket/exception history. Onboarding: create client and contract, invite users, connect stores, map SKUs, assign warehouse and return address, select the carrier markup plan, fund the wallet.

## 17. Build phases

Build in vertical slices (schema → domain → API → UI → tests); each phase ends with something warehouse staff can test, deployed to staging. Do not start a phase before the previous exit criteria pass.

| Phase | Deliverables | Exit criteria |
|---|---|---|
| 0 Foundation | Confirm carrier contract, Stripe model, UX, tenancy, schema, permissions, environments; CI, auth + MFA, RLS scaffold, audit log, hello-world deployed | Sandbox accounts and decisions approved; isolation test passes |
| 1 OMS core | Clients, users, stores; manual/CSV import, Shopify connector, canonical orders, statuses, filters, edits, reservations | No duplicate imports; orders reach Ready to Ship |
| 2 Shipping MVP | Package presets, rate adapter, markup engine, wallet, regular fulfillment, label printing and void | One real test shipment; correct debit and refund |
| 3 Warehouse | Locations, receiving, stock ledger, pick/pack, dispatch with scan-to-verify and SCAN forms, returns, stock sync | Inventory matches a physical count |
| 4 SKU batches + billing | By SKU view, batch progress, partial retries, fee events, statements, portal | 100-order sandbox batch; costs reconcile |
| 5 Hardening | Security review, alerts, carrier adjustment handling, reconciliation, support SOPs, pilot | Acceptance tests pass; one pilot client signs off |
| 6 Expansion | More channels, multiple warehouses, EDI, advanced rules | Add one integration at a time |

## 18. Open decisions (record answers as ADRs)

1. The carrier contract behind Calatonship (markup/resale permission, void rules, zone and billable-weight data).
2. Stripe funding model, auto-funding limits, chargeback policy, sales tax and legal review.
3. Whether to start with a shipping-only pilot before inventory-controlled fulfillment.
4. ~~Redis-backed queue (BullMQ) as in the blueprint vs a Postgres-only queue.~~ Decided 16 Dec 2026: pg-boss on Postgres (ADR 0003).
5. Hosting target and object storage provider.
6. Printers, label format and whether a local print bridge is needed at launch; scale integration.
7. ~~How delivery status is sourced (provider tracking webhooks vs polling).~~ Decided 16 Dec 2026: Calatonship tracking webhooks plus a daily poll (ADR 0004).
8. Tenancy model: single-operator at first, or sell to other operators from the start (RLS by `org_id` supports both).
9. Our own Calatonship vendor account (today's connection belongs to Top Gun Cargo): vendor token, API domain, sandbox, rate card, and written permission to resell labels with markup.
10. Daily dispatch cut-off time and whether USPS accepts several SCAN forms (one per client) per pickup.
