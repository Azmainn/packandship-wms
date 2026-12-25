# Verify: client management, slice 1 (feature 11, spec 0015)

**Date**: 25 Dec 2026 · **Branch**: `phase-1/0015-clients-1` on `main` at `4fb2629` · **By**: builder agent (Opus 5.6)
**Contract**: [spec 0015](../specs/0015-client-store-management/index.md), build plan tasks 1 to 11 ("the client").
**Verdict**: PASS for slice 1, with one question about `userCount` (below). The migration is `0011_client_store_rules`, made again on that base; the main session called it final.

"API test" is `apps/api/src/clients/client-management.e2e.test.ts` (26 tests, the real API on PostgreSQL 16 as `pns_app`). "Browser test" is `apps/web/e2e/client-management.spec.ts` (16 tests, on the built apps). Pictures are in [evidence/2026-12-25-clients-1](evidence/2026-12-25-clients-1/), each in light and dark at 1280 and 390 px.

## Evidence ledger

| AC | Check | Where | Result |
| --- | --- | --- | --- |
| 1 | Edit | API tests `saves the name and the address…`, `a bad value is 422…`, `an archived client is 409…`, `two edits at once…` | trimmed; one audit row naming both fields; the same body again leaves every row as it was; other keys `422`; archived `409 CLIENT_ARCHIVED`; no event |
| 2 | Return address | unit `packages/domain/src/clients/edit.test.ts`; API test | each rule broken and named as `returnAddress.<field>`; empty optional fields absent; always `US`; null clears; the 62 region codes equal the ship to check's |
| 3 | Shipping only | API test `AC-3…`; browser test `an open order holds back…` | `409` with count 1 both ways and the name in the same request is not saved; saved once the order is closed; audit row carries the new value |
| 4 | Status commands | unit `status.test.ts`; API tests `every command from every status…`, `two pauses at once…`, `a failure after the status update…` | all 20 pairs match the table, with their audit row and event or with nothing written; one `200` and one `409`; a forced failure leaves everything as it was |
| 5 | Archive needs no open order | API test `AC-5…` | one order in each of the ten statuses gives count 7; count 2 with On hold and Awaiting stock; then `200` with `archived_at`; stores, users and scope rows unchanged |
| 6 | Orders untouched | API test `AC-6…` | `orders`, `order_lines` and `order_events` equal before and after pause, resume, archive, restore; one event each. On its own test: an order that arrived during a pause waits in New (`client_inactive`), and after the resume the event's route (spec 0013 slice 3) rechecks it to Ready to ship, through the relay and the worker |
| 7 | Archived: users out | `rls.test.ts` `spec 0015 AC-7…`; API test `AC-7…`; browser test | empty list and `404` with the session still valid and no user or scope row changed; row level security hides the client's rows; staff still read it; back after a restore |
| 8 | Paused: notice | API test `AC-8…`; unit `pausedNotice`; browser test | the client's user reads the notice and opens the client; none for an admin; gone after a resume; with four paused, [three names "and more"](evidence/2026-12-25-clients-1/notice-four-1280-light.webp) |
| 9 | Setup list | unit `setupList`; browser test `setup…` | the three "missing" texts, Activate enabled ([picture](evidence/2026-12-25-clients-1/drawer-setup-1280-light.webp)); gone once active |
| 12 | Migration | `migrations.test.ts` (3 tests), `schema.test.ts`, `rls.test.ts` | missing manual stores added, also for archived clients; marks agree; domains lowered; each CHECK refuses; a bad row stops it with nothing applied, and the runbook's query finds that row; the app login may update four columns of `stores` only |
| 13 | Reads | API tests `AC-13` | new fields; `userCount` a number for admin and finance, null for the others; status filter; `%`, `_` and `\` plain; paging with no repeat; bad values `422` |
| 14 | Roles and isolation | API tests `AC-14` | five roles `403` on all six writes for any client, one `authz.denied` row per route; other org and missing `404` with no audit row; signed out `401`; forged keys `422` |
| 15 | Admin screens (client part) | browser test; unit `clientActions` | main button and menu for each status; Pause and Archive ask first, stay open while saving, and show the refusal with its count; field errors under their field; search and filter in the URL ([list](evidence/2026-12-25-clients-1/list-1280-light.webp), [menu](evidence/2026-12-25-clients-1/menu-1280-light.webp), [form](evidence/2026-12-25-clients-1/edit-errors-390-light.webp), [dialog](evidence/2026-12-25-clients-1/pause-1280-dark.webp)) |
| 16 | Read only view (client part) | `client-drawer.test.tsx`; browser test | address, shipping mode, shop domain and last sync; Close is the only control ([picture](evidence/2026-12-25-clients-1/read-only-1280-light.webp)) |
| 17 | Browser walk, first half | browser test | passes; no serious axe issue on the list, drawer, dialog and form, in both themes and widths |
| 18 | Audit and events (client part) | API test `AC-18…`; browser test's last step; `audit.test.ts` | six moves and two edits on record; no name, code, address or phone in any row |
| 19 | Archive against `importOrder` | API tests `AC-19` | see below |

## AC-19, the race

- **An import in flight**: the archive waits for it (seen in `pg_blocking_pids`), then answers `409` with count 1.
- **An archive in flight**: held after it locked and changed the client; the import waits, then is refused with `CLIENT_ARCHIVED` and leaves no order.
- **60 at the same moment**, with the head start moving from one side to the other. Every pair gave one of the two outcomes. Six runs counted 10 to 30 orders kept and 30 to 50 clients archived, so both sides do win.
- **The tests can fail**: with the lock weakened to `FOR NO KEY UPDATE`, all three fail. The lock was put back.

## Screens (owner's rules of 25 Dec 2026)

One main button per screen: the empty list no longer repeats New client. The name shows once in the drawer. On a phone the code sits under the name and its own column is empty, so the status fits on the screen.

## Form rules added during the build (from the product form's review)

| Rule | Proof |
| --- | --- |
| An edit is compared with the client as it was when the form opened | browser test `an edit is compared with…` |
| After a save with no clear answer, putting the old value back still sends it; list and detail reload; nothing is sent again by itself | browser test `after a save with no answer…`; unit `isUnsure`, `sends a field again…` |
| Only the lists and that client's detail are cancelled and reloaded (and the switcher, see Notes) | `useClientWrites` in `apps/web/lib/clients-query.ts` (read, not tested) |
| A slow answer after leaving the page opens no drawer and changes no address; a refusal shows as a toast. Fixed in `new-client-dialog.tsx`, where it was a bug on `main` | browser test `a new client's slow answer…` |
| Fields are inert while a save runs | same browser test as the second row |

