# 0027. By SKU view of the Orders queue (groups only)

**Date**: 2026-12-27
**Status**: Accepted (Ayaz, 27 Dec 2026)
**Changed on 29 Dec 2026**: edits G1 to G4 of the wave 6 plan (`docs/reviews/2026-12-29-wave-6-plan.md`): who adds the removed line filter, where the route is declared, the card's link without a client, and how the list shows "only this product".

## Summary

The Ready to ship tab gets a second way to look at its orders: By SKU. It shows one card per product with its photo, how many orders hold only that product, how many units, and how many of those orders are for one unit and for two or more. A click on a card opens the list with exactly those orders. This phase only lists; batches start from these cards in Phase 4. For building, it means one read route, one extra list filter and one view on the Orders page. No table changes.

**Owner basis (ADR 0001 item 4; Ayaz, 27 Dec 2026, ADR 0006)**: there is no Express tab; SKU groups start from a By SKU view of the Orders queue. The cards show Ready to ship orders only, one per client and product, counting orders that hold that one product only, split into "1 unit" and "2 or more"; orders with several products are counted in one line below.

Scope row: 25 in `docs/scope/oms-core.md`. Build approach: Tracer Bullet. Tier: GA. One PR, judged by its paths (no two key path is planned). No migration.

## Context

Many orders of a small shop are the same single product. Seeing them grouped is the first step toward packing them in one go. Spec 0020 built the queue with its tabs, filters and URL state, and left a place for a `view` parameter. The index on `order_lines (sku_id)` exists since migration 0014.

The scope row asks that counts match the list and that an order with several different products is never counted in a single product's card. The list's own Product filter finds every order that contains a product, mixed ones too, so the two numbers would differ without one more filter.

## Requirements

**User stories**:

- As a supervisor, I want to see which products have many simple orders waiting, so that I can plan the packing.
- As staff, I want to open the orders behind a card, so that I can check them before anything is batched.

**Acceptance criteria**:

