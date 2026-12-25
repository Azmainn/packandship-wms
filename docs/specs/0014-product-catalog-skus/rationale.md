# 0014. Product catalog (SKUs): rationale

The build spec is [index.md](index.md). This file holds the why: the problem, the options, the reasoning, the decision log and the references. A build does not need it.

## Context

Phase 1 turns orders from three sources into one record that reaches Ready to Ship. Every order line must point at a product the warehouse knows: what it is called, how it is scanned, what it weighs. Today the `skus` table exists (spec 0002) but nothing can fill it: there is no endpoint, no screen and no permission for it, and the Inventory nav item is a placeholder.

The forces at play:

- **Tenancy.** A product belongs to one client. Two brands may use the same SKU code, and one brand must never see another's products. The wall is row level security (spec 0003), and warehouse staff act from a scope that lists their warehouse's clients.
- **What the sources ask for.** Issue #5, the blueprint (slide 14) and `ARCHITECTURE.md` section 7 list: SKU unique per client, name, photo, several barcodes, dimensions in inches, weight in ounces, a package preset, handling flags, reorder level and safety stock. Spec 0002 built a first cut with one barcode column and none of the last four.
- **Neighbours not built yet.** Stock (14), reservations (18), sales channel mapping and photos (23, Shopify first) and package presets (30) each own a part of that list. Features 16 and 22 need a product to pick. Whatever 13 builds must leave each of them a clean place to attach, and must not decide their rules for them.
- **Rules already in force.** The app login cannot delete business rows (owner, 20 Dec 2026). Lists of allowed values are written once. Every business change writes an audit row and, where others care, an event (spec 0006). Every route carries one action from the central table (spec 0005). Migrations are forward only, one open at a time, and any migration is a two key change (ADR 0006).
- **Sales channels.** Shopify is only the first channel; Walmart, Etsy, Amazon and others come later (owner, 25 Dec 2026). So the catalog must not be shaped around one channel. Its limits still have to be wide enough for the first one: Shopify's variants moved to several barcodes each (up to 20, 255 characters, API version 2026-10), and Shopify documents no hard limit on the SKU text. A narrower limit here would make feature 23 drop data.
- **No file storage yet.** Object storage is decided (ADR 0003) but nothing in the code uses it, so a photo upload would be a new integration.

Not deciding means features 16, 18, 22 and 23 each invent their own way to create products, and the single barcode column gets baked into scans and imports.

## Options considered

### Option 1: a thin catalog on the existing table, barcodes in a child table (chosen)

Create, read, search and edit on `skus`, with `sku_barcodes` for the barcodes and three new columns for flags and the two stock numbers. One new action. One screen. Photos, archive, stock, mapping, presets and import are left to their owners.

**Pros**:
- The smallest change that gives every later feature a product to point at.
- The database holds the rules that matter: one code per client, one live barcode per client, a product never moves client.
- Our own barcode limits are wide enough for Shopify's, the first channel, and each barcode is one row that a scan can look up by index.

**Cons**:
- It drops a column spec 0002 created, which spec 0002 said later features would not do.
- A second table and a "replace the list" edit are more code than one column.
- Removed barcodes stay as rows for good, because the app login cannot delete.

### Option 2: keep one table, barcodes as a text array on `skus`

Add `barcodes text[]` beside the other new columns and keep everything on one row.

**Pros**:
- No second table, no join, the simplest edit.
- No "removed" rows to carry.

**Cons**:
- Postgres cannot hold "this barcode is used once per client" across rows of an array column with a plain constraint. It would need a trigger, or the rule would live only in the app, where two requests at once can break it.
- A scan lookup by barcode needs a GIN index and still cannot tell which product won a race.
- No history of which barcode was once on which product, which matters when tracing a wrong scan.

### Option 3: the full catalog now

Everything the scope row names in one go: archive and restore, a photo upload to object storage, package presets, and a product import from a file.

**Pros**:
- One pass over the screen and the form.
- A client with no connected sales channel gets photos and a fast way in.

**Cons**:
- Archive needs rules about stock on hand and open orders, which features 14 and 15 are still designing. Building it now means guessing their rules.
- The upload pulls the first object storage integration (bucket per environment, signed links, type and size checks, new variables in both Render files) into a slice that does not need it.
- Presets belong to feature 30 by the owner's own boundaries. The slice would roughly double and block wave 2.

