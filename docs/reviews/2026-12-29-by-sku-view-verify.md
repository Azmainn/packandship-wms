# Verify: the By SKU view of the Orders queue (spec 0027)

**Date**: 2026-12-29 · **Branch**: `phase-1/0027-by-sku-view` · **Verdict**: PASS; the full suites run on GitHub

Checked by the builder on Windows 11 against a real PostgreSQL 16 and the built app (API and web, Chromium). All people are made up. No migration, no two key path, no new environment variable, audit action or event.

Test files, by their short names: **S** `apps/api/src/orders/order-by-sku.e2e.test.ts`, **O** `apps/api/src/orders/orders-queue.e2e.test.ts`, **W** `apps/web/e2e/by-sku.spec.ts` (browser), **Q** `apps/web/lib/order-queue.test.ts`, **L** `apps/web/lib/orders.test.ts`, **B** `apps/web/lib/order-by-sku.test.ts`.

| AC | Evidence |
| --- | --- |
| AC-1 | S: one group per client and product with every field; two lines of one product are one order with its units added; orders on hold, in New and shipped are in no group; client, store and time narrow it; a bad value is `422` at its parameter. O: `/by-sku` answers `200`, so it is not taken for an order id, and writes nothing |
| AC-2 | S: for four roles and six filter sets the groups' `orders` plus `mixedOrders` equals the orders of the Ready to ship list, and without a filter the tab's count |
| AC-3 | S: most orders first, then code; `limit` cuts the groups and never the mixed orders; `truncated` is exact at the limit, with and without mixed orders; 0 and 501 are refused. The last tie break (id) is not tested: a code is unique per client, so it only orders equal codes of two clients |
| AC-4 | S: the list and the search with `onlySku`. O: `422` at `onlySku` without `skuId`, and for another value than true. Q: `only` is read and written with a product only, and goes with it; a saved view never holds it. L: both kinds of call. W: "Only this product" shows in the Product filter; "Show all products" clears both |
| AC-5 | S: every group, two clients, four roles, six filter sets: paging two at a time returns exactly `orders` different rows |
| AC-6 | W: the switch, the URL, a reload; Search and More filters are gone, Store and time stay and narrow the cards; `?tab=hold&view=by_sku` is the plain tab. Q: the same rules, and Clear all stays in the view |
| AC-7 | W: name, code, photo tile, orders, units and the split; the client's name only with several clients and none picked; the line below and its link; no checkbox and no button. B: the texts, singular and plural |
| AC-8 | W: the card opens exactly its orders with `sku`, `only`, `store` and `range`; the pick stays "All clients"; Back returns to the cards; words left in the hidden search do not narrow the opened list |
| AC-9 | W: the empty text; "Show more" asks once with `limit=500` (the first, cut off answer is made up in the browser; the real cut is in S); a failed read offers Retry; a hold placed from the drawer takes its card away |
| AC-10 | S: all six roles over two clients, and a second org, all with the same product codes: each reads its own groups, a client or store out of scope is empty, no group adds up two clients; signed out is `401`; no customer detail and no price in the answer. W: a client user sees their own cards; axe finds nothing serious and nothing is cut off at 1280, 768 and 390 px, light and dark |

Also checked: an order with a line that has no product (it can't reach Ready to ship today, so the owner login made one) counts under `mixedOrders` and is in no `onlySku` list. I looked at the pictures.

**Speed**, measured once with a throwaway copy of `orders-queue.perf.test.ts` (200,000 orders, 838 of them Ready to ship): the view took 11 to 133 ms as admin, 62 to 65 ms as a supervisor of 20 clients, 2 to 3 ms as a small client, and read only the Ready to ship orders. `onlySku` on Ready to ship took at most 30 ms; on All orders 1.2 s for the supervisor, under the 2 s limit.

## Results on this branch

| What | Result |
| --- | --- |
| Typecheck, lint, format check, knip (whole repository) | clean |
| `apps/api`: S, O, `orders.e2e`, `order-views.e2e`, 3 workers | 104 passed |
| `apps/web` unit tests, all | 825 passed |
| `packages/shared` unit tests, all | 19 passed |
| Browser: `by-sku`, whole file | 21 passed, with the sign in setup |
| Browser: `orders-queue`, whole file | its 17 passed |
| Browser: `manual-order`, `holds-cancels`, `bundle`, `another-person`, `stock-reservation`, whole files | 95 passed, with the sign in setup |

Not run: the other browser specs (`order-drawer` and `order-complete` among them), the other integration suites, `packages/db`, `packages/domain`, the worker (GitHub runs them). No other browser than Chromium, no real phone.

## Differences from the spec, and what it left open

1. The view ignores the product filter: `sku` and `only` leave the URL when By SKU is chosen, because the filter that would show them is hidden.
2. Opening a card, or the line below the cards, clears the search words. They live outside the URL and would have narrowed the list below the card's number.
3. Choosing another product in the Product filter drops "only this product".
4. The mark reads "Only this product: orders that hold others too are left out." It stands under the product, behind More filters.
5. With 500 cards and still more, the view says "Only the 500 products with the most orders are shown."
6. A line without a product counts as a different product (see above), so an order is always in one group or in `mixedOrders`.
7. The "Views" button stays in the By SKU view. A view saved there opens the list (spec 0020 AC-18 stores no view).
8. Changing the switch replaces the history entry, as every filter does. A card is a link, so Back returns to the cards.
9. No line reads `removed_at`: spec 0028 was not on `main`. If it merges second it adds the filter here (edit E5).
