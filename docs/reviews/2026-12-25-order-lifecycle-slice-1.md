# Review, phase-1/0013-order-lifecycle-1, 2026-12-25

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6, per the verify file)
**Scope**: 34 files, 7 commits, `phase-1/0013-order-lifecycle-1` against `origin/main` (merge base `d17b045`); spec 0013 slice 1 only (build plan tasks 1 to 7)
**Verdict**: Approve with nits

## Summary

Slice 1 adds the order lists and the gate decision in `packages/domain`, migration `0009_order_lifecycle` (new `orders` columns, `order_events`, the status guard), and `importOrder` and `applyOrderCommand` in `packages/db`. The work is careful and matches the spec closely. I found no blocker and no major: the migration, the guard, the savepoint, the reads after the insert, tenant scope and personal data in errors all held up, on reading and on a throwaway PostgreSQL 16 database. Two minors, both in what `importOrder` does with input the schema lets through: text or dates that Postgres refuses come back as a raw database error instead of `ORDER_INPUT_INVALID`, and a store id written in capitals defeats the "once per order" lock (no duplicate is stored, but one caller gets a raw unique violation).

Already known and accepted for the fix round, not counted here: naming `./orders/index` in `packages/db/src/index.ts` so a stale `dist/orders.js` cannot hide the new folder.

This is a two key PR (a migration, `packages/db`): it waits for Ayaz and Alif.

## What I checked

Ran, on a throwaway database (created for this review and dropped; `packandship` was not written to):

- Migrations 0000 to 0008, then ten hand made orders (one per status), then 0009. Result: New, Ready and Awaiting stock rows end in New with `{address_incomplete}`; On hold gets `other`; the six later statuses are left alone; every row has `{not_checked}` and one `import` event at its current version, actor `system`. All checks and both foreign keys validated.
- The guard as `pns_app` (`SET ROLE`, real scope settings). Refused with `PO001` at commit: a status change through `INSERT ... ON CONFLICT DO UPDATE`, through `MERGE`, and a change there and back in one transaction. Passed: a change with its matching event; a guarded change inside a savepoint that was rolled back.
- Catalog: both triggers deferrable and initially deferred; the function is `SECURITY INVOKER` with a fixed `search_path`; `pns_app` holds only `SELECT, INSERT` on `order_events`; row level security on, not forced, like every other table.
- `importOrder` as the `pns_app` login under a client list scope and an all clients scope, with edge input (the two minors below).
- `packages/domain`: `src/orders`, `boundary.test.ts`, `browser.test.ts`: 53 passed. `packages/db`: `orders.test.ts` and the 0009 migration test: 34 passed; `rls.test.ts` and `schema.test.ts`: 35 passed, on real Postgres, not skipped. `tsc --noEmit` on `packages/db`: clean. `scripts/check-migrations.mjs d17b045`: ok. The 0009 snapshot chains to 0008.

Read only, not run: the full `pnpm run ci`, `pnpm e2e`, knip and lint (the verify file reports them green).

On the points I was asked to look at hardest:

- **Old rows**: correct and fail safe, see above. The single `UPDATE` reads the old `updated_at` for `held_at`, as its comment says.
- **The old version during a deploy**: nothing on `main` creates an order or changes a status outside tests (`createOrderOnce` has no caller in `apps/`), so the old API cannot meet the guard, the rebuilt index or the new foreign key. The three new `NOT NULL` columns have defaults. `migrate.ts` already sets a lock timeout.
- **Grants and row level security**: as the spec says. The foreign key checks run as the table owner, so an import under a client list scope still takes its key share locks (the race tests run under such a scope).
- **The deferred guard**: fires at commit with the scope settings still in place; rolled back savepoints leave no queued check behind.
- **The savepoint and the reads after the insert**: `tx.transaction` gives a real savepoint; the number, the advisory lock and the order are all undone on a refusal. `withScope` runs at read committed, so the second `readOpenStore` and `readOrderFacts` see what a waiting command committed. The verify file's "broken on purpose" table is the right proof.
- **Tenant scope**: org, client and warehouse come from the store row, never the input; unknown, foreign and hidden are indistinguishable.
- **Personal data**: `ImportInputError` carries field paths only. I searched a raw database error from `importOrder` for the name, street, city, ZIP, email and phone I had sent: none present, only ciphertext and blind indexes. Events and audit details hold ids and codes.
- **`boundary.test.ts`**: the new lookbehind only skips the word `import` when a quote comes directly before it, which no valid import statement has. I ran it against side effect imports after a newline, a semicolon, a comment and with no space: all still caught; the list entry `"import"` no longer is. The test still does its job.
- **Slices 2 and 3**: nothing here blocks them. The checks allow a hold over a hold (status unchanged, so no guard), an `edited` recheck with equal statuses, system actors, and `request_key`.

