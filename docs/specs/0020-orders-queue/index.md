# 0020. Orders queue: tabs, filters, search and saved views

**Date**: 2026-12-27
**Status**: Accepted (Ayaz, 27 Dec 2026)

## Summary

This spec turns the thin Orders list of spec 0016 into the working queue. The page gets four tabs (Ready to ship, On hold, Shipped, All orders), the two work tabs show the order that waited longest on top, and people can narrow the list by time, store, status and product, search for an order, and keep their own named views. Customer details stay encrypted, so search matches whole words and whole values only, and the words typed never reach a link, a log or a saved view. For building, it means more parameters on the list route, two small reads (counts and stores), one read only search route, four routes and one new table for saved views, and five indexes, with no change to how an order is created or moves.

**Owner basis (Ayaz, 27 Dec 2026)**: all four tabs now, Shipped empty until labels exist (Q1, answer B, against the recommendation to wait). Ready to ship and On hold list the oldest order first (Q2, A). Week, Month and Quarter mean this calendar week from Monday, this month and this quarter so far (Q3, B, against the recommended last 7, 30 and 90 days). The warehouse's clock decides where a day starts (Q4, A). Search also finds words of the company name (Q5, A). Saved views are personal, up to 20 (Q6, A). The selection rules are built now and the checkboxes show with the first bulk action (Q7, A). No recommended call was overruled. The full list is in [rationale.md](rationale.md), "Decision log".

Scope row: feature 17 in `docs/scope/oms-core.md`, wave 3. Build approach: Tracer Bullet. Tier: GA. Four slices. **Slice 2 is two key** (`packages/db/`: the migration, the schema, `ship-to.ts`) and takes one migration slot of the wave. Slices 1, 3 and 4 are judged by their paths and, as planned, touch no two key path.

