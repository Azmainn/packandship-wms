# Phase 4: SKU batches + billing

SKU batches from the Orders By SKU view, event based 3PL service billing, and the client portal. The thread is one SKU card claimed as a small batch and labeled; then batches grow to 100 orders, fees post, and clients see it all in their portal.

**Exit check:** Ayaz runs a 100 order sandbox batch, Alif checks the portal statement, and label, charge and ledger totals match with no unexplained difference. · not yet passed

Back to [index](index.md).

### 49. SKU group key & batch claim · planned · needs a decision · two key
The exact grouping key (`client_id + warehouse_id + item signature + package profile + required service/handling`), exclusions (holds, backorders, active batches, labeled lines, mixed SKU orders unless a kit signature matches), and claiming a `SKU_GROUP` batch in one transaction that freezes order IDs and checks versions.
**Done when:** same SKU but mixed quantities, clients or warehouses form separate groups; mixed items are excluded; an order can be in only one active batch; a changed order fails the claim with a clear list.
- [ ] Design it (spec): `/architect sku group key & batch claim`

### 50. Batch label buying with progress & retry · planned · needs a decision · Ayaz · two key
Asynchronous batch jobs with per row progress: revalidate each order before buying, quote every destination with the cheapest eligible service, persist each result on its own, retry only failed rows, cancel only unstarted work. Max 100 orders (configurable).
**Done when:** 40 successes and 2 failures keep the 40, retry the 2 with no duplicate charge, the UI never locks during a 100 order batch, and a batch total above the balance places no hold.
- [ ] Design it (spec): `/architect batch label buying`

### 51. Aggregate pick list for SKU batches · planned · needs a decision · Alif
One aggregate pick list per batch; scan SKU and quantity; assign each package to exactly one order; one label per shipment.
**Done when:** the pick list totals match the batch, every package maps to one order, and a 42 order batch never becomes one parcel.
- [ ] Design it (spec): `/architect aggregate pick list`

### 52. Service fee events & charges · planned · needs a decision · Ayaz · two key
Operational events (receiving, pick and pack, packaging, storage snapshot, returns, special work) create unique pending charges with the contract version and quantity; finance approves and posts; period close locks lines; posted charges debit the prepaid wallet.
**Done when:** each event creates at most one charge, pending charges move only through approval, a closed period cannot change, and postage and service fees stay separate.
- [ ] Design it (spec): `/architect service fee events & charges`

### 53. Client statements · planned · needs a decision · Alif
Prepaid statements per period summarizing postage and service charges already paid, with carrier adjustments as their own lines.
**Done when:** statement totals equal the wallet ledger for the period, postage and services are separate, and a client sees only its own statement.
- [ ] Design it (spec): `/architect client statements`

### 54. Client portal: orders & tracking · planned · needs a decision · Alif · two key
The client side of the app: its orders, tracking and visible notes; add a note or request a cancellation; client prices only.
**Done when:** a client user sees only its own orders and prices, never carrier cost or margin; a cancellation request reaches staff as a note; client A requesting client B's order is denied.
- [ ] Design it (spec): `/architect client portal orders & tracking`

### 55. Client portal: inventory, ASNs & returns · planned · Alif
Clients view their stock, submit inbound ASNs and follow returns, building on the portal pattern from feature 54.
**Done when:** stock shown equals available for that client, a submitted ASN appears in receiving, and returns show their disposition.
- [ ] Build it: `/develop client portal inventory, asns & returns`

### 56. Client portal: wallet, statements & exports · planned · Alif
Clients see their wallet, top up through Stripe hosted checkout, set opt in capped auto funding, read statements and export CSVs.
**Done when:** a client tops up and sees the credit once, auto funding respects its cap and reports failures, and exports contain only that client's data.
- [ ] Build it: `/develop client portal wallet, statements & exports`

### 57. Reports · planned · needs a decision · Beta
Daily volume by client, aging and SLA, shipped orders, pick accuracy, stock movements and counts, inbound variances; label spend vs price and margin for admin and finance only.
**Done when:** each report filters by client and date, money and margin reports are hidden from warehouse and client roles, and figures reconcile with the ledgers.
- [ ] Design it (spec): `/architect reports`
