# 0022. Shopify connect, product matching and backfill, with the area rule

**Date**: 2026-12-27
**Status**: Accepted (Ayaz, 27 Dec 2026)

## Summary

This spec connects a client's Shopify store, matches the store's products to our products, and brings in the open orders of the last 60 days, each one once. It also adds one rule for every order source: an order whose delivery country differs from the warehouse's country is kept and shown as "Outside our area", and can never ship. For building, it means one adapter package for Shopify, one migration (0017), a connect flow with keys per store, a matching screen, a backfill job, and a small change to the order checks.

**Owner basis (Ayaz, 27 Dec 2026, ADR 0006 "Answers for the last seven features")**: a private app per client store, made by us; take every order of the store that is not fulfilled and has something to ship; the first import covers open orders of the last 60 days from a day the admin picks; paid means paid or partly refunded; orders outside the warehouse's country are shown in All orders with the mark "Outside our area" and never ship. The tables were confirmed.

Scope row: 23 in `docs/scope/oms-core.md`. Build approach: Tracer Bullet. Tier: GA. Two PRs, both two key. Migration 0017 (0015 belongs to spec 0024, 0016 to spec 0021).

**Going global** is a direction, not Phase 1 scope: no international shipping, customs, currencies or routing over several warehouses. This spec only keeps the door open by making the country a setting of the warehouse.

## Context

Spec 0015 can put a Shopify shop on record, but nothing connects it. Spec 0013 built `importOrder` for every source and left three things to this feature: what counts as paid on Shopify, how a US territory is read, and where the store's own note goes. Spec 0014 left the product photo to this feature.

Shopify gives an app 60 days of orders without extra approval, signs each store's calls with that app's own secret, and since 1 Dec 2026 hands new apps tokens that last one hour. A custom app can be installed on one store only (or on the stores of one Plus organization), so each client store has its own app and its own keys.

Today an address outside the United States is stored and waits in New as "Address incomplete", which is the wrong message. The owner wants such orders visible but never shipped, with the rule tied to the warehouse and not to Shopify.

## Requirements

**User stories**:

- As an admin, I want to connect a client's store with its app keys and one approval click, so that its orders arrive by themselves.
- As a supervisor, I want to see which store products have no product of ours yet and match them, so that orders can become Ready to ship.
- As an admin, I want to bring in the open orders from a day I pick, so that nothing placed before the connection is lost.
- As staff or a client, I want an order for another country to show as "Outside our area", so that nobody tries to ship it.

**Acceptance criteria**:

The area rule, for every source:

- **AC-1**: `warehouses.country` exists (two capital letters, required, default `US`). No route changes it in Phase 1.
- **AC-2**: `packages/domain/src/orders/area.ts` holds the pure rule `isInsideArea(shipToCountry, warehouseCountry)`: true when the two codes are equal. `READINESS_BLOCKERS` gains `outside_area` as its first value, label "Outside our area". `readiness()` takes the fact `insideArea`; when it is false the blockers start with `outside_area` and the target is `NEW`.
- **AC-3**: `normalizeShipTo` reads a US territory sent as the country (`PR`, `GU`, `VI`, `AS`, `MP`) as country `US` with that code as the state. `checkAddress(shipTo, areaCountry)` returns no problem for an address in another country (its formats are unknown; the area gate holds the order). `country_not_us` stays in `ADDRESS_PROBLEMS` and is no longer returned.
- **AC-4**: An order outside the area is created, never refused. It stays in `NEW`, holds no reservation, shows only under All orders, and reads "Outside our area" for staff and for the client. One test per source (manual, CSV, Shopify) proves it through `importOrder`.
- **AC-5**: A write that moves an order across the area line, in either direction, passes `resetStock`, so a reservation is released or asked for (spec 0021).
- **AC-6**: `GET /api/v1/orders` and `POST /api/v1/orders/search` gain `reason` (one value of `READINESS_BLOCKERS`, allowed only with `tab=all`, else `422`). The URL key is `reason`, read and written by `queueStateOf` and `queueHref`. All orders shows the choice "Outside our area" under More filters. A saved view keeps it.
- **AC-7**: The migration fixes existing rows whose country differs from their warehouse's: `address_problems` becomes empty and `address_incomplete` in `readiness_blockers` is replaced by `outside_area` in first place. No status changes. A migration test proves it.

Connect:

