# OMS-first WMS: Product & Engineering Blueprint

> A Markdown copy of [`Blueprint_OMS_WMS.pdf`](Blueprint_OMS_WMS.pdf) (v1.0, November 2026, 33 slides), so sessions can read the blueprint without opening the PDF. Each heading carries the PDF's page number, so "slide 8" means the same page in both. The wording is the blueprint's own. Diagrams are redrawn as lists, tables or Mermaid, and the wireframe slides are written out as tables; every name and value in a wireframe is fictional. Notes marked **Added** are not in the PDF. If this file and the PDF ever differ, the PDF wins.

## 01 · Cover

*Product blueprint / v1.0 / November 2026*

**Build an OMS-first warehouse platform**

A practical build guide for a multi-client 3PL: order management, SKU-based express fulfillment, warehouse operations, shipping rate markup and client billing.

| 01 OMS core | 02 Warehouse | 03 Billing |
| --- | --- | --- |
| One order record. Two fulfillment paths. | Receive, reserve, pick, pack, dispatch. | Zone x weight markup and auditable charges. |

Includes original desktop and scan-station wireframes, state diagrams, data models, API contracts, business rules, implementation phases and acceptance tests.

*Working specification / U.S. domestic parcel MVP*

## 02 · How to use this guide

*Operations platform / Start here*

A build sequence for the owner, product designer and development team. Screen examples are illustrative, not final branding.

| Part | Slides | Covers |
| --- | --- | --- |
| 01 Product design | 03–06 | Scope, architecture, navigation, dashboard |
| 02 Order management | 07–13 | Capture, lifecycle, regular and express, exceptions |
| 03 Warehouse management | 14–18 | Inventory, receiving, pick/pack, dispatch, returns |
| 04 Pricing and finance | 19–25 | Markup matrix, quotes, wallet, invoices, client portal |
| 05 Engineering delivery | 26–33 | Data, APIs, security, phases, tests and references |

## 03 · Product scope & decisions

*Operations platform / Product design*

Make the OMS the operational home; WMS and billing are tightly integrated modules, not competing applications.

| MVP: must launch | Next: grow deliberately | Later: enterprise |
| --- | --- | --- |
| Shopify + manual/CSV orders; multi-client tenancy; two fulfillment tabs; stock and reservation; receiving and pick/pack; carrier rate shopping; labels, tracking, returns; markup and prepaid client billing. | WooCommerce, Amazon, eBay and Walmart connectors; replenishment, cycle count scheduling, advanced batch picking, postpaid invoices, automation rules, client self-service and API access. | EDI/B2B and POS; Magento; multi-warehouse routing optimization, lot/expiry and serial scanning where required, international customs, carrier claims, accounting integrations. |

**Operating assumptions**

- **Default operating model:** U.S. domestic parcel fulfillment, one warehouse initially, many clients and stores. Data model supports additional warehouses from day one.
- **Financial model:** 3PL buys postage using an approved carrier/provider account and charges the client a contract rate; no cross-client wallet transfer.

**Design principles**

- **One action at a time:** Default to Ready to Ship, minimal table columns, saved presets, clear bulk review and exception queue.
- **No hidden inventory or money moves:** Every change has an actor, timestamp, reference and immutable ledger or event; permissions separate client price from carrier cost.

## 04 · System architecture: OMS at the center

*Operations platform / Product design*

One application and relational database initially; isolate module boundaries and background jobs for reliable growth.

```mermaid
flowchart TD
    channels["Channels<br/>Shopify / marketplaces / CSV"] --> oms["OMS core<br/>Orders / allocation / fulfillment"]
    oms --> portal["Client portal<br/>Orders / stock / statements"]
    oms --> wms["Warehouse module<br/>Receiving / stock / pick / pack"]
    oms --> shipping["Shipping + pricing<br/>Rates / zones / markup / labels"]
    oms --> billing["Billing module<br/>Wallet / fees / invoices"]
    wms --> postgres[("PostgreSQL<br/>Tenant data + ledgers")]
    shipping --> queue["Queue + outbox<br/>Retries / integrations / events"]
    billing --> external["External services<br/>Carrier API / Stripe / channels"]
```

**Ownership boundary:** OMS owns order lifecycle; WMS owns physical stock; Shipping owns packages and labels; Billing owns money. Integrate via commands and persisted events.

## 05 · Navigation and permission model

*Operations platform / Product design*

Keep the left navigation stable. Hide features that do not apply to the current role, not behind extra menus.

| Navigation | Primary screens | Default audience |
| --- | --- | --- |
| Overview | Today’s workload, exceptions, financial alerts | Admin / operations / client scoped |
| Orders | Fulfillment \| Express Fulfillment \| All Orders | Ops / client |
| Inventory | Products, stock by location, adjustments, counts | Warehouse / client read-only |
| Warehouse | Receiving, pick tasks, pack station, locations | Warehouse |
| Shipments | Labels, batches, tracking, voids, manifests | Ops / warehouse |
| Returns | RMA queue, inspection, dispositions | Warehouse / client |
| Clients | Accounts, contracts, stores, onboarding | Admin |
| Billing | Wallet, transactions, invoices, shipping markup | Finance / client scoped |
| Reports / Settings | Operational reports, integrations, users, presets | Permission based |