With the first, second and fourth undone, their three browser tests fail.

## Question for the owner

**`userCount` misses people who have not accepted yet.** AC-13 counts users that hold a scope row, and AC-9 says "No user invited yet" at zero. But an invite writes its scope rows only when it is accepted, so after an invite is sent the setup list still reads "No user invited yet". It is built as the spec says, and a test pins it. Recommendation: also count open invites that name the client, in slice 2.

## Notes

- The search field's URL logic is a copy of the one in `products-panel.tsx`, which is another builder's file. Worth one shared hook later.
- Two test files outside row C changed, because their fixtures made clients with only one archive mark and the new CHECK refuses that: `apps/api/src/auth/me-context.e2e.test.ts` and `apps/api/src/skus/skus.e2e.test.ts` (the second is builder B's).
- A client write also reloads the sidebar's client switcher, which lists clients by name and leaves archived ones out.
- Live SQL after the browser run: six moves, each with one audit row and one event, all sent; the open order count uses `orders_open_by_client_idx`; no API log line holds the client's name, street or phone.

## Left to slice 2 (tasks 12 to 15)

- AC-10 and AC-11: add, rename, pause, resume, archive and restore a store.
- AC-15, AC-16: the store controls, and the "Not connected" label. No store can be `disconnected` before slice 2.
- AC-17: the store steps of the browser walk.
- AC-18: the three store audit actions and two store events.
- AC-19: a store archive and a store pause against `importOrder`.
- `STORE_STATUSES` and `STORE_CHANNELS` move to the domain package.

## Checks run

On `4fb2629`, 25 Dec 2026:

- `pnpm run ci`: exit 0. api 339 with 2 skipped, web 511, db 176, domain 174, worker 39, shared 17, email 5, scripts 6. The 2 skipped are `launch.test.ts`, which runs on Linux only.
- `pnpm e2e`: exit 0, 146 of 146. Only an API test changed after it.
- `pnpm --filter @pns/db run db:check`: no schema changes; `check-migrations` against `origin/main`: ok; the journal's "is in time order" test passes.

**The full suite is not reliable on this Mac, with or without this branch.** One run alone uses 85 to 90 of PostgreSQL's 100 connections. Four runs each, nothing else running: `main` failed 2 (`relay.test.ts` "keeps relaying after its database connections are cut"), this branch failed 1 (`schema.test.ts` "50 concurrent manual orders…", no connection in time). The passing CI run above followed failed ones.

Two failures on the way were this branch's own, both fixed: its new API test used too many connections (now a pool of 2, one request at a time), and the product test's fixture broke the new CHECK (see Notes).
