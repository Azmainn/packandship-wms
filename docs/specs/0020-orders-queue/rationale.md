# 0020. Orders queue: rationale

The decision record for [index.md](index.md). `/develop` does not need this file.

## Context

Spec 0016 gave the Orders page two tabs (Ready to ship, All orders), four columns and one list route, newest first, with no filter, search or sort. Spec 0018 added the drawer and the latest note on the row. Both left the working queue to this feature, by name: the other tabs, tab counts, store and time filters, search, saved views, an order that suits a work queue, selection, and the indexes its filters need (spec 0016, Follow-up).

Five forces shape it:

- **Customer details are encrypted at rest** (spec 0002, owner decision of 20 Dec 2026). The database holds ciphertext and keyed hashes (a hash made with a secret key, different per org) of the name's words, the email, the phone, the ZIP and the city. So the database can answer "is this value equal to that one" and nothing else. Partial text and sorting by a customer detail are not possible, and the company was never hashed.
- **A search term is itself a customer detail.** Rule 12 of `CLAUDE.md` forbids personal data in logs. A term in a URL lands in the browser's history, in the host's request log and in any proxy's log, none of which our log scrubbing reaches.
- **Finance reads masked names** (rule 8). A search that answers for a full name would let a masked name be confirmed by guessing.
- **Speed.** The pilot target is an order grid under 2 seconds at p95 (`ARCHITECTURE.md` section 15), at hundreds to low thousands of orders a day (spec 0001). "All orders" has no index for its order today (spec 0016, Consequences).
- **Three builders at once and one migration open at a time** (ADR 0006 items 7 and 9). Specs 0019 and 0021 touch the same page, the same shared files and the same migration journal in this wave.

Much of what the scope row asks for has nothing behind it yet: no order can be shipped before labels exist (Phase 2), no hold can be placed before feature 20 (wave 4), no bulk action exists, and nothing writes a service. The feature has to say what it builds now and what it only leaves room for.

No formal standard (GDPR, SOC 2 and the like) is named for this project. The rules of `CLAUDE.md` are the bar.

Workspace: the whole monorepo is one product. The feature lives in `packages/domain`, `packages/shared`, `packages/db`, `apps/api` and `apps/web`.

## Options considered

### Option 1: Grow the list of spec 0016 in place (chosen)

The same route gains tab values and filter parameters; a read only `POST` beside it carries the search words; two small reads feed the tab counts and the Store filter; saved views get one table owned by the user; the existing blind indexes do the customer search.

**Pros**:
- Nothing shipped in wave 2 is renamed; the item shape, the page and its tests are extended.
- No new infrastructure: Postgres, the indexes of spec 0002 and five more.
- Customer details stay encrypted end to end.

**Cons**:
- Search is whole word and whole value only, for good.
- The list route's query grows several optional branches, each of which needs its index and its plan check.
- Two ways to read the list (a `GET` and a `POST`), which a reader of the API has to know.

### Option 2: One query route that replaces the `GET`

A single `POST /api/v1/orders/query` takes tab, filters, search and sort in its body, and the `GET` of spec 0016 is retired.

**Pros**:
- One way to read the list, and no parameter ever sits in a query string.
- Room for richer filters later without long URLs.

**Cons**:
- Replaces a route two specs and their tests build on, in the same wave in which spec 0019 edits the same files.
- Every plain list read becomes a `POST`, which the web's `api()` treats as a write unless told otherwise, with a 30 second "outcome unknown" rule that makes no sense for a read.
- Gains nothing for the filters, which hold no personal data.

### Option 3: A search index over readable customer details

Keep readable (decrypted) customer details in a search table or a search service, so that part of a name, a street or a misspelling can be found.

**Pros**:
- The search people know from other tools: "smi" finds Smith.
- Street and note text become searchable.

**Cons**:
- Puts customer details in plain form in a second store and its backups, against the owner's decision behind spec 0002 and rule 12.
- A new component to run, feed and keep in step with every address change.
- Spec 0002 already names it as a later step "if staff later need partial name search", to be asked for with evidence, not built ahead.

## Rationale

Option 1 fits every force. The encryption decision is kept as it is, and the feature says plainly what that costs (whole values only) on the screen where people meet it. The search words travel in a request body and nowhere else, which is the one place our own rules already cover, and the one extra route this costs is small. Option 2 would buy tidiness at the price of rewriting what two fresh specs depend on, in the wave where three builders share those files. Option 3 answers a wish nobody has stated yet by undoing a decision the owner made a week ago.