## 06 · Overview dashboard

*Operations platform / UI reference*

Actionable queues are more important than decorative charts. All values and names in wireframes are fictional.

**Wireframe shell, shared by every UI reference slide:** brand "FLOW / 3PL OPERATIONS"; top bar "Warehouse: Main / All clients" (the client wallet slide shows "Warehouse: Main / North Apparel") and "Search / Admin"; left navigation Overview, Orders, Inventory, Warehouse, Shipments, Returns, Clients, Billing, Reports, Settings.

Screen: **Good morning**, "Today’s warehouse activity and tasks".

| Ready to ship | Awaiting stock | To dispatch | Exceptions |
| --- | --- | --- | --- |
| 148 | 12 | 36 | 7 |
| 42 express eligible | Review allocation | Labels purchased | Needs attention |

Work queues:

| Queue | Count | Action |
| --- | --- | --- |
| Ready to ship | 148 | Open orders |
| Incoming ASNs | 3 | Receive |
| Awaiting carrier | 36 | Dispatch |
| Returns to inspect | 5 | Inspect |

Needs attention: 3 orders with invalid addresses; 2 orders with insufficient stock; 1 low client balance; 1 failed store sync. Action: "Review exceptions".

Interaction: each KPI links to its filtered queue. Client users see only their records and balances. Warehouse users do not see postage margins.

## 07 · Multi-channel order capture

*Operations platform / OMS core*

Normalize every inbound channel into the same order schema; do not let external storefront statuses drive internal states directly.

1. **Capture:** Webhook / CSV / manual
2. **Normalize:** Map SKUs + addresses
3. **Deduplicate:** Unique source order ID
4. **Validate:** Payment / address / stock
5. **Allocate:** Reserve owned stock
6. **Ready:** Show in OMS queue

**Connector rules**

- **Import and reconciliation:** Initial backfill by date; incremental webhooks plus periodic polling with cursors. Verify signatures; store raw event reference; retry with exponential backoff and dead-letter queue.
- **Canonical mapping:** External order ID, store, client, line IDs, SKU mapping, quantities, ship-to, service promise, paid status, timestamps, tags and notes.
- **Manual / CSV:** Preview column mapping and row errors; unique import key; create draft or ready order; downloadable error file. Never silently discard invalid rows.

**Readiness gates**

- **Order eligibility:** Paid or approved terms, complete address, mapped SKU, sufficient reserved stock, active client and no holds. Allow explicit shipping-only client mode without stock reservation.
- **Inventory synchronization:** Push available-to-sell per mapped channel/location using client safety stock. Retry failures and show last successful sync.
- **Channel conflict:** Before fulfillment, reconcile cancellation/edit events. After handoff, flag for support instead of rewriting the original shipment.

## 08 · Order lifecycle & status design

*Operations platform / OMS core*

Use a simple user-facing status with separate fulfillment, shipment and payment states internally.

1. **New:** Imported / draft
2. **Ready to Ship:** Validated + reserved
3. **Processing:** Pick / pack / quote
4. **Label Created:** Purchased, not handed off
5. **Shipped:** Dispatch confirmed
6. **Delivered:** Carrier confirms

**Exceptions and reversals:** On hold / Awaiting stock / Awaiting payment / Cancelled / Partially shipped / Return in progress

| Transition | Trigger and invariant |
| --- | --- |
| Ready → Processing | Claim task or batch; lock fulfillment lines against another operator. |
| Processing → Label Created | Valid package + fresh quote + charge authorization; provider confirms label. |
| Label Created → Shipped | Dispatch scan / explicit handoff confirmation; notify channel according to contract. |
| Label Created → Ready | Unused label void confirmed, no handoff, task reopened; refund tracked separately. |
| Shipped → Returned | Do not erase original shipment. Create RMA or replacement fulfillment. |

> **Added (not in the PDF):** on 29 Nov 2026 the owner decided that buying a label marks the order Shipped, issues its stock and notifies the store, that the client's wallet must already cover the label, and that a void reverses all of it. That rule overrides this slide and parts of slides 13, 14, 18, 28 and 31. It's recorded under "Decisions the owner must make" in [phases.md](phases.md). Until a spec reconciles the two, stop and ask before building status, stock-issue or void behavior.

## 09 · Orders / Fulfillment

*Operations platform / UI reference*

Regular fulfillment supports individual orders or bulk selection, with a right-side shipping configuration drawer.

Screen: **Orders**, "Manage all stores from one queue". Tabs: Fulfillment (shown) · Express Fulfillment · All Orders. Filters: Search "Order / SKU / customer", Status "Ready to Ship", Client "All clients". Button: "+ Manual order".

| Sel | Order | Client / Store | Items | Age | Status |
| --- | --- | --- | --- | --- | --- |
| [x] | #1048 | North / Shopify | 2 | 2h | Ready |
| [x] | #1049 | North / Shopify | 1 | 3h | Ready |
| [ ] | #1050 | Atlas / Manual | 3 | 4h | Ready |
| [ ] | #1051 | Atlas / Shopify | 1 | 1d | Ready |
| [ ] | #1052 | North / Shopify | 2 | 1d | On hold |

Footer: "2 orders selected". Actions: "Print packing slips", "Configure shipment".

