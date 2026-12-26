# Verify: manual orders, slice 1 (feature 16, spec 0016)

**Date**: 26 Dec 2026 · **Branch**: `phase-1/0016-manual-orders-1`, on `151d112` (`main` with PR 125) · **By**: builder agent (Opus 5.6)
**Contract**: [spec 0016](../specs/0016-manual-order-ready-to-ship/index.md), build plan tasks 1 to 5.
**Verdict**: PASS for slice 1. The image checks run in CI only, and passed there.

"API test" is `apps/api/src/orders/orders.e2e.test.ts` (55 tests, the real API on PostgreSQL 16 as `pns_app`). "Browser test" is `apps/web/e2e/manual-order.spec.ts`. "Stubbed" marks an answer the browser was given in place of the API's.

## The rebase

Built on `9930089` and first tested on throwaway merges with `phase-1/0015-clients-1`, because the browser test needs that branch's client routes. Rebased on `151d112` on 26 Dec 2026, once PR 125 was merged. One conflict, the sorted list in `packages/domain/src/browser.test.ts`: both sides kept, in order. The commit names in the review file (`c461e03`, `29fd834`, `ac2b1af`) are from before the rebase; they are now `0661256`, `9043b67` and `e7ce2af`.

Read after the rebase: the clients screens of spec 0015 use neither the sidebar's client pick nor any other read on coming back to a tab, so the new focus listener starts no read behind their forms.

## Evidence ledger

