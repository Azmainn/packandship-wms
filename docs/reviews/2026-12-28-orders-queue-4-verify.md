# Verify: orders queue slice 4, saved views and the proofs (spec 0020)

**Date**: 2026-12-28 · **Branch**: `phase-1/0020-saved-views` · **Verdict**: PASS for what this slice owns

Checked by the builder against the running app (built web and API, a fresh database) and by tests. All people and shops are made up. Slices 1 to 3 have their own ledger: [2026-12-27](2026-12-27-orders-queue-13-and-completion-verify.md).

Test files: **V-API** `apps/api/src/orders/order-views.e2e.test.ts`, **PERF** `orders-queue.perf.test.ts`, **Q-API** `orders-queue.e2e.test.ts`, **Q-WEB** `apps/web/lib/order-queue.test.ts`, **P-WEB** `apps/web/components/app/orders-panel.test.tsx`, **Q-E2E** `apps/web/e2e/orders-queue.spec.ts`.

| AC | Evidence |
| --- | --- |
| AC-17 | V-API: save, list by name ignoring case, rename, update, delete (`204`, then `404`); a name taken in other letters is `409 VIEW_NAME_TAKEN`; two saves at once at 19 give one `201` and one `409 VIEW_LIMIT_REACHED`; no order, event, outbox or audit row |
| AC-18 | V-API: 16 wrong bodies are `422` at their field on both writes, `text` in `params` among them; a stored tab, client, range or status that no longer parses is dropped and the rest comes back with `200` |
| AC-19 | Q-E2E: a view saved, every part changed (pick, tab, each filter, words), then opened: the same URL, pick and rows, also after a reload; rename, update, delete with its question; a client that is gone with its toast; a lost answer says "The view may not be saved." after one request and the list reads again; 20 views; the body of the save holds no search word. Q-WEB: the pure rules |
| AC-20 | Q-WEB: a selection stays over pages and is empty after a change of tab, store, range, status, product, words or pick; the cap is 100. P-WEB: no action, no checkbox and no bulk bar; one action, both, with "order". Q-E2E: no tab shows a checkbox |
| AC-21 | PERF: every call under 2 seconds and no sequential scan on `orders`. Numbers below |
| AC-22 | V-API: six roles and a second org, each reads its own views only, `404` on every other person's, `401` signed out, an `userId` in a body is `422`. Q-API: the role table on the other routes (slices 1 and 3) |
| AC-23 | Q-E2E: the open Views menu and the name dialog pass axe in both themes at 1280, 768 and 390 px with no sideways page scroll; every button of the menu is at least 44 px high on a phone |
| AC-24 | Q-E2E: the saved view part, and that finance sees none of the admin's views |
| AC-25 | No migration, variable, action, event, queue or permission row; `pnpm knip` clean |

## Speed at pilot size (AC-21)

200,000 orders, 500,000 lines, 20 clients, 40 stores, on an 8 GB Mac with Postgres 16, as `pns_app` through `OrdersService`: the queries, row level security and the decryption of one page. Every order is stored encrypted with its real search keys. The slowest of three calls, in ms:

| Call | Admin | Supervisor, 20 clients | Client admin, small client |
| --- | --- | --- | --- |
| Ready to ship / On hold / Shipped / All orders | 48 / 17 / 25 / 16 | 19 / 24 / 20 / 20 | 5 / 6 / 15 / 15 |
| Client / store / month | 14 / 9 / 10 | 19 / 18 / 18 | 14 / 28 / 7 |
| One status / two statuses | 11 / 17 | 20 / 19 | 6 / 13 |
| Product | 296 | 727 | 8 |
| Search: number / email | 11 / 5 | 94 / 7 | 5 / 7 |
| Search: a common first name (1 in 50) | 121 | 325 | 28 |
| Search: a rare name | 7 | 7 | 6 |
| Search: a word in 1 of 7 orders ("LLC") | 544 | **1,824** | 143 |
| Search: a ZIP that 1 in 40 share / its city | 17 / 13 | 55 / 39 | 7 / 6 |
| Counts | 5 | 16 | 1 |

The one near miss: "LLC" alone, for a supervisor of 20 clients, finds 28,594 orders. The rule `app.client_visible` reads the list of clients again for every one of them, twice (in `app.orders_by_name_words` and in the row level security of `orders`). It passes, with little room on a slower machine. Making that rule cheaper needs a migration of its own.

## Differs from the spec

- `apps/web/app/(app)/orders/page.tsx` passes `permissions` to `OrdersPanel` (one line, allowed by the main session): `bulkActionsFor` needs them.
- `orders-panel.test.tsx` is a new file for the test AC-20 asks for.
- The Views button waits until the caller's clients are loaded: before that a view of a client could look gone.
- With two views of the same content the button names the first one.
- The speed test has no notes on its orders, so the read of the latest note finds nothing.
