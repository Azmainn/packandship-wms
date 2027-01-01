# 0031. Package presets and the Package step

**Date**: 2027-01-01
**Status**: Accepted (Ayaz, 1 Jan 2027)
Edited 1 Jan 2027: wave A plan edits (P1 to P5 of `docs/reviews/2027-01-01-phase-2-wave-a-plan.md`).

## Summary

Before a label can be priced, the app must know the box and the weight. This spec adds saved box sizes (presets): one shared list per 3PL and one list per client. It also adds the Package step of the fulfillment drawer, where staff or a client set the box and weight of one order or of up to 100 orders at once. Each order keeps one saved package with a counter that goes up on every change, so a price quoted for an older version no longer counts. For building, it means one migration (two new tables and one column on products), a set of pure rules in `packages/domain`, seven routes and four pieces of screen.

**Owner basis (Ayaz, 1 Jan 2027)**: two lists (the 3PL's and each client's), edited only by the 3PL's admins and supervisors. Own packaging only. The weight starts as products plus the empty box. A product's default box fills in only for one product and one unit. One package per order in Phase 2. "Apply to selected orders" copies the box to all and the weight only to orders with the same items. Nobody is blocked from typing a weight below the products' total. The tables were confirmed as shown here.

Scope row: 30 in `docs/scope/shipping.md`. Build approach: Tracer Bullet. Tier: GA. Two key (`packages/db/`, a migration). Phase 2: nothing merges before Phase 1's exit check passes (ADR 0007 item 10).

**Depends on**:

- **The `labels.buy` row for `client_admin`**. The main session adds it to `packages/domain/src/policy/table.ts` in its own policy PR, after Phase 1's exit check passes and before PR 2 of this spec (plan C5). The rules text changes in a separate PR now. No PR of this spec changes that row of the policy table. Until the policy PR merges, a client can read a package and can't save one.
- **Migration number**: slot 0022, in PR 1, after 0021 (spec 0032 PR 1) and before 0023 (spec 0030). One migration is open at a time (ADR 0007 item 16). The migration touches no table of those specs.

## Context

> ⚠️ Premise note: this spec leans on things that are not built. `fulfillments` does not exist, so a package hangs on its order here and the row 31 spec adds the link to a fulfillment. Rates (row 26) and buying (row 31) have no spec yet, so this spec only states what they may rely on: a package that is ready or not, and its revision. Spec 0029 (markup) is written and accepted, and it needs all three sizes of every package for dimensional weight (the weight a carrier bills for a large, light box).

Nothing about packages exists in the code. Products carry an optional weight and size (spec 0014), which left the default package to this feature. The blueprint (slide 10) shows the step: a preset, three sizes, pounds and ounces, "apply to selected orders", and the rule that any change means a new rate.

Three forces shape it. First, a wrong size or weight costs money later: the carrier corrects the charge on Pack and Ship's own account, and no feature passes that on yet. Second, since ADR 0007 a client may buy its own labels, so the step is used by people who never see the box. Third, a quote is only worth something while the package it priced has not changed, and the quote tables do not exist yet.

The carriers sold set the outer limits: USPS takes 70 lb and 130 in of length plus girth, UPS 150 lb, 108 in of length and 165 in of length plus girth.

## Requirements

**User stories**:

- As a supervisor, I want to keep our boxes and mailers as presets, so that nobody types sizes for every order.
- As an operator, I want the box and weight filled in for me where the app can know them, and to set twenty orders at once.
- As a client admin, I want to set the package of my own order before I buy its label.
- As the builder of rates and buying, I want one rule that says a package is ready, and one number that says it changed.

**Acceptance criteria**:

