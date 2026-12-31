# Phase 3: Warehouse

Physical stock under control: locations, receive, put away, pick, pack, dispatch, return. The thread is one SKU received into a bin and shipped out through pick, pack and dispatch; later features thicken each station.

**Exit check:** count the pilot area with the warehouse supervisor and compare against the system. Ayaz leads; Alif watches how staff use the screens. · not yet passed

Back to [index](index.md).

### 37. Locations & bin labels · planned · needs a decision · Alif
Warehouse, zone, aisle, rack and bin, each with a unique barcode per warehouse and a type (receiving, sellable, packing, quarantine, damaged, staging); printable bin labels; SKUs assigned to locations per client.
**Done when:** staff can create locations and print bin labels, duplicate codes are rejected, and every SKU with stock has a known location.
- [ ] Design it (spec): `/architect locations & bin labels`

### 38. Receiving & putaway · planned · needs a decision · Ayaz · two key
Receive against an ASN or an approved manual receipt into receiving or quarantine, record discrepancies with photos, scan the destination bin to put away; stock is sellable only after putaway. Partial receipts supported.
**Done when:** a received ASN line posts one receipt movement and a putaway transfer that nets to zero, stock becomes available only after putaway, and a discrepancy is recorded with its photo.
- [ ] Design it (spec): `/architect receiving & putaway`

### 39. Stock movements & adjustments · planned · needs a decision · Ayaz · two key
The remaining movement types (bin transfers, pick to staging, void return to packing, cancel return to bin), adjustments with a reason code and supervisor approval, and the nightly check that balances equal the ledger sum.
**Done when:** every movement type in `ARCHITECTURE.md` section 7.1 posts correctly, an adjustment without a reason or permission is refused, and the nightly check alerts on any difference.
- [ ] Design it (spec): `/architect stock movements & adjustments`

### 40. Cycle counts · planned
Count a location or SKU, record expected vs counted, and post the variance only after approval.
**Done when:** a count records both numbers, an unapproved variance changes nothing, and an approved one posts one adjustment movement.
- [ ] Build it: `/develop cycle counts`

### 41. Pick tasks · planned · needs a decision · Alif
Pick tasks claimed by an operator: scan bin, scan item, confirm quantity; picked stock moves to staging; a shortage goes to the exception queue. Scanner first screen.
**Done when:** a wrong bin or item scan is rejected, a repeat scan counts once, picked stock lands in staging, and a shortage creates an exception.
- [ ] Design it (spec): `/architect pick tasks`

### 42. Pack station · planned · needs a decision · Alif
Scan the order and each SKU, choose packaging, weigh (manual entry at launch), buy or print the label, and match tracking to the order. Reprint never buys a new label.
**Done when:** a pack mismatch is caught before the label, the label buy runs through the saga, and a second print reuses the stored file.
- [ ] Design it (spec): `/architect pack station`

### 43. Dispatch: scan to verify · planned · needs a decision · Alif
The Dispatch screen: one dispatch per client, carrier and ship date; the Ready to dispatch list; a 48 px scanner input that counts a repeat once and rejects a package of another client, carrier or dispatch; scanned vs expected.
**Done when:** the same tracking scanned twice counts once, a wrong client or carrier package is rejected with a message, and the daily cut off decides the ship date; a channel dropdown (All channels or one store) filters the list, which groups packages by store with counts (row 69, ADR 0007).
- [ ] Design it (spec): `/architect dispatch scan to verify`

### 44. USPS SCAN forms · planned · needs a decision · Ayaz · two key
Create one PS Form 5630 from the scanned labels only, through the Calatonship vendor account that sold them, behind the adapter; store the form number and PDF; a label on an active form cannot be voided until the form is cancelled.
**Done when:** 30 scanned and 2 unscanned give a form with 30 and 2 waiting; voiding a label on the form is refused; a cancelled form frees its labels; a label sits on at most one active form.
- [ ] Design it (spec): `/architect usps scan forms`

### 45. Handoff & dispatch stage · planned
Mark handed off (or the first carrier acceptance scan) records `handed_off_at` on the dispatch and its packages, with no change to order status or stock; the Shipped tab shows each package's stage and can filter to Not handed off.
**Done when:** handoff changes no order status and no stock, the stage is derived (never stored on the order), and a handed off label can no longer be voided.
- [ ] Build it: `/develop handoff & dispatch stage`

### 46. Returns (RMA) · planned · needs a decision · two key
An RMA linked to the order, shipment and quantities; optional return label; receive into quarantine; inspect with reason and photos; disposition (restock, refurbish, scrap, return to vendor); credit and fees tracked separately.
**Done when:** an RMA never erases the original shipment, returned stock enters quarantine and moves only by disposition, and the order shows Return in progress.
- [ ] Design it (spec): `/architect returns`

### 47. Shopify inventory sync · planned · needs a decision · Ayaz
Push available to sell per mapped Shopify location using the client's safety stock; retry failures; show last successful sync.
**Done when:** a stock change updates Shopify within the agreed delay, a failure retries and appears in the exception queue, and quarantine or damaged stock is never pushed as available.
- [ ] Design it (spec): `/architect shopify inventory sync`

### 48. Overview dashboard · planned · needs a decision · Alif · Beta
Actionable queues, not charts: KPIs Ready to ship, Awaiting stock, Ready to dispatch, Exceptions; queues for Incoming ASNs, Awaiting carrier, Returns to inspect; a Needs attention list (invalid addresses, insufficient stock, low balance, failed sync).
**Done when:** every KPI links to its filtered queue, counts match those queues, and warehouse roles see no money figures.
- [ ] Design it (spec): `/architect overview dashboard`