Default queue: Ready to Ship. Saved filters, sort, column chooser, bulk actions and pagination are available without making the primary screen dense. Order click opens a detail drawer.

## 10 · Regular fulfillment / shipping setup

*Operations platform / UI reference*

A guided sequence for selected orders: packaging dimensions, weight, quote, purchase and then physical dispatch.

Screen: **Configure shipment**, "2 orders selected / step 2 of 4". Steps: 1 Orders · 2 Package (shown) · 3 Rates · 4 Review.

Package details:

- Packaging preset: Small carton (10 x 8 x 4 in)
- Length (in) 10 · Width (in) 8 · Height (in) 4
- Weight (lb) 1 · Weight (oz) 4
- [x] Apply to selected orders
- [ ] Verify measured weight at pack
- Button: "Get shipping quotes"

Selected orders panel: #1048 / 2 items; #1049 / 1 item; Ship from: Main warehouse. "Package presets may be overridden per order. Re-rate after any change."

Bulk setup applies only to compatible orders. Mixed contents require per-order weights or measured packages. Preserve per-order edits and show validation before fetching rates.

## 11 · Orders / Express Fulfillment

*Operations platform / UI reference*

Group identical, eligible orders by SKU and quantity to make repeat shipments dramatically faster.

Screen: **Orders**, "SKU-based express fulfillment". Tabs: Fulfillment · Express Fulfillment (shown) · All Orders. Filters: Search SKU / barcode "TSHIRT-BLK-M", Client "North Apparel", Warehouse "Main". Button: "Scan SKU".

| Sel | SKU / bundle | Qty/order | Eligible | Units | Preset |
| --- | --- | --- | --- | --- | --- |
| [x] | TSHIRT-BLK-M | 1 | 42 | 42 | Poly mailer |
| [ ] | TSHIRT-BLK-M | 2 | 8 | 16 | Small carton |
| [ ] | MUG-WHT-11 | 1 | 16 | 16 | Mug box |
| [ ] | CAP-NAVY | 1 | 9 | 9 | Poly mailer |

Footer: "42 eligible orders / 42 units", "Same client, exact item signature, verified package preset". Action: "Start express batch".

Click a SKU group to preview the exact order list. Exclude mixed-SKU orders unless an explicit fixed kit signature matches; group by client, warehouse, quantity, packaging and constraints.

## 12 · Express fulfillment / execution rules

*Operations platform / OMS core*

The selected SKU is a shortcut into the same shipping and warehouse services, not a separate order system.

1. **Select SKU:** Eligible group
2. **Claim batch:** Freeze order IDs
3. **Dimensions:** Preset or edit
4. **Weight:** Verify sample / each
5. **Get quotes:** Per destination
6. **Buy labels:** Review + dispatch

**Eligibility and batch integrity**

- **Exact grouping key:** `client_id + warehouse_id + item signature (SKU IDs and quantities) + package profile + required service/handling`. Exclude holds, backorders, active batches and already-labeled lines.
- **Pick and pack:** Create aggregate pick list; scan SKU and quantities; assign each package to exactly one order; print one label per shipment. Do not treat 42 orders as one parcel.
- **Rate strategy:** Compute zones and rates for every destination. Default to lowest eligible service meeting promise; show total client price and per-order exceptions.

**Recovery and safety**

- **Revalidate before buying:** Check order revision, reserved stock, package details and available funds. If one order changed, exclude it and display why.
- **Partial success:** Persist each result independently: successful labels remain purchased, failed rows can retry without duplicate charges. Download/print success subset.
- **Batch limits:** Start with 100 orders max per batch (configurable). Run jobs asynchronously with progress and allow cancellation of unstarted work only.

## 13 · Order details, changes and exceptions

*Operations platform / OMS core*

Use a single detail record across both fulfillment modes with explicit audit trail and role-based actions.

| Feature | Expected behavior | Guardrail |
| --- | --- | --- |
| Order detail | Items, recipient, store, promise, reservations, packages, labels, notes, history | Mask PII for roles without need |
| Edit address / items | Version order; release and re-reserve affected items; invalidate rate | Stop if active label; void/reopen first |
| Hold / release | Reason, owner, timestamp; visible exception queue | Held orders cannot buy labels |
| Split / partial ship | Allocate quantities to fulfillment records; retain source line linkage | No quantity double-fulfillment |
| Combine orders | Optional next phase: same client, address, warehouse, service and channel support | Keep independent source IDs and notify each |
| Cancel | Release stock and cancel tasks before handoff; void unused label if any | After dispatch use RMA/return; no false unship |
| Search and automation | Tags, rules, saved views, notes, promised dates, bulk export | Automation cannot bypass holds or permissions |

> **Added:** the owner's Shipped rule of 29 Nov 2026 changes part of this slide; see the note on slide 08.

## 14 · Inventory and warehouse fundamentals

*Operations platform / Warehouse module*

Inventory belongs to a client, SKU and physical location. Every stock movement is recorded and reconciled.

