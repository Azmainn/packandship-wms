# Verify: Shopify backfill, PR 2 (spec 0022, tasks 5 and 6)

**Date**: 29 Dec 2026 · **Branch**: `phase-1/0022-shopify-backfill-2`, from `main` at `8721c87` · **By**: builder A (Opus 5.6)
**Contract**: [spec 0022](../specs/0022-shopify-connect-backfill.md), AC-14 to AC-20. No migration.
**Verdict**: every criterion has a passing test against made up stores. **No real shop was ever called.** The merge waits for a person's check on the real test store (Ayaz, 28 Dec 2026): see "Check on the real store".

"db" is `packages/db/src/channels/backfill.test.ts` and `src/orders/orders.test.ts`, "jobs" `apps/worker/src/channel-jobs.test.ts`, "API" `apps/api/src/channels/channels.e2e.test.ts`, "connector" `packages/integrations/shopify/src/connector.test.ts`, "browser" `apps/web/e2e/store-backfill.spec.ts`. The db, jobs and API tests ran on PostgreSQL 16.

## Evidence

| AC | Where | What it shows |
| --- | --- | --- |
| 14 | db, API, browser | a day 62 days back is `422 FROM_TOO_OLD`; of two starts at once one is `201`, one `409 SYNC_RUNNING`, and a products reading is refused too; the audit row and the event; the counts grow in the open window without a reload |
| 15 | connector, jobs | the exact question sent (`status:open`, the day, 50, sorted by id); every page is read; an older order is left out; cancelled and "nothing to ship" count as skipped; an order with many lines is read to its last one |
| 16 | db, jobs, connector | five runs, each order once; id, number and lines as the store has them; of Shopify's payment statuses only `PAID` and `PARTIALLY_REFUNDED` are paid, of its fulfillment statuses only `ON_HOLD` and `SCHEDULED` hold; `transition.test.ts` and `orders.test.ts`: the gate keeps the order in New |
| 17 | db, jobs | the note is written with the order, once, `channel_note`, system, shown to the client; over 2,000 characters it is cut to 2,000 with "…" and the order arrives |
| 18 | db, jobs, browser | a paused store and an archived client stop the run at the refused order, and the next run from the same day finishes with every order once; an unreadable order is counted, listed and passed; a token is renewed once, and only a refused renewal disconnects; `BLOCKED`, `ACCESS_MISSING` and `BAD_ANSWER` keep the tokens and write `store_sync_failed`; `UNAVAILABLE` is tried again; a run without progress for 2 hours is lost, of either kind; a job stopped halfway goes on at the right order |
| 19 | jobs "reads every page…", connector | orders that are unpaid, on hold, without an address and abroad are New with `unpaid`, `channel_hold`, `address_incomplete`, `outside_area`; a ready one is Ready to ship; of a partly fulfilled order only the units left are taken |
| 20 | API "who may do it", jobs | both new routes: signed out `401`, no two factor `403`, every role but admin `403`, another org's store `404`; a job message that names another org's store does nothing; no token, key, name, city or product in a log line, checked after every job test and over the whole API file |
| Address hash (task 5) | db | every channel order gets `channel_address_hash`, the same for the same address however it is spaced or cased, different per org; a manual order gets none |

The browser test finds no serious axe issue in the window, light and dark, at 1280 and 390 px. Two of those four were looked at by eye (light 1280, dark 390).

## Results

- Typecheck (14 tasks), lint, format check, knip and `db:check`: clean.
- Connector 44, domain 282, shared 19, web 805: all pass.
- db (`src/channels` and `orders.test.ts`): 131 pass. Worker: 118 pass. API (`src/channels`): 22 pass.
- Browser: `store-backfill` with the sign in setup 16 pass; `store-connect` 10 pass.

Not run: the other browser files, the other API folders, the full db suite, and any call to Shopify. GitHub runs the full suites.

## Check on the real store

Before: the Dev Dashboard app has `read_orders` and `read_products`, and **protected customer data access, level 1 and level 2 (name, address, phone)**; without it Shopify answers with empty addresses and the run ends `ACCESS_MISSING`. Staging is redeployed, and `pnpm db:migrate` has run once, because it makes the new queue.

1. Connect the test store, refresh its products, press "Import orders" with a day from last week. The run ends "done". A count of 0 while the store has open orders means the filter is not understood.
2. Compare three orders with Shopify's admin: number, name, address, state, shipping method, tags, units.
3. An order placed the day before the chosen day must not arrive. Archived and cancelled orders must not either.
4. One each: unpaid (`unpaid`), partly refunded (paid), on hold and scheduled ("On hold in the store").
5. A partly fulfilled order, and one with a refunded or removed line: only the units still to ship.
6. A digital item alone (counted under "Nothing to ship"), and next to a parcel item (left out).
7. An order with 7 or more lines, one with a note, and one with a note over 2,000 characters.
8. An address in Puerto Rico and one abroad.
9. More than 50 open orders, so that a second page is read. Then import again: all "Already here".
10. Pause the store during a run, resume it, import from the same day: the rest arrives, nothing twice.
11. The worker's log for that hour holds no name, address or token.