- **AC-1 (who keeps presets)**: Holders of `catalog.manage` (admin, supervisor) create, edit, archive and restore presets in the 3PL's shared list and in the list of any client in their scope. Every other role gets `403`.
- **AC-2 (who sees presets)**: Every signed in role reads the shared list of its own 3PL. A client's list is read only by users who may see that client. A preset of another 3PL or of a client outside the caller's scope answers `404`.
- **AC-3 (what a preset is)**: A preset has a name (1 to 80 characters, one line, unique among the live presets of the same list, letter case ignored), a kind (`box`, `mailer`, `envelope`, `other`), all three sizes in inches, and an empty weight in ounces (0 when not given). Sizes and weights take at most 2 decimals. A size outside the limits of AC-9 is refused. A list holds at most 200 live presets (`409 PRESET_LIMIT`). A taken name answers `409 PRESET_NAME_TAKEN`.
- **AC-4 (archive)**: A preset is archived, never deleted. An archived preset can't be picked, can't be edited (`409 PRESET_ARCHIVED`) and is not suggested. It can be restored unless its name was taken meanwhile or the list is full.
- **AC-5 (a product's default)**: The product form has a "Default package" field. It accepts an active preset of the shared list or of that product's own client, or none. Any other preset answers `422 PRESET_NOT_USABLE`, and the database refuses a preset of another client by itself. The change shows in `sku.updated` (the audit row and the event) as the field name `package_preset_id`, which joins `SKU_CHANGED_FIELDS` in `packages/domain/src/skus/product.ts`.
- **AC-6 (what a preset fills)**: Picking a preset fills the three sizes. The weight fills as the sum of each product's weight times its quantity, plus the preset's empty weight. If any live line has no product, or a product has no weight, the weight stays empty and must be typed. Every field can be typed over.
- **AC-7 (filled in by itself)**: An order with no saved package, exactly one live line, a quantity of 1 and a product whose default preset is active opens with that preset filled in. Every other order opens with no box. The picker then lists the default presets of the order's products first, under "From the products". Nothing is saved until a person saves.
- **AC-8 (entering weight)**: Weight is typed as whole pounds plus ounces and stored as ounces with 2 decimals, through the same two helpers the product form uses.
- **AC-9 (limits and readiness)**: A save is refused (`PACKAGE_OUT_OF_RANGE`) when a size or the weight is zero or less, the weight is above 2,400 oz (150 lb), the longest side is above 108 in, or the longest side plus twice the sum of the other two is above 165 in. The three sizes are given together or not at all. A package without sizes or without a weight still saves, and reads "not ready". A package is ready only with three sizes, a weight, and unchanged items (AC-15).
- **AC-10 (weight below the products)**: When the weight is below the products' total, the step shows a warning and the save goes through, for staff and for clients alike. The audit row of that save says so.
- **AC-11 (apply to selected orders)**: With several orders selected, "Apply to selected orders" gives the box of the order being edited to every other selected order, except an order that can't use that preset (a preset of another client's list). The weight is copied only to orders with the same products and quantities. Every other order gets its weight from its own products and the new box, or stays empty until typed.
- **AC-12 (set by hand stays)**: Apply never replaces a package that was saved by hand on its own order. Those orders are listed with "Replace these too", and only a click on that replaces them.
- **AC-13 (revision)**: A saved package has a revision that starts at 1 and goes up by one on every save that changes a size, the weight, its source or the preset. A save that changes nothing leaves the revision alone and writes nothing. The revision is part of every answer, so rates and buying can store the one they priced.
- **AC-14 (two people)**: A save names the revision the person saw (none, when they saw no saved package). If the stored one differs and the values differ too, that row answers `PACKAGE_CHANGED` and nothing is written. A repeat of a save that already landed answers as a success.
- **AC-15 (items changed)**: A package remembers the products and quantities it was saved for. When the order's live lines differ from that, the package reads "Check the package" and is not ready, until it is saved again.
- **AC-16 (when it can change)**: A package is saved only while its order is Ready to ship. In any other status the row answers `ORDER_NOT_READY`. Reading works in every status.
- **AC-17 (presets and saved packages)**: A package keeps its own copy of the sizes, the weight and the preset's name. Editing, renaming or archiving a preset changes no saved package.
- **AC-18 (many orders)**: One save carries 1 to 100 packages. Each row is checked and saved by itself, in its own transaction, and the answer says for each order whether it saved and, if not, why. A failed row never undoes a saved one.
- **AC-19 (screens)**: "Ship" on a Ready to ship order, and in the bulk bar of the Ready to ship tab, opens the fulfillment drawer with its steps Orders and Package, for holders of `labels.buy` only. The order drawer shows a read only "Package" part to everyone who can read the order. A "Package presets" page is linked from Settings for holders of `catalog.manage`. An unclear save keeps the form and offers "Check again" (`AGENTS.md`).
- **AC-20 (roles and isolation)**: Finance and client viewers read and never save (`403`). An order outside the caller's scope answers as not found in its row, exactly like an unknown id. Each new route has a test per role and a test with a second 3PL and a second client.
- **AC-21 (audit)**: Each preset create, edit, archive and restore, and each saved package, writes one audit row in the same transaction, with ids, counts, yes or no flags and field names only. The five actions and their fields are listed under "Audit actions". A save that changes nothing writes no row (AC-13).

