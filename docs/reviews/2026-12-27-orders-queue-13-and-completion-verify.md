# Verify: orders queue slices 1 and 3 (spec 0020), completing an order slice 2 (spec 0019)

**Date**: 2026-12-27 · **Branch**: `phase-1/0020-0019-queue-and-completion` · **Verdict**: PASS for what these slices own

Checked by the builder against the running app (built web and API, a fresh database per run) and by tests. All people and shops are made up. Not part of this change: spec 0020 slice 4 (saved views, the selection rules, the 200,000 row speed run).

Test files, named by their short names below: **Q-API** `apps/api/src/orders/orders-queue.e2e.test.ts`, **O-API** `orders.e2e.test.ts`, **Q-WEB** `apps/web/lib/order-queue.test.ts` and `orders.test.ts`, **Q-E2E** `apps/web/e2e/orders-queue.spec.ts`, **C-E2E** `order-complete.spec.ts`, **M-E2E** `manual-order.spec.ts`, **D-E2E** `order-drawer.spec.ts`.

## Spec 0020

| AC | Evidence |
| --- | --- |
| AC-1 | Q-API: one order in each of the ten statuses, each tab returns exactly its own; `tab=shipping` is `422` at `tab`. `queue.test.ts` pins the map |
| AC-2 | Q-API: five orders with one placed time page without a gap or a repeat, oldest first on the two work tabs, newest first on the others |
| AC-3 | Q-E2E: four tabs, their links keep the filters, both empty states. M-E2E and D-E2E still pass with the new order of the list |
| AC-4 | Q-API: reason and time of a held order, the same for staff and its client; null on every other status |
| AC-5 | Q-API: counts equal the rows per role, with and without `clientId`. Q-E2E: "Ready to ship 2" over two rows |
| AC-6 | Q-API: each filter alone and all together; eight bad values are `422` at their own parameter; ids of nobody and of another client give an empty list |
| AC-7 | Q-API: Sunday 23:30 and Monday 00:30, both days of 2027 when the clocks change, the first of a month and of a quarter, UTC a day ahead of New York, another zone, and no default warehouse; each with an order one second before and after the start |
| AC-8 | Q-API: order, archived stores and clients, the cap of 500 with `truncated`; each role's own stores |
| AC-9 | Q-E2E: Search, time range and Store in the row; Status (All orders only) and Product behind More filters with its number; Clear all; the client led store names; the disabled Product filter |
| AC-10 | Q-WEB: one URL per state, unknown values dropped, `status` ignored elsewhere. Q-E2E: a reload keeps each filter, a changed filter adds no history entry, a foreign store and product are dropped with the pick |
| AC-11 | Q-API: 22 typed texts against stored orders, each kind through the route. `queue.test.ts`: the order number candidates |
| AC-12 | Q-API: inside the tab and each filter, in the tab's order, paged; ten wrong bodies are `422` at their field and never repeat the words; nothing is written |
| AC-13 | Q-API: finance finds by number only, its result is masked, and no log line holds the words. Q-E2E: no request URL, no storage, cookie or history entry holds them; gone after a reload; the API's own log file holds none |
| AC-14 | Built with slice 2 (#139); Q-API finds an order by its company through the route |
| AC-15 | Q-E2E: the hint per role, Enter at once, the words stay over a tab, the sentence about whole words, "Search all orders" and "Clear all" |
| AC-16 | Built with slice 2 (#139) |
| AC-17 to AC-20 | Slice 4, not built. Q-E2E already proves that no tab shows a checkbox |
| AC-21 | Only the plain client predicate (`inScope`) and the call through `app.orders_by_name_words`. The speed run is slice 4 and was **not run** |
| AC-22 | Q-API: six roles over two orgs and two warehouses on the list, counts, stores and search; `401` signed out; `counts`, `stores` and `search` are not taken for an id; no order, event, outbox or audit row written |
| AC-23 | Q-E2E: axe clean and no sideways page scroll in both themes at 1280, 768 and 390 px, for the list, the open More filters, an empty search and On hold. The Views menu is slice 4 |
| AC-24 | The parts of slices 1 and 3; the saved view part is slice 4 |
| AC-25 | No migration, variable, action, event or queue; `pnpm knip` clean; the policy snapshot is unchanged |

## Spec 0019, slice 2

| AC | Evidence |
| --- | --- |
| AC-12 | `order-edit.test.ts` (which opener shows when), `order-drawer.test.tsx`; C-E2E: an operator sees no opener |
| AC-13 | C-E2E: the form is filled with what is stored, a missing and a short ZIP show at the field with nothing sent |
| AC-14 | C-E2E: the search, "Already on this order", no result, the confirm step with its words. M-E2E: the New order form works as before with the shared picker |
| AC-15 | C-E2E: a lost answer, "Check again" with the same key and body, a changed order, an ended session, a close while saving |
| AC-16 | C-E2E: the toasts, the list behind follows without a reload. `order-edit.test.ts`: each case of `editSavedToast` |
| AC-17 | M-E2E: the new last sentences of the warning |
| AC-18 | C-E2E: the whole walk for a shipping only client and one with stock control, the client admin, axe in both themes at 1280 and 390 px |
| AC-19 | Nothing under `packages/db` changed here; `pnpm knip` clean |

## Worth knowing

- A search of more than eight words is refused by the API. The page says "Search for up to 8 words at a time." instead of an error; the spec gives no words for it.
- Finance may type more than eight words: nothing is read as a name for it, so nothing is refused.
- At 768 px the Orders table scrolls sideways inside its own frame; the page does not.
