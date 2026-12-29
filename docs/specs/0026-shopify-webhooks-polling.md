# 0026. Shopify webhooks, polling and reconciliation

**Date**: 2026-12-27
**Status**: Accepted (Ayaz, 27 Dec 2026)
**Changed on 29 Dec 2026**: edits F1 and F2 of the wave 6 plan (`docs/reviews/2026-12-29-wave-6-plan.md`). The migration is 0020, and spec 0028 now comes first (the swap, Ayaz, 29 Dec 2026). AC-8 and its "until PR 2 lands" text were written for the old order; whether AC-8 moves into PR 1 is decided at this spec's own plan (Q4), with the other points the wave 6 plan keeps for it.

## Summary

After a store is connected (spec 0022), its new and changed orders must arrive by themselves. Shopify tells us with a signed message (a webhook) within about a minute; because such messages can be lost, we also ask Shopify every 15 minutes what changed, and staff have a "Sync orders" button. Every message only names an order: the worker then reads that order fresh from Shopify and applies the difference through the order code. Problems show in a "Needs attention" list on Overview. For building, it means one public route, an inbox table (migration 0020), three worker jobs and two small screens.

**Owner basis (Ayaz, 27 Dec 2026, ADR 0006)**: an order cancelled in the store goes On hold as "Cancellation requested" and staff confirm it; a store order's items change only in the store and arrive here by sync; its address may be fixed here, and a later address from the store wins, with a note; sync problems show under "Needs attention" on Overview. The tables were confirmed.

Scope row: 24 in `docs/scope/oms-core.md`. Build approach: Tracer Bullet. Tier: GA. Two PRs, both two key (the worker, `packages/db/`, a migration). Migration 0020, generated only after migration 0019 (spec 0028) is on `main`. PR 1 starts after the real store check of spec 0022 PR 2 and after spec 0028 is on `main`; PR 2 follows PR 1 (the swap, Ayaz, 29 Dec 2026).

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