Slice 2 starts at once. Slice 1 starts from a `main` that holds the follow-ups PR (#134). Slice 3 starts from a `main` that holds slices 1 and 2 and slice 2 of spec 0019. `orders.service.ts`, `orders-panel.tsx` and `orders-table.tsx` belong to this spec.

## Requirements

**User stories**:
- As a warehouse operator, I want the order that waited longest on top of Ready to ship, so that nothing ships late because it sat at the bottom.
- As a supervisor, I want to narrow the list to one store, one product or this week, so that I can plan a shift.
- As anyone who answers a client's call, I want to find an order by its number or by the customer's name, email, phone, ZIP or city, so that I can answer in seconds.
- As a client admin, I want the same tabs and filters over my own orders only, so that I don't have to ask the warehouse.
- As a finance user, I want to find an order by its number without ever seeing or confirming a full customer name.
- As anyone who works the same slice of orders every day, I want to save it under a name, so that one click brings it back exactly.
- As the builders of features 18, 20 and 25, I want one place to add a refresh, a bulk action and a view of the queue, so that nothing is built twice.
- As the owner, I want the list to answer in under 2 seconds at pilot size, so that the page stays usable when real volume arrives.

**Acceptance criteria**:

Tabs and order

- **AC-1**: `ORDER_TABS` is `ready`, `hold`, `shipped`, `all`. Which statuses a tab holds comes from one map, `ORDER_TAB_STATUSES` (`packages/domain/src/orders/queue.ts`): `ready` is `READY_TO_SHIP`; `hold` is `ON_HOLD`; `shipped` is `SHIPPED`, `PARTIALLY_SHIPPED` and `DELIVERED`; `all` is every status. Any other `tab` answers `422`. A test holds one order in each of the ten statuses and proves each tab returns exactly its own. No command reaches the later statuses yet, so the test sets them as the migrator (the status guard binds the app login only).
- **AC-2**: The order of a tab is fixed and has no parameter: `ready` and `hold` are oldest first (`placed_at`, then `id`, both ascending); `shipped` and `all` are newest first. Both directions page with the keyset cursor of `apps/api/src/common/cursor.ts`, which gains the ascending form. Orders that share a placed time are neither skipped nor repeated, in either direction. `limit` stays 1 to 100, default 50.
- **AC-3**: `/orders` shows four page level tabs in this order: "Ready to ship" (no parameter), "On hold" (`?tab=hold`), "Shipped" (`?tab=shipped`), "All orders" (`?tab=all`). A tab link keeps the filters that apply to the tab it leads to. The columns are those of "Columns per tab" in Feature design: Status shows only on All orders, and On hold has a Hold column with the reason and how long. The list pages with Previous and Next (not "Show more"), 50 a page, with no total. Each tab has its own empty state ("Empty states" in Feature design); Shipped says that an order shows there once its label is bought and that labels arrive in a later release.
- **AC-4**: Every list item gains `hold`: `{ reason, heldAt }` for an order that is on hold (from `orders.hold_reason` and `orders.held_at`), else null. The field is always present; the web reads an answer without it as null. Staff and client roles read the same reason (ADR 0006, answers for wave 2). Nothing else in `orderListItemSchema` changes, and the create answer gains the field with it.

Counts

- **AC-5**: `GET /api/v1/orders/counts` answers `{ ready, hold }`: how many orders in the caller's scope are in `READY_TO_SHIP` and in `ON_HOLD`, narrowed by `clientId` when sent and by nothing else. The page shows each number after its tab's name, following the sidebar's client pick, and shows no number while the count loads or after it failed. The counts are read again whenever the lists are (they live under `orderKeys.lists`).

Filters

- **AC-6**: `GET /api/v1/orders` gains four optional parameters, combined with `tab` and `clientId` by AND: `storeId` (orders of that store), `range` (`today`, `week`, `month` or `quarter`; left out means every time), `status` (a comma separated list of 1 to 10 different statuses) and `skuId` (orders with at least one line of that product). `status` is allowed only with `tab=all`; with another tab it answers `422` at `status`. A malformed value answers `422 VALIDATION_FAILED` at its parameter. A store, product or client outside the caller's scope gives an empty list, never an error. No existing parameter or field is renamed.
- **AC-7**: `range` compares `placed_at` with the start of the current day, of the current week (Monday), of the current month or of the current quarter (January, April, July, October), each at 00:00 on the clock of the org's default warehouse (`warehouses.timezone` where `is_default`; `America/New_York` when there is none). There is no end limit. The start is worked out by one function that takes `now` as a parameter and lets Postgres do the calendar (`date_trunc` in that zone), so a test drives it with fixed clocks: 23:30 on a Sunday and 00:30 on the Monday after in New York, the two days in 2027 when the clocks change, the first day of a month and of a quarter, and a moment when the date in UTC differs from the date in New York.
- **AC-8**: `GET /api/v1/orders/stores` lists the stores in the caller's scope for the Store filter: `id`, `name`, `channel`, `status` and the store's client (`id`, `code`, `name`), also the stores of archived clients and archived stores, because their orders stay in the list. It is ordered by client name, client code, store name, then id, holds at most 500 (`ORDER_STORES_MAX`) and says `truncated: true` when there are more. `clientId` narrows it; a client outside the scope gives an empty list.
- **AC-9**: Under the tabs the page shows one filter row built from `FilterBar`: Search, the time range (Today, Week, Month, Quarter, Lifetime, starting on Lifetime on every tab) and Store are visible; Status (All orders only, several at once) and Product (`product-picker.tsx` of spec 0019 slice 2) sit behind "More filters", whose button shows how many of them are active. "Clear all" shows when anything differs from its start value and resets all of it, the search words too. The Store filter is one searchable choice starting on "All stores"; a store's name is led by its client's name when the caller has more than one client and none is picked. The Product filter is one product, picked with the product search of the New order form for the client in effect (the sidebar's pick, or the caller's only client); with no client in effect it is disabled and says "Pick a client in the sidebar first".
- **AC-10**: Tab and filters live in the URL: `tab`, `store`, `range`, `status` (comma separated) and `sku`, next to `order` for the drawer. One pure function reads them (`queueStateOf`) and one writes them (`queueHref`), in a fixed order with start values left out, so two equal states always give the same URL. A value that is unknown or malformed is dropped, never an error page, and `status` is ignored outside All orders. A reload, a copied link and Back show the same tab and filters. Changing a filter replaces the current history entry and starts the list at its first page. The sidebar's client pick stays a cookie and is not in the URL. When the pick changes to a client that does not own the URL's store or product, that filter is dropped.

Search

- **AC-11**: A search text is tried as every kind in "What a search text matches" in Feature design whose shape it fits, and an order is found when any kind matches: the order number (always), and for customer details the full email, the whole phone number, the ZIP code, every typed word on the name or the company, or the whole text as the city. Matching is by whole word or whole value only. Every customer kind goes through `customerSearchKeys(dp, orgId, text)` in `packages/db/src/ship-to.ts`, built on the same clean up functions that `encryptShipTo` uses, so a search text gets the same clean up as a stored value. A test table proves it with made up values: for each row a stored value, a typed text and whether it must be found ("Search test table" in Feature design).
- **AC-12**: `POST /api/v1/orders/search` is a read: it writes nothing, takes no `idempotency-key`, and answers the same list shape as `GET /api/v1/orders`. Its strict body holds `text` (required, 1 to 200 characters after trimming, and at most 8 words when it is read as a name) and the same `tab`, `clientId`, `storeId`, `range`, `status` (a list here), `skuId`, `cursor` and `limit`. It searches inside that tab and those filters, in the tab's order, with the same paging. A body key it does not name answers `422`; an error names a field and never repeats the text.
- **AC-13**: Search never weakens what a role may see, and the words never leave the request. For a caller whose `visibilityFor(role).customer` is `masked` (finance) only the order number is tried: a customer's name, email, phone, ZIP or city finds nothing, with no error. The words are sent only in the body of the `POST`, under the key `text`, which the log redaction already censors. They never appear in the page URL, an API query string, a saved view, a log line, Sentry, an audit row or an event. In the browser they live in the per user query cache only: not in the URL, not in the browser's storage, gone after a reload and at sign out. A test searches a marked made up name and proves no log line holds it.
- **AC-14**: `encryptShipTo` writes the search keys of the company's words into `ship_to_name_bidx` together with those of the name's words (one set, no repeats), so a word of either finds the order. No other column changes and no stored order is rewritten: an order saved earlier is found by its company once its address is saved again. Spec 0002's AC-12 gains the company.
- **AC-15**: The Search field is labelled "Search" and its hint says what it finds: "Order number, name, email, phone, ZIP or city" for a caller who sees customer details in full (`me.visibility.customer`), "Order number" for one who sees them masked. It takes at most 200 characters, runs 250 ms after typing stops and at once on Enter, and keeps its words when the person changes tab or filter. When a search finds nothing, the empty state says in one sentence that search finds whole values and not a part of a word, and offers "Search all orders" on every tab but All orders (it opens All orders with the same words and filters) next to "Clear all".

Saved views

- **AC-16**: One forward only migration adds the table `saved_views` exactly as in the data model, with its checks, its unique name per person, row level security (a row is visible and writable only inside its org and only for its own `user_id`), and the grants `SELECT`, `INSERT`, `UPDATE`, `DELETE` for `pns_app` and none for `pns_relay`. A request with no user sees no row. The table is classified `org` in `schema.test.ts` and listed in the grants table of `rls.test.ts`, whose test about deletes names saved views beside expired request keys. A test proves that a second user of the same org and a user of another org read none of the first user's views, and that an insert under another user's id fails.
- **AC-17**: Four routes under `/api/v1/orders/views`, each `@Can("orders.read")` and each limited to the caller's own rows: list (`GET`, ordered by name ignoring case), create (`POST`, `201`), change (`PATCH /:id`, a new name, new params or both) and delete (`POST /:id/delete`, `204`). A name is one line of visible text, 1 to 40 characters after trimming, unique per person ignoring case (`409 VIEW_NAME_TAKEN`). A person holds at most 20 views (`SAVED_VIEWS_MAX`); the count is checked under a lock per user, so two saves at once at 19 give one `201` and one `409 VIEW_LIMIT_REACHED`. A view that is missing or another person's answers `404 NOT_FOUND`. No audit row and no event is written: a view is a personal preference, not a business change.
- **AC-18**: A view holds exactly `orderViewParamsSchema`: `tab`, `clientId` (the sidebar's pick, null for all clients), and when set `storeId`, `range`, `status`, `skuId` and `onlySku` (only with `skuId`; spec 0027, Ayaz, 30 Dec 2026). The schema is strict, so the search words can never be stored: a body with `text` in `params` answers `422`. Ids are not checked when a view is saved; they are only filters, and the list decides what the caller may see. On read, a stored part that no longer parses is dropped and the rest is returned, never a `500`.
- **AC-19**: A "Views" button at the end of the filter row lists the caller's views. Choosing one sets the sidebar's client pick to the view's client (or to all clients), clears the search words and opens the view's URL, so the same tab, filters and pick come back exactly; a test saves a view, changes every part, applies it and compares the URL, the pick and the rows. "Save current view" asks for a name and stores the current state; at 20 views it is disabled and says to delete one first. Each view can be renamed, updated to the current filters, and deleted after a confirmation. The button shows the name of the view that equals the current state, else "Views". When a view's client is no longer in the caller's list, the view opens for all the caller's clients without its store and product, and a toast says so. A save with no clear answer shows "The view may not be saved." and reads the list again; nothing is sent again by itself.

Selection

- **AC-20**: The selection rules exist and are tested, and no checkbox shows yet. `apps/web/lib/order-queue.ts` holds `ORDER_SELECTION_MAX` (100, the batch limit), the rule that a selection is kept across pages and cleared when the tab, a filter, the search words or the client pick changes, and `bulkActionsFor(me, tab)`, which returns the bulk actions the caller may use on a tab and returns none in this feature. `OrdersPanel` hands `selection` and `bulkActions` to `DataTable` only when that list is not empty. A test proves that with no action the table has no checkbox column and no bulk bar, and that with one action given both appear with the noun "order".

Speed

- **AC-21**: The same migration adds the indexes of the data model, and every list, search and count stays under 2 seconds at pilot size. A test seeds one org with 200,000 orders, 500,000 lines, 20 clients and 40 stores (as the owner login, by SQL), then, as `pns_app` under an admin scope, a supervisor scope of 20 clients and a client scope of one small client, runs: the first page of each tab; each of `clientId`, `storeId`, `range=month`, `status` and `skuId` alone; a search by number, by name word, by email and by a ZIP that many orders share; and the counts. Every run answers in under 2 seconds, and no plan reads all of `orders` (no sequential scan on it). When the caller's scope is a list of clients, the service also adds those ids as a plain predicate so the planner can use the client index; row level security still decides.

Roles, phones and proof

- **AC-22**: Every new route carries `@Can("orders.read")`; the permission table and its snapshot do not change. The routes with a fixed path (`counts`, `stores`, `search`, `views`) are declared in controllers that `orders.module.ts` lists before every controller on `/api/v1/orders/:id`, and a test calls each to prove none is taken for an order id. An API test with two orgs, and two clients of org A on two warehouses, checks every line of the role table in Feature design on every route: who lists what on each tab, that counts, stores and search hold only orders in scope, that a `storeId` or `skuId` of another client gives an empty list, that finance finds by number only and reads masked names, that a signed out caller gets `401`, and that no route writes an order, an event or an audit row.
- **AC-23**: On a phone the second line of a cell sits under the first, and a column that would be cut off is hidden: Ready to ship and Shipped show Order, Item and Ship to; On hold shows Order, Hold and Item; All orders shows Order, Status and Item. The Search field takes the full width, the time range scrolls sideways, and Store, More filters and Views wrap under them with 44 px targets. From 768 px up no tab makes the page scroll sideways. The page, the open More filters, the open Views menu and the save dialog pass the axe check in both themes at 1280 and 390 px.
- **AC-24**: A browser test (`apps/web/e2e/orders-queue.spec.ts`) makes its own clients and orders through the API with made up data and proves: Ready to ship lists the oldest order first and its count equals its rows; Store, time range, Status and Product each narrow the list and show in the URL, and a reload shows the same list; a search by a whole name word finds the order while the URL holds no word, a part of a word finds nothing and shows the hint, and "Search all orders" finds an order that is not Ready; finance sees "Order number" as the hint, finds by number and not by name; a view is saved, applied after every part changed, renamed and deleted, and a second user sees none of it; On hold and Shipped show their empty states; no tab shows a checkbox.
- **AC-25**: What other features build on is in place, and nothing else changed. Named in "Where other features plug in": `orderKeys.lists` refreshes every tab, every search and the counts; `bulkActionsFor` takes the first bulk action; `ORDER_TAB_STATUSES` and `queueHref` are exported for the By SKU view and the Overview links. The criteria of spec 0016 that this spec changes are AC-10, AC-11, AC-13 and AC-18, exactly as listed there, with their tests. The feature adds no environment variable, audit action, event type, queue or permission row; `pnpm knip` is clean.

## Decision

**Chosen option**: Option 1: grow the list of spec 0016 in place.

The queue is the same route, the same item shape and the same page with more parameters, one read only search route beside it, two small reads and one table for saved views, so nothing shipped in wave 2 is renamed or built a second time. (basis: spec 0016, Follow-up, "it adds parameters and fields and renames none"; `ARCHITECTURE.md` sections 6 and 15)

**Implementation skills**: `nestjs` · `nestjs-feature` · `nestjs-testing` · `supabase-postgres-best-practices` (indexes, the policy per user) · `shadcn` · `tanstack-query` · `tanstack-table` (it teaches v8; copy `apps/web/components/app/data-table.tsx`) · `playwright-cli` (all in `.agents/skills/`)

## Rationale

Reasoning, options and the decision log: see [rationale.md](rationale.md).

## Feature design

### Where things live

Suggested; follow what is in place. New files keep this feature out of the files that specs 0019 and 0021 edit.

| What | Where |
| --- | --- |
| `ORDER_TAB_STATUSES`, the order of each tab, the time range values, `orderNumberCandidates` (all pure) | `packages/domain/src/orders/queue.ts` (new), exported from `index.ts` and `browser.ts` |
| `ORDER_TABS` (two values added), `hold` in `orderListItemSchema` | `packages/shared/src/orders.ts` (two small edits) |
| Filter, search body, counts, stores and saved view schemas, `SAVED_VIEW_SURFACES`, `SAVED_VIEWS_MAX`, `ORDER_STORES_MAX` | `packages/shared/src/order-queue.ts` (new; the web imports this one file, and it takes domain values from `@pns/domain/browser`) |
| The ascending cursor | `apps/api/src/common/cursor.ts` |
| List parameters, counts, stores, search | `apps/api/src/orders/orders.controller.ts`, `orders.service.ts`, with the query parts in `order-list-query.ts` (new) |
| Saved views | `apps/api/src/orders/order-views.controller.ts`, `order-views.service.ts`, `order-views.e2e.test.ts` (new) |
| API tests | `apps/api/src/orders/orders-queue.e2e.test.ts`, `orders-queue.perf.test.ts` (new); `orders.e2e.test.ts` (the tests of spec 0016 that change) |
| `saved_views` | `packages/db/src/schema/views.ts` (new), one line in `schema/index.ts` |
| Indexes on `orders` and `order_lines` | `packages/db/src/schema/orders.ts` |
| Company words, `customerSearchKeys` | `packages/db/src/ship-to.ts`, tested in `protection.test.ts` |
| Page | `apps/web/app/(app)/orders/page.tsx` |
| Screen parts | `apps/web/components/app/orders-panel.tsx`, `orders-table.tsx`; `orders-filters.tsx`, `order-views-menu.tsx` (new); `tab-links.tsx` (an item may carry a node after its label, for the count) |
| Pure parts of the screen: `queueStateOf`, `queueHref`, the keys of counts, stores and views, the empty state texts, the view rules, the selection rules | `apps/web/lib/order-queue.ts` with `order-queue.test.ts` (new) |
| Tab, list URL, list key, the toast's "View" | `apps/web/lib/orders.ts` and its test (small edits) |
| Browser test | `apps/web/e2e/orders-queue.spec.ts` (new) |

The list and the search read an order's address only through `apps/api/src/orders/order-reader.ts`, as today. This feature changes nothing there, so the grey line "Shown in part" for finance arrives with its own PR.

### Data model

One new table. No new column on any existing table.

| Entity | Fields | Keys and rules |
| --- | --- | --- |
| `saved_views` (new, class `org`, owned by one user) | `id uuid` (default `gen_random_uuid()`); `org_id uuid NOT NULL`; `user_id uuid NOT NULL`; `surface text NOT NULL`; `name text NOT NULL`; `params jsonb NOT NULL`; `created_at`, `updated_at timestamptz NOT NULL` | PK `id`; FK `(user_id, org_id)` to `users (id, org_id)`, restrict; CHECK `surface` in `SAVED_VIEW_SURFACES` (`orders` only); CHECK `name` is 1 to 40 characters, trimmed, with no control character; CHECK `params` is a JSON object of at most 2,000 bytes as text; unique index `saved_views_user_surface_name_key` on `(user_id, surface, lower(name))`; the `set_updated_at` trigger |
| `orders` | unchanged | `orders_org_placed_idx (org_id, placed_at DESC, id DESC)` new; `orders_org_status_placed_idx` dropped and built again as `(org_id, status, placed_at DESC, id DESC)`; `orders_client_placed_idx (org_id, client_id, placed_at DESC, id DESC)` new; `orders_store_placed_idx (store_id, placed_at DESC, id DESC)` new |
| `order_lines` | unchanged | `order_lines_sku_idx` on `(sku_id, order_id) WHERE sku_id IS NOT NULL`, new; spec 0021 uses it too |

Relationship: one user, many saved views. A view links to no order, store or product; the ids inside `params` are only filters.

Row level security on `saved_views`: one policy for `pns_app`, for every command, `USING` and `WITH CHECK` both `org_id = app.org_id() AND user_id = app.user_id()`. Grants: `SELECT`, `INSERT`, `UPDATE`, `DELETE` to `pns_app`.

What each index serves: `orders_org_placed_idx` is All orders and the time range; `orders_org_status_placed_idx` is the three status tabs, the Status filter and the counts (read backwards for oldest first); `orders_client_placed_idx` is the client pick and a scope that lists clients; `orders_store_placed_idx` is the Store filter; `order_lines_sku_idx` is the Product filter. Search uses what spec 0002 built: `orders_org_number_idx`, the GIN index on `ship_to_name_bidx` and the four hash indexes. The GIN index works only through `app.orders_by_name_words(words)`, added as built: row level security lets an index answer only with leakproof operators and the array operator is not one, so a plain `@>` as `pns_app` reads every order (measured 27 Dec 2026 at 200,000 orders: about 780 ms, against under 10 ms through the function). It runs as the owner, applies the rule of the `orders_app` policy itself and answers ids. The search of slice 3 uses `id = ANY (ARRAY(SELECT app.orders_by_name_words(...)))`.

The migration (one file, `0014_orders_queue.sql`; forward only, rule 13): it starts as migration 0013 does, with `SET LOCAL lock_timeout = '10s'` and a lock on `orders` (as built: `ACCESS EXCLUSIVE`, which dropping the old index needs; a weaker lock raised later deadlocks with a session that has read an order), because an index build that waits for `order_lines` while an order write waits for `orders` would block each other. Index builds are plain (the migration runs in one transaction), which is fine at today's size. It changes no stored row, so going back is a later migration that drops what this one added.

### State transitions

None. This feature reads orders and never changes one.

### Columns per tab

| Tab | From 768 px | On a phone |
| --- | --- | --- |
| Ready to ship | Order, Item, Ship to, Store | Order, Item, Ship to |
| On hold | Order, Hold, Item, Ship to, Store | Order, Hold, Item |
| Shipped | Order, Item, Ship to, Store | Order, Item, Ship to |
| All orders | Order, Status, Item, Ship to, Store | Order, Status, Item |

The cells of Order (number, age, units, latest note), Item, Ship to, Store and Status stay as built. Hold shows `HOLD_REASON_LABELS[hold.reason]` and under it the age since `hold.heldAt` in the words of `ageText`. The fifth column of `ARCHITECTURE.md` (best rate or label) and the dispatch stage on Shipped belong to the Phase 2 label spec.

### Empty states

| Case | Title | Description and action |
| --- | --- | --- |
| Ready to ship, no filter | as built in spec 0016 | as built |
| On hold, no filter | "No orders are on hold" (with "for <client>" when one is picked) | none |
| Shipped, no filter | "No shipped orders yet" | "An order shows here once its label is bought. Labels arrive in a later release." |
| All orders, no filter | as built | as built |
| Any tab, a filter active, no search | "No orders match these filters" | action "Clear all" |
| Any tab, search active | "No orders found" | full details: "Search finds a whole order number, name, email, phone number, ZIP code or city. It can't find part of a word." Masked: "Search finds a whole order number." Actions "Search all orders" (not on All orders) and "Clear all" |

### What a search text matches

`t` is the text after trimming. An order is found when any tried kind matches.

| Kind | Tried when | Matches |
| --- | --- | --- |
| Order number | always | `orders.number` equals one of `orderNumberCandidates(t)`: `t`; `t` in capitals; `t` without a leading `#`; that with `#` in front; and, when what is left after a leading `#` or `PS-` (any letter case) is 1 to 9 digits, `PS-` and those digits padded to 6 |
| Email | `t` holds `@` and no space | `ship_to_email_bidx` equals the key of the cleaned text |
| Phone | `t` holds only digits, spaces and `+ ( ) - .`, with 7 to 15 digits | `ship_to_phone_bidx` equals the key of the digits (a leading 1 of 11 digits dropped) |
| ZIP | `t` is 5 digits, or 9 digits with at most one hyphen or space after the fifth | `ship_to_postal_code_bidx` equals the key of the first 5 digits |
| Name or company words | `t` holds a letter and no `@` | every word of `t` (1 to 8) has its key in `ship_to_name_bidx` |
| City | `t` holds a letter and no `@` | `ship_to_city_bidx` equals the key of the cleaned whole text |

The customer kinds are skipped for a caller who sees customer details masked. A channel's order numbers can repeat across stores, so a number may find several orders. Not searchable: the street, the state, note text, a part of a word, a misspelling.

`customerSearchKeys(dp, orgId, text)` returns `{ email, phone, postalCode, city, nameWords }`: a key for each kind that is tried, null or an empty list for one that is not. It uses `normalizeText`, `nameTokens`, `normalizePhone` and `normalizePostalCode` of `protection.ts`, the functions `encryptShipTo` uses.

### Search test table

Made up values. Each row is checked against what `encryptShipTo` stores.

| Stored | Typed | Found |
| --- | --- | --- |
| name `Jane O'Neil-Smith` | `smith`, `SMITH`, `jane smith`, `o neil` | yes |
| name `Jane O'Neil-Smith` | `smi`, `jane miller` | no |
| name `José Álvarez` | `jose alvarez` | yes |
| company `Northwind Traders LLC` | `northwind`, `traders llc` | yes |
| name `Jane Doe`, company `Northwind Traders` | `jane northwind` | yes |
| email `Jane.Doe@Example.com` | ` jane.doe@example.com` | yes |
| phone `(512) 555-0100` | `512-555-0100`, `+1 512 555 0100`, `15125550100` | yes |
| phone `(512) 555-0100` | `555-0100` | no |
| ZIP `78701-1234` | `78701`, `78701 1234`, `787011234` | yes |
| city `New  York` | `new york`, `NEW YORK` | yes |
| city `New York` | `york` | no |
| any of the above, in another org | the same text | no |

### API surface

Every route runs inside `withScope` and carries `@Can("orders.read")`.

| Endpoint | Method | Key inputs | Key outputs | Key errors |
| --- | --- | --- | --- | --- |
| `/api/v1/orders` | GET | as built, plus `tab` (`ready` default, `hold`, `shipped`, `all`), `storeId` (UUID), `range` (`today`, `week`, `month`, `quarter`), `status` (comma list, only with `tab=all`), `skuId` (UUID) | `200 { items, nextCursor }`; each item gains `hold` | `401`; `422 VALIDATION_FAILED` at the parameter |
| `/api/v1/orders/search` | POST | strict body: `text` (req), `tab`, `clientId`, `storeId`, `range`, `status` (list), `skuId`, `cursor`, `limit` | `200 { items, nextCursor }` | `401`; `422 VALIDATION_FAILED` (`text`: empty, over 200 characters, over 8 words when read as a name, holds U+0000) |
| `/api/v1/orders/counts` | GET | `clientId` (UUID, opt) | `200 { ready, hold }` | `401`; `422` |
| `/api/v1/orders/stores` | GET | `clientId` (UUID, opt) | `200 { items: [{ id, name, channel, status, client: { id, code, name } }], truncated }` | `401`; `422` |
| `/api/v1/orders/views` | GET | none | `200 { items: SavedView[] }` | `401` |
| `/api/v1/orders/views` | POST | strict body `{ name, params }` | `201 { view }` | `422`; `409 VIEW_NAME_TAKEN`; `409 VIEW_LIMIT_REACHED` |
| `/api/v1/orders/views/:id` | PATCH | strict body `{ name?, params? }`, at least one | `200 { view }` | `404 NOT_FOUND`; `422`; `409 VIEW_NAME_TAKEN` |
| `/api/v1/orders/views/:id/delete` | POST | none | `204` | `404 NOT_FOUND` |

`SavedView` is `{ id, name, params, updatedAt }`. `params` is `{ tab, clientId (UUID or null), storeId?, range?, status?, skuId? }`.

The web calls the search with `api()`'s `readOnly`, so it is treated as a read. Delete is a `POST` because `api()` sends `GET`, `POST` and `PATCH` only, and commands are `POST` everywhere else in this API.

### Role table (what AC-22 checks)

| Role | Tabs, counts, stores | Search | Customer details | Saved views |
| --- | --- | --- | --- | --- |
| admin | every client of the org | number and customer | full | its own |
| finance | every client of the org | number only | masked | its own |
| supervisor | the clients of its warehouses | number and customer | full | its own |
| operator | the clients of its warehouses | number and customer | full | its own |
| client admin | its granted clients | number and customer | full | its own |
| client viewer | its granted clients | number and customer | full | its own |

### Value sourcing

| Action | Value produced or shown | Source |
| --- | --- | --- |
| list, search | which orders | row level security of the caller's scope, then `tab`, `clientId`, `storeId`, `range`, `status`, `skuId` |
| list, search | the statuses of a tab | `ORDER_TAB_STATUSES[tab]` |
| list, search | the order of rows | the tab: ascending for `ready` and `hold`, descending for `shipped` and `all`, on `orders.placed_at` then `orders.id` |
| list, search | the cursor | the last row's `placed_at` at full precision and its `id`; compared with `>` when ascending, `<` when descending |
| list, search | the start of a range | `date_trunc(unit, now AT TIME ZONE zone) AT TIME ZONE zone`; `unit` is `day`, `week`, `month` or `quarter` |
| list, search | `now` | the API server's clock when the request is handled, passed to the function as a parameter |
| list, search | `zone` | `warehouses.timezone` of the caller's org where `is_default`; `America/New_York` when there is no such row |
| list, search | `hold` | `orders.hold_reason` and `orders.held_at`; null when `hold_reason` is null |
| list, search | the plain client predicate | `auth.scope.clientIds` when it is a list; left out when it is every client |
| search | the number candidates | `orderNumberCandidates(text)` |
| search | the customer keys | `customerSearchKeys(DATA_PROTECTION, auth.scope.orgId, text)`; skipped when `visibilityFor(auth.role).customer` is `masked` |
| counts | `ready`, `hold` | `count(*)` of the scope's orders in `READY_TO_SHIP` and in `ON_HOLD`, with `clientId` when sent |
| stores | the items | `stores` joined to `clients` under the caller's scope, with `clientId` when sent |
| page | the tab and filters | the URL, through `queueStateOf` |
| page | the client filter | the sidebar's pick (`lib/context.ts`), sent as `clientId` |
| page | each tab's link | `queueHref` with the current filters, without `status` unless the link is All orders |
| page | the count on a tab | `GET /api/v1/orders/counts` with the pick |
| page | the Store choices | `GET /api/v1/orders/stores` with the pick |
| page | whether a store's name is led by its client's | the number of clients in `GET /api/v1/me/context` and the pick |
| page | the Product choices | `GET /api/v1/skus?clientId=&q=` for the client in effect |
| page | the name of the product in the URL | `GET /api/v1/skus/:id`; a `404`, or a product of another client than the pick, drops the filter |
| page | the Status choices and labels | `ORDER_STATUSES` and `ORDER_STATUS_LABELS` |
| page | the Search hint | `me.visibility.customer` from `/me` |
| page | the search words | the field, kept in the per user query cache under one key |
| page | the Hold cell | `HOLD_REASON_LABELS[hold.reason]`; `ageText(hold.heldAt, now)` with the browser's clock |
| views | `org_id`, `user_id` | the transaction's scope (`app.org_id()`, `app.user_id()`), never the body |
| views | `surface` | the constant `orders` |
| views | `name`, `params` | the body, parsed by `savedViewInputSchema` |
| views | `clientId` in `params` | the sidebar's pick when "Save current view" is chosen; null for all clients and for a caller with one client |
| views | the count for the limit | `count(*)` of the caller's rows for `orders`, under `pg_advisory_xact_lock` on the user id |
| views | which view is the current one | the view whose `params` equal the current state, by one pure function |
| selection | the cap | `ORDER_SELECTION_MAX` |
| selection | the actions | `bulkActionsFor(me, tab)` |

### Where other features plug in

- **Spec 0019 (complete an incomplete order)**: its slice 2 and slice 1 here merge in either order, and the later one rebases. It passes one prop (`canEdit`) through `orders/page.tsx` and `orders-panel.tsx`; this feature keeps it. Its refresh after a save uses `orderKeys`, which keeps working.
- **Spec 0021 (reservations)**: when a stock check answers, it invalidates `orderKeys.lists` (in `apps/web/lib/orders.ts`, on `main` today). This spec keeps every tab's list, every searched list and the counts under that key, so the row, the tab it sits on and the numbers all read again from that one call, and spec 0021 edits neither `orders-panel.tsx` nor `orders-table.tsx`. The toast it wants to update is built by the toast function in `apps/web/lib/orders.ts`; its own watcher lives in a file of its own. An order that waits for stock is reached through All orders with Status "Awaiting stock".
- **Feature 20 (holds and cancels)**: it adds its actions to `bulkActionsFor`, which makes the checkboxes and the bulk bar appear. On hold then fills by itself.
- **Feature 23 (Shopify)**: a new store shows in `GET /api/v1/orders/stores` with its channel and no change here.
- **Feature 25 (By SKU view)**: it adds a `view` parameter beside `tab` through `queueStateOf` and `queueHref`.
- **Phase 2 (labels)**: it fills Shipped, adds its column there and removes the second sentence of the Shipped empty state.
- **Overview (feature 9 and later)**: a number links to its queue with `queueHref`.

### Criteria of spec 0016 that this spec changes

- AC-10: `tab` has four values; Ready to ship is oldest first; four parameters are added. Test: `orders.e2e.test.ts` ("newest first" on the Ready list).
- AC-11: the item gains `hold`. Test: the shape test in `orders.e2e.test.ts`.
- AC-13: four tabs, the filter row, search, counts and saved views replace "no search, tab counts, sort or filter of its own". Tests: `manual-order.spec.ts` and `order-drawer.spec.ts` find their order through the client pick or the search, because a new order is no longer on top of Ready to ship.
- AC-18: the toast for an order that is ready always has "View", for the same reason. Test: `apps/web/lib/orders.test.ts`.

### Key invariants

- This feature writes no order, line, event, note or audit row. Its only writes are the caller's own saved views.
- A tab's statuses and its order come from one place each; no page or query repeats them.
- The search words exist only in the request body and in the page's memory.
- A role that sees customer details masked can never confirm one by searching.
- A saved view belongs to one user; the database refuses any other reader or writer.
- A saved view never holds search words.
- Paging is always by cursor on the server; the web never sorts or filters rows it already holds.
- No checkbox shows until a bulk action exists.

### Security model

- Actions: `orders.read` (all six roles) on every route. Deny by default through `@Can`; a refusal writes `authz.denied`. No new action.
- Scope: every query runs inside `withScope`. A store, product or client the caller cannot see behaves as if it did not exist: an empty list.
- Customer details (personal data: name, company, email, phone, ZIP, city): never stored or indexed in plain form. Search compares keyed hashes that are different in every org. A hash only says "equal", so a client user can learn nothing beyond the orders they may already read in full, and finance is kept to the order number.
- The search words are personal data. They travel in a request body, which is never logged, under the key `text`, which the redaction of `apps/api/src/observability/redact.ts` censors at any depth. Errors carry field paths and codes only.
- Saved views: readable and writable by their owner alone, enforced by row level security on `user_id`, in addition to the service's filter. A view of a user who is later deactivated stays stored and invisible.
- No rate limit of its own: every route needs a session. No public route is added.
- No audit row: the feature changes no business record.

### Configuration required

None.

### Critical test scenarios

- Tabs: ten orders in the ten statuses; each tab returns exactly its own; an unknown tab is `422`, verifies **AC-1**.
- Order and paging: Ready to ship and On hold oldest first, Shipped and All orders newest first; five orders that share a placed time page without a skip or a repeat in both directions, verifies **AC-2**.
- Page: four tabs, their links keep the filters, the columns per tab, each empty state, Previous and Next, verifies **AC-3**.
- Hold: a held order carries its reason and time, any other order null; a client admin reads the same reason, verifies **AC-4**.
- Counts: the numbers equal the rows of the two tabs for each role, with and without `clientId`; a failed count shows no number, verifies **AC-5**.
- Filters: each parameter alone and all together; `status` with `tab=ready` is `422`; ids outside the scope give an empty list, verifies **AC-6**.
- Time: the fixed clocks of AC-7, each with an order one second before and one second after the start, verifies **AC-7**.
- Stores: every role's list, archived ones included, the order, the cap and `truncated`, verifies **AC-8**.
- Filter row and URL: each filter writes its parameter, a reload reads it back, a bad value is dropped, a changed client pick drops a foreign store and product, verifies **AC-9**, **AC-10**.
- Search kinds: the search test table, and each kind through the route, verifies **AC-11**, **AC-14**.
- Search route: inside the tab and filters, in the tab's order, paged; an unknown body key, an empty text and nine words are `422`, verifies **AC-12**.
- Search privacy: finance finds by number and not by name, email, phone, ZIP or city; a client user finds only its own orders; no log line holds the marked name; the page URL holds no word, verifies **AC-13**, **AC-15**.
- Views in the database: the grants, the policy, a second user and another org read nothing, a foreign `user_id` is refused, verifies **AC-16**.
- Views over HTTP: create, list, rename, update, delete; a taken name ignoring case; the 21st view; two saves at once at 19; another person's id is `404`; `text` in `params` is `422`; a damaged stored part is dropped, verifies **AC-17**, **AC-18**.
- Views on the page: save, change everything, apply, compare URL, pick and rows; the client that is gone, verifies **AC-19**.
- Selection: the rules, and no checkbox without an action, verifies **AC-20**.
- Speed: the seeded run of AC-21 with its plans, verifies **AC-21**.
- Roles: the role table on every route across two orgs and two warehouses; the fixed paths are not taken for an id; no write, verifies **AC-22**.
- Phone and axe, verifies **AC-23**. The browser walk, verifies **AC-24**. Exports, the changed criteria of spec 0016, knip, no new variable, action, event or queue, verifies **AC-25**.

## Build plan

Tracer Bullet: first one thin thread from the route to the page (the tabs and their order), then the database piece on its own because it is two key, then the filters and search, then saved views and the proofs.

Slices 1 and 2 are opened side by side, so the two key approval does not hold the thread. Slice 1 needs nothing from slice 2. The search part of slice 3 and all of slice 4 start from a `main` that holds slice 2.

**Slice 1, the thread (ordinary PR)**: the four tabs in their order, with counts.
1. `ORDER_TAB_STATUSES` and the order of each tab in `queue.ts`; `ORDER_TABS` with four values; `hold` in the item; the ascending cursor, satisfies **AC-1**, **AC-2**, **AC-4**.
2. `GET /api/v1/orders` with the four tabs and their order, and `GET /api/v1/orders/counts`, declared before the `:id` controllers, satisfies **AC-1**, **AC-2**, **AC-5**, **AC-22**.
3. The page: four tab links, the count after two of them, the columns per tab with the Hold cell, the empty states, the "View" on every toast, the edited tests of spec 0016, satisfies **AC-3**, **AC-5**, **AC-23**, **AC-25**.

Owns (new): `packages/domain/src/orders/queue.ts` and its test; `packages/shared/src/order-queue.ts` (the counts answer first); `apps/api/src/orders/order-list-query.ts`, `orders-queue.e2e.test.ts`; `apps/web/lib/order-queue.ts`, `order-queue.test.ts`. Edits: `packages/domain/src/orders/index.ts`, `packages/domain/src/browser.ts`; `packages/shared/src/orders.ts` (`ORDER_TABS`, `hold`), `packages/shared/src/index.ts` (one export); `apps/api/src/common/cursor.ts` and its test; `apps/api/src/orders/orders.controller.ts`, `orders.service.ts`, `orders.e2e.test.ts`; `apps/web/app/(app)/orders/page.tsx`; `apps/web/components/app/orders-panel.tsx`, `orders-table.tsx`, `tab-links.tsx`; `apps/web/lib/orders.ts`, `orders.test.ts`; `apps/web/e2e/manual-order.spec.ts`, `order-drawer.spec.ts`.

**Slice 2, the database (two key PR, one migration slot)**:
4. The migration: `saved_views` with its policy, grants and trigger, and the five indexes, behind the lock header of migration 0013; the schema files; the grants table, the delete test and the class of the table in the two catalog tests; the isolation test per user, satisfies **AC-16**, **AC-21**.
5. `encryptShipTo` writes the company's words; `customerSearchKeys` with the search test table, satisfies **AC-11**, **AC-14**.

Owns (new): `packages/db/migrations/0014_orders_queue.sql` with its snapshot (the number follows the slot); `packages/db/src/schema/views.ts`. Edits: `packages/db/migrations/meta/_journal.json`; `packages/db/src/schema/index.ts`, `schema/orders.ts`; `packages/db/src/ship-to.ts`, `packages/db/src/index.ts` (one export); `packages/db/src/protection.test.ts`, `rls.test.ts`, `schema.test.ts`. It does not touch `packages/db/src/testing.ts`, `packages/db/src/orders/` or the policy table.

**Slice 3, filters and search (ordinary PR)**:
6. The four list parameters with the range function and its fixed clock tests; `GET /api/v1/orders/stores`; the plain client predicate, satisfies **AC-6**, **AC-7**, **AC-8**, **AC-21**.
7. `queueStateOf` and `queueHref`; the filter row with Store, time range, Status and Product; the tab links keep the filters; the dropped filter on a changed pick, satisfies **AC-3**, **AC-9**, **AC-10**.
8. `orderNumberCandidates`; `POST /api/v1/orders/search`; the masked role rule; the log test, satisfies **AC-11**, **AC-12**, **AC-13**.
9. The Search field, its hint, its memory, its empty state and "Search all orders", satisfies **AC-13**, **AC-15**.

Owns (new): `apps/web/components/app/orders-filters.tsx`. Edits: `packages/domain/src/orders/queue.ts`; `packages/shared/src/order-queue.ts`; `apps/api/src/orders/orders.controller.ts`, `orders.service.ts`, `order-list-query.ts`, `orders-queue.e2e.test.ts`; `apps/web/app/(app)/orders/page.tsx`; `apps/web/components/app/orders-panel.tsx`; `apps/web/lib/order-queue.ts`, `order-queue.test.ts`; `apps/web/lib/orders.ts` (the list URL and key).

**Slice 4, saved views and the proofs (ordinary PR)**:
10. The four view routes with the name, limit and ownership rules, and two lines in `orders.module.ts`, satisfies **AC-17**, **AC-18**, **AC-22**.
11. The Views button: apply, save, rename, update, delete, the current view's name, the client that is gone, satisfies **AC-19**.
12. The selection rules and `bulkActionsFor`, wired into `OrdersPanel`, satisfies **AC-20**.
13. The speed test at pilot size, with a search for a common and a rare name word (a plan does not show what happens inside `app.orders_by_name_words`, so its time is the proof), satisfies **AC-21**.
14. The role table test on every route, the browser test with axe and the phone widths, and a last check: knip clean, the policy snapshot unchanged, no new variable, audit action, event or queue, satisfies **AC-22**, **AC-23**, **AC-24**, **AC-25**.

Owns (new): `apps/api/src/orders/order-views.controller.ts`, `order-views.service.ts`, `order-views.e2e.test.ts`, `orders-queue.perf.test.ts`; `apps/web/components/app/order-views-menu.tsx`; `apps/web/e2e/orders-queue.spec.ts`. Edits: `apps/api/src/orders/orders.module.ts`; `packages/shared/src/order-queue.ts`; `apps/web/components/app/orders-panel.tsx`, `orders-filters.tsx`; `apps/web/lib/order-queue.ts`, `order-queue.test.ts`.

**Files shared with other wave 3 specs** (for the moderator):

| File | This spec | The other |
| --- | --- | --- |
| `packages/shared/src/orders.ts` | `ORDER_TABS`, `hold` in the item (slice 1) | 0019 adds two schemas at the end |
| `apps/api/src/orders/orders.module.ts` | two lines (slice 4) | 0019 adds two lines |
| `apps/web/lib/orders.ts`, `orders.test.ts` | tab, list URL, list key, "View" on every toast | 0019 changes one text; 0021 wants the toast to follow the stock answer |
| `orders/page.tsx`, `orders-panel.tsx` | rebuilt here | 0019 passes one prop; the later one rebases |
| `apps/web/e2e/manual-order.spec.ts` | how it finds its order | 0019 changes one line |
| `packages/db/migrations/meta/`, `schema/index.ts`, `rls.test.ts`, `schema.test.ts` | slice 2 | 0021's migration and tables |
| `packages/db/src/schema/orders.ts` | four index lines on `orders`, one on `order_lines` | 0021, if it adds an index or a column there |

This migration is 0014 and creates `order_lines_sku_idx`, which spec 0021 (0016) uses too. Only if slice 1 of spec 0021 is ready first do they swap: it then takes 0014 and creates the index in the same shape, and this one is made again as 0015 without it.

## Migration plan

**Strategy**: no data migration. One forward only migration that only adds (a table and indexes) and rebuilds one index; the code is extended in place.
**Phases**:
1. Slice 1 deploys with no database change. An older web keeps working against the newer API: the routes it knows keep their names, and Ready to ship simply comes back oldest first.
2. Slice 2 runs the migration before the new version starts (the pre deploy step, after its backup). It rewrites no stored order. From here on a saved address also stores its company words.
3. Slices 3 and 4 deploy with no database change.

**Rollback**: any slice's code can be reverted by itself. The migration is undone by a later migration that drops `saved_views` and the new indexes and builds `orders_org_status_placed_idx` as it was; company words already stored are harmless to older code.
**Risks**: the migration waits up to 10 seconds for the lock on `orders` and then gives up with nothing applied, so the old version keeps serving and the deploy is run again. A web newer than its API shows the error state on On hold and Shipped until the API follows; both ship in one deploy on staging.

## Consequences

**Positive**:
- The queue works oldest first, which is how a warehouse ships, with no control to get wrong.
- One list route, one item shape and one page: wave 2's work is extended, not replaced.
- Customer details stay encrypted and are still findable, and the words people type leave no trace outside the request.
- A saved view is a URL and a client pick, so "reloads exactly" is a comparison of two strings, easy to test.
- The indexes that spec 0016 left open are in, and the speed is proven at a stated size before real volume arrives.
- Features 18, 20, 23, 25 and Phase 2 each have one named place to add to.

**Negative / tradeoffs**:
- Search matches whole words and whole values only. "smi" does not find Smith, a phone number needs its area code as stored, and a misspelling finds nothing. The empty state says so.
- The street, the state and note text can't be searched at all.
- Shipped stays empty until Phase 2 and On hold until feature 20 (the owner's choice); no order can be put there through the app yet, so their content is proven by a test that sets statuses directly.
- Week, Month and Quarter are calendar periods, so the list is short on a Monday and on the first of a month. The control's labels do not say "this".
- A day starts on the warehouse's clock. A person in another time zone sees the warehouse's "Today", not their own.
- A new order no longer shows on top of Ready to ship; the toast's "View" is the way to it.
- Orders saved before slice 2 are not found by their company until their address is saved again. Today these are only made up orders.
- Finance can't search by customer at all, also not by ZIP or city.
- Three more indexes on `orders` and one on `order_lines` make every order write a little slower. Fine at hundreds to low thousands of orders a day.
- The index builds hold order writes for a moment while the migration runs. Fine at today's size; at pilot size a later index change needs its own plan.
- `pns_app` may now delete rows of a second table (after expired request keys). It is bound to the caller's own views by the policy.
- Counts follow the client pick only, so with a filter active the number on a tab can be larger than the rows under it.
- A copied link carries the filters but not the client pick, so two people can see different rows behind the same link. A saved view carries the pick.
- The speed test seeds 200,000 orders and adds time to the test run.
- No service filter and no column chooser, although the scope row and the blueprint name them.

**Neutral**:
- `AGENTS.md` and `design.md` say lists are newest first with no sort control; the two work tabs are now the exception.
- `TabLinks` items may carry a node after the label.
- The search route is a `POST` that reads, like the invite preview.
- Spec 0002's AC-12 gains the company.

## Follow-up

- [ ] Scope row 17: link this spec, add the mark "two key (slice 2)", write the four slices as its tasks, and note that the service filter and the fifth column wait for Phase 2. The main session edits the row.
- [ ] ADR 0006 "Owed": add the slice 2 PR to Alif's list when it merges.
- [x] Moderator (`docs/reviews/2026-12-27-wave-3-plan.md`): check the file lists above against specs 0019 and 0021, and rule which of the three migrations of wave 3 takes which slot. This one stands alone and is small.
- [ ] Phase 2 label spec: fill Shipped, add its column (label, dispatch stage) and a way to tell Shipped from Delivered there, add the fifth column, the service filter, and remove the second sentence of the Shipped empty state.
- [ ] Feature 20: add hold and cancel to `bulkActionsFor`; decide whether On hold is ordered by the hold time.
- [ ] Feature 23: after its first backfill, look at number search with channel numbers, and at a filter on the store's own service text if staff ask for it.
- [ ] The job that works out every search key again (foreseen by spec 0002 for a changed index key) also gives old orders their company words. Needed before real customer data.
- [ ] Before the pilot: time the same calls on staging with pilot like data and write the numbers into the verify ledger. If an index has to be added to a large `orders` table later, plan it outside a transaction.
- [ ] If people misread Week, Month and Quarter: change the labels of `TimeRange` to "This week" and so on (a shared component of spec 0008).
- [ ] Left out on purpose, to be asked for if wanted: shared views, a filter by waiting reason or by note type, a sort switch, a column chooser, an export of the selected orders.
- [ ] `/sync`: `AGENTS.md` (the order of the two work tabs, `order-queue.ts`, `saved_views`, the search keys, fixed paths before `:id`), `design.md` (the same exception, the count on a tab), `ARCHITECTURE.md` section 7 (`saved_views`), spec 0002 (AC-12 with the company), spec 0008's Follow-up line about "Today" and saved filters, and spec 0016's Follow-up lines for feature 17.
