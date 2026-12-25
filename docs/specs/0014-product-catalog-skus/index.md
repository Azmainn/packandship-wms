# 0014. Product catalog (SKUs)

**Date**: 2026-12-25
**Status**: In Progress

## Summary

This spec gives staff a place to keep each client's products: a SKU code, a name, up to 20 barcodes, weight, size, five handling flags, a reorder level and a safety stock number. Admins and supervisors add and edit products on the Inventory screen; every other role only reads, and each role sees only the clients in its scope. For building, it means one migration (a new barcode table and three new columns on `skus`), four API endpoints on the pattern of the clients module, one new permission, and one real screen in place of the Inventory placeholder. Photos, archiving, stock, channel mapping and package presets are left to the features that own them, and this spec says what it leaves ready for each.

**Owner basis (Ayaz, 25 Dec 2026)**: admin and supervisor edit, everyone else reads; the five handling flags; photos are not added by hand: they come from the sales channel connection (Shopify first), with feature 23; archive comes later, after feature 14; the data model was confirmed as drafted, including the drop of `skus.barcode` after its values are copied. No recommended call was overruled. The owner also confirmed that Shopify is only the first sales channel (Walmart, Etsy, Amazon and others come later), so nothing in the catalog is tied to one channel. The full list is in [rationale.md](rationale.md), "Decision log".

