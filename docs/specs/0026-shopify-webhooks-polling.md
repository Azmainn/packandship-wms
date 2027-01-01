# 0026. Shopify webhooks, polling and reconciliation

**Date**: 2026-12-27
**Status**: Accepted (Ayaz, 27 Dec 2026)
**Changed on 29 Dec 2026**: edits F1 and F2 of the wave 6 plan (`docs/reviews/2026-12-29-wave-6-plan.md`). The migration is 0020, and spec 0028 now comes first (the swap, Ayaz, 29 Dec 2026).
**Changed on 29 Dec 2026**: edits S1 to S21 of the wave 7 plan (`docs/reviews/2026-12-29-wave-7-plan.md`), applied while Ayaz was away. AC-8 is now in PR 1: PR 1 is everything on the server and PR 2 is the screens. A sentence that ends with "(agent default, Ayaz to confirm)" fills a gap the spec left. The parts marked "(Q1, Ayaz to confirm)" are the new functions and wait for his answer.
**Changed on 2 Jan 2027**: three edits after the review of PR 1 (`docs/reviews/2027-01-01-0026-pr1.md`). An address that changes in the store while our order is in Processing or later is listed under "Needs attention" and not applied (Ayaz, 2 Jan 2027; AC-6, AC-15). AC-4 compares the store's time with `<`, so a second change in the same second is not lost (the review's M1). The review's M6 and M7 are in Follow-up.

## Summary

After a store is connected (spec 0022), its new and changed orders must arrive by themselves. Shopify tells us with a signed message (a webhook) within about a minute; because such messages can be lost, we also ask Shopify every 15 minutes what changed, and staff have a "Sync orders" button. Every message only names an order: the worker then reads that order fresh from Shopify and applies the difference through the order code. Problems show in a "Needs attention" list on Overview. For building, it means one public route, an inbox table (migration 0020), four worker queues (the fourth is an agent default, AC-10) and two small screens.

**Owner basis (Ayaz, 27 Dec 2026, ADR 0006)**: an order cancelled in the store goes On hold as "Cancellation requested" and staff confirm it; a store order's items change only in the store and arrive here by sync; its address may be fixed here, and a later address from the store wins, with a note; sync problems show under "Needs attention" on Overview. The tables were confirmed.

Scope row: 24 in `docs/scope/oms-core.md`. Build approach: Tracer Bullet. Tier: GA. Two PRs. PR 1 is everything on the server and is two key (the worker, `packages/db/`, a migration). PR 2 is the screens, in `apps/web` only, and is not two key while it stays there (agent default, Ayaz to confirm). Both wait for Ayaz all the same, because both rest on agent defaults. Migration 0020, generated only after migration 0019 (spec 0028) is on `main`. PR 1 starts after the real store check of spec 0022 PR 2 and after spec 0028 is on `main`; PR 2 follows PR 1 (the swap, Ayaz, 29 Dec 2026).

## Context

Shopify signs every webhook with the app's client secret, expects an answer within 5 seconds, retries 8 times over 4 hours, gives no promise about the order of deliveries, and says plainly that delivery is not guaranteed and that apps should fetch changes on a schedule too. A subscription made through the API is deleted after 8 failures in a row. Free staging sleeps after 15 minutes, so on staging some deliveries will fail and the poll must cover them.

Each client store has its own app (spec 0022), so each store has its own secret. The route is public and has no tenant scope until the signature proves which store is calling.

Spec 0013 lets the system hold an order but never release or cancel one, and asks that a pull never passes an order whose import was refused. Spec 0019 asked what a store's update does to an address fixed here.

## Requirements

**User stories**:

- As staff, I want a store order to appear within a minute and to follow the store when the shopper pays, changes or cancels, so that I never ship from stale data.
- As a supervisor, I want to press "Sync orders" when I am unsure, so that I don't wait for the next round.
- As an admin, I want to see when a store last synced and what went wrong, so that a silent failure is not found by a customer.

**Acceptance criteria**:

