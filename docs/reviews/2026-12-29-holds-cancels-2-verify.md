# Verify: holds and cancellations, PR 2 (spec 0023, build plan tasks 3 to 5)

**Date**: 2026-12-29 · **Branch**: `phase-1/0023-holds-cancels-2` · **Verdict**: PASS; the full suites run on GitHub

Checked by the builder on Windows 11 against a real PostgreSQL and the built app (API and web, Chromium). All people are made up. No migration, no new route.

Test files, named by their short names below: **W** `apps/web/e2e/holds-cancels.spec.ts` (browser), **U** `apps/web/lib/order-actions.test.ts`, **Q** `apps/web/lib/order-queue.test.ts`, **E** `apps/api/src/orders/order-actions.e2e.test.ts`, **H** `packages/domain/src/orders/holds.test.ts`. The server side of AC-1 to AC-7, AC-11 and AC-13 is PR 1's (`2026-12-28-holds-cancels-1-verify.md`); E still passes whole.

| AC | Evidence |
| --- | --- |
| AC-1 | PR 1. On screen, U: each role gets only the actions it holds |
| AC-2 | W: an operator holds an order. No reason, or Other without a note, is said at its field, which takes the focus; six reasons, "Cancellation requested" is not one; "Show to client" starts off and the dialog says who reads the note; the drawer shows the hold and its note |
| AC-3 | W: the order was released and held again behind the dialog: "This order changed since you opened it. Check it and try again.", the dialog shows the new hold and keeps the typed note. Then the client asked to cancel: the release is refused with Ayaz's words, and the drawer shows only the two answers. A plain release goes to Ready to ship with the "OK to dispatch" note |
| AC-4 | W: a cancel without a reason is refused at the field; with one the order is Cancelled, once |
| AC-5 | W: a client admin asks in their own words; afterwards there is no button to ask again |
| AC-6 | W: a confirm without a reason takes the client's words, and the dialog says so before |
| AC-7 | W: the decline dialog names the hold that comes back, before the person decides; that hold is back; the client reads "Cancellation declined: (reason)". U: without an earlier hold the dialog says the order is released |
| AC-8 | E: an order held by each path is not on Ready to ship nor in its count. The label purchase is an `it.todo` for Phase 2; By SKU is spec 0027's own test |
| AC-9 | W: reason, age and holder on the On hold tab; "Overdue" at 30 hours, not on a new hold; the client reads "Pack and Ship", never the person. H: the border of 24 hours. E: `hold.by` by role (staff by name; to a client the organization, without a user id), the system's hold, another client's and another org's orders in nobody else's list |
| AC-10 | W: "2 held, 1 could not be held" with the reason; "2 released" as a toast; an open request may be picked and is refused in Ayaz's words, beside "Changed since the list was loaded"; "Try the rest again" sends the same key and body (the first answer, with the faults, is made up in the browser; the real one is PR 1's test in E). Q: Hold on Ready to ship and All orders, Release on On hold, at most 100. E: the list's `orderVersion` is the one a bulk release takes. The bulk hold of 100 with 97 and 3 is PR 1's test in E |
| AC-11 | W: the answer to a cancel is lost; "Check again" sends the same key and body, and there is one `cancel` event |
| AC-12 | W: the footer's buttons for operator, supervisor and client admin, on hold, ready, with a request and cancelled. U: every role and status; the line "This does not cancel the order in the store" for a store order (unit test only: the browser stack has no store order). `manual-order.spec.ts`: the warning without its last sentence |
| AC-13 | PR 1's tests in E; the new list fields by role, client and org are under AC-9 |

Also checked in W: axe finds nothing serious and nothing is cut off, at 1280 and 390 px, light and dark; the API's log holds no word that was typed. I looked at the pictures.

Found by the browser tests and fixed: with the checkbox column the All orders table was 24 px too wide at 390 px. On a phone a table with checkboxes now has 8 px beside each cell, and the status reasons wrap. Measured again: no overflow.

## Results on this branch

| What | Result |
| --- | --- |
| Typecheck, lint, format check, knip (whole repository) | clean |
| Browser: `holds-cancels`, `manual-order`, `orders-queue`, `order-complete`, `stock-reservation`, whole files | 109 passed, with the sign in setup |
| Browser: `another-person`, `order-drawer`, whole files | 51 passed, with the sign in setup and one throwaway measuring test (since deleted) |
| `apps/web` unit tests, all | 816 passed |
| `apps/api`: E, `orders-queue.e2e`, `orders.e2e`, 3 workers | 119 passed, 1 todo |
| `packages/domain` unit tests, all | 283 passed |

`order-drawer.spec.ts` "pictures of every state", known to fail on this laptop, passed here.

Not run: the full browser and integration suites, `orders-queue.perf.test.ts`, `packages/db`, `packages/shared`, the worker (GitHub runs them). No other browser than Chromium, no real phone, no order from a real Shopify shop.

## A path outside the builder's row

`packages/domain/src/browser.test.ts`: the list of names the browser may read gained `HOLD_OVERDUE_HOURS` and `isHoldOverdue`, nothing else. The main session agreed before the edit. PR #156 adds names to the same list, so whichever merges second rebases.

## Differences from the spec

1. The buttons say "Cancel order" (the spec: "Cancel") and "Request cancellation", and a dialog closes with "Go back" where "Cancel" could be read as the action.
2. In the bulk answer the order numbers stand under each reason. When all went well there is no list, only a toast ("2 released").
3. After a bulk answer the orders with a fault of ours or not tried stay picked; the others are cleared.
4. A single hold sends no `expectedVersion`, which the route allows.
5. A person who releases an order while a client asks for a cancellation reads Ayaz's sentence after the screen has read the order again: the server's first answer is `ORDER_VERSION_CONFLICT`.
6. A hold by the system reads "System" in the queue, as AC-9 says, and "Automatic" in the drawer, as before.
7. `orderVersion` and `hold.by` are required in the list item, so this web app needs an API of this version or later: deploy the API first.
8. On a phone "Overdue" stands under the hold, and tables with checkboxes have narrower cells.
9. Admins, supervisors and operators now have checkboxes on the Orders table, so `manual-order.spec.ts`, `order-drawer.spec.ts` and `orders-queue.spec.ts` count one column more. One old check that there are no checkboxes is gone, because there now are. In `manual-order.spec.ts` this goes beyond line 343, which the plan names.
