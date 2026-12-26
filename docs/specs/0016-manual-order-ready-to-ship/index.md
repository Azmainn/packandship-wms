# 0016. Manual order to Ready to ship

**Date**: 2026-12-25
**Status**: In Progress

## Summary

This spec gives people the first way to put an order into the system by hand, and the first real Orders page to see it on. A person picks a client, types the ship to address, adds products and saves; the order goes through the one import step of spec 0013, so it is checked and counted exactly like every later source. An order that can ship shows under Ready to ship. An order that cannot ship yet (an incomplete address, a product that is not in the catalog, a stock check that has not answered) is still kept, and shows under All orders with its reason. For building, it means one new API module with two routes, a real `/orders` page with two tabs and a form, and a check of the two data keys when the app starts. No table changes.

**Owner basis (Ayaz, 25 Dec 2026)**: an order may be saved with an incomplete address and with products that are not in the catalog; the form warns first and a second button saves anyway (Q1, answer C, against the recommendation to hold such orders back). Admins, supervisors and client admins may create orders (Q2, answer A, the table of spec 0005 as it is). Completing an incomplete order moves to the start of wave 3 as a small feature of its own, right after this spec and spec 0018. No recommended call was overruled. Settled earlier and built on here: manual and CSV orders always count as paid; stock control is the default; the same status names for everyone; the Orders layout is "Calm"; one main button per screen; on phones the second part of a cell sits under the first; the form rules of the reviews of 25 Dec 2026. The full list is in [rationale.md](rationale.md), "Decision log".

Scope row: feature 16 in `docs/scope/oms-core.md` (first slice of GitHub issue #14, and the thin list of issue #11). Build approach: Tracer Bullet. Tier: GA. Two key: slice 1 touches `apps/api/src/infra.module.ts`, `apps/api/src/deploy/`, `packages/db/`, `.github/` and `deploy/`, so its PR waits for Ayaz and Alif. Slices 2 and 3 follow the path rule of ADR 0006 item 8, checked per PR (owner, 25 Dec 2026); as planned they touch no two key path. The feature adds no migration, so it takes no migration slot. Plan check: `docs/reviews/2026-12-25-wave-2-plan.md`.

The build can start now. Before its first PR it needs on `main`: spec 0013 (merged), spec 0014 (merged as PR 119: the product list is the picker), and slice 1 of spec 0015 (every client has its manual store, and the client edit with the shipping only switch).

## Requirements

**User stories**:
- As a supervisor, I want to enter an order a client sent me by mail or phone, so that it is picked and shipped like any other order.
- As a client admin, I want to enter an order for my own brand, so that I do not have to ask the warehouse to type it.
- As anyone who enters orders, I want to save an order I cannot finish yet and be told plainly that it will wait, so that I do not lose what I typed.
- As warehouse staff, I want Ready to ship to hold only orders that can ship, so that I never pick one with a bad address or an unknown product.
- As a finance user, I want to see orders without full customer details, so that I only see what my job needs.
- As the builders of features 17, 19 and 22, I want one orders module, one list answer and one page to add to, so that nothing is built twice.
- As the owner, I want a wrong data key to stop a deploy and not a later save, so that no order is ever lost to a typing slip.

**Acceptance criteria**:

Data keys

- **AC-1**: The API reads `DATA_ENCRYPTION_KEYS` and `DATA_INDEX_KEY` when it starts, in every environment (development, test, staging, production). `validateApiEnv` refuses to boot when either is missing or has the wrong shape. The shape is checked by building the real key set with `createDataProtection` (`@pns/db`): each entry of the key ring is `kid:base64key`, every key is exactly 32 bytes in standard padded base64, no key id is listed twice. One new rule is added inside `createDataProtection`: the index key must differ from every encryption key. The error names the variable and the rule, never a value or a part of one. There is no built in key for development.
- **AC-2**: The same check runs in the pre deploy step (`predeployEnvSchema`) before the backup and before any migration, and in the free staging start (`free-start.ts`). So a wrong key stops the deploy and the version before it keeps serving. The API builds one `DataProtection` at start and provides it as `DATA_PROTECTION` from `InfraModule`; no other code reads the two variables. Every place that starts the API gets both keys: `apps/api/vitest.config.mts`, `apps/web/e2e/global-setup.ts`, the image job in `.github/workflows/ci.yml`, `deploy/free/ci-check.sh` (every case passes the keys, its last case too, and one new case proves that an image with a missing key stops before any migration), `turbo.json` where it lists the API's variables, and `.env.example` (how to make them). CI makes its keys while it runs (`openssl rand -base64 32`); no key is committed. The comment in `packages/shared/src/env.ts` that says nothing reads the keys is corrected.

Creating an order

- **AC-3**: A caller holding `orders.create` sends `POST /api/v1/orders` with the header `idempotency-key` and gets `201` with `{ order, created: true }`. The order is created only through `importOrder` (spec 0013), in one `withScope` transaction, with: the client's manual store (found by `stores.channel = 'manual'` for the body's `clientId`), source `manual`, `sourceId` from `manualSourceId(key)`, `placedAt` the API server's clock, country `US`, and no `number`, `tags`, `servicePromise` or payment fields. The route writes nothing itself: the order, its lines, the events, the `order.imported` audit row and the `order.imported` outbox event all come from `importOrder`. For an active, shipping only client and a complete order the answer's status is `READY_TO_SHIP`.
- **AC-4**: The body is strict (a key it does not name answers `422`) and follows the "Never savable" rules in Feature design: `clientId` is required; `lines` holds 1 to 500 lines; each line is either `{ skuId, quantity }` or `{ description, quantity }`, never both and never neither; `quantity` is a whole number from 1 to 100,000; a `description` is one line of visible text, 1 to 200 characters after trimming; the same `skuId` may not appear on two lines; every `shipTo` field is optional text of at most 1,000 characters; `shipTo` has no `country` key. A `skuId` that is not a product of that client answers `422` at `lines.N.skuId`. A broken rule answers `422 VALIDATION_FAILED` naming the field path, writes nothing and uses no order number. A value is never echoed in an error.
- **AC-5**: An order is incomplete when its address has a problem (`checkAddress(normalizeShipTo(...))` with country `US` returns any code) or when a line has no active product (a `description` line, or a product whose status is not `active`). Without `allowIncomplete: true` an incomplete order answers `422 ORDER_INCOMPLETE` with `details = { addressProblems, unmatchedLines }` (the address codes of spec 0013, and the positions of the lines), and nothing is stored: no order, no number, no key. With `allowIncomplete: true` it is saved and waits in `NEW` with `address_incomplete`, `sku_unmapped` or both among its blockers. A complete order behaves the same with or without the flag. An order with an empty address and one description line is savable.
- **AC-6**: A description line is stored as `order_lines.title` = the text as typed (trimmed), `sku_id` null, `external_sku` null, with its quantity. A catalog line is stored with `sku_id` and `title` = the product's name at that moment. Lines keep the order of the body as `line_no`. Catalog and description lines may be mixed in one order.
- **AC-7**: A `clientId` outside the caller's scope, of another org, or that does not exist answers `404 { code: "NOT_FOUND", message: "Client not found" }`. An archived client answers `409 CLIENT_ARCHIVED`, also when it was archived while the request ran (the refusal of `importOrder`). An order for an `onboarding` or `paused` client is accepted and waits in `NEW` with `client_inactive`. An order for a stock control client is accepted and waits in `NEW` with `stock_pending` until feature 18 (stock reservations) answers. Neither of these two needs `allowIncomplete`.
- **AC-8**: The header `idempotency-key` is required and must be a UUID; missing or malformed answers `422 VALIDATION_FAILED` at `idempotency-key`. The header is read by one helper, `apps/api/src/common/idempotency-key.ts`, which slice 1 adds and specs 0017 and 0018 reuse. A well formed request whose key already made an order on that client's manual store answers `200` with `{ order, created: false }` (the stored order, unchanged) and writes nothing, whatever the body now says and before the checks of AC-5 and AC-7, also when the client was archived since. A `422` stores no key, so the same key may be sent again with a corrected body. A test sends the same request 5 times in a row and 5 times at once and finds one order, one order number, one `import` event and one outbox row.
- **AC-9**: `POST /api/v1/orders` carries `@Can("orders.create")` and `GET /api/v1/orders` carries `@Can("orders.read")`. The permission table is not changed: `orders.create` stays with `admin`, `supervisor` and `client_admin`. `finance`, `operator` and `client_viewer` get `403 FORBIDDEN` on the `POST`, with the usual `authz.denied` audit row and nothing else written. No controller, service or page checks a role name.