Speed is handled by measuring, not by adding parts. Each tab, filter and search has an index that matches its order, and a seeded test at a stated pilot size proves the plans and the times. No cache is added: nothing here is slow enough to need one, and a cached count or list would be one more thing that can be stale.

The queue is ordered by placed time, oldest first on the two work tabs, with no switch. A fixed order per tab keeps the cursor simple (one pair of columns, two directions) and removes a control people could leave on the wrong setting.

Saved views are stored as the same small set of values the URL holds, plus the client pick. That makes "reloads exactly" a property the code can check by comparing two URLs, and it keeps the table free of anything that could hold a customer's name.

## Decision log

### Owner answers (Ayaz, 27 Dec 2026)

| Question | Answer | Recommended |
| --- | --- | --- |
| Q1. Which tabs show now? | B: all four, Shipped empty with a line that labels come later | A (three tabs, Shipped with labels) |
| Q2. In what order do the lists show orders? | A: Ready to ship and On hold oldest first, the others newest first | A |
| Q3. What do Week, Month and Quarter mean? | B: this calendar week from Monday, this month and this quarter so far | A (the last 7, 30 and 90 days) |
| Q4. Whose clock decides where Today starts? | A: the warehouse's | A |
| Q5. What should the search box find? | A: number, name word, email, phone, ZIP, city, and words of the company | A |
| Q6. Saved views: whose are they? | A: personal, up to 20 | A |
| Q7. Selecting orders | A: rules now, checkboxes with the first action | A |

The data model was shown with the questions and agreed in plain words: one small table for saved views plus the indexes. Q1 B and Q3 B change nothing in it.

### Calls made in the questions round (none overruled)

1. Ready is `READY_TO_SHIP`, On hold is `ON_HOLD`, All is every status; New, Awaiting stock and Cancelled are reached through All orders and its Status filter. Runner up: an Awaiting stock tab.
2. Shipped (Q1 B) holds Shipped, Partially shipped and Delivered, newest first.
3. Columns stay as built, Status only on All orders, a Hold column on On hold; the fifth column waits for Phase 2; no column chooser. Runner up: the reason only in the note line.
4. Counts on Ready to ship and On hold only, following the client pick. Runner up: no counts.
5. Time range and Store visible; Status (All orders only) and Product under More filters; the service filter waits until rates give "service" a meaning. Runner up: a filter on the store's own service text.
6. One store at a time, from a read of the stores in scope. Runner up: several stores at once.
7. One product, with one client in effect. Runner up: across clients.
8. The URL holds tab, store, range, status, product and the drawer; an unknown value is dropped; the client pick stays the sidebar's cookie; an id out of scope gives an empty list.
9. The search words go in the body of a read only `POST`. Runner up: a `q` parameter on the `GET`, trusting our own log scrubbing.
10. Search looks in the open tab and filters, and offers "Search all orders" when it finds nothing. Runner up: always search every status.
11. One box; the server tries each kind the text can be. Runner up: one field per kind.
12. Customer search only for roles that see customer details in full.
13. Company words go into `ship_to_name_bidx`; no new column and no backfill now. Runner up: a column of its own.
14. A fixed order per tab on `(placed_at, id)`; the cursor gains the ascending form.
15. Saved views under `orders.read`, own rows only; a real delete; no audit row. Runner up: soft delete, or a new action.
16. Selection by order id, at most 100, kept across pages, cleared on any change of the list.
17. The clock is the org's default warehouse. Runner up: each order's own warehouse.
18. Speed proven at 200,000 orders, 500,000 lines and 20 clients by a seeded test. Runner up: a load test in CI.
19. Previous and Next, 50 a page, no totals.
20. No new environment variable, audit action, event, queue or permission row.

### Calls made while writing

