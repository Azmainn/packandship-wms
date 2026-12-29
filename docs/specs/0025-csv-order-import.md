# 0025. CSV order import

**Date**: 2026-12-27
**Status**: Accepted (Ayaz, 27 Dec 2026)
**Changed on 29 Dec 2026**: edits H1 to H7 of the wave 6 plan (`docs/reviews/2026-12-29-wave-6-plan.md`), all for PR 2: the start route, the import answer, the job, the purge, the screens and what PR 1's review left owed. Sentences that end with "(agent default, Ayaz to confirm)" fill a silence in this spec and wait for Ayaz.

## Summary

A person uploads a CSV file of orders for one client, checks a preview that shows how the columns were read and what will happen to every row, and then starts the import. Rows that can ship become Ready to ship, rows that are readable but can't ship yet wait in New with their reason, and rows that can't be read go to an error file. The same file imported five times creates each order once. For building, it means two tables (migration 0018), seven routes (six in PR 1; Ayaz, 28 Dec 2026), two worker jobs (the import and the purge) and one screen at two addresses.

**Owner basis (Ayaz, 27 Dec 2026, ADR 0006)**: a readable row is imported and waits in New with its reason, like a manual order saved incomplete; the preview shows three counts first (ready, will wait, can't be read). The people who create orders may import: admins, supervisors and client admins. The tables were confirmed.

Scope row: 22 in `docs/scope/oms-core.md`. Build approach: Tracer Bullet. Tier: GA. Two PRs; both are two key (PR 1: `packages/db/`, the migration; PR 2: `apps/worker/`; Ayaz, 28 Dec 2026). Migration 0018.

## Context

Manual entry (spec 0016) is fine for one order and useless for two hundred. `importOrder` already takes the source `csv`, gives such an order one of our numbers, and stores it in the client's "Manual and CSV" store with the file's own reference as `source_id`, unique per store. Spec 0013 asked this feature to commit a long file in batches and never to drop a row silently.

A file holds customer names and addresses, so it must be encrypted at rest and not kept forever. The app has no file store of its own yet.

The scope row and the blueprint speak of "draft or ready orders". There is no draft status: an order that can't ship yet waits in New with a reason.

## Requirements

**User stories**:

- As a client admin, I want to upload my day's orders in one file, so that I don't type each one.
- As the person uploading, I want to see what will happen to every row before anything is saved, so that I can fix the file first.
- As the person uploading, I want an error file with the rows that failed and why, so that I can correct and upload only those.

**Acceptance criteria**:

- **AC-1 (upload)**: A holder of `orders.create` uploads a file for one client in their scope. Accepted: `UTF-8` text (with or without a byte order mark), comma separated, a header row, at most 5 MB and 5,000 data rows. Anything else is refused whole with a message that names the limit (`FILE_TOO_LARGE`, `TOO_MANY_ROWS`, `NOT_UTF8`, `NO_HEADER`); nothing is stored. An Excel or other binary file is `422 NOT_CSV`, a file separated by semicolons is `422 WRONG_SEPARATOR`, and an upload for an archived client is `409 CLIENT_ARCHIVED`, as `POST /orders` answers (Ayaz, 28 Dec 2026). `NO_HEADER` also covers a first row that looks like data (a cell that is only a number, a phone or a ZIP, or that holds an `@`), more than 100 columns, and a column name over 200 characters: column names are not encrypted (Ayaz, 29 Dec 2026). The same file for the same client, by its SHA-256, answers the import that is there with `200` instead of `201`, and writes nothing, until that import is purged (Ayaz, 29 Dec 2026). A quote that is opened and not closed where its value ends is `422 NOT_CSV` with its line, because it would make one row of several. At most two uploads run at a time in one API process; the next is `429 TOO_MANY_UPLOADS`, and an upload that is cut off is `400 UPLOAD_ABORTED`.
- **AC-2 (columns)**: The columns are guessed from the header names (and from the client's last import when its header matches). The preview shows each of our fields with the file column it was read from; the person can change any of them, and the preview is worked out again. Required fields: order reference, SKU code, quantity. A required field with no column blocks the start. A template file can be downloaded.
- **AC-3 (orders from rows)**: Rows with the same order reference form one order with several lines. They must agree on every address field, else all of them are errors (`ROWS_DISAGREE`). A product is named by our SKU code only. If one row of an order can't be read, every row of that order is an error (`ORDER_HAS_ERRORS`), so no order ships short (Ayaz, 29 Dec 2026).
- **AC-4 (the four outcomes)**: The preview gives every row one outcome and the page shows four counts that add up to the number of rows: **Ready** (address complete, every product known and active; the page adds "stock is checked after the import"), **Will wait** (readable, with its reasons: address gap, unknown SKU code, outside our area, client not active), **Already imported** (the reference exists for this client), **Can't be read** (with its reasons). An error wins over "already imported" when both are true (Ayaz, 29 Dec 2026). A test proves the sum for a mixed file.
- **AC-5 (what can't be read)**: A row is an error when the order reference, the SKU code or the quantity is missing; the quantity is not a whole number from 1 to 100,000; the country is neither a two letter code nor an English country name the list knows (`COUNTRY_UNKNOWN`); a value is longer than `importOrder` allows (an order reference holds at most 196 characters; Ayaz, 28 Dec 2026); an order has more than 500 lines. A row with more cells than the header is an error (`TOO_MANY_CELLS`): a comma without quotes would shift the address (Ayaz, 29 Dec 2026). A placed date that can't be read is an error (`DATE_INVALID`); it is read as `YYYY-MM-DD` or `MM/DD/YYYY`, and a date without a time is stored as noon UTC (Ayaz, 29 Dec 2026). A two letter country must be a real code, so `XX` is `COUNTRY_UNKNOWN` (Ayaz, 29 Dec 2026). A country that is recognised and is not the warehouse's country is not an error: the order is imported and waits as "Outside our area" (spec 0022). An empty country means the warehouse's country.
- **AC-6 (start)**: The person starts the import once the preview is shown. The job imports order by order through `importOrder` (source `csv`, the reference as `sourceId` through `csvSourceId`; Ayaz, 28 Dec 2026), 100 orders per transaction batch, each order in its own savepoint, and writes each row's outcome. An unknown SKU code becomes a typed line with no product (spec 0016), which a person matches later (spec 0019). The page shows progress and the final counts.
- **AC-7 (once)**: The same file started five times, or two people starting it at the same moment, creates each order once; the other rows end as "Already imported". A reference that exists is skipped, never updated.
- **AC-8 (error file)**: After the preview and after the import the person can download a CSV of the rows that can't be read: the file's own columns in their order plus a last column "Error" with the reasons in plain words. A cell that starts with `=`, `+`, `-` or `@` is written with a leading apostrophe, so a spreadsheet never runs it. The full width forms of these signs count too.
- **AC-9 (privacy)**: The rows are stored encrypted with the data keys and are emptied 30 days after the upload by a daily job; counts, outcomes and order links stay. The purge also empties what is stored as plain text and may hold a customer's details: the file name, the header and the order references (Ayaz, 29 Dec 2026). No log line holds a cell.
- **AC-10 (stops)**: If the client is archived or the import is refused for another reason that hits every order, the job stops, marks the import `failed` with the code, and the rows not yet tried keep the outcome `pending`. It can be started again. When the job itself keeps failing, its last attempt marks the import `failed` with `INTERNAL_ERROR` before it throws (agent default, Ayaz to confirm).
- **AC-11 (roles and isolation)**: Operators, finance and client viewers get `403`. A client admin can upload only for their own client and sees only their own client's imports; another client's import answers `404`.

## Options considered

### Option 1: Preview stored in Postgres, import in the worker

The upload is parsed at once, its rows are stored encrypted, and a job imports in batches.

**Pros**:

- No new service; the preview, the error file and a restart all read the same rows.
- A big file never holds a web request open.

**Cons**:

- Up to 5,000 encrypted rows per import sit in the database for 30 days.

### Option 2: File in object storage, parsed twice

The file goes to R2; the preview parses it, and the job parses it again.

**Pros**:

- The database stays small.

**Cons**:

- The app has no file store yet, so this adds one, with keys and signed links, for a 5 MB file.

## Decision

**Chosen option**: Option 1: preview stored in Postgres, import in the worker.

**Implementation skills**: `nestjs` · `nestjs-feature` · `nestjs-testing` · `supabase-postgres-best-practices` · `tanstack-query` (`.agents/skills/`)

**Calls made by the spec writer** (the owner may overrule):

- A country written as an English name is read from a fixed list in `packages/domain` (runner up, my earlier call: every name is an error, which would have refused readable foreign orders).
- The client's last column choice is offered again; no separate table keeps it.
- Parser: `csv-parse` (runner up: `papaparse`). The builder checks the 3 day rule for new versions.
- Semicolon files and Excel files are refused with a clear message (runner up: guess the separator).
- The Ready count does not wait for stock; the page says so.

## Rationale

The owner's answer makes the import behave like manual entry, so the same order checks decide every row and the preview only has to run them without saving. Storing the parsed rows gives the preview, the error file and the restart one source, and the size limit keeps that cheap. Batches with a savepoint per order follow spec 0013's note and keep one bad order from undoing ninety nine good ones.

## Feature design

**Data model sketch** (migration 0018; both tables have `org_id`, `client_id`, row level security, their policies and grants in the same file):

| Table | Columns |
| --- | --- |
| `import_jobs` (new) | `id`, `store_id` (the client's manual store), `file_name`, `file_sha256`, `row_count`, `header jsonb` (the file's column names), `mapping jsonb` (our field to column), `status` (`previewed`, `importing`, `done`, `failed`), `ready_count`, `waiting_count`, `duplicate_count`, `error_count`, `error_code`, `created_by`, `created_at`, `started_at`, `finished_at`, `purge_after`, `purged_at` |
| `import_rows` (new) | `job_id`, `row_no`, `order_ref`, `cells_enc` (emptied at purge), `outcome` (`pending`, `created`, `already_imported`, `error`), `preview` (`ready`, `will_wait`, `already_imported`, `error`), `reason_codes text[]`, `order_id`; key `(job_id, row_no)` |

`orders` is not changed: the once only key is the existing unique `(store_id, source_id)`.

Migration 0018 also carries what PR 2 needs, because PR 2 has no migration (Ayaz, 28 Dec 2026):

- Column grants for both PRs, and no `DELETE`. `import_jobs` `UPDATE`: `file_name` and `header` (for the purge; Ayaz, 29 Dec 2026), `mapping`, `status`, the four counts, `error_code`, `started_at`, `finished_at`, `purged_at`. `import_rows` `UPDATE`: `order_ref`, `preview`, `outcome`, `reason_codes`, `order_id`, `cells_enc`.
- The finder `app.imports_to_purge(p_before, p_after_id, p_limit)` for the daily purge, which has no org to start from. It is built like `app.store_tokens_to_renew` (migration 0017): `SECURITY DEFINER`, ids only (`org_id`, `client_id`, `job_id`), `pns_relay` only, pinned `search_path`, revoked from `PUBLIC`, limit capped at 1,000, with its catalog test.
- An index on `purge_after` where `purged_at IS NULL`.
- Indexes on `(client_id, file_sha256)`, for the same file again (Ayaz, 29 Dec 2026), and on `(client_id, created_at DESC, id DESC)`, for the client's last import.

The purge sets `file_name` to `''` and `header` to `[]`, sets `cells_enc` and `order_ref` to `NULL` on every row, and stamps `purged_at` (Ayaz, 29 Dec 2026). `mapping` holds only places of columns and stays.

**State transitions**: an import goes `previewed` to `importing` to `done` or `failed`; `failed` may go to `importing` again.

**API surface** (under `/api/v1/imports`, all `orders.create`):

| Endpoint | Method | Key inputs | Key outputs | Key errors |
| --- | --- | --- | --- | --- |
| `/` | POST | multipart: `clientId`, `file` | the import with counts and mapping; `201`, or `200` with the import this file made before (Ayaz, 29 Dec 2026) | `400 UPLOAD_ABORTED`; `404`; `409 CLIENT_ARCHIVED`; `429 TOO_MANY_UPLOADS`; `413 FILE_TOO_LARGE`; `422 TOO_MANY_ROWS`, `NOT_UTF8`, `NO_HEADER`, `NOT_CSV`, `WRONG_SEPARATOR` (Ayaz, 28 Dec 2026) |
| `/:id` | GET | none | status, counts, mapping, header | `404` |
| `/:id/rows` | GET | `preview?`, `cursor`, `limit` | rows: number, reference, outcome, reasons, order link | `404`; `410 ROWS_PURGED` |
| `/:id/mapping` | PUT | `mapping` | the import, worked out again | `409 IMPORT_STARTED`; `422` |
| `/:id/start` | POST | header `idempotency-key` | the import | `409 MAPPING_INCOMPLETE`, `IMPORT_RUNNING`; `410 ROWS_PURGED` |
| `/:id/errors.csv` | GET | none | the error file | `404`; `410 ROWS_PURGED` |
| `/template.csv` | GET | none | the template | none |

The template route is declared before `/:id`, because `GET /imports/template.csv` would otherwise match `GET /imports/:id`; a test shows it (Ayaz, 28 Dec 2026).

The start route (PR 2): the `idempotency-key` header is required and checked for shape but not stored, because the status makes a start once only; an import that is `importing` answers `409 IMPORT_RUNNING`, one that is `done` answers `200` and writes nothing, and a purged one answers `410 ROWS_PURGED` (agent default, Ayaz to confirm).

The import answer (PR 2) gains `outcomes` (`pending`, `created`, `alreadyImported`, `error`), counted from the rows, and the four preview counts stay (agent default, Ayaz to confirm).

**Jobs and events** (PR 2):

- The event `import.started` (`{ importId }`) routes to the job `orders.import-file`, on the patient queue options of `apps/worker/src/queues.ts`.
- The job `imports.purge` runs daily from `scheduleDefinitions`.
- The import job runs as the system, under the import's org and its one client; each batch locks the import row first and reads its `pending` rows under that lock; the person who started is in the audit row (agent default, Ayaz to confirm).

**Screens** (PR 2): `/orders/import` and `/orders/import/[id]`, under the nav key `orders` plus `orders.create`; a secondary button "Import CSV" sits beside "New order"; there is no list of earlier imports (agent default, Ayaz to confirm).

**Value sourcing**:

| Action | Value | Source |
| --- | --- | --- |
| order | `sourceId` | `csvSourceId(storeId, { orderId: reference, content: {} })` from `@pns/db`, so a bare reference never collides with a manual order's key; PR 1 and PR 2 use the same function (Ayaz, 28 Dec 2026) |
| order | `number` | none sent; `importOrder` gives our next number (spec 0013) |
| order | store | the client's manual store |
| order | `placedAt` | the "placed date" column when mapped, else the time of the upload |
| line | product | `skus.sku` of that client equal to the SKU code; no match gives a typed line whose title is the "item title" column or the code |
| line | title | the "item title" column, else the product's name, else the SKU code |
| address | country | the column's two letter code, or the code the name list gives, or the warehouse's country when empty |
| preview | outcomes | the same pure checks `importOrder` uses (`normalizeShipTo`, `checkAddress`, `isInsideArea`), run without saving; then `readiness()` with `source: "csv"`, `shippingOnly: true` and `stockState: "reserved"`, so stock never counts. Spec 0022 PR 2 makes `channelHold` a required fact: whichever of the two PRs merges second adds `channelHold: false` to this call (Ayaz, 28 Dec 2026) |
| preview | already imported | `orders` of the manual store whose `source_id` equals that same `csvSourceId` value (Ayaz, 28 Dec 2026) |
| purge | when | `created_at` plus 30 days, stored as `purge_after` |
| purge | which imports | `app.imports_to_purge`, called as `pns_relay`; it answers ids only (Ayaz, 28 Dec 2026) |

Fields a column may fill: order reference, name, company, address 1, address 2, city, state, ZIP, country, email, phone, SKU code, quantity, item title, placed date, service, tags.

**Key invariants**:

- Every row has exactly one outcome; the counts always add up to `row_count`.
- No order is made except through `importOrder`.
- A row is never changed after the import wrote its outcome, except the emptying of `cells_enc` and `order_ref` at the purge (Ayaz, 29 Dec 2026).
- The file is never executed, never rendered as HTML, and never logged.

**Security model**: `orders.create` (admin, supervisor, client admin within their clients). The upload is limited to 5 MB before it is parsed. Customer details are encrypted; the error file is built on request for a caller in scope and is not stored. Audit rows (Ayaz, 28 Dec 2026): PR 1 appends `import.created` (details `{ rowCount }`) and `import.mapping_changed` (no details); PR 2 appends `import.started` (details `{ rowCount }`) and `import.purged` (no details). None ever holds a cell, a header text or a file name.

**Critical test scenarios**:

- A file with good rows, an address gap, an unknown code, a Canadian address, a row with no quantity and a repeated reference gives the right four counts and outcomes, verifies **AC-4**, **AC-5**.
- The same file started five times, and twice at once, creates each order once, verifies **AC-7**.
- The error file holds exactly the unreadable rows, with the reasons, and a cell `=1+1` is defused, verifies **AC-8**.
- A file of 5,001 rows and a file in another encoding are refused whole, verifies **AC-1**.
- A stop in the middle leaves the rest `pending`, and a restart finishes them, verifies **AC-10**.
- A client admin can't see another client's import; an operator gets `403`, verifies **AC-11**.

## Build plan

**PR 1 (two key)**:

1. Migration 0018, the country name list and the pure row checks in `packages/domain`, satisfies **AC-3**, **AC-5**. The domain holds the country names, the column guessing, the grouping of rows into orders and the formula guard. It may not import `@pns/shared`, so the length and shape check of AC-5 is `importOrderInputSchema.safeParse` on the built order, in `packages/shared/src/imports.ts` or the service. This PR copies no limit and never edits `packages/shared/src/orders.ts` (Ayaz, 28 Dec 2026).
2. Upload, parsing, column guessing, preview, mapping and the error file, with integration tests, satisfies **AC-1**, **AC-2**, **AC-4**, **AC-8**, **AC-11**.

**PR 2 (two key, no migration; Ayaz, 28 Dec 2026)**:

3. The job `orders.import-file`, the start route and the purge job, satisfies **AC-6**, **AC-7**, **AC-9**, **AC-10**.
4. The import screen (upload, columns, counts, rows, progress, downloads) and browser tests, satisfies **AC-2**, **AC-4**, **AC-6**.
5. Owed from PR 1's review: a line for an archived product is stored without a product (test); the screen says dates are read month first; a `404` or `410` from `errors.csv` is never saved as a file; a 5 MB file passes the Next proxy (test).

## Consequences

**Positive**:

- Clients without a store can send a day's orders in one step, and nothing is lost without a trace.
- The exit check of Phase 1 ("a CSV with bad rows") can be run.

**Negative / tradeoffs**:

- An unknown SKU code is imported as a typed line, so a typo creates an order that waits until someone matches it. The preview counts these under "Will wait".
- A changed order can't be sent again in a file; it is edited in the app (spec 0028).
- After 30 days the error file of an old import is gone.

**Neutral**:

- A rename of the manual store may wait for a running batch (spec 0015); batches of 100 keep that short.

## Follow-up

- [ ] Spec 0013: its follow up "a country given as a name is bad input" now reads: a known name is mapped by the CSV reader, an unknown one is a row error.
- [ ] Show the file's order reference in the drawer and let search find it (spec 0020 searches our number only).
- [ ] An upload for several clients in one file, if clients ask.
