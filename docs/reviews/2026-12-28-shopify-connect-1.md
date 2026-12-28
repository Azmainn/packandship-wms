# Review, phase-1/0022-shopify-connect-1 (PR #152), 2026-12-28

**Reviewed by**: claude-fable-5-2 (author on Opus 5.6, builder B per the verify note)
**Scope**: 109 files, `origin/phase-1/0022-shopify-connect-1` at `48c0521` against `origin/main` (merge base `35a116f`)
**Verdict**: Changes requested

Line numbers are those of the branch head `48c0521`.

## Summary

The PR adds the area rule for every order source, migration 0017, the Shopify connector package, the connect and return flow with expiring tokens, the product read and the matching screen. The build is careful: the migration, the row level security, the state and signature checks, the token encryption, the renewal lock and the role and isolation tests all hold up, and every Shopify address, parameter and field matches the official docs as read today. Two things should change before merge. First, the connector treats HTTP 400, 403 and 404 as a final refusal and wipes a store's tokens, where Shopify documents only 401 as final and uses 403 for a missing IP allowlist entry. Second, a variant that a person unmatched is matched again by the next refresh, which can send a wrong product to open orders; that needs the owner's answer, and the fix needs a column that is cheap only while 0017 is still open.

What I did not do: I ran no test, opened no browser and called no shop. Everything below is from reading the code, the spec, the verify note and Shopify's docs.

## Major

### M1. 400, 403 and 404 count as a final refusal and wipe a store's tokens, `packages/integrations/shopify/src/connector.ts:18`

**Problem**: `REFUSALS = [400, 401, 403, 404]` is shared by the token endpoint and the GraphQL endpoint (`connector.ts:109-110`, used at `:118` and `:145`). A `REFUSED` from `renewTokens` disconnects the store and wipes both tokens (`packages/db/src/channels/tokens.ts:118-121`, `:93-97`). A `REFUSED` from `listVariants` does the same through `access.refused()` (`apps/worker/src/channel-products.ts:110`; this is difference 4 of the verify note). Shopify's docs say otherwise:

- Refresh: only `401 Unauthorized` with `invalid_grant` is final ("Treat that 401 as final"). Timeouts, network errors, 5xx and 429 are safe to retry. 400, 403 and 404 are not named as final.
- GraphQL Admin API: 400 is "the server will not process the request" (a bad request of ours), 403 is a shop marked as fraudulent, 404 is "the resource isn't available". None of them says the token is bad.
- IP allowlist: "Requests that don't match a rule fail with a `403` status code, and so do requests whose source address Shopify can't confirm." Every custom app installed outside our organisation needs an allowlist from 1 Jan 2027, which the spec itself notes.

**Failure scenario**: an admin connects a client's store. The exchange works (the token endpoint is not behind the network policy), the store turns active and the products job starts. Our server's outbound address is not on the app's allowlist, or it changed, so the first GraphQL call answers 403. The job disconnects the store, wipes a token pair that was valid, writes a `store_disconnected` exception and the drawer says "Shopify no longer accepts our access. Connect this store again." Connecting again loops the same way, and the message points at the wrong cause. With PR 2, where every connected store is polled, one allowlist miss would disconnect every store at once and each client would have to approve again.

**Why it matters**: a wiped refresh token cannot be brought back without the shop owner. Doing that on an answer the docs call something else turns a setting mistake of ours into a lost connection.

**Suggested fix**: split the list by endpoint. For renewal, only 401 is a refusal. For GraphQL, only 401 is a refusal, and even then try one renewal first and disconnect only when the renewal itself answers 401. Give 403 its own code (for example `BLOCKED`) that fails the run, keeps the tokens, writes a `store_sync_failed` exception and shows a line about the allowlist. Treat 400 and 404 as `BAD_ANSWER` or `UNAVAILABLE`. Change the test that pins the wrong rule (`connector.test.ts:121`, `[400, "<html>", "REFUSED"]`) and add cases for 403 and 404 on both endpoints.

### M2. A variant unmatched by hand is matched again by the next refresh, `packages/db/src/channels/mappings.ts:114-142`