## Minor

### Input the schema accepts but Postgres refuses comes back as a raw database error, `packages/shared/src/orders.ts:11`

**Problem**: `importOrderInputSchema` checks shape but not what a `text` or `timestamptz` column can hold, and most strings have no upper limit. Run as `pns_app`:

- a line `title` holding U+0000: `22021` from the `order_lines` insert;
- a tag holding U+0000: `22021` from the `orders` insert;
- `placedAt: new Date(-8e15)` (a valid JavaScript date): `22009`, timestamp out of range;
- a title of 1 MB together with 100,000 tags parses without complaint.

Each failure reaches the caller as Drizzle's `Failed query: insert into ... params: ...` error, not as `ImportInputError`. A U+0000 inside a ship to name is not refused at all: it is encrypted and stored, and would later go to the carrier.

**Why it matters**: AC-14 (e) and the spec's consequences split failures in two: bad input "can never succeed as sent", so features 22 to 24 record it and move on, while any other failure must not move a pull cursor. A raw error lands in the second group, so one such order is retried forever and holds up its store. A CSV saved as UTF-16 and read as bytes is full of U+0000, so this is not exotic for feature 22. The raw text also carries the source id, order number and tags into whatever logs it (no customer detail, as checked above).

**Suggested fix**: in the schema, refuse U+0000 in every string, give every string a maximum (title, `externalSku`, `sourceLineId`, each address field, `channelPaymentStatus`, `servicePromise`, each tag) and the tag list a maximum length, and bound `placedAt` to a sane range. Add these cases to the "bad input names fields" test, so the promise "the caller never sees a raw database error" is tested for the whole input, not only for SKUs and line ids.

### A store id in another letter case gets around the once per order lock, `packages/db/src/orders/create.ts:97`

**Problem**: the advisory lock key is the text `storeId|sourceId` as sent. `z.uuid()` accepts capitals and leaves them (`packages/shared/src/orders.ts:13`), so `ABCDEF00-...` and `abcdef00-...` are the same store with two different locks. Run as `pns_app`, the same order four times at once, two with the id in capitals, three rounds: every round one caller failed with `23505 orders_store_id_source_id_key`; the control with one letter case gave one `created: true` and three `created: false`.

**Why it matters**: the unique key still stops a second order, so no data is wrong. But AC-13 promises that a repeat returns the stored order; here one caller gets a 500 class error instead, from the function every source will call. `checkSkus` already lowers `skuId` for the same reason (`import.ts:131`), so the gap is only half closed.

**Suggested fix**: lower the UUIDs once, in the schema (`storeId`, `skuId`), and drop the `toLowerCase()` in `checkSkus`. Add a mixed case pair to the "5 times at once" test.

## Nits

- `packages/db/migrations/0009_order_lifecycle.sql:93`, the guard covers the login named `pns_app` and nothing else, as the spec words it. Any other login that is ever granted writes on `orders` would pass silently. Exempting the table's owner instead would be deny by default; if it stays, say so next to the `GRANTS` table in `rls.test.ts`.
- `packages/db/migrations/0009_order_lifecycle.sql:79`, the backfilled `import` events take `occurred_at` from the migration, not from the order's `created_at`, so an old order's history starts on deploy day. Staging should hold none.
- `packages/db/src/schema/orders.ts:39`, "64 bit, never reused" holds inside one cluster only. After a dump and restore into a new cluster, stored `xact_id` values can come round again. The guard also needs the same order and the same two statuses, so this is a comment to soften, not a hole.
- `packages/db/migrations/0009_order_lifecycle.sql:16`, `order_events.blockers` has no value check, unlike `orders.readiness_blockers`. The table is append only, so a wrong value could never be corrected.
- `packages/domain/src/boundary.test.ts:14`, the change is sound (see "What I checked"). Pin it: add `const LIST = ["import", "recheck"];` to the fixture, so the lookbehind cannot be dropped without a failing test.
- `packages/db/src/orders/command.ts:46`, an `orderId` that is not a UUID gives a raw `22P02`, not `OrderNotFoundError`. Parse the input at the top when slice 2 adds `requestKey` (1 to 200).
- `packages/db/src/orders/import.ts:51`, an input that is not an object gives `fields: [""]`. Name it `input` or similar.
- `packages/shared/src/orders.ts:4`, the address fields refuse `null`, while `RawShipTo` in the domain accepts it. A channel that sends `"company": null` would be `ORDER_INPUT_INVALID`, the kind a cursor passes. Accept `null` here, or say in the comment that callers must drop it.
- `packages/db/src/orders/create.ts:162`, `createOrderOnce` is still exported from the root of `@pns/db`. It writes no history and does not normalize. The guard stops the app login, but exporting it only from `@pns/db/testing` would keep a feature from picking it at all.
- For feature 22, not this diff: every `importOrder` keeps one advisory lock and one subtransaction until the outer commit. A file of thousands of rows in one transaction can use up the shared lock table (about 6,400 entries at the default settings) and passes the 64 subtransaction cache. Commit in batches.
- For feature 23, a point about the spec and not this diff: channels may send a US territory as the country (`PR`, `GU`, `VI`) with no region. `checkAddress` then answers `country_not_us`, and a domestic order waits in New. Decide the mapping when the first channel is built.