- **Products:** Client SKU, barcode(s), dimensions, weight, product name, image, reorder level, package preset and handling flags. Map channel variants to a canonical SKU.
- **Locations:** Warehouse > zone > aisle > rack > bin. Types: receiving, sellable, packing, quarantine, damaged and staging. Unique barcode per location.
- **Stock model:** On hand = physically held stock. Available = sellable on hand minus active reservations and safety stock. Quarantine and damaged units remain unavailable.

| Movement | Physical on-hand | Reservation | Event / rule |
| --- | --- | --- | --- |
| Receive + put away | + qty on receipt; bin transfer net zero | None | Receipt and transfer events |
| Allocate order | No change | + qty | Atomic availability check |
| Pick / pack | Bin transfer net zero | Held until dispatch | Scan order, SKU, location |
| Dispatch | - qty | - fulfilled qty | Single issue event per shipment |
| Cancel before dispatch | No change; return picked stock to bin | - qty | Release after verification |
| Return accepted | + qty into quarantine, then transfer | None | RMA disposition |

> **Added:** the owner's Shipped rule of 29 Nov 2026 changes part of this slide; see the note on slide 08.

## 15 · Inventory / stock visibility

*Operations platform / UI reference*

A clean stock list shows the quantities operations actually needs, with location detail on demand.

Screen: **Inventory**, "Stock by client and warehouse". Tabs: Products · Stock by location · Adjustments · Counts. Filters: Search "SKU / barcode / product", Client "All clients". Button: "+ Product".

| SKU | Client | On hand | Reserved | Available | Bin |
| --- | --- | --- | --- | --- | --- |
| TSHIRT-BLK-M | North | 120 | 50 | 70 | A-01-02 |
| MUG-WHT-11 | North | 32 | 16 | 16 | A-02-04 |
| CAP-NAVY | Atlas | 9 | 9 | 0 | B-01-01 |
| BOTTLE-20 | Atlas | 56 | 12 | 44 | B-02-03 |
| CASE-PHONE | Atlas | 14 | 0 | 14 | B-04-01 |

Footer: "5 products / Available excludes quarantine and safety stock". Action: "Export CSV".

Stock adjustments require reason codes and supervisor permission. Cycle counts record expected vs counted, then post approved variance. Client portal exposes only that client’s balances.

## 16 · Warehouse / receiving & putaway

*Operations platform / UI reference*

Inbound shipments use an advance shipping notice (ASN) or an approved manual receipt.

Screen: **Receiving**, "ASN-0204 / North Apparel". Tabs: Receiving · Pick tasks · Pack station · Locations. Fields: Expected shipment "ASN-0204", Scan barcode "Scan item", Receive to "RECV-01". Button: "Add item".

| SKU | Expected | Received | Variance | Putaway |
| --- | --- | --- | --- | --- |
| TSHIRT-BLK-M | 100 | 100 | 0 | A-01-02 |
| MUG-WHT-11 | 40 | 38 | -2 | A-02-04 |
| CAP-NAVY | 25 | 0 | -25 | Pending |

Receipt summary: "138 units received / 27 outstanding / 2 lines counted". Action: "Confirm partial receipt".

Receive actual units into receiving or quarantine, create discrepancy record and photos, then scan destination bin to put away. Avoid making stock sellable until putaway/QA policy permits.

## 17 · Warehouse / pick and pack station

*Operations platform / UI reference*

Scanner-friendly screens minimize typing and prevent wrong SKU, wrong quantity and wrong order errors.

Screen: **Pack station**, "Batch EX-0042 / workstation PACK-01". Tabs: Receiving · Pick tasks · Pack station · Locations.

Order panel: "Order #1048", "In progress"; input "Scan order or item" showing "TSHIRT-BLK-M".

| Item | Expected | Scanned |
| --- | --- | --- |
| TSHIRT-BLK-M | 1 | 1 |

Message: "Item verified. Ready to weigh package." Action: "Confirm pack".

Package panel: Preset "Poly mailer"; Weight (lb) 0, Weight (oz) 12; Printer: Zebra 4 x 6; Scale: Manual / USB bridge. Actions: "Get quote / label", "Reprint existing label".

Pick: scan bin, scan item, confirm quantity; shortage goes to exceptions. Pack: verify contents, select packaging, weigh, create label, match tracking to order. Reprint never buys a new label.

## 18 · Dispatch, returns and physical reconciliation

*Operations platform / Warehouse module*

Complete the physical workflow, not just the label purchase. Keep returns linked to original shipments.

- **Dispatch & manifests:** Stage by carrier. Scan package/tracking into dispatch batch, compare expected vs scanned, generate manifest/SCAN form if supported. Confirm handoff, issue stock, post channel fulfillment; track carrier acceptance separately.
- **Returns / RMA:** Create RMA linked to order and quantities; optional return label; receive into quarantine; inspect with reason and photos; disposition restock, refurbish, scrap or return to vendor. Track credit and fees separately.
- **Exceptions:** Lost or damaged package, wrong pick, count variance, late shipment, failed label or sync. Assign owner, reason, SLA and resolution. Record replacement shipment without overwriting original.

| Workflow | Required scans / evidence | Result |
| --- | --- | --- |
| Pick | Location + SKU + qty + task | Picked inventory transferred to staging |
| Pack | Order + each SKU + package | Verified contents and measured dimensions |
| Dispatch | Tracking + dispatch batch + confirmation | Shipped status and one inventory issue |
| Return | RMA + SKU + qty + inspection | Quarantine then approved disposition |