### Option 4: no catalog screen, products arrive only from a sales channel

Skip the screen and let feature 23 create products from variants.

**Pros**:
- Nothing to build in wave 1.

**Cons**:
- Manual and CSV orders (features 16 and 22, wave 2 and 4) would have no product to map to, and they come before the first channel connection (Shopify) in the build order.
- Weight, size, flags and safety stock, which a sales channel does not hold or holds only in part, would have no home.

## Rationale

Option 1 wins on the forces above. The neighbours are not built, so the catalog has to be small and has to stop where another feature's rules begin: that rules out Option 3. Manual orders come before the first channel connection in the build order (ADR 0006), so products need their own way in: that rules out Option 4.

Between a child table and an array, the deciding force is that the database, not the app, must hold "one live barcode per client". Staff write from scopes that overlap, and scans will later resolve a barcode to exactly one product; a rule that two requests at once can break is not a rule. A partial unique index on a child table holds it with no trigger. The cost is the dropped column. It is acceptable now and only now: nothing reads it, every environment holds made up data, and the copy keeps what is there.

The "no delete" rule then shapes removal: a timestamp, with the unique index over live rows only. This is the one place the spec keeps a removed row around, and it does so because the rule is the owner's and because the trail is useful, not out of habit.

The permission is new because none fits: `stock.work` belongs to floor work that operators do, and `clients.manage` is admin only. Reads reuse `stock.read`, which all six roles hold and which already gates the Inventory nav item, so no second read action is needed.

Photos and archive are left out on the owner's answers, and both for the same reason: each depends on something that does not exist yet (file storage, the stock and order rules).

## Decision log

### Owner answers (Ayaz, 25 Dec 2026)

| # | Question | Answer |
| --- | --- | --- |
| A1 | Who may add and edit products? | Admin and supervisor. Everyone else reads. |
| A2 | Which handling flags? | Five: Fragile, Liquid, Hazmat (ground only), Ships in its own box, Adult signature required. |
| A3 | Photos added by hand now? | No. Photos come from the sales channel connection, Shopify first, with feature 23. (The card read "Shopify only"; the owner then confirmed that Shopify is only the first channel.) |
| A4 | Archive in this slice? | Later, after feature 14. |
| Model | The data model as drafted, including the drop of `skus.barcode` after the copy | "Yes, that matches." |

Decided earlier and built on, not asked again (ADR 0006): Phase 1 has started; stock control is the default and shipping only is a switch per client; Shopify is built on a dev store first, and is only the first channel; one migration open at a time; a migration is a two key change.

### Recommended calls (all stand; runner up after the semicolon)

1. New action `catalog.manage`, meant to cover variant mapping (23) and package presets (30) later; `skus.manage`. Reads reuse `stock.read`; a new `skus.read`.
2. Barcodes in a child table `sku_barcodes`, the single column copied then dropped; a text array on `skus`.
3. Removing a barcode sets `removed_at`; a `DELETE` grant on this one table.
4. Up to 20 barcodes per product, 255 characters each: our own limit, chosen so that Shopify's fits; 10 by 64.
5. A barcode is unique per client among live rows (spec 0002 already set "per client"); not reopened.
6. Only SKU code and name are required; weight required.
7. SKU code: trimmed, 1 to 255 characters, unique per client ignoring letter case, editable with an audit row; fixed after create.
8. Length, width and height together or not at all; each free.
9. `safety_stock` whole number, never null, default 0; `reorder_level` whole number or empty; both stored and shown only.
10. Handling flags as a text array checked against the fixed list; one boolean column per flag.
11. Column grant on `skus` so a product never moves client; the policy on `skus` stays `FOR ALL`.
12. API in `apps/api/src/skus/`: list (filters `clientId`, `q`), get, create, edit. Search by "contains" on code and name plus exact barcode; a trigram index now.
13. No idempotency key on create; the unique code answers `409`.
14. Edit sends changed fields, last write wins; a version check.
15. Products may be added to an onboarding, active or paused client, not an archived one; the client row is read without a lock.
16. Audit actions and events `sku.created` and `sku.updated`, events with no route yet; no events until a consumer exists.
17. `/inventory` is the Products list with a drawer and one main action, no dead tabs; all four blueprint tabs as placeholders.
18. Weight typed as pounds and ounces, stored as ounces; ounces only.
19. `imageUrl` returned, never accepted.
20. References: project sources plus the Shopify pages checked on 25 Dec 2026.

