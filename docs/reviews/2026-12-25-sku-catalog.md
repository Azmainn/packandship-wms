# Review, phase-1/0014-sku-catalog (product catalog, spec 0014), 2026-12-25

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6: all 7 commits carry `Co-Authored-By: Claude Opus 5.6`)
**Scope**: 52 files, 7 commits, `phase-1/0014-sku-catalog` vs `origin/main` (`git diff d17b045`, merge base `d17b045`). Working tree clean. The verify file `docs/reviews/2026-12-25-sku-catalog-verify.md` was read as evidence only.
**Verdict**: Approve with nits

## Summary

The branch builds the product catalog of spec 0014: one migration (`sku_barcodes`, three new columns and five new checks on `skus`, the copy and drop of `skus.barcode`, column level update grants), four endpoints under `/api/v1/skus`, the `catalog.manage` permission, the audit and event entries, and a real `/inventory` page with a drawer and one form for new and edit. I found no blocker and no major. The rules this repo treats as unbreakable hold: the org comes from the session, both tables sit behind row level security with the grants pinned by tests, every route carries one `@Can`, both bodies are strict Zod, each write puts its audit row and its event in the same transaction, and no code, name or barcode reaches an error, a log line, an audit row or an event.

The two minors are about the edges of the service, not its rules: two edits that trade barcodes (or codes) at the same moment can deadlock and answer `500`, and the list has no index for its order or its search. Both are safe today and cheap to settle now, since the migration's SQL is meant to be final.

What I ran (quick and targeted only, another builder was using this Mac): `packages/domain` `product.test.ts`, `browser.test.ts`, `policy.test.ts` (59 pass); `packages/shared` `audit.test.ts` (3 pass); a probe of the built create and edit schemas with odd input (emoji at the length limits, lone surrogates, NUL, tabs, zero width and private use characters, `__proto__`, float noise such as `0.1 + 0.2`): each was refused or accepted exactly as the database checks would. I also repeated the AC-10 search on `origin/main` at `d17b045`: nothing outside tests names `skus.barcode` or reads `skus`.

What I did not run: the database tests, the API e2e file, the browser tests, typecheck, lint and knip. For those I rely on the verify file's report (`pnpm run ci` green, `pnpm e2e` 118 of 118) and on reading the tests. CI on the PR is the proof.

## Minor

### Two edits that trade barcodes or codes at the same moment can deadlock and answer 500, `apps/api/src/skus/skus.service.ts:95` and `:302`
**Problem**: The comment on `addBarcodes` says requests "wait for each other and never deadlock". That holds for two requests that only add (the sorted order, and the test at `skus.e2e.test.ts:488` proves it). It does not hold once a removal is in the same request, because `edit` marks removals first (`:309`) and inserts after (`:315`). Edit 1 on product P1 takes X off and adds Y; edit 2 on product P2 takes Y off and adds X. Each insert finds the other's live row with an uncommitted removal on it and waits for that transaction, so each waits for the other. The same shape exists with a create that adds `[W, X]` while an edit takes X off and adds W, and with two renames that swap codes (`:302`: each update waits on the other's old code). Postgres ends one of them after a second with `40P01`; the service has no handling for it, so the caller gets a `500` and a Sentry event.
**Why it matters**: Nothing is corrupted: the loser rolls back whole and a second try works. But moving a barcode from the wrong product to the right one is the normal reason to edit barcodes, and when two supervisors fix the same mix up at once one of them sees "Something went wrong" for a request that was valid. It also sends a planned outcome to Sentry as an unexpected error.
**Suggested fix**: Either map `40P01` in this service to a `409` the form can show ("Someone else is changing these products. Try again."), or retry the transaction once. Then correct the comment to say what the sorted order does and does not cover. A test with the crossing pair (it needs a few tries to hit the window, like the existing concurrency tests) would pin whichever answer is chosen.