**Problem**: `saveVariantPage` looks up a product for every row whose `sku_id` is null (`:114`, `:131`) and matches it (`:137-141`). The row keeps no memory that a person took the match off, so the unmatch lasts only until the next "Refresh products" or the next connect. The refresh then gives the product to the waiting orders through `matchOrders` (`apps/worker/src/channel-products.ts:118`). The verify note lists this as difference 3 and calls it "worth a question to the owner"; the question was not asked and the behaviour ships.

**Failure scenario**: a client's shop has a variant whose SKU text equals the code of a different product of ours. The first read matches them by code. A supervisor sees the wrong match and unmatches it. Someone presses "Refresh products". The variant is matched to the wrong product again, with `matched_by` null and no audit row for it, its open orders get that product, pass the `sku_unmapped` gate and can become Ready to ship. The wrong item is picked and shipped.

**Why it matters**: the only time a person unmatches an automatic match is when the code coincidence is wrong, and that is exactly the case the refresh undoes. The spec is silent, so `CLAUDE.md` says to ask. The fix needs a column on `sku_mappings`, and migrations are forward only, so it costs one line now and a new migration later.

**Suggested fix**: ask the owner. If an unmatch should stick (my recommendation), add a column to `sku_mappings` in 0017 (for example `auto_match boolean NOT NULL DEFAULT true`, set false by an unmatch and true again by a match by hand), add it to the column grant, skip such rows at `mappings.ts:114`, and test "unmatch, refresh, still unmatched". If the owner wants the letter of AC-12, record that in the spec and write an audit row for each automatic match so the change can be traced.

## Minor

### m1. The product page save and the disconnect lock the same two rows in opposite order, `packages/db/src/channels/mappings.ts:65-69`

**Problem**: `saveVariantPage` locks the run row (`lockRunningRun`, `:65`) and then updates the `store_connections` row (`:66-69`, `external_shop_id`, on every page). `disconnectStore` locks the connection row (`connection.ts:281`) and then updates the running runs (`connection.ts:295-298`).

**Failure scenario**: an admin disconnects a store, or a token is refused, while its products are being read (a read starts by itself right after every connect). Each transaction holds the row the other wants. Postgres ends one after a second: either the admin gets a 500, or the page save fails and the job retries.

**Why it matters**: nothing is lost, but `AGENTS.md` fixes the lock order for writers around `stores` to prevent exactly this, and the spec's invariant names the connection row as the last lock.

**Suggested fix**: in `saveVariantPage` lock the connection row before the run row, or write `external_shop_id` only when it differs (`WHERE external_shop_id IS DISTINCT FROM ...`, which locks nothing once it is set), or write it once at connect.

### m2. Archiving a store or a client leaves live tokens behind, `apps/api/src/clients/stores.service.ts:199`

**Problem**: the archive command of a store (unchanged by this PR) sets `archived` and keeps the token pair. `restore` then gives a `disconnected` store that still holds tokens. The drawer offers no Disconnect for an archived store (`apps/web/lib/store-connection.ts:24`) and only Connect for a disconnected one, so no screen can wipe them. Archiving a client does not touch its stores at all, and `app.store_tokens_to_renew` (`0017_shopify_connect.sql:180`) looks only at the store's status, so the daily job keeps renewing the tokens of an archived client's stores for ever. `startProductsRun` (`packages/db/src/channels/runs.ts:27-31`) checks only that a token exists, not the store's status.

**Failure scenario**: a client leaves and is archived. We keep, and renew every day, working access to its shop. Separately: `POST .../mappings/refresh` on a restored store answers 202, writes an audit row and an event, and the job then fails the run and puts a `store_sync_failed` exception on the list.

**Why it matters**: access we no longer need should end (rule 12 in spirit), and "disconnected means no tokens" is an invariant the rest of the code leans on.

**Suggested fix**: make the store archive command go through `disconnectStore` (it already handles an archived store with tokens), disconnect a client's stores when the client is archived or leave archived clients out of the function, and let `startProductsRun` refuse a store that is not active or paused. If this is left for PR 2, record it in the spec's follow-up list.