- **AC-1 (the route)**: `POST /api/hooks/shopify` is public. It reads the raw body, finds the store by `X-Shopify-Shop-Domain`, and checks `X-Shopify-Hmac-Sha256` against an HMAC SHA256 of the raw body with that store's app secret, base64, compared in constant time. An unknown shop or a wrong signature answers `401` and stores nothing. A forged delivery is proven refused.
- **AC-2 (the inbox)**: A valid delivery is stored once per `(store_id, webhook_id)` (`X-Shopify-Webhook-Id`) with its topic, event id, trigger time, API version and encrypted payload, and one job is queued, in one transaction; then the route answers `200`. A repeat of the same id answers `200` and does nothing. The same delivery sent five times gives one order.
- **AC-3 (process)**: The job handles the topics `orders/create`, `orders/updated`, `orders/paid`, `orders/edited`, `orders/cancelled` by calling `syncOrder(storeId, externalOrderId)`, and `app/uninstalled` by disconnecting the store (tokens wiped, status `disconnected`, an `exceptions` row). Any other topic is marked `skipped`.
- **AC-4 (`syncOrder`)**: It reads the order fresh through the adapter and never trusts the payload. Unknown here: it imports it as spec 0022 does (same rules, same note), unless it is cancelled or has nothing to ship. Known here: if the store's `updatedAt` is not newer than `orders.channel_updated_at` it does nothing; else it applies, in one transaction through `writeOrderFact`, each difference below and stores the new `channel_updated_at`.
- **AC-5 (payment and store hold)**: A change of the paid fact or of `channel_hold` is written and the order is rechecked, so it enters or leaves Ready to ship by itself. After Cancelled or a later status the fact is stored without a recheck.
- **AC-6 (address)**: The address the store sends is hashed and compared with `orders.channel_address_hash`. Only when it differs does the store's address replace ours, with a system note "Address changed in the store". An address fixed here therefore stays until the store's own address changes. A change that crosses the area line passes `resetStock` (spec 0022 AC-5).
- **AC-7 (cancelled or fulfilled in the store)**: When the store order is cancelled, or nothing of it is left to ship, and our order is in New, Awaiting stock, Ready to ship or On hold, the system places the hold `cancellation_requested` with the note "Cancelled in the store" or "Fulfilled in the store" (over an earlier hold, spec 0013 AC-6). Staff confirm or decline as in spec 0023. Our order is never cancelled by the system. If it is already Cancelled nothing happens.
- **AC-8 (items, PR 2)**: When the lines to ship differ from ours (by `source_line_id`: added, removed, quantity), the lines are changed through the line writer of spec 0028 as the system, with a note "Items changed in the store" and `resetStock`. Until PR 2 lands the difference is written as an `exceptions` row `items_changed_in_store` and the order is left as it is.
- **AC-9 (retries)**: A failing job is retried 5 times with growing waits. After that the inbox row is `dead`, an `exceptions` row `webhook_dead` is written, and the error is stored cleaned (spec 0021 PR 0).
- **AC-10 (polling)**: Every 15 minutes, for each store that is `active` and connected, a run asks for the orders updated since `synced_through` minus 10 minutes, oldest change first, and calls `syncOrder` for each. `synced_through` moves only past orders that were handled. A refused import (`STORE_NOT_ACTIVE`, `CLIENT_ARCHIVED`) stops the run where it is; bad input is written to `exceptions` and passed. A good run sets `stores.last_synced_at`. A webhook that never arrived is thus caught by the next run; a test drops a delivery and shows the order arrives.
- **AC-11 (subscriptions)**: After a connect, and at every poll, the store's webhook subscriptions are compared with the six topics and missing ones are created through the API, pointing at our route.
- **AC-12 (pause and resume)**: A store that is `paused`, `disconnected` or `archived` is not polled and its deliveries are stored but not applied. When it becomes `active` again a run starts from `synced_through`, so orders placed meanwhile arrive.
- **AC-13 (Sync orders)**: Admins and supervisors (`stores.sync`) press "Sync orders" on the Orders page; it starts a run now for the active stores of the picked client (or all in scope) and shows "Last synced" with the time. A store synced in the last minute is left out and the answer says so.
- **AC-14 (failed sync)**: A run that fails (Shopify unreachable, a refused token, a limit hit after its waits) writes or bumps one open `exceptions` row `store_sync_failed` for that store; the next good run resolves it by itself. A refused token also disconnects the store.
- **AC-15 (Needs attention)**: Overview shows a "Needs attention" list for admins and supervisors: each open exception with its store and client, what it is in plain words, first and last seen, how often, and the store's last successful sync. A person can mark as done the kinds no run resolves (`order_unreadable`, `webhook_dead`, `items_changed_in_store`). The store row in store management shows the same last sync time and state.
- **AC-16 (privacy)**: Payloads are stored encrypted and emptied after 30 days by a daily job. No log line holds a payload, a header value or a secret.
- **AC-17 (roles and isolation)**: Client roles, operators and finance see neither the button nor the list (`403`). A store or exception of another org is never returned. The public route gives the same `401` for an unknown shop and a wrong signature.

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
| `orders` (add) | `channel_updated_at timestamptz` |
| `order_events` (check) | `RECHECK_CAUSES` gains `store_change`, for a recheck caused by the store's hold or address |
| a function | `app.webhook_store(shop_domain)` (SECURITY DEFINER, for `pns_app`): the store's id, org, client, status and encrypted secret, so the public route can check a signature before it has a scope |

`exceptions` and `sync_runs` exist since migration 0017 (spec 0022).