## Options considered

### Option 1: One saved package per order, with a revision

The package is a row of its own, keyed by the order, with a copy of its values and a counter. Rates and buying read it and store the revision they used.

**Pros**:

- Survives a closed drawer, a reload and a shift change. A colleague sees the same values.
- "Any change drops the quote" needs no write into a table that does not exist yet.

**Cons**:

- One more table, and one more write per order, before any rate is asked.

### Option 2: Keep the package in the browser until rates are asked

The step holds everything in memory and sends it with the rate request. Row 26 or 31 creates the table.

**Pros**:

- The smallest build now: no table for packages, no save route.

**Cons**:

- A reload loses up to 100 edits. Nothing for the order drawer to show. Every later spec must invent where the package lives.

### Option 3: Package columns on `orders`

The sizes and the weight become columns of the order.

**Pros**:

- No join, no new table.

**Cons**:

- Shipping would write into a table OMS owns, and every save would raise the order's version. Several packages per order later means moving the data out again.

## Decision

**Chosen option**: Option 1: one saved package per order, with a revision.

Presets live in `package_presets` (Catalog), an order's package in `packages` (Shipping), and every rule about sizes, weights and applying is a pure function in `packages/domain` that the form, the routes and later rates all use.

## Rationale

The blueprint asks that edits per order are kept, and a selection of 100 orders makes a browser only draft too easy to lose (basis: `docs/blueprint.md` slide 10). Module ownership rules out columns on `orders` (basis: `CLAUDE.md`, module ownership). The revision is a pull check: a quote is good while its stored revision equals the package's. That keeps this spec free of the quote tables, which are not designed yet, and it can't miss a change the way a "mark stale" write can.

Items are watched the same way. The package stores a key of the products and quantities it was saved for, and a different key on read means "check again". The order edit code (spec 0028) is left alone, so Shipping never depends on a hook inside OMS.

The limits are the widest of the carriers sold, so the step never refuses a package some service could carry. What one service refuses comes back from the provider with the rates (basis: the carrier pages in References). The warning for a low weight instead of a block is the owner's call of 1 Jan 2027: product weights in the catalog are often wrong, and staff and clients must be able to correct for that.

## Feature design

**Data model sketch** (one migration, slot 0022; confirmed by Ayaz, 1 Jan 2027):

Test lists this migration must extend, in `packages/db/src/schema.test.ts`: `TABLE_CLASSES` gains `package_presets` as class `org` and `packages` as class `client`, and `package_presets` joins the short list of tables whose `client_id` may be empty (beside `outbox`, `user_scopes` and `audit_log`).

`package_presets` (new, Catalog):

| Column | Type | Rule |
| --- | --- | --- |
| `id` | uuid, key | |
| `org_id` | uuid, required | the 3PL. Fixed after create |
| `client_id` | uuid, optional | empty: the shared list. Set: that client's list. Fixed after create |
| `name` | citext, required | 1 to 80 characters, trimmed, one line |
| `kind` | text, required | `box`, `mailer`, `envelope`, `other` |
| `length_in`, `width_in`, `height_in` | numeric(8,2), required | each above 0 |
| `tare_weight_oz` | numeric(10,2), required, default 0 | 0 or more |
| `status`, `archived_at` | `active` or `archived` | the two always agree (a check) |
| `created_at`, `updated_at` | timestamptz | |

- Unique `(id, org_id)`. Foreign key `(client_id, org_id)` to `clients`, and `org_id` to `organizations`.
- Unique on `(org_id, name)` where `client_id` is empty and the row is live. Unique on `(client_id, name)` where `client_id` is set and the row is live.