### m3. A refused return leaves the admin on a page of raw JSON, `apps/api/src/channels/connection.service.ts:183-187`

**Problem**: an exchange that fails redirects to the client's stores, but a refused return (`STATE_EXPIRED`, `STATE_INVALID`, `STORE_CHANGED`, ...) answers `400` JSON to a browser that came from Shopify. Difference 5 of the verify note.

**Failure scenario**: the shop's owner takes 11 minutes to approve, or the admin saved the keys twice and finishes the first tab. The browser shows `{"code":"CONNECT_REFUSED",...}` at an `/api/` address with no way back.

**Suggested fix**: redirect to `/stores?client=...&connect=<reason>` when the store is known, and to `/stores?connect=<reason>` when it is not, and show the reason as a toast. Keep the `400` for requests that are not a browser navigation if a test needs it.

### m4. A refusal of an old token fails the run although the store stays connected, `packages/db/src/channels/tokens.ts:93-98`

**Problem**: `refused()` returns a `StoreTokenRefusedError` whatever `disconnectStore` answered. When another worker has renewed the pair meanwhile, the store is not disconnected, yet the job ends the run as `TOKEN_REFUSED` and writes a `store_sync_failed` exception (`apps/worker/src/channel-products.ts:124-126`). The class comment says "the store is `disconnected` now", which is then untrue.

**Suggested fix**: let `refused()` say whether it disconnected. When it did not, the job should take the new token and try the page again once.

### m5. Saving new keys keeps the last error on screen, `packages/db/src/channels/connection.ts:111-121`

**Problem**: `saveStoreKeys` replaces the keys, tokens and state but leaves `last_error_code`, `last_error_at` and `granted_scopes`. `StoreProblem` shows the problem for any store that offers Connect.

**Failure scenario**: an approval lacked `read_orders`. The admin fixes the app and saves the keys again. While the new approval is open, and for good if they leave it, the drawer still says "Access is missing: Orders".

**Suggested fix**: clear the three fields in the `values` of `saveStoreKeys`.

### m6. Old orders with a territory as their country stay outside the area for good, `packages/db/migrations/0017_shopify_connect.sql:190-197`

**Problem**: difference 10 of the verify note. A row from before with `ship_to_country = 'PR'` becomes `outside_area`, while a new order for Puerto Rico is a US order. Nothing rereads the stored country, and the address of an order outside the area cannot be corrected until spec 0028.

**Why it matters**: only for rows that exist before the migration runs, so probably none in production today.

**Suggested fix**: before the migration runs on production, count `orders` with `ship_to_country IN ('PR','GU','VI','AS','MP')`. If there are any, decide with the owner; otherwise add the count as a line in the PR body so the human reviewer of the migration sees it.

## Nits

- `packages/integrations/shopify/src/signature.ts:10`, the docs say to remove only `hmac`; dropping `signature` too lets anyone add that one parameter without breaking the signature. Harmless today, but not the documented input.
- `packages/integrations/shopify/src/signature.ts:13`, a space is signed as `%20`; Shopify's own Node and Ruby libraries sign it as `+`. No parameter of a real return holds a space, so this only matters if one ever does, and then it fails closed.
- `apps/api/src/channels/connection.service.ts:173-180`, a `ChannelRefusedError` from `startProductsRun` inside `finish` is not mapped and would answer 500 after the code was exchanged. Wrap it in `answering` or catch it and connect anyway.
- `packages/db/migrations/0017_shopify_connect.sql:182`, `LIMIT p_limit` takes any number or null from the caller; `LIMIT least(coalesce(p_limit, 100), 1000)` costs nothing. The comment at `:186-189` about pending triggers is not accurate (the only deferred trigger on `orders` for updates fires on `status`, which this statement does not set); the order of statements is still fine.
- `apps/api/src/channels/mappings.service.ts:163`, "needed by open orders" counts `OPEN_ORDER_STATUSES`, while the match reaches only `EARLY_ORDER_STATUSES`. The two agree in practice, since a line without a product cannot be past Ready to ship, but one list would be clearer.
- `packages/db/src/channels/mappings.ts:39-50`, the channel code writes `skus.image_url` directly, with no `sku.updated` audit row or event (difference 12). Fine for a picture, but say so in the spec, or route it through the catalog's own writer.
- `packages/db/src/channels/connection.ts:284-293`, a disconnect keeps `app_secret_enc` (the column is `NOT NULL`, migration line 56). Connecting again always asks for the keys, so decide whether the secret should outlive a disconnect (spec 0026 may need it to check late webhooks) and write the answer down.

