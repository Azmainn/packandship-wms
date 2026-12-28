# 0023. Holds, cancellations and the exception queue

**Date**: 2026-12-27
**Status**: Accepted (Ayaz, 27 Dec 2026)

## Summary

This spec gives staff the buttons to put an order on hold, release it and cancel it, and gives client admins a way to ask for a cancellation that staff then confirm or decline. The On hold tab becomes the exception queue: it shows the reason, who placed the hold and how long ago, with an "Overdue" mark after 24 hours. The rules themselves already exist in the order code (spec 0013); this spec adds the routes, the permissions and the screens. No table changes.

**Owner basis (Ayaz, 25 and 27 Dec 2026, ADR 0006)**: clients request a cancellation, they don't cancel (item 2); the seven hold reasons, "Other" needs a note (item 3); a cancel needs a written reason; operators, supervisors and admins may hold, and only supervisors and admins release, cancel and answer a request; the On hold tab is the queue, "Overdue" after 24 hours; problems that are not an order show under "Needs attention" on Overview (built in spec 0026).

Scope row: 20 in `docs/scope/oms-core.md`. Build approach: Tracer Bullet. Tier: GA. Two PRs; the first is two key (`packages/domain/src/policy/`, `packages/db/`). No migration.

## Context

`applyOrderCommand` can hold, release and cancel since spec 0013, and writes the note of each hold and cancel since spec 0018, but no route calls it. So today an order can't be stopped or cancelled through the app, the On hold tab stays empty, a mistyped manual order stays forever, and a client that must be archived can't get rid of its open orders (spec 0015).

Three things were left to this feature by those specs: the permission change for client admins, what happens to an earlier hold when a cancellation request is declined, and how bulk actions enter the list. The release of stock on a cancel is built by spec 0021 and only needs the route to become visible.

## Requirements

**User stories**:

- As an operator, I want to stop an order the moment I see a problem, so that nobody ships it.
- As a supervisor, I want to release or cancel an order with a recorded reason, so that every stop has an end and a trace.
- As a client admin, I want to ask for a cancellation in my own words, so that I don't have to phone the warehouse.
- As a supervisor, I want to see which holds are old, so that none is forgotten.

**Acceptance criteria**:

