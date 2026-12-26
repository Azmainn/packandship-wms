# Verify: stores of a client, slice 2 (feature 11, spec 0015)

**Date**: 26 Dec 2026 · **Branch**: `phase-1/0015-stores-2`, from `main` at `d61d365` · **By**: builder agent (Opus 5.6)
**Contract**: [spec 0015](../specs/0015-client-store-management/index.md), slice 2 (tasks 12 to 15) and "Changed while building".
**Verdict**: PASS. No migration. Both reviews are in and their points are fixed.

"API test" is `apps/api/src/clients/stores.e2e.test.ts` (26 tests on the real API and PostgreSQL 16). "Browser test" is the group "the stores of a client" in `apps/web/e2e/client-management.spec.ts` (16 tests). "Live" is a script and SQL run by hand against the kept browser stack (`E2E_KEEP=1`, offset 20). Every client, shop and person is made up. Slice 1's evidence is in [its own file](2026-12-25-clients-1-verify.md).

## Evidence ledger

| AC | Check | Where | Result |
| --- | --- | --- | --- |
| 10 | Add a store | API test `keeps the domain of a pasted address…`; browser test | `201` with the client; `https://…/admin` in capitals is stored as the bare domain in lower case; `disconnected`, never synced; one audit row and one event with `{ storeId, channel }` |
| 10 | Bad input | API and domain tests | `422` naming `channel` (manual, missing, unknown), `name` or `shopDomain`; 17 bad domains, among them `a.myshopify.com.evil.example`; nothing is written |
| 10 | A domain that is taken | API tests | by this client, another client, another org or an archived store: `409 SHOP_DOMAIN_TAKEN` with `field` and `sameClient` only; two at once give one `201` and one `409` |
| 10 | 100 stores | API test | `409 STORE_LIMIT_REACHED`, archived ones count, and two at once cannot pass it together |
| 11 | Rename | API and browser tests | any store that is not archived, the manual one too; one audit row naming `name`; the same name writes nothing; an archived store is `409 STORE_ARCHIVED` |
| 11 | The four commands | domain test of the whole table; API test, all 16 pairs | each allowed one: status, `archived_at`, one audit row, one event; each refused one: `409 STORE_STATUS_CONFLICT` with the status, and nothing written |
| 11 | The manual store | API test | all four `409 MANUAL_STORE_FIXED` |
| 11 | Archive with open orders | API test | `409 STORE_HAS_OPEN_ORDERS` with this store's count, 7 of 10 statuses; another store's order does not count; no order row changes, also on a pause and a resume |
| 11 | Archived client, order of the checks | API test | every store endpoint `409 CLIENT_ARCHIVED`, before the manual store's rule |
| 11 | All or nothing | API test | a failure forced at the event leaves the store, the audit log and the outbox as they were |
| 12 | Fixed columns | API test as `pns_app` | client, channel and domain: `permission denied`. No migration in this slice |
| 14 | Roles, all six endpoints | API tests `AC-14` | five roles `403` with one `authz.denied` row per route and nothing else; the admin gets `404` for another org's client and store, another client's store and missing ids; forged keys `422`; signed out `401`; no two factor `403` |
| 14, 16 | Who sees a client's stores | API test | every role reads the stores of clients in its scope, and `404` for the rest |
| 15 | The Stores section | browser and unit tests | "Add store" and a menu per store ([light](evidence/2026-12-26-stores-2/stores-1280-light.webp), [390 px](evidence/2026-12-26-stores-2/stores-390-light.webp)); the menu comes from the domain's table ([active](evidence/2026-12-26-stores-2/menu-active-390-light.webp), [manual](evidence/2026-12-26-stores-2/menu-manual-390-light.webp), [archived](evidence/2026-12-26-stores-2/menu-archived-390-light.webp)) |
| 15 | Add and rename | browser tests | [form](evidence/2026-12-26-stores-2/add-390-light.webp), [errors at their fields](evidence/2026-12-26-stores-2/add-errors-390-light.webp), [on this client](evidence/2026-12-26-stores-2/add-taken-here-390-light.webp), [on another](evidence/2026-12-26-stores-2/add-taken-elsewhere-390-light.webp), [rename](evidence/2026-12-26-stores-2/rename-1280-light.webp); a toast, and the keyboard goes back to the button |
| 15 | The order of the list | unit and browser tests | "Manual and CSV" first, archived stores last, the rest as before |
| 15 | Pause and archive ask | browser tests | [the pause text of the spec](evidence/2026-12-26-stores-2/pause-390-light.webp); [archive](evidence/2026-12-26-stores-2/archive-1280-light.webp), [for a store never connected](evidence/2026-12-26-stores-2/archive-never-connected-390-light.webp), and [its refusal with the count](evidence/2026-12-26-stores-2/archive-refused-390-dark.webp) |
| 15 | No clear answer | browser tests | [the form stays](evidence/2026-12-26-stores-2/add-no-answer-390-light.webp) and nothing is sent by itself; a second try that finds this shop there, under the same name and not archived, closes with "Store added", and under another name the refusal stands; a second archive after a lost answer counts as done; [a pause names itself](evidence/2026-12-26-stores-2/pause-no-answer-390-light.webp); an answer after Back shows as a toast |
| 15 | The session ended after an unclear try | unit test of `api()` for every form; browser test | [no claim about the first try](evidence/2026-12-26-stores-2/add-session-ended-390-light.webp) |
| 15 | What is typed stays | browser tests | also when a read finds the client gone, or the session ended |
| 15 | An archived client | browser test | [no store action](evidence/2026-12-26-stores-2/client-archived-390-dark.webp) |
| 16 | Labels | unit and browser tests | never synced: "Not connected", grey; synced before: "Disconnected", red; the manual store shows no last sync |
| 16 | Read only | browser test as the client's user | [no control](evidence/2026-12-26-stores-2/read-only-390-dark.webp) but Close |
| 17 | The thread, second half | browser test | add ("Not connected"), rename, archive, restore; axe finds nothing serious in the drawer, menu, question and forms, light and dark, 1280 and 390 px |
| 18 | Registries, no values | registry tests; API and browser tests; live SQL and API log | 0 audit rows, events or store log lines hold a name or a domain; an API test compares the four whole log lines of a thread |
| 19 | A store archive or pause against `importOrder` | API tests, 60 rounds each, and each order of the two held on purpose | an order and `409 STORE_HAS_OPEN_ORDERS`, or `STORE_NOT_ACTIVE` and no order; never a deadlock |