- **AC-1 (the route)**: `POST /api/hooks/shopify` is public. It reads the raw body, finds the store by `X-Shopify-Shop-Domain`, and checks `X-Shopify-Hmac-Sha256` against an HMAC SHA256 of the raw body with that store's app secret, base64, compared in constant time. An unknown shop or a wrong signature answers `401` and stores nothing. A forged delivery is proven refused. The body cap is the API's 1 MB, unless Shopify's docs name a larger payload (agent default, Ayaz to confirm).
- **AC-2 (the inbox)**: A valid delivery is stored once per `(store_id, webhook_id)` (`X-Shopify-Webhook-Id`) with its topic, event id, trigger time, API version and encrypted payload, and one job is queued, in one transaction; then the route answers `200`. A repeat of the same id answers `200` and does nothing. The same delivery sent five times gives one order. A signed delivery without a webhook id or a topic answers `400` and stores nothing (agent default, Ayaz to confirm).
- **AC-3 (process)**: The job handles the topics `orders/create`, `orders/updated`, `orders/paid`, `orders/edited`, `orders/cancelled` by calling `syncOrder(storeId, externalOrderId)`, and `app/uninstalled` by disconnecting the store (tokens wiped, status `disconnected`, an `exceptions` row). The uninstall goes through `disconnectStore`, which already writes its audit row (agent default, Ayaz to confirm). Any other topic is marked `skipped`. `skipped` also covers a store that is not active, an order the store no longer returns, a refused import, bad input (which also writes an `order_unreadable` row), and an `app/uninstalled` triggered before `connected_at` (agent default, Ayaz to confirm).
- **AC-4 (`syncOrder`)**: It reads the order fresh through the adapter and never trusts the payload. Unknown here: it imports it as spec 0022 does (same rules, same note), unless it is cancelled or has nothing to ship. Known here: if the store's `updatedAt` is older than `orders.channel_updated_at` it does nothing (the test is `updatedAt < channel_updated_at`); else it applies, in one transaction through `writeOrderFact`, each difference below and stores the new `channel_updated_at`. `StoreOrder` gains `updatedAt`, and the import (sync and backfill) stores it in `channel_updated_at` (agent default, Ayaz to confirm). An empty `channel_updated_at` counts as older, and the comparison happens after the order lock (agent default, Ayaz to confirm). An equal time means "look again", because Shopify's `updatedAt` has whole seconds and two changes can fall in one second (the review's M1). Looking again is safe: every fact writer compares the values first, so a repeat writes nothing. Where our lines are compared, only live lines are read (`liveLinesOf`), and the new reader joins the list in `live-lines.test.ts`.
- **AC-5 (payment and store hold)**: A change of the paid fact or of `channel_hold` is written and the order is rechecked, so it enters or leaves Ready to ship by itself. After Cancelled or a later status the fact is stored without a recheck.
- **AC-6 (address)**: The address the store sends is hashed and compared with `orders.channel_address_hash`. Only when it differs does the store's address replace ours, with a system note "Address changed in the store". A new writer in `packages/db/src/orders/` replaces the address as the store sent it: cause `edited`, `changedParts: ["address"]`, audit `order.address_changed`, the new `channel_address_hash`, and the email we hold is kept. `store_change` is the cause for the store hold only. An address fixed here therefore stays until the store's own address changes. A change that crosses the area line passes `resetStock` (spec 0022 AC-5). All of this holds in New, Awaiting stock, Ready to ship and On hold. In Processing or later (not Cancelled) an address that differs in the store is not applied (Ayaz, 2 Jan 2027): our address and its hash stay as they are, no note is written, and the difference is listed under "Needs attention" as an `exceptions` row of the kind `items_changed_in_store` with the code `ADDRESS_CHANGED` (`ITEMS_AND_ADDRESS_CHANGED` when the items differ in the same sync). There is one open row per order, bumped while the difference stands, and a person marks it as done (AC-15). In Cancelled nothing is written.
- **AC-7 (cancelled or fulfilled in the store)**: When the store order is cancelled, or nothing of it is left to ship, and our order is in New, Awaiting stock, Ready to ship or On hold, the system places the hold `cancellation_requested` with the note "Cancelled in the store" or "Fulfilled in the store" (over an earlier hold, spec 0013 AC-6). Staff confirm or decline as in spec 0023. Our order is never cancelled by the system. If it is already Cancelled, or already held as cancellation requested, nothing happens. When this rule applies, lines and address are not touched; payment and the store hold are still stored. The hold's request key is fixed per order (`shopify:cancelled`, `shopify:fulfilled`), so, as Q3 of the wave 7 plan recommends, staff are asked once per order, also when they decline and the store order changes again (agent default, Ayaz to confirm). The request note says "Cancelled in the store" (agent default, Ayaz to confirm).
- **AC-8 (items, PR 1)**: When AC-7 does not apply and the lines to ship differ from our live lines (`liveLinesOf`; by `source_line_id`: added, removed, quantity), then in New, Awaiting stock, Ready to ship or On hold the system calls `changeOrderLines` of spec 0028 with `sourceLines`, and writes a system note "Items changed in the store". The caller finds a new line's product in `sku_mappings` as `importStoreOrder` does; a line we already know takes its quantity only. The stock follows through `resetStock` (spec 0028 AC-6). In Processing or later (not Cancelled) the difference is written as an `exceptions` row `items_changed_in_store` and the order is left alone. The same row carries an address that changed in the store at that stage (AC-6).
- **AC-9 (retries)**: A failing job is retried 5 times with growing waits. After that the inbox row is `dead`, an `exceptions` row `webhook_dead` is written, and the error is stored cleaned (spec 0021 PR 0). Of the connector's codes only `UNAVAILABLE` is retried; any other makes the row `dead` at once (agent default, Ayaz to confirm). `webhook_dead` takes the store's order id as `source_ref`, with one open row per order (agent default, Ayaz to confirm).
- **AC-10 (polling)**: Every 15 minutes the job `channels.poll-stores` lists the stores that are `active` and connected and starts one run each (kind `poll`) on a fourth queue, `channels.sync-store`, through the event `store.sync_requested`; a store with a run in progress is left for the next round (agent default, Ayaz to confirm). A run asks for the orders updated since `synced_through` minus 10 minutes, oldest change first, and syncs each as AC-4 to AC-8 say. With `synced_through` empty the run starts at `connected_at` (agent default, Ayaz to confirm). A new connector call lists the orders by update time, cancelled and fulfilled ones included, and the run applies each order as listed, with no second read (agent default, Ayaz to confirm). `synced_through` moves only past orders that were handled. A refused import (`STORE_NOT_ACTIVE`, `CLIENT_ARCHIVED`) stops the run where it is; bad input is written to `exceptions` and passed. A good run sets `stores.last_synced_at`. A webhook that never arrived is thus caught by the next run; a test drops a delivery and shows the order arrives.
- **AC-11 (subscriptions)**: After a connect, and at every poll, the store's webhook subscriptions are compared with the six topics and missing ones are created through the API, pointing at our route. No subscription call is made unless our address is https. "After a connect" means the next poll round, at most 15 minutes later, so nothing in `apps/api/src/clients/` is edited (agent default, Ayaz to confirm).
- **AC-12 (pause and resume)**: A store that is `paused`, `disconnected` or `archived` is not polled and its deliveries are stored but not applied (they end as `skipped`, AC-3). When it becomes `active` again a run starts from `synced_through`, so orders placed meanwhile arrive. "When active again" means the next poll round, at most 15 minutes later (agent default, Ayaz to confirm).
- **AC-13 (Sync orders)**: Admins and supervisors (`stores.sync`) press "Sync orders" on the Orders page; it starts a run now for the active stores of the picked client (or all in scope) and shows "Last synced" with the time. A store synced in the last minute is left out and the answer says so. The run is of kind `manual` on the queue of AC-10, "synced in the last minute" reads `last_poll_at`, and a store with a run in progress gets a third answer, `busy` (agent default, Ayaz to confirm). `GET /api/v1/stores/sync?clientId=` (`stores.sync`) answers the number of connected stores and the oldest `last_synced_at` (agent default, Ayaz to confirm). The button is a secondary button left of "Import CSV" with the time as grey text, shown only to holders of `stores.sync` and only when a store is connected; the picked client goes in the body (agent default, Ayaz to confirm).
- **AC-14 (failed sync)**: A run that fails (Shopify unreachable, a refused token, a limit hit after its waits) writes or bumps one open `exceptions` row `store_sync_failed` for that store; the next good run resolves it by itself. Either kind of run (`poll` or `manual`) counts (agent default, Ayaz to confirm). Only a refused renewal disconnects the store (`askStore`); `BLOCKED`, `ACCESS_MISSING` and `BAD_ANSWER` fail the run and keep the tokens.
- **AC-15 (Needs attention)**: Overview shows a "Needs attention" list for admins and supervisors: each open exception with its store and client, what it is in plain words, first and last seen, how often, and the store's last successful sync. A person can mark as done the kinds no run resolves (`order_unreadable`, `webhook_dead`, `items_changed_in_store`). `items_changed_in_store` is written only for an order in Processing or later (AC-8), and it also lists an address that changed in the store at that stage (AC-6); the list says "Address changed in the store" for the code `ADDRESS_CHANGED` and names both for `ITEMS_AND_ADDRESS_CHANGED`. The store row in store management shows the same last sync time and state.
- **AC-16 (privacy)**: Payloads are stored encrypted and emptied after 30 days by a daily job. No log line holds a payload, a header value or a secret.
- **AC-17 (roles and isolation)**: Client roles, operators and finance see neither the button nor the list (`403`). A store or exception of another org is never returned. The public route gives the same `401` for an unknown shop and a wrong signature. An unknown shop still computes an HMAC, so both `401` answers take the same time, and one test goes through the Next proxy (agent default, Ayaz to confirm).

## Options considered

### Option 1: The message is a signal, the worker reads the order fresh

The inbox stores the delivery; the job reads the current order from Shopify and applies the difference.

**Pros**:

- Order of arrival and duplicates stop mattering: the newest state always wins.
- Webhooks, the poll and the button share one function.

**Cons**:

- One extra call to Shopify per message.

### Option 2: Apply the payload of each message

The job applies what the message carries.

**Pros**:

- No extra call.

**Cons**:

- Messages arrive out of order, so an old one can undo a new one; the payload's shape differs per topic and version.

## Decision

**Chosen option**: Option 1: the message is a signal, the worker reads the order fresh.

**Implementation skills**: `shopify` · `nestjs` · `nestjs-production` · `nestjs-testing` · `supabase-postgres-best-practices` (`.agents/skills/`)

**Calls made by the spec writer** (the owner may overrule):

- Dedupe on the webhook id, as Shopify's docs say; the event id is stored too (`ARCHITECTURE.md` section 7 names the event id).
- The route sits outside `/api/v1`, because Shopify's servers send no browser origin.
- Poll every 15 minutes with a 10 minute overlap (runner up: hourly).
- "Sync orders" at most once a minute per store, for admins and supervisors (runner up: client admins too).
- "Fulfilled in the store" is handled like a cancel in the store (runner up: leave the order and warn).
- A failed sync shows on screen only; no email in Phase 1.
- Shopify's three privacy webhooks are not built: its docs require them for App Store apps, and ours are custom apps.

## Rationale

Shopify itself advises to read the full order after each message and to fetch on a schedule, because deliveries can be late, doubled or lost. Treating a message as a signal makes all of that harmless and leaves one path to test. The owner's answers on cancels, items and addresses then become four small rules inside that one path, each written through the order code that already guards versions and statuses.

## Feature design

**Data model sketch** (migration 0020; `webhook_inbox` has `org_id`, `client_id`, row level security, its policy and grants in the same file):

| Table | Columns |
| --- | --- |
| `webhook_inbox` (new) | `id`, `store_id`, `webhook_id`, `event_id`, `topic`, `triggered_at`, `api_version`, `payload_enc` (emptied after 30 days), `status` (`received`, `done`, `skipped`, `failed`, `dead`), `attempts`, `last_error_code`, `received_at`, `processed_at`; unique `(store_id, webhook_id)` |
| `store_connections` (add) | `synced_through timestamptz`, `last_poll_at`, `webhooks_checked_at` |
| `orders` (add) | `channel_updated_at timestamptz`, the store's `updatedAt`, written by the import (sync and backfill); empty counts as older (agent default, Ayaz to confirm) |
| `order_events` (check) | `RECHECK_CAUSES` gains `store_change`, for a recheck caused by the store's hold only; an address from the store is written with cause `edited` (AC-6) |
| a function | `app.webhook_store(shop_domain)` (SECURITY DEFINER, `STABLE`, for `pns_app`): at most one store by exact domain, with its id, org, client, status and encrypted secret, so the public route can check a signature before it has a scope (Q1, Ayaz to confirm) |
| two functions | a finder of stores to poll and a finder of inbox rows to purge, because the poll and the purge read across orgs; built like `app.store_tokens_to_renew` (SECURITY DEFINER, ids only, `pns_relay` only, limit capped at 1,000) (Q1, Ayaz to confirm) |

`webhook_inbox` gets a policy like `store_connections_app` (no client user), with `SELECT`, `INSERT`, `UPDATE (status, attempts, last_error_code, processed_at, payload_enc)` and no `DELETE`; the three new `store_connections` columns get `GRANT UPDATE` (agent default, Ayaz to confirm). Each function has `REVOKE ALL FROM PUBLIC`, a pinned `search_path` and a catalog test (Q1, Ayaz to confirm). The order inside migration 0020 is in the wave 7 plan.

`exceptions` and `sync_runs` exist since migration 0017 (spec 0022).

**State transitions**: an inbox row goes `received` to `done`, `skipped`, or `failed` and then `done` or `dead`. Orders move only through `applyOrderCommand` and `writeOrderFact`.

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/api/hooks/shopify` | POST | raw body, the `X-Shopify-*` headers | `200` empty | public, signature | `400` (agent default, Ayaz to confirm); `401`; `413` |
| `/api/v1/stores/sync` | POST | `clientId?`, `storeId?`, in the body | per store: `started`, `recently_synced` or `busy` (agent default, Ayaz to confirm) | `stores.sync` | `404` |
| `/api/v1/stores/sync` | GET | `clientId?` | the number of connected stores, the oldest `last_synced_at` (agent default, Ayaz to confirm) | `stores.sync` | none |
| `/api/v1/exceptions` | GET | `cursor`, `limit` | open exceptions with store, client, kind, times, last sync | `exceptions.read` | none |
| `/api/v1/exceptions/:id/resolve` | POST | none | the exception | `exceptions.read` | `404`; `409 RESOLVES_ITSELF` |

New actions: `stores.sync` and `exceptions.read`, both admin and supervisor.

**Registries**: audit gains `store.sync_requested` and `exception.resolved`; events gain `webhook.received` (to `channels.process-webhook`) and `store.sync_requested` (to `channels.sync-store`) (agent default, Ayaz to confirm).

**Value sourcing**:

| Action | Value | Source |
| --- | --- | --- |
| route | the store and its secret | `app.webhook_store` by the shop domain header, then `store_connections.app_secret_enc` |
| route | the dedupe key | header `X-Shopify-Webhook-Id` |
| job | the order to sync | the payload's order id; for `orders/edited` the order id inside the edit (the builder confirms both in the docs' payload samples) |
| `syncOrder` | stale or not | the order's `updatedAt` against `orders.channel_updated_at`; stale only when it is older (`<`), an equal time is looked at again |
| `syncOrder` | a late address change (Processing or later) | the same keyed hash of the store's address against `orders.channel_address_hash`; a difference is reported, and the stored hash is left alone |
| `syncOrder` | the address hash | a keyed hash (the index key) of the normalized address the store sent |
| poll | the window | `store_connections.synced_through` minus 10 minutes, or `connected_at` when it is empty (agent default, Ayaz to confirm); a query on `updated_at` sorted by update time |
| poll | which stores | `stores.status = 'active'` with a `store_connections` row that has a token |
| subscriptions | the address | `WEB_ORIGIN` plus `/api/hooks/shopify`. The worker has no `WEB_ORIGIN`: the API passes the address in `ChannelWork`, and the standalone entry reads `WEB_ORIGIN`. Used only when it is https |
| button | "Last synced" | the oldest `stores.last_synced_at` among the stores shown |
| button | synced in the last minute | `store_connections.last_poll_at` (agent default, Ayaz to confirm) |
| system facts | the request key | one key per part: `shopify:payment:<updatedAt>`, `shopify:store_hold:<updatedAt>`, `shopify:address:<updatedAt>`, so a retry repeats nothing. Lines take none; the stale check covers repeats. The cancel hold's key is fixed per order (AC-7). Since an equal time is now looked at again, a key made of the time alone must not answer a second change of the same second as a repeat: the key also carries the new value, or the key is dropped and the value comparison under the order lock stops repeats (either is allowed, as the review's M1 says; the builder picks one and tests it) |

**Key invariants**:

- Signature first, on the raw body; nothing is stored before it passes (rule 11).
- No store status sets one of ours; the system holds, it never releases or cancels (rule 3, spec 0013 AC-7).
- A poll's place never passes a refused import.
- One order is synced by one job at a time (the order row lock in `writeOrderFact`; the import's unique key for a new one).
- The worker needs the data keys wherever it runs.

**Security model**: the route trusts only the signature; the lookup function returns one store by exact domain and nothing else. The two finders return ids only, to `pns_relay` (Q1, Ayaz to confirm). Body size is capped (AC-1). The button and the list are for admins and supervisors. Exceptions hold ids and codes only.

**Configuration required**: none new, and no render file changes; if one is needed, the builder stops and reports. The worker has no `WEB_ORIGIN` (see value sourcing). The worker's queues `channels.process-webhook`, `channels.poll-stores` and `channels.purge-payloads` are added to `apps/worker/src/queues.ts`. A fourth queue, `channels.sync-store`, runs one store's sync (AC-10) (agent default, Ayaz to confirm).

**Critical test scenarios**:

- The same delivery five times gives one inbox row and one order; a forged signature and an unknown shop give `401` and no row, verifies **AC-1**, **AC-2**.
- A dropped delivery is caught by the next poll, verifies **AC-10**.
- An order paid later becomes Ready to ship; one refunded in full falls back to New, verifies **AC-5**.
- A cancel in the store puts a Ready order On hold as "Cancellation requested" with its stock kept, and staff confirm it, verifies **AC-7**.
- An address fixed here survives a sync, and is replaced when the store's own address changes, verifies **AC-6**.
- An older message that arrives after a newer one changes nothing, verifies **AC-4**.
- Two reads with the same `updatedAt` and a different paid state: the second change is applied, and a third read with nothing new writes nothing, verifies **AC-4**, **AC-5**.
- An address changed in the store on an order in Processing leaves our address and its hash alone, writes one open row with the code `ADDRESS_CHANGED` and no note; a second sync bumps that row; the same change on a Ready to ship order replaces the address, verifies **AC-6**, **AC-15**.
- A quantity changed in the store changes our line and the stock follows; the same change on an order in Processing writes `items_changed_in_store` and leaves the order alone, verifies **AC-8**.
- A paused store's orders arrive after it resumes, verifies **AC-12**.
- A failing job ends as `dead` with an exception; a failed poll shows the last good sync time, and the next good poll clears it, verifies **AC-9**, **AC-14**, **AC-15**.

## To check in Shopify's docs before coding

`CLAUDE.md` rule 14. None of this is verified yet, also where the Context or an AC states it as a fact. Before writing code the builder checks each item against the official docs (the links in References) and records each answer with its link. If an answer contradicts this spec, the builder stops and reports.

- Which secret signs a webhook of a Dev Dashboard app, and its encoding (base64 of HMAC SHA256 over the raw body).
- The exact header names, and which id stays the same over retries (`X-Shopify-Webhook-Id` or `X-Shopify-Event-Id`). The unique key of `webhook_inbox` follows the answer.
- The topic enum values; the query and mutation that list and create subscriptions; whether `read_orders` is enough; whether one address may serve many shops.
- The payload samples of `orders/edited` and `app/uninstalled`.
- The orders query: filter and sort by update time; reading one order by id; the 60 day limit.
- Timeout, retry count, when a subscription is deleted, the largest payload.

## Build plan

The split is the wave 7 plan's: PR 1 is everything on the server, PR 2 is the screens (agent default, Ayaz to confirm). The file table of each PR is in that plan.

**PR 1 (two key, migration 0020, after the real store check of spec 0022 PR 2 and after spec 0028 is on `main`)**:

1. Migration 0020 and the functions (Q1), satisfies **AC-2**.
2. The route, the inbox and the job with `syncOrder` for new orders, payment, the store hold, the address, cancels and items, satisfies **AC-1** to **AC-9**. In `packages/db/src/orders/edits.ts` the comment says "spec 0026 PR 1", and the builder drops the `@public` tag once the export is used.
3. The poll, the subscription check, pause and resume, the failed sync and the purge, satisfies **AC-10** to **AC-12**, **AC-14**, **AC-16**.
4. The endpoints of **AC-13** and **AC-15**, and the role tests, satisfies **AC-17**.

**PR 2 (`apps/web` only, no migration, after PR 1)**:

5. The "Sync orders" button, the "Needs attention" list, the store row and the browser tests, satisfies the screens of **AC-13** and **AC-15**. If a screen needs a field the API lacks, the builder stops and reports.

## Consequences

**Positive**:

- Store orders stay current without anyone pressing a button, and a lost message costs at most 15 minutes.
- The exit check of Phase 1 (one webhook replayed five times) can be run.

**Negative / tradeoffs**:

- Every cancel in a store needs one click from staff.
- A change of items or of the address in the store on an order in Processing or later is only flagged, and a person decides what to do.
- On free staging, deliveries sent while it sleeps fail; the poll brings the orders once it is awake, and subscriptions deleted by Shopify are created again.
- An order older than 60 days that changes in the store is not seen (Shopify's limit).

**Neutral**:

- A second channel adds its own route and adapter and reuses the inbox, the jobs and the list.

## Follow-up

- [ ] Spec 0013: `RECHECK_CAUSES` gains `store_change`.
- [ ] Spec 0005: the permission table gains `stores.sync` and `exceptions.read`.
- [ ] `ARCHITECTURE.md` section 7: the inbox is unique on the webhook id (`/sync`).
- [ ] Phase 2: what a store's cancel or edit does after a label (flag for support), and writing the fulfillment back.
- [ ] From the review of PR 1 (M6), for the Phase 2 fulfillment sync: an order in Processing or later that is then fulfilled or cancelled in the store is listed as `items_changed_in_store`. Once we ship for real, every order the merchant marks fulfilled would land on "Needs attention". Settle it with the fulfillment write back, before labels go live.
- [ ] From the review of PR 1 (M6): an open `store_sync_failed` or `store_disconnected` row of a store that is then archived can never be marked as done (`RESOLVES_ITSELF`) and never ends by itself. Let a person resolve any kind when the store is archived or disconnected, in PR 2 or right after it.
- [ ] From the review of PR 1 (M7): a limit per address on refused calls (`401` answers only, so Shopify's good deliveries are never held back) to the public webhook route, with the existing `takeRateLimit`. It is the first route anyone can call without a cookie that reaches the database.
- [ ] If the two causes on one row (`ITEMS_AND_ADDRESS_CHANGED`) prove unclear to staff: a kind of its own, `address_changed_in_store`. That widens the check `exceptions_kind_check`, so it needs a migration.
- [ ] If a real client's app becomes a public app: the three privacy webhooks.

## References

**Project sources**: ADR 0006; specs 0013, 0018, 0019, 0021, 0022, 0023, 0028; `CLAUDE.md` rules 3, 11 and 14; the wave 7 plan (`docs/reviews/2026-12-29-wave-7-plan.md`); the review of PR 1 (`docs/reviews/2027-01-01-0026-pr1.md`, findings M1, M6 and M7).

**Links** (read 27 Dec 2026):

- Webhooks over HTTPS (signature, timing, retries): https://shopify.dev/docs/apps/build/webhooks/subscribe/https
- Webhook best practices (reconciliation, order of delivery): https://shopify.dev/docs/apps/build/webhooks/best-practices
- Webhook headers: https://shopify.dev/docs/api/webhooks
- Topics: https://shopify.dev/docs/api/admin-graphql/latest/enums/WebhookSubscriptionTopic
- Subscribing: https://shopify.dev/docs/apps/build/webhooks/subscribe
- Privacy webhooks: https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance
- Orders query: https://shopify.dev/docs/api/admin-graphql/latest/queries/orders
- Order management guide: https://shopify.dev/docs/apps/build/orders-fulfillment/order-management-apps/enterprise-oms-integration
