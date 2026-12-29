# Verify: address and item edits (spec 0028)

**Date**: 2026-12-29 · **Branch**: `phase-1/0028-address-item-edits` · **Verdict**: PASS here; Q1 waits for Ayaz, and the full suites run on GitHub

Checked by the builder on Windows 11 against a real PostgreSQL and the built app (API, worker and web, Chromium). All people and shops are made up. Migration 0019, one new route (`PUT /api/v1/orders/:id/lines`), one widened (`PUT /api/v1/orders/:id/ship-to`).

**Waits for Ayaz (Q1)**: section 3 of migration 0019 gives `app.stock_reservation_differences` (3a) and `app.reservation_guard` (3b) new bodies. Only `removed_at IS NULL` is added; names, arguments, owner, grants and `search_path` stay. Without 3a the nightly check reports every order with a removed line. 3b is a guard only and can be left out.

Test files, by short name: **W** `apps/web/e2e/order-edit.spec.ts`, **C** `apps/web/e2e/order-complete.spec.ts` (browser), **E** `apps/api/src/orders/order-edit.e2e.test.ts`, **D** `packages/db/src/orders/edits.test.ts`, **R** `packages/db/src/stock/reservations.test.ts`, **L** `apps/api/src/orders/live-lines.test.ts`, **F** `packages/db/src/auth-schema.test.ts`, **U** `apps/web/lib/order-edit.test.ts` and `order-items.test.ts`. **Live**: requests to the running app through the web's port, and SQL on its database.

| AC | Evidence |
| --- | --- |
| AC-1 | D: every status has its answer, for the address and for the items. E: Processing and the two shipped statuses answer their codes and words; admin, supervisor and client admin may edit |
| AC-2 | D: a complete address is replaced for every source, `channel_address_hash` (set by hand) is left alone; the country is the warehouse's; from another country into it the order leaves "Outside our area". W: Ready order, the city and ZIP change |
| AC-3 | D, E: kept, resized, added and removed in one save; another client's or an archived product, a product twice, an unknown line, an empty list and a store order are refused. Live: a new product 200, another client's `404 SKU_NOT_FOUND`, an empty list `422` |
| AC-4 | L: every source file that reads the lines is listed with its count, and asks for live ones. F: so does every SQL function. E: a removed line is gone from the drawer, the list and the Product filter; the row shows the lowest live line. W: line 1 removed, the row and drawer show line 2. Live: line 1 `removed`, line 2 live. By SKU (E5, after spec 0027 merged): `order-by-sku.e2e.test.ts` shows a mixed order that loses a line in its product's group and out of the other product's lists |
| AC-5 | D: one event with `changed_parts`, one version, audit with counts, `order.edited`; a save that changes nothing writes nothing; the second of two gets the conflict; one key is one save. Live: the same key twice, both 200 at version 3, one event `{lines}`, one audit row `{added 1, removed 1, quantityChanged 0}`, one `order.edited`; the old version `409 ORDER_VERSION_CONFLICT`. W: "Address changed.", "Items changed.", the latter also for the client |
| AC-6 | R: 1 raised to 3 with one unit free waits, holds nothing and keeps its place; a removed line gives its units back; on hold it gets its stock at the release; the database refuses a reservation for a removed line. W: 2 raised to 7 with 3 there: "Not enough stock", "Needs 7, 3 available". Live: `app.stock_reservation_differences()` finds nothing after the edits |
| AC-7 | D: the earlier address is kept nowhere; removed lines stay |
| AC-8 | D: a store's list goes through `changeOrderLines` as the system, without a version, matched by `source_line_id`, also with no product; an empty list and the other statuses are refused |
| AC-9 | W: both buttons, one form at a time, the stock warning only where we keep stock, a wrong quantity said at its field, "Change items in the store", a lost answer leaves only "Check again" with the same key and body, someone else's change is shown and not undone. No serious axe issue and nothing cut off at 1280 and 390 px, light and dark; I looked at the pictures |
| AC-10 | E: operator, finance and client viewer 403; another client's and another org's order the same 404 as none. W: operator and viewer see neither button. Live: operator 403, unknown order 404 |

W and C also search the API's log for the typed names and streets, and find none.

## Speed of the list