Scope row: feature 13 in `docs/scope/oms-core.md` (GitHub issue #5, first slice). Lane: Ayaz (ADR 0006). Build approach: Tracer Bullet. Tier: GA. The build PR adds a migration and changes the permission table, so it is a two key PR (ADR 0006 item 8): it waits for Ayaz and Alif. Merge order (wave 1 plan check, `docs/reviews/2026-12-25-wave-1-plan.md`): this PR takes migration slot 2, after slice 1 of spec 0013, or slot 1 under the swap rule (see Build plan).

## Requirements

**User stories**:
- As a supervisor, I want to add a client's product with its code, barcodes, weight and size, so that order lines can point at a real product.
- As a supervisor, I want to correct a product when a weight or a barcode is wrong, so that later quotes and scans use the right values.
- As an admin, I want the same SKU code to work for two clients and never twice for one, so that each brand keeps its own codes without clashes.
- As an operator, I want to look up a product by code, name or barcode, so that I can check what I hold in my hand.
- As a client user, I want to see my own products and nobody else's, so that I can trust what the warehouse has on file.
- As Ayaz (stock lane), I want safety stock, reorder level and a stable product key in place, so that the stock ledger (14) and reservations (18) add tables and not rework.

**Acceptance criteria**:

- **AC-1**: A caller holding `catalog.manage` sends `POST /api/v1/skus` and gets `201` with the new product. One transaction writes: the `skus` row (org from the session scope, the client from the body, status `active`, `image_url` null), one `sku_barcodes` row per barcode, one `sku.created` audit row (target the product, `client_id` set, details `{ barcodeCount }`) and one `sku.created` outbox event (`client_id` set, payload `{ skuId }`). If any part fails, nothing is written. The event has no route yet, so the relay marks it sent and creates no job.
- **AC-2**: The create body is strict (a key it does not name answers `422`) and follows the field rules table in Feature design: `clientId`, `sku` and `name` are required; `barcodes`, `weightOz`, the three dimensions, `handlingFlags`, `reorderLevel` and `safetyStock` are optional. Length, width and height come together or not at all. A broken rule answers `422 VALIDATION_FAILED` naming the field and writes nothing. A value is never echoed in an error.
- **AC-3**: A SKU code already used by the same client, in any letter case and whatever the product's status, answers `409 SKU_CODE_TAKEN` with `details.field = "sku"` and writes nothing. The same code for another client works. Two creates of the same code at the same moment give one `201` and one `409`. There is no idempotency key: the unique code is the guard, so a repeated request gets `409`.
- **AC-4**: A barcode already live on another product of the same client answers `409 BARCODE_TAKEN` with `details = { field: "barcodes", index, skuId }` (the position in the sent list and the product that holds it) and writes nothing. The same barcode for another client works. A barcode that was removed from a product can be used again, on that product or another. The same barcode twice in one request answers `422`. A product holds at most 20 live barcodes.
- **AC-5**: Create names a client by `clientId`. A client outside the caller's scope, of another org, or that does not exist answers `404 { code: "NOT_FOUND", message: "Client not found" }`. An archived client (`archived_at` set or status `archived`) answers `409 CLIENT_ARCHIVED`. A client that is `onboarding`, `active` or `paused` accepts products. The org never comes from the request.
- **AC-6**: `GET /api/v1/skus` (needs `stock.read`, held by all six roles) lists the products in the caller's scope, newest first, with the keyset cursor (`common/cursor.ts`), `limit` 1 to 100 (default 50). An admin and a finance user get every client of their org; a supervisor and an operator get the clients of their warehouses; a client admin and a client viewer get exactly their granted clients. `clientId` narrows the list to one client (a client outside the scope gives an empty list, not an error). `q` (1 to 100 characters after trimming) keeps products whose SKU code or name contains the text, ignoring letter case, or that hold a live barcode equal to it. Archived products and the products of archived clients are left out. Every item has the shape in Feature design; no field carries money or customer details.
- **AC-7**: `GET /api/v1/skus/:id` (needs `stock.read`) returns one product in the caller's scope in the same shape, archived or not. A product outside the scope, of another org, or that does not exist gets the same answer: `404 { code: "NOT_FOUND", message: "Product not found" }`, with no audit row.
- **AC-8**: A caller holding `catalog.manage` sends `PATCH /api/v1/skus/:id` with only the fields to change and gets `200` with the product. The body is strict, needs at least one field, never accepts `clientId`, `status` or `imageUrl`, and follows the same field rules as create; a `null` clears an optional field; the three dimensions are sent together or not at all. `barcodes`, when sent, is the full new list: barcodes missing from it get `removed_at`, new ones are inserted, the rest stay untouched. The SKU code may change, with the AC-3 rule. One transaction locks the product row, writes the changes, one `sku.updated` audit row (changed field names from the table in Feature design, details `{ barcodesAdded, barcodesRemoved }`) and one `sku.updated` event (payload `{ skuId, changedFields }`). A request that changes nothing answers `200` and writes no audit row and no event. An archived product answers `409 SKU_ARCHIVED`; a product of an archived client answers `409 CLIENT_ARCHIVED`; a product outside the scope answers the AC-7 `404`.
- **AC-9**: The permission table gains one row: `catalog.manage` for `admin` and `supervisor`. `POST` and `PATCH` carry `@Can("catalog.manage")`; both reads carry `@Can("stock.read")`. The other four roles get `403 FORBIDDEN` on a write, the usual `authz.denied` audit row, and nothing else is written. `GET /me` lists `catalog.manage` for admin and supervisor only. The policy snapshot test changes on purpose. No controller, service or page checks a role name.
- **AC-10**: One forward only migration (migration slot 2 of wave 1, or slot 1 under the swap rule; its number is the next free one when the PR is ready) brings the database to the data model in Feature design: it creates `sku_barcodes`, adds `handling_flags`, `reorder_level` and `safety_stock` to `skus` with their checks, adds the format checks on `sku` and `name` and the "all three or none" check on the dimensions, copies every non empty `skus.barcode` (trimmed) into `sku_barcodes`, then drops `skus.barcode` with its index. If a stored value breaks a new rule, the migration fails and applies nothing. The migration is safe while the version before it still runs, as long as that version never names the dropped column. Today no running code touches `skus` at all (checked 25 Dec 2026: only tests). Right before the PR opens, the builder searches `apps/` and `packages/` on `origin/main`, outside tests, for code that reads or writes `skus.barcode`, or that selects every column of `skus` (in Drizzle: a `select()`, a `returning()` or a relational query on `skus` with no column list, because each of these names every column the schema knows). Only such code moves the drop of `barcode` to its own later migration, and this one then keeps the column, unused. A query that names its own columns does not: the read of `skus.status` that spec 0013 adds is safe.
- **AC-11**: The database holds the rules by itself. `pns_app` may update only these columns of `skus`: `sku`, `name`, `image_url`, `weight_oz`, `length_in`, `width_in`, `height_in`, `handling_flags`, `reorder_level`, `safety_stock`, `status`, `archived_at`; an update of `client_id` or `org_id` fails with `permission denied`. On `sku_barcodes`, `pns_app` holds `SELECT`, `INSERT` and `UPDATE (removed_at)` only, and no `DELETE`. `sku_barcodes` has row level security with the same rule as `skus` (the org, and a client in the scope). A barcode row whose product belongs to another client fails with a foreign key violation. Two live rows with the same `(client_id, barcode)` fail with a unique violation. The catalog tests (`schema.test.ts`, `rls.test.ts`) list the new table as client owned and pin these grants.
- **AC-12**: Every product answer carries `imageUrl` (the stored `image_url`, null for every product this feature creates). No endpoint of this feature accepts a photo or a link. The Products list and the product drawer show the photo through `ProductPhoto`, which draws the neutral tile when there is none or it fails to load.
- **AC-13**: `/inventory` is a real page in place of the placeholder, shown to every role holding `stock.read`. It lists products in a `DataTable` with the columns Product (photo and name, the link that opens the drawer), SKU, Client, Barcode (the first of the product's `barcodes`, then "+N" when there are more) and Weight, newest first, paged, with loading, empty and error states. The Client column is hidden when a client is picked in the sidebar or the caller has exactly one client (from `GET /api/v1/me/context`). A search field (the one primary filter, kept in the URL as `?q=`) sends `q`. The sidebar's client pick, when there is one, is sent as `clientId`; with no pick the parameter is left out. The empty state says "No products yet" and points a caller who may create to "New product" in the title bar, with no second button (owner, 25 Dec 2026). Under 768 px the SKU code shows under the product name (owner, 25 Dec 2026) or "No products match your search" when a search is active.
- **AC-14**: A row opens a drawer (`?sku=<id>` in the URL, spec 0008 AC-8) that shows the name once, as its title (owner, 25 Dec 2026), then the photo, SKU code, client, barcodes, weight, dimensions, handling flags as tags, reorder level, safety stock and the created date, and an "Archived" tag for an archived product. A link naming a product outside the caller's scope opens the drawer in its "not available" state, exactly as an id that does not exist. For a caller holding `catalog.manage`, and only on a product that is not archived, the drawer's one footer action is "Edit".
- **AC-15**: The page's one main action, "New product", shows only to a caller holding `catalog.manage` and opens a form in a dialog with: Client (the sidebar's pick, or a searchable choice from the caller's clients; fixed when the caller has one client), SKU, Name, Barcodes (type or scan, Enter adds one; each can be removed), Weight (pounds and ounces), Length, Width and Height (inches), the five handling flags as checkboxes, Reorder level and Safety stock. A `422` or `409` shows under the field it names; `BARCODE_TAKEN` points at the barcode. On success a toast says "Product created", the list refreshes and the new product's drawer opens.
- **AC-16**: "Edit" opens the same form filled with the product, with Client shown as text that cannot be changed. Saving sends only the fields that differ. On success a toast says "Product saved" and the drawer and the list show the new values. Errors show as in AC-15.
- **AC-17**: The registries hold the new entries: audit actions `sku.created` (target type `sku`, details `{ barcodeCount }`) and `sku.updated` (target type `sku`, details `{ barcodesAdded, barcodesRemoved }`) in `packages/shared/src/audit.ts`; events `sku.created` (payload `{ skuId }`) and `sku.updated` (payload `{ skuId, changedFields }`, each name from the fixed list) in `packages/shared/src/events.ts`, both with no route. No audit row or event holds a SKU code, a name or a barcode.
- **AC-18**: An API test of isolation and roles runs inside `pnpm run ci`. With two orgs, and two clients in org A on two warehouses, it calls the four endpoints as each of the six org A roles and checks every line of the role table in Feature design: who lists what, who gets `404` for which id, who may write, that a forged body key (`orgId`, `status`, `imageUrl`) is refused, that a signed out caller gets `401`, and that a refused read writes no audit row. It also checks AC-11 directly as `pns_app`.
- **AC-19**: A browser test runs inside `pnpm e2e`. The admin creates a product for client A with two barcodes on `/inventory`, finds it by one barcode in the search, opens its drawer, edits the weight and removes a barcode, and sees the saved values. Creating the same code again for client A shows the error under SKU; creating it for client B works. The operator sees both products and no "New product" or "Edit". The client admin of A sees only A's product, and the link `/inventory?sku=<B's product id>` shows "not available". The page passes the axe check.

## Decision

**Chosen option**: Option 1: a thin catalog on the existing `skus` table, with barcodes in their own table (see [rationale.md](rationale.md)).

Feature 13 builds create, read, search and edit of products, per client, on the table spec 0002 already made, and moves barcodes to a child table so one product can hold several. It adds the one permission the product was missing (`catalog.manage`) and makes Inventory a real screen. Photos, archive, stock, channel mapping, package presets and a product import stay with later features. (basis: `docs/scope/oms-core.md` row 13; issue #5; spec 0002; spec 0003; spec 0005; ADR 0006)

**Implementation skills**: `nestjs` · `nestjs-data` · `nestjs-testing` · `supabase-postgres-best-practices` · `shadcn` · `tanstack-query` · `tanstack-table` (it teaches v8; copy `apps/web/components/app/data-table.tsx`) · `playwright-cli` (all in `.agents/skills/`)

## Feature design

### Where things live

| What | Where (suggested; follow what is in place) |
| --- | --- |
| Handling flag list, `SKU_STATUSES` (moved here from `packages/db/src/schema/catalog.ts`, which now imports it), field limits, create and edit input schemas | `packages/domain/src/skus/` (pure, unit tested), exported from `browser.ts` so the form uses the same rules |
| Answer shapes (`skuSchema`, `skuListSchema`) | `packages/shared/src/skus.ts` (the web imports `@pns/shared/skus`) |
| Permission row | `packages/domain/src/policy/table.ts` |
| Audit actions, events | `packages/shared/src/audit.ts`, `packages/shared/src/events.ts` |
| Tables | `packages/db/src/schema/catalog.ts` (`skus` changed, `skuBarcodes` new) and the migration |
| API | `apps/api/src/skus/` (`skus.controller.ts`, `skus.service.ts`, `skus.module.ts`, `skus.e2e.test.ts`), on the pattern of `apps/api/src/clients/`. The module exports `SkusService`, so features 16, 22 and 23 call it and never write the catalog tables themselves |
| Page, form, drawer | `apps/web/app/(app)/inventory/` and `apps/web/components/app/` (`products-panel.tsx`, `products-table.tsx`, `product-drawer.tsx`, `product-form-dialog.tsx`) |
| Pure web parts (URL params, weight split, form errors, the changed fields) | `apps/web/lib/skus.ts` with unit tests |
| Nav | `apps/web/lib/nav.ts`: the `inventory` item gets `phase: null` |

Some of these files are shared with the other wave 1 builders (the two registries, `catalog.ts`, the catalog tests, the package index files, the browser test helpers). The plan check's file table (`docs/reviews/2026-12-25-wave-1-plan.md`) lists them: keep those edits small, and the later PR rebases.

### Data model

`skus` (exists, client owned; changes marked NEW or REMOVED):

| Field | Type | Rule |
| --- | --- | --- |
| `id` | uuid | primary key |
| `org_id`, `client_id` | uuid, required | foreign key `(client_id, org_id)` to `clients`, `ON DELETE RESTRICT`; fixed after create (column grant) |
| `sku` | citext, required | unique `(client_id, sku)`, so unique per client ignoring letter case; NEW check: 1 to 255 characters, no space at either end |
| `name` | text, required | NEW check: 1 to 200 characters |
| `image_url` | text, optional | kept; never written by this feature. Feature 23 fills it from the sales channel connection (Shopify first) |
| `weight_oz` | numeric(10,2), optional | zero or more (existing check); the API asks for more than zero |
| `length_in`, `width_in`, `height_in` | numeric(8,2), optional | zero or more (existing check); NEW check `num_nonnulls(length_in, width_in, height_in) IN (0, 3)` |
| `handling_flags` | text[], required, default `'{}'` | NEW; check `handling_flags <@ ARRAY[<the list>]::text[]`, built from `HANDLING_FLAGS` |
| `reorder_level` | integer, optional | NEW; check zero or more |
| `safety_stock` | integer, required, default 0 | NEW; check zero or more |
| `status` | text, required, default `active` | `active` or `archived` (values unchanged; the list `SKU_STATUSES` moves to `packages/domain/src/skus/`, beside `HANDLING_FLAGS`, and the schema and the answer shape both read it from there) |
| `archived_at`, `created_at`, `updated_at` | timestamptz | unchanged |
| `barcode` | text | REMOVED with its index `skus_client_id_barcode_key`, after the copy (AC-10) |

`sku_barcodes` (new, client owned):

| Field | Type | Rule |
| --- | --- | --- |
| `id` | uuid | primary key, default `gen_random_uuid()` |
| `org_id`, `client_id`, `sku_id` | uuid, required | foreign key `(sku_id, client_id, org_id)` to `skus (id, client_id, org_id)`, `ON DELETE RESTRICT` |
| `barcode` | text, required | check: 1 to 255 characters, no space at either end; compared exactly (letter case matters) |
| `removed_at` | timestamptz, optional | set when the barcode is taken off the product; never cleared |
| `created_at`, `updated_at` | timestamptz, required | default `now()`; the `set_updated_at` trigger |

Indexes and rules on `sku_barcodes`: unique index `(client_id, barcode) WHERE removed_at IS NULL`; index `(sku_id) WHERE removed_at IS NULL`; row level security on, with one policy for `pns_app`, `USING` and `WITH CHECK` both `org_id = app.org_id() AND app.client_visible(client_id)`; grants `SELECT`, `INSERT`, `UPDATE (removed_at)`; no `DELETE`.

The limits of 20 barcodes and 255 characters are our own. They were chosen so that the limits of Shopify, the first channel, fit inside them (20 per variant, 255 characters each). A later channel that needs more is a change to Zod and to one simple check.

Relationships: client 1 to many `skus`; `skus` 1 to many `sku_barcodes` (0 to 20 live rows, the cap held by the service under the product's row lock). The policy on `skus` stays as it is (`FOR ALL`, client in scope), because supervisors write from a scope that lists clients.

`HANDLING_FLAGS` (owner, 25 Dec 2026), stored value and label, in this order:

| Stored | Label |
| --- | --- |
| `fragile` | Fragile |
| `liquid` | Liquid |
| `hazmat` | Hazmat (ground only) |
| `own_box` | Ships in its own box |
| `adult_signature` | Adult signature required |

Flags are stored and shown only. Nothing in this feature acts on them.

Migration order (one file, hand reviewed): create `sku_barcodes` with its checks, indexes, trigger, policy and grants; add the three columns and the new checks to `skus`; copy `INSERT INTO sku_barcodes (org_id, client_id, sku_id, barcode) SELECT org_id, client_id, id, btrim(barcode) FROM skus WHERE btrim(barcode) <> ''`; drop `skus.barcode` (unless AC-10 moves the drop); `REVOKE UPDATE ON skus FROM pns_app` then `GRANT UPDATE (<the AC-11 columns>) ON skus TO pns_app`. `updated_at` is set by the trigger and needs no grant.

State transitions: none. `status` stays `active` for every product this feature writes; the move to `archived` and back belongs to the archive follow up.

Not added here: `package_preset_id` (feature 30), `sku_mappings` (feature 23), stock tables (feature 14), a units per barcode column (Phase 3, if a case barcode ever stands for several units).

### Field rules (create and edit)

| Field | Rule | Stored as |
| --- | --- | --- |
| `clientId` | uuid; create only | `skus.client_id` |
| `sku` | trimmed; 1 to 255 characters; visible characters on one line (the rule of the client name: no `\p{C}`, `\p{Zl}`, `\p{Zp}`) | as typed |
| `name` | trimmed; 1 to 200 characters; same character rule | as typed |
| `barcodes` | list of 0 to 20; each trimmed, 1 to 255 characters, same character rule; no value twice; default empty | one row each |
| `weightOz` | number or null; more than 0, at most 9,999.99, at most 2 decimal places | `weight_oz` |
| `lengthIn`, `widthIn`, `heightIn` | number or null; more than 0, at most 999.99, at most 2 decimal places; all three numbers or all three null (on edit: all three keys or none) | the three columns |
| `handlingFlags` | list of values from `HANDLING_FLAGS`; no value twice; default empty | in the list's own order |
| `reorderLevel` | whole number 0 to 1,000,000, or null; default null | `reorder_level` |
| `safetyStock` | whole number 0 to 1,000,000; default 0; never null | `safety_stock` |

A number with more than 2 decimal places is refused, never rounded.

### API surface

All under `/api/v1`, session cookie, privileged roles need two factor (existing guards). Errors are `{ code, message, details? }`.

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/skus` | GET | `clientId` uuid (opt), `q` string (opt), `cursor` (opt), `limit` 1 to 100 (opt) | `{ items: Sku[], nextCursor }` | `stock.read` | `401`, `422 VALIDATION_FAILED` |
| `/skus/:id` | GET | `id` uuid | `Sku` | `stock.read` | `401`, `404 NOT_FOUND` |
| `/skus` | POST | body per field rules | `201`, `Sku` | `catalog.manage` | `403`, `404 NOT_FOUND` (client), `409 CLIENT_ARCHIVED`, `409 SKU_CODE_TAKEN`, `409 BARCODE_TAKEN`, `422` |
| `/skus/:id` | PATCH | any of `sku`, `name`, `barcodes`, `weightOz`, the three dimensions, `handlingFlags`, `reorderLevel`, `safetyStock` | `200`, `Sku` | `catalog.manage` | `403`, `404 NOT_FOUND`, `409 SKU_ARCHIVED`, `409 CLIENT_ARCHIVED`, `409 SKU_CODE_TAKEN`, `409 BARCODE_TAKEN`, `422` |

`Sku` (one shape for every role, a plain `z.object`, parsed on the way out and again by the web):

```
id, client { id, code, name }, sku, name, imageUrl (string or null),
barcodes (string[], live ones, by `created_at`, then by the barcode text), weightOz, lengthIn, widthIn, heightIn (number or null),
handlingFlags (string[]), reorderLevel (number or null), safetyStock (number),
status ("active" | "archived"), createdAt, updatedAt (ISO with offset)
```

How the service decides each refusal:
- Client check on create: a plain read of `clients` by id inside the scope, with no lock (a locking read of `clients` returns nothing from a scope that lists clients, spec 0009). No row means `404`. Archived means `409 CLIENT_ARCHIVED`.
- SKU code: insert with `onConflictDoNothing` on `(client_id, sku)`; no row back means `409 SKU_CODE_TAKEN`. On edit, the unique violation of the update means the same.
- Barcode: insert each with `onConflictDoNothing` on the live unique index; no row back means `409 BARCODE_TAKEN`, and the holder's id is read for `details.skuId`. The error is thrown inside the transaction, so nothing stays.
- Edit: `SELECT ... FOR UPDATE` on the `skus` row first (the `FOR ALL` policy lets a scope that lists clients lock it), then the diff against the stored values, then the writes. Two edits of one product run one after the other; the later one wins on the fields it sends.
- Search: `%`, `_` and `\` in `q` are escaped before the pattern is built. A `q` that is empty after trimming is ignored.
- The diff on edit: text is compared exactly (a SKU code that differs from the product's own only in letter case is a change and is allowed), numbers at 2 decimal places, flags as a set, barcodes as a set of exact strings.
- A client archived between the client check and the insert is not caught (no lock is possible from a scope that lists clients). This is accepted: the product is hidden from the list by AC-6 and refuses edits by AC-8.

Changed field names for `sku.updated` (audit `changedFields` and the event's `changedFields`): `sku`, `name`, `barcodes`, `weight_oz`, `length_in`, `width_in`, `height_in`, `handling_flags`, `reorder_level`, `safety_stock`.

### Screens

Design source: `design.md` and the components already in `apps/web/components/` (owner brief). No new component kind is needed.

- **`/inventory`**: `requireNav("inventory")`, `AppPage` with the title "Inventory", `flush`, the main action slot holding "New product" (only with `catalog.manage`, through `meCan`). No tab row yet: feature 14 adds one when the Stock view exists. Body: a `FilterBar` with the search field, then `DataTable` through `usePagedList`; the query key holds `q` and `clientId`, so a new search or client starts at the first page.
- **Product drawer**: `DetailDrawer` on `useDrawerParam("sku")`, states loading, ready, error, unavailable. `ProductPhoto` at 64 px. Weight through `Weight`; dimensions as `L × W × H in`; an empty optional value shows "Not set". Footer: "Edit" (AC-14).
- **Product form**: one `Dialog` used for new and edit. Fields in three groups: Product (Client, SKU, Name, Barcodes), Shipping (Weight as pounds and ounces, Length, Width, Height, handling flags), Stock (Reorder level, Safety stock, with the hint "Units held back from sale. Used when the client has stock control on."). Feature 30 adds the package preset to the Shipping group. The form checks with the same Zod schema as the API before it sends. The client list comes from `GET /api/v1/me/context`.
- Weight entry: pounds (whole number) and ounces (up to 2 decimals); ounces sent = pounds × 16 + ounces. The split back for the edit form is a pure function with unit tests.
- A save that gets no answer in 30 seconds (`ApiTimeout`) leaves the form open with its values and the message from `messageOf`; nothing is sent again by itself. If the person saves again and the first try had landed, a create answers `409 SKU_CODE_TAKEN` under SKU and an edit simply applies again.

### Value sourcing

| Action | Value produced or shown | Source |
| --- | --- | --- |
| Create | `org_id` | the session scope (`actor.scope.orgId`), never the body |
| Create | `client_id` | body `clientId`, accepted only when the scoped read of `clients` finds it; row level security checks it again on insert |
| Create | `sku`, `name`, measures, flags, `reorder_level`, `safety_stock` | body, after the field rules; defaults from the field rules table |
| Create | `status`, `image_url` | fixed: `active`, null |
| Create, edit | barcode rows | body `barcodes`; `org_id`, `client_id`, `sku_id` copied from the product row |
| Create, edit | audit actor | the transaction's `app.user_id` (spec 0006) |
| Create | audit details `barcodeCount` | length of the stored barcode list |
| Edit | changed field names | the diff between the body and the locked row, mapped by the list above |
| Edit | `barcodesAdded`, `barcodesRemoved` | counts from the barcode diff |
| Edit | `removed_at` | `now()` in the transaction |
| Any answer | `client { id, code, name }` | join to `clients` in the same scope |
| Any answer | `barcodes` | live `sku_barcodes` rows of the product, ordered by `created_at`, then `barcode` (rows written in one transaction share a time, so the text breaks the tie the same way every time) |
| Any answer | `weightOz` and the dimensions | the numeric columns turned into numbers |
| Any answer | `imageUrl` | `skus.image_url` |
| List | `nextCursor` | `created_at` at full precision plus `id` (`common/cursor.ts`) |
| List | which clients | the session scope through row level security; `clientId` only narrows |
| Page | `clientId` sent with the list | the sidebar's pick (`pns_client`, accepted only when in the caller's list, spec 0008) |
| Page | who sees "New product" and "Edit" | `meCan(me, "catalog.manage")` from `/me` |
| Form | Client choices | `GET /api/v1/me/context` (not archived, the caller's own) |
| Table | Barcode cell | `barcodes[0]` and `barcodes.length - 1` |
| Table, drawer | Weight text | `formatWeight(weightOz)` (`lib/format.ts`) |
| Drawer | flag labels | the label map beside `HANDLING_FLAGS` |
| Drawer | created date | `createdAt` through `LocalDate` |

### Key invariants

- A SKU code is unique per client, ignoring letter case, for good (archived products keep their code). Held by the database.
- A live barcode belongs to one product of a client. Held by the partial unique index.
- A product never changes client or org. Held by the column grant.
- Barcode rows are never deleted; removal is a timestamp. The app login has no `DELETE`.
- Length, width and height are all set or all empty. Held by a check.
- Every create and every edit that changes something writes exactly one audit row and one event in the same transaction; an edit that changes nothing writes neither.
- `reorder_level` drives no logic anywhere in this feature. `safety_stock` is only stored here; feature 18 reads it.
- No catalog write comes from outside `apps/api/src/skus/`. Other modules call `SkusService`.
- No error, log line, audit row or event carries a SKU code, name or barcode; logs carry ids only (`{ event, orgId, clientId, skuId }`).

### Security model

| Role | List and read | Create and edit |
| --- | --- | --- |
| `admin` | every client of the org | yes |
| `finance` | every client of the org | no, `403` |
| `supervisor` | clients of their warehouses | yes, for those clients |
| `operator` | clients of their warehouses | no, `403` |
| `client_admin` | their granted clients | no, `403` |
| `client_viewer` | their granted clients | no, `403` |

- Scope comes from the session and is enforced by row level security on both tables; the API adds the action check. A record outside the scope answers `404`, never `403`.
- The database cannot tell a supervisor's scope from a client admin's (both list clients), so "client roles do not write" rests on `catalog.manage` alone. This is accepted: it is the same central policy every write uses, and AC-18 tests it for each role.
- The product shape holds no money and no customer details, so `project()` and masking do not apply. No compliance scope is touched.
- Every route carries exactly one `@Can`. No route is public, so no new rate limit is needed.

### Configuration required

None. No new environment variable, secret or outside account.

### What this leaves ready

| Feature | What it finds |
| --- | --- |
| 14 Stock ledger | the `(id, client_id, org_id)` key on `skus` for its foreign keys; `safety_stock` and `reorder_level` in place; the `sku.updated` event naming `safety_stock` when it changes; room for a tab row on `/inventory`. It also owns the archive of a product (refused while stock is on hand), together with the open order check |
| 16, 22 Manual order, CSV import | `GET /skus?clientId=&q=` as the product picker; `SkusService` for a lookup by code inside their own transaction |
| 23 Sales channel connection (Shopify first): mapping and photos | the same key for `sku_mappings`; `image_url` untouched and in the column grant; our own barcode limits, wide enough for Shopify's (20 per variant, 255 characters); `SkusService` to add its own commands (create from a channel's variant, set the photo). 23 also decides whether the photo is the channel's own link or a copy in our storage. No catalog table, field or endpoint here names a channel, so a later channel (Walmart, Etsy, Amazon) plugs in the same way |
| 17, 25 Orders queue, By SKU | `imageUrl` in the shared shape and `ProductPhoto` |
| 30 Package presets | no column yet: it adds `package_presets`, a nullable `package_preset_id` on `skus` (and to the column grant), and one field in the form's Shipping group |
| 18 Reservations | `safety_stock` never null, so "available = on hand, less reservations, less safety stock" needs no null rule |

### Critical test scenarios

- Happy path: an admin creates a product with two barcodes, reads it back in the list and by id, and finds the audit row and the event. Verifies **AC-1**, **AC-6**, **AC-7**, **AC-17**.
- Field rules: each rule of the table broken in turn, on create and on edit, gives `422` naming the field and writes nothing; an unknown key is refused. Verifies **AC-2**, **AC-8**.
- Duplicates: `abc` then `ABC` for one client (`409`), the same code for a second client (`201`), two creates at once (one `201`, one `409`). Verifies **AC-3**.
- Barcodes: taken by another product (`409` with `index` and `skuId`), same barcode for another client (`201`), removed then used again (`200`), 21 barcodes (`422`), the same one twice (`422`). Verifies **AC-4**.
- Client rules: create for a client out of scope, of another org, missing (`404` each), archived (`409`), paused and onboarding (`201`). Verifies **AC-5**.
- List: scope per role, `clientId`, `q` by code, by name, by exact barcode, with `%` and `_` in `q`, paging over rows that share a timestamp, archived products and archived clients left out. Verifies **AC-6**.
- Edit: one field, a rename to a taken code, barcode add and remove in one request, a `null` that clears weight, dimensions sent as two keys (`422`), a request that changes nothing (no audit row, no event), an archived product (`409`). Verifies **AC-8**, **AC-17**.
- Permissions: each of the six roles on each endpoint; `403` writes `authz.denied` and nothing else; `/me` permissions; the policy snapshot. Verifies **AC-9**, **AC-18**.
- Migration: on a database holding a product with a barcode, the barcode appears in `sku_barcodes` and the column is gone; a stored barcode of 300 characters makes the migration fail and apply nothing. Verifies **AC-10**.
- Database rules as `pns_app`: update `client_id` (`permission denied`), delete a barcode row (`permission denied`), update `barcode` on a barcode row (`permission denied`), a barcode row for another client's product (`23503`), two live rows with one barcode (`23505`), a read from another client's scope (no rows). Verifies **AC-11**.
- Photo: an answer always has `imageUrl`; a body with `imageUrl` is refused; the list and the drawer render the tile for null and the image for a set value (static markup test). Verifies **AC-12**.
- Browser: the AC-19 walk, including the operator's and the client admin's view and the axe check. Verifies **AC-13**, **AC-14**, **AC-15**, **AC-16**, **AC-19**.

## Build plan

One PR, built as a thread first and then thickened (Tracer Bullet). The migration is one file and merges with this PR.

Merge order: ADR 0006 item 9 allows one open migration at a time, and the wave 1 plan check sets the slots. This PR takes slot 2, after slice 1 of spec 0013, which makes its migration 0010; the first PR of spec 0015 waits behind it. Swap rule: if this PR is ready and slice 1 of spec 0013 is not, this one takes slot 1 (migration 0009), since neither depends on the other. The builder never fixes the number early. While it waits it may keep a provisional migration in its worktree to run tests; after the PR ahead merges it rebases and regenerates the file number, the journal entry and the snapshot.

1. Add the lists and schemas: `HANDLING_FLAGS`, the field limits and the create and edit input schemas in `packages/domain/src/skus/` with unit tests; move `SKU_STATUSES` there from the db schema; the answer shapes in `packages/shared/src/skus.ts`. Satisfies **AC-2**, **AC-6**, **AC-7**, **AC-8**, **AC-12**.
2. Add `catalog.manage` to the permission table (snapshot test changes on purpose) and the audit actions and events to their registries. Satisfies **AC-9**, **AC-17**.
3. Write the migration and the Drizzle schema (`skus` changed, `skuBarcodes` new, both lists imported from `@pns/domain`), run the AC-10 check against `origin/main`, and extend the catalog tests (`TABLE_CLASSES`, `GRANTS`, the column grants, the new checks). Satisfies **AC-10**, **AC-11**.
4. Thread, API: `apps/api/src/skus/` with `POST /skus`, `GET /skus` and `GET /skus/:id`, registered in `app.module.ts`, with the happy path e2e test. Satisfies **AC-1**, **AC-3**, **AC-4**, **AC-5**, **AC-6**, **AC-7**.
5. Thread, web: `/inventory` with the list, the drawer and the "New product" form; nav `phase: null`; pure parts in `lib/skus.ts` with unit tests. Satisfies **AC-12**, **AC-13**, **AC-14**, **AC-15**.
6. Thicken, edit: `PATCH /skus/:id` with the row lock, the diff and the barcode replace; the edit form. Satisfies **AC-8**, **AC-16**.
7. Thicken, search: `q` and `clientId` on the list, the search field and the sidebar pick on the page. Satisfies **AC-6**, **AC-13**.
8. The isolation and role test for all six roles and the direct database checks. Satisfies **AC-18**, **AC-11**.
9. The browser test and the axe check. Satisfies **AC-19**.

## Consequences

**Positive**:
- Order lines, stock, mappings and batches get one stable product record per client, with the rules held by the database.
- One product can hold several barcodes now, with limits wide enough for Shopify's, so feature 23 imports them without loss, and no part of the catalog is tied to one sales channel.
- The catalog has one writer (`SkusService`), so later features add commands, not parallel writes.

**Negative / tradeoffs**:
- A product made by mistake cannot be retired until archive lands after feature 14. Until then it is fixed by editing it.
- Products of a client with no connected sales channel have no photo until a later feature adds an upload.
- A big catalog must be typed in by hand: there is no product import.
- Dropping `skus.barcode` departs from spec 0002's "later features only add" rule. It is safe today (nothing reads the column, the data is made up), and spec 0002 needs a note.
- Removed barcodes stay in the table for good. The partial index keeps lookups fast, but the table only grows.
- "Client roles do not write" rests on the API's action check, not on the database (see Security model).
- Two people editing one product at once: the later save wins on the fields it sends, with no warning. The audit log shows both.

**Neutral**:
- The build PR is a two key PR (permission table, migration, `packages/db`).
- The PR holds a migration slot: the first PR of spec 0015 waits for it, and this one waits for slice 1 of spec 0013 unless the swap rule applies.
- `/inventory` is the Products list for now; feature 14 turns it into tabs.
- The limits on SKU code and barcodes live in Zod and in simple checks, so loosening one later is a small migration.

## Follow-up

- [ ] `/sync`: scope row 13 names Alif, the lane is Ayaz's (ADR 0006, issue #5). Fix the row, and trim its text: photo by hand, package preset and archive are not in this feature.
- [ ] `/sync`: add the `catalog.manage` row to the permission table in spec 0005, and a note in spec 0002 that `skus.barcode` moved to `sku_barcodes` (spec 0014).
- [ ] Feature 14 spec: archive and restore of a product, refused while it has stock on hand or sits on an open order (owner, 25 Dec 2026: "later, after feature 14"). The archive of a client (feature 11) may leave products behind; they are hidden from the list by AC-6.
- [ ] Feature 23 spec: decide where a photo lives (the channel's own link, as ADR 0001 item 7 reads for Shopify, or a copy in our storage, as `ProductPhoto` and ADR 0003 assume), and whether 23 creates products from a channel's variants through `SkusService`. Whatever it adds to the catalog carries no channel's name, because Shopify is only the first channel.
- [ ] Feature 30 spec: `package_presets`, `skus.package_preset_id` and the form field.
- [ ] When a client's catalog grows to tens of thousands of products: the list with a client picked has its index, but the search by part of a code or name still scans. `pg_trgm` indexes on `sku` and `name` are one small migration.
- [ ] Not in any scope row, for the owner to place: a product import from a file (a client with no connected sales channel and a large catalog), a photo upload, kits and bundles, and a units count per barcode for case barcodes (Phase 3).
- [ ] If the AC-10 check finds running code that names `skus.barcode` or selects every column of `skus`, the builder says so in the PR and a second migration drops `skus.barcode` after the deploy. That second migration needs a slot of its own in the merge order.

## Rationale

Reasoning, options, the decision log and references: see [rationale.md](rationale.md).