- **AC-1 (permissions)**: The permission table holds `orders.hold` (admin, supervisor, operator), `orders.release` (admin, supervisor), `orders.cancel` (admin, supervisor) and `orders.request_cancel` (client admin). Client admin leaves `orders.hold`. The snapshot test changes on purpose.
- **AC-2 (hold)**: A hold takes a reason from `HOLD_REASONS` except `cancellation_requested`, an optional note (required for `other`) and "Show to client" (off to start). It works from New, Awaiting stock and Ready to ship. The order moves to On hold with its `hold_reason` note in the same transaction. A held order keeps its reserved stock (spec 0021).
- **AC-3 (release)**: A release needs the version the person saw. The order goes where its checks send it (Ready to ship, Awaiting stock or New). It may carry an "OK to dispatch" note. An order with an open cancellation request is never released, alone or in bulk: `409 ORDER_CANCELLATION_PENDING`; staff confirm or decline it (Ayaz, 28 Dec 2026). On `ORDER_VERSION_CONFLICT` the screen reads the order again and asks the person.
- **AC-4 (cancel)**: A cancel needs a written reason (1 to 2,000 characters) and the version the person saw, and works from New, Awaiting stock, Ready to ship and On hold. It writes the `cancellation` note and emits `order.cancelled`, which releases the reservation exactly once (spec 0021 AC-11). Cancelled is final: no route reopens it.
- **AC-5 (request)**: A client admin asks for a cancellation of an order of their own client with a message (1 to 2,000 characters), from New, Awaiting stock, Ready to ship or On hold. The order goes On hold with reason `cancellation_requested` (over an earlier reason, spec 0013 AC-6) and a `cancellation_request` note that holds the client's words and that the client can read. A second request answers `409 ALREADY_REQUESTED`.
- **AC-6 (confirm)**: Confirming a request is a cancel of that order. When staff type no reason, the client's words are the reason.
- **AC-7 (decline)**: Declining needs a reason and the version the person saw. The client sees a note "Cancellation declined" with that reason. If the request replaced an earlier hold, that hold comes back with its reason, its time and the person who placed it, so "Overdue" does not start again (Ayaz, 28 Dec 2026); if not, the order is released. The dialog shows the earlier reason before the person decides, from `hold.replaced` of the order's detail, which only staff get.
- **AC-8 (a held order can't ship)**: An order On hold is never Ready to ship, is left out of the By SKU view, and a later label purchase refuses it. The first ("never Ready to ship") is tested now, in `packages/domain` or the API tests; the By SKU one is spec 0027's own test; the label one is an `it.todo` with its name, for Phase 2 (Ayaz, 28 Dec 2026).
- **AC-9 (the queue)**: The On hold tab shows per order the reason, who placed the hold (or "System"), how long ago, and "Overdue" when `held_at` is more than 24 hours old (`HOLD_OVERDUE_HOURS` in `packages/domain`). The list item carries who placed it as `hold.by` (Ayaz, 28 Dec 2026). The order of the tab stays as spec 0020 built it.
- **AC-10 (bulk)**: Selecting rows shows the bulk bar (spec 0020's `bulkActionsFor`): Hold on Ready to ship and All orders, Release on On hold, for up to 100 orders. Each order is its own transaction and its result is reported by itself ("47 held, 3 could not be held", with the reasons). A release sends each order's `expectedVersion`, read from the list item's `orderVersion`. A fault of ours on one order is `INTERNAL_ERROR`; after three in a row the rest are `NOT_TRIED`; the same request sent again finishes them. Rows with an open cancellation request may be selected on the On hold tab; the server's answer is shown (Ayaz, 28 Dec 2026). Cancel is one order at a time.
- **AC-11 (repeats)**: Every route takes an `idempotency-key`; the request key starts with the action's name. The same key sent again changes nothing and answers the order as it is now, as spec 0013 AC-11 says (Ayaz, 28 Dec 2026).
- **AC-12 (the drawer)**: The drawer's footer shows the actions the person may use for the order's status: Hold, Release, Cancel, and on a request "Confirm cancellation" and "Decline". An order with an open request shows only those two (Ayaz, 28 Dec 2026). The cancel dialog of a store order says "This does not cancel the order in the store". The warning of spec 0016 loses its last sentence.
- **AC-13 (roles and isolation)**: Each route answers `403` to a role without its action and `404` for an order outside the caller's scope. A client viewer can't request. Finance can do none of it.

## Options considered

### Option 1: Thin routes over the existing commands, the On hold tab as the queue

Five routes call `applyOrderCommand` with the note. The queue is the tab that exists.

**Pros**:

- No table, no migration, and one place still decides every status.
- The queue needs no new page.

**Cons**:

- Nobody is assigned to a hold; the only owner is the person who placed it.
- One time limit for every reason.

### Option 2: An exceptions page with assignment and a limit per reason

A new page lists holds with an assigned person and a time limit set per reason.

**Pros**:

- A real work queue for a bigger team.

**Cons**:

- A settings screen, a table and about one PR more, for a team of a few people.

## Decision

**Chosen option**: Option 1: thin routes over the existing commands, with the On hold tab as the queue (the owner's choice).

**Implementation skills**: `nestjs` · `nestjs-feature` · `nestjs-testing` · `shadcn` · `tanstack-query` (`.agents/skills/`)

**Calls made by the spec writer** (the owner may overrule):

- Declining brings an earlier hold back (runner up: always release). A problem that no check sees, such as a fraud check, may still be open.
- The earlier hold comes back as a release followed by a hold in one transaction, so no rule of spec 0013 changes; the history shows both steps.
- The client's words are the cancel reason on a confirm unless staff type another; a cancel reason is free text (runner up: a list).
- Bulk cancel is not offered (runner up: bulk cancel with one shared reason).
- The tab's order is not changed to the hold time, which would need an index and a migration.
- Cancelling a store order here does not cancel it in the store; Phase 1 has no write access.

## Rationale

The status rules, the notes and the stock release are built and tested; what is missing is only the way in. Thin routes keep it that way. A small team is served by seeing who placed a hold and how old it is, which the order row already stores (`held_by`, `held_at`).

Bringing the earlier hold back on a decline is the safe reading of spec 0013, which made this binding: the request took the place of a reason that may still be true.

## Feature design

**Data model sketch**: no change. Read: `orders.hold_reason`, `held_at`, `held_by`, `order_version`; `order_events`; `order_notes`.

**State transitions** (all through `applyOrderCommand`, spec 0013):

| Action | From | To |
| --- | --- | --- |
| hold | New, Awaiting stock, Ready to ship | On hold |
| request | New, Awaiting stock, Ready to ship, On hold (other reason) | On hold, reason `cancellation_requested` |
| release | On hold, not as `cancellation_requested` (Ayaz, 28 Dec 2026) | what the checks give |
| decline | On hold as `cancellation_requested` | On hold with the earlier reason, or what the checks give |
| cancel, confirm | New, Awaiting stock, Ready to ship, On hold | Cancelled |

**API surface** (all `POST` under `/api/v1/orders`, header `idempotency-key`; each answers the order as `orderDetailSchema`):

| Endpoint | Key inputs | Auth | Key errors |
| --- | --- | --- | --- |
| `/:id/hold` | `reason`, `note?`, `showToClient?`, `expectedVersion?` | `orders.hold` | `409 ILLEGAL_TRANSITION`; `422 NOTE_REQUIRED` |
| `/:id/release` | `expectedVersion`, `note?`, `showToClient?` | `orders.release` | `409 ORDER_VERSION_CONFLICT`, `ILLEGAL_TRANSITION`, `ORDER_CANCELLATION_PENDING` |
| `/:id/cancel` | `expectedVersion`, `reason?` (required unless a request is open), `showToClient?` | `orders.cancel` | `409`; `422 REASON_REQUIRED` |
| `/:id/cancellation-request` | `message` | `orders.request_cancel` | `409 ALREADY_REQUESTED`, `ILLEGAL_TRANSITION` |
| `/:id/cancellation-request/decline` | `expectedVersion`, `reason` (1 to 1,977 characters, `DECLINE_REASON_MAX`; Ayaz, 28 Dec 2026) | `orders.cancel` | `409 NO_OPEN_REQUEST`, `ORDER_VERSION_CONFLICT` |
| `/bulk/hold` | `orderIds` (1 to 100), `reason`, `note?`, `showToClient?` | `orders.hold` | per order: `ok` or a code |
| `/bulk/release` | `orders` (1 to 100 of `id`, `expectedVersion`) | `orders.release` | per order: `ok` or a code |

Every route also answers `401`, `403`, `404` and `422 VALIDATION_FAILED`.

The bulk controller is registered before the `:id` controllers in `apps/api/src/orders/orders.module.ts`, because `/bulk/hold` would otherwise match `/:id/hold`; a test shows the bulk path reaches the bulk handler.

**Value sourcing**:

| Action | Value | Source |
| --- | --- | --- |
| decline | the earlier hold | the newest `hold` event of the order before the request's event with no `release` between them; its `reason_code`, `occurred_at` and `actor_user_id`. When a decline put that hold back, the time and the person of the hold before it (Ayaz, 28 Dec 2026) |
| decline | the returning hold's note | fixed text "Hold put back after a declined cancellation request", type `hold_reason`, not shown to the client |
| decline | the client's note | written with `addOrderNote` in the same transaction: type `customer_issue`, shown to the client, body "Cancellation declined: " followed by the staff reason. Type `internal` can never be shown to a client (`resolveNoteVisibility`, `addOrderNote` and the check `order_notes_internal_is_hidden` refuse it), and a new type would need a migration (Ayaz, 28 Dec 2026, wave 4 plan Q1) |
| confirm | the reason | `reason` when sent, else the body of the open `cancellation_request` note |
| queue | who placed it | `orders.held_by` joined to the user's name; "System" when empty; a client sees the organization's name (spec 0018). On the list item it is `hold.by`, shaped like the detail's `orderActorSchema`: a client reads the organization, never a user id (Ayaz, 28 Dec 2026) |
| queue | Overdue | `held_at` against now and `HOLD_OVERDUE_HOURS` (24), in `packages/domain/src/orders/holds.ts`, exported from `browser.ts` (Ayaz, 28 Dec 2026) |
| bulk | the request key of each order | the action's name, the batch's `idempotency-key` and the order id |
| bulk release | each order's `expectedVersion` | the list item's `orderVersion` (Ayaz, 28 Dec 2026) |
| bulk | "Try the rest again" | the same body with the same `idempotency-key` (Ayaz, 28 Dec 2026) |

**Screen text of the refusals** (PR 2; Ayaz, 28 Dec 2026):

One order, `ORDER_CANCELLATION_PENDING`: "The client asked to cancel this order. Confirm or decline the request first."

Bulk, first line with the real counts: "47 released, 3 could not be released". Then one line per reason:

| Code | Line |
| --- | --- |
| `ORDER_CANCELLATION_PENDING` | "Cancellation requested: confirm or decline it in the order" |
| `ORDER_VERSION_CONFLICT` | "Changed since the list was loaded" |
| `ILLEGAL_TRANSITION` | "Its status does not allow it" |
| `NOT_FOUND` | "No longer available" |
| `INTERNAL_ERROR`, `ORDER_REQUEST_KEY_CONFLICT` | "Something went wrong on our side" |
| `NOT_TRIED` | "Not tried: we stopped after 3 errors in a row", with the button "Try the rest again" |

**Key invariants**:

- No route changes a status by itself; each calls `applyOrderCommand` with its note (rule 3, rule 4).
- Several orders are locked in id order; each bulk row is its own transaction.
- A release never clears a request (Ayaz, 28 Dec 2026): under the order's lock, after the repeat and the version, it is refused. `transition()` does not change; `releaseOrder` checks it.
- A retry sends the same note as the first try.

**Security model**: actions as in AC-1; client admins act only inside their own clients (row level security); "Show to client" decides what a client reads; a hold by an operator needs no supervisor. Audit rows are those of spec 0013 AC-20.

**Critical test scenarios**:

- Hold, release and cancel each write one event and the right note, verifies **AC-2**, **AC-3**, **AC-4**.
- A cancel of a Ready order frees its stock once, also when the event is delivered five times, verifies **AC-4**.
- A request over a "payment or fraud check" hold, then a decline: the fraud hold is back, verifies **AC-5**, **AC-7**.
- A release with an old version after a request arrived is refused, verifies **AC-3**.
- A bulk hold of 100 where 3 changed meanwhile reports 97 and 3, verifies **AC-10**.
- A client admin can't hold, an operator can't release, a client viewer can't request, another client's order is `404`, verifies **AC-1**, **AC-13**.

## Build plan

**PR 1 (two key)**:

1. The permission rows and their snapshot, satisfies **AC-1**.
2. The seven routes and the decline writer in `packages/db/src/orders/`, with integration tests, satisfies **AC-2** to **AC-7**, **AC-11**, **AC-13**.

**PR 2**:

3. The dialogs, the drawer footer and the client's request form, satisfies **AC-12**.
4. The bulk bar, the hold columns and the Overdue mark on the On hold tab, satisfies **AC-9**, **AC-10**. This task is not screens only (Ayaz, 28 Dec 2026):
   - The list item (`packages/shared/src/orders.ts`, `apps/api/src/orders/orders.service.ts`) gains `orderVersion` and `hold.by`. Today it holds `hold: { reason, heldAt }` only.
   - `HOLD_OVERDUE_HOURS = 24` in `packages/domain/src/orders/holds.ts`, exported from `browser.ts`.
   - A role test for `hold.by`: a client reads the organization's name.
5. Browser tests for the main paths and the tests of AC-8 as that criterion splits them, satisfies **AC-8**.

## Consequences

**Positive**:

- An order can be stopped, released and cancelled; a busy client can be archived.
- Clients ask in the app and see the answer.

**Negative / tradeoffs**:

- A declined request with an earlier hold shows two history lines (released, then held).
- No assignment and one time limit; a bigger team will want Option 2.
- A store order cancelled here stays open in Shopify until someone cancels it there.

**Neutral**:

- The On hold tab fills by itself; nothing in spec 0020 is rebuilt.

## Follow-up

- [ ] Spec 0005: the permission table gains three actions and client admin leaves `orders.hold`.
- [ ] Specs 0016 and 0019: remove the last sentence of the warning ("It can't be cancelled yet").
- [ ] Spec 0026: a cancel in the store uses the hold of AC-5 as the system.
- [ ] Phase 2: the label purchase refuses a held order (AC-8 names the test).
