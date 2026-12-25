# Verify: product catalog (feature 13, spec 0014)

**Date**: 25 Dec 2026 · **Branch**: `phase-1/0014-sku-catalog` · **By**: builder agent (Opus 5.6)
**Contract**: [spec 0014](../specs/0014-product-catalog-skus/index.md), AC-1 to AC-19.
**Verdict**: PASS. Every criterion has evidence below. The branch sits on slice 1 of spec 0013 (PR 115, `0181758`), and the migration is `0010_sku_catalog`, with its number, journal entry and snapshot made on top of that slice's 0009.

"API test" is `apps/api/src/skus/skus.e2e.test.ts` (32 tests, the real API on PostgreSQL 16 as `pns_app`). "Browser test" is `apps/web/e2e/product-catalog.spec.ts` (23 tests). "Live script" is a Playwright and SQL script run by hand against the kept stack (`E2E_KEEP=1`, offset 20). "Stubbed" marks an answer the browser was given in place of the API's.

## Evidence ledger

| AC | Check | Where | Result |
| --- | --- | --- | --- |
| 1 | Product, barcodes, audit row and event in one transaction | API test `writes the product, its barcodes…`; live SQL | `201`; one row in each; event `{ skuId }` marked sent; 0 rows in `pgboss.job` for it |
| 1 | Any failure writes nothing | API test `writes nothing when the last write fails` | a forced failure on the event answers `500`; the counts of products, barcodes, audit rows and events are unchanged |
| 2 | Field rules, strict body | unit `packages/domain/src/skus/product.test.ts` (each rule broken on create and on edit); API test `AC-2, AC-8` | `422 VALIDATION_FAILED` naming the field; the value is not in the answer; nothing written |
| 3 | Code unique per client | API tests `AC-3` | `Dup-1` then `dUP-1` gives `409 SKU_CODE_TAKEN`, also when the first is archived; the other client gets `201`; two at once give one `201` and one `409` |
| 4 | Barcode unique among live ones | API tests `AC-4` | `409 BARCODE_TAKEN` with `index` 2 and the holder's `skuId`; free for another client; free again after removal; 21 or a repeat gives `422`; two requests with the same three in opposite order give `201` and `409`, no deadlock |
| 5 | Which clients accept products | API test `AC-5` | onboarding, active, paused `201`; other org and missing `404 Client not found`; archived by status or by date `409 CLIENT_ARCHIVED`. Out of scope: the supervisor test |
| 6 | Scope, `clientId`, `q`, paging, archived left out | API tests `AC-6`, `AC-18`; live SQL | five rows with one timestamp page with none skipped; `%`, `_` and `\` match themselves; 63 products over two pages in the exact order of the SQL query |
| 7 | Read one | API test `GET /skus/:id` | hidden, other org and missing give the same `404 Product not found`; no audit row; an archived product still reads |
| 8 | Edit | API tests `AC-8` | only sent fields change; one audit row and one event name them; a no change edit writes nothing; `409 SKU_ARCHIVED` for either archive mark, `409 CLIENT_ARCHIVED`; a taken barcode undoes the rename in the same request; two edits at once both count |
| 4, 8 | Requests that cross | API tests `two edits that trade barcodes…` and `a create and an edit that cross…`, with a forced deadlock | the ended transaction runs once more: two edits that trade barcodes both get `409 BARCODE_TAKEN`; an edit crossing a create gets `200` and is written once. Without the retry both tests fail with a `500` |
| 9 | `catalog.manage` | policy snapshot; API test on `/me` and on writes | admin and supervisor only; the other four get `403` and one `authz.denied` row per try |
| 10 | Migration | `packages/db/src/migrations.test.ts` | barcodes copied trimmed, empty ones skipped, column gone; a 300 character barcode fails it and leaves the old schema whole |
| 10 | Index for the list | `EXPLAIN ANALYZE` as `pns_app`, 50,000 products over 5 clients | one client's first page reads `skus_client_id_created_at_id_idx` and does not sort; 0.1 ms |
| 10 | Who reads `skus.barcode` | see "AC-10 check" | nobody |
| 11 | Database rules as `pns_app` | API test `AC-11`; `rls.test.ts`; `schema.test.ts` | `client_id`, `org_id`, `barcode` updates and `DELETE` give `permission denied`; `23503`; `23505`; other client's rows invisible; both tables' grants pinned column by column |
| 12 | Photo | API test `AC-12`; `products-table.test.tsx`; live script | `imageUrl` always present, refused in a body; tile for null, image when set, tile when the image fails to load ([first row](evidence/2026-12-25-sku-catalog/list-1280-light.webp)); browser test `a photo shows when it loads…` |
| 13 | The client list is down | browser test `with the client list down…` | the list says it is not narrowed to the sidebar's pick, with Retry |
| 13 | The page | browser test; live script | [light](evidence/2026-12-25-sku-catalog/list-1280-light.webp), [dark](evidence/2026-12-25-sku-catalog/list-1280-dark.webp), [390 px](evidence/2026-12-25-sku-catalog/list-390-light.webp), [390 px dark](evidence/2026-12-25-sku-catalog/list-390-dark.webp); Client column hidden for a sidebar pick and for a [one client caller](evidence/2026-12-25-sku-catalog/client-admin-1280-light.webp); `?q=` survives a reload; typing eight characters sends one request |
| 13 | On a phone the SKU shows under the name (owner, 25 Dec 2026) | browser test `on a phone the code sits under the name…`; live script | grey, one line, rows still 44 px; hidden from 768 px up |
| 13 | Loading, empty, error | live script (list delayed); browser tests (empty and `500` stubbed) | busy rows; [No products yet](evidence/2026-12-25-sku-catalog/empty-1280-light.webp) ([390 px](evidence/2026-12-25-sku-catalog/empty-390-light.webp)) points to the one New product button in the title bar (owner, 25 Dec 2026); "No products match your search"; error with Retry, and Retry loads the rows |
| 14 | Drawer | browser test; `products-table.test.tsx` | [light](evidence/2026-12-25-sku-catalog/drawer-1280-light.webp), [dark](evidence/2026-12-25-sku-catalog/drawer-1280-dark.webp), [390 px](evidence/2026-12-25-sku-catalog/drawer-390-light.webp); another client's id, an unknown id and junk all read "Not available"; Edit only with the permission. The name shows once, as the title, and a long one wraps there in full (owner, 25 Dec 2026; browser test `a long name…`). The Archived tag: static markup, and seen in the live script |
| 15 | New product | browser test; live script | missing fields named before the call; Enter adds a barcode; a taken SKU shows under SKU; [a taken barcode](evidence/2026-12-25-sku-catalog/form-409-1280-light.webp) shows under Barcodes and marks which one; toast, list and drawer after success; starts on the sidebar's client |
| 15 | A save with no answer | browser test (the web's 30 seconds cut to 2) | the form stays with its values and "may or may not have gone through"; one POST only; the fields take no typing while the save runs |
| 16 | Edit | browser test | body sent is exactly `{ weightOz: 32, barcodes: [...] }`; a field left alone is neither checked nor sent (unit test); toast; drawer and row show the new values; saving with no change sends nothing ([dark](evidence/2026-12-25-sku-catalog/form-1280-dark.webp), [390 px](evidence/2026-12-25-sku-catalog/form-390-light.webp)) |
| 16 | The product changes elsewhere while the form is open | browser tests `an edit never undoes what a colleague changed…` and `an old answer that arrives after a save…` | a rename sends `{ name }` only, and the colleague's weight and barcode stay; a late old answer does not bring old values back. Each fails without its fix |
| 15, 16 | The person moves on while a save runs | browser tests `it leaves another product that is still loading alone`, `a refusal nobody is there to see…`, `a create that ends on another page…` | the other product loads; a refusal becomes a toast; a create on another page shows its toast and leaves the address alone |
| 16 | A lost answer, then the old value put back | browser test `after a lost answer…`; unit tests of `readEdit` and `outcomeUnknown` | the drawer shows what the server holds; the second save sends the old value; two requests in all, none repeated by itself |
| 17 | Registries, no values | API tests; live SQL and API log | details hold counts only; 0 audit rows, events or log lines hold the test's codes, names or barcodes |
| 18 | Isolation and roles | API test `AC-18`, in `pnpm run ci` | the whole role table, forged keys `422`, signed out `401` on all four |
| 19 | Browser walk and axe | browser test, in `pnpm e2e` | passes; no serious or critical axe issue on the list, drawer and form, light and dark, 1280 and 390 px |

The browser console showed only the failed requests these checks caused on purpose.

## AC-10 check

Run on 25 Dec 2026 over `apps/` and `packages/`, outside tests, against `0181758` (slice 1 of spec 0013), and before that against `origin/main` at `d17b045`:

- `barcode`: only `skus.barcode`'s own definition in `packages/db/src/schema/catalog.ts`, and the scan field's icon and showcase label in the web, which are not the column.
- `skus`: slice 1 of spec 0013 reads it in two places, and each names its columns: `readOrderFacts` (`packages/db/src/orders/command.ts`, `id` and `status`) and the line check in `packages/db/src/orders/import.ts` (`id`). The test helper `createTestOrder` reads `id`. The rest is the table's definition and the foreign key of `order_lines`.
- No `select()`, `returning()` or relational query names every column of `skus`.

So the drop stays in this migration. If `main` holds anything beyond `0181758` when the PR opens, search again.

## Found during verify

- Fixed: the drawer's wide details sat in an extra wrapper inside the definition list, a serious axe issue.
- Fixed in the review round: the first try at the SKU under the name squeezed both to nothing on a phone. The screenshot showed it and the test did not, so the test now checks their width; it fails on that build.
- Known, from the spec: weight shows to 0.1 oz (`formatWeight`), so 5.25 oz reads "5.3 oz" on screen. The form shows the exact value.

## Files outside the plan's table

Allowed by the main session during the build, each the smallest edit: `apps/web/lib/api.ts` (`PATCH` in the method type; the timeout and session handling already treat every method but GET as a write), `apps/web/lib/nav.test.ts`, `packages/domain/src/browser.test.ts`, `packages/shared/src/audit.test.ts` (a list passes only when it holds enum values; a list of free text, of ids, of objects or of lists still fails, and a test proves it), `apps/web/lib/skus.test.ts` (new).

In the review round, imports and the renamed call only, no change for clients: `recordIdParam` (was `clientIdParam`), `drawerStateOf` and `isNotFound` moved from `apps/web/lib/clients.ts` to `apps/web/lib/drawer-param.ts`; `apps/web/lib/clients-query.ts`, `apps/web/lib/invites.ts` and `apps/web/lib/clients.test.ts` follow.

## Checks run

On `0181758`, with migration 0010:

- `pnpm run ci`: green (web 491 after the last fixes, which touched only the web; api 313 with 2 skipped, db 137, domain 154, worker 27, shared 15, email 5). The 2 skipped are `launch.test.ts`, which runs on Linux only; every database test ran, the journal's "is in time order" among them.
- `pnpm e2e`: 130 of 130, after the last fixes for PR 119.
- `pnpm --filter @pns/db run db:check`: no schema changes; `check-migrations` against `0181758`: ok.

One test can still fail now and then for a reason outside this branch: `backup.test.ts`, "a dump that hangs…", also sees the temporary folders of `backup-cli.test.ts`. The fix is on `fix/backup-test-collision`.
