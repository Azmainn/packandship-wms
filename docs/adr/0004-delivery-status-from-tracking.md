# 0004: Delivery status from carrier tracking

- Status: accepted, owner decision of 16 Dec 2026
- Answers `ARCHITECTURE.md` section 18 item 7

## Decision

Orders move from `SHIPPED` to `DELIVERED` from **Calatonship tracking webhooks, with a daily poll as a safety net**.

1. **Webhooks first.** Calatonship pushes tracking events to `/api/webhooks/calatonship`. The API verifies the signature on the raw body, stores the raw event reference, dedupes by the provider's event id, returns fast, and the worker processes it (CLAUDE.md rule 11).
2. **Daily poll.** A scheduled job asks Calatonship's tracking API once a day for every package that is shipped and not yet delivered, and catches any event a webhook missed. Packages with no tracking update for several days go on the Needs attention list.
3. **Status change.** A carrier "delivered" event moves the order to `DELIVERED` through the domain `transition()` only (rule 3). A multi-package order is `DELIVERED` when every active package is delivered.
4. **Exceptions never change status on their own.** A failed delivery, address problem, or return-to-sender flags the order on Needs attention and writes an `order_notes` row. A return becomes `RETURN_IN_PROGRESS` only through an RMA.
5. **Handoff.** A carrier's first acceptance scan can also record `handed_off_at` on the package if the warehouse hasn't already (ARCHITECTURE.md section 10).

## To confirm before building (rule 14)

Read Calatonship's current docs with our vendor account: whether it offers tracking webhooks, how it signs them, and its event codes. If it has no webhooks, fall back to polling in-transit packages every 4 hours, which still costs $0.

## Consequences

- The shipping adapter's tracking methods (feature 26) must normalize carrier events into our own small set: `in_transit`, `out_for_delivery`, `delivered`, `exception`, `returned`.
- A new feature in Phase 2 consumes these events (see `docs/scope/shipping.md`).