- **AC-8**: An admin saves the app's client id and client secret for a store that is `disconnected` and gets back the address of Shopify's approval page. The secret is encrypted with the data keys and is never returned by any route or written to a log.
- **AC-9**: The return from Shopify is accepted only when all of this holds: the caller is signed in and holds `clients.manage`; the `state` matches the one made for this caller and store, is younger than 10 minutes and was not used before; the `hmac` of the query matches (compared in constant time, with this store's secret); `shop` equals the store's `shop_domain`. Then the code is exchanged for an expiring token pair, both are stored encrypted, the granted access is stored, and the store moves from `disconnected` to `active` with `store.status_changed` and an audit row. If `read_orders` or `read_products` is missing the store stays `disconnected` and the screen says which access is missing.
- **AC-10**: Before a call with a token that has less than 5 minutes left, the token is renewed under a lock on the store's connection row, so two workers never renew at once; the new pair is saved in that transaction. A daily job renews every pair whose refresh token ends within 30 days. A refused renewal sets the store `disconnected`, stores `last_error_code` and writes an `exceptions` row.
- **AC-11**: An admin can disconnect a store: the tokens are wiped, the store becomes `disconnected`, and its orders stay.

Matching:

- **AC-12**: At connect, and on "Refresh products" (admins and supervisors), a job reads the store's variants into `sku_mappings`, one row per variant. A variant whose SKU text equals exactly one active product code of that client is matched by itself, unless a person took its match off: an unmatch by hand stays through every refresh until a person matches the variant again (Ayaz, 28 Dec 2026). No product is ever created from a variant.
- **AC-13**: Admins and supervisors (`catalog.manage`) see the variants of a store, those an open order needs first, and match or unmatch one by hand. A match sets the product's `image_url` from the variant when the product has none, and gives the product to every open order line of that store with that variant, through `writeOrderFact` with cause `sku_mapping` by the job `channels.apply-mapping` (Ayaz, 28 Dec 2026), only for orders whose lines changed. An unmatch changes no order.

Backfill:

- **AC-14**: An admin starts a backfill from a day not more than 59 days back, because of the 60th day a part of the orders is already out of the app's reach (Ayaz's spec, review 29 Dec 2026). One run per store at a time (`409 SYNC_RUNNING`). The run shows its counts while it works.
- **AC-15**: The run reads the store's open orders placed on or after that day, oldest first, 50 a page, and saves its place after each page. For each order it takes the lines that need shipping and still have units to fulfill; an order with no such line, or one cancelled in the store, is counted as skipped.
- **AC-16**: Each order goes through `importOrder` with source `shopify`, the store's order id as `sourceId` and the store's order name as `number`. The same order imported five times exists once. `channelPaid` is true for `PAID` and `PARTIALLY_REFUNDED` only. The store's fulfillment hold (`ON_HOLD` or `SCHEDULED` for the whole order) sets `channel_hold`, a new gate with the label "On hold in the store".
- **AC-17**: When the order is new and carries a note, that note is written as the first order note in the same transaction: type `channel_note`, system author, shown to the client. A note longer than our 2,000 characters is cut to 2,000, the last of them "…"; the order arrives all the same (Ayaz, 28 Dec 2026).
- **AC-18**: An import that is refused (`STORE_NOT_ACTIVE`, `CLIENT_ARCHIVED`) stops the run without moving its place; starting again carries on from there: a new backfill with the same `from` as the store's last backfill that ended `failed` starts at that run's `cursor`, and any other starts at the beginning. A run of any kind that made no progress for 2 hours counts as lost (`RUN_LOST`) and no longer blocks the store. An order that is bad input is counted as unreadable, written to `exceptions`, and passed. Only a `REFUSED` answer (401) is a refusal: the token is renewed once, and the store is disconnected only when the renewal is refused. `BLOCKED`, `ACCESS_MISSING` and `BAD_ANSWER` end the run as failed, keep the tokens and write `store_sync_failed`. `UNAVAILABLE` is tried again. (Start, lost runs and refusals: Ayaz, 28 Dec 2026.)
- **AC-19**: No store status ever sets one of ours: a test imports orders that are unpaid, on hold and partly fulfilled in the store and shows that only facts are stored and the status comes from `readiness()`.
- **AC-20**: Roles and isolation: connect, disconnect and backfill answer `403` for every role but admin; matching for every role but admin and supervisor; a client outside the caller's scope answers `404`; no answer and no log line holds a secret or a token.

## Options considered