My first version joined the first live line with a subquery, and that made a search slower. Now the line is read only for the orders of the page. `orders-queue.perf.test.ts`, supervisor of 20 clients, on this laptop:

| Call | `main` | First version | Now |
| --- | --- | --- | --- |
| Search word of 1 in 7 (limit 2,000 ms) | 2,700 to 2,770 ms | 4,160 to 4,210 ms | 1,420 to 1,440 ms |
| `skuId` | 1,830 to 1,960 ms (79,150 orders read) | 1,430 to 2,190 ms (53,030 or 79,130 read) | 1,150 to 1,180 ms (51,950 read) or 1,750 to 1,780 ms (79,150 read) |

Postgres chooses between two plans for `skuId`, on `main` too, so its rows differ in the orders read. Both use `order_lines_sku_idx`, now partial on live lines. The test passes on this laptop now, which `main` does not.

## Results on this branch

| What | Result |
| --- | --- |
| Typecheck, lint, format check, knip, script tests (whole repository), `check-migrations` | clean |
| `packages/db`, all | 495 passed |
| `packages/domain`, `packages/shared`, `apps/web` unit tests, all | 338, 20 and 823 passed |
| `apps/worker`, all | 107 passed |
| `apps/api` `src/orders`, with the speed test | 187 passed, 1 todo |
| `apps/api`, all, before the speed fix | 798 passed, 10 failed: 9 backup tests that need `pg_dump`, which this laptop does not have, and the speed test above |
| Browser, whole files with the sign in setup: `order-edit`, `order-complete`, `order-drawer` | 61 passed |
| Browser: `manual-order`, `orders-queue`, `stock-reservation`, `holds-cancels` | 95 passed |
| Browser: `store-connect`, on its own | 17 passed |

Again after the rebase on `main` 78fe32f and the fixes of the review: `packages/db` 497 passed (one of them for the last commit, review minor 1), worker 107, `apps/web` unit 832, `apps/api` `src/orders` and `src/channels` 216 passed and 1 todo, and the browser files `order-edit`, `order-complete` and `by-sku` 48 passed. Typecheck, lint, format check and knip clean.

`store-connect` failed first, in one run with `manual-order`: both make a client with the code `MAPLE`, on `main` too. The four shards on GitHub keep them apart.

In an early full run `packages/db/src/channels/channels.test.ts`, "a refused renewal takes the pair that was saved meanwhile", failed once. It passed in every run since. I did not find the cause; this branch does not touch that code.

Not run: the full browser suite, `apps/api` as a whole after the speed fix, another browser, a real phone, an order from a real shop.

## Tests of spec 0019 that change on purpose

- `ADDRESS_ALREADY_COMPLETE` is gone: a complete address is now replaced (D, E, U).
- `order.address_replaced` is `order.address_changed` in new rows; the old name stays in the registry.
- `ORDER_NOT_EDITABLE` is `ORDER_IN_PROCESS` for Processing and `ORDER_HAS_ACTIVE_LABEL` for the shipped ones; Ready and Awaiting stock accept an address.
- The history says "Address changed." where it said "Order updated."
- "Fix address" and "Add address" are "Edit address", also on a complete order (C, `order-drawer.test.tsx`).
- C, "an order that changed meanwhile": someone else's new address no longer closes the form, it warns. A cancelled order closes it.
- `orders.e2e.test.ts`: an order that lost its first line shows the next one (E4).

## Differences from the spec

1. `changeOrderLines(tx, input)` takes no `dp`: it reads and writes nothing that is encrypted.
2. For the system a known source line changes only its quantity. Its product, title and codes are left to the store's mapping. The system's list for a manual or CSV order is an error.
3. `matchOrderLine` still works in New and On hold only, answers `ORDER_NOT_EDITABLE` otherwise, and its event has no `changed_parts`, so it reads "Order updated." (E7).
4. "Edit address" is the one label, whatever the address misses.
5. If someone else changed the same part meanwhile, the address form keeps what was typed and warns; the items form starts again from the order's lines.
6. An address that can't be read counts as changed in every field.
7. The stock warning shows only for a client whose stock we keep.
8. "Change items in the store" shows only to people who may edit, on an order that can still be edited.
9. The form checks an address by the United States' rules before it is sent, as before; the server uses the warehouse's country.