> **Added:** the owner's Shipped rule of 29 Nov 2026 changes part of this slide; see the note on slide 08.

## 19 · Zone × weight shipping markup engine

*Operations platform / Pricing*

The 3PL controls the selling price of each label; the carrier cost is visible only to authorized staff.

1. **Rate request:** Origin + destination + parcel
2. **Carrier quote:** Cost / service / delivery
3. **Resolve zone:** Carrier/service zone
4. **Weight band:** Billing weight basis
5. **Match rule:** Client contract version
6. **Client quote:** Price + disclosed fees

**Rule structure**

- **Dimensions:** Client or default plan; carrier, service, origin warehouse (optional), zone set, weight interval, effective date and markup method.
- **Markup methods:** Flat \$, percent of carrier cost, hybrid (\$ + %), minimum markup, or fixed selling rate (optional). Use integer cents / decimal arithmetic; reject selling below cost unless approved.
- **Weight and zone:** Use carrier-reported billable weight/zone when available; otherwise use verified carrier/service rules. Record actual weight, dimensional weight, rounded billable weight and zone source.

**Rule resolution**

- **Priority:** Most specific client + carrier/service + origin rule; then client wildcard; then default plan. Explicit priority for same-level matches; reject ambiguous overlap at publish.
- **Missing zone or weight:** Never assume a zone or silently apply zero markup. Use explicit approved fallback rule, or block quote and show a resolution task.
- **Versioning:** Draft → validate → publish effective date. Freeze rule version, quote inputs, base cost and selling price at purchase; do not retroactively rewrite charges.

## 20 · Billing / Shipping Markup

*Operations platform / UI reference*

Edit a matrix rather than dozens of disconnected rules. All numbers below are example contract markups, not carrier rates.

Screen: **Shipping markup**, "Client: North Apparel / rate plan v3 draft". Tabs: Wallet · Transactions · Invoices · Shipping Markup (shown). Fields: Carrier / service "USPS Ground Advantage", Markup method "Flat \$ per label", Origin "Main warehouse". Action: "Publish version".

| Billable weight | Z1-2 | Z3-4 | Z5-6 | Z7-8 | Other |
| --- | --- | --- | --- | --- | --- |
| 0–0.5 lb | \$0.45 | \$0.55 | \$0.70 | \$0.90 | Review |
| >0.5–1 lb | \$0.60 | \$0.75 | \$0.95 | \$1.20 | Review |
| >1–2 lb | \$0.75 | \$0.95 | \$1.20 | \$1.55 | Review |
| >2–5 lb | \$1.00 | \$1.25 | \$1.60 | \$2.00 | Review |
| >5–10 lb | \$1.50 | \$1.80 | \$2.30 | \$2.90 | Review |

Footer: "No overlaps / 5 weight bands / unmatched zones require review". Action: "Test quote".

Admin can choose individual zones or zone groups, weight intervals with exact boundaries, \$ or % modes, clone plan, preview affected client prices and publish with audit history.

## 21 · Pricing calculation and worked examples

*Operations platform / Pricing*

The calculator must be deterministic, explainable and independent of the UI. Illustrative values only.

**Core calculation**

```
markup = max(min_markup, flat_cents + round(base_cost × percent))
client price = base cost + markup + disclosed shipping fees; taxes, if applicable, are separate.
```

| Example | Carrier cost | Rule | Markup | Client price |
| --- | --- | --- | --- | --- |
| Zone 3, 0.8 lb | \$5.10 | Flat \$0.75 | \$0.75 | \$5.85 |
| Zone 7, 1.6 lb | \$8.40 | Flat \$1.55 | \$1.55 | \$9.95 |
| Zone 5, 4 lb | \$10.00 | 12% + \$0.50 | \$1.70 | \$11.70 |
| Zone 8, 7 lb | \$16.20 | 10%, min \$2.00 | \$2.00 | \$18.20 |

**Quote contract**

- **Base cost definition:** Sum provider shipping cost and included carrier surcharges/insurance exactly once. Disclose optional client fees separately. Re-rate if package or service changes.

**Carrier reconciliation**

- **After purchase:** If carrier bills an extra \$1.00, record a separate adjustment linked to label. Pass through or absorb per contract; never silently recalculate original markup.

## 22 · Shipping rate shopping & purchase review

*Operations platform / UI reference*

Customer sees the marked-up price; authorized admin can toggle cost/margin. Quotes expire and are tied to package inputs.

Screen: **Review shipping quotes**, "Batch EX-0042 / sample order #1048". Steps: Package · Rates · Review.

Available services:

| Service | ETA | Price |
| --- | --- | --- |
| USPS Ground Adv. | 3–5 days | \$5.85 |
| UPS Ground | 2–4 days | \$7.20 |
| USPS Priority | 2–3 days | \$9.95 |

"Selected: lowest eligible rate". "Quote expires in 8 minutes (example)".

Batch review panel: 42 orders quoted; 40 eligible / 2 need review; Client label total: \$252.40; Available balance: \$500.00; After purchase: \$247.60. Action: "Buy 40 labels"; link "2 excluded — view errors".