`skus.package_preset_id` (new, optional): foreign key `(package_preset_id, org_id)` to `package_presets (id, org_id)`, on delete restrict. Added to the column grant of `skus`.

`packages` (new, Shipping):

| Column | Type | Rule |
| --- | --- | --- |
| `id` | uuid, key | |
| `org_id`, `client_id`, `order_id` | uuid, required | foreign key `(order_id, client_id, org_id)` to `orders`. Unique on `order_id` |
| `preset_id` | uuid, optional | foreign key `(preset_id, org_id)` to `package_presets`. Empty for a typed size |
| `preset_name` | text, optional | the name at save. Set exactly when `preset_id` is |
| `length_in`, `width_in`, `height_in` | numeric(8,2), optional | all three or none (a check). Each above 0 |
| `weight_oz` | numeric(10,2), optional | above 0 |
| `weight_source` | text, optional | `products` or `typed`. Set exactly when `weight_oz` is |
| `set_by` | text, required | `hand` or `apply` |
| `items_signature` | text, required | SHA 256 (a fixed length fingerprint) of the order's products and quantities at save |
| `revision` | integer, required | 1 or more |
| `updated_by` | uuid, required | foreign key `(updated_by, org_id)` to `users` |
| `created_at`, `updated_at` | timestamptz | |

- One guard function, used by a trigger on `skus` and on `packages`, refuses (`PK001`) a preset whose `client_id` is set and differs from the row's client.
- The database checks signs and shapes only. The carrier limits live in `packages/domain`, so a new limit needs no migration.
- Left for later: `fulfillment_id` (row 31), `measured` (row 42), several packages per order (drops the unique key on `order_id`).

Relationships: a 3PL has many presets, and a client has many of its own. A preset is the default of many products. An order has at most one package. A package points at one preset at most and keeps its own copy.

**State transitions**: none stored. Readiness is worked out on every read: `size_missing`, `weight_missing` and `items_changed` are the three reasons a package is not ready.

**Pure rules** (`packages/domain/src/packages/`, exported through `@pns/domain/browser`):

- `PACKAGE_LIMITS` and `PRESET_KINDS`.
- `checkPackage(values)`: refuses out of range values, and returns the reasons it is not ready.
- `productsWeight(lines)`: the total in hundredths of an ounce, or unknown.
- `suggestPackage(order)`: AC-7.
- `itemsSignatureText(lines)`: quantities summed per product, sorted by product id, as `id:quantity` joined by commas. A line with no product adds its own line id, so such an order equals no other. `packages/db` hashes this text.
- `applyPackage(source, targets, replaceHand)`: AC-11 and AC-12, as a list of new values and a list of orders left alone with the reason.

