# Verify: stock ledger and opening stock, slice 1 (feature 14, spec 0017)

**Date**: 26 Dec 2026 · **Branch**: `phase-1/0017-stock-1`, on slice 1 of spec 0016 (`3709d15`), which sits on `main` at `151d112` · **By**: builder agent (Opus 5.6)
**Contract**: [spec 0017](../specs/0017-stock-ledger-opening-stock/index.md), slice 1.
**Verdict**: tasks 1 to 7 PASS. Both reviews of the whole slice are in, and their last points are fixed.

The migration is `0012_stock_ledger`, made again on top of `0011_client_store_rules`: the SQL that was reviewed plus one index, on `stock_balances (location_id)`.

"Db test" is `packages/db/src/stock/stock.test.ts` (48 tests on PostgreSQL 16; stock is posted as `pns_app`, under scopes that list clients). "API test" is `apps/api/src/stock/stock.e2e.test.ts` (21 tests on the real API). "Browser test" is `apps/web/e2e/stock.spec.ts` (26 tests). "Clients test" is the block `spec 0017 AC-19` in `apps/api/src/clients/client-management.e2e.test.ts` (10 tests on the real API). "Live" is a script and SQL run by hand against the kept browser stack (`E2E_KEEP=1`, offset 20).

## Evidence ledger