Review totals per client before any spend. Confirm explicitly. Buy label at provider using stored rate ID or validated equivalent. Show partial failures and never charge unsuccessful purchases.

## 23 · Wallet, charges and provider funding

*Operations platform / Billing*

Use a client-specific prepaid balance first. Carrier account funding is separate from the client wallet.

1. **Add funds:** Stripe hosted payment
2. **Confirm:** Verified payment webhook
3. **Reserve:** Client quote amount
4. **Buy label:** Provider confirms
5. **Capture:** Post debit + cost
6. **Reconcile:** Refunds / adjustments

| Ledger entry | Example | Implementation rule |
| --- | --- | --- |
| Top-up credit | +\$500.00 | Credit only once after successful settled/confirmed payment policy. |
| Authorization hold | -\$252.40 available | Reserve atomically; not a posted debit. Expire/reconcile unknown jobs. |
| Label debit | -\$5.85 | One debit per successful label; release hold for failed rows. |
| Void refund | +\$5.85 | Credit approved refundable amount under contract; maintain pending state. |
| Carrier adjustment | -\$1.00 | Separate entry with provider event ID, reason and dispute status. |
| Service charge | -\$2.00 | Pick/pack, storage or receiving fee; link to operational event. |

**Financial separation:** Available balance = posted credits minus debits minus active holds. Internal provider funding and carrier invoices are reconciled independently; negative balances block new purchases per policy.

## 24 · Billing / client wallet & transactions

*Operations platform / UI reference*

A ShipStation-inspired funding experience with 3PL-specific service charges and invoice detail.

Screen: **Wallet**, "North Apparel / USD" (top bar "Warehouse: Main / North Apparel"). Tabs: Wallet (shown) · Transactions · Invoices · Shipping Markup.

| Available balance | Pending holds | Month-to-date charges |
| --- | --- | --- |
| \$247.60 | \$0.00 | \$1,420.30 |

Actions: "Add funds", "Auto-funding", "Payment methods", "Export statement".

| Date | Type | Reference | Amount | Status |
| --- | --- | --- | --- | --- |
| Nov 26 | Label charge | #1048 | -\$5.85 | Posted |
| Nov 26 | Pick & pack | #1048 | -\$2.00 | Posted |
| Nov 25 | Top-up | PAY-0081 | +\$500.00 | Posted |
| Nov 24 | Void refund | LBL-022 | +\$7.20 | Pending |

Client sees own wallet, client prices and invoice lines only. Finance can see carrier cost, markup, margin and reconciliation. Auto-funding is opt-in, capped, with payment-failure notices.

## 25 · 3PL service billing and client portal

*Operations platform / Billing*

Use event-based charges instead of manual spreadsheets. Keep postage and warehouse services distinct on statements.

| Fee | Billing unit / event | Example rule (illustrative) |
| --- | --- | --- |
| Receiving | Confirmed accepted units / cartons / pallets | \$0.25 per unit |
| Pick and pack | Per dispatched fulfillment, first + additional items | \$2.00 first item + \$0.35 additional |
| Packaging | Per consumed packaging SKU | \$0.50 mailer / \$1.20 carton |
| Storage | Daily snapshot of occupied bins or pallet positions | \$0.50 per occupied bin/day |
| Returns | Per completed inspection / disposition | \$3.00 per return + optional handling |
| Special work | Approved labor task or kitting event | \$25/hour, supervisor approval |

**Invoice workflow**

- **Charge generation:** Operational events create unique pending charge records; rate contract version and quantity are stored. Finance reviews, approves and posts; period close locks lines.
- **Prepaid vs postpaid:** Prepaid statement summarizes already-paid charges without collecting again. Postpaid (later) groups unpaid fees into invoice, due date and credit limit.

**Client self-service**

- **Portal essentials:** Orders, inventory, inbound ASN submission, tracking, returns, wallet/top-up, invoices, CSV exports and ticket/exception history.
- **Onboarding:** Create client + contract, invite users, connect stores, map SKUs, assign warehouse and return address, select carrier plan and fund wallet.

## 26 · Data model / core entities

*Operations platform / Engineering*

Use UUID primary keys, tenant-scoped foreign keys and immutable events. All sample names are implementation suggestions.

| Entity | Key fields |
| --- | --- |
| Client / Store | `client_id`, `store_id`, `channel`, `credentials_ref` |
| Order / OrderLine | `source_id`, `order_version`, `sku_id`, `qty`, `state` |
| Fulfillment / Task | `order_id`, `warehouse_id`, `line_qty`, `owner`, `state` |
| SKU / Location | `client_id`, barcode, dims, weight, bin code |
| Stock / Reservation | `sku_id`, `location_id`, `qty`, `fulfillment_line_id` |
| Package / Shipment / Label | `fulfillment_id`, dimensions, weight, tracking, `provider_id` |
| RateQuote / MarkupRule | zone, weight, base cents, sell cents, `rule_version` |
| Wallet / Ledger / Hold | `client_id`, `event_key`, cents, status, currency |
| ASN / RMA / Charge / Invoice | source references, lines, quantities, pricing snapshot |

**Relationships:** Client 1:N stores, SKUs, orders and wallets by currency; order 1:N fulfillments; fulfillment 1:N packages; package 1:N label attempts (one active label); SKU/location 1:N stock events.