**State transitions**: an inbox row goes `received` to `done`, `skipped`, or `failed` and then `done` or `dead`. Orders move only through `applyOrderCommand` and `writeOrderFact`.

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/api/hooks/shopify` | POST | raw body, the `X-Shopify-*` headers | `200` empty | public, signature | `401`; `413` |
| `/api/v1/stores/sync` | POST | `clientId?`, `storeId?` | per store: `started` or `recently_synced` | `stores.sync` | `404` |
| `/api/v1/exceptions` | GET | `cursor`, `limit` | open exceptions with store, client, kind, times, last sync | `exceptions.read` | none |
| `/api/v1/exceptions/:id/resolve` | POST | none | the exception | `exceptions.read` | `404`; `409 RESOLVES_ITSELF` |

New actions: `stores.sync` and `exceptions.read`, both admin and supervisor.

**Value sourcing**:

| Action | Value | Source |
| --- | --- | --- |
| route | the store and its secret | `app.webhook_store` by the shop domain header, then `store_connections.app_secret_enc` |
| route | the dedupe key | header `X-Shopify-Webhook-Id` |
| job | the order to sync | the payload's order id; for `orders/edited` the order id inside the edit (the builder confirms both in the docs' payload samples) |
| `syncOrder` | stale or not | the order's `updatedAt` against `orders.channel_updated_at` |
| `syncOrder` | the address hash | a keyed hash (the index key) of the normalized address the store sent |
| poll | the window | `store_connections.synced_through` minus 10 minutes; a query on `updated_at` sorted by update time |
| poll | which stores | `stores.status = 'active'` with a `store_connections` row that has a token |
| subscriptions | the address | `WEB_ORIGIN` plus `/api/hooks/shopify` |
| button | "Last synced" | the oldest `stores.last_synced_at` among the stores shown |
| system holds and notes | the request key | starts with `shopify:` and the order's `updatedAt`, so a retry repeats nothing |

**Key invariants**:

- Signature first, on the raw body; nothing is stored before it passes (rule 11).
- No store status sets one of ours; the system holds, it never releases or cancels (rule 3, spec 0013 AC-7).
- A poll's place never passes a refused import.
- One order is synced by one job at a time (the order row lock in `writeOrderFact`; the import's unique key for a new one).
- The worker needs the data keys wherever it runs.

**Security model**: the route trusts only the signature; the lookup function returns one store by exact domain and nothing else. Body size is capped. The button and the list are for admins and supervisors. Exceptions hold ids and codes only.

**Configuration required**: none new. The worker's queues `channel.process-webhook`, `channel.poll-stores` and `channel.purge-payloads` are added to `apps/worker/src/queues.ts`.

**Critical test scenarios**:

- The same delivery five times gives one inbox row and one order; a forged signature and an unknown shop give `401` and no row, verifies **AC-1**, **AC-2**.
- A dropped delivery is caught by the next poll, verifies **AC-10**.
- An order paid later becomes Ready to ship; one refunded in full falls back to New, verifies **AC-5**.
- A cancel in the store puts a Ready order On hold as "Cancellation requested" with its stock kept, and staff confirm it, verifies **AC-7**.
- An address fixed here survives a sync, and is replaced when the store's own address changes, verifies **AC-6**.
- An older message that arrives after a newer one changes nothing, verifies **AC-4**.
- A paused store's orders arrive after it resumes, verifies **AC-12**.
- A failing job ends as `dead` with an exception; a failed poll shows the last good sync time, and the next good poll clears it, verifies **AC-9**, **AC-14**, **AC-15**.

## Build plan

**PR 1 (two key, after the real store check of spec 0022 PR 2 and after spec 0028 is on `main`)**:

1. Migration 0020 and the lookup function, satisfies **AC-2**.
2. The route, the inbox and the job with `syncOrder` for new orders, payment, the store hold, the address and cancels, satisfies **AC-1** to **AC-7**, **AC-9**.
3. The poll, the subscription check, pause and resume, and the purge, satisfies **AC-10** to **AC-12**, **AC-16**.
4. "Sync orders", the "Needs attention" list, the store row, and the role tests, satisfies **AC-13** to **AC-15**, **AC-17**.

**PR 2 (two key, after PR 1)**:

5. Item changes from the store through the line writer, satisfies **AC-8**.

## Consequences

**Positive**:

- Store orders stay current without anyone pressing a button, and a lost message costs at most 15 minutes.
- The exit check of Phase 1 (one webhook replayed five times) can be run.

**Negative / tradeoffs**:

- Every cancel in a store needs one click from staff.
- Between PR 1 and PR 2 a change of items in the store is only flagged.
- On free staging, deliveries sent while it sleeps fail; the poll brings the orders once it is awake, and subscriptions deleted by Shopify are created again.
- An order older than 60 days that changes in the store is not seen (Shopify's limit).

**Neutral**:

- A second channel adds its own route and adapter and reuses the inbox, the jobs and the list.

## Follow-up

- [ ] Spec 0013: `RECHECK_CAUSES` gains `store_change`.
- [ ] Spec 0005: the permission table gains `stores.sync` and `exceptions.read`.
- [ ] `ARCHITECTURE.md` section 7: the inbox is unique on the webhook id (`/sync`).
- [ ] Phase 2: what a store's cancel or edit does after a label (flag for support), and writing the fulfillment back.
- [ ] If a real client's app becomes a public app: the three privacy webhooks.

## References

**Project sources**: ADR 0006; specs 0013, 0018, 0019, 0021, 0022, 0023, 0028; `CLAUDE.md` rules 3 and 11.

**Links** (read 27 Dec 2026):

- Webhooks over HTTPS (signature, timing, retries): https://shopify.dev/docs/apps/build/webhooks/subscribe/https
- Webhook best practices (reconciliation, order of delivery): https://shopify.dev/docs/apps/build/webhooks/best-practices
- Webhook headers: https://shopify.dev/docs/api/webhooks
- Topics: https://shopify.dev/docs/api/admin-graphql/latest/enums/WebhookSubscriptionTopic
- Subscribing: https://shopify.dev/docs/apps/build/webhooks/subscribe
- Privacy webhooks: https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance
- Orders query: https://shopify.dev/docs/api/admin-graphql/latest/queries/orders
- Order management guide: https://shopify.dev/docs/apps/build/orders-fulfillment/order-management-apps/enterprise-oms-integration