## Differences from the spec

**For the reviewer first**

1. "Oldest first" is by Shopify's order id, not by date, and the place is the last order's id. Ids stay valid for days and are what Shopify advises for a full scan; its page cursors are not promised to last. An order made later with an earlier date (an imported one) comes in the order of its id.
2. An answer that ignores our filter (an order before the day, or at or before our place) ends the run `BAD_ANSWER`. Shopify ignores a filter it doesn't understand, and that would import the wrong orders without a word.
3. A refusal leaves the place at the start of its page, as AC-18 says; the orders before it on that page are then counted again as "Already here". A try that breaks for a passing reason, or a shutdown, saves its place after the last whole order.
4. "The store's last backfill that ended failed" is read as: the store's last backfill, if it failed. A failure followed by a finished run is not carried on.
5. A day starts at midnight on the clock of the client's warehouse. A day in the future is refused, `422 FROM_IN_FUTURE`; the spec has no code for it. Also new here: `409 STORE_NOT_CONNECTED`.

**Data**

6. The order's email and its own phone are not asked for, since the spec names only the shipping address. A search by email finds no Shopify order.
7. An order without any address is stored with the country US, our default, and waits as `address_incomplete`.
8. Shopify's test orders (`test: true`) are imported like any other.
9. An unreadable order is an open `order_unreadable` exception with the store's order id and `BAD_INPUT`. It closes by itself when that order is stored later. The log names the fields, never their values.
10. `stores.last_synced_at` is not touched, so the drawer still says "Last sync: Never". The spec doesn't say what sets it.
11. The products job's log line for a failed reading is now "store not read", with the kind, because both jobs share that code.

**Routes and screen**

12. `POST backfill` answers `201` with the run. `GET sync-runs` lists runs of both kinds, newest first, 10 unless asked (at most 50).
13. A backfill can be started for a paused store. It ends "failed" at its first new order, with the reason and what to do.
14. There is no wait inside the job when Shopify slows us down: the try ends and the queue tries again later.

**Outside the plan's row**

15. `apps/web/components/app/store-connect.test.tsx`: its list of a store's buttons has "Import orders" now.

## Shopify's documentation used

Read on 29 Dec 2026, version `2026-10`.

- [orders](https://shopify.dev/docs/api/admin-graphql/2026-10/queries/orders) (filters `status`, `created_at`, `id`; 60 days without `read_all_orders`) and [order](https://shopify.dev/docs/api/admin-graphql/2026-10/queries/order)
- [Order](https://shopify.dev/docs/api/admin-graphql/2026-10/objects/Order): `id`, `legacyResourceId`, `name`, `createdAt`, `cancelledAt`, `displayFinancialStatus`, `displayFulfillmentStatus`, `note`, `tags`, `shippingLine`, `shippingAddress`, `lineItems`
- [LineItem](https://shopify.dev/docs/api/admin-graphql/2026-10/objects/LineItem): `id`, `name`, `sku`, `requiresShipping`, `unfulfilledQuantity`, `variant`; [ShippingLine](https://shopify.dev/docs/api/admin-graphql/2026-10/objects/ShippingLine): `title`; [MailingAddress](https://shopify.dev/docs/api/admin-graphql/2026-10/objects/MailingAddress): `name`, `company`, `address1`, `address2`, `city`, `provinceCode`, `province`, `zip`, `countryCodeV2`, `phone`
- [OrderSortKeys](https://shopify.dev/docs/api/admin-graphql/2026-10/enums/OrderSortKeys), [OrderDisplayFinancialStatus](https://shopify.dev/docs/api/admin-graphql/2026-10/enums/OrderDisplayFinancialStatus), [OrderDisplayFulfillmentStatus](https://shopify.dev/docs/api/admin-graphql/2026-10/enums/OrderDisplayFulfillmentStatus)
- [Search syntax](https://shopify.dev/docs/api/usage/search-syntax), [pagination](https://shopify.dev/docs/api/usage/pagination-graphql), [rate limits](https://shopify.dev/docs/apps/build/apis/graphql-admin/rate-limits), [protected customer data](https://shopify.dev/docs/apps/launch/protected-customer-data) (an unapproved field comes back empty, with an error whose example has a text and no code; both forms are `ACCESS_MISSING` here)