**API surface** (under `/api/v1`; answers are shapes in `packages/shared/src/packages.ts`):

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/package-presets` | GET | `clientId` (opt), `includeArchived` (opt; honoured only for holders of `catalog.manage`, ignored for others) | the shared list, plus that client's list, by name, each with its `status`. One answer with no paging: the cap of AC-3 keeps it near 400 live rows | `stock.read` | `404` client out of scope |
| `/package-presets` | POST | `clientId` (uuid or null), `name`, `kind`, `lengthIn`, `widthIn`, `heightIn`, `tareWeightOz` (opt) | the preset | `catalog.manage` | `404`, `409 PRESET_NAME_TAKEN`, `409 PRESET_LIMIT`, `422` |
| `/package-presets/:id` | PATCH | any of `name`, `kind`, the three sizes together, `tareWeightOz` | the preset | `catalog.manage` | `404`, `409 PRESET_ARCHIVED`, `409 PRESET_NAME_TAKEN`, `422` |
| `/package-presets/:id/archive`, `/restore` | POST | none | the preset | `catalog.manage` | `404`; restore: `409 PRESET_NAME_TAKEN`, `409 PRESET_LIMIT` |
| `/skus/:id` (exists, widened) | PATCH | `packagePresetId` (uuid or null) | the product, with `packagePresetId` | `catalog.manage` | `422 PRESET_NOT_USABLE` |
| `/packages/lookup` | POST | `orderIds` (1 to 100) | per order: `found`, `editable`, `saved`, the package values, `revision` (null when not saved), `productsWeightOz` (null when unknown), `itemsSignature`, `problems`, `warnings`, `ready`, `hintPresetIds` | `orders.read` | `422` |
| `/packages` | PUT | `packages`: 1 to 100 of `orderId`, `expectedRevision` (integer or null), `presetId` (uuid or null), the three sizes (all or none), `weight` (`{ source: "products" }`, `{ source: "typed", oz }` or null), `setBy` | per order: `ok` with the saved package, or an error code | `labels.buy` | whole call: `403`, `422`. Per row: `NOT_FOUND`, `ORDER_NOT_READY`, `PACKAGE_CHANGED`, `PRESET_NOT_USABLE`, `PACKAGE_OUT_OF_RANGE` |

The order detail (`orderDetailSchema`, spec 0018) gains `package`: the saved values, `ready` and `problems`, or null. It holds no money, so it is the same for every audience.

No idempotency key: no money or stock moves, and AC-14 makes a repeat safe.

**Audit actions** (added to `packages/shared/src/audit.ts`; two new target types, `package_preset` and `package`):

| Action | Target | Details |
| --- | --- | --- |
| `package_preset.created` | `package_preset` | `kind` (one of `PRESET_KINDS`), `clientList` (true for a client's list, false for the shared list) |
| `package_preset.updated` | `package_preset` | `changedFields`: names among `name`, `kind`, `size`, `tare_weight_oz` |
| `package_preset.archived` | `package_preset` | none |
| `package_preset.restored` | `package_preset` | none |
| `package.saved` | `package` | `orderId` (id), `revision` (the new one, a count from 1), `firstSave` (true or false), `setBy` (`hand` or `apply`), `presetUsed` (true or false), `changedFields`: names among `preset`, `size`, `weight`, `weight_source`; `belowProductsTotal` (true or false, AC-10) |

A row for a client's preset or for a package carries that client in the audit row's own `client_id`. No row holds a preset's name, a size, a weight or an order number. A save of many orders writes one `package.saved` row per order saved, each in that order's own transaction (AC-18). This spec emits no outbox event: nothing consumes one, and rates and buying read the revision.

**Value sourcing**:

| Action | Value | Source |
| --- | --- | --- |
| any | the 3PL, the user, the clients in scope | the session's scope (`withScope`), never the body |
| preset create | the list it joins | body `clientId` (null is the shared list), accepted only when that client is in scope |
| preset create, restore | the count against 200 | live rows of the same list, counted in the same transaction with no lock (a client row can't be locked from a warehouse scope, `AGENTS.md`). Two creates at the same moment may pass the cap by one, which is accepted |
| lookup | products' weight | sum of `skus.weight_oz` times `order_lines.quantity` over live lines (`removed_at IS NULL`); unknown when a live line has no `sku_id` or its product has no weight |
| lookup | the suggested box | `skus.package_preset_id` of the only live line, when its quantity is 1 and the preset is active |
| lookup | `hintPresetIds` | the active default presets of the products on the order's live lines |
| lookup | `itemsSignature` | `itemsSignatureText` of the live lines, hashed |
| lookup | `editable` | `orders.status = 'READY_TO_SHIP'` |
| lookup | `warnings` | `below_products_total` when `weight_oz` is below the products' weight and that weight is known |
| lookup | `problems` | `checkPackage`, plus `items_changed` when `packages.items_signature` differs from the current key |
| save | sizes and `preset_name` with a preset and no typed sizes | the preset's row at save time |
| save | `preset_id` when sizes are typed | kept only if the typed sizes equal the preset's; else empty ("Custom size") |
| save | weight with `source: "products"` | worked out on the server: the products' weight plus the empty weight of the row's preset (0 without one). Unknown stores no weight |
| save | `set_by` | body `setBy`. It only steers AC-12 and carries no permission |
| save | `items_signature`, `updated_by` | the current key; the session's user |
| save | `revision` | the stored one plus 1 on a change; 1 on the first save |
| save | audit `changedFields`, `firstSave`, `presetUsed` | `savePackage`, from the stored row against the new values: `firstSave` when no row existed, `presetUsed` when the saved `preset_id` is set |
| save | audit `belowProductsTotal` | the same comparison as the lookup's warning: the saved weight is below the products' weight and that weight is known |
| preset edit | audit `changedFields` | the writer, from the stored row against the new values; the three sizes count as the one name `size` |
| step 1 | "Ship from" | `warehouses.name` of `orders.warehouse_id` |
| product form | the presets offered | `GET /package-presets?clientId=` with the product's client |
| screens | pounds and ounces | `splitWeight` and `joinWeight` (`apps/web/lib/skus.ts`) |

**Screens** (look and parts from `design.md`, specs 0008 and 0011; the layout is the builder's):

- **Fulfillment drawer**, titled "Configure shipment". Step 1, Orders: the selected orders with number, item count and ship from warehouse, and those left out because they are not Ready to ship. Step 2, Package: Preset (a searchable list), Length, Width, Height, Weight (lb), Weight (oz), "Apply to selected orders" when more than one is selected, and the list of orders with each one's state (Ready, Needs a size, Needs a weight, Check the package). Clicking an order edits that one. The one main button is "Save package". Rows 26 and 31 add the Rates and Review steps and rename the button "Get shipping quotes".
- **Order drawer**: a read only Package part: the preset's name or "Custom size", the sizes, the weight in pounds and ounces, and the state.
- **Package presets page** (`/settings/package-presets`): a chooser between the shared list and one client, a table (name, kind, size, empty weight, status), and a dialog for new and edit. Main button: "New preset".
- **Product form**: "Default package" in the Shipping group.
- A product's handling flags show as plain text in step 2. No rule reads them.

**Key invariants**:

- `savePackage` (in `packages/db`) is the only writer of `packages`. It locks the order row first, then the package row.
- A package never changes while its order is not Ready to ship.
- The revision never goes down and never skips.
- A saved package never reads a preset for its values.
- A preset and the rows that point at it belong to the same 3PL, and a client's preset only to rows of that client.
- Shipping writes nothing in `orders`, `order_lines` or `skus`.

**Security model**:

| Role | Presets: read | Presets: write | A package: read | A package: save |
| --- | --- | --- | --- | --- |
| `admin` | all of the 3PL's | all | every order of the 3PL | yes |
| `finance` | all | no | every order | no |
| `supervisor` | shared list, and lists of clients in its warehouses | the same ones | orders in its warehouses | yes |
| `operator` | as supervisor | no | orders in its warehouses | yes |
| `client_admin` | shared list, and its own clients' lists | no | its own orders | yes, once the main session's policy PR adds `labels.buy` |
| `client_viewer` | as `client_admin` | no | its own orders | no |

- `package_presets`: row level security on, in the same migration. Read: `org_id = app.org_id()` and (`client_id` is empty or `app.client_visible(client_id)`). Insert and update: the same, and not `app.viewer_is_client()`. Grants to `pns_app`: select, insert, and update of `name`, `kind`, the three sizes, `tare_weight_oz`, `status`, `archived_at`. No delete.
- `packages`: row level security on. One policy: `org_id = app.org_id()` and `app.client_visible(client_id)`, as `orders` has it. Grants: select, insert, and update of every column but `id`, `org_id`, `client_id`, `order_id`, `created_at`. No delete.
- This migration runs after spec 0032's (slot 0021), whose catalog test asks every table `pns_app` can write to be closed to a platform scope or to be on its allow list (spec 0032 AC-6). No platform command writes a preset or a package, so both tables get the `_no_platform_insert` and `_no_platform_update` policies in this migration.
- A supervisor limited to one warehouse may edit the shared list that other warehouses use (confirmed by the owner). Saved packages are not touched by that (AC-17).
- No carrier cost, markup or customer detail is stored or shown here. Audit rows hold ids, counts, flags and field names.

**Configuration required**: none.

**Critical test scenarios**:

- An admin makes "Small carton" in the shared list and a "Brand mailer" for client A. A user of client B sees the first and never the second, by list and by id, verifies **AC-1**, **AC-2**, **AC-20**.
- A second preset of the same name in the same list is refused, in another list it is accepted, and after an archive the name is free again, verifies **AC-3**, **AC-4**.
- A product of client A refuses a preset of client B through the route, and through a direct write as `pns_app`, verifies **AC-5**.
- An order of one unit of a product with a default preset opens filled in, and the same product with a quantity of 2 opens with a hint only, verifies **AC-6**, **AC-7**.
- 1 lb 4.5 oz is stored as 20.5 and read back as 1 and 4.5, verifies **AC-8**.
- 151 lb, a 109 in side, and 60 by 30 by 30 in are each refused. A package with a size and no weight saves and is not ready, verifies **AC-9**.
- A weight below the products' total saves for an operator and for a client admin, with the warning and the flag in the audit row, verifies **AC-10**, **AC-21**.
- Three orders, two with the same items: apply gives all three the box and only the twin the weight. An order saved by hand is listed and left alone until "Replace these too", verifies **AC-11**, **AC-12**.
- Two saves from revision 1 with different values: the second gets `PACKAGE_CHANGED`. The same save sent twice answers ok twice and leaves revision 2, verifies **AC-13**, **AC-14**.
- After an item edit (spec 0028) the package reads "Check the package", and a new save clears it, verifies **AC-15**.
- A save for an order on hold answers `ORDER_NOT_READY`, and 100 rows with one bad row save 99, verifies **AC-16**, **AC-18**.
- Renaming and resizing a preset leaves a saved package as it was, verifies **AC-17**.
- An operator sees "Ship" and a finance user does not. The step passes axe, verifies **AC-19**, **AC-20**.

## Build plan

1. The migration (slot 0022): both tables, the column on `skus`, the guard, row level security and grants, the two policies per table that close them to a platform scope, with the schema files, `TABLE_CLASSES`, `package_presets` on the nullable `client_id` list of `schema.test.ts`, and the catalog test of `rls.test.ts`, satisfies **AC-2**, **AC-3**, **AC-4**, **AC-5**, **AC-17**, **AC-20**.
2. The pure rules in `packages/domain` with unit tests, exported through `@pns/domain/browser`, and the shared shapes in `packages/shared/src/packages.ts`, satisfies **AC-6**, **AC-7**, **AC-9**, **AC-10**, **AC-11**, **AC-12**, **AC-15**.
3. The thin thread for one order: `savePackage`, the lookup and save routes, the audit action `package.saved`, and the drawer with both steps for a single order and typed sizes, satisfies **AC-8**, **AC-9**, **AC-10**, **AC-13**, **AC-14**, **AC-15**, **AC-16**, **AC-19**, **AC-21**.
4. Presets end to end: the writers, the five preset routes, the four `package_preset` audit actions, `package_preset_id` in `SKU_CHANGED_FIELDS`, the presets page, the preset picker in the step, and the product form field with the widened product edit, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-4**, **AC-5**, **AC-6**, **AC-7**, **AC-17**, **AC-21**.
5. Many orders: the bulk bar entry, apply, the list of orders set by hand, and an answer per row, satisfies **AC-11**, **AC-12**, **AC-18**, **AC-19**.
6. The Package part of the order drawer, the role and isolation tests for every route, and the browser tests, satisfies **AC-19**, **AC-20**.

**The split into two PRs** (it replaces the earlier suggested split):

- **PR 1, all the server work, two key.** Tasks 1 and 2, and the server half of tasks 3 to 6: `savePackage` and the preset writers, all seven routes, the five audit actions, the many orders save with an answer per row, the `package` part of the order detail, and the role and isolation tests for every route. It holds the migration, slot 0022, and touches nothing under `apps/web`.
- **PR 2, `apps/web` only.** The screen half of tasks 3 to 6: the fulfillment drawer with both steps, the preset picker, the presets page, the product form field, the bulk bar entry, the Package part of the order drawer, and the browser tests. No migration. It merges after the main session's policy PR, so a client admin can save.
- **Built before the slot (allowed now, as a draft PR)**: task 2 only. It has no migration. Until slot 0022 opens it touches nothing under `packages/db/`, `apps/` or `packages/domain/src/skus/`, no registry (audit, events) and no package file.

## Consequences

**Positive**:

- One place says what a valid package is. Rates, buying and the pack station can't each grow their own rule.
- Edits for 100 orders survive a reload, and two people can't silently overwrite each other.
- A preset can be changed freely: nothing already saved moves.

**Negative / tradeoffs**:

- Nothing stops a weight that is too low. A carrier correction after purchase lands on Pack and Ship's account, and no feature passes it on.
- An order that needs two boxes can't ship through the app in Phase 2.
- The saved weight is a copy. A product weight fixed later in the catalog does not change packages already saved; only the warning of AC-10 can show it.
- `package_presets` is the first tenant table whose `client_id` may be empty, so its policy differs from every other table's and needs its own isolation tests.
- Until rates exist, the drawer ends at "Save package".

**Neutral**:

- `packages` hangs on the order for now, which differs from `ARCHITECTURE.md` section 7 until row 31 adds `fulfillments`.
- FedEx's limits were not checked against a FedEx page. The limits here equal UPS's, which are the widest confirmed.

## Follow-up

- [ ] The main session's policy PR: add `client_admin` to `labels.buy`, after Phase 1's exit check and before PR 2 of this spec. Until then AC-19 and the save work for staff only, and the client test of AC-10 waits.
- [ ] Row 26 (rates): refuse a package that `checkPackage` calls not ready, store the package's revision on each quote, take the limits per service from the provider, and rename the step's button.
- [ ] Row 31 (buy one label): create `fulfillments` and `packages.fulfillment_id`, compare the quote's revision with the package's inside the claim, and keep the package fixed once the order is Processing.
- [ ] Spec 0029 (markup): dimensional weight reads the three sizes of `packages`; this spec stores no billable weight.
- [ ] Row 36 (bulk): the claim and bulk buying, on top of `applyPackage` and the save for many orders.
- [ ] Row 42 (pack station): the blueprint's "Verify measured weight at pack" and a `measured` mark.
- [ ] Phase 4 (SKU groups): reuse `itemsSignatureText` for the stored item signature.
- [ ] Scope: add a row for carrier weight corrections after purchase. Nothing in the app limits that risk now.
- [ ] Scope: several packages per order, and carrier flat rate packaging (after the provider's docs are read in row 26; `kind` is ready for it).
- [ ] Before a FedEx service is sold: check its size and weight limits against FedEx's own page.
- [ ] `/sync`: `ARCHITECTURE.md` section 7 (`packages` keyed by order for now, `package_presets` with two lists), and scope row 30 names Alif, so this spec goes on his list (ADR 0006).

## References

**Project sources** (verifiable, in this repo):

- `docs/blueprint.md`, slide 10 (the Package step) and slide 14 (a product's package preset)
- `ARCHITECTURE.md` sections 7 and 9
- `CLAUDE.md`: module ownership, rules 8, 9 and 10, the conventions for ounces and inches
- ADR 0007 (clients buy labels themselves; several warehouses per 3PL; items 15 and 16 of 1 Jan 2027)
- `docs/reviews/2027-01-01-phase-2-wave-a-plan.md` (edits P1 to P5, conflicts C5 and C16, the migration slots) and spec 0032 AC-6 (tables closed to a platform scope)
- Spec 0014 (products; hands `package_preset_id` to this feature), spec 0028 (live lines, item edits), spec 0018 (the order drawer)
- `docs/scope/deferred.md` (USB scale) and `docs/scope/warehouse.md` row 42 (weight typed by hand at launch)
- `packages/domain/src/policy/table.ts` (`catalog.manage`, `labels.buy`, `stock.read`, `orders.read`)

**Practices & standards**:

- Optimistic concurrency with a version counter (a save names the version it saw)
- Copy on save, so history does not change when a template does
- Archive with `archived_at`, never delete

**Links** (web verified on 31 Dec 2026):

- USPS Ground Advantage, 70 lb and 130 in of length plus girth: https://www.usps.com/ship/ground-advantage.htm
- USPS Postal Explorer, Quick Service Guide 201e: https://pe.usps.com/text/qsg300/q201e.htm
- UPS, shipping dimensions and weight (150 lb, 108 in, 165 in): https://developer.ups.com/us/en/support/shipping-support/shipping-dimensions-weight