The list

- **AC-10**: `GET /api/v1/orders` lists the orders in the caller's scope with the keyset cursor of `common/cursor.ts` over `(placed_at, id)`, newest first, `limit` 1 to 100 (default 50). `tab` is `ready` (the default: status `READY_TO_SHIP` only) or `all` (every status); any other value answers `422`. `clientId` narrows the list to one client; a client outside the scope gives an empty list, not an error. An admin and a finance user get every client of their org; a supervisor and an operator the clients of their warehouses; a client admin and a client viewer exactly their granted clients. Orders of archived clients stay in the list.
- **AC-11**: Every item has the shape `orderListItemSchema` in Feature design and nothing else: id, number, status, blockers, placed time, client, store, the three ship to fields, the line and unit counts, the first line with its product, and the order's weight. The weight is worked out on read (the sum of quantity times product weight) and is null when any line has no product or its product has no weight. No field carries money. The same shape is the `order` of the `POST` answer.
- **AC-12**: The list sends three customer details only: `shipTo.name` (the person's name, or the company when there is no name), `city` and `region`. They are decrypted with `decryptShipTo` and the `DATA_PROTECTION` of AC-2. For a caller whose `visibilityFor(role).customer` is `masked` (finance) the address goes through `maskShipTo` first, so the name is `"J. D***"` and a company is never shown. The other five roles get the three fields in full, for the orders in their scope only. No customer detail reaches a log line, an error, an audit row or an event.

The Orders page

- **AC-13**: `/orders` is a real page in place of the placeholder, shown to every role holding `orders.read`. It has two page level tabs, "Ready to ship" (the default, no parameter) and "All orders" (`?tab=all`), and one `DataTable` with the columns Order (number, age, units), Item (photo, name, quantity when above 1, weight, "+N more" for further lines), Ship to (name, then city and state) and Store (the client's name, then the store's name; the client's name is left out when the caller has exactly one client). "All orders" adds a Status column. Newest first, paged with `usePagedList`, with loading, empty and error states. The sidebar's client pick, when there is one, is sent as `clientId`. On a phone the second part of a cell sits under the first. The page has no row selection, bulk bar, search, tab counts, sort or filter of its own, and a row is not a link: those belong to features 17 and 19.
- **AC-14**: An order that is not Ready is always findable. On "All orders" the Status cell shows the status pill and, when the order has blockers, the label of the first blocker in grey with "+N" for the others (labels from `READINESS_BLOCKER_LABELS`, the full list in the cell's title). A description line shows its text, the neutral photo tile and a "Not in catalog" tag, with no weight. An order with no ship to detail shows "No address" in grey. The empty state of "Ready to ship" says "No orders are ready to ship" and that waiting orders are under All orders, with a link to that tab.

The form

- **AC-15**: The page's one main action, "New order", shows only to a caller holding `orders.create` and opens a form in a dialog with: Client (the sidebar's pick, or a searchable choice from `GET /api/v1/me/context`; fixed when the caller has one client), the ship to fields (Name, Company, Address line 1, Address line 2, City, State as a list of the 62 codes of spec 0013, ZIP, Phone, Email), and the lines. There is no country field, note field, service field or tag field. Phone and email are never required.
- **AC-16**: A line is added through a product picker that searches `GET /api/v1/skus?clientId=&q=` for the chosen client and shows each product's photo, name and SKU code. When the typed text is not empty, the last choice is `Use "<text>" as a description`, which makes a description line marked "Not in catalog", with the hint "Describe the product. No customer details." Each line has a quantity (default 1) and can be removed. A product already on the order is not offered again. Lines can be added only after a client is chosen, and the Client field is fixed while a line holds a catalog product (a hint says to remove those lines first).
- **AC-17**: "Create order" is the form's one main button and never saves an incomplete order. When the only problems are the ones of AC-5, the form shows each at its field (an address problem in the words of `ADDRESS_PROBLEM_LABELS`), shows one summary (`This order can't ship yet:` and the blocker labels, then the text of "Warning text" in Feature design), and shows a second, plain button "Save anyway" beside it. "Save anyway" sends the same body with `allowIncomplete: true`. It is hidden again as soon as the form is complete. A `422 ORDER_INCOMPLETE` from the server (a product that stopped being active) leads to the same state. A "Never savable" problem shows at its field and offers no "Save anyway".
- **AC-18**: After a save the dialog closes, the lists refresh and one toast says what happened, built from the answer: `Order PS-000123 is ready to ship.` for `READY_TO_SHIP`; `Order PS-000123 saved as incomplete. It waits in New: <labels>.` when the blockers hold `address_incomplete` or `sku_unmapped`; `Order PS-000123 saved. It waits in New: <labels>.` for any other blockers; `This order was already saved as PS-000123.` for `created: false`. Every toast but the first has a "View" action that opens "All orders"; where "View" leads comes from one function in `apps/web/lib/orders.ts`. The page does not change by itself.
- **AC-19**: The form follows the form rules of 25 Dec 2026. One idempotency key is made when the dialog opens and is sent with every save of that opening. While a save runs, every field and button is inert and focus waits on the button. A save with no clear answer (no answer in 30 seconds, a lost connection, an unreadable answer, a 5xx) shows "The order may not be saved." and leaves one action, "Check again", which sends the same body and the same key; nothing is sent again by itself, and the fields stay locked. A refusal that arrives after the person closed the dialog or left the page shows a toast ("Order not saved." with the reason, or "The order may not be saved."), and the address in the browser changes only while the form is there.
- **AC-20**: A refused save shows under the field it names: `422 VALIDATION_FAILED` by its issue paths (`lines.2.quantity` under that line's quantity, `shipTo.postalCode` under ZIP), `404` and `409 CLIENT_ARCHIVED` under Client, `403` and anything else on the form. Focus moves to the first field with an error after it is drawn. A session that ended keeps the form and what was typed.

Proof

- **AC-21**: An API test of isolation and roles runs inside `pnpm run ci`. With two orgs, and two clients in org A on two warehouses, it calls both endpoints as each of the six org A roles and checks every line of the role table in Feature design: who lists what, who gets `404` for which client, who may create, that finance gets masked names and no company, that a forged body key (`orgId`, `storeId`, `status`, `number`, `country`) is refused, that a signed out caller gets `401`, and that a refusal writes no order, no number and no event.
- **AC-22**: A browser test runs inside `pnpm e2e`. It makes its own clients through the API and leaves the seeded ones as they are (`global-setup.ts` gains only the two keys): client A is created, activated and set to shipping only before its first order, with its own invited client admin; client B is created and activated and keeps stock control. The admin creates a complete order for A and sees it on "Ready to ship". A second order with no ZIP and one description line shows the warning, is saved with "Save anyway", and shows on "All orders" as New with "Address incomplete +1" and not on "Ready to ship". An order for B shows on "All orders" with "Waiting for stock check". The operator sees the orders and no "New order". The client admin of A sees only A's orders and can create one. Finance sees a masked name. The page and the open form pass the axe check in both themes at two widths.
- **AC-23**: The pieces other features build on are in place and nothing else changed. `packages/shared/src/orders.ts` holds `manualOrderInputSchema`, `orderListItemSchema`, `orderListSchema` and `orderCreateResultSchema`. `@pns/domain/browser` also exports `normalizeShipTo`, `checkAddress`, the list of region codes with their names, and `ADDRESS_PROBLEM_LABELS`. This feature owns that label map: it lives in `packages/domain/src/orders/address.ts` with exactly the texts of "Address problem labels" in Feature design, a unit test proves it has exactly the keys of `ADDRESS_PROBLEMS`, and spec 0018 reuses it and writes no second one. `apps/web/lib/orders.ts` exports for spec 0018 the list's query keys, the texts "Not in catalog" and "No address", and the "View" target. `apps/api/src/orders/` is a Nest module that spec 0018 adds to (see "Where spec 0018 plugs in"). The feature adds no migration, no audit action, no event type, no queue and no row of the permission table; `pnpm knip` is clean.

## Decision

**Chosen option**: Option 2: one create route on top of `importOrder` that warns before it saves an incomplete order, and a thin two tab list on the real Orders page.

A manual order is a normal order from its first second: created by the shared import step, kept even when it cannot ship yet, and shown where its status says it belongs, so nothing in this feature is thrown away when the queue, the drawer and the CSV import arrive. (basis: spec 0013 AC-13 and AC-14; ADR 0006, build order; the owner's answers of 25 Dec 2026)

**Implementation skills**: `nestjs` · `nestjs-feature` · `nestjs-testing` · `supabase-postgres-best-practices` · `shadcn` · `tanstack-query` · `tanstack-table` (it teaches v8; copy `apps/web/components/app/data-table.tsx`) · `playwright-cli` (all in `.agents/skills/`)

## Rationale

Reasoning, options and the decision log: see [rationale.md](rationale.md).

## Feature design

### Where things live

| What | Where (suggested; follow what is in place) |
| --- | --- |
| Body, list item, list and create answer schemas | `packages/shared/src/orders.ts` (it already holds `importOrderInputSchema`; the web imports this one file) |
| `normalizeShipTo`, `checkAddress`, region codes with names, `ADDRESS_PROBLEM_LABELS` (new, owned here) | `packages/domain/src/orders/address.ts`, exported from `index.ts` and `browser.ts` |
| The `idempotency-key` header helper (owned here, reused by specs 0017 and 0018) | `apps/api/src/common/idempotency-key.ts` |
| The rule "index key differs from every encryption key" | `packages/db/src/protection.ts` (`createDataProtection`) |
| Key check at start | `apps/api/src/config/env.ts`, `apps/api/src/deploy/predeploy.ts`, `apps/api/src/deploy/free-start.ts` |
| `DATA_PROTECTION` | `apps/api/src/infra.module.ts`, exported like `DATABASE` |
| API | `apps/api/src/orders/` (`orders.module.ts`, `orders.controller.ts`, `orders.service.ts`, `orders.e2e.test.ts`), on the pattern of `apps/api/src/skus/`; registered in `app.module.ts` |
| Page | `apps/web/app/(app)/orders/page.tsx` (`requireNav("orders")`, `AppPage`) |
| Screen parts | `apps/web/components/app/orders-panel.tsx`, `orders-table.tsx`, `order-form-dialog.tsx` |
| Pure parts of the screen (URL params, the list's query keys, the form's values, errors, the toast and warning texts, the texts "Not in catalog" and "No address", the "View" target, the age text) | `apps/web/lib/orders.ts` with `orders.test.ts` |
| Browser test | `apps/web/e2e/manual-order.spec.ts` |

### Data model sketch

No table, column, index, grant or policy changes. What this feature uses:

| Table | Written by | What |
| --- | --- | --- |
| `orders` | `importOrder` only | one row per manual order: `source = 'manual'`, `source_id = 'manual:<key>'`, `number` from `nextOrderNumber()` (`PS-000123`), `store_id` the client's manual store, `placed_at`, the encrypted ship to columns and their search hashes, `ship_to_country = 'US'`, `address_problems`, `readiness_blockers`, `status` |
| `order_lines` | `importOrder` only | one row per line: `line_no`, `title`, `quantity`, `sku_id` (null for a description line), `external_sku` null, `source_line_id` null |
| `order_events` | `importOrder` only | the `import` event, and a `recheck` event when the order is Ready at once |
| `audit_log`, `outbox` | `importOrder` only | `order.imported` in each |
| `org_counters` | `importOrder` only | the next order number |
| `skus`, `stores`, `clients` | read only | the product's name, status, code, photo and weight; the manual store; the client's status, code and name |

Relationships used: client 1 to 1 manual store; store 1 to N orders; order 1 to N lines; line N to 0 or 1 product. One order per `(store_id, source_id)`, which is what makes the key work.

### State transitions

None of its own. `importOrder` creates the order as `NEW` and, when no gate fails, moves it to `READY_TO_SHIP` in the same transaction (spec 0013 AC-15). What a manual order can be right after saving:

| The order | Status | Blockers |
| --- | --- | --- |
| complete, client active and shipping only | `READY_TO_SHIP` | none |
| complete, client active with stock control | `NEW` | `stock_pending` (until feature 18 answers) |
| complete, client onboarding or paused | `NEW` | `client_inactive`, and `stock_pending` under stock control |
| incomplete, saved with `allowIncomplete` | `NEW` | `address_incomplete`, `sku_unmapped` or both, plus the two above when they apply |

A manual order never gets `unpaid` (spec 0013 AC-3).

### Never savable, and savable with a warning

| Never savable (`422 VALIDATION_FAILED`, error at the field) | Savable with a warning (`422 ORDER_INCOMPLETE` unless `allowIncomplete`) |
| --- | --- |
| no client | no name and no company (`name_missing`) |
| no line, or more than 500 | no address line 1, city, state or ZIP (`address1_missing`, `city_missing`, `region_missing`, `postal_code_missing`) |
| a line with neither a product nor a description, or with both | a ZIP that is not 5 digits or ZIP+4 (`postal_code_invalid`) |
| a description that is empty after trimming, over 200 characters, or not one line of visible text | a description line (no product) |
| a quantity that is not a whole number from 1 to 100,000 | a product that is no longer `active` (only the server sees this) |
| the same product on two lines | |
| a product that is not this client's | |
| an address field over 1,000 characters or holding U+0000 | |
| a key in the body that the schema does not name (`country`, `storeId`, `number`, ...) | |

`region_invalid` and `country_not_us` cannot come from this form: State is a list, and the server sets the country. The server still handles them as address problems if a caller sends a state that is not in the list. The description follows the one line text rule and the limit of a product name (`SKU_NAME_MAX`, `packages/domain/src/skus/product.ts`).

### Address problem labels

`ADDRESS_PROBLEM_LABELS`, one text per code of `ADDRESS_PROBLEMS` (spec 0013). The form shows them at the fields; spec 0018's drawer lists them.

| Code | Text |
| --- | --- |
| `name_missing` | Name or company is missing |
| `address1_missing` | Street address is missing |
| `city_missing` | City is missing |
| `region_missing` | State is missing |
| `region_invalid` | State is not a US state code |
| `postal_code_missing` | ZIP code is missing |
| `postal_code_invalid` | ZIP code is not valid |
| `country_not_us` | Country is not the United States |
| `not_checked` | Address was never checked |

### API surface

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/orders` | POST | header `idempotency-key` (UUID, req); body `clientId` (UUID, req), `shipTo` (object, req, may be empty: `name`, `company`, `address1`, `address2`, `city`, `region`, `postalCode`, `email`, `phone`, each optional text), `lines` (req, 1 to 500 of `{ skuId, quantity }` or `{ description, quantity }`), `allowIncomplete` (boolean, default false) | `201 { order, created: true }`; `200 { order, created: false }` for a repeat | `@Can("orders.create")` | `401`; `403 FORBIDDEN`; `404 NOT_FOUND` (client); `409 CLIENT_ARCHIVED`; `422 VALIDATION_FAILED` (`details.issues[{ path, code }]`); `422 ORDER_INCOMPLETE` (`details.addressProblems`, `details.unmatchedLines`) |
| `/api/v1/orders` | GET | `tab` (`ready` default, or `all`), `clientId` (UUID, opt), `cursor` (opt), `limit` (1 to 100, default 50) | `200 { items: OrderListItem[], nextCursor }` | `@Can("orders.read")` | `401`; `422 VALIDATION_FAILED` (`tab`, `cursor`, `limit`, `clientId`) |

`OrderListItem` (`orderListItemSchema`, a plain `z.object`; a field it does not name never leaves):

| Field | Type | Note |
| --- | --- | --- |
| `id` | UUID | |
| `number` | text | `PS-000123` |
| `status` | one of `ORDER_STATUSES` | |
| `blockers` | list of `READINESS_BLOCKERS` | in the stored order |
| `placedAt` | ISO time with offset | |
| `client` | `{ id, code, name }` | |
| `store` | `{ id, name, channel }` | |
| `shipTo` | `{ name, city, region }`, each text or null | AC-12 |
| `lineCount` | whole number | the number of lines |
| `unitCount` | whole number | the sum of the quantities |
| `firstLine` | `{ title, quantity, sku }` | the line with `line_no` 1; `sku` is `{ id, sku, imageUrl, weightOz }` or null |
| `weightOz` | number or null | AC-11 |

Errors of `importOrder` as this route answers them: `ImportRefusedError` `CLIENT_ARCHIVED` and `STORE_NOT_ACTIVE` are `409` with that code, `STORE_NOT_FOUND` is the `404` of AC-7, `SOURCE_STORE_MISMATCH` cannot happen and is a `500`; `ImportInputError` is `422 VALIDATION_FAILED` with its field paths.

### Write steps of `POST /api/v1/orders` (the order matters)

All inside one `db.withScope(auth.scope, ...)` transaction:

1. Parse the header and the body (`manualOrderInputSchema`). Drop address fields that are empty after trimming.
2. Read the client's manual store with the client's status, code and name, by plain reads (a locking read returns no rows under a client list scope). No row: `404`.
3. Read the order with this store and `source_id = manualSourceId(key)`. Found: answer `200` with it and `created: false`. Nothing below runs.
4. The client is archived (status `archived` or `archived_at` set): `409 CLIENT_ARCHIVED`.
5. Read the products the body names for this client, naming the columns (`id`, `name`, `status`). One missing: `422` at `lines.N.skuId`.
6. Work out `addressProblems` and `unmatchedLines`. Either is not empty and `allowIncomplete` is not true: `422 ORDER_INCOMPLETE`.
7. Call `importOrder(tx, dp, { storeId, source: "manual", sourceId, placedAt: new Date(), shipTo: { ...fields, country: "US" }, lines })`, where a catalog line is `{ title: product name, quantity, skuId }` and a description line is `{ title: description, quantity }`.
8. Map its errors as above. Read the order back in the list shape, parse it with `orderCreateResultSchema` inside the transaction, and answer `201` (or `200` when `importOrder` reports `created: false`, which is the case of two equal requests at the same moment).

### Value sourcing

| Action | Value produced or shown | Source |
| --- | --- | --- |
| create | `org_id`, `client_id`, `warehouse_id` | the manual store's row and its client, inside `importOrder` (spec 0013), never the body |
| create | the store | `stores` where `client_id` = body `clientId` and `channel = 'manual'`, under the caller's scope |
| create | `source`, `source_id` | the constant `manual`; `manualSourceId(header idempotency-key)` (spec 0002) |
| create | `number` | `nextOrderNumber()` inside `importOrder` |
| create | `placed_at` | the API server's clock when the request is handled |
| create | `ship_to_country` | the constant `US` |
| create | the stored ship to fields | the body's `shipTo`, normalized by `importOrder` |
| create | a catalog line's `title` | `skus.name` read in step 5 |
| create | a description line's `title` | the body's `description`, trimmed |
| create | `line_no` | the position in the body's `lines`, from 1 |
| create | `addressProblems` | `checkAddress(normalizeShipTo({ ...shipTo, country: "US" }))` |
| create | `unmatchedLines` | positions of lines with a `description`, and of lines whose `skus.status` is not `active` |
| create | whether to save an incomplete order | the body's `allowIncomplete` |
| create | status and blockers of the answer | the order row after `importOrder` (`status`, `readiness_blockers`) |
| create | the actor on the event and the audit row | the transaction's `app.user_id` (spec 0013) |
| create | the idempotency key | the web makes one UUID when the dialog opens and sends it through `api()`'s `idempotencyKey`; the route reads it with `apps/api/src/common/idempotency-key.ts` |
| list | which orders | row level security of the caller's scope, `tab`, `clientId` |
| list | the order of rows and the cursor | `orders.placed_at` at full precision and `orders.id` |
| list | `client`, `store` | `clients` (`id`, `code`, `name`) and `stores` (`id`, `name`, `channel`) joined to the order |
| list | `shipTo.name`, `city`, `region` | `decryptShipTo` on the order's encrypted columns; name or else company; `maskShipTo` first when `visibilityFor(auth.role).customer` is `masked` |
| list | `lineCount`, `unitCount` | count and sum over `order_lines` of the order |
| list | `firstLine` | the line with `line_no = 1`, left joined to `skus` (`id`, `sku`, `image_url`, `weight_oz`) |
| list | `weightOz` | the sum of `order_lines.quantity` times `skus.weight_oz`; null when any line lacks a product or a weight |
| page | age text ("5 h", "1 day") | `placedAt` against the browser's clock, by a pure function in `lib/orders.ts` |
| page | status label and tone, blocker labels | `ORDER_STATUS_DISPLAY` (`lib/status.ts`) and `READINESS_BLOCKER_LABELS` (`@pns/domain/browser`) |
| page | the client filter | the sidebar's pick (`lib/context.ts`), sent as `clientId` |
| page | whether the client's name shows in the Store cell | the number of clients in `GET /api/v1/me/context` |
| page and form | who sees "New order" | `meCan(me, "orders.create")` |
| form | the client choices | `GET /api/v1/me/context` (not archived clients in scope) |
| form | the product choices | `GET /api/v1/skus?clientId=&q=` (spec 0014) |
| form | the State choices | the region codes and names exported from `@pns/domain/browser` |
| form | the warning's labels | `READINESS_BLOCKER_LABELS` for `address_incomplete` and `sku_unmapped` |
| toast | the order number and the reasons | `order.number`, `order.status`, `order.blockers`, `created` of the answer |
| toast | where "View" leads | one function in `apps/web/lib/orders.ts`: the "All orders" tab (spec 0018 changes that one function to the order's drawer) |
| form | the text of an address problem at its field | `ADDRESS_PROBLEM_LABELS` (`@pns/domain/browser`) by the codes of `checkAddress` or of `details.addressProblems` |

### Warning text

The summary of AC-17 ends with these sentences, kept as one named text in `apps/web/lib/orders.ts`:

> Fix it and choose Create order, or save it as it is. A saved order waits in New and can't ship. Once saved it can't be changed or cancelled yet.

The last sentence is true only until later features ship, and each of them edits this one text: the feature "Complete an incomplete order" (start of wave 3) changes it to "You can complete it later from the order. It can't be cancelled yet.", and feature 20 (cancel) removes what is left.

### Role table (what AC-21 checks)

| Role | `GET /api/v1/orders` | Customer details | `POST /api/v1/orders` |
| --- | --- | --- | --- |
| admin | every client of the org | full | yes, any client of the org |
| finance | every client of the org | masked | `403` |
| supervisor | the clients of its warehouses | full | yes, for those clients; any other client `404` |
| operator | the clients of its warehouses | full | `403` |
| client admin | its granted clients | full | yes, for those clients; any other client `404` |
| client viewer | its granted clients | full | `403` |

### Where spec 0018 plugs in

Spec 0018 (order drawer and notes, feature 19) is built in the same wave. The contract between the two, as ruled in the wave 2 plan check:

- This spec owns `apps/api/src/orders/` as a module with its four files, `GET /api/v1/orders` and `POST /api/v1/orders`, `orderListItemSchema`, the `/orders` page with its table and form, `DATA_PROTECTION` with the key check, `ADDRESS_PROBLEM_LABELS`, and `apps/api/src/common/idempotency-key.ts`.
- Order of work: slice 1 here is its own PR and merges first. Slice 1 of spec 0018 starts from a `main` that holds it. The web work of spec 0018 (its slices 2 and 3) starts from a `main` that holds all of this spec.
- API: spec 0018 adds `order-detail.controller.ts`, `order-detail.service.ts` and `order-detail.e2e.test.ts` in `apps/api/src/orders/` for the detail, notes and history routes (everything under `/api/v1/orders/:id`), and two lines in `orders.module.ts`. It injects `DATABASE` and `DATA_PROTECTION` and reads its header with the helper above. Every route of the wave answers a missing record with the code `NOT_FOUND`.
- List item: spec 0018 owns one field, `latestNote`, which it adds to `orderListItemSchema` with one read in the list query of `orders.service.ts`. The field is always present and may be null. Because the list item is also the `order` of the `POST` answer, that answer gains it too: null on a new order, the real note on a repeat. What the two routes take and do stays as this spec says.
- Criteria of this spec that spec 0018 changes, and the tests it edits for them: AC-11 (the item gains `latestNote`; the shape test in `orders.e2e.test.ts`), AC-13 (the order number becomes the link that opens the drawer; `manual-order.spec.ts`), AC-18 (the "View" target; `apps/web/lib/orders.test.ts`).
- Page: spec 0018 passes `drawer` (from `useDrawerParam("order")`) to the `DataTable` in `orders-panel.tsx` and mounts its drawer there. This spec uses only the search param `tab`; `order` is free for the drawer. The Order cell in `orders-table.tsx` shows the latest note after the age and units.
- Toast: this spec ships "View" as "open All orders". Spec 0018 edits the one function that gives the target, so that it opens `?tab=all&order=<id>`. The Ready toast keeps no "View".
- What this spec exports for spec 0018, all from `apps/web/lib/orders.ts`: the list's query keys (so a new note can refresh the list), the texts "Not in catalog" and "No address", and the "View" target.
- Form: a note field on the New order form is not part of either spec (see Follow-up).

### Key invariants

- An order is created only by `importOrder`. This feature has no insert, update or delete of its own on any table.
- "Create order" never stores an incomplete order: the server refuses it without `allowIncomplete`, whatever the form did.
- A refusal stores nothing: no order, no order number, no key.
- One key, one order, per client's manual store. A repeat returns the first order and never a second one.
- The org, the store, the source, the number, the country and the time never come from the body.
- Ready to ship holds only orders with no blocker (spec 0013); this feature adds no second way onto that tab.
- The list sends three customer details and no more; finance always gets them masked; nothing customer related is logged.
- The two data keys are read once, at start, in one place.

### Security model

- Actions: `orders.create` (admin, supervisor, client admin) for the `POST`, `orders.read` (all six roles) for the `GET`. Deny by default through `@Can` and the policy guard; a refusal writes `authz.denied`.
- Scope: both routes run inside `withScope`, so row level security limits the store, the products and the orders to the caller's org and visible clients. A client the caller cannot see is "not found", never "forbidden".
- Customer details (personal data: name, address, phone, email): encrypted at rest by `encryptShipTo` with the order's id bound in, read back only through `decryptShipTo`, masked for finance by `maskShipTo` on the server. The request body is never logged (the existing rule), and `shipTo` is a name the redaction of `apps/api/src/observability/redact.ts` already censors. Errors carry field paths and codes only.
- A description line is free text typed by a person. It is shown as text, never as markup, and it is not customer data; the form's hint says to put no customer details in it.
- Audit: `order.imported` (details `source`) with the order as target and the actor from the session, written by `importOrder`. No new action.
- No rate limit of its own: both routes need a session. No public route is added.

### Configuration required

No new variable. Two existing ones are read for the first time:

- `DATA_ENCRYPTION_KEYS`: the key ring for customer details, `kid:base64key,kid:base64key`, 32 byte keys, the first one writes. Already in `render.yaml` and `render.free.yaml` (typed by hand).
- `DATA_INDEX_KEY`: one 32 byte base64 key for the search hashes. Already in both files (generated by Render).

Changing either after the first order is stored makes stored addresses unreadable or unsearchable. See "Owner steps on staging before this deploys". Once slice 1 is on `main`, every developer's own `.env` needs both keys too, the main checkout's included, or `pnpm dev` stops with a message that names the missing one.

### Owner steps on staging before this deploys

Staging is the free one (`pns-staging-free`). Steps 1 to 4 can be done today: nothing reads the keys yet, so setting them cannot hurt. They must be done before "Deploy latest commit" on the commit that holds slice 1. From that merge on, every deploy needs both keys, also one that is meant for another feature.

1. Render > `pns-staging-free` > **Environment**. Both `DATA_ENCRYPTION_KEYS` and `DATA_INDEX_KEY` are listed. A staging made before 25 Dec 2026 has neither: add both by hand.
2. Check the shape by eye. `DATA_ENCRYPTION_KEYS` is `k1:` followed by 44 characters that end in `=`. `DATA_INDEX_KEY` is 44 characters that end in `=`. Both use only letters, digits, `+` and `/` (no `-`, no `_`, no spaces). The two keys are different.
3. If one is missing or looks different, make a new one on your own computer with `openssl rand -base64 32` and paste it (after `k1:` for the key ring). This is safe now, because no address is stored yet. After the first order is saved, never change either value.
4. Copy both values to the password manager.
5. Deploy. If a key is wrong the new version does not start, Render keeps the old one running, and the log holds a line that names the variable, for example `DATA_INDEX_KEY must be 32 bytes, base64 encoded`. Fix that value and deploy again.
6. They are right when `<address>/api/health` shows the new commit, and an order you create shows its name and city in the list (the address was encrypted with one key and read back).
7. For the walk after slice 2, use two clients: one set to shipping only before its first order (its complete orders reach Ready to ship), and one with stock control (its orders wait in New with "Waiting for stock check").

On the paid staging later (`render.yaml`) the steps are the same, in the group that holds the API's variables.

### Critical test scenarios

- Happy path: a complete manual order for an active, shipping only client answers `201` and `READY_TO_SHIP`, with two events, one audit row, one outbox row and a `PS-` number, verifies **AC-3**.
- Keys: the API, the pre deploy step and the free start each refuse a missing key, a 31 byte key, an unpadded key, a repeated key id and an index key equal to an encryption key; the message holds no part of the value; the free staging check stops an image with a missing key before any migration, verifies **AC-1**, **AC-2**.
- Body rules: each "Never savable" row answers `422` at its path and leaves no order and no number; a forged `country`, `storeId` or `number` is refused, verifies **AC-4**, **AC-21**.
- Incomplete: without the flag `422 ORDER_INCOMPLETE` with the codes and positions, nothing stored; with the flag `201`, `NEW`, the right blockers; an empty address with one description line is saved; a complete order with the flag is Ready, verifies **AC-5**.
- Lines: a mixed order stores titles, `sku_id` and `line_no` as sent; a product of another client is a `422`, verifies **AC-6**, **AC-4**.
- Client rules: unknown, other org and out of scope clients are the same `404`; an archived client is `409`; an archive held open in a second transaction makes the create fail with `409` and leaves nothing; a paused client's order waits with `client_inactive`; a stock control client's order waits with `stock_pending`, verifies **AC-7**.
- Repeats: the same request 5 times in a row and 5 times at once; a repeat with a changed body returns the first order unchanged; a repeat after the client was archived still answers `200`; a `422` followed by a corrected body under the same key creates the order, verifies **AC-8**.
- Permissions: the three roles without `orders.create` get `403` and an `authz.denied` row; the policy snapshot is unchanged, verifies **AC-9**.
- List: `ready` holds only Ready orders, `all` every status; paging over orders that share a `placed_at`; `clientId` in and out of scope; a bad `tab` is `422`, verifies **AC-10**.
- Shape: an item holds exactly the named fields; weight is null with a description line and a sum otherwise; `firstLine.sku` is null for a description line, verifies **AC-11**.
- Customer details: the five full roles read name, city and state; finance reads `"J. D***"` and never a company; an order with only a company shows the company to full roles and null to finance; no log line holds a name, verifies **AC-12**.
- Role table: all six roles on both routes across two orgs and two warehouses, verifies **AC-21**, **AC-9**, **AC-10**.
- Screens: the two tabs, the columns, the Status cell with reasons, the empty Ready state with its link, a phone width, verifies **AC-13**, **AC-14**.
- Form: client fixed for one client; the picker, the description choice and the Client lock; "Save anyway" appears only for AC-5 problems and hides when fixed; each toast text, verifies **AC-15**, **AC-16**, **AC-17**, **AC-18**.
- Form under trouble: an answer held back keeps the fields inert; an answer that never comes leads to "Check again" with the same key and body and one order; a refusal after closing shows a toast; errors land under their fields, verifies **AC-19**, **AC-20**.
- The browser walk of AC-22 with axe, verifies **AC-22**.
- Exports and no side changes: the schemas, the browser exports, `ADDRESS_PROBLEM_LABELS` with exactly the keys of `ADDRESS_PROBLEMS` and the texts of its table, the exports of `apps/web/lib/orders.ts`, knip, no migration, no new audit action or event, verifies **AC-23**.

## Build plan

Tracer Bullet: first one thin thread from the form to the Ready list for a complete order, then the incomplete orders and the second tab, then the hard edges and the proofs. No migration in any slice.

**Slice 1 is its own PR and merges first**, because spec 0018 builds on the module and on `DATA_PROTECTION`. It is the two key PR of this feature. Slices 2 and 3 follow as one or two PRs and are checked by path. The owner's check on staging comes after slice 2: until then an order that waits in New is saved but has no tab to show on.

Slice 1, the thread (a complete order reaches Ready to ship and is seen there):
1. The key check: the new rule in `createDataProtection`, both variables in the API's env schema, the same check in the pre deploy step and the free start, the keys in every place that starts the API (with the new missing key case in `deploy/free/ci-check.sh`), `DATA_PROTECTION` in `InfraModule`, the corrected comment in `packages/shared/src/env.ts`, with their tests, satisfies **AC-1**, **AC-2**.
2. The shared schemas in `packages/shared/src/orders.ts`, `ADDRESS_PROBLEM_LABELS` with its test, and the new exports of `@pns/domain/browser`, satisfies **AC-23**, **AC-4**, **AC-11**.
3. `apps/api/src/common/idempotency-key.ts`, and `OrdersModule` with `POST /api/v1/orders` and all eight write steps, the key rule and the error mapping. In this slice the route refuses every incomplete order and every description line with `422`; the flag arrives in slice 2, satisfies **AC-3**, **AC-4**, **AC-7**, **AC-8**, **AC-9**.
4. `GET /api/v1/orders` with the `ready` tab, the cursor, `clientId`, the item shape and the masking, satisfies **AC-10**, **AC-11**, **AC-12**.
5. The `/orders` page with the "Ready to ship" tab, the table, its states, "New order" and the form for a complete order with catalog lines, and the first toast. `/orders` stops being a placeholder, so `apps/web/e2e/look.spec.ts` (its "not built" page) and `apps/web/e2e/shell.spec.ts` (its placeholder test) move to a page that still is one, satisfies **AC-13**, **AC-15**, **AC-16**, **AC-18**.

Slice 2, orders that wait:
6. The route honours `allowIncomplete` and accepts description lines, with `422 ORDER_INCOMPLETE` and its details, satisfies **AC-5**, **AC-6**.
7. The `all` tab in the API and on the page, the Status cell with reasons, the "Not in catalog" and "No address" marks, the empty Ready state with its link, satisfies **AC-10**, **AC-13**, **AC-14**.
8. In the form: the description choice in the picker, the warning with its text, "Save anyway", and the other toasts, satisfies **AC-16**, **AC-17**, **AC-18**.

Slice 3, the edges and the proofs:
9. The form rules: inert while saving, "Check again", refusals after leaving, errors under their fields, focus, satisfies **AC-19**, **AC-20**.
10. The API test of isolation and roles, with the repeat and race tests, satisfies **AC-21**, **AC-8**, **AC-7**.
11. The browser test with axe and the phone layout, satisfies **AC-22**, **AC-13**.
12. A last check: knip clean, the policy snapshot unchanged, no migration, no new audit action or event, satisfies **AC-23**, **AC-9**.

## Consequences

**Positive**:
- A manual order is the same thing as every later order: one creation path, one history, one set of gates.
- Nothing typed is lost: an order that cannot ship is kept, named and findable, with its reason in the same words everyone else sees.
- Features 17, 19 and 22 add to one module, one list answer and one page; the fields and parameters shipped here keep their names.
- A double click, a retry and a lost answer all end in one order.
- The data keys are proven at every start and before every migration, so a wrong key can never meet a save.
- No migration, so the feature does not wait for a migration slot.

**Negative / tradeoffs**:
- An incomplete order cannot be completed until the feature "Complete an incomplete order" ships at the start of wave 3, and no order can be cancelled until feature 20 in wave 4. Until then a mistyped order stays. The warning says so before the person saves.
- Every open order blocks two client commands of spec 0015: archiving the client and changing its shipping mode. No order leaves the open list in Phase 1 before cancel exists, so a client that got one order cannot be archived or switched until wave 4. For any check on staging, set the client to shipping only before its first order.
- A client admin can add a description line but cannot add products, so matching it later needs an admin or a supervisor to add the product first.
- A repeat with a changed body returns the first order and ignores the change. The form prevents it (the fields lock after an unclear save); another caller of the API has to know it.
- The key is unique per client's manual store. The same key sent for another client makes a second order. The form cannot do this, because the Client field locks with the rest.
- The form does not know a client's status or mode before saving (`/me/context` does not carry them), so the person learns only from the toast that an order waits for a stock check or a client that is not active.
- "All orders" has no index for its order yet and reads every visible order to sort. Fine at today's size; feature 17 adds the indexes with its filters.
- The list is newest first, which is good for seeing what was just entered and wrong for working a queue oldest first. Feature 17 owns the sort.
- Both keys are now required to run the API anywhere, also on a developer's computer; a missing key stops `pnpm dev` with a message that says how to make one.
- A changed key after the first order makes stored addresses unreadable (the key ring) or unsearchable (the index key). Nothing detects a changed but well shaped key yet.
- The fifth Calm column (best rate or label) is not there until rates exist in Phase 2, so the page has four columns for now.
- Slice 1 is a two key PR although the scope row did not say so. Slices 2 and 3 are judged by the paths each PR touches.

**Neutral**:
- `/orders` stops being a placeholder; its nav entry and permission stay the same.
- `apps/api/vitest.config.mts`, the browser test stack, CI and `turbo.json` each gain the two variables.
- The list orders by `placed_at`, not `created_at` as other lists do, because an order's age is its placed time and the index is already there.
- `design.md` still says one line per table row; the owner's rule for phones is newer and this page follows it.

## Changed while building

Slice 1 (26 Dec 2026):
- On a phone the Orders list leaves out the product photo and the Store column, so Order, Item and Ship to fit (Ayaz).
- The form says "Enter a 5 digit ZIP, or ZIP+4" for a ZIP it can't use; the shared label stays "ZIP code is not valid" (Ayaz). A ZIP+4 may be typed with a space or another dash and is stored with a hyphen.
- The list shows the weight of the whole order (Ayaz).
- AC-19 and AC-20, the isolation, role, repeat and race tests came with slice 1 instead of slice 3.
- No read leaves the page while a form in a dialog is open, when the session has ended: `api()` asks `formIsOpen()` for every read (`apps/web/lib/api.ts`, `apps/web/lib/open-form.ts`), and each such form calls `useOpenForm` (`apps/web/lib/use-open-form.ts`), those of specs 0014 and 0015 too. Once the form closes, the reads that failed are asked again. Closing a form after an unclear save warns that the order may exist and does not ask again.

Slices 2 and 3 (26 Dec 2026):
- AC-11: a list item has `shipTo.unreadable`. An order whose address can't be decrypted shows "Address can't be read" on its own row, with all its address details left out, and the list still loads (Ayaz). When two or more orders on the page have an address and none can be read, the list fails, because that points to the data key. Either way it is reported once per request. Creating an order still fails loudly.
- AC-13, on a phone: All orders shows Order, Status and Item. Ship to and Store are hidden there until the order drawer (spec 0018) shows the address (Ayaz). The quantity comes after the full product name (Ayaz). Status is the second column at every width.
- AC-14: only New, Ready to ship, On hold and Awaiting stock show a waiting reason; end states such as Cancelled show none (Ayaz).
- AC-16: "Use ... as a description" is offered only once the search has answered, never after a failed search, and never for the code, name or barcode of a product already on the order ("Already on this order"). A described line does not fix the client. The hint about customer details is in the picker.
- AC-18: "View" switches the sidebar to the order's client when another one is picked; only then the Ready toast has "View" too. An empty list narrowed to one client names that client.
- The invite form counts as an open form from the first text, role or client until the invite is sent.

With spec 0018 (27 Dec 2026):
- AC-11: `DataProtectionError` has a `code`, and nobody reads its text any more. Sentry gets `order.address_unreadable` for one damaged address and `order.address_keys` when it points to the data keys: a key id that is gone, two or more at once, or an address of which no field decrypts. Both were `orders.address_unreadable`.
- AC-13, AC-18: the order number is the link to the order's drawer, which has the full address on a phone too, and "View" opens the order itself.

## Follow-up

- [ ] Phase 2: batches and labels stop at an order whose address can't be read, also when it is Ready to ship.
- [x] The reads behind an open Edit client, New client or product drawer form stay on the page too (26 Dec 2026, in `api()` for all of them).
- [x] Slice 2: the Orders phase mark in `apps/web/lib/nav.ts`.
- [ ] Later: the pre deploy step tries to decrypt one stored order, so a changed key stops a deploy.
- [ ] Feature 17: a search term gets the same clean up as a stored value. Line edits: decide what the list shows for an order without a first line.
- [ ] Feature "Complete an incomplete order" (start of wave 3, split from scope row 21; the main session splits the row and amends ADR 0006): replace the ship to address and give a product to a line that has none, both through `writeOrderFact` with cause `edited`, only on an order that is incomplete, with the version the person saw; decide whether `orders.create` is enough or a new action is needed; edit the warning text and the "saved as incomplete" toast of this spec.
- [ ] Feature 20: when cancel ships, remove the rest of the warning's last sentence.
- [ ] Spec 0018 (feature 19): the points of "Where spec 0018 plugs in"; and decide with the owner whether the New order form gets a note field once `order_notes` exists.
- [ ] Feature 17: the On hold and Shipped tabs, tab counts, store and time filters, search, saved views, sort (oldest first for a work queue), selection and the bulk bar, the fifth column, and the indexes its filters need, among them one for "All orders"; it adds parameters and fields and renames none.
- [ ] Feature 22: reuse `OrdersModule`, the list and `orderListItemSchema`; a CSV order goes to the same manual store with source `csv`.
- [ ] Feature 18 (stock reservations): from its first deploy, the manual orders of stock control clients that wait with `stock_pending` are part of its sweep (spec 0013 Follow-up).
- [x] Scope row 16: add the `two key` mark for slice 1. Its "Done when" holds as written.
- [ ] `/document`: copy "Owner steps on staging before this deploys" into `docs/runbooks/staging-free.md` and `docs/runbooks/deploy.md`.
- [ ] `/sync`: `design.md` (the phone rule for a cell's second part, and the form rules that today live only in AC-19, which spec 0018 points at), `AGENTS.md` (the orders module, `DATA_PROTECTION`, both keys required at start, `placed_at` as this list's order, the one `idempotency-key` helper), and spec 0013's suggested `ORDER_NOT_FOUND`, which stays the code of the `@pns/db` error and is sent as `NOT_FOUND`.
- [ ] Before real customer data: a way to notice a changed but well shaped key at deploy (a stored check value), and a key rotation runbook. Not needed while staging holds made up data.
- [ ] Left out on purpose, to be asked for if wanted: a service promise on a manual order (nothing reads it before Phase 2), tags, a back dated order time, a reference of the client's own, a second field for a SKU code on a description line.
