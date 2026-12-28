# Verify: CSV order import, PR 1 (spec 0025, tasks 1 and 2)

**Date**: 29 Dec 2026 · **Branch**: `phase-1/0025-csv-import-1`, on `main` at `8721c87` · **By**: builder C (Opus 5.6)
**Contract**: [spec 0025](../specs/0025-csv-order-import.md), the server side: AC-1 to AC-5, AC-8, AC-11, and the storage half of AC-9. Migration 0018.
**Verdict**: every criterion of PR 1 has a passing test over HTTP on PostgreSQL 16, as the app login. Nothing was driven through the web app: there is no screen yet (PR 2).

"API" is `apps/api/src/imports/imports.e2e.test.ts` (19), "file" `apps/api/src/imports/csv-file.test.ts` (19), "db" `packages/db/src/imports/imports.test.ts` (5), "domain" `packages/domain/src/imports/imports.test.ts` (54).

## Evidence

| AC | Where | What it shows |
| --- | --- | --- |
| 1 | file; API "AC-1" | UTF-8 with and without a byte order mark; exactly 5 MB and exactly 5,000 rows are read; one byte and one row more, another encoding, no header, Excel, semicolons or tabs are refused with their code and the limit, and no job, row, order or audit row is left; an archived client is `409 CLIENT_ARCHIVED` |
| 2 | domain; API "AC-2" | the guess, the client's last choice for the same header (not another client's), a new choice with the preview worked out again, `missingFields` for a required field without a column, wrong columns `422`, a started import `409 IMPORT_STARTED`; the template reads back with every field found |
| 2, route | API "the template route is not taken for an import" | `GET /imports/template.csv` answers the file, not `400` from `/:id` |
| 3 | domain; API mixed file | rows of one reference are one order, also apart; one different address field makes every row `ROWS_DISAGREE`; a product is found by its code only |
| 4 | API "gives every row of a mixed file one outcome, and the counts add up" | 19 rows, 3 ready, 4 waiting, 1 already imported, 11 errors; the sum is the row count (also a check in the table); no order is made |
| 5 | domain; API mixed file, "500 lines" | each reason; 196 characters pass and 197 do not; 100,001 and 0 are refused; 500 lines pass and 501 do not; Canada waits as outside our area |
| 8 | domain; API "AC-8" | exactly the unreadable rows, the file's own columns, "Error" last, `=`, `+`, `-` and `@` defused; the corrected file reads back |
| 9, storage | API "AC-1", "AC-9"; db | the stored rows show no name, address, city or ZIP; a row's ciphertext reads in no other row, import or org; `purge_after` is 30 days on; after a purge `410 ROWS_PURGED` and the counts stay; no log line of the whole file holds a cell, a column or a file name. The purge job is PR 2 |
| 11 | API "AC-11" | all six routes: signed out `401`; operator, finance, client viewer `403`; admin, supervisor, client admin pass; another client's or org's import `404`; an upload for a client outside the scope `404`; nothing written |
| Both tables, row level security | db; `rls.test.ts`; `schema.test.ts` | only the scope's clients in both tables; no insert or update outside it, no delete; only the columns the spec names can change |
| `app.imports_to_purge` | `auth-schema.test.ts`, `rls.test.ts`, db | security definer, pinned search path, `pns_relay` only, ids only; due imports of every org, after an id, 1,000 at most, purged and later ones left out |
| Migration | `migrations.test.ts` | an order that exists is unchanged; it waits for no reader; behind a stuck write it gives up, leaves nothing and passes the next time |
| Audit | API | `import.created` with `rowCount`; `import.mapping_changed` once, only when the columns changed, without details |

AC-6, AC-7 and AC-10 are PR 2.

## Checks

Typecheck, lint, format check, knip, `db:check`, `check-migrations` and the lockfile policy check pass. Tests run here: the four files above, all of `packages/domain` and `packages/shared`, and `migrations`, `rls`, `schema` and `auth-schema` in `packages/db`. The full suites and the browser tests were left to GitHub.

## Found while verifying

- The CSV parser needs about 30 µs for each empty line and for each row of another width, so a 5 MB file of empty lines held the API for minutes. Empty lines are now skipped inside the parser, and a file with more than 10,000 rows of another width (blank ones count) is refused as `TOO_MANY_ROWS`. A test reads eight such 5 MB files.

## Differences from the spec

Things the spec does not say, decided on the safe side. Each is easy to change.

1. **A good row waits with the bad row of its order** (`ORDER_HAS_ERRORS`). Else the order is made without that line, ships short, and its reference is taken when the corrected row comes.
2. **More cells than the header is an error** (`TOO_MANY_CELLS`). A comma without quotes moves the values after it one column on, so an address would be wrong. Not in the list of AC-5.
3. **A placed date that can't be read is an error** (`DATE_INVALID`). `YYYY-MM-DD` and `MM/DD/YYYY`, with or without a time. A date alone is stored as noon UTC, so it is the same day all over the US.
4. **`NO_HEADER` also means that the first row looks like data**: a cell that is only a number or holds an `@`. A file without a header would lose its first order and store customer details as column names, which are not encrypted. The same code for more than 500 columns or a name over 200 characters.
5. **Tabs are `WRONG_SEPARATOR` too**, and a quote that never closes or a row of more than 500 cells is `NOT_CSV`.
6. **A two letter country must be a real code**: `XX` is `COUNTRY_UNKNOWN`.
7. **The leading apostrophe we write in the error file is taken off when it comes back**, so a corrected file keeps its reference and phone.
8. **The mapping holds the column's place, counted from 0**, not its name: two columns may have one name.
9. A file with a header and no rows is an import of 0 rows.
10. An error wins over "already imported" when both are true.
11. SKU codes ignore letter case, as the column does. A product that is archived waits as `sku_unmapped`.
12. The answer also has `fileName`, `missingFields`, `purgeAfter` and `purged`.
13. `@types/multer` was not needed; only `csv-parse` 7.0.3 (25 Sep 2026) was added.

`packages/domain/src/browser.test.ts` is outside the file row of the plan: the main session agreed (29 Dec 2026). It gained the five names that `browser.ts` now exports; 0023 PR 2 adds one to the same list.

## For the PRs that follow

- 0022 PR 2 makes `channelHold` a required fact: `packages/db/src/imports/plan.ts` then needs `channelHold: false`.
- PR 2: `toOrderInput` in the same file builds the `importOrder` input the preview checked; export it, do not write a second one. The four counts must always add up to `row_count` (a check in the table).
- PR 2 sends the file through the Next.js proxy for the first time: try a 5 MB one there.