The race tests were checked by breaking the locks. With `FOR UPDATE` on the client, three tests fail, two of them with a deadlock (`40P01`). Without the lock on the store, five fail.

## Full runs

- `NODE_OPTIONS=--max-old-space-size=4096 pnpm run ci`: exit 0. Tests passed: db 290, api 597, web 635, domain 231, worker 48, shared 18, email 5; 2 skip, as on `main`.
- `pnpm e2e` (offset 20): 272 passed, exit 0.
- Secret scan (`gitleaks`, `origin/main..HEAD`): no leaks.

Both ran on the code of `af13b90`; only this file and pictures came after it.

**`pnpm run ci` without that setting fails here, and so does `main` at `d61d365`.** Every test passes, then ESLint runs out of memory: this Mac has 8 GB, so Node takes 2.2 GB at most, and linting the whole repository now needs slightly more. Nothing in this branch causes it.

The first `pnpm e2e` stopped at one test, `isolation-thread.spec.ts`, which lists the buttons of the client drawer. It names the new ones now.

## Runs after the fix round

- `NODE_OPTIONS=--max-old-space-size=4096 pnpm run ci`: exit 0. Tests passed: db 290, api 597, web 641, domain 231, worker 48, shared 18, email 5; 2 skip, as on `main`.
- `pnpm e2e` (offset 20): 274 passed, exit 0.
- Secret scan (`gitleaks`, `origin/main..HEAD`): no leaks.

Both ran on the code of `d76f38a`; only documents and pictures came after it. The memory setting is still given by hand here: the order drawer's branch raises it in the lint script. All pictures were taken again, with three new states.

## Decided while building

- **"Add store", not "Add Shopify store".** The session asked for texts that name no channel. The form shows "Sales channel: Shopify" as text, because there is only one to choose.
- The archive question has no text in the spec. It says "Stops new orders from this store. You can restore it later, and then it must be connected again.", without "again" for a store that never was.
- A rename to the name a store already has writes nothing, like a client edit.

- A store's name and shop domain wrap in the drawer. They were cut before, and on a phone a longer domain could not be read.

## What is left

- Pause and Resume can't be reached on screen before feature 23 connects a store. The tests set such a store active in the database.
- `/sync`: `AGENTS.md` (the store rules and the lock order) and the scope rows.