## 27 · API surface and event contracts

*Operations platform / Engineering*

Build endpoints around business commands, not unrestricted status edits. Use server-side authorization for every operation.

| Endpoint (illustrative) | Purpose / key payload | Emitted event |
| --- | --- | --- |
| `POST /orders/import` | source, external ID, lines, address; idempotency key | `order.imported` |
| `POST /fulfillments/claim` | order IDs + expected versions or express group | `fulfillment.claimed` |
| `POST /inventory/receive` | ASN, SKU, qty, location, scan ID | `inventory.received` |
| `POST /tasks/{id}/scan` | location, barcode, qty, scan ID | `task.progressed` |
| `POST /quotes` | package, client, service options | `quote.created` |
| `POST /label-batches` | quote IDs, request key, approved total | `label.purchased / failed` |
| `POST /labels/{id}/void` | reason, version, request key | `label.void_requested / confirmed` |
| `POST /dispatches/confirm` | package IDs, batch ID, scan refs | `shipment.dispatched` |
| `POST /wallet/topups` | amount, currency; hosted session | `wallet.credited` (webhook) |
| `POST /markup-plans/{id}/publish` | validated draft, effective time | `pricing.published` |

## 28 · Reliability: label purchase transaction

*Operations platform / Engineering*

Carrier calls and database commits cannot be one atomic transaction. Use an idempotent saga and reconciliation worker.

1. **Claim:** Lock line + version
2. **Authorize:** Reserve wallet funds
3. **Submit:** Persist attempt, call API
4. **Confirm:** Store label + debit
5. **Print:** Existing label file
6. **Dispatch:** Stock issue + outbox

**Failure cases**

- **Unknown provider outcome:** On timeout, mark attempt UNKNOWN; keep funds held; query provider by stored external shipment/reference ID or reconcile manually. Do not blindly buy again.
- **Definite failure:** Record reason and release hold; retry only failed rows after new validation. Store idempotency key and unique active label constraint.
- **DB recovery:** Outbox events commit with state and debit. Retry event delivery; consumer dedupes. Reconcile provider label inventory against local attempts and costs.

**Financial controls**

- **Payment confirmation:** Stripe webhook signature verified; unique provider payment ID; handle asynchronous success/failure and chargebacks with compensating entries.
- **Concurrency:** Transactional row locks or serializable checks on wallet, stock and claim; ledger uniqueness by business event. Never trust prices or client IDs from UI.
- **Reconciliation:** Daily report: provider labels vs local label records, carrier debits vs expected costs, wallet ledger vs payment provider, unresolved voids and holds.

> **Added:** the owner's Shipped rule of 29 Nov 2026 changes part of this slide; see the note on slide 08.

## 29 · Technology stack, security and integration choices

*Operations platform / Engineering*

Recommended stack for an initial team; choose equivalent tools if your developers already have a preferred platform.

- **Application:** React / Next.js + TypeScript, responsive UI, reusable table and drawer components. Backend: NestJS or equivalent modular API; PostgreSQL; Redis-backed jobs; object storage for labels.
- **Integrations:** Shopify GraphQL Admin fulfillment-order flow and webhooks; approved multi-carrier API (e.g., ShipStation API, formerly ShipEngine); Stripe Checkout/PaymentIntents for funding; provider adapters.
- **Operations:** Managed cloud deployment, dev/staging/prod, automated migrations, CI tests, encrypted backups, monitoring and structured logs. Printer: PDF 4x6 + optional signed local print bridge.

**Security and data isolation**

- **Identity & roles:** Admin, finance, supervisor, operator, client admin, client viewer. Enforce tenant/warehouse scopes on every query and object. MFA for privileged roles; least privilege credentials.
- **Protect sensitive data:** Encrypt secrets and PII; keep API keys server-side; signed expiring label URLs; redact logs. Retention/deletion policy and audit access. Stripe-hosted UI avoids collecting card data.

**Pre-launch integration gates**

- **Carrier contract:** Confirm resale/markup permissions, account funding, void rules, rates, zone and billable-weight availability. Validate dimensional rules per service; use supported sources only.
- **Payment/legal review:** Confirm payment processor approval for prepaid service credits, auto-funding, chargebacks, sales tax and contract disclosures. No cash transfer or withdrawal assumed.

## 30 · Implementation roadmap and dependencies

*Operations platform / Delivery plan*

Build in vertical slices so each milestone produces something warehouse staff can test. Estimates depend on team and integrations.

| Phase | Build deliverables | Exit criteria |
| --- | --- | --- |
| 0 / Foundation | Confirm carrier contract, Stripe model, UX, tenancy, schema, permissions, environments | Sandbox accounts and decisions approved |
| 1 / OMS core | Manual/CSV, Shopify connector, canonical orders, statuses, filters, edits, reservations | No duplicate imports; orders move to Ready |
| 2 / Shipping MVP | Package presets, rate adapter, markup, wallet, regular fulfillment, label printing and void | One real test shipment; correct debit/refund |
| 3 / Warehouse | Receiving, bins, stock ledger, pick/pack, dispatch, returns, stock sync | Inventory matches physical count |
| 4 / Express + billing | SKU grouping, batch progress, partial retries, fee events, statements, portal | 100-order sandbox batch; reconcile costs |
| 5 / Hardening | Security, alerts, carrier adjustment handling, reconciliation, support SOPs, pilot | Acceptance tests pass; one pilot client signed off |
| 6 / Expansion | Additional channels, postpaid, multiple warehouses, EDI and advanced rules | Add one integration at a time |