| AC | Check | Where | Result |
| --- | --- | --- | --- |
| 1 | Both keys required and well formed, in development, staging and production | `config/env.test.ts`, `packages/db/src/protection.test.ts` | missing, no key id, 31 bytes, unpadded, a key id twice, index key equal to an encryption key (the active or an older one): each refuses the start, names the variable and the rule, and holds no part of a key |
| 1 | A key id is not echoed either | `protection.test.ts` | it may be a key typed in the wrong place, so an error names the entry's position |
| 2 | Checked before the backup and any migration | `predeploy.test.ts`, `free-start.test.ts`; the built `free-start.js` and `predeploy.js` run by hand with a wrong database login | with a bad key: `DATA_INDEX_KEY: missing (for a first setup: ...)` or `must be 32 bytes, base64 encoded`, exit 1, no `predeploy:` line; with good keys they get as far as the refused database login |
| 2 | One `DATA_PROTECTION`, read in one place | `infra.module.ts` | the only reader of the two variables after the check |
| 2 | Every place that starts the API gets keys, none committed | `vitest.config.mts`, `global-setup.ts`, `ci.yml`, `ci-check.sh`, `.env.example`; `turbo.json` listed both already | made at random for each run. The image cases (a missing key, a wrong key, no key in the log, none in the web app) **passed in CI** on their first run: job "Docker images and Render Blueprint" of PR 126, at `2dc8060` |
| 3 | A complete order is Ready at once | API test `AC-3` | `201`; source, key, store, warehouse, country and time as specified; two events, one audit row, one outbox row; address stored encrypted and read back |
| 4 | Never savable | API tests `AC-4` (27 cases) | `422` at the path, value not echoed, no row and no number used; another client's product is refused at its line |
| 5 | Slice 1's part: an incomplete order is refused | API test | `422 ORDER_INCOMPLETE` with the address codes and line positions; nothing stored. `allowIncomplete` is an unknown key until slice 2 |
| 7 | Which clients | API tests `AC-7`, `AC-21` | unknown, other org and out of scope: the same `404`; archived `409`; onboarding and paused wait with `client_inactive`, stock control with `stock_pending` |
| 7 | A change while the request runs | API tests, with a lock held in a second transaction | client archived: `409`; product archived: `422 ORDER_INCOMPLETE`; nothing kept in either |
| 8 | One key, one order | API tests `AC-8`; `idempotency-key.test.ts` | 5 in a row and 5 at once: one `201`, four `200`, one order, one number, one import event; a changed body or an archived client since: the first order, unchanged; a `422` keeps no key; no key or a malformed one: `422` at `idempotency-key` |
| 9 | Roles | API test `AC-21` | admin, supervisor and client admin create; the other three get `403` and one `authz.denied` row; permission table untouched |
| 10 | The list, `ready` tab | API tests `AC-10`, `AC-21` | Ready only; five orders with one placed time over pages of 2, none skipped; a client out of scope is an empty list; bad `tab`, `clientId`, `limit`, `cursor` are `422` |
| 11 | The item's shape | API test `AC-11`, on the raw body | exactly the named fields; weight 26.25 oz over two lines, null when a product has none; the create answer is the same item |
| 12 | Customer details | API tests; browser test | five roles read name, city and state; finance `J. Q***`, and nothing for a company; no other field for anyone; none in logs, audit rows, events or the running API's log |
| 13 | The page, one tab | browser test | four columns, second part beside the first at 1280 px and under it at 390 px, where the photo and the Store column are left out and the table fits without a scroll, also with long names; loading, empty; the sidebar's client narrows it ([light](evidence/2026-12-26-manual-orders-1/list-1280-light.webp), [dark](evidence/2026-12-26-manual-orders-1/list-1280-dark.webp), [390](evidence/2026-12-26-manual-orders-1/list-390-light.webp), [390 dark](evidence/2026-12-26-manual-orders-1/list-390-dark.webp)) |
| 15, 16 | The form, catalog lines | browser test | client fixed for one client and while a product is on the order, and never shown under another name; a pick made in another tab counts on coming back; a product on the order is not offered again; Enter right after typing never picks from the search before; the 62 states scroll with the wheel ([form](evidence/2026-12-26-manual-orders-1/form-1280-light.webp), [dark](evidence/2026-12-26-manual-orders-1/form-1280-dark.webp), [390](evidence/2026-12-26-manual-orders-1/form-390-light.webp), [picker](evidence/2026-12-26-manual-orders-1/picker-390-light.webp)) |
| 17 | Problems at their fields | browser test; `lib/orders.test.ts` | all missing ones at once, in the shared words (a wrong ZIP in the form's own: "Enter a 5 digit ZIP, or ZIP+4"); the first takes focus and its message is on screen ([390](evidence/2026-12-26-manual-orders-1/form-error-390-light.webp)) |
| 18 | The toasts slice 1 needs | browser test; `lib/orders.test.ts` | ready, waits in New with its reasons, already saved |
| 19 | A save under trouble | browser tests (stubbed answers; the lost one was saved for real) | inert while saving, no close, one request; after an unclear save only "Check again", with the same key and body, and one order; closing it says so again; a refusal after leaving is a toast and the page stays. With the session really ended, neither "Check again" nor the product picker leaves the page, and after signing in again both go on. Nor does a reconnect, for any form in a dialog: an unclear order is still found by "Check again" |
| 20 | Refusals at their fields | browser test (stubbed); `lib/orders.test.ts` | client, product, quantity, form |
| 21 | Isolation and roles | API test `AC-21`, in `pnpm run ci` | the role table on both routes, two orgs, two warehouses; signed out `401`; forged keys `422` |
| 22 | Browser walk and axe | browser test | no serious or critical issue on the list, form and picker, light and dark, 1280 and 390 px |
| 23 | Schemas, exports, labels | `address.test.ts`, `browser.test.ts`, knip | the nine labels as in the spec; 62 states; no migration, audit action, event, queue or permission change |

The API test was checked by breaking the code: without the masking, the check after the import, the repeat lookup, the Ready filter, the weight rule or the cursor's column, the matching test fails.

## Built ahead of the plan

- AC-19 and AC-20 are slice 3's, but the form rules of 25 Dec 2026 hold from the first form, so they are in.
- The isolation, role, repeat and race tests of slice 3 are in, because every new endpoint ships with them.
- The toasts "It waits in New" and "already saved" are in: in slice 1 a person can already enter an order for a client that is not active or has stock control. They have no "View" yet, because there is no All orders tab.

## Left to slices 2 and 3

- **Slice 2**: `allowIncomplete`, description lines and their `422` details in use, the `all` tab, the Status column, "Not in catalog" and "No address", the empty state's link, the warning with "Save anyway", the "saved as incomplete" toast, "View", and the exports of `lib/orders.ts` for spec 0018 other than the query keys.
- **Slice 3**: the browser walk's incomplete order and All orders steps, and the last check of AC-23.

## Found during verify

- Fixed: a refused ZIP took focus with its message hidden behind the buttons. The form now brings the whole field into view, and the browser test measures it.
- Until slice 2, an order that waits in New is saved but has no list to show on (known, in the build plan). The toast names it.
- `apps/web/lib/nav.ts` still gives Orders a phase, although null means "built". Nothing shows it. The plan calls any change to that file a finding, so it was left alone.
- The Item cell shows the whole order's weight (`weightOz`), after "+N more". The spec does not say which; Ayaz confirmed it.

## Checks run

| Where | `pnpm run ci` | `pnpm e2e` (`E2E_PORT_OFFSET=10`) |
| --- | --- | --- |
| This branch, on `151d112`, at `9c3932a` (only docs came after) | green: web 564, api 451, db 181, domain 184, worker 39, shared 17, email 5; script tests, knip, lint and format clean | 188 of 188 |

The review round's browser tests were run first against the code before the fixes: 10 of the 32 failed, among them the redirect to sign in. So were the six reconnect cases of the last round: all six failed.

The 2 skipped API tests are `launch.test.ts`, which runs on Linux only. Every database test ran.

## First CI run of the fix (26 Dec 2026)

At `3709d15` CI failed one browser test of 188, "a reconnect keeps an unclear order too, and Check again finds it"; the secret scan and the Docker job passed. The cause was the test. A reconnect joins a read that is still on its way (`cancelRefetch: false` in TanStack Query), and the list read that follows an unclear save was still running from before the session ended, so it was answered `200` and the `401` the test waits for never came. Proof: with that read held for 2.5 seconds the old helper failed with the same error, and the new one passed. `reconnectRefused` in `apps/web/e2e/session.ts` now repeats the reconnect until each read was refused. No app code changed. The three spec files that use it: 88 of 88 with the sign in story.
