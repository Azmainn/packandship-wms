# 0001: Dispatch, prepaid only, By SKU view, zone/weight markup, order notes, design direction

- Status: accepted by the owner (Azman), 15 Dec 2026, except where marked "to confirm"
- Amended 15 Dec 2026: markup cells hold percent + dollars (item 5)
- Spec draft with the interview questions: "Order dispatch and SCAN forms: spec draft v0.1" (Claude Doc in the project)
- Clickable reference: `prototypes/oms-app/index.html` in the project files

## Context

Orders are tracked today in a Google Sheet per client. Labels are bought in Pirate Ship and Veeqo. Batches and USPS SCAN forms go through Top Gun Cargo's WMS, which uses Calatonship. The owner wants all of this inside our app. Some decisions differ from the blueprint (v1.0, Nov 2026); this ADR records them so `ARCHITECTURE.md` v3 can follow them.

## Decisions

1. **Dispatch is a core screen.** Ready to dispatch → scan each package → USPS SCAN form (PS Form 5630) from the scanned labels → Mark handed off. One dispatch per client, carrier and ship date.
2. **Shipped means handed off.** A bought label is `LABEL_CREATED`, shown as "Ready to dispatch". `SHIPPED` is set at handoff or the first carrier acceptance scan. (To confirm: `docs/phases.md` still says label = Shipped.)
3. **Prepaid only.** Every client is prepaid. No `AWAITING_PAYMENT` state and no postpaid invoicing. A short wallet blocks the purchase and the order stays Ready to ship. Each client has its own Stripe customer profile for top-ups.
4. **No Express tab.** SKU batches start from a By SKU view of the Orders queue. The grouping key, single-transaction claim and 100-order limit are unchanged; the batch type is renamed `SKU_GROUP`.
5. **Markup by zone and weight** per carrier service, edited as a grid, replacing one percent per carrier. Each cell holds both a percent and a dollar amount (decided 15 Dec 2026).
6. **Order notes**: typed, append-only, optionally visible to the client; holds and cancels require one.
7. **Product photos** from Shopify on orders, SKU cards and Dispatch.
8. **Time filters** on Orders: since 12 AM, week, month, quarter, lifetime; and a Sync orders button.
9. **Design direction:** the clean invoice reference (light default, monochrome, pill shapes, thin lines) with one accent `#1F5EFF` used sparingly, including a soft glow on the active sidebar item; no gradients or decorative glows; progressive disclosure, five default order columns.

## Open

- USPS label source: Calatonship direct (needs our own vendor token) or Shippo. A SCAN form can only include labels from the same provider account.
- Daily cut-off time; whether USPS takes one form per client at each pickup.

## Consequences

- `ShippingProvider` gains SCAN form create/fetch.
- New tables: `order_notes`, `dispatch_scans`, `scan_forms`, `scan_form_labels`; `dispatches` reshaped.
- `docs/phases.md` still names the Express tab and the old Shipped rule; update it once item 2 is confirmed.