**Build order recommendation:** Use a shipping-only pilot first if necessary, then enable inventory-controlled fulfillment. Do not enable live bulk label buying until wallet and unknown-outcome recovery are tested.

## 31 · Acceptance tests / release checklist

*Operations platform / Delivery plan*

Treat these as minimum sign-off criteria. Use a sandbox carrier, payment test mode and isolated test clients before production.

| Area | Test scenario | Expected outcome |
| --- | --- | --- |
| Import | Same webhook/CSV retried 5 times | One order; duplicate event recognized |
| Isolation | Client A requests Client B order, label or balance | Denied; no data leakage |
| Inventory | Two orders compete for last unit | One reservation; other awaits stock |
| Express | Same SKU but mixed quantities / client / warehouse | Separate groups; mixed items excluded |
| Pricing | Boundary 1 lb, new rate plan, unknown zone | Correct interval; quote version frozen; block/fallback |
| Wallet | Two simultaneous purchases exceed available balance | Only affordable charges authorized |
| Label retry | Provider succeeds but response times out | Unknown state; reconcile, no second label/debit |
| Batch | 40 successes, 2 failures; retry failed rows | 40 preserved, 2 retried, no duplicate charges |
| Void / return | Unused label void vs already dispatched package | Confirmed void reopens; dispatched order uses RMA |
| Dispatch | Same tracking scanned twice; channel sync fails | One stock issue; retry sync independently |
| Reconcile | Carrier later adjusts label cost; refund pending | Separate auditable entry; correct statement |

> **Added:** the owner's Shipped rule of 29 Nov 2026 changes the Void / return and Dispatch rows; see the note on slide 08.

## 32 · UI system, reporting and operational targets

*Operations platform / Delivery plan*

Define the reusable design system before adding pages. Use these as proposed pilot goals, not measured performance.

- **UI standards:** Neutral background, navy sidebar, teal primary action. 14–16 px body, 12–14 px grid, 44 px scan/mobile targets, readable contrast, visible focus. One primary action per screen.
- **Operator experience:** Persistent client/warehouse context, keyboard barcode input, saved filters, inline validation, empty and error states, progress + retry, accessible confirmations for money/destructive changes.
- **Reports:** Daily order volume by client, aging and SLA, shipped orders, pick accuracy, stock movement and counts, inbound variances, label spend vs price, margin, charge adjustments, invoices.

| Proposed target | How to measure |
| --- | --- |
| Order grid loads < 2 seconds p95 | Server-side pagination and indexed filters; pilot load test |
| No duplicate labels / charges | Reconciliation and repeated retry tests; zero unexplained discrepancies |
| 100-order batch with per-row progress | Async queue; report completion and failure reasons, no UI lockup |
| Inventory and money traceable | Every adjustment, charge and refund linked to event and user |

## 33 · Reference products and documentation

*Operations platform / References*

Verified public references, checked November 26, 2026. The wireframes, architecture and fee examples in this guide are original proposals.

| Reference | Used for |
| --- | --- |
| [ShipStation — Configure Shipping](https://help.shipstation.com/hc/en-us/articles/360026157591-Configure-Shipping) | Order-grid shipping configuration, presets and bulk rate review. |
| [ShipStation — Working with Batches](https://help.shipstation.com/hc/en-us/articles/4405148103579-Working-with-Batches) | Bulk update, batch processing, individual shipment changes. |
| [ShipStation — Add Funds to Balance](https://help.shipstation.com/hc/en-us/articles/360056910292-Add-Funds-to-Your-ShipStation-Balance) | Manual funding, low-balance auto-funding and daily limits. |
| [ShipStation — Carrier Adjustments](https://help.shipstation.com/hc/en-us/articles/29256492262683-ShipStation-Carrier-Adjustments) | Post-shipping billing corrections and balance adjustments. |
| [Veeqo — Compare Rates and Buy Labels](https://www.veeqo.com/shipping-rates-labels) | Rate-shopping and lowest eligible service selection reference. |
| [Shopify — Build for fulfillment services](https://shopify.dev/docs/apps/build/orders-fulfillment/fulfillment-service-apps/build-for-fulfillment-services) | Fulfillment-order workflow and connector event design. |
| [ShipStation API — Shipment rates / webhooks](https://www.shipengine.com/docs/rates/get-shipment-rates/) | Rate IDs and carrier quote integration; see also provider webhook docs. |
| [USPS PostalPro — Zone Charts](https://postalpro.usps.com/operations/zone-charts) | Origin-to-destination ZIP zone data; verify service-specific applicability. |
| [Stripe — Payments for existing customers](https://docs.stripe.com/payments/existing-customers?platform=web&ui=stripe-hosted) | Hosted checkout and payment event handling. |

**Before coding:** Confirm carrier/provider terms, actual contract rates, zone and weight data, payment model and your client billing policies. This is a proposed build specification, not an existing product or legal review.