| AC | Check | Where | Result |
| --- | --- | --- | --- |
| 1 | Tables with row level security, policies and grants in one migration | `schema.test.ts`, `rls.test.ts` | `locations` is an org table, the other two are client owned; grants pinned: `SELECT`, `SELECT` and `INSERT`, `SELECT` |
| 1 | A location for every warehouse that exists | `migrations.test.ts` | three warehouses in two orgs, stopped before this migration, each get one `GENERAL` in their own org |
| 1 | A fresh database, and an upgrade from the state of `main` | live SQL | both give the same schema (`pg_dump -s`, no difference); the upgrade gave each of two warehouses its location |
| 1 | The seed gives the same, once | db test `the migration's location shape…` | one row after two runs |
| 2 | What the database refuses by itself | db tests `AC-2` | 12 statements give `permission denied` (`UPDATE`, `DELETE`, `TRUNCATE` on the ledger; every write on balances and locations); a forged actor `42501`; another client's product or org's location `23503`; 23 broken rules, each by the name of its check; a second opening and a used key `23505`; the relay login holds nothing |
| 2 | Isolation | db test `another client's scope reads no movement…` | another client, no client, another org, and another org naming this client: 0 rows |
| 3 | The trigger | db tests `AC-3` | the first movement makes the balance, later ones add and subtract; too much out fails the check and undoes the transaction; out of a place that never held it gives `PS001`; 100 raw inserts at once lose none |
| 4 | All or nothing | db tests `a caller that catches…` | a refusal after the inserts is caught, an audit row is committed, and there is no movement, balance or event |
| 4 | One writer | db test `nothing outside packages/db/src/stock…` | only `post.ts` inserts; the pattern is checked against five ways to write it |
| 5 | Repeats | db and API tests `AC-5` | same key and content `200` with the first result and nothing written, in capitals and after the client was archived; 9 other contents `409`; missing or malformed header `422` at `idempotency-key`; 20 at once give one `201`, nineteen `200`, one movement, one audit row, one event |
| 6 | Lock order | db tests, 50 pairs of posts in opposite order; 50 pairs of transactions that post twice | no deadlock; the second kind locks all its products first, and deadlocks without that |
| 6, 11 | Never below zero | db tests | two removals for the last units, 20 times: one passes, the other is told 3 are left; two lines that add up to too much are refused; 120 mixed posts at once end at exactly the sum of those that passed |
| 7 | Refusals | db and API tests `AC-7` | client missing, hidden, of another org `404`; archived by either mark, shipping only `409`; product missing, hidden, another client's `404`, archived `409`, each with its line; onboarding, active and paused accepted; ids in capitals find their rows |
| 8 | Opening stock | API tests `AC-8`; live SQL | `201 { repeated: false, lineCount: 3, unitCount: 6000 }`; three movements at the warehouse's default location, one audit row, three events; 200 products in one post; seven broken bodies `422` naming the field |
| 9 | Once per product | db and API tests `AC-9` | refused after an opening, after a correction (also at zero on hand), and twice in one post; two at once give one and one, 20 times; an opening that waits for a correction in flight then sees it |
| 10 | Rules of a correction (route in slice 2) | `packages/domain/src/stock/stock.test.ts` | each reason with each direction; `other` needs a note; 501 characters refused |
| 12, 24 | Roles, for these three endpoints | API tests `AC-12 and AC-24` | the role table: who lists what, `404` for the rest with no audit row; admin, supervisor and operator post for clients in scope; the other three `403`, one `authz.denied` row, nothing else; forged body keys `422`; signed out `401` |
| 13 | List | API tests `AC-13`; live plan | archived products and clients and shipping only clients left out; search by code, name and whole live barcode; `uncounted`; rows that share a time page with none skipped |
| 14 | One product | API test | still answers when archived or shipping only, with `postable: false` |
| 15 | Answer shape and index (route in slice 2) | `packages/shared/src/stock.ts`, migration | in place |
| 16 | Registries, no values | registry test; live SQL and API log | 0 audit rows, events or log lines hold a code or a name; `stock.changed` is marked sent and makes no job |
| 17 | Ledger equals balances | `expectLedgerMatches` after every db and API stock test; db test `AC-17`; live SQL | a balance raised, deleted or invented by hand is found; the relay may run the function, the app login may not; 0 differences after the browser walk. The nightly job is slice 2 |
| 18 | A post against a change to its client | db tests `the post waits for the command…` | a held archive and a held switch: the post is seen waiting, then fails with `CLIENT_ARCHIVED` or `CLIENT_SHIPPING_ONLY` and leaves nothing. The clients test repeats it with the real archive and the real edit |
| 20 | For feature 18 | db tests `AC-20` | rows by id, and a post waits for the lock; only sellable places of that warehouse count |
| 21 | Stock tab | browser test; live | [light](evidence/2026-12-26-stock-1/stock-1280-light.webp), [dark](evidence/2026-12-26-stock-1/stock-1280-dark.webp), [390 px](evidence/2026-12-26-stock-1/stock-390-light.webp), [390 px dark](evidence/2026-12-26-stock-1/stock-390-dark.webp); "Not counted" in grey; `?q=`; no Client column for one client; on a phone the code and the number sit under the name and both columns are hidden. The name is not a link yet: its drawer is slice 2 |
| 22 | Opening stock page | browser test; live | [error](evidence/2026-12-26-stock-1/opening-error-1280-light.webp) ([390 px](evidence/2026-12-26-stock-1/opening-error-390-light.webp)), [review](evidence/2026-12-26-stock-1/opening-confirm-1280-light.webp) ([390 px dark](evidence/2026-12-26-stock-1/opening-confirm-390-dark.webp)), [refused](evidence/2026-12-26-stock-1/opening-refused-1280-light.webp) ([390 px](evidence/2026-12-26-stock-1/opening-refused-390-light.webp)); search and Load more keep what was typed; 201 products disable the button and the footer says how many fields to empty ([203](evidence/2026-12-26-stock-1/opening-over-200-1280-light.webp), [390 px](evidence/2026-12-26-stock-1/opening-over-200-390-light.webp)); not found for a client admin |
| 22 | No answer | browser test (the web's 30 seconds cut to 2) | the dialog stays, nothing is sent by itself, the second try sends the same key and body, and the product has its units once. The same after the dialog was closed in between: the page says these counts may be saved already ([light](evidence/2026-12-26-stock-1/opening-no-answer-1280-light.webp), [390 px dark](evidence/2026-12-26-stock-1/opening-no-answer-390-dark.webp)), and pressing again finds the first save. An answer that proves nothing was saved takes that line away; a `429` does not |
| 22 | Counted by someone else meanwhile | browser tests | the reason shows once, beside each product; one press leaves out all that have a count, asked from the server for each filled in product, and says how many ([after](evidence/2026-12-26-stock-1/opening-left-out-1280-light.webp)) |
| 22 | Counts for two clients | browser test `saving one client keeps…` | saving Acme keeps the page, moves to Bolt with its count still typed, and says so; saving Bolt then opens the Stock tab |
| 22 | The session ends meanwhile | browser tests | typed counts stay on screen, also through a reconnect; with none typed, or once the last is emptied, the page goes to sign in; a second try says nothing about the first |
| 22 | The person left | browser test | they stay on the page they went to, and a toast tells them |
| 21, 22 | Axe | browser test | no serious or critical issue on both pages and the dialog, light and dark, 1280 and 390 px; no sideways scroll |
| 19 | Archive, and the switch to shipping only, with stock on hand | clients test `both are refused…` | `409 CLIENT_HAS_STOCK` with the number of products (2 of 3, one of them in two places; a product at zero and another client's stock don't count); nothing of the edit is saved; stock in quarantine counts; at zero both go through |
| 19 | Open orders first | clients test | `CLIENT_HAS_OPEN_ORDERS` when both apply |
| 19 | Other changes don't look at stock | clients test | a rename, activate, pause, resume, restore, and the switch back to stock control |
| 19 | Who hears about it | clients test | the five other roles `403` without a count, another org's admin the same `404`; nothing written |
| 18, 19 | A post in flight, then the command | clients test, both commands | the real request waits, then `409 CLIENT_HAS_STOCK`; the post keeps its movement |
| 18, 19 | The command in flight, then a post | clients test, both commands | the real post waits, then `409 CLIENT_ARCHIVED` or `CLIENT_SHIPPING_ONLY`, no movement |
| 19 | 60 times at the same moment | clients test, both commands | always one of the two outcomes |
| 19 | The screens | unit test of `clientEditErrors`; browser test `the admin can neither archive A…`; live | the message in the [archive dialog](evidence/2026-12-26-stock-1/client-archive-refused-1280-light.webp) ([390 px](evidence/2026-12-26-stock-1/client-archive-refused-390-light.webp)) and under [Shipping only](evidence/2026-12-26-stock-1/client-switch-refused-1280-light.webp) ([390 px dark](evidence/2026-12-26-stock-1/client-switch-refused-390-dark.webp)) |

The browser console showed only the refusals these checks caused on purpose.

## Each rule taken out

18 rules were removed one at a time and the db test run again. Every removal made a test fail.

| Taken out | Tests that fail |
| --- | --- |
| The product lock | 3: the number told to the second removal, an opening against a correction in flight, the lock itself |
| The product lock and the order of the inserts | 5, among them the 50 opposite pairs and the 120 mixed posts (deadlock) |
| The order of the locks (as sent) | 2, the 120 mixed posts among them (deadlock) |
| The lock on the request key | 2: both runs of 20 requests with one key |
| Comparing a repeat's content | 1 |
| The savepoint | 2: both caught refusals |
| The second read of the client | 4: all of AC-18 |
| The stock check in `postStock` | 1 |
| The check on the balance | 1 |
| Both of those | 4 |
| Adding in the trigger (it overwrites instead) | 37 |
| The trigger | 41 |
| "The app may not write a balance" | 1 |
| "The app may not change a movement" | 1 |
| The unique request key | 2 |
| The foreign key to the client | 4: all of AC-18 |
| The opening check in `postStock` | 2 |
| The actor in the insert policy | 1 |

For AC-19, two parts were taken out of the client commands. With the client row locked `FOR NO KEY UPDATE`, six of the ten clients tests fail, all of them races. With the count left out of the archive, three fail.

No lock or race test failed with the rules in place, and none was retried or loosened.

## Found during verify

- Fixed: with 50,000 products and 40,000 movements, one page of the list read the whole ledger to say which products are counted. It now looks each listed product up in the index. One client's page went from 32 ms to 0.5 ms, uncounted from 33 ms to 1.9 ms, all clients from 82 ms to 47 ms (the last still sorts every product, as the Products list does).
- Added beside the spec: the notice of a refused product, or of a wrong quantity, has a "Leave it out" button. Its row can be gone from the list by then, and its quantity could not be emptied any other way, so every later try would be refused too.
- Added beside the spec: "Review and post" with a wrong quantity names the codes, because the field may be hidden by a search.
- A product refused with `404` shows "Product not found" in the dialog without naming it. The spec sends only a `409` to the row.

## Full runs (first round, `da7e689`)

- `pnpm run ci`: exit 0. Integration tests ran on PostgreSQL 16; only `launch.test.ts` (2 tests) skips on a Mac.
- `pnpm e2e` (offset 20): 143 passed, exit 0.
- Two earlier runs failed, and both causes are known. The first CI run missed the two new functions in the pinned list of `auth-schema.test.ts`, now added. In the same run three files (`auth-schema`, `rls`, `schema`) passed the 30 seconds they have to drop their database: PostgreSQL's log shows two checkpoints of 21 and 23 seconds back to back on this Mac's disk, and similar ones the evening before. Those time limits were not changed. One browser run searched before the Stock tab had opened; the test now waits for its address. The product of that run was posted once, with its 5 units.

## Fix round after the reviews (26 Dec 2026)

The findings and their outcomes are in [the review](2026-12-26-stock-1.md). Ayaz approved four screen changes the same day: no SKU column on phones, no "Correct it instead." until corrections exist, the full refusal only beside the product, and "Save" where the page said "Post".

Each new test was seen to fail first. Four of the six browser tests failed on the reviewed page (with only its words changed) for the defect itself. The lost answer and the two client tests stopped there at new wording, so they, and the hidden phone column, were checked again on the new page with each fix taken out: no save found again, client A's notice under client B, the SKU column visible. The two db tests failed with a deadlock and with `23505`.

Full runs after the round: `pnpm run ci` exit 0 (db 220 tests, api 333, web 514, domain 187, worker 39, shared 15, email 5; 2 skipped as before), `pnpm e2e` 150 passed, exit 0.

After the re-review (same day): `pnpm run ci` exit 0 (db 220, api 334, web 517, domain 187, worker 39, shared 15, email 5; the same 2 skipped), `pnpm e2e` 151 passed, exit 0.

## After the rebase and task 7

`pnpm run ci` exit 0 (db 226 tests, api 377, web 546, domain 198, worker 39, shared 17, email 5; the same 2 skipped), `pnpm e2e` (offset 20) 174 passed, exit 0.

The one conflict was the list of names in `packages/domain/src/browser.test.ts`: both sides' names stay. One db test case went: a client with only `archived_at` set can no longer exist (`clients_archived_agree`, migration 0011).

## Last round

`pnpm run ci` exit 0 (db 230 tests, api 482, web 594, domain 207, worker 39, shared 17, email 5; the same 2 skipped), `pnpm e2e` (offset 20) 214 passed, exit 0. The secret scan of CI (`gitleaks`, `151d112..HEAD`) found nothing. Three of the four new browser tests failed on the code before them; the fourth, "with nothing typed", held already and must stay so.

The rebase had three conflicts, each because both sides added lines, and both sides stay: `packages/domain/src/browser.ts` with its test, and `apps/api/src/app.module.ts`. The hint under Shipping only now names stock too (Ayaz, 26 Dec 2026).

## What is left

- Until slice 2 there is no way to take stock off on screen, so a client with stock can't be archived or switched at all, though the message says to remove it first.
- One shared helper each for the search field and the product search, with the Products list (files of spec 0014).
- Slice 2: the correction and history routes, the drawer, the nightly job and its runbook, the rest of AC-24 and AC-25. Until then a wrong first count can't be corrected on screen.
