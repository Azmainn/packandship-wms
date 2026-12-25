# Verify, order lifecycle slice 1 (spec 0013), 2026-12-25

**Run by**: Claude Opus 5.6 (builder). Checks: `pnpm run ci`, `pnpm e2e`, and a live run of the real functions as `pns_app` on the kept browser test stack (API, relay and Postgres 16 running).
**Spec**: [0013](../specs/0013-order-lifecycle-status-machine/index.md), build plan tasks 1 to 7. Migration `0009_order_lifecycle`.
**Verdict**: PASS for slice 1. Criteria that belong to slices 2 and 3 are listed below and are not claimed.

Test files: `packages/domain/src/orders/*.test.ts` (D), `packages/db/src/orders/orders.test.ts` (O), `packages/db/src/migrations.test.ts` (M), `packages/db/src/rls.test.ts` and `schema.test.ts` (R, S), `apps/web/lib/status.test.ts` (W). O, M, R and S ran on real Postgres, not skipped.

## Evidence: criteria slice 1 satisfies

| AC | Evidence | Result |
| --- | --- | --- |
| 1 | D `statuses.test.ts`; `browser.test.ts`; W | Every list and label once in `packages/domain`; the open list equals all statuses minus three; the schema imports them; the web keeps only the tones |
| 3 | D "readiness": each gate alone, every pair, a source `etsy` that no code knows; O "an unpaid channel order waits"; a search for `shopify` in the new code | Fixed order, right target each time; `etsy` is gated with no other change; the only match is the value in `ORDER_SOURCES` |
| 4 | D "an inactive client stops New and On hold only"; O "pausing a client moves no order" (one order in each of the four statuses, then one import) | Ready and Awaiting stock stay; the new order waits in New with `client_inactive`. On hold and Awaiting stock are set up by the database owner, because the commands that lead there come later |
| 5 | D `address.test.ts` | Trim, country names, state names, 9 digit ZIP; every problem code; exactly the 62 USPS codes out of all 676 pairs |
| 9 | M "0009 brings old orders in line"; O "order_events"; R grants and catalog test; S table classes; live `pg_get_triggerdef`, `pg_indexes`, grants | Old New, Ready and Awaiting stock rows end in New with `not_checked`, On hold gets `other`, one import event each, and a recheck leaves them in New; update, delete and truncate of an event fail `42501`; so does a forged actor; `pns_app` holds only SELECT and INSERT |
| 10 | O "applyOrderCommand" | A recheck that changes nothing writes nothing; a change raises the version by one with one event; 10 at once write one event; an illegal command writes nothing; hidden, foreign, unknown and malformed order ids are all `ORDER_NOT_FOUND`; that only `skus.id` and `skus.status` are read is seen in the code (`readOrderFacts` in `command.ts`), no test pins it |
| 12 | O "the status guard"; live: `UPDATE orders SET status = 'CANCELLED'` as `pns_app` | Live: 1 row updated, then `commit -> PO001`, status unchanged. An insert with no event, a wrong `from_status` or `to_status`, and an event of an earlier transaction are refused too |
| 13 | O "the same order 5 times in a row and 5 times at once"; "a repeat is answered before any refusal"; live: 5 at once | One order, one import event, one audit row, one outbox row, one number used. Live: created 1, distinct 1 |
| 14 a, b, e, f | O "refuses a store or client", "a refusal leaves nothing", "bad input names fields", "is kept in New with its reasons" | Every refusal code; nothing stored; the refused order is accepted later; messages hold field paths only |
| 14 c, d | O "an import against a command on its client or store" | See "The lock design" |
| 15 | O "goes New, then Ready"; live | Two events, versions 1 and 2, `import` then `recheck` with cause `imported` |

## In part (the rest comes with later slices)

| AC | Done here | Left |
| --- | --- | --- |
| 2 | `recheck` from all 10 statuses; `ILLEGAL_TRANSITION` | The 110 cell table and the snapshot (slice 2) |
| 16 | A stock control order waits in New with `[stock_pending]` | The stock answers and `readOrderForStock` (slice 3) |
| 18 | `order.imported` once per order (live: the relay marked it sent, 0 jobs); `client.status_changed` registered with no route | `order.cancelled` (2); `order.stock_needed` and the route (3) |
| 20 | `order.imported` | `order.held`, `order.released`, `order.cancelled` (2) |
| 22 | Events and orders by client scope and by org; no update or delete | A warehouse user's scope from `resolveScope` (3) |
| 23 | No route, screen or permission change; `createTestOrder` for New and Ready, used by `rls.test.ts` | The other statuses (2 and 3) |

