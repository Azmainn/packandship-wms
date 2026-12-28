# Verify: Shopify connect, PR 1 (spec 0022, tasks 1 to 4)

**Date**: 28 Dec 2026 · **Branch**: `phase-1/0022-shopify-connect-1`, first from `main` at `35a116f`, now on `1e0e9d1` (#150 and #151) · **By**: builder B (Opus 5.6)
**Contract**: [spec 0022](../specs/0022-shopify-connect-backfill.md), AC-1 to AC-13. AC-14 on is PR 2.
**Verdict**: every criterion has a passing test against made up stores. No real shop was ever called, so the first connection of a real shop is still to be checked by a person.

Three tests are red on this Windows laptop. See "Red here".

"db" is `packages/db/src/channels/channels.test.ts` (33), "jobs" `apps/worker/src/channel-jobs.test.ts` (13), "API" `apps/api/src/channels/channels.e2e.test.ts` (19), "connector" `packages/integrations/shopify/src/connector.test.ts` (32), "browser" `apps/web/e2e/store-connect.spec.ts`. All database tests ran on PostgreSQL 16.

## Evidence

| AC | Where | What it shows |
| --- | --- | --- |
| 1 | `schema.test.ts`; `orders.test.ts` "the area is the country of the order's own warehouse" | the column, its check and default; an order for the US from a warehouse in Canada is outside |
| 2 | `area.test.ts`, `transition.test.ts`, `statuses.test.ts` | the pure rule; `outside_area` is first and keeps an order in New |
| 3 | `address.test.ts`; `orders.test.ts` (Puerto Rico) | territories become US states; an address abroad has no problem |
| 4 | `orders.test.ts`, one case each for manual, CSV and Shopify; `orders-queue.e2e.test.ts` | kept, New, no reservation; on no work tab; staff and client read the same reason |
| 5 | `orders.test.ts` "crossing the area line" | leaving gives the stock back, returning asks again; US to US keeps it; Canada to Mexico takes none |
| 6 | `orders-queue.e2e.test.ts`, `order-views.e2e.test.ts`, `order-queue.test.ts`, `orders.test.ts` (web), `orders-queue.spec.ts` | the filter by role and scope, `422` outside All orders, the URL, a saved view, More filters |
| 6, index | `orders-queue.perf.test.ts`, 200,000 orders under row level security | `orders_outside_area_idx` serves the filter for an admin (14 to 17 ms) and a supervisor of 20 clients (25 to 28 ms), 101 orders read. For a small client Postgres takes that client's own index (4 to 6 ms) |
| 7 | `migrations.test.ts` | rows from before are fixed, no status changes |
| 8 | db, API, browser | the secret is ciphertext in the table, in no answer, no audit row and no log line of the whole API file; the browser lands on the approval page |
| 9 | db, API, connector | wrong state, signature, shop, code, extra parameter, colleague or other org: back to the stores page with the reason, nothing written, no exchange; good once and for 10 minutes; missing access keeps the store disconnected and the drawer names it |
| 10 | db (three workers, one renewal), jobs (daily job over several orgs) | the renewed pair is saved under the lock; a refusal disconnects, stores the code and writes one exception; a store that can't be reached keeps its tokens |
| 11 | db, API, browser | tokens wiped, orders untouched, a repeat writes nothing more |
| 12 | db, jobs, API, browser | page by page with a place to go on from; an exact active code matches, other letter case or an archived product does not; no product is made; one run at a time |
| 13 | db, jobs, API, browser | waiting ones first; match and unmatch with who did it; a picture only where there was none; only orders whose lines change get a write; a supervisor does it from Overview |
| Roles, isolation | API "who may do it", `rls.test.ts`, `auth-schema.test.ts` | all 7 routes: signed out `401`, no two factor `403`, every other role `403`, another org or client `404` |

The browser test finds no serious axe issue in the drawer, the product list and the picker, light and dark, at 1280 and 390 px. Looked at by eye: only three of those twelve, the drawer and the product list (light, 1280 px) and the picker (dark, 390 px).

## Results

After the review fixes and the rebase:

- Typecheck, lint, format check, knip and `db:check`: clean.
- Connector 32, web 788, worker 107: all pass.
- API (channels, clients, audit, users management, and the orders, queue and views files): 264 pass, with 3 workers.
- db: 467 pass, 2 fail.
- Browser: `store-connect` and `client-management`, with the sign in setup: 59 pass.

Before them, not run again since: domain 281, shared 19, the browser file `orders-queue`, and `orders-queue.perf.test.ts`.

### Red here

1. `orders-queue.perf.test.ts`, "AC-21: supervisor of 20 clients": the search for a word of 1 order in 7 took 2632 / 2643 / 2652 ms. The test takes the slowest of three calls and compares it with `TARGET_MS`, 2,000 ms. **Fails on main on this Windows laptop too (2,653 ms, builder A's run); CI decides.** The admin's same search took 625 to 630 ms and passes. An earlier message of mine gave those admin numbers for the supervisor by mistake.
2. `reservations.test.ts` and `stock.test.ts` in `packages/db/src/stock`, "nothing outside packages/db/src/stock writes…": `EISDIR`. Their path filter knows forward slashes only. Checked by hand with `git grep`: only `post.ts` and `reservations.ts` write those tables.

Not run: the other browser files, the other API folders, and any call to Shopify.

## Differences from the spec

**For the reviewer first**

1. `app.store_tokens_to_renew`, a cross-org read of ids only, `pns_relay` only, like `orders_to_settle`. The spec never named a `SECURITY DEFINER` function. `auth-schema.test.ts` lists it and checks its owner, search path, answer and who may run it.
2. A match by hand reaches the open orders through a job (`channels.apply-mapping`), not inside the request. "Open" is New, Awaiting stock, Ready to ship and On hold: a product is never changed under a batch or a label. Matching again to another product replaces the earlier one on those lines.
3. An unmatch by hand sticks through every refresh, with `sku_mappings.auto_match` (Ayaz, 28 Dec 2026; the spec is updated).
4. A token refused while reading products is renewed once. Only a renewal that is refused too (`401`) disconnects the store.

**Routes**

5. When the exchange fails, access is missing or the return is refused, the browser goes to the client's stores, which say why. It never sees a `400`.
6. Shopify's advice to check the age of `timestamp` is not applied: the state ends after 10 minutes.
7. `GET connection` adds `missingScopes`. `GET mappings` adds `lastRead`, `product` and `matchedByHand`. Refresh answers `202 {}`. New refusals: `STORE_NOT_CONNECTED`, `MANUAL_STORE_FIXED`, and `404` for an unknown product.

**Data**

8. `sync_runs` has the kind `products` (Ayaz, 28 Dec 2026; the spec row is updated) and `created_at` and `updated_at`. A products run without progress for 2 hours no longer blocks the next one. A disconnect ends a running run.
9. The partial index is on org, time and id. There is one more, for lines without a product by variant.
10. AC-7: an old row with a territory as its country (`PR`) becomes `outside_area` too, because its state is encrypted and SQL can't correct it.
11. Row level security hides `store_connections` from client users as well.
12. A refresh replaces a product's picture only when it shows the one the store replaced; a picture change sends no `sku.updated`.
13. A connection, or a reading that works, closes its own open exception. The products job fills `external_shop_id`.
14. `channel_hold` has its value but no fact yet; that is PR 2.

**Screen**

15. Connect, Products and Disconnect are buttons under the store, not in its menu. Supervisors reach Products from Overview, since Store management is for admins.

**Paths outside the plan's row**: approved were `orders.ts` in `packages/shared` and `apps/web/lib` (with its test), `infra.module.ts`, the worker's `main.ts` and `env.ts`, `clients/edit.test.ts`, `browser.ts`, the two browser specs, `lib/api.ts` with its test, `clients-panel.tsx`, the Overview and Store management pages, and `auth-schema.test.ts`. **Not asked for before**: `apps/web/lib/order-edit.ts` (one argument, which the new `checkAddress` needs), `apps/worker/src/env.test.ts` (the data keys are now required) and `apps/web/app/(app)/your-clients.tsx` (it passes `canMatch` on from Overview).

## A corrected assertion

My own first test of AC-5 expected a move from Canada to Mexico to leave no event. Wrong: every write to an early order leaves a recheck event. It now checks what AC-5 is about: that order stays New, outside the area, and takes no stock, and a move within the US keeps its reservation.

## Review

[Fable's review](2026-12-28-shopify-connect-1.md) of `48c0521`: no blocker, 2 major, 6 minor, 7 nits.

| Finding | What was done |
| --- | --- |
| M1 | Only `401` is a refusal, for a renewal and for a call. A call that gets it renews once and asks again. `403` is `BLOCKED`, `400` and `404` are `BAD_ANSWER`: the run fails with a `store_sync_failed` exception and the tokens stay. A `400` to the approval's code still reads as wrong keys: there is no token yet to lose |
| M2 | An unmatch sticks (difference 3) |
| m1 | A run is locked after its store, as in every writer of `stores`, and `external_shop_id` is written only when it differs. A test holds a page open while a disconnect waits. The product job's transactions about a run now have the scope of the whole org, because a scope that lists clients can't lock a store |
| m2 | Archiving a store goes through `disconnectStore`. The daily job leaves out archived clients, and only an active or paused store is read |
| m3 | A refused return redirects with `connect=<reason>`, shown as a toast |
| m4 | A refused renewal takes the pair another worker saved meanwhile |
| m5 | New keys clear the last error and the granted access |
| m6 | No change: there is no production yet. **Before the first production deploy**, count `orders` with `ship_to_country` in `PR`, `GU`, `VI`, `AS`, `MP`, and ask the owner if there are any |

Nits fixed: only `hmac` leaves the signed text, `p_limit` is at most 1,000, the wrong comment in the migration, a refused reading no longer fails a connect, and "needed by" counts the statuses that a match reaches.

Nits kept:

- A space is signed as `%20`. No parameter of a real return holds one, and a wrong guess refuses.
- A product's picture is written without `sku.updated` (difference 12).
- A disconnect keeps `app_secret_enc`, so late webhooks can still be checked (spec 0026). The connect form still asks for both keys each time.

## Two tests that failed once in CI

Both passed on the second run of the same commit.

1. `orders.e2e.test.ts`, "refused first, then saved with the flag": one of five requests got `500`, because Postgres had no connection left ("remaining connection slots are reserved", 16 times in that run). It failed while reading the session, before any order code. It can happen on `main` too, though no other run looked at had such a line. The three new queues keep about one more connection open in each running API or worker (11.0 instead of 9.9 on average, the same peak of 12). Two of them now poll less often.
2. `user-management.e2e.test.ts`, "waiting for the sessions holds no tenant transaction": it expects no busy `pns_app` connection, but the job queue polls with that login too. Such a poll was seen in about 7 of 100 looks, with and without the new queues, so it can fail on `main` just the same.

"DataProtectionError: not an encrypted value" in that log is a test that damages an address on purpose.