## Strengths

- The migration is fail safe on purpose: an address nobody checked can never count as complete, and the migration test proves a recheck leaves such an order in New.
- The guard is tested the right way round. `SECURITY INVOKER` is argued in a comment and proved by a test that fails when it is a definer function; an event from an earlier transaction is shown not to count.
- The race tests wait until Postgres reports the import blocked by that very session (`pg_blocking_pids`) before they commit the command, so they cannot pass by timing. The verify file lists which tests fail when each part of the design is removed.
- One list drives three rules. No code compares a source with `shopify`; the test with `etsy` shows a new channel is gated with no other change.
- Refusals leave nothing, including the order number, also when the caller catches the error and carries on in the same transaction.
- Events and audit rows take the actor from the transaction, and the insert policy refuses a forged one.

## Test coverage

Covered well for slice 1: every list and label; each gate alone and in pairs; the address rules and the 62 codes; the migration on old rows; grants, policies and the catalog test; the guard (insert, wrong `from`, wrong `to`, earlier transaction, unchanged status); the import once per order in a row and at once; every refusal code; the four held commands of AC-14 (d); the writer's version, event and concurrency rules; isolation by client scope and by org.

Not covered:

- Input that passes the schema and fails in Postgres, and oversized input (first minor). There is no test because the code does not handle it yet.
- The same order with the store id in two letter cases (second minor).
- The guard against `INSERT ... ON CONFLICT DO UPDATE` and `MERGE`. Both are refused (run by hand above); one line each in the guard tests would keep it so.
- The new lookbehind in `boundary.test.ts` has no fixture line of its own (nit).

Left to later slices by the build plan, and not findings: the 110 cell table and snapshot, hold, release, cancel, `expectedVersion` and `requestKey`, the stock answers, `writeOrderFact`, the recheck job, a warehouse user's scope.

## Resolution

By the builder (Opus 5.6), 25 Dec 2026. Commits `1fba76b` (code) and `03981c3` (migration).

- **Minor, input Postgres refuses**: fixed. Every text refuses U+0000 and has a limit, the tag list has one, and `placedAt` runs from 2000 to 2100. Limits are in the verify file; tests cover each field.
- **Minor, store id letter case**: fixed. The schema lowers `storeId` and `skuId`, and the lock key is lowered in `findOrderOnce` too. `csvSourceId` hashed the store id as sent, so the other case would have given a CSV row a second id; fixed as well. The mixed case test fails with `23505` when the lock key is not lowered.
- **Nit, the guard names one login**: kept, because AC-12 words it that way; the note is next to `GRANTS` in `rls.test.ts`.
- **Nit, `occurred_at` of backfilled events**: left. The event records the status the migration itself gave the order, which was true from that moment and not from `created_at`. Staging should hold none.
- **Nit, the `xid8` comment**: fixed.
- **Nit, no check on `order_events.blockers`**: fixed in its own commit, with a test. The spec's data model needs the line.
- **Nit, fixture for `boundary.test.ts`**: fixed.
- **Nit, an `orderId` that is no UUID**: fixed now and not in slice 2: `OrderNotFoundError`, with a test.
- **Nit, `fields: [""]`**: fixed, it says `input`.
- **Nit, `null` in address fields**: kept as the spec has it ("optional string"); the comment says a caller drops empty fields.
- **Nit, `createOrderOnce` in the package root**: fixed. It is no longer exported from `@pns/db`; its tests import the file.
- **Feature 22, one lock and one savepoint per import**: noted in the comment of `importOrder` (commit a long file in batches). For the main session to carry into that spec.
- **Feature 23, a territory sent as the country**: not this diff. For the main session to carry into that spec.
- **Coverage, upsert and `MERGE` against the guard**: both added.
- **Known beforehand, `./orders/index` in `packages/db/src/index.ts`**: done.
- **Moderator**: the test fixtures set `archived_at` together with the status `archived` (clients, stores and SKUs); the two verify lines and the AC-10 row are corrected.