**Not started**: slice 2 has AC-6, AC-7, AC-8, AC-11 and AC-21; slice 3 has AC-17, AC-19 and AC-24.

## The lock design (AC-14 c, d)
Each test holds the command open in a second transaction, waits until Postgres reports the import blocked by that very session (`pg_blocking_pids`), then commits the command.

| Command held open | Result |
| --- | --- |
| Client archive | `CLIENT_ARCHIVED`, nothing left |
| Store pause (client `FOR NO KEY UPDATE`, then store `FOR UPDATE`, as spec 0015 locks) | `STORE_NOT_ACTIVE`, nothing left |
| Store pause, and the caller catches the error and imports another order | The refused order and its number are gone, the other is kept as `PS-000001` |
| Client activation | Ready to ship, no `client_inactive` in any event |
| Shipping only switched on, and off | Decided under the new mode both ways |
| The import comes first | `FOR UPDATE NOWAIT` on the client and on the store fails `55P03` |

No race test failed on the unchanged code in any run. To show that they can fail, the code was broken on purpose and put back:

| Broken on purpose | Tests that failed |
| --- | --- |
| No second read of the store and client | archive, store pause |
| No `orders_client_fk` | archive, activation, shipping only switched on |
| No savepoint | "leaves nothing when the caller catches it" |
| The guard as `SECURITY DEFINER` | the three guard tests that expect `PO001` |

## Limits of the import input (not in the spec, chosen here)
Input over a limit is `ORDER_INPUT_INVALID` and names its field. Lengths are in JavaScript characters. Each text is tested one over its limit and with U+0000, and each longest text is stored on real Postgres.

| Field | Limit |
| --- | --- |
| every text | no U+0000 |
| `sourceId` | 1 to 200 (spec) |
| `number` | 1 to 200 |
| `placedAt` | 2000-01-01 to 2100-01-01 UTC, both included |
| `shipTo`: name, company, address1, address2, city, region, postalCode, email, phone | 1,000 each |
| `shipTo.country` | 2 to 60 (spec) |
| `lines` | 1 to 500, `quantity` 1 to 100,000 (spec) |
| line `title` | 1 to 2,000 |
| line `externalSku` | 500 |
| line `sourceLineId` | 1 to 500 (its unique index holds about 2,700 bytes) |
| `channelPaymentStatus` | 200 |
| `servicePromise` | 500 |
| `tags` | 1,000 tags of 500 |

`storeId` and `skuId` may come in either letter case and are used in small letters. An address field is left out when empty, never `null`.

## Found during build and verify
- **An old build hid the new code.** `dist/orders.js` from before this change wins over the new `dist/orders/` folder, so `importOrder` was missing at run time while every test passed. `packages/db/src/index.ts` and `testing.ts` now name `./orders/index`, which works with the old file still there.
- **The boundary test read the word `"import"` in a list as an import statement.** Its pattern now skips the quoted word.
- **`backup.test.ts` can fail when `backup-cli.test.ts` runs at the same moment** (both use `pns-backup-` folders in the shared temporary folder). It is on `main` already and not part of this change; it failed 2 of the full runs here and passed 4 of 4 alone.
- **One full run ended with "remaining connection slots are reserved"** on the shared Postgres (100 connections). The later runs used one turbo task at a time.

## For the reviewer
- `transition` accepts only the causes `imported`, `payment` and `client_change` for now. `edited` and `sku_mapping` have rules of their own (AC-17), so the type refuses them until slice 3 adds those rules.
- `createOrderOnce` stays for fixtures made as the database owner. The app login cannot commit with it, and `@pns/db` no longer exports it.
- `order_events.blockers` has a value check that the spec's data model does not list (review nit); the spec needs the line.
- Before the staging deploy: `select count(*) from orders` says how many old rows the migration touches (0 expected).

## Checks run
On the code after the review fixes (`03981c3`):
- `TURBO_CONCURRENCY=1 pnpm run ci`: exit 0. domain 114, shared 14, db 133, worker 27, web 460, email 5, api 281 passed and 2 skipped (`launch.test.ts`, Linux only); knip, lint and format clean.
- `E2E_PORT_OFFSET=10 pnpm e2e`: 107 of 107, exit 0.
- `pnpm --filter @pns/db db:check`: no schema change left. `node scripts/check-migrations.mjs origin/main`: ok.
- The lines marked "live" were run before the review fixes and not again; the tests named beside them were.