## The verify note's "Differences from the spec", judged

| # | Difference | Judgement |
| --- | --- | --- |
| 1 | `app.store_tokens_to_renew`, SECURITY DEFINER | Accept. Needed: the daily job has no org scope to start from. Minimal: three ids, `STABLE`, pinned `search_path`, schema qualified tables, revoked from PUBLIC, granted to `pns_relay` only, same shape as `app.orders_to_settle`, and pinned by two catalog tests. See m2 for archived clients and the nit on the limit. |
| 2 | Match by hand reaches orders through a job; "open" is the four early statuses; a second match replaces the product | Accept. The audit row and the event are written in the request's transaction, the job is safe to repeat and reads the mapping as it is now, and `writeOrderFact` resets the stock answer when a line's product changes. Note in the spec that a product set on a line by any other route is replaced too. |
| 3 | An unmatched variant is matched again by the next refresh | Not accepted as built: M2. |
| 4 | A token refused while reading products disconnects the store | Not accepted as built: M1. |
| 5 | Failed exchange redirects, refused return is `400` JSON | First half accept; second half m3. |
| 6 | `timestamp` age not checked | Accept. The current docs ask for state, hmac and shop only; the state ends after 10 minutes. |
| 7 | Extra answer fields and refusals | Accept. None holds a secret; `STORE_NOT_CONNECTED` and `MANUAL_STORE_FIXED` follow the existing error shape. |
| 8 | `sync_runs` kind `products`, timestamps, the 2 hour rule, disconnect ends a run | Accept. The spec row was updated with the owner's name and date. |
| 9 | Partial index on org, time and id; one more index on lines | Accept. Both are used by queries in this PR. |
| 10 | Old territory rows become `outside_area` | Accept with the check in m6. |
| 11 | Client users see no `store_connections` row | Accept. Stricter than the spec. |
| 12 | Picture replaced only when it was the store's; no `sku.updated` | Accept, see the nit. |
| 13 | A working connect or read closes its exception; the job fills `external_shop_id` | Accept, but the per page write of `external_shop_id` is the cause of m1. |
| 14 | `channel_hold` has a value but no fact yet | Accept. Planned for PR 2 (wave 4 plan, C2). |
| 15 | Buttons under the store; supervisors reach Products from Overview | Accept. Role gating comes from `meCan`, and the server decides again. |

**Paths outside the plan's row**: every path the diff touches beyond builder B's row is named in the verify note. The three it calls "not asked for before" are small and sound: `apps/web/lib/order-edit.ts` was in fact in the plan's shared row (the `checkAddress` call only), `apps/worker/src/env.test.ts` follows from the worker now needing the data keys, and `your-clients.tsx` only passes `canMatch` on. I found no undisclosed path. `origin/main` has moved by one commit since the branch point (#150, spec 0021 slice 3); it touches no migration, registry or order file of this PR.

**Undisclosed differences I found**: the refusal list of M1 (difference 4 names the behaviour but not that 400, 403 and 404 trigger it), and m2 (archive keeps tokens), which is a gap between this PR and the existing store commands rather than a change of the spec.

## Focus areas, in the order asked