### Data model confirm

Shown in round 1 and confirmed by the owner as drafted (25 Dec 2026). The only values filled in afterwards are the five stored flag names, which follow answer A2.

### Conflicts found and their fixes

| Conflict | Fix |
| --- | --- |
| Spec 0002 says later features "only add tables and nullable columns"; several barcodes means dropping `skus.barcode`. | Dropped after a copy, confirmed by the owner. Spec 0002 gets a note at `/sync`. |
| The drop ships in the same deploy as the new code, while the old version may still run. | Safe today: the version before has no query on `skus` (searched `apps/` and `packages/` outside tests, 25 Dec 2026). AC-10 makes the builder repeat the search, and split the drop only for code that names `skus.barcode` or selects every column of `skus`. A read of other columns, such as the `skus.status` read of spec 0013, does not force a split (plan check, conflict 2). |
| Scope row 13 names Alif; issue #5 and ADR 0006 put it in Ayaz's lane. | ADR 0006 is followed. The row is flagged for `/sync`. |
| Scope row 13 lists photo, package preset and "the photo shows wherever the SKU appears". | Photo by hand and presets belong to 23 and 30 (owner's boundaries and answer A3). The photo part is met by AC-12: every place this feature shows a product uses `ProductPhoto`. The row's text is flagged for `/sync`. |
| ADR 0001 item 7 reads as "the photo is Shopify's link"; `ProductPhoto` and ADR 0003 assume our own storage with signed links. | Not this feature's call. It stays neutral (`image_url` untouched) and feature 23 decides, for Shopify first and in a way a later channel can follow. |
| Spec 0002 names features 13 and 23 for SKU mappings. | The owner's boundary gives `sku_mappings` to 23. |
| `ARCHITECTURE.md` and the blueprint on this feature. | They agree. The blueprint does not list safety stock on the product; `ARCHITECTURE.md` section 7 does, and feature 18 needs it. |

### Plan check (moderator, 25 Dec 2026)

The wave 1 plan check (`docs/reviews/2026-12-25-wave-1-plan.md`) read specs 0013, 0014 and 0015 together. What it changed here, all applied:

1. **AC-10 was too coarse** (conflict 2). "Any running code reads `skus`" would have forced a needless extra migration once spec 0013 reads `skus.status`. The test is now: code that names `skus.barcode`, or that selects every column of `skus`. One point added to the finding: in Drizzle a `returning()` or a relational query with no column list also names every column, and a write of `barcode` counts as well as a read, so AC-10 lists those too.
2. **Channel wording.** Shopify is only the first channel (owner). The barcode limits are stated as our own, chosen so that Shopify's fit; photos come "from the sales channel connection, Shopify first". No table, field or endpoint changed: none of them named a channel.
3. **`SKU_STATUSES`** moves from the db schema to `packages/domain/src/skus/`, beside `HANDLING_FLAGS`. The answer shape in `packages/shared` needs the list and cannot import it from the db package, so this is also what the code needs.
4. **Merge order.** This PR takes migration slot 2 (after slice 1 of spec 0013, so migration 0010), or slot 1 under the swap rule (0009). The number is still taken only when the PR is ready.

Nothing in the plan check was refused.

### Added while writing (for the owner to confirm)

Small calls made while turning the answers into a spec. Each can be overruled as an update to the spec.

1. Stored flag values: `fragile`, `liquid`, `hazmat`, `own_box`, `adult_signature`.
2. Number limits: weight above 0 and up to 9,999.99 oz; each dimension above 0 and up to 999.99 in; reorder level and safety stock 0 to 1,000,000; more than 2 decimal places is refused, not rounded.
3. Name up to 200 characters; search text up to 100.
4. Database checks on the length of `sku` and `name`, so the limits hold for writers other than this API.
5. One answer shape for the list and for one product (it is small, and the product picker of feature 16 needs the same fields).
6. `BARCODE_TAKEN` names the product that holds the barcode (`skuId`). It is always a product of the same client, so the caller may see it.
7. The list leaves out products of archived clients; an edit of such a product answers `409 CLIENT_ARCHIVED`; an edit of an archived product answers `409 SKU_ARCHIVED`.
8. An edit that changes nothing writes no audit row and no event.
9. On edit, the three dimensions are sent together, so the rule can be checked on the request alone.
10. The column grant on `skus` includes `image_url`, `status` and `archived_at`, so features 23 and 14 need no grant change for their own writes.
11. The Client column shows only when no single client is picked in the sidebar.
12. A product's barcodes are listed by the time they were added, then by their text. Barcodes saved together share a time, so no barcode is marked as the main one; the table shows the first of that order.
13. A save with no answer in 30 seconds leaves the form open and sends nothing again by itself; a second create then answers `409 SKU_CODE_TAKEN` if the first had landed.
14. Reorder level and safety stock always show in the form, with one hint line, also for a shipping only client (the web does not know the client's mode from `/me/context`, and the values keep if the mode changes).

## Evidence: what exists and what is missing

| Thing | State on 25 Dec 2026 |
| --- | --- |
| `skus` table | Exists (`packages/db/src/schema/catalog.ts`, migration 0000): `sku` citext, `name`, one `barcode`, `image_url`, weight and three dimensions, `status`, `archived_at`; unique `(client_id, sku)`; partial unique `(client_id, barcode)`. Row level security `FOR ALL` by client in scope; grants `SELECT, INSERT, UPDATE`. |
| Code that reads or writes `skus` | Only tests in `packages/db` (`schema.test.ts`, `rls.test.ts`). Nothing in `apps/api`, `apps/worker`, the seed or `packages/shared`. |
| Permission for product writes | None in `packages/domain/src/policy/table.ts`. `stock.read` is held by all six roles and gates the Inventory nav item. |
| Inventory screen | `apps/web/app/(app)/inventory/page.tsx` is a `PlaceholderPage`. |
| `ProductPhoto` | Exists (`apps/web/components/app/product-photo.tsx`), 40 and 64 px, neutral tile when empty or broken. |
| Pattern to copy | `apps/api/src/clients/` (thin controller, one service, shared Zod shape, keyset cursor, audit and event in the transaction) and its web side (`clients-panel.tsx`, `client-drawer.tsx`, `new-client-dialog.tsx`, `lib/clients.ts`). |
| Object storage | Decided (ADR 0003), not in the code: no package, no variables besides the backup ones. |
| Locking reads of `clients` | Return no rows from a scope that lists clients (spec 0009, migration 0007), so the client check here is a plain read. |

## References

**Project sources** (in this repo):
- `docs/scope/oms-core.md`, row 13; GitHub issue #5 (first slice)
- `ARCHITECTURE.md` section 6 (roles, navigation), section 7 (Catalog, Channels, stock rules); `docs/blueprint.md` slides 14 and 15
- Spec 0002 (data model v0: `skus`, no deletes, citext), spec 0003 (row level security, grants), spec 0005 (permission table, `@Can`, `404` for out of scope), spec 0006 (audit and events), spec 0008 and `design.md` (shell, DataTable, DetailDrawer, ProductPhoto), spec 0009 (the clients pattern, locking reads)
- ADR 0001 item 7 (photos from Shopify), ADR 0003 (object storage), ADR 0006 (Phase 1 answers, lanes, merge and migration rules)
- `AGENTS.md` (endpoint, list, audit and web conventions); `CLAUDE.md` rules 9, 10 and 13

**Practices & standards**:
- Uniqueness held by the database (a partial unique index), not by an application check
- Archive with a timestamp in place of delete, with uniqueness over live rows only
- Deny by default authorization from one central table
- Expand and contract for schema changes: drop a column only when no running version reads it
- Keyset paging for every list

**Links** (checked 25 Dec 2026):
- Shopify developer changelog, "Variants now support multiple barcodes" (up to 20 barcodes per variant, 255 characters each, API version 2026-10): https://shopify.dev/changelog/posts/product-variant-barcode-is-being-replaced-by-barcodes
- Shopify Help Center, SKU formats (guidance only, no hard limit on length): https://help.shopify.com/en/manual/products/details/sku