1. **The search body's key is `text`.** The log redaction already censors a field of that name at any depth, so no change to `redact.ts` is needed. Runner up: `search`, plus one more name in the redaction.
2. **Delete is `POST /api/v1/orders/views/:id/delete`.** The web's `api()` sends `GET`, `POST` and `PATCH` only, and every other command in this API is a `POST`. Runner up: an HTTP `DELETE` and a wider `api()`.
3. **Every "order is ready" toast has "View".** With oldest first a new order is no longer on top of Ready to ship. This changes spec 0016's AC-18 in one line.
4. **The start of a range is worked out by Postgres** from a `now` the service passes in. Calendar and clock change rules are the database's; a fixed `now` makes it testable. Runner up: the same sum in TypeScript.
5. **A view always stores the client pick**, null for all clients, and applying it sets the pick. Otherwise a view saved under one client would show other rows under another. Runner up: store the pick only with a store or product filter.
6. **Search is one of the filter row's fields**, so "Clear all" clears it too. Runner up: a clear button of its own.
7. **`status` with any tab but All orders is refused**, not ignored, on the API; the page ignores it in the URL. A silent ignore on the API would hide a caller's mistake.
8. **Shipped has no Status column**, as the scope row says status shows only on All orders. The Phase 2 label spec gives that tab its own column.
9. **On hold is ordered by placed time**, like Ready to ship, so one pair of columns serves every cursor. Feature 20 may revisit it.
10. **The service adds the caller's client ids as a plain predicate** when the scope is a list, so the planner can use the client index for a small client among many orders. Row level security still decides.
11. **The migration takes the lock that migration 0013 takes.** An index build on `orders` followed by one on `order_lines` could otherwise wait on an order write that waits on it.
12. **The thread comes first and the database slice is its own PR beside it.** Tabs, order and counts need no table, so the two key approval does not hold the first slice.
13. **Three new files** (`packages/shared/src/order-queue.ts`, `apps/web/lib/order-queue.ts`, `packages/db/src/schema/views.ts`) keep this feature's code out of the files specs 0019 and 0021 edit.
14. **Changing a filter replaces the history entry**, as the product lists do; tabs are links and add one.
15. **The time range keeps its built labels** (Today, Week, Month, Quarter, Lifetime). They are a shared component of spec 0008; a rename is a follow up if people misread them.
16. **References level**: project sources and named practices, no web links. The feature uses no outside API, so nothing was fetched.
17. **The index on `order_lines` is `order_lines_sku_idx` on `(sku_id, order_id) WHERE sku_id IS NOT NULL`**, as the questions round showed it. Migration 0014 creates it, and spec 0021 uses it.

## Evidence: what exists and what is missing

Read at `main` 16dbd3b.

- `GET /api/v1/orders` (`apps/api/src/orders/orders.service.ts`): `tab` `ready` or `all`, `clientId`, cursor on `(placed_at, id)` descending. The cursor helper has the descending comparison only.
- `orders` indexes: `(org_id, status, placed_at DESC)`, `(org_id, number)`, the partial open orders index of spec 0013, a GIN index on `ship_to_name_bidx`, and four hash indexes. None on `(org_id, placed_at)`, on the store, or on `order_lines.sku_id`.
- `packages/db/src/ship-to.ts`: `encryptShipTo` hashes the name's words, email, phone, ZIP and city; `shipToSearch` hashes one search value of each kind. The company is encrypted and not hashed, while the list shows the company when there is no name.
- `orders.hold_reason` and `orders.held_at` exist (spec 0013); the list item does not carry them.
- `warehouses.timezone` exists with the default `America/New_York`, readable by every role of the org.
- The order status guard of migration 0009 binds `pns_app` only, so a test can set a later status as the owner login.
- `pns_app` deletes from `idempotency_keys` only (`rls.test.ts`).
- `/me` already sends `visibility.customer` (`full` or `masked`).
- The web has `FilterBar` and `TimeRange` (spec 0008), `DataTable` with selection and `BulkBar`, `usePagedList`, `TabLinks` with a text label, and the client pick in a cookie. `api()` has `readOnly` for a `POST` that reads, and no `DELETE`.
- The log redaction (`apps/api/src/observability/redact.ts`) censors `text`, `body`, `shipTo`, `email`, `phone`, `city`, `zip` and `company` by name.
- `apps/web/components/app/product-search.tsx` exists (the search of the product lists).

## References

**Project sources**:
- `CLAUDE.md`: rules 8, 9, 10, 12 and 13; the conventions for lists and the UI.
- `ARCHITECTURE.md` sections 6 (tabs), 13 (API conventions) and 15 (simplicity rules, pilot targets); ADR 0001 items 4, 8 and 9; ADR 0006 items 7, 8 and 9 and its answers.
- Spec 0002 (encryption and blind indexes, AC-12), spec 0005 (the permission table), spec 0008 (table, filter bar, time range), spec 0013 (statuses, the status guard), spec 0016 (the list, its Follow-up), spec 0018 (`latestNote`, its Follow-up).
- `docs/scope/oms-core.md`, row 17.
- The code named under "Evidence".

**Practices and standards**:
- Keyset paging (a cursor on the sort columns) for lists that change while they are read.
- Blind indexes: search on encrypted values by equality of keyed hashes.
- No personal data in URLs, because URLs are logged by parties outside the application.
- Row level security as the last line for ownership, here per user.
- An index for every sort and filter of a list, checked by reading the query plans.