1. **Migration 0017**: sound. It starts with the `lock_timeout` and the `LOCK TABLE orders IN EXCLUSIVE MODE` the plan asked for (C7). All four new tables enable row level security with a `pns_app` policy on org and client, and `store_connections` also hides its rows from client users. Grants are SELECT, INSERT and UPDATE on named columns only: no DELETE, nothing for `pns_relay`, and the identity columns cannot be changed. The data fix touches only rows whose country differs from their warehouse's, changes no status, version or event, queues no deferred trigger, and is covered by a migration test with five kinds of rows. Forward only. The function is judged in the table above.
2. **Connect and return**: sound. The state is 32 random bytes, stored only as a hash together with the user id, found inside the caller's org scope, checked again under the row lock, good for 10 minutes by the database clock, and cleared in the transaction that accepts it. The signature covers every received parameter, is checked with the store's own decrypted secret and compared with `timingSafeEqual`; a repeated or nested parameter is refused before that. The shop must equal the stored domain, the exchange goes to the stored domain and never to the one in the query, and the connector sends keys only to `*.myshopify.com` with redirects off. The scope check runs before anything is stored. The redirect target is built from `WEB_ORIGIN` and a database id, so there is no open redirect. The session cookie is `SameSite=Lax`, so the return from Shopify carries it.
3. **Tokens**: encrypted with a context bound to org, store and column; absent from every answer, audit row, log line and error I traced (request logs keep the path only, Sentry drops the query string, connector errors hold a code only). Renewal runs under `FOR UPDATE` on the connection row and saves the pair in that transaction, which fits Shopify's rule that the old refresh token stays usable until the new one is used. A refused renewal disconnects in a second transaction in the order client, store, connection. Open issues: M1, m1, m4.
4. **Isolation and roles**: all seven routes carry `@Can`, take the org from the session scope, and answer 404 for another org's or client's store; the tests cover signed out, no two factor, every role, another org, crossed client and store ids, and a supervisor outside their clients.
5. **Products and matching**: safe to repeat and to resume (place saved per page, upsert per variant), matches only an exact, active code as text, creates no product, and changes orders only in the four early statuses through `writeOrderFact`, so `transition()` and `readiness()` decide. Open issue: M2.
6. **`outside_area`**: first in `READINESS_BLOCKERS` and in `readiness()`, target stays New, `stockWanted` is false because the blockers are never `stock_pending` alone, and `writeOrderFact` resets the stock answer when a write crosses the area line in either direction.
7. **Spec differences and paths**: see the table above.

## Shopify docs checked (read 28 Dec 2026)

Authorization code grant, access tokens (expiring offline tokens, refresh and rotation), implement token exchange (refresh an expiring offline token), IP allowlist, GraphQL Admin API status and error codes, `productVariants` query, `ProductVariant` object, `ProductVariantSortKeys`, GraphQL pagination. Confirmed: the authorize address and its four parameters; `POST /admin/oauth/access_token` with `expiring=1`; the refresh body (`grant_type=refresh_token`, `refresh_token`, the two keys); the five answer fields; write scopes include read scopes; `sortKey: ID` and the `id:>=` filter; `legacyResourceId`, `displayName`, `sku`, `product`, `media` on a variant; the 25,000 row limit on cursors. Not confirmed by the docs: the refusal list of M1.

## Strengths

- The connector error type carries a code and nothing else, with a test that a failed fetch leaks neither the secret nor the code into the message, the cause or the stack.
- The return is accepted in its own transaction before the exchange, and `connectStore` checks under the locks that the store, the client and the very same encrypted secret are still what was approved.
- `disconnectStore` compares the refused token with the stored one, so a late refusal of an old token cannot disconnect a store that already holds a new pair, and there is a test for it.
- The cross org function is as small as it can be and is pinned by tests on its owner, search path, answer type and who may run it.
- The web checks that the approval address is an https page of this very shop before it navigates.
- The tests refuse the return in seven different ways and then show that none of them used the state up.

## Test coverage

Strong for this size: 29 database tests, 11 job tests, 17 API tests, 25 connector tests, a browser test, a migration test for the data fix, the catalog tests for grants and the function, and a speed test that shows the partial index used under row level security. Gaps to close with the fixes above:

- The status mapping test pins the wrong rule (`connector.test.ts:121`) and has no case for 403 or 404 on either endpoint (M1).
- No test for "unmatch, then refresh" (M2).
- No test that a disconnect during a product read ends cleanly (m1).
- No test that archiving a connected store, or its client, ends our access (m2).
- No test of the token path against a real answer: by design no shop was called, so the first connection of a real shop, with the allowlist in place, remains a human check before PR 2 builds on it.
