# Verify: CSV order import, PR 2 (spec 0025, tasks 3 to 5)

**Date**: 29 Dec 2026 · **Branch**: `phase-1/0025-csv-import-2`, on `main` at `78fe32f` · **By**: builder B (Opus 5.6)
**Contract**: [spec 0025](../specs/0025-csv-order-import.md) with edits H1 to H7: AC-6, AC-7, AC-9 (the purge), AC-10, and the screens for AC-1, AC-2, AC-4, AC-8 and AC-11. No migration.
**Verdict**: every criterion has a passing test, on PostgreSQL 16 as the app login and in the built app in a browser. GitHub was red on the first push (60ec84e): the upload gate test of PR 1 failed by chance, as on `main`. It is fixed here; see "After the review".

"jobs" is `apps/worker/src/import-jobs.test.ts` (13), "API" `apps/api/src/imports/imports.e2e.test.ts` (24), "web" `apps/web/lib/imports.test.ts` (10), "browser" `apps/web/e2e/csv-import.spec.ts` (7, after the 7 of the sign in story).

## Evidence

| AC | Where | What it shows |
| --- | --- | --- |
| 1 | browser "AC-1, AC-2"; web | No client, no file, Excel, semicolons, a first row of data and a file over 5 MB are told on the form; `429` says to try again in a moment; nothing is stored |
| 1, proxy | browser "a 5 MB file" | A file of exactly 5 MB with 5,000 rows goes through the Next proxy, and all 5,000 orders are made (about a minute here) |
| 2 | browser "AC-2, AC-4, AC-8"; web | Each field shows its column; a missing required one blocks the start; another choice works the preview out again; the template downloads |
| 4 | the same; jobs | Four numbers that add up; "Stock is checked after the import"; each row with its reason; no cell of a customer on the page |
| 6 | jobs "AC-6"; browser "AC-6, AC-7" | Ready to ship, New with its reason, an unknown code and an archived product as typed lines, Canada, a repeat and an unreadable order in one file; one `order.imported` each; upload time as placed date; 100 orders in a transaction; progress and final numbers |
| 7 | jobs "AC-7"; API; browser | Two starts at once: one `409 IMPORT_RUNNING`; five starts, two jobs at once and other files with the same orders at once: each order once, the rest "Already imported"; `done` answers `200` and writes nothing |
| 8 | browser; web | The error file after preview, defused, with its byte order mark; a `404` or `410` is an error in a toast and saves no file |
| 9 | jobs "AC-9", "the whole way" | Due files of two orgs are emptied, one of an archived client: cells, references, file name, header; counts, outcomes, links and reasons stay; later ones are left; `import.purged` without details; the queue runs it, daily at 08:57 UTC. No log line holds a cell |
| 10 | jobs "AC-10" (3 tests); browser | Archived client: `failed` with `CLIENT_ARCHIVED`, rows `pending`, a new start finishes; a stop between two batches goes on with the rest; one order that fails stops no other, and the last try ends with `INTERNAL_ERROR` |
| 11 | API "AC-11"; jobs "tenant isolation"; browser | The start: `401`, `403` for operator, finance and client viewer, `404` for another client's or org's import; a job for another org or client touches nothing; an operator gets the not found page; a client admin sees only their client |
| H1 | API "needs a key"; "sends the job once" | `422` without a right key, `MAPPING_INCOMPLETE`, `IMPORT_RUNNING`, `ROWS_PURGED` in every status |
| H2 | API | `outcomes` add up beside the four preview counts |

Looked at by eye: upload, preview (1280 and 390 px), running and done. Axe finds nothing serious on the upload page and the preview.

## Differences from the spec

Where the spec is silent, decided on the safe side.

1. The files whose rows are read together are picked by order, not by row: 100 orders with all their rows, also when these lie far apart.
2. An order that fails for a reason of its own (a database error) leaves its rows `pending`; the others go on, and the job then fails and tries again. With 12 tries the import may say "Importing" for over an hour before it becomes `failed`.
3. The purge ends an import that still says `importing`: `failed` with `ROWS_PURGED`, or `done` when every row was tried.
4. A row whose reading fails only at the import (our rules changed since the preview) becomes an `error` with its reason. The preview counts stay.
5. After the import a row keeps the reasons the preview gave.
6. The purge takes imports in every status, also one that still says `importing`. One that fails does not stop the others; the job then tries again.
7. The start answers `200`, not `201`: nothing is made yet.
8. The screen has a button "Check again" (it saves the same columns), because the same file again answers the stored preview (difference 19 of PR 1).
9. The screen offers no start when no row is ready or will wait. The API does not refuse it.
10. `api()` in the web app can send a file, receive one, and wait longer: 3 minutes for an upload.
11. The two jobs are tested in one file, `import-jobs.test.ts`.

## After the review

[The review](2026-12-29-csv-import-2.md) lists each fix. The gate tests passed 15 of 15 runs here, 5 of them with every core busy. They fail when the gate lets three in and when it does not give a place back; the paging test fails when the purge stops after one page.

## Known and left

- An order that keeps failing: the follow-up of MIN-1 in the review.
- An import whose job is lost stays `importing` (Q2 of the wave 6 plan, a follow-up).
- Two files with the same new orders that run at once may make one wait for its retry. Today one worker reads this queue one job at a time.
- 0022 PR 2 (#157) adds `channelHold: false` in `packages/db/src/imports/plan.ts`; the place is unchanged.
- The full suites are left to GitHub.