### The list has no index for its order and searches by scanning, `apps/api/src/skus/skus.service.ts:79` and `:263`, `packages/db/migrations/0009_sku_catalog.sql:31`
**Problem**: `GET /skus` orders by `(created_at desc, id desc)` and `skus` has only its primary key, `(client_id, sku)` and `(id, client_id, org_id)`. So every page reads every product the caller can see and sorts it. `q` adds `ilike '%...%'` on the code and the name, which no btree index can serve, and a correlated `exists` on `sku_barcodes` per product that passes neither. The migration adds no index for any of this.
**Why it matters**: At today's size it is a few milliseconds. But the spec names this endpoint as the product picker for manual orders and the CSV import (features 16 and 22), where it runs on each pause in typing, and a 3PL client with tens of thousands of SKUs is ordinary. This is the "missing indexes implied by new queries" case, and the cheap moment to add one is now, while the migration is still provisional.
**Suggested fix**: Add `CREATE INDEX ... ON skus (client_id, created_at DESC, id DESC)` to this migration (and to the Drizzle schema), which serves the list with a client picked and the picker. Leave the substring search as it is and record the limit (for example in the spec's Follow-up): when a catalog grows, `pg_trgm` indexes on `sku` and `name` are one small migration. If you decide to add nothing now, say so in the PR so the choice is on record.

## Nits

- `apps/api/src/skus/skus.service.ts:283`, the locking read is `tx.select().from(s.skus)` with no column list. AC-10 names exactly this pattern as the one that forces a later drop of a `skus` column into its own second migration. Naming the columns `diffOf` needs keeps `skus` free of that from the start.
- `apps/web/lib/skus.ts:199` with `apps/web/components/app/product-form-dialog.tsx:232`, the edit form checks the whole product with the create rule before it works out what changed. A stored value the database allows but the API rule refuses (weight or a dimension of 0, or a barcode with a tab inside that the migration copied with `btrim` only) then blocks an edit of any other field until it is fixed. The error does land under the field, and today's data is made up, so this is only worth a line in the PR.
- `apps/web/components/app/product-drawer.tsx:112`, "Edit" is hidden by `status === "archived"` alone, while the service treats `archived_at` set as archived too (`skus.service.ts:21`). The answer shape has no `archivedAt`, so the two can disagree; the archive follow up should set both, or the shape should carry one flag.
- `apps/web/components/app/products-panel.tsx:160`, when `/me/context` fails the list loads with no client filter and no message, so a sidebar pick is silently ignored. The server still scopes it; it is only confusing.
- `apps/web/components/app/product-drawer.tsx:8`, `clientIdParam` and `drawerStateOf` are imported from `lib/clients` for a product id. They are now shared by two record kinds: move them to a neutral file (`lib/drawer-param.ts`) and give the first a neutral name.
- `packages/db/src/migrations.test.ts:118`, `stoppedAt(8, ...)` carries the provisional slot. When the migration is renumbered after slice 1 of spec 0013, move it with the file number, the journal entry and the snapshot, and repeat the AC-10 search on the new `origin/main` (the verify file already says so).

## Strengths

- The database holds the rules by itself, and tests prove it as `pns_app`: update of `client_id`, `org_id` and `barcode` denied, no `DELETE`, the composite foreign key refusing a barcode for another client's product, the partial unique index, and the grants pinned column by column in `rls.test.ts`.
- The API test (`skus.e2e.test.ts`) walks the whole role table for all six roles on all four endpoints, across two orgs and two warehouses, including a search that must not reach across clients holding the same barcode, forged body keys, and "writes nothing" checked as one comparison of every table a write could touch.
- Zod and the database agree at the edges. Lengths are counted in code points on both sides, a third decimal is refused and never rounded, and control, format and unpaired surrogate characters never reach Postgres. I probed this directly.
- Atomicity is tested, not assumed: a forced failure on the last write (the event) leaves products, barcodes, audit rows and events unchanged.
- The migration fails whole on bad stored data, and a test shows the old schema intact after a 300 character barcode.
- The change to `audit.test.ts` loosens the registry rule by exactly one case (a list of enum values) and adds a test that a list of text, ids, objects or lists still fails.
- The web keeps its decisions in pure functions (`lib/skus.ts`) with unit tests, treats a save with no answer as unknown and never resends, and sends only the changed fields on edit.

## Test coverage

Covered well: field rules on create and edit (unit and API), duplicate codes including two creates at once, barcode rules including reuse after removal and two creates taking the same barcodes at once, client rules, list scope, `clientId`, `q` with `%`, `_` and `\`, paging over rows that share a timestamp, archived products and clients, edit with the diff, the no change case and two edits of one product at once, permissions and `/me`, the migration's copy and its failure, the database rules as `pns_app`, the photo field, and the AC-19 browser walk with axe in both themes at two widths.

Not covered: the crossing edits of the first minor (no test, and today the answer would be `500`), and the list at volume (second minor). `PATCH` is the first write in this API that is not a `POST`; the CSRF guard refuses every method outside `GET`, `HEAD` and `OPTIONS`, so it is covered by the guard's own tests, not by a test in this file. Nothing else new is left without a test.

## Resolution

By the builder (Opus 5.6), 25 Dec 2026. All findings are fixed; what PR 119 brought up is at the end.

- **Crossing edits deadlock**: fixed. `SkusService` runs the whole transaction once more on `40P01`, for a create and an edit; a second one in a row still answers `500`. The comment on `addBarcodes` says what the order covers. Two tests force the deadlock every time and fail without the retry. Two edits that trade barcodes both get `409`, as they would one after the other: each barcode is still on the other product.
- **No index for the list**: fixed. `skus (client_id, created_at DESC, id DESC)` is in the migration and the schema, `NULLS FIRST`, because Drizzle's own `NULLS LAST` would not serve the query's order. A plan over 50,000 products reads it with no sort. The substring search still scans: when a catalog grows, `pg_trgm` indexes on `sku` and `name` are one small migration (for the spec's Follow-up, which the main session edits).
- **Locking read with no column list**: fixed, the columns are named.
- **Edit form checks the whole product**: fixed. An edit checks and sends only what the person touched.
- **"Edit" and `archived_at`**: fixed. The answer's `status` is `archived` when either mark is set, the same rule that refuses the edit.
- **Client list down**: fixed. The page says the list is not narrowed to the picked client, with Retry.
- **`clientIdParam` and `drawerStateOf`**: fixed. Both, with `isNotFound`, are in `lib/drawer-param.ts`; the first is now `recordIdParam`.
- **`stoppedAt(8, ...)`**: fixed. The test finds the migration by its name, so a new number needs no edit there. The migration is now 0010, on slice 1 of spec 0013, and the AC-10 search was repeated there (verify file).
- **Moderator, states resting on a hand run script**: fixed. Browser tests cover the error state with Retry, the empty state and the failed photo.
- **Greptile P1 on PR 119, an edit could undo a colleague's change**: fixed. The form keeps the product it opened with and compares with that until it closes. "Only touched fields are sent" did not cover it because "touched" was worked out against the drawer's product, which could be refreshed under the open form, so fields nobody touched looked changed, the barcode list among them. A browser test holds the answer back until Edit is open, and fails without the fix.
- **Found while looking for the same pattern**: a read still on its way when a save finished could put the old values back on screen; such reads are now dropped (browser test, fails without it). And focus on the first field with an error could come before React had drawn the error; it now waits for the drawing.
- **Left as the spec has it**: a list or a group that the person does change is sent whole (barcodes, and the three dimensions together), so the later save wins on those (spec 0014, AC-8 and Consequences).

### Independent review of PR 119 after the P1 fix (Greptile was out of credits)

Five findings, all in the product form, all fixed. Each has a browser test that fails on the form as it was.

- **A save cancelled another product's first read**: fixed. Only the lists and the saved product's own read are dropped, so a drawer opened meanwhile finishes loading.
- **After a save with no clear answer, putting the old value back was not sent**: fixed. The fields of such a save (no answer, a lost connection, a 5xx) go out with the next one, also at their old value, and the list and the drawer ask the server again. Nothing is repeated by itself.
- **A slow create opened its drawer on another page**: fixed. The toast shows; the address changes only while the form is there.
- **A refused save after Back was silent**: fixed with a toast, "Product not saved." and the reason. When the outcome is not known it says "The product may not be saved.", because it may be.
- **Typing during a save was lost**: fixed. The fields are inert while it runs, focus waits on the button, and the fields are usable again before focus moves to an error.
