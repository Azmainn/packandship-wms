# 0018. Order detail drawer and order notes

**Date**: 2026-12-25
**Status**: In Progress

## Summary

This spec gives every order one place to read its whole story: a drawer (a panel that slides in from the right) with the items, the ship to address, what the order is waiting for, its notes and its history. Notes replace the comment cells of the old sheet: they are typed, can never be edited or deleted, are stored encrypted (unreadable in the database without our key) because they may hold customer details, and are shown to the client only when the writer chose that. The one function that changes an order's status now also writes the note of every hold and cancel, so no later feature can forget it. For building, it means one migration with one new table, four new endpoints, one drawer, and a small change to the order writer of spec 0013.

Scope row: feature 19 in `docs/scope/oms-core.md` (GitHub issue #12, its first two slices). Build approach: Tracer Bullet. Tier: GA. Slice 1 is two key (Ayaz and Alif both approve): it holds the migration, `packages/db` and one test file of the worker, and no web file. Slices 2 and 3 are one PR, and two key as well: it changes `packages/db/src/protection.ts` and `packages/db/src/orders/notes.ts`. Slice 1 starts from a `main` that holds slice 1 of spec 0016 (manual order and the list); slices 2 and 3 start from a `main` that holds all of spec 0016. The order of the wave is in `docs/reviews/2026-12-25-wave-2-plan.md`.

**Owner basis (Ayaz, 25 Dec 2026)**: a client sees only the status changes of an order's history; a client sees the real hold reason; a client reads the organization's name in place of a staff member's name; "Show to client" starts off; finance reads notes in full; the data model was confirmed as drafted, with client admins able to add notes; no recommended call was overruled. After the wave 2 plan check (`docs/reviews/2026-12-25-wave-2-plan.md`) he added two answers the same day: a cancel needs a written reason, so the writer refuses a cancel with no text (AC-12); and a client's history may show a cancellation request that replaced another hold, and the failing checks when an order goes back to New (AC-17). The full list, the calls made while writing and the changes after the plan check are in [rationale.md](rationale.md), "Decision log".

## Requirements

**User stories**:
- As warehouse staff, I want to open an order and see its items, address, what it waits for, its notes and its history in one place, so that I never hunt through a sheet.
- As warehouse staff, I want to add a typed note and choose whether the client sees it, so that a customer issue or an instruction stays on the order.
- As a supervisor, I want every hold and every cancel to carry its note with no extra step, so that the reason is never missing.
- As a client admin, I want to read the notes shared with me and add my own, so that I can tell the warehouse what my customer asked for.
- As a client, I want to see what happened to my order in plain words, without the warehouse's internal checks or staff names.
- As the owner, I want notes that nobody can edit or delete, and customer details in them protected like the address, so that the record can be trusted.
- As the builder of features 20, 23 and 24, I want one way to write a note with a hold, a cancel or an import, so that a system job writes it the same way a screen does.

**Acceptance criteria** (AC-1 to AC-4 the table and its rules, AC-5 to AC-10 notes by hand and their reads, AC-11 to AC-14 the order writer, AC-15 to AC-18 the order and its history, AC-19 to AC-22 the screens, AC-23 to AC-26 proof):

- **AC-1 (lists, written once)**: `packages/domain/src/orders/notes.ts` holds `ORDER_NOTE_TYPES` (`internal`, `customer_issue`, `ok_to_dispatch`, `hold_reason`, `cancellation_request`, `cancellation`), `ORDER_NOTE_TYPE_LABELS`, `COMMAND_NOTE_TYPES` (the last three: written only together with a hold or a cancel), `NOTE_BODY_MAX` (2,000), `noteTypesFor(role)`, `resolveNoteVisibility`, `noteTypeForCommand` and `noteHeading` (rules in Feature design). This feature also writes `ORDER_SOURCE_LABELS` and `STOCK_STATE_LABELS` in `statuses.ts`. `ADDRESS_PROBLEM_LABELS` belongs to spec 0016, which writes it in `address.ts` with the texts listed in Feature design; this feature reads it and writes no second map. All are exported through `@pns/domain/browser`. `packages/db/src/schema/orders.ts` imports the type list for its check. Unit tests prove every label map has exactly the keys of its list and pin `noteTypesFor` for all six roles.
- **AC-2 (the table)**: One forward only migration creates `order_notes` exactly as in the data model, with every check, key and index listed there, adds the unique key `(id, order_id)` to `order_events`, and changes no existing row. `order_notes` is append only (rows can be added, never changed): `pns_app` holds `SELECT` and `INSERT` only, so an update, delete or truncate fails with permission denied; `pns_relay` holds nothing. Row level security is on. The table is classified as client owned in `schema.test.ts`, listed in `rls.test.ts`, and passes the catalog test. A migration test runs it on a database that already holds orders with hold and cancel events and proves they are untouched and need no note.
- **AC-3 (a client never reads a hidden note)**: The database itself hides notes with `visible_to_client` false from client roles. The select policy allows a row only when its org and client are in scope and it is visible to the client or the transaction's user is not a client user, decided by the new function `app.viewer_is_client()`. A test as `pns_app` proves: under a client admin's and a client viewer's scope a plain `SELECT * FROM order_notes` returns only visible notes of their own clients; under a staff or warehouse scope it returns all notes of the clients in scope; a system transaction (no user) reads all. The function's answer is compared with `roleKind(role) === "client"` for every role in `ROLES`, so a new client role cannot be missed.
- **AC-4 (text is encrypted)**: A note's text is stored only in `body_enc`, as AES-256-GCM ciphertext made by `encryptField` with the context `<org id>:order_notes:<note id>:body`. A raw select of the row shows no plain text. A ciphertext copied to another note or another org does not decrypt. A note written with an older key is still read after a new key is made active. No column, index or hash holds any part of the text, so there is no search inside notes.
- **AC-5 (add a note by hand)**: A caller holding `orders.notes` sends `POST /api/v1/orders/:id/notes` with `type`, `body`, an optional `visibleToClient` and the header `idempotency-key`, and gets `201` with the note in the caller's shape. The body is strict (any other key answers `422 VALIDATION_FAILED`). The text is trimmed and must be 1 to 2,000 characters (`string.length`) with no U+0000; line breaks are kept, and a Windows line break (`\r\n`) is stored as `\n`. One transaction writes the `order_notes` row and one `order.note_added` audit row (details `type` and `visibleToClient`, target the order, with its `client_id`). It writes no outbox event and touches nothing on the order: `order_version`, `status` and `updated_at` stay as they were. A note can be added in any status, also after Shipped or Cancelled, and whatever the status of the order's client or store. An order outside the caller's scope, of another org, or that does not exist answers `404 { code: "NOT_FOUND", message: "Order not found" }`, the answer every route built so far gives (`OrderNotFoundError` of `@pns/db` maps to it).
- **AC-6 (who may write which type)**: `noteTypesFor(role)` decides: admin, finance, supervisor and operator may pick `internal`, `customer_issue` and `ok_to_dispatch`; a client admin may pick `customer_issue` and `ok_to_dispatch`. Any other type for that caller answers `422 NOTE_TYPE_NOT_ALLOWED` and writes nothing; that includes `hold_reason`, `cancellation_request` and `cancellation` for everyone. A client viewer does not hold `orders.notes` and gets `403 FORBIDDEN` with the usual `authz.denied` audit row. The permission table does not change.
- **AC-7 (visible to client: the default and the locks)**: For a staff or warehouse author, a missing `visibleToClient` means false. `internal` is never visible: `true` answers `422` naming `visibleToClient`. A client admin's note is always visible: `false` answers `422`, and a missing value is stored as true. A `cancellation_request` note is always visible. The database repeats these three rules as checks. Visibility never changes after the note is saved: no endpoint changes a note, and the app login cannot update the table.
- **AC-8 (a repeat writes nothing)**: The header `idempotency-key` is required and must be a UUID, as on spec 0016's `POST /api/v1/orders`, and is read by the same helper (`apps/api/src/common/idempotency-key.ts`, which spec 0016's slice 1 brings); missing or malformed answers `422 VALIDATION_FAILED` at `idempotency-key`. A second request with the same key on the same order returns the first note with `200` and writes nothing, when its type, text, visibility and author equal the stored note's. The same key with any difference, or a key that matches a note the caller cannot read, answers `409 NOTE_REQUEST_KEY_CONFLICT`. A test sends the same note 5 times in a row and 5 times at once and finds one note and one audit row.
- **AC-9 (read the notes)**: `GET /api/v1/orders/:id/notes` (action `orders.read`) pages the order's notes newest first (`created_at`, then `id`, with the cursor of `apps/api/src/common/cursor.ts`). Staff, warehouse and finance get every note with `visibleToClient`. Client roles get only notes visible to the client, in a shape that has no `visibleToClient` field. Each note carries `type`, `text`, `holdReason` (the reason code of its hold event, for a `hold_reason` note; null otherwise), `author` (AC-18) and `createdAt`. An order the caller cannot see answers `404 NOT_FOUND`.
- **AC-10 (a note that cannot be decrypted)**: When one note fails to decrypt, the page still answers `200`: that note has `text` null and `unreadable` true, the service logs one error line with the note id and the order id only and reports it once through `reportToSentry` (`apps/api/src/observability/sentry.ts`) with the same two ids. The drawer shows "This note can't be shown right now." in its place. The same holds for the latest note on a list row, which then shows the heading only.
- **AC-11 (every hold and cancel writes its note)**: `applyOrderCommand` takes an optional `note` (`body`, `visibleToClient`) on `hold`, `cancel` and `release`, and an optional third parameter `dp` (the data protection keys). In the same transaction as the event it inserts exactly one `order_notes` row for every `hold` (with or without text) and every `cancel` (always with text, AC-12), linked by `order_event_id`, with `created_at` equal to the event's `occurred_at` and the author taken from the transaction (kind `system` and no user for a system job). The type is `cancellation_request` for a hold with reason `cancellation_requested` (also when it replaces another hold reason), `hold_reason` for any other hold, and `cancellation` for a cancel. A `release` writes an `ok_to_dispatch` note only when `note.body` is given. A command answered as a repeat of its request key writes no second note, and its note must equal the stored one. The text is compared after the same trimming (no text equals no text, and a missing `note` counts as no text); the visibility is compared only when the repeat sent it. Any difference throws `OrderRequestKeyConflictError` and writes nothing, so a caller is never told that a permanent record holds words it does not hold. A stored note that cannot be decrypted counts as different. The stored text is decrypted only when both sides have text, and `dp` is there whenever the repeat carries text. These notes write no `order.note_added` audit row: the command's own audit row (`order.held`, `order.cancelled`, `order.released`) is the record.
- **AC-12 (rules of a command's note)**: Checked before the order is read, each failing with `OrderCommandInputError` naming the field and writing nothing: a `note` on any command other than `hold`, `cancel` or `release` (`note`); a hold with reason `other` and no text (`note.body`); a `cancel` with no text (`note.body`; owner, 25 Dec 2026: a cancel needs a written reason, as rule 4 of `CLAUDE.md` asks); a `release` whose `note` has no text (`note.body`); `visibleToClient` false on a hold with reason `cancellation_requested` (`note.visibleToClient`); text over 2,000 characters or holding U+0000 (`note.body`). One more rule needs the actor, so it is checked after the order is locked and before the first write (which can be the `order.stock_needed` event, not the order update), with the same error: `visibleToClient` sent false by a client user (`note.visibleToClient`). `visibleToClient` defaults to false for a staff or system actor and is always true for a client user and for a `cancellation_request`. A text passed without `dp` throws a plain `Error` before any read (a mistake of the calling code, never of a user).
- **AC-13 (the database refuses a hold or cancel with no note)**: For the `pns_app` login, a transaction that inserts an `order_events` row with command `hold` or `cancel` fails at commit with SQLSTATE `PO002` unless the same transaction inserted an `order_notes` row whose `order_event_id` is that event. A test inserts a hold event with its order update but no note, as `pns_app`, and proves the commit fails and nothing is kept. The guard runs with the caller's rights, like `PO001`, and the test is what proves it fires.
- **AC-14 (spec 0013 keeps working)**: Every test of spec 0013 (feature 15) passes with its counts of events, audit rows and outbox rows unchanged, after these edits and no others. Cancels: the `apply` helper and the shared `cancel` command of `packages/db/src/orders/orders.test.ts`, and its two direct cancels, pass a note text and `dp`. The cancel sent 5 times with one key sends the same text each time and still finds one event, one audit row and one `order.cancelled` event, and now one note. A cancel that a test expects to be refused by the status table or by the actor rule also carries a text, because a cancel with no text is refused first, before the order is read. `createTestOrder` makes a `CANCELLED` order by a cancel with the text "Test cancel" and an `ON_HOLD` order with reason `customer_request` (it was `other`, which now needs text); it takes an optional `holdReason` and `noteBody` (the text of its hold or cancel) and passes its `dp` to the writer. Holds: the three holds with reason `other` in `apps/worker/src/orders-recheck.test.ts` and the expectation in `orders.test.ts` follow the new default or pass a text. New tests: a cancel with no text is refused with `note.body` and writes nothing; a repeat whose note differs is a conflict (AC-11); the tests for 20 holds at once, hold against cancel and hold over hold assert exactly one note per hold or cancel event. No behaviour of `transition` changes, and its snapshot stays the same.
- **AC-15 (read one order)**: `GET /api/v1/orders/:id` (action `orders.read`) returns the order for the drawer: `id`, `number`, `status`, `orderVersion`, `source`, `placedAt`, `servicePromise`, `tags`, `client` (`id`, `code`, `name`), `store` (`id`, `name`, `channel`), `payment` (`gated`, `paid`), `shippingOnly`, `stockState`, `blockers`, `addressProblems`, `hold` (`reason`, `at`, `by`; null when not on hold), `shipTo` and `lines` (`id`, `lineNo`, `title`, `quantity`, `externalSku`, and `sku` with `id`, `sku`, `name`, `imageUrl`, `status`, or null for a line with no product). `shipTo` is decrypted on the server; for finance it passes through `maskShipTo`. The answer holds no money field for any role. An id that is not a UUID answers `400`, as the clients route does; an order out of scope, of another org or missing answers `404 NOT_FOUND`.
- **AC-16 (history, staff)**: `GET /api/v1/orders/:id/history` (action `orders.read`) returns for staff, warehouse and finance every `order_events` row of the order, newest first by `order_version`, paged, each as `id`, `version`, `at`, `toStatus`, `actor` and `text`. `text` is one plain sentence built by `describeOrderEvent` in `packages/domain/src/orders/history.ts` from the staff table in Feature design. The version cursor is encoded and decoded inside `order-detail.service.ts`; `decodeCursor` of `common/cursor.ts` accepts timestamps only and is not changed. A unit test walks every command, with and without a status change, for both audiences, and proves no sentence holds a raw code (no underscore, no status or command code).
- **AC-17 (history, client)**: For client roles the same endpoint returns only the events where the status changed (`from_status` differs from `to_status`, which includes the import) and every `hold` event (so a cancellation request that replaced another hold reason is there). The filter is in the SQL, so paging stays exact. Sentences come from the client table: no automatic check is mentioned, the hold reason is the same label staff see, and the failing checks are named with the same labels when an order goes back to New. The owner accepted both additions to "status changes only" on 25 Dec 2026: the request line, although the status stays On hold, and the named checks, such as "Client not active".
- **AC-18 (who it says did it)**: Every `actor` and `author` is `{ kind, name }`. For staff, warehouse and finance: a staff or warehouse user is `staff` with their name, a client user is `client` with their name, a system job is `system` with no name. For client roles: a staff or warehouse user is `organization` with `organizations.name` of the caller's org (never a staff name or id), a client user is `client` with their name, a system job is `system`. A note's side comes from its stored `author_kind`; an event's and a hold's side comes from the acting user's role. A test reads the same order as an operator and as a client admin and finds no staff name anywhere in the client's three answers.
- **AC-19 (the drawer)**: On `/orders`, on both tabs, the order number in a row opens the drawer by `?order=<id>`: this feature passes `drawer` (`useDrawerParam("order")`) to the `DataTable` in spec 0016's `orders-panel.tsx`, and the drawer is the wide one of spec 0008. The "View" action of spec 0016's save toasts leads to `?tab=all&order=<id>` (it led to "All orders" only): this feature edits the one function in spec 0016's `apps/web/lib/orders.ts` that gives the target. The Ready toast still has no "View". This changes spec 0016's AC-13 ("a row is not a link") and AC-18 on purpose. A link opens the drawer, Back and Esc close it, a value that is not a UUID and a `404` both read "Not available". Its title is the order number and the line under it is the client's name. The body shows, in this order: the status pill with what the order waits for; Items; Ship to; Order details (store, source, placed, service promise, paid on the store for a channel order, stock, tags); Notes; History. In Order details the store shows by its name, with the channel's label beside it unless the name already says it. Each note shows its heading (`noteHeading`), its author, its time and its text as plain text with line breaks kept; for staff, warehouse and finance a note the client can read carries the tag "Client can see this", and a client's note reads "<name> (client)". A `system` actor reads "Automatic". Every time is shown by `LocalDate` with the time of day, in the browser's time zone. Notes and History load on their own and have their own loading, empty ("No notes yet.") and error with Retry states, so a failed notes read never blanks the order; each has a "Show more" button while `nextCursor` is set. The drawer has no main (blue) button in this feature. No name shows twice in the fixed parts: the order number only as the title, the client only under it, the store only in Order details, the customer's name only in Ship to.
- **AC-20 (an order that is not complete reads well)**: The line under the status pill says why the order waits: for `ON_HOLD` "On hold: <reason label>" with since when and by whom; for `NEW` and `AWAITING_STOCK` "Waiting for:" and the label of each blocker; nothing for the other statuses. Ship to shows every field that is there, and when `addressProblems` is not empty a list headed "Missing or not valid" with the label of each problem (for example "ZIP code is missing"); a ship to with no field at all reads "No address" above the same list. An item with no product shows its title and quantity, the external SKU when there is one, the neutral photo tile and the tag "Not in catalog"; an item whose product is archived shows the tag "Product archived". Both texts, "No address" and "Not in catalog", are the ones spec 0016 exports from `apps/web/lib/orders.ts`; the drawer imports them. A browser test opens a manual order saved with only a name and one free text line and finds the status New, both waiting reasons, the missing address fields by name and the "Not in catalog" tag.
- **AC-21 (the note form)**: The Notes section shows a form only to a caller holding `orders.notes`: a type choice with exactly `noteTypesFor(role)` (first choice `internal` for staff, `customer_issue` for a client admin), a text field with the 2,000 limit and a counter from 1,800, the line "Notes can't be edited or deleted. Keep card numbers and passwords out.", and a secondary button "Add note". Staff and warehouse also get the checkbox "Show to client", off to start with and locked off for Internal; when ticked, the line "The client will see this, and it can't be taken back." shows under it. A client admin gets no checkbox and the line "The warehouse team will see this note." On success a toast says "Note added", the field is cleared, the notes and the Orders list are read again (the list by the query key spec 0016 exports from `apps/web/lib/orders.ts`), and the next note gets a new key. The form follows the form rules of 25 Dec 2026 as spec 0016 AC-19 states them. One key is made per draft and sent with every try. While a save runs, every field and the button are inert. A save with no clear answer (no answer in 30 seconds, a lost connection, an unreadable answer, a 5xx) shows "The note may not be saved." and leaves one action, "Check again", which sends the same note with the same key, so a note that did arrive comes back as the first one and is never saved twice; nothing is sent again by itself and the fields stay locked until an answer is clear. A `422` shows under its field and focus moves there. A session that ended keeps the form and what was typed.
- **AC-22 (the latest note on the row)**: `latestNote` is always present in `orderListItemSchema` and may be null. Each item of `GET /api/v1/orders` carries it, and so does the `order` of spec 0016's `POST /api/v1/orders` answer, which uses the same shape: null on a new order, the real note on a repeat. This changes spec 0016's AC-11 ("nothing else" in the item) on purpose, and its shape test in `orders.e2e.test.ts` is edited with it. `latestNote` is the newest note the caller may read (for client roles the newest visible one), as `type`, `holdReason`, `text` (the first 140 characters, line breaks turned into spaces, cut on the server; null when the note has no text) and `createdAt`, or null when there is none. The list service gets it from `latestNotesFor` in `@pns/db`, one query for the whole page. The Order cell of spec 0016's `orders-table.tsx` shows it after the age and units, as one grey line: its heading (`noteHeading`), then the text. No colour, edge or tint marks a row with a hold or cancellation note.
- **AC-23 (nothing leaks into logs or the audit log)**: No log line, Sentry report, audit row, outbox row or error answer holds any part of a note's text. A test posts a note with a marker word and proves the marker is in no captured log line, in no `audit_log` row and in no error answer; a `422` names the field, never the value. Input errors of the writer name field paths only.
- **AC-24 (permissions and isolation)**: Every new route carries exactly one `@Can`: `orders.read` on the three reads, `orders.notes` on the write. An API test inside `pnpm run ci` checks every line of the role table in Feature design, and for each of the four routes: an order of a client outside the caller's scope answers `404`, an order of another org answers `404`, a warehouse user reaches only the clients of their warehouses, and no client or org id is read from a body or a query.
- **AC-25 (browser test)**: A test inside `pnpm e2e` walks the thread. An operator opens an order, adds an Internal note and a Customer issue note ticked "Show to client", and sees both with the right tags, and the newer one on the row. The client admin of that client opens the same order: sees only the shared note, reads the organization's name as its author, sees no "Show to client" box, adds an OK to dispatch note. The operator then sees that note marked as written by the client. The test also proves the last sentence of AC-19: the order number, the client's name, the store's name and the customer's name each appear once in the drawer's fixed parts. The open drawer passes `seriousAxe` for both users. The test makes its own client through the API, activates it, sets it shipping only before its first order and invites its own client admin; it never changes the ACME or BOLT fixtures and adds nothing to `global-setup.ts`.
- **AC-26 (ready for features 20, 23 and 24)**: `@pns/db` exports `addOrderNote(tx, dp, input)`, `readOrderNotes` and `latestNotesFor`. Under a system scope (a transaction with no user) `addOrderNote` writes a note with author kind `system`, and `applyOrderCommand` with a `hold` of reason `cancellation_requested` writes a `cancellation_request` note with no author that a client user of that client can read. A test proves both. `addOrderNote` refuses the three command types whoever calls it.

## Decision

**Chosen option**: Option 2: notes in their own append only table with encrypted text, hidden notes kept from clients by the database, and the note of a hold or a cancel written by the order writer itself.

Hand written notes go through one function and one endpoint; the note that rule 4 of `CLAUDE.md` demands for a hold or a cancel is written inside `applyOrderCommand`, and the database refuses a commit where it is missing.

**Implementation skills**: `supabase-postgres-best-practices` (`supabase/agent-skills`, `.agents/skills/supabase-postgres-best-practices/`) for the policies, the function wrapped in a `SELECT` inside a policy, the partial indexes and the constraint trigger · `nestjs-testing` (`nestjs/agent-skills`, `.agents/skills/nestjs-testing/`) for the API tests on real Postgres · `tanstack-query` (`tanstack-skills/tanstack-skills`, `.agents/skills/tanstack-query/`) for reading the notes and the list again after a write · `playwright-cli` (`microsoft/playwright-cli`, `.agents/skills/playwright-cli/`) for the browser test.

## Rationale

Reasoning, options and the decision log: see [rationale.md](rationale.md).

## Feature design

**Where the code lives**

| Part | Home |
|---|---|
| Note types, labels, who may pick which, the visibility rule, `noteHeading` | `packages/domain/src/orders/notes.ts` |
| `describeOrderEvent` and its two sentence tables | `packages/domain/src/orders/history.ts` |
| `ORDER_SOURCE_LABELS`, `STOCK_STATE_LABELS` | `packages/domain/src/orders/statuses.ts`; all of the above exported through the folder's `index.ts`, `packages/domain/src/index.ts` and `browser.ts`. `ADDRESS_PROBLEM_LABELS` is spec 0016's, in `address.ts`, and is only read here |
| Input and answer shapes (`noteCreateInputSchema`, the note, notes page, history page, order detail and latest note schemas) | `packages/shared/src/orders.ts` (spec 0016 owns the list item; this feature adds `latestNote` to it) |
| `order_notes`, the new key on `order_events` | `packages/db/src/schema/orders.ts` plus one migration (expected number 0013, after spec 0015's 0011 and spec 0017's 0012; see "Shared files and build order") |
| `addOrderNote`, `readOrderNotes`, `latestNotesFor`, the text encryption helpers, the note inside the writer | `packages/db/src/orders/notes.ts`; `command.ts`, `errors.ts` and `index.ts` of the same folder |
| `createTestOrder` | `packages/db/src/testing.ts` |
| Audit action `order.note_added` | `packages/shared/src/audit.ts` |
| The four routes | `apps/api/src/orders/order-detail.controller.ts`, `order-detail.service.ts` and `order-detail.e2e.test.ts`, registered in spec 0016's `orders.module.ts`; the list's `latestNote` in spec 0016's list service |
| Drawer, notes, form, history | `apps/web/components/app/order-drawer.tsx`, `order-notes.tsx`, `note-form.tsx`, `order-history.tsx`; pure helpers and queries in `apps/web/lib/order-detail.ts` and `order-detail-query.ts`; the row line in spec 0016's `orders-table.tsx`, the `drawer` prop and the drawer mount in its `orders-panel.tsx`, the "View" target in its `apps/web/lib/orders.ts` |
| Browser test | `apps/web/e2e/order-drawer.spec.ts` |

**Data model sketch**

`order_notes`, new, client owned, append only, kept forever:

| Column | Type | Rule |
|---|---|---|
| `id` | `uuid` | PK. Made by the app before the insert, because the text is bound to it |
| `org_id`, `client_id`, `order_id` | `uuid NOT NULL` | FK `(order_id, client_id, org_id)` to `orders (id, client_id, org_id)`, `ON DELETE RESTRICT` |
| `type` | `text NOT NULL` | CHECK in `ORDER_NOTE_TYPES` |
| `body_enc` | `text NULL` | The encrypted text. CHECK `body_enc IS NOT NULL OR order_event_id IS NOT NULL` (only a note written with a command may have no text); CHECK `type <> 'cancellation' OR body_enc IS NOT NULL` (a cancel always has its reason in words) |
| `visible_to_client` | `boolean NOT NULL` | No default: the writer always sets it. CHECK `type <> 'internal' OR NOT visible_to_client`; CHECK `type <> 'cancellation_request' OR visible_to_client`; CHECK `author_kind <> 'client' OR visible_to_client` |
| `author_kind` | `text NOT NULL` | `staff`, `client` or `system`; CHECK in that list; CHECK `(author_kind = 'system') = (author_user_id IS NULL)` |
| `author_user_id` | `uuid NULL` | Default the transaction's `app.user_id`; FK `(author_user_id, org_id)` to `users (id, org_id)`, `ON DELETE RESTRICT` |
| `order_event_id` | `uuid NULL` | FK `(order_event_id, order_id)` to `order_events (id, order_id)`, `ON DELETE RESTRICT`; unique where not null (one note per event). CHECK: required for `hold_reason`, `cancellation_request` and `cancellation`; never set for `internal` and `customer_issue`; free for `ok_to_dispatch` |
| `request_key` | `text NULL` | Unique `(order_id, request_key) WHERE request_key IS NOT NULL`. CHECK `request_key IS NULL OR order_event_id IS NULL` (a command's key lives on its event) |
| `created_at` | `timestamptz NOT NULL` | Default `now()`; the writer sets the event's time for a command's note |

No `updated_at` (rows never change). Indexes: `order_notes_order_idx` on `(order_id, created_at DESC, id DESC)`; `order_notes_order_visible_idx` on the same columns `WHERE visible_to_client`.

Grants: `SELECT, INSERT` to `pns_app`, nothing to `pns_relay`.

Policies:
- `SELECT USING (org_id = app.org_id() AND app.client_visible(client_id) AND (visible_to_client OR NOT (SELECT app.viewer_is_client())))`. The function sits in a `SELECT` so it runs once per statement, not per row.
- `INSERT WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id) AND author_user_id IS NOT DISTINCT FROM app.user_id() AND author_kind = CASE WHEN app.user_id() IS NULL THEN 'system' WHEN (SELECT app.viewer_is_client()) THEN 'client' ELSE 'staff' END)`. So neither the author nor the side can be forged.

`app.viewer_is_client()`, new: `STABLE SECURITY DEFINER` with a fixed `search_path`, built like `app.user_in_scope` (migration 0004). True when `users` has a row with `id = app.user_id()`, `org_id = app.org_id()` and a client role (`client_admin`, `client_viewer`); false otherwise, also for a transaction with no user. `EXECUTE` to `pns_app` only. Like `app.user_in_scope`, it relies on `users` not using `FORCE ROW LEVEL SECURITY`, which `rls.test.ts` already checks.

`order_events`, changed: a unique key `order_events_id_order_id_key` on `(id, order_id)`, the target of the new foreign key. No column changes.

Guard (AC-13): a function `app.order_note_guard()` (`SECURITY INVOKER`, fixed `search_path`) and one constraint trigger on `order_events`, `AFTER INSERT`, `DEFERRABLE INITIALLY DEFERRED`, `WHEN (NEW.command IN ('hold', 'cancel'))`. When `current_user = 'pns_app'` it raises `PO002` unless a row exists in `order_notes` with `order_event_id = NEW.id`. The migrator login is exempt, as with `PO001`. It can always see the note it looks for: a note written by a client user's transaction is visible to the client by a check, and every other actor reads all notes.

`orders`: no change. There is no "latest note" column; the list reads it (AC-22).

Existing rows: none change. Hold and cancel events from before this migration have no note and need none, because the guard fires on insert only. Staging should hold none: no route can hold or cancel yet.

Relationships: order 1 to N notes; user 1 to N notes (author); event 1 to 0 or 1 note.

**Rules in the domain** (`notes.ts`, all pure)

| Function | Rule |
|---|---|
| `noteTypesFor(role)` | By `roleKind(role)`: `staff` and `warehouse` give `internal`, `customer_issue`, `ok_to_dispatch`; `client` gives `customer_issue`, `ok_to_dispatch`. Whether the role may write at all is the permission table's job |
| `resolveNoteVisibility({ type, authorKind, asked })` | `internal`: false, and `asked` true is an error. `cancellation_request`: true, and `asked` false is an error. Author `client`: true, and `asked` false is an error. Otherwise `asked`, or false when not given |
| `noteTypeForCommand(command)` | `hold` with `cancellation_requested`: `cancellation_request`. Any other `hold`: `hold_reason`. `cancel`: `cancellation`. `release`: `ok_to_dispatch`. Any other command: none |
| `noteHeading(type, holdReason)` | `hold_reason` with a reason: "Hold reason: <reason label>". Otherwise the type's label |

Labels: `ORDER_NOTE_TYPE_LABELS`: Internal · Customer issue · OK to dispatch · Hold reason · Cancellation request · Cancellation. `ADDRESS_PROBLEM_LABELS` (spec 0016 writes it, with exactly these texts): `name_missing` Name or company is missing · `address1_missing` Street address is missing · `city_missing` City is missing · `region_missing` State is missing · `region_invalid` State is not a US state code · `postal_code_missing` ZIP code is missing · `postal_code_invalid` ZIP code is not valid · `country_not_us` Country is not the United States · `not_checked` Address was never checked. `ORDER_SOURCE_LABELS`: `manual` Manual entry · `csv` CSV import · `shopify` Shopify. `STOCK_STATE_LABELS`: `pending` Waiting for stock check · `reserved` Stock reserved · `short` Not enough stock; for a shipping only client the drawer says "Not tracked (shipping only)" and ignores the state.

**History sentences** (`describeOrderEvent(event, audience)`; `<...>` are labels from the domain maps, never codes)

| Event | Staff, warehouse, finance | Client roles |
|---|---|---|
| `import` | Order received (<source label>). | Order received. |
| any command, status changed to `READY_TO_SHIP`, except `release` | `stock_reserved`: Stock reserved. Ready to ship. Otherwise: All checks passed. Ready to ship. | Ready to ship. |
| any command, status changed to `AWAITING_STOCK`, except `release` | Not enough stock. Awaiting stock. | Awaiting stock. |
| any command, status changed to `NEW`, except `release` | Moved back to New. Waiting for: <blocker labels>. | Back to New. Waiting for: <blocker labels>. |
| `hold`, reason not `cancellation_requested` | Put on hold: <reason label>. | On hold: <reason label>. |
| `hold`, reason `cancellation_requested` (from any status) | Cancellation requested. | Cancellation requested. |
| `release` | Released from hold. <status label>. Then, when blockers remain: Waiting for: <blocker labels>. | Released from hold. <status label>. |
| `cancel` | Cancelled. | Cancelled. |
| `recheck`, status unchanged | Checked again (<cause label>). Then: Waiting for: <blocker labels>. Or, with no blocker: Nothing is failing. | not shown |
| `stock_reserved` or `stock_short`, status unchanged | Stock reserved. Or: Not enough stock. | not shown |
| any other command (the moves of later phases) | <from label> to <to label>. | <to label>. |

Read the table from the top: the first row that fits an event wins. Cause labels: `imported` new order · `edited` order edited (for staff, since spec 0019 AC-10, an edit reads "Order updated." and then the result) · `sku_mapping` product matching · `payment` payment update · `client_change` client status changed. The feature that wires a later move replaces the last row with its own sentence.

**API surface** (routes under `/api/v1`; every route sits behind the session guard)

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/orders/:id` | GET | `id: uuid` (req) | the order of AC-15 | `orders.read` | 400 id not a UUID · 404 `NOT_FOUND` |
| `/orders/:id/notes` | GET | `cursor: string` (opt), `limit: 1 to 100` (opt, default 50; the drawer asks 20) | `items` (notes of AC-9), `nextCursor` | `orders.read` | 404 `NOT_FOUND` · 422 `VALIDATION_FAILED` (bad cursor) |
| `/orders/:id/notes` | POST | `type` (req), `body: string 1 to 2,000` (req), `visibleToClient: boolean` (opt), header `idempotency-key` (UUID, req) | 201 the note; 200 the first note on a repeat | `orders.notes` | 403 `FORBIDDEN` · 404 `NOT_FOUND` · 409 `NOTE_REQUEST_KEY_CONFLICT` · 422 `VALIDATION_FAILED` · 422 `NOTE_TYPE_NOT_ALLOWED` |
| `/orders/:id/history` | GET | `cursor: string` (opt), `limit: 1 to 100` (opt, default 50; the drawer asks 10) | `items` (`id`, `version`, `at`, `toStatus`, `actor`, `text`), `nextCursor` | `orders.read` | 404 `NOT_FOUND` · 422 `VALIDATION_FAILED` (bad cursor) |
| `/orders` (spec 0016) | GET, POST | unchanged | each item of the list, and the `order` of the `POST` answer, gains `latestNote` (AC-22) | unchanged | unchanged |

Functions in `@pns/db`:

| Function | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|
| `addOrderNote(tx, dp, input)` | `orderId` (req), `type` (req; a command type is refused), `body` (req), `visibleToClient` (opt), `requestKey` (opt, 1 to 200 characters) | `note`, `created` (false on a repeat) | the caller's scope; the route checks `orders.notes` and `noteTypesFor` | `OrderNotFoundError`; `NoteTypeNotAllowedError` (`NOTE_TYPE_NOT_ALLOWED`); `NoteRequestKeyConflictError` (`NOTE_REQUEST_KEY_CONFLICT`); `NoteInputError` (`NOTE_INPUT_INVALID`, field paths only) |
| `readOrderNotes(tx, dp, input)` | `orderId`, `audience` (`staff` or `client`), the page position, `limit` | notes with decrypted `text`, `unreadable`, `visibleToClient`, `authorKind`, author name, `holdReason`, `createdAt` | the caller's scope | none; an order not in scope gives no rows (the route answers 404 from its own order read) |
| `latestNotesFor(tx, dp, orderIds, audience)` | up to 100 order ids | a map from order id to its newest readable note (`type`, `holdReason`, `text` cut to 140, `createdAt`) | the caller's scope | none |
| `applyOrderCommand(tx, input, dp?)` | as in spec 0013, plus `note` (`body`, `visibleToClient`) on `hold`, `cancel`, `release` | unchanged | unchanged | as in spec 0013, plus the input errors of AC-12, and `OrderRequestKeyConflictError` for a repeat whose note differs (AC-11) |

The audience of a read is `client` when `roleKind(role)` is `client`, else `staff`. Finance is `staff` here and differs only in the masked ship to.

Answers for the web: `NOTE_INPUT_INVALID` maps to `422 VALIDATION_FAILED`; the route parses first, so it is reached only if the two disagree.

**Write steps** (the order matters)

`POST /orders/:id/notes`, in one `withScope` transaction: (1) parse the body and the header; (2) refuse a type outside `noteTypesFor(role)`; (3) `addOrderNote`: read the order's `id`, `org_id` and `client_id` by a plain read, else `OrderNotFoundError`; refuse a command type; read the author kind from the transaction (`app.user_id()` and `app.viewer_is_client()`); resolve the visibility; make the note id; encrypt the text; insert with `ON CONFLICT (order_id, request_key) WHERE request_key IS NOT NULL DO NOTHING`; when nothing was inserted, read the note with that key, compare type, text, visibility and author, and return it with `created` false or throw the key conflict; (4) on a new note, write the audit row; (5) answer in the caller's shape. The route takes no lock on the order row itself; the note's foreign key takes a key share lock on it, so a note waits a moment for a command in flight on the same order and cannot deadlock with it.

`applyOrderCommand` (the steps of spec 0013, with the additions marked): (0, new) check the `note` rules of AC-12 that need no actor with the rest of the input, before the order is read; (1) lock the order; (2) answer a repeated request key, (new) after comparing the repeat's note with the stored note of that event and throwing `OrderRequestKeyConflictError` on a difference; (3) compare the version; (4) read the actor, the time and the facts, and (new) whether the actor is a client user (`app.viewer_is_client()`), refusing a client's `visibleToClient` false before the first write, which can be the `order.stock_needed` event; (5) `transition`; (6) return when nothing changed; (7) update the order, insert the event, (new) insert the command's note with the event's id and time when the command is a `hold`, a `cancel`, or a `release` with text, then the audit row and the outbox events as before.

**Value sourcing**

| Action | Value | Source |
|---|---|---|
| add a note | `org_id`, `client_id` | the order row read in scope, never the request |
| add a note | `author_user_id`, `author_kind` | the transaction's `app.user_id()` and `app.viewer_is_client()`; the insert policy checks both |
| add a note | `visible_to_client` | `resolveNoteVisibility` from the type, the author kind and the request's `visibleToClient` |
| add a note | `id` | `randomUUID()` in the app, before encryption |
| add a note | `body_enc` | `dp.encryptField(text, "<org id>:order_notes:<note id>:body")` |
| add a note | `request_key` | the header `idempotency-key`; the browser makes one UUID per draft and sends it through `api()`'s `idempotencyKey` |
| add a note | which types the form offers | `noteTypesFor(me.role)` from `@pns/domain/browser` |
| add a note | whether the form shows "Show to client" | `roleKind(me.role)` is not `client` |
| command note | `type` | `noteTypeForCommand` from the command's type and hold reason |
| command note | `order_event_id`, `created_at` | the event just inserted: its `id` and `occurred_at` |
| command note | author | the same actor read as the event's (`app.user_id()`), kind as above |
| command note | text and visibility | the command's `note`; visibility through `resolveNoteVisibility` |
| read notes | which notes | row level security, plus `visible_to_client` in the query for the `client` audience |
| read notes | `text` | `dp.decryptField(body_enc, context)`; null when `body_enc` is null or unreadable |
| read notes | `holdReason` | `order_events.reason_code` of the note's event, for type `hold_reason` |
| read notes, history, hold | `actor.kind` and `name` | notes: `author_kind` and `users.name`; events and `held_by`: `users.role` through `roleKind` and `users.name`; the organization's name from `organizations.name` for the scope's org |
| history | which events a client gets | `from_status IS DISTINCT FROM to_status OR command = 'hold'` |
| history | `text` | `describeOrderEvent` from the event's `command`, `cause`, `from_status`, `to_status`, `reason_code`, `blockers` and the order's `source` |
| history | order and cursor | `order_events.order_version`, descending; the cursor is the last version seen, opaque to the caller |
| history | `id`, `version`, `at`, `toStatus` | `order_events.id`, `order_version`, `occurred_at`, `to_status` |
| order detail | `id`, `number`, `status`, `orderVersion`, `source`, `placedAt`, `servicePromise`, `tags` | the `orders` columns of the same names |
| order detail | `client`, `store` | `clients` (`id`, `code`, `name`) and `stores` (`id`, `name`, `channel`) of the order, read in scope |
| order detail | `shipTo` | `decryptShipTo(dp, { orgId, orderId }, row)`, then `maskShipTo` when `visibilityFor(role).customer` is `masked` |
| order detail | `payment` | `gated`: `source` is not in `DIRECT_ORDER_SOURCES`; `paid`: `orders.channel_paid` |
| order detail | `shippingOnly` | `clients.shipping_only` of the order's client |
| order detail | `blockers`, `addressProblems`, `stockState`, `hold` | `orders.readiness_blockers`, `address_problems`, `stock_state`, and `hold_reason`, `held_at`, `held_by` |
| order detail | each line's `sku` | `order_lines.sku_id` joined to `skus` (`id`, `sku`, `name`, `image_url`, `status`); null when `sku_id` is null |
| drawer | every label | the domain's label maps (statuses, hold reasons, blockers, address problems, sources, stock states, note types) |
| drawer | photo | `sku.imageUrl` through `ProductPhoto`; the neutral tile when null (photos arrive with feature 23) |
| list row | `latestNote` | `latestNotesFor` with the page's order ids and the caller's audience |
| list row | the line under the number | `noteHeading(type, holdReason)`, then `text` |
| any read | the audience | `roleKind(auth.role)`, from the session only |
| any read | every time (`createdAt`, `at`, `placedAt`, `hold.at`) | the column as an ISO 8601 string in UTC; the browser shows it in its own time zone through `LocalDate` |
| browser test | the orders it opens | made in the test through spec 0016's manual order form, for a client the test made itself through the API (activated, shipping only, with its own client admin) |
| repeat of a command | whether its note matches | the note linked to the first event (`order_notes.order_event_id`): its text, decrypted only when both sides have text, and its `visible_to_client`, compared only when the repeat sent a value |
| drawer, form | "Not in catalog", "No address", the list's query key, the "View" target | exported by spec 0016 from `apps/web/lib/orders.ts` |

**Key invariants**
- A note never changes and is never deleted; its visibility is fixed when it is saved.
- An `internal` note is never visible to a client; a client's own note and a cancellation request always are.
- A client user reads only visible notes of its own clients, at the database and at the API.
- A note's text exists only as ciphertext bound to its org and its own id.
- The author and the author's side come from the transaction, never from a parameter.
- Every `hold` and `cancel` event written by the app has exactly one note, written in the same transaction; an event has at most one note.
- `hold_reason`, `cancellation_request` and `cancellation` notes exist only with their event. A hold with reason `other` and every cancel always have text.
- Adding a note changes nothing on the order: no status and no version. It holds only the foreign key's share lock on the order row, for its own transaction.
- A request key never hides a different note: a repeat whose note differs is refused, by hand and through a command alike.
- A client never receives a staff member's name or id.
- One list of note types and one set of labels, in the domain; no screen writes its own.

**Security model**
- Actions: `orders.read` (all six roles) for the three reads; `orders.notes` (admin, finance, supervisor, operator, client admin) for the write. No new action. A client viewer reads and cannot write.
- Role table checked by AC-24:

| Role | Read order, notes, history | Notes it reads | Write, types | Ship to |
|---|---|---|---|---|
| admin | yes | all | Internal, Customer issue, OK to dispatch | full |
| finance | yes | all, in full (owner, 25 Dec 2026) | the same three | masked |
| supervisor, operator | yes, their warehouses' clients | all | the same three | full |
| client admin | yes, own clients | visible only | Customer issue, OK to dispatch, always visible | full |
| client viewer | yes, own clients | visible only | none (403) | full |

- Three layers, each enough for its job: the policy guard (the action), row level security (which orders, and which notes for a client), the audience shapes (which fields, which names).
- Out of scope always answers `404`, never `403`.
- Customer details: note text is treated as customer data (`CLAUDE.md` rules 8 and 12). It is encrypted at rest, never logged, never in the audit log or an event, and never indexed. No formal standard (such as GDPR or SOC 2) is named for this project; these rules are the bar.
- Known and accepted: finance sees ship to masked but reads note text in full, so a customer detail typed into a note is readable by finance (owner, 25 Dec 2026). The form's hint asks staff to keep sensitive details out.
- Text is shown as plain text. No HTML, no markdown and no link is made from it.

**Configuration required**: none new. The keys (`DATA_ENCRYPTION_KEYS`) reach the API through `DATA_PROTECTION`, which spec 0016 provides from `InfraModule` and checks at start; this feature injects it beside `DATABASE`.

**Shared files and build order** (as ruled in `docs/reviews/2026-12-25-wave-2-plan.md`)

This feature's own paths: `packages/domain/src/orders/notes.ts`, `history.ts`, `statuses.ts` · `packages/db/src/orders/notes.ts`, `command.ts`, `errors.ts`, `index.ts`, `orders.test.ts` · `packages/db/src/schema/orders.ts` · `apps/worker/src/orders-recheck.test.ts` · `apps/api/src/orders/order-detail.*` · `apps/web/components/app/order-drawer.tsx`, `order-notes.tsx`, `note-form.tsx`, `order-history.tsx` · `apps/web/lib/order-detail.ts`, `order-detail-query.ts` · `apps/web/e2e/order-drawer.spec.ts`. Nothing in the app calls `hold` or `cancel` yet, so no caller of the writer changes.

Named edits in spec 0016's files (this build rebases on them):

| When | File | Edit |
|---|---|---|
| Slice 1 | `apps/api/src/orders/orders.module.ts` | two lines: the new controller and service |
| Slice 1 | `packages/shared/src/orders.ts` | the note shapes, added at the end |
| Slice 2, after all of 0016 | `orders.service.ts`, `packages/shared/src/orders.ts` | the `latestNote` read and field, for the list and for the `POST` answer; the detail and history shapes |
| Slice 2 | `orders.e2e.test.ts` | the shape test (spec 0016 AC-11) |
| Slice 2 | `orders-table.tsx`, `orders-panel.tsx` | the row line; the `drawer` prop and the drawer mount (spec 0016 AC-13) |
| Slice 2 | `apps/web/lib/orders.ts` and `orders.test.ts`, `apps/web/e2e/manual-order.spec.ts` | the "View" target; the order number as a link (spec 0016 AC-13 and AC-18) |

Three criteria of spec 0016 change with this feature, on purpose: AC-11 (the item gains `latestNote`), AC-13 (the order number becomes a link) and AC-18 (the toast's "View" opens the drawer). Spec 0016 owns `ADDRESS_PROBLEM_LABELS` and exports from `apps/web/lib/orders.ts` the list's query key, the texts "Not in catalog" and "No address", and the "View" target; this feature imports them.

Shared paths with small edits (the later PR rebases): `packages/shared/src/audit.ts` · `packages/db/src/schema.test.ts`, `rls.test.ts`, `migrations.test.ts` · `packages/db/src/testing.ts` (`createTestOrder`) · `packages/domain/src/index.ts`, `browser.ts`, `browser.test.ts`, and two export lines in `packages/domain/src/orders/index.ts`. The permission table, `apps/web/e2e/global-setup.ts` and the lockfile do not change.

Order:
- Slice 1 starts from a `main` that holds spec 0016's slice 1 (the module, `DATA_PROTECTION`, the header helper `apps/api/src/common/idempotency-key.ts`). It is built in the stock and data seat, after spec 0017's slice 1.
- Slices 2 and 3 start from a `main` that holds all of spec 0016, because they edit its page files and copy its form rules.
- Migration slots (ADR 0006 item 9, one at a time): spec 0015 slice 1 holds 0011, spec 0017 slice 1 takes 0012, this spec's slice 1 takes 0013. If 0017's slice 1 is held up and this slice is ready, this one takes 0012 and 0017 makes its files again as 0013. A builder that waits keeps a provisional migration in its worktree.
- The two migrations share nothing: this one adds one key and one trigger to `order_events` and creates `order_notes` and one function; it reads and writes no stock table. What it needs from the others: no other migration of the wave changes `order_events`, the triggers on `orders`, or the `app` functions it calls (`app.user_id`, `app.org_id`, `app.client_visible`). Spec 0016 adds no migration.
- Once slice 1 here is merged, any test elsewhere (spec 0015's slice 2 for example) that holds with reason `other` or cancels must pass a text. Tests that use only `createTestOrder` need no change.

**Critical test scenarios**
- Happy path: staff add each of their three types; each appears in the notes read, newest first, with one audit row; the order's version and `updated_at` are unchanged, verifies **AC-5**, **AC-9**.
- Types and roles: every role against every type on the write route; a client viewer gets 403 with `authz.denied`; a command type gets `NOTE_TYPE_NOT_ALLOWED` for everyone, verifies **AC-6**, **AC-24**.
- Visibility: default off; Internal with true refused; a client admin's note stored as visible and `false` refused; no update possible as `pns_app`, verifies **AC-7**, **AC-2**.
- Hidden from clients: as `pns_app` under a client scope a raw select returns visible notes only; the API's client shape has no `visibleToClient`; the function agrees with `roleKind` for all six roles, verifies **AC-3**, **AC-9**.
- Encryption: raw row has no plain text; moved ciphertext fails; key rotation reads old notes, verifies **AC-4**.
- Repeat: same key 5 times in a row and at once gives one note and one audit row; same key with other text gives 409; missing key gives 422, verifies **AC-8**.
- Unreadable: a note whose ciphertext was damaged by the test (as the migrator) reads as `unreadable`, the page still answers, verifies **AC-10**.
- Writer: hold with each reason, hold over hold, cancel, release with and without text; each hold and cancel has one linked note of the right type, time and author, verifies **AC-11**.
- Repeat of a command: the same key with the same note adds none and answers `repeated`; with another text, with a text where the first had none, with no text where the first had one, or with another visibility it is `ORDER_REQUEST_KEY_CONFLICT` and nothing is written; a repeat that sends no visibility passes; a stored note damaged by the test counts as different, verifies **AC-11**.
- Writer rules: `other` without text, a cancel without text, a note on a recheck, a release note without text, `visibleToClient` false on a cancellation request, too long a text, text without `dp`, verifies **AC-12**.
- Guard: a hold event without a note fails at commit with `PO002` as `pns_app`; the migrator is exempt, verifies **AC-13**.
- Spec 0013 unchanged: its whole suite passes with a text on every cancel; `createTestOrder` holds with `customer_request` and cancels with "Test cancel"; the concurrency tests count one note per event, verifies **AC-14**.
- System writes: a note by `addOrderNote` and a cancellation request by `applyOrderCommand` under a system scope; the client user reads the request, verifies **AC-26**.
- Order read: every field of AC-15 for a complete order, an order with an incomplete address and a line without a product; finance gets the masked ship to; no money field in any role's answer, verifies **AC-15**.
- History: an order that was imported, became Ready, was held, got a cancellation request, was released and cancelled; staff get every event with the staff sentences; the client gets the status changes and the request only, paged across two pages with no gap, verifies **AC-16**, **AC-17**.
- Names: the client's three answers hold the organization's name and no staff name or id; staff see the client's note marked as the client's, verifies **AC-18**.
- Sentences and lists: the unit test over every command and both audiences; label maps equal their lists, verifies **AC-16**, **AC-1**.
- Latest note: newest note on the row; a client's row shows the newest visible one; an order with none has null; 140 characters and no line break; the `POST /api/v1/orders` answer carries `latestNote` null for a new order and the note on a repeat, verifies **AC-22**.
- Logs: the marker word test, verifies **AC-23**.
- Isolation: another client's order, another org's order and a warehouse scope on all four routes, verifies **AC-24**.
- Drawer: opens from a row and from a link, Back closes, a bad id reads "Not available", a failed notes read keeps the order on screen with Retry, the save toast's "View" opens `?tab=all&order=<id>`, verifies **AC-19**.
- Incomplete order in the browser: the manual order with only a name and one free text line, verifies **AC-20**.
- Form: the choices per role, the locked checkbox for Internal, the warning line, the counter, a `422` under its field, an unclear answer followed by "Check again" with the same key and one note in the end, verifies **AC-21**.
- Thread in the browser: the operator and the client admin walk of AC-25 with axe, on a client the test made itself, with each name found once in the fixed parts, verifies **AC-25**, **AC-19**.

## Build plan

Tracer Bullet: one hand written note travels from the route to the encrypted row and back first; then the drawer and the rest of the reads; then the proofs. The screen joins in slice 2, not slice 1, because the Orders page is still being built by spec 0016 while slice 1 runs (plan check, ruling 1). One migration only, in slice 1 (ADR 0006 item 9). Slice 1 also holds every change under `packages/db`, so it is the only two key PR.

Slice 1, the thread without a screen (two key; its own PR; no web file; checked by the tests and with curl on the two notes routes):
1. `packages/domain/src/orders/notes.ts` with the lists, labels and the four rule functions, their unit tests, and the exports, satisfies **AC-1**, **AC-6**, **AC-7**.
2. The migration: `order_notes` with its checks, keys, indexes, grants and policies; `app.viewer_is_client()`; the unique key on `order_events`; `app.order_note_guard()` and its trigger; `schema.test.ts`, `rls.test.ts` and the migration test, satisfies **AC-2**, **AC-3**, **AC-13**.
3. `packages/db/src/orders/notes.ts`: text encryption and decryption, `addOrderNote`, `readOrderNotes`, `latestNotesFor`, the error classes, with integration tests (encryption, repeat, hidden notes, unreadable, system author), satisfies **AC-4**, **AC-8**, **AC-10**, **AC-26**.
4. The writer: `note` and `dp` on `applyOrderCommand`, the rules of AC-12 (a cancel and a hold with `other` need text), the command's note in step 7, the note compared on a repeat; `createTestOrder` and the tests of spec 0013 brought in line, satisfies **AC-11**, **AC-12**, **AC-14**.
5. The note shapes in `packages/shared/src/orders.ts`, the audit action, and the two notes routes with their service, including the author rule for notes, satisfies **AC-5**, **AC-6**, **AC-7**, **AC-8**, **AC-9**, **AC-18**.

Tasks 2 and 4 land in the same PR on purpose: once the guard exists, every hold and cancel in the existing tests fails until the writer writes the note.

Slice 2, the drawer (starts from a `main` that holds all of spec 0016):
6. The drawer shell opened from the row (the `drawer` prop in `orders-panel.tsx`, title, client line, Notes section with the form and the thread, the line for a note that cannot be shown), satisfies **AC-10**, **AC-19**, **AC-21**.
7. The order detail shape and `GET /orders/:id` with the masked ship to, satisfies **AC-15**.
8. `describeOrderEvent` with both tables and its test; the history shape and route with the client filter, its own version cursor and the actor rule, satisfies **AC-16**, **AC-17**, **AC-18**.
9. The label maps for sources and stock states; the drawer's status line, Items, Ship to, Order details and History, with the incomplete order cases, satisfies **AC-1**, **AC-19**, **AC-20**.
10. `latestNote` on the list item and in the `POST` answer, the line in the Order cell, the "View" target, and the three tests of spec 0016 that these change, satisfies **AC-19**, **AC-22**.

Slice 3, the proofs:
11. The role table, isolation and marker word tests over the four routes, satisfies **AC-23**, **AC-24**.
12. The browser test with axe for the operator and the client admin, on its own client, satisfies **AC-25**.

## Consequences

**Positive**:
- Rule 4 of `CLAUDE.md` is now held by the writer and by the database: a hold or cancel with no note cannot be committed by the app, whoever calls.
- Features 20 and 24 pass a `note` with the command and get the row, the type, the author and the time for free; feature 23 has `addOrderNote` for the store's own note.
- A client cannot read a hidden note even if a query forgets the filter, because the database hides it.
- Customer details typed into a note are protected like the ship to address.
- Staff and clients read the same labels; a client's history is short and has no staff name.
- The Orders row gets its note with one extra query per page and no new column to keep in step.

**Negative / tradeoffs**:
- A note shared by mistake stays shared, and a wrong note stays. The only fix is a second note. The default (off) and the warning line are the protection.
- No search inside note text, because it is encrypted. Feature 17 can filter by note type only.
- Finance can read a customer detail that someone typed into a note (accepted by the owner).
- `applyOrderCommand` gains a parameter and one insert per hold and cancel, and this build edits tests of spec 0013. A hold with reason `other` and every cancel now need text everywhere, also in tests, and in the tests of spec 0015's slice 2 once slice 1 here is merged.
- `PO002` is one more check at commit. It exempts the migrator login, so seed and fixtures can still write an event with no note.
- A repeat of a command must carry the same note as the first try, or it is refused. A caller that retries has to keep the text it sent, and the check costs one decryption on that rare path.
- Slice 1 has no screen. It is checked with the tests and with curl; the first check by a person on staging comes with slice 2.
- A cancel reason is free text only. A list of cancel reasons, if the owner wants one, is still feature 20's.
- The side of an event's actor (staff or client) is read from the user's role today, not from the day of the event. A user moved between a staff and a client role would change how old history lines read. Notes store their side and do not have this.
- Opening the drawer costs three reads, and a notes page decrypts each of its notes. Both are small.
- The hidden note rule adds one function call per statement on `order_notes`.
- The six types have no plain "general" type for a remark the client should see, and none that fits a shopper's checkout remark (feature 23).
- A client user's draft key and a staff user's key share one space per order; a clash answers 409. Keys are random, so it does not happen in practice.
- No one is told when a note is added; there is no event and no notification yet.

**Neutral**:
- A new SQLSTATE `PO002` and a new function in the `app` schema.
- `order_events` gains a unique key that changes no behaviour.
- History pages by `order_version`, not by the time based cursor of other lists, because the version is the exact order of an order's events.
- The scope row's "staff can add each note type" now reads "each type staff may pick; the other three are written with a hold or a cancel".

## Changed while building

Slice 1 (26 Dec 2026). Where this differs from the text above, this wins:
- `addOrderNote` writes the `order.note_added` audit row itself, in the same transaction and never on a repeat, so no later caller can forget it.
- The commit guard (`PO002`) also checks that the note's type fits the hold or the cancel, that a cancellation request is stored as one, and that a hold with reason `other` has words.
- A note's text needs one visible character. Blank words count as no words.
- A client user who repeats a command whose stored note is hidden from them gets the key conflict, as for notes by hand.
- `app.author_side()` holds the one list of roles in the database: `staff`, `client`, `system` for a job, and nothing for an unknown user or a role it does not list. Nobody writes a note while their side is unknown. `app.viewer_is_client()` reads it and fails closed: an unknown side counts as a client. A new role is added to `app.author_side()` in that role's own migration.
- Migration 0013 first locks `orders` in `EXCLUSIVE` mode, so an order write in flight can't deadlock with it, and gives up after 10 seconds (`docs/runbooks/deploy.md`).
- `latestNotesFor` takes at most 100 ids and returns one note per order.

Slices 2 and 3 (26 and 27 Dec 2026), in one PR. It is two key, because it touches `packages/db/src/protection.ts` (a code on `DataProtectionError`) and `packages/db/src/orders/notes.ts` (that code for a note that can't be read):
- AC-21: Notes has a plain "Add note" button, and the form opens in its place. The form is open by itself when the order still has a note that was typed and not saved, or one that waits for "Check again", and it closes once the note is saved. The same for clients (Ayaz).
- AC-16, AC-17, AC-20: the reasons an order waits read "Can't ship yet: ..." and not "Waiting for: ...", under the status and in the history (Ayaz).
- "Show more" and "Automatic" are the words in the stock drawer too (Ayaz).
- AC-21: what is typed lives with its order in the page's memory (`apps/web/lib/note-state.ts`), not with the drawer. Closing asks nothing, and the order opens again with the words, the type and the box as they were, also after a refusal that landed meanwhile. It goes when the note is saved, when the person empties it, and at sign out or a reload. It is never put in the browser's storage.
- AC-21: one key per note, from its first letter to its clear answer, also through a refusal. After an unclear try only two answers settle it: the note, or `NOTE_REQUEST_KEY_CONFLICT`, which says that a note is stored under this key and this person can't read it (a colleague signed in in another tab, or a note that can't be decrypted). Then the form says "This note was already saved. Check the notes below before adding it again." and does not offer the words again. Any other refusal of a repeat leaves it unclear, because the server looks at the person, the type and the text before it looks for the key.
- AC-21: the line about who will see the note is always there. Staff read "Only our team will see this. The client won't." or, once ticked, "The client will see this, and it can't be taken back."; a client reads "The warehouse team and everyone on your account will see this."
- AC-15: an address that can't be read opens the order with "Address can't be read" and none of its parts.
- AC-10: notes and addresses that can't be read are told once per request, in one log line and at most one message to Sentry, with a count and codes. One damaged record is `order.note_unreadable` or `order.address_unreadable`. A key id that is gone, more than one record at once, or an address of which no field decrypts is `order.note_keys` or `order.address_keys` (`docs/runbooks/staging-free.md`).
- AC-22: the note on the row is one line at every width, a few words on a phone. `latestNote` is always in the answer; the web reads an answer without it as no note, for the moment it is newer than its API.
- "Show more" and "Load more" that are answered `403` or `404` say so, and never load for ever.

## Follow-up

- [ ] Scope row 19: reword the "Done when" as above. The main session edits the row.
- [ ] Feature 20: send the note with the command (`applyOrderCommand(tx, { ..., note }, dp)`), never a separate insert; a cancel always sends its reason as text, and a retry sends the same note as the first try; offer "Show to client" on the hold and cancel dialogs, off to start with; a client's cancellation request puts the client's words in `note.body`; a release may carry an OK to dispatch note; put Release in the drawer's footer slot; show the earlier hold reason when a request is declined (spec 0013); the permission change of ADR 0006 item 2.
- [ ] Feature 24: a system hold passes `dp` too when it carries text, so the worker needs the data keys where it runs alone; request keys start with the caller's name (spec 0013).
- [ ] Feature 23: write the store's own note with `addOrderNote` under the system scope, in the import's transaction and only when `importOrder` answers `created` true; choose its type, adding one to `ORDER_NOTE_TYPES` in its own migration if none fits; decide its visibility (it comes from the client's own store).
- [ ] Feature 17: keep `latestNote` in the full queue; a filter by note type is possible on plain columns; search inside note text is not.
- [ ] Feature 54: client note writing is already here; what is left is the cancellation request (feature 20) and the portal's own polish.
- [ ] Feature 21: its own sentence for an edit in `describeOrderEvent`; reuse `ADDRESS_PROBLEM_LABELS`.
- [ ] Feature 18: reservations per line in the Items section.
- [ ] Phase 2: the main button of the drawer (Buy label), packages, rates, label, tracking and price; Phase 3: dispatch stage and returns.
- [ ] Owner, before the pilot: retention of customer details (spec 0002's open item). Note text follows the same rule. A job that blanks old text must run as the owner login, because the app cannot update the table.
- [ ] When a feature wants to tell someone about a new note: add the outbox event `order.note_added` (`ARCHITECTURE.md` section 13 lists it) with ids only.
- [ ] A limit on how many notes one user may add per minute. None today. It must land before client admins get the note form outside staging, because the app can never delete a note.
- [ ] A plain "general" note type, if staff miss one.
- [ ] `/sync`: `ARCHITECTURE.md` section 7 (`order_notes` columns, the sixth type `cancellation`) and section 13 (the route is `/v1/orders/:id/notes`); `design.md` (the order drawer, and the rule "a name is shown once in a drawer", which is written nowhere yet); `AGENTS.md` (notes go through `addOrderNote` or the command's `note`; `PO002`; hidden notes are a database rule); spec 0013's Follow-up lines about the note row, now answered here, and its line 183, which suggests the code `ORDER_NOT_FOUND` where every route answers `NOT_FOUND`.
