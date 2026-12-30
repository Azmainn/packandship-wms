# Rehearsal of the check on the real store (spec 0022 PR 2)

**Date**: 30 Dec 2026 · **Branch**: `phase-1/0022-shopify-backfill-2` (#157) · **By**: a builder (Opus 5.6)
**Rehearses**: "Check on the real store", steps 1 to 11, of [the verify note](2026-12-29-shopify-backfill-2-verify.md)
**Verdict**: every step passes against a made up Shopify. No fault was found in the code of #157. **This does not replace the real check**: no real shop was called, and the last section says what only a real one can show.

## How it works

`apps/api/src/channels/rehearsal.e2e.test.ts` starts the whole API with its worker inside (relay, queues, jobs) on a fresh PostgreSQL 16 database. It works through the API as an admin: add the store, save the keys, approve, "Refresh products", "Import orders", Pause, Resume.

The connector is the real one, `createShopifyConnector`. Only its `fetch` option is set: it sends the calls for a made up shop over HTTP to a server on this machine (`apps/api/src/testing/shopify-server.ts`) and refuses every other host. That server reads the real query text, answers with the asked fields only, and refuses a field it does not know. It honours the filter, the sort by id, the page size and the cursors, gives out tokens and renews them, and can throttle a call.

The seed is 74 orders: 24 made for the steps below and 50 plain ones. 71 of them are listed, 68 arrive and 3 have nothing to ship.

## Steps

All in `rehearsal.e2e.test.ts`. The tests lean on each other, so run the whole file: `pnpm exec vitest run src/channels/rehearsal.e2e.test.ts` in `apps/api`, with the database settings loaded. It takes about a minute.

| Step | Test | Result | What it shows |
| --- | --- | --- | --- |
| 1 | "step 1: connects the store, refreshes its products and imports from a day of last week" | pass | keys, approval and code exchange; the products are read twice, on connecting and by "Refresh products", 2 of 3 matched; the run ends `done`: 71 seen, 68 created, 3 skipped, 0 refused, 0 unreadable |
| 2 | "step 2: three orders are the same as in the store, field by field" | pass | number, day, name, company, address, state, ZIP, phone, shipping method, tags, products and units of three orders, one with accents and one without phone or method |
| 3 | "step 3: an order of the day before, an archived and a cancelled one do not arrive" | pass | the order one second before midnight on the warehouse's clock stays out, the one at midnight arrives |
| 4 | "step 4: unpaid, partly refunded, on hold and scheduled wait for the right reason" | pass | `unpaid`; Ready to ship; `channel_hold` twice |
| 5 a, b, c | "step 5: of lines (a), (b) and (c) only the units still to ship arrive" | pass | 4 ordered and 1 sent: 3. 3 ordered and 1 refunded: 2. 3 taken off: no line. An order that was sent but not archived is skipped too |
| 5 d | "ASSUMPTION, step 5 line (d): partly sent and partly refunded takes the smaller number" | pass, **settles nothing** | our rule as it is, for both ways Shopify may count: see below |
| 6 | "step 6: a digital item alone is nothing to ship, and beside a parcel item it is left out" | pass | |
| 7 | "step 7: an order of 9 lines arrives whole, a note as written, a long note cut to 2,000" | pass | the lines past the sixth come by the second query; the note is the system's and the client sees it |
| 8 | "step 8: Puerto Rico is inside our area, and an address abroad waits" | pass | Puerto Rico as province `PR` of `US`: Ready to ship; Canada: `outside_area` |
| 9 | "step 9: more than 50 orders take two pages, and a second import finds all already here" | pass | the exact filter of each page; one throttled answer is waited out and asked again. Second import: 68 "Already here", 0 created, after an expired token (renewed once) and a throttled answer without points (tried again by the queue) |
| 10 | "step 10: a store paused during a run is resumed, and the rest arrives once" | pass | 60 orders, paused during page 2: 50 created, 1 refused, `STORE_NOT_ACTIVE`. After Resume the same day brings the other 10, nothing twice, each note once |
| 11 | "step 11: no name, address, phone, note or token reached a log line" | pass | every argument of every log call before cleaning, and every written line, of the whole file: none holds a name, address, city, ZIP, phone, note, product, shop, key, code or token |

The tests can fail: with the filter's `created_at` misspelt 11 of 13 failed; with `unfulfilledQuantity` alone as the units to ship steps 1, 5 and 9 did not pass, and with a city in a log line step 11 did not.

## What it can't prove

The made up store answers what the documentation says, and what we read into it. The real check must still show:

- **Line (d) of step 5.** The documentation calls `unfulfilledQuantity` "the number of units not yet fulfilled" and does not say if a refunded unit counts. With 3 ordered, 1 sent and 1 refunded, 1 is left to ship. If refunded units are left out we import 1, which is right. If they count we import 2, **one too many**, and the rule must change before the merge.
- **What Shopify's words mean in practice**: whether `status:open` leaves out cancelled orders, whether an order edit shows in the four numbers as we think, and which statuses an order on hold or scheduled really has.
- **Protected customer data access.** The made up store always gives names, addresses and phones. Without the approval the real run ends `ACCESS_MISSING`.
- **The costs of step 9.** The numbers in `extensions.cost` are made up here. A page that costs more than 1,000 points is refused by Shopify, whatever the plan. The documentation's example of a throttled answer has no cost beside it; if the real one has none either, the queue tries again, which the rehearsal shows too.
- **How Shopify writes addresses**: Puerto Rico as a province of `US` is our reading of its list of countries, which has no `PR`.
- The app's settings in the Dev Dashboard, the real approval page, the return address, HTTPS and the network. Staging's own queues and log.

## Documentation used

Read on 30 Dec 2026. The API pages are of version `2026-10`.

- [Admin GraphQL API](https://shopify.dev/docs/api/admin-graphql/2026-10) (endpoint and header), [orders](https://shopify.dev/docs/api/admin-graphql/2026-10/queries/orders), [productVariants](https://shopify.dev/docs/api/admin-graphql/2026-10/queries/productVariants)
- [Order](https://shopify.dev/docs/api/admin-graphql/2026-10/objects/Order), [LineItem](https://shopify.dev/docs/api/admin-graphql/2026-10/objects/LineItem), [MailingAddress](https://shopify.dev/docs/api/admin-graphql/2026-10/objects/MailingAddress), [ShippingLine](https://shopify.dev/docs/api/admin-graphql/2026-10/objects/ShippingLine), [ProductVariant](https://shopify.dev/docs/api/admin-graphql/2026-10/objects/ProductVariant), [UnsignedInt64](https://shopify.dev/docs/api/admin-graphql/2026-10/scalars/UnsignedInt64)
- [OrderSortKeys](https://shopify.dev/docs/api/admin-graphql/2026-10/enums/OrderSortKeys), [OrderDisplayFinancialStatus](https://shopify.dev/docs/api/admin-graphql/2026-10/enums/OrderDisplayFinancialStatus), [OrderDisplayFulfillmentStatus](https://shopify.dev/docs/api/admin-graphql/2026-10/enums/OrderDisplayFulfillmentStatus), [CountryCode](https://shopify.dev/docs/api/admin-graphql/2026-10/enums/CountryCode)
- [Search syntax](https://shopify.dev/docs/api/usage/search-syntax), [pagination](https://shopify.dev/docs/api/usage/pagination-graphql), [response codes](https://shopify.dev/docs/api/usage/response-codes), [rate limits](https://shopify.dev/docs/apps/build/apis/graphql-admin/rate-limits), [protected customer data](https://shopify.dev/docs/apps/launch/protected-customer-data)
- [Authorization code grant](https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/authorization-code-grant), [offline access tokens](https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/offline-access-tokens), [token exchange and renewal](https://shopify.dev/docs/apps/build/authentication-authorization/implement-token-exchange)