### Option 1: One app per store, keys per store, signed approval flow

Each store gets its own Shopify app. An admin types its two keys, the client approves once, and we keep an expiring token pair per store.

**Pros**:

- No review by Shopify and no wait; the client clicks once.
- The same flow serves one shared app later, with one pair of keys for all.

**Cons**:

- One app is made by hand for each store, and from 1 Jan 2027 each needs our servers on Shopify's allowlist.
- Tokens last an hour, so renewal must be exact.

### Option 2: The client makes the app and hands over its keys

The client creates the app in its own Shopify; we fetch a daily token with the keys alone.

**Pros**:

- The smallest build, no approval page, no allowlist.

**Cons**:

- About ten technical steps on the client's side for each store.
- The code does not carry over to a shared app.

## Decision

**Chosen option**: Option 1: one app per store, keys per store, signed approval flow (the owner's choice).

Shopify is reached only through a new package `packages/integrations/shopify`, behind a `ChannelConnector` port (a small interface the rest of the code calls), over the GraphQL Admin API at version `2026-10`. The area rule lives in `packages/domain` and is the same for every source.

**Implementation skills**: `shopify` · `nestjs` · `nestjs-feature` · `nestjs-testing` · `supabase-postgres-best-practices` (`.agents/skills/`)

**Calls made by the spec writer** (the owner may overrule):

- GraphQL only, version in one constant (runner up: REST).
- Backfill by paged query in the worker (runner up: bulk operations, which need enabling and a second download).
- The photo is the store's own link (runner up: a copy in our storage; there is no file store for the app yet).
- A territory sent as the country counts as US (runner up: outside the area).
- Only the five territories are read this way; `FM`, `MH` and `PW` sent as a country are other countries.
- The `exceptions` table is created here, because this feature writes the first rows; its screen comes with spec 0026.
- An unmatch changes no order (runner up: take the product off open lines).

## Rationale

The owner chose the route with no review, and keys per store were already decided in ADR 0006 item 6. An adapter package keeps Shopify's names out of the order code, which matters because Shopify is only the first channel. The area rule is a gate like the others, so an order outside the area needs no new status, no new tab and no special case in the stock code: the gate keeps it in New, and New never asks for stock.

A paged query is enough for 60 days of open orders and saves its place page by page, which is what "never pass a refused order" needs.

## Feature design

**Data model sketch** (migration 0017; every new table has `org_id`, `client_id`, row level security, its policy and its grants in the same file; the file starts like 0013, 0014 and 0016 with `SET LOCAL lock_timeout = '10s'` and `LOCK TABLE orders IN EXCLUSIVE MODE`, because it rewrites checks on `orders` and `order_events` and updates rows):

| Table | Columns |
| --- | --- |
| `warehouses` (add) | `country char(2) NOT NULL DEFAULT 'US'`, check two capital letters |
| `orders` (add) | `channel_hold boolean NOT NULL DEFAULT false`; `channel_address_hash text` (a keyed hash of the address the store sent, written by PR 2 for every source that is not direct and read by spec 0026; Ayaz, 28 Dec 2026); the checks on `readiness_blockers` gain `outside_area` and `channel_hold`; a partial index on `(org_id, placed_at)` for rows whose blockers hold `outside_area` |
| `order_lines` (add) | `external_variant_id text` |
| note types | `channel_note` added to `ORDER_NOTE_TYPES` and its check |
| `store_connections` (new) | `store_id` (key, one per store), `app_client_id`, `app_secret_enc`, `access_token_enc`, `access_token_expires_at`, `refresh_token_enc`, `refresh_token_expires_at`, `granted_scopes text[]`, `api_version`, `external_shop_id`, `connect_state_hash`, `connect_state_expires_at`, `connected_at`, `connected_by`, `last_error_code`, `last_error_at` |
| `sku_mappings` (new) | `id`, `store_id`, `external_product_id`, `external_variant_id`, `external_sku`, `title`, `image_url`, `sku_id` (empty means not matched), `matched_by`, `matched_at`, `auto_match boolean NOT NULL DEFAULT true` (false after an unmatch by hand, true again after a match by hand; Ayaz, 28 Dec 2026), `last_seen_at`; unique `(store_id, external_variant_id)` |
| `sync_runs` (new) | `id`, `store_id`, `kind` (`backfill`, `poll`, `manual`, `products`: the run of a product refresh, Ayaz, 28 Dec 2026), `from_date`, `status` (`running`, `done`, `failed`), `cursor`, `seen`, `created`, `already_there`, `skipped`, `refused`, `unreadable`, `started_by`, `started_at`, `finished_at`, `error_code` |
| `exceptions` (new) | `id`, `store_id`, `order_id`, `kind` (`store_sync_failed`, `store_disconnected`, `order_unreadable`, `webhook_dead`, `items_changed_in_store`), `source_ref`, `details jsonb` (ids and codes only), `first_seen_at`, `last_seen_at`, `times_seen`, `resolved_at`, `resolved_by`; one open row per `(kind, store_id, source_ref)` |

**State transitions**: a store moves `disconnected` to `active` on connect and back on disconnect or a refused token (spec 0015). An order's status is still decided only by `readiness()`; the blockers are now, in order: `outside_area`, `unpaid`, `channel_hold`, `address_incomplete`, `sku_unmapped`, `client_inactive`, `stock_pending`, `stock_short`.

**API surface** (all under `/api/v1`):

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/clients/:id/stores/:storeId/connection` | PUT | `appClientId`, `appClientSecret` | `authorizeUrl` | `clients.manage` | `404`; `409 STORE_NOT_DISCONNECTED`; `422` |
| `/clients/:id/stores/:storeId/connection` | GET | none | `connected`, `connectedAt`, `grantedScopes`, `appClientId`, `lastErrorCode` | `clients.manage` | `404` |
| `/clients/:id/stores/:storeId/connection` | DELETE | none | the store | `clients.manage` | `404` |
| `/channels/shopify/callback` | GET | `code`, `hmac`, `shop`, `state`, `timestamp` | redirect to the client's stores | `clients.manage` | a refused return redirects too, with the reason in `connect` |
| `/clients/:id/stores/:storeId/mappings` | GET | `state` (`unmatched`, `all`), `cursor`, `limit` | variants with `neededByOrders` | `catalog.manage` | `404` |
| `/clients/:id/stores/:storeId/mappings/:mappingId` | PUT | `skuId` or null | the mapping | `catalog.manage` | `404`; `409 SKU_NOT_ACTIVE` |
| `/clients/:id/stores/:storeId/mappings/refresh` | POST | none | `202` | `catalog.manage` | `409 SYNC_RUNNING` |
| `/clients/:id/stores/:storeId/backfill` | POST | `from` (a date) | the run | `clients.manage` | `409 SYNC_RUNNING`; `409 STORE_NOT_CONNECTED`; `422 FROM_TOO_OLD`; `422 FROM_IN_FUTURE` (Ayaz's spec, review 29 Dec 2026) |
| `/clients/:id/stores/:storeId/sync-runs` | GET | `limit` | runs with counts | `clients.manage` | `404` |
| `/orders`, `/orders/search` | (exists) | adds `reason` | unchanged | `orders.read` | `422` |

**Value sourcing**:

| Action | Value | Source |
| --- | --- | --- |
| approval page | address | `https://{shop_domain}/admin/oauth/authorize` with `client_id`, `scope` (`read_orders,read_products`), `redirect_uri` (`WEB_ORIGIN` plus the callback path) and `state` |
| approval page | `state` | 32 random bytes; stored as a hash of the value and the caller's user id, so only that caller can finish |
| token exchange | address and body | `POST https://{shop_domain}/admin/oauth/access_token` with the code, the keys and `expiring=1`; the answer's `expires_in` and `refresh_token_expires_in`, never fixed numbers |
| import | `sourceId`, `number`, `placedAt` | the order's `legacyResourceId`, `name`, `createdAt` |
| import | lines | per line item with `requiresShipping` and units left: `title` from `name`, `quantity` the smaller of `unfulfilledQuantity` and `currentQuantity`, so no refunded unit is taken (Ayaz's spec, review 29 Dec 2026), `sourceLineId` from its id, `externalSku` from `sku`, `externalVariantId` from the variant's id, `skuId` from `sku_mappings` |
| import | paid | `displayFinancialStatus` in `PAID`, `PARTIALLY_REFUNDED`; the value itself goes to `channel_payment_status` |
| import | `channel_hold` | `displayFulfillmentStatus` in `ON_HOLD`, `SCHEDULED` |
| import | ship to, service, tags, note | `shippingAddress` (country and state as codes), the shipping line's title, `tags`, `note`; the builder confirms the address and shipping line field names in the docs before coding |
| import | `channel_address_hash` | one function in `packages/db/src/orders/` makes a keyed hash of the normalized address the source sent; `insertOrder` stores it for every source that is not direct; spec 0026 reuses the function (Ayaz, 28 Dec 2026) |
| import | inside the area | `orders.ship_to_country` after normalizing, against `warehouses.country` of the order's warehouse |
| import | the note's text | the order's `note`; one longer than 2,000 characters is cut to 2,000, the last of them "…" (Ayaz, 28 Dec 2026) |
| backfill | `from` limit | today minus 59 days on the warehouse's clock (`warehouses.timezone`) (Ayaz's spec, review 29 Dec 2026) |
| backfill | where a run starts | the `cursor` of the store's last backfill that ended `failed`, when its `from_date` equals the new `from`; else the beginning (Ayaz, 28 Dec 2026) |
| matching | "needed" | open order lines of the store with this `external_variant_id` and no product |
| photo | `image_url` | the variant's first media image; the builder confirms the field path, because `image` on a variant is deprecated |

**Key invariants**:

- `importOrder` stays the only way an order is made; its input gains `channelHold` and, per line, `externalVariantId` (both optional with the old behaviour as default, so existing callers don't change). Writing `channel_address_hash` does not change that input (Ayaz, 28 Dec 2026).
- `OrderFacts.channelHold` is a required boolean, and `readiness()` adds `channel_hold` after `unpaid` (Ayaz, 28 Dec 2026).
- One connect and disconnect writer lives in `packages/db/src/channels/`, used by the API and the worker. It locks in the order every writer of `stores` uses (`AGENTS.md`): the client `FOR NO KEY UPDATE`, then the store `FOR UPDATE`, then the `store_connections` row. A token renewal that Shopify refuses disconnects the store in that same order, or in a second transaction after the renewal's own transaction ends; it never takes the store lock while holding only the connection row.
- One Shopify order is one order here, keyed by `(store_id, source_id)`.
- A secret or token is stored only encrypted and leaves only toward Shopify.
- A run's place never passes an order whose import was refused.
- A run row is locked after its store, under a scope of the whole org (`lockRunningRun`); each order is imported under its own client's scope (Ayaz, 28 Dec 2026).
- The area is decided from stored columns at every check; the mark is the blocker, nothing else stores it.
- Whoever later lets a warehouse's country change must bring that country's address formats and recheck that warehouse's open orders.

**Security model**: admin only for connect, disconnect and backfill; admin and supervisor for matching; client roles see none of these screens. The callback needs the admin's own session, so a link opened by someone else does nothing. The store's secret also signs its webhooks (spec 0026). Shopify's protected customer data rules apply: customer details are encrypted at rest as they already are.

**Configuration required**: none new. `WEB_ORIGIN` builds the return address. The API version is a constant in the adapter. Each app's keys are typed by an admin, never set in the environment.

**Critical test scenarios**:

- An order for Canada from each of the three sources waits in New as "Outside our area", holds no stock, and is found by `reason=outside_area`, verifies **AC-2**, **AC-4**, **AC-6**.
- An address in Puerto Rico sent as country `PR` is a US address, verifies **AC-3**.
- A return with a wrong `state`, a wrong `hmac`, another shop, or another person's session is refused and stores nothing, verifies **AC-9**.
- Two workers that need a new token at once make one renewal, verifies **AC-10**.
- The same backfill run five times creates each order once, with its note first, verifies **AC-16**, **AC-17**.
- A run stopped by a paused store carries on from its place, verifies **AC-18**.
- A supervisor can't connect; a client admin gets `403` on all of it; another org's store answers `404`, verifies **AC-20**.

## Build plan

**PR 1 (two key)**:

1. Migration 0017 with the data fix and its test, satisfies **AC-1**, **AC-7**. The domain lists gain `outside_area`, `channel_hold` (blockers) and `channel_note` (note type) with their labels in this PR, because the migration's checks are built from them and CI runs `db:check`; PR 2 adds only their behaviour.
2. The area rule in `packages/domain`, `importOrder` (its input gains `externalVariantId` per line here, and `createTestOrder` with it, so AC-13 can match open lines), the address check and the list filter, satisfies **AC-2** to **AC-6**. The partial index of AC-6 is shown to be used under row level security in the existing speed test.
3. `packages/integrations/shopify` with the port, a fake for tests, and the connect routes with token renewal, satisfies **AC-8** to **AC-11**.
4. The variant job, the matching routes and the screen in the store drawer, satisfies **AC-12**, **AC-13**.

**PR 2 (two key, no migration)**:

5. The backfill job, `channelHold` on `importOrder`, the behaviour of the gate `channel_hold`, the store's note and the run's progress on screen, satisfies **AC-14** to **AC-19**. Added (Ayaz, 28 Dec 2026):
   - `OrderFacts` gains `channelHold`. Spec 0025 PR 1 calls `readiness()` in its preview, so whichever of the two PRs merges second adds `channelHold: false` to that call.
   - This PR writes `orders.channel_address_hash` (see Value sourcing). Left empty, the first sync of every backfilled order would read "address changed in the store" (spec 0026 AC-6).
   - The start of a new backfill and the 2 hour rule for every kind of run (AC-18) need no migration: 0017 holds `cursor`, `from_date` and `updated_at`. If the builder finds it needs a column, it stops and reports.
6. Role and isolation tests in the API and the worker against `FakeShopify`. The browser stack runs the real connector, so the browser test puts `sync_runs` rows into the database, as PR 1's browser test does (`apps/web/e2e/store-connect.spec.ts`); there is no environment switch for a fake. Then a check on the test store, satisfies **AC-20** (Ayaz, 28 Dec 2026).

PR 2 is built and tested against the fake now. It merges only after the check against the real test store passes; that check needs the Dev Dashboard app and a redeployed staging, both owed by Ayaz (Ayaz, 28 Dec 2026).

## Consequences

**Positive**:

- Store orders arrive in the same shape as manual ones, and the next channel adds an adapter only.
- Orders for another country are visible and safe, with one rule for every source.

**Negative / tradeoffs**:

- A hold that covers only some items of a store order is not seen: Shopify shows that only to apps it has approved for fulfillment orders. Such an order can become Ready to ship.
- If a client ships some items itself, those orders arrive here too and must be cancelled by hand. The owner took this back on purpose.
- Until spec 0028 lands, the address of an order outside the area can't be corrected here.
- The photo breaks if the store removes the picture; "Refresh products" repairs it.

**Neutral**:

- `country_not_us` stays in the list unused, like `not_checked`.

## Follow-up

- [ ] Spec 0013: add `outside_area` and `channel_hold` to the gate list and order of AC-3, `channelHold` and `externalVariantId` to the input of `importOrder`, and the area fact to `readiness()`.
- [ ] Spec 0020: add `reason` to AC-6, AC-10 and AC-12, and the choice under More filters to AC-9.
- [ ] Spec 0016: the manual form keeps no country field; a manual order over the API may still name one.
- [ ] Spec 0026: the poll goes by `updated_at`, never from the backfill's last order id: an order that is reopened or indexed late can have a lower id (Ayaz's spec, review 29 Dec 2026).
- [ ] Phase 2: write access for fulfillments, asked from each store once more.
- [ ] `/sync`: `ARCHITECTURE.md` sections 7 and 8 (the area gate, `store_connections`), `AGENTS.md`.

## References

**Project sources**: ADR 0006; specs 0013, 0014, 0015, 0018, 0019, 0020, 0021; `packages/domain/src/orders/address.ts` and `readiness.ts`.

**Links** (read 27 Dec 2026):

- App distribution: https://shopify.dev/docs/apps/launch/distribution
- Authorization code grant: https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/authorization-code-grant
- Expiring offline tokens: https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/offline-access-tokens
- Access scopes: https://shopify.dev/docs/api/usage/access-scopes
- Protected customer data: https://shopify.dev/docs/apps/launch/protected-customer-data
- Order: https://shopify.dev/docs/api/admin-graphql/latest/objects/Order
- Orders query: https://shopify.dev/docs/api/admin-graphql/latest/queries/orders
- Line item: https://shopify.dev/docs/api/admin-graphql/latest/objects/LineItem
- Payment states: https://shopify.dev/docs/api/admin-graphql/latest/enums/OrderDisplayFinancialStatus
- Fulfillment states: https://shopify.dev/docs/api/admin-graphql/latest/enums/OrderDisplayFulfillmentStatus
- Variant: https://shopify.dev/docs/api/admin-graphql/latest/objects/ProductVariant
- Versions: https://shopify.dev/docs/api/usage/versioning
- IP allowlist: https://shopify.dev/docs/apps/build/dev-dashboard/ip-allowlist