- **AC-1 (the route)**: `GET /api/v1/orders/by-sku` answers, for the caller's scope and the filters `clientId`, `storeId` and `range` (as in spec 0020), one group per client and product over orders in `READY_TO_SHIP` whose lines all carry that one product: `sku` (`id`, `sku`, `name`, `imageUrl`), `client` (`id`, `code`, `name`), `orders`, `units`, `singleUnitOrders` (orders whose units of the product add up to 1) and `multiUnitOrders` (2 or more). `singleUnitOrders` plus `multiUnitOrders` equals `orders`.
- **AC-2 (mixed orders)**: The answer also holds `mixedOrders`: how many Ready to ship orders under the same filters have two or more different products. No such order is counted in any group. The groups' `orders` plus `mixedOrders` equals the Ready to ship count under the same filters; a test proves it.
- **AC-3 (order and size)**: Groups come with the most orders first, then by SKU code, then by id. The route returns 50 groups, or up to 500 with `limit`, and says `truncated: true` when there are more.
- **AC-4 (the list filter)**: `GET /api/v1/orders` and `POST /api/v1/orders/search` gain `onlySku` (true or left out), allowed only together with `skuId`, else `422`. With it the list holds only orders whose lines all carry that product. The URL key is `only`, handled by `queueStateOf` and `queueHref`. With `only=1` the product filter shows as set with "only this product"; clearing the product clears `only`. A saved view keeps `only` as `onlySku` (spec 0020 AC-18; wave 6 Q3, Ayaz, 30 Dec 2026, #169).
- **AC-5 (counts match)**: For every group, paging through `tab=ready`, that `skuId`, `onlySku=true` and the same filters returns exactly `orders` rows. A test checks it on mixed data with two clients.
- **AC-6 (the view)**: Ready to ship shows a switch "List" and "By SKU". The choice lives in the URL as `view=by_sku`, through `queueStateOf` and `queueHref`; on another tab it is ignored. The Store and time filters apply to the cards; Search and More filters are hidden in this view.
- **AC-7 (the card)**: A card shows the photo (`ProductPhoto`, the neutral tile when there is none), the product's name and code, the client's name when the caller sees more than one client, "N orders", "N units", and the split "1 unit: N" and "2 or more: N". Below the cards one line reads "N orders with several products are in the list" and links to the list. Cards are not selectable and start nothing.
- **AC-8 (the click)**: A card links to the list view with `tab=ready`, its product (`sku`), `only=1` and the current store and time filters (`store`, `range`). The link carries no client and leaves the client pick alone: the pick is a cookie (spec 0020 AC-10), and the product already pins the client.
- **AC-9 (states)**: An empty result reads "No single product orders are ready to ship". "Show more" loads up to 500 when the answer was cut off. The view refreshes with the lists (it lives under `orderKeys.lists`).
- **AC-10 (roles and isolation)**: The route needs `orders.read`. A client user sees only their own clients' groups; a client outside the scope gives an empty answer; no group ever adds up orders of two clients. The view passes the axe check in both themes at 1280 and 390 px.

## Options considered

### Option 1: A grouped read on the live tables

One query groups Ready to ship orders by their single product each time the view is opened.

**Pros**:

- Always exact; nothing to keep in step; no table.

**Cons**:

- The query reads every Ready to ship line under the filters, which grows with the queue.

### Option 2: A stored item signature per order

Each order stores a short text of its products and quantities, kept current on every line change, and the view groups by it.

**Pros**:

- Fast at any size, and it is the grouping key Phase 4 needs.

**Cons**:

- A column, a migration and a writer in every place that changes lines, before any batch exists to use it.

## Decision

**Chosen option**: Option 1: a grouped read on the live tables.

**Implementation skills**: `nestjs` · `nestjs-feature` · `supabase-postgres-best-practices` · `tanstack-query` · `shadcn` (`.agents/skills/`)

**Calls made by the spec writer** (the owner may overrule):

- Up to 500 cards with "Show more" (runner up: Previous and Next), because the counts move while a person pages.
- Search and More filters are hidden in this view (runner up: a product search over the cards).
- The split is "1 unit" against "2 or more" (runner up: one row per exact quantity, as the blueprint's old Express screen had). Phase 4 groups by exact quantity when it builds batches.
- Kits (a fixed set of products packed as one) are not recognised; they wait for Phase 4.

## Rationale

The Ready to ship queue of one warehouse is at most a few thousand orders, and the lines are indexed by product, so a live grouped read is cheap and can't drift from the list. The stored signature is the right tool for claiming batches and belongs to Phase 4, which can add it without changing this view's answer.

The extra list filter is what makes the scope row's "counts match the list view" true and testable.

## Feature design

**Data model sketch**: no change. Read: `orders` (`status`, `client_id`, `store_id`, `placed_at`), `order_lines` (`sku_id`, `quantity`), `skus`, `clients`. Once spec 0028 adds `order_lines.removed_at`, a removed line is not counted: of this spec and spec 0028, the PR that merges second adds `removed_at IS NULL` to the By SKU query and to `onlySku`, with a test, and adds those files to the reader list of spec 0028 AC-4.

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/orders/by-sku` | GET | `clientId?`, `storeId?`, `range?`, `limit?` (1 to 500, default 50) | `groups`, `mixedOrders`, `truncated` | `orders.read` | `422 VALIDATION_FAILED` |
| `/api/v1/orders`, `/api/v1/orders/search` | (exist) | adds `onlySku` | unchanged | `orders.read` | `422` without `skuId` |

`GET /orders/by-sku` is declared in `OrdersController`, before the `:id` controllers, because it would otherwise match `GET /orders/:id`; a test shows it.

**Value sourcing**:

| Action | Value | Source |
| --- | --- | --- |
| group | which orders | `status = 'READY_TO_SHIP'`, and the order's lines have exactly one distinct `sku_id` |
| group | `units` | the sum of `quantity` over those orders' lines |
| group | single or multi | per order, the sum of its lines' `quantity`: 1, or 2 and more |
| group | photo, name, code | `skus.image_url`, `name`, `sku` |
| filters | `range` | the same function as spec 0020 AC-7 |
| card | client name shown | when `/me` lists more than one client and the sidebar pick is "All clients" |

**Key invariants**:

- A group never crosses clients.
- An order is in exactly one group or in `mixedOrders`.
- The view reads only; it claims and changes nothing.

**Security model**: `orders.read`, inside the caller's clients by row level security. The answer holds no customer detail and no price.

**Critical test scenarios**:

- Two clients with the same SKU code get two cards, verifies **AC-1**, **AC-10**.
- An order with two lines of the same product counts once, with its units added; an order with two products counts only in `mixedOrders`, verifies **AC-1**, **AC-2**.
- For each card the filtered list returns the same number of orders, verifies **AC-5**.
- An order on hold or in New is in no card, verifies **AC-1**.
- `onlySku` without `skuId` is `422`; `view=by_sku` on another tab is ignored, verifies **AC-4**, **AC-6**.

## Build plan

1. The grouped query and the route with its schema in `packages/shared`, satisfies **AC-1** to **AC-3**, **AC-10**.
2. The `onlySku` filter on the list and the search, and the URL keys, satisfies **AC-4**, **AC-5**.
3. The view switch, the cards, the line for mixed orders and the browser tests, satisfies **AC-6** to **AC-9**.

## Consequences

**Positive**:

- Staff see at a glance what can be packed in runs, and Phase 4 gets its starting screen.

**Negative / tradeoffs**:

- Orders for two units and for ten units of a product share one number until Phase 4.
- With far more than a few thousand Ready to ship orders the read slows down; Option 2 is the fix.

**Neutral**:

- Photos appear once spec 0022 has matched products; until then the neutral tile shows.

## Follow-up

- [ ] Spec 0020: add `onlySku` to AC-6, AC-10 and AC-12, and `view` to AC-10.
- [ ] Removed lines (spec 0028): whichever of the two PRs merges second leaves them out of this query and of `onlySku`, with a test.
- [x] A view saved from a card's list keeps "only": `onlySku` joins `orderViewParamsSchema` (Q3 of the wave 6 plan; Ayaz, 30 Dec 2026, #169).
- [ ] Phase 4: the stored item signature, kits, and selecting a card to claim a batch.
