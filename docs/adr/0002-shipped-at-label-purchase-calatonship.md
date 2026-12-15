# 0002: Shipped at label purchase; Calatonship as the shipping provider

- Status: accepted by the owner (Azman), 15 Dec 2026
- Supersedes: ADR 0001 item 2 ("Shipped means handed off") and its open question on the USPS label source

## Context

ADR 0001 proposed setting `SHIPPED` only at dispatch handoff. `docs/phases.md` already held the owner's rule of 29 Nov 2026 that buying a label marks the order Shipped. Asked again on 15 Dec 2026, the owner confirmed the 29 Nov rule: that is how the warehouse counts it today (labels and SCAN forms through Top Gun Cargo's WMS, which uses Calatonship). The owner also decided not to use Shippo for now.

## Decisions

1. **Buying a label sets the order to `SHIPPED`.** One transaction stores the label, posts the wallet debit, releases the hold, issues the stock (one issue event per shipment) and writes the outbox event that posts the channel fulfillment with tracking. There is no `LABEL_CREATED` order status.
2. **Dispatch is tracked per package, not as an order status.** Stages: Awaiting scan → Scanned → On SCAN form → Handed off, derived from `dispatch_scans`, `scan_form_labels` and `dispatches`. The UI calls shipped packages not yet handed off "Ready to dispatch" (Dispatch screen, an Overview KPI, and a filter on the Shipped tab). Handoff records the time; it changes no order status or stock.
3. **Void before handoff reverses everything once.** Allowed while the label is on no active SCAN form and has no carrier acceptance scan. The order returns to `READY_TO_SHIP`, the stock comes back, the wallet gets a refund entry, and the channel fulfillment is cancelled or updated with new tracking. After handoff, only an RMA.
4. **Calatonship is the shipping provider** for rates, labels, voids, tracking and SCAN forms, behind the `ShippingProvider` adapter, on our own Calatonship vendor account. Shippo is not used for now; the adapter interface stays provider-neutral.

## Open

- Our own Calatonship vendor account: vendor token and API domain (from their business manager), sandbox access, rate card, and written permission to resell labels with markup.
- Daily cut-off time; whether USPS takes one form per client at each pickup.

## Consequences

- Orders tabs: Ready to ship, On hold, Shipped, All orders. Each Shipped row shows its dispatch stage.
- The store is told "fulfilled" at purchase, before the package leaves the building, so a void must cancel or update that fulfillment.
- Stock leaves on-hand at purchase; a void returns it exactly once.
- Phase 2 (Shipping MVP) builds against the Calatonship API; Phase 3 adds the dispatch scan, SCAN form and handoff.
