# Project scope

A one-page summary of what we are building and what we are not. It is drawn from `ARCHITECTURE.md` (v3) and `CLAUDE.md`. If this page and those files disagree, they win. Update this page when they change.

## What it is
An OMS-first warehouse platform for a multi-client 3PL. One app takes in every client's orders, buys their shipping labels, tracks stock, and bills each client from a prepaid wallet.
- **Market:** US domestic parcels only.
- **Warehouses:** one at launch, "Pack and Ship". The data model supports more.
- **Clients:** many, each isolated with Postgres row-level security (RLS).

## Who owns what
| Module | Owns |
|---|---|
| OMS | Orders: capture, statuses, notes, the Orders queue |
| WMS | Physical stock: receiving, locations, pick, pack, dispatch, returns |
| Shipping | Packages, rates, markup, labels, voids, SCAN forms |
| Billing | Money: wallet, holds, debits, service fees, statements |

Modules talk only through commands and events (outbox). No module writes into another module's tables.

## In scope (MVP)
- **Orders:** Shopify, plus manual and CSV import. Duplicates are caught by a unique source ID.
- **Order flow:** NEW → READY_TO_SHIP → PROCESSING → SHIPPED → DELIVERED.
  - Exception states: ON_HOLD, AWAITING_STOCK, CANCELLED, PARTIALLY_SHIPPED, RETURN_IN_PROGRESS.
  - Buying a label sets SHIPPED (ADR 0002).
- **Order notes:** typed and append-only. Staff choose which notes the client sees.
- **Fulfillment:**
  - Regular: pick orders from the list, then a drawer walks through Orders, Package, Rates and Review.
  - SKU batches: from the Orders "By SKU" view, up to 100 orders per batch.
- **Shipping:** Calatonship behind the `ShippingProvider` adapter, for rate shopping, labels, voids and tracking.
- **Markup:** a grid per carrier service (zone × weight band). Each cell holds a percent and a dollar amount, and the plan's minimum markup still applies.
- **Stock:** an append-only ledger, with reservations kept separate from on-hand stock. Also covers receiving, locations, and pick/pack with scanning.
- **Dispatch:** scan every package, then record handoff. USPS only: before handoff, create a SCAN form from the scanned labels only. UPS and FedEx have no SCAN form.
- **Returns:** RMA, quarantine, then a disposition.
- **Billing:**
  - Prepaid wallet only, topped up through Stripe's hosted pages.
  - Service fees (receiving, pick/pack, storage, returns) are created as events and approved by finance.
- **Users:** six roles: admin, finance, supervisor, operator, client_admin, client_viewer. Only admin and finance see carrier cost, markup and margin.
- **Client portal:** orders, stock, ASNs, tracking, returns, wallet, invoices, CSV exports.

## Out of scope (do not build)
- Other channels: WooCommerce, Amazon, eBay, Walmart, Magento.
- Postpaid invoicing or credit terms.
- Multi-warehouse routing.
- EDI, B2B, POS.
- Lot, expiry and serial scanning.
- International customs.
- Carrier claims.
- Accounting integrations.
- Combine orders.
- An Express tab, or a LABEL_CREATED status.

Keep adapter interfaces ready for these, but don't build them.

**Next, after the MVP:** more channels, replenishment, cycle-count scheduling, automation rules, a client API.

## Rules that limit how it's built
- Stock and money are ledgers: insert rows and never overwrite. Money is in integer cents.
- Order status changes only through `transition()`, which writes an `order_events` row.
- Label purchase is an idempotent saga. On an unknown outcome, never buy again blindly.
- Every tenant table has RLS. Never trust tenant IDs, prices or client IDs sent from the UI.
- Live bulk label buying stays off until the wallet and unknown-outcome recovery are tested.

The full list is in `CLAUDE.md`, "Rules that must never be broken".

## Phases
We are in Phase 0.

| Phase | Delivers | Exit criteria |
|---|---|---|
| 0 Foundation | Decisions, CI, auth with MFA, RLS scaffold, audit log, hello-world on staging | Sandbox accounts and decisions approved; isolation test passes |
| 1 OMS core | Clients, stores, CSV and Shopify import, statuses, reservations | No duplicate imports; orders reach Ready to Ship |
| 2 Shipping MVP | Rates, markup, wallet, labels, voids | One real test shipment; correct debit and refund |
| 3 Warehouse | Stock ledger, receiving, pick/pack, dispatch with SCAN forms, returns | Inventory matches a physical count |
| 4 SKU batches and billing | By SKU view, partial retries, fees, statements, portal | 100-order sandbox batch; costs reconcile |
| 5 Hardening | Security review, reconciliation, pilot | Acceptance tests pass; one pilot client signs off |

## Open decisions that block the scope
These are from `ARCHITECTURE.md` §18. Record each answer as an ADR.
1. **Calatonship vendor account:** token, API domain, sandbox, rate card, and written permission to resell labels with markup. Phase 0 exit and Phase 2 depend on it.
2. **Stripe:** funding model, auto-funding limits, chargebacks, sales tax, legal review.
3. **Shipping-only pilot:** whether to run one before stock control.
4. ~~**Queue**~~ decided 16 Dec 2026: pg-boss on Postgres, no Redis (ADR 0003).
5. ~~**Hosting and object storage**~~ decided 16 Dec 2026, revised 20 Dec 2026: Render paid web services for the API and web plus the smallest Render Postgres from the start (about $20 a month), free tiers for the rest until the first paying customer, then full Render paid; R2 for files (ADR 0003).
6. **Printers, label format, scale.**
7. ~~**Delivery status**~~ decided 16 Dec 2026: Calatonship tracking webhooks plus a daily poll (ADR 0004).
8. **Tenancy:** single operator, or other operators from the start.
9. **Dispatch:** daily cut-off time, and whether USPS accepts one SCAN form per client per pickup.
