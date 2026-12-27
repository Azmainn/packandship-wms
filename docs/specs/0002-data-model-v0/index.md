# 0002. Data model v0: tenancy, stores, SKUs and orders

**Date**: 2026-12-20
**Status**: In Progress

## Summary

This spec sets the first database tables every later feature builds on: the operator (organization), its warehouses, clients, users and their scopes, stores, SKUs, orders and order lines, plus four platform tables (settings, idempotency keys, the outbox and processed events). Every tenant row carries `org_id`, and every client owned row also carries `client_id`. Composite foreign keys (a link that checks the tenant columns too) make it impossible in the database to attach one client's order to another client's store. For building, it means one reviewed SQL migration, a matching Drizzle schema, a seed, and tests that prove the rules hold. Later features only add tables and nullable columns, never break these.

## Requirements

**User stories**:
- As a developer building any later feature, I want the core tables, keys and conventions in place so that I add my tables without reshaping these.
- As Ayaz (reviewer of money, stock and data), I want tenant columns and cross tenant links enforced by the database so that a bug in app code can't mix two clients' data.
- As the operator, I want one client (a brand) to own several stores that share one SKU list and stock, so that a brand selling on two Shopify shops keeps one true count.

**Acceptance criteria**:
- **AC-1**: On an empty Postgres 16 database, `pnpm db:migrate` creates every table in the data model below; running it a second time changes nothing.
- **AC-2**: Every tenant table has `org_id uuid NOT NULL`; every client owned table (`stores`, `skus`, `orders`, `order_lines`) also has `client_id uuid NOT NULL`. A test reads the catalog (`information_schema`) and fails if a table in the tenant list misses either column, or if a new table is added without being classified as tenant, client owned or global.
- **AC-3**: The database rejects a cross tenant link: an order whose `store_id` belongs to another client, an order line whose order belongs to another client, a SKU or store under a client of another org, and a user scope pointing at another org's client or warehouse each fail with a foreign key violation.
- **AC-4**: Duplicates are rejected by unique constraints: the same `(store_id, source_id)` order twice; the same SKU code twice for one client, ignoring letter case; the same Shopify shop domain on two stores; the same email on two users, ignoring letter case.
- **AC-5**: The database enforces the conventions: order line `quantity > 0`; weights and dimensions `>= 0`; every status column accepts only its listed values; all times are `timestamptz`; `updated_at` changes on every update through a trigger.
- **AC-6**: A customer's name, company, street lines, city, region, postal code, email and phone are stored only as ciphertext (AES-256-GCM, with the key id in the value); the app reads them back with the right key, still reads values written under an older key after rotation, and a raw `SELECT` never shows a plain value. Only `ship_to_country` stays plain.
- **AC-12**: Staff can still find an order by customer: an exact match on any whole word of the name or the company (`smith` finds "Jane Smith"; the company since spec 0020), the full email, the phone digits, the postal code or the city, using keyed hash (blind index) columns. The hash columns never hold plain text, and the same value in two orgs hashes differently.
- **AC-7**: Manual and CSV orders get a number `PS-000001`, `PS-000002`, … unique per organization; 50 orders created at the same time get 50 distinct, gap free numbers. Shopify orders keep the store's own order name (for example `#1001`).
- **AC-8**: `pnpm db:seed` creates one organization (found again by its unique `slug`) with its default warehouse "Pack and Ship", its settings rows and its `order_number` counter at 0; running it again creates nothing new and does not reset the counter.
- **AC-11**: Importing the same CSV file twice, or retrying the same manual create with the same idempotency key, creates each order once: the repeat hits the `(store_id, source_id)` unique key and returns the existing order, and no order number is used up by the repeat.
- **AC-9**: The Drizzle schema in `packages/db/src/schema` matches the migration SQL: `drizzle-kit generate` produces no new migration in CI, and the forward only check passes.
- **AC-10**: Platform tables hold their guarantees: an outbox row's id is its event id and is unique; `processed_events` rejects a second `(consumer, event_id)`; `idempotency_keys` rejects a second `(org_id, command, key)`.

## Decision

**Chosen option**: Option 2: Tenant columns on every row, enforced with composite foreign keys (see [rationale.md](rationale.md)).

One shared schema; `org_id` on every tenant table and `client_id` on every client owned table; each parent exposes a unique `(id, org_id)` or `(id, client_id, org_id)` key that children reference, so tenant consistency is a database guarantee and Row Level Security (feature 5) can filter on columns that are always present.

**Implementation skills**: `supabase-postgres-best-practices` (`supabase/agent-skills`, `.agents/skills/supabase-postgres-best-practices/`) · `nestjs-data` (`nestjs/agent-skills`, `.agents/skills/nestjs-data/`)

## Feature design

### Conventions (all tables)

- **Keys:** `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`.
- **Time:** `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()` kept current by one shared trigger function `set_updated_at()`. Append only tables (`outbox`, `processed_events`) have no `updated_at`.
- **Status columns:** `text` with a `CHECK (status IN (...))`, not Postgres enum types (forward only migrations can widen a CHECK in one statement; an enum value can never be removed).
- **Case-insensitive text:** emails, SKU codes and shop domains use the `citext` extension.
- **Units:** weights in ounces `numeric(10,2)`, dimensions in inches `numeric(8,2)`, money as `integer` cents plus `currency char(3)` (no money columns in v0), percentages as basis points `integer`.
- **No deletes:** clients, stores, SKUs and users are archived (`status = 'archived'`, `archived_at timestamptz`), never deleted. Orders are never deleted. Foreign keys use `ON DELETE RESTRICT`.
- **Encrypted columns:** `text` holding `v1:<key id>:<base64 iv|tag|ciphertext>`; name ends in `_enc`.
- **Blind index columns:** HMAC-SHA256 with `DATA_INDEX_KEY`, keyed per org (`HMAC(key, org_id || ':' || field || ':' || normalized value)`), stored as base64 `text` (or `text[]` for word tokens); name ends in `_bidx`. Normalization: lowercase, trim, strip accents; phone keeps digits only; postal code keeps the first 5 digits for US.

### Data model sketch

Tenant classes: **global** (no tenant columns), **org** (`org_id`), **client owned** (`org_id` + `client_id`).

| Table | Class | Columns (beyond id and timestamps) | Keys and constraints |
|---|---|---|---|
| `organizations` | global | `slug citext NOT NULL`, `name text NOT NULL`, `status text` (`active`, `suspended`) | the tenant root; unique `slug` (the natural key the seed upserts on, e.g. `pack-and-ship`) |
| `org_settings` | org | `org_id`, `key text`, `value jsonb NOT NULL`, `updated_by uuid NULL → users` | PK `(org_id, key)`; keys listed in `packages/shared` with Zod schemas and defaults (first key: `live_bulk_labels_enabled`, default `false`) |
| `org_counters` | org | `org_id`, `name text`, `value bigint NOT NULL DEFAULT 0` | PK `(org_id, name)`; `order_number` is the first counter |
| `warehouses` | org | `org_id`, `code citext NOT NULL`, `name text NOT NULL`, `is_default boolean NOT NULL DEFAULT false`, `address jsonb NULL`, `timezone text NOT NULL DEFAULT 'America/New_York'`, `status` (`active`, `archived`), `archived_at` | unique `(org_id, code)`; unique `(id, org_id)`; partial unique `(org_id) WHERE is_default` (one default per org) |
| `clients` | org | `org_id`, `warehouse_id NOT NULL`, `code citext NOT NULL` (short, for exports), `name text NOT NULL`, `status` (`onboarding`, `active`, `paused`, `archived`), `shipping_only boolean NOT NULL DEFAULT false`, `return_address jsonb NULL`, `archived_at` | FK `(warehouse_id, org_id) → warehouses (id, org_id)`; unique `(org_id, code)`; unique `(id, org_id)` |
| `users` | org | `org_id`, `email citext NOT NULL`, `name text NOT NULL`, `role text NOT NULL` (`admin`, `finance`, `supervisor`, `operator`, `client_admin`, `client_viewer`), `status` (`invited`, `active`, `disabled`, `archived`), `archived_at` | unique `(email)` across the platform (one login per email); unique `(id, org_id)`; feature 6 links Better Auth's user here |
| `user_scopes` | org | `org_id`, `user_id NOT NULL`, `warehouse_id NULL`, `client_id NULL` | exactly one of `warehouse_id`, `client_id` is set (CHECK); FKs `(user_id, org_id) → users`, `(warehouse_id, org_id) → warehouses`, `(client_id, org_id) → clients`; unique `(user_id, warehouse_id)`, `(user_id, client_id)`. A client user may hold several client scopes |
| `stores` | client owned | `org_id`, `client_id`, `channel text NOT NULL` (`shopify`, `manual`), `name text NOT NULL`, `shop_domain citext NULL`, `status` (`active`, `paused`, `disconnected`, `archived`), `last_synced_at timestamptz NULL`, `archived_at` | FK `(client_id, org_id) → clients (id, org_id)`; unique `(id, client_id, org_id)`; partial unique `(shop_domain) WHERE shop_domain IS NOT NULL`; CHECK `channel <> 'shopify' OR shop_domain IS NOT NULL`; partial unique `(client_id) WHERE channel = 'manual'` (one manual store per client). Every client gets one `manual` store ("Manual and CSV") when created; CSV imports land there. Credentials columns arrive with feature 23 |
| `skus` | client owned | `org_id`, `client_id`, `sku citext NOT NULL`, `name text NOT NULL`, `barcode text NULL`, `image_url text NULL`, `weight_oz numeric(10,2) NULL`, `length_in`, `width_in`, `height_in numeric(8,2) NULL`, `status` (`active`, `archived`), `archived_at` | FK `(client_id, org_id) → clients`; unique `(client_id, sku)`; partial unique `(client_id, barcode) WHERE barcode IS NOT NULL`; unique `(id, client_id, org_id)`; CHECKs `>= 0`. Shared by all the client's stores; stock, presets, reorder levels and channel mappings come later (features 13, 14, 23) |
| `orders` | client owned | `org_id`, `client_id`, `store_id NOT NULL`, `warehouse_id NOT NULL`, `source text NOT NULL` (`shopify`, `csv`, `manual`), `source_id text NOT NULL`, `number text NOT NULL`, `order_version integer NOT NULL DEFAULT 1`, `status text NOT NULL DEFAULT 'NEW'` (the 10 statuses of CLAUDE.md rule 4), `channel_paid boolean NOT NULL DEFAULT false`, `channel_payment_status text NULL` (raw, never drives status), `placed_at timestamptz NOT NULL`, `service_promise text NULL`, `tags text[] NOT NULL DEFAULT '{}'`, ship to (all encrypted, `text NULL` so an incomplete address can be held, not dropped): `ship_to_name_enc`, `ship_to_company_enc`, `ship_to_address1_enc`, `ship_to_address2_enc`, `ship_to_city_enc`, `ship_to_region_enc`, `ship_to_postal_code_enc`, `ship_to_email_enc`, `ship_to_phone_enc`; `ship_to_country char(2) NOT NULL DEFAULT 'US'` (plain); blind indexes: `ship_to_name_bidx text[] NOT NULL DEFAULT '{}'` (one hash per name word), `ship_to_email_bidx text NULL`, `ship_to_phone_bidx text NULL`, `ship_to_postal_code_bidx text NULL`, `ship_to_city_bidx text NULL` | FK `(store_id, client_id, org_id) → stores`; FK `(warehouse_id, org_id) → warehouses`; unique `(store_id, source_id)`; unique `(id, client_id, org_id)`; index `(org_id, status, placed_at DESC)`; index `(org_id, number)`; GIN index on `ship_to_name_bidx`; btree indexes `(org_id, ship_to_email_bidx)`, `(org_id, ship_to_phone_bidx)`, `(org_id, ship_to_postal_code_bidx)`, `(org_id, ship_to_city_bidx)` |
| `order_lines` | client owned | `org_id`, `client_id`, `order_id NOT NULL`, `line_no integer NOT NULL`, `source_line_id text NULL`, `sku_id uuid NULL`, `external_sku text NULL`, `title text NOT NULL`, `quantity integer NOT NULL` | FK `(order_id, client_id, org_id) → orders`; FK `(sku_id, client_id, org_id) → skus` (only when set); unique `(order_id, line_no)`; partial unique `(order_id, source_line_id) WHERE source_line_id IS NOT NULL`; CHECK `quantity > 0`. `sku_id` NULL means not mapped yet (a readiness gate in feature 16) |
| `idempotency_keys` | org | `org_id`, `command text NOT NULL`, `key text NOT NULL`, `request_hash text NOT NULL`, `status` (`in_progress`, `completed`), `response jsonb NULL`, `expires_at timestamptz NOT NULL` | PK `(org_id, command, key)`; a replay with a different `request_hash` is a 409 (used from feature 14 on) |
| `outbox` | org | `id` (the event id), `org_id`, `client_id uuid NULL`, `type text NOT NULL`, `payload jsonb NOT NULL`, `occurred_at timestamptz NOT NULL DEFAULT now()`, `sent_at timestamptz NULL` | partial index `(occurred_at) WHERE sent_at IS NULL`; relay and retention are feature 8 |
| `processed_events` | org | `org_id`, `consumer text NOT NULL`, `event_id uuid NOT NULL`, `processed_at timestamptz NOT NULL DEFAULT now()` | PK `(consumer, event_id)` |

Relationships: organization 1:N warehouses, clients, users, settings; warehouse 1:N clients; client 1:N stores, SKUs, orders; store 1:N orders; order 1:N order lines; SKU 1:N order lines; user 1:N scopes. pg-boss keeps its own `pgboss` schema, outside this model.

**Deliberately not in v0** (each arrives with its feature, as new tables or nullable columns): RLS policies and database roles (5), Better Auth tables (6), `audit_log` and the outbox relay (8), `order_events`, `order_notes` and hold fields (15, 19, 20), SKU mappings and store credentials (13, 23), stock and reservations (14, 18), everything in shipping and billing.

### State transitions

`orders.status` holds the CLAUDE.md rule 4 values; this spec only constrains the column. The transitions, `order_events` and `transition()` belong to feature 15. `stores.status`, `clients.status`, `users.status` change only through their own features' commands.

### API surface

No HTTP endpoints. The surface is the `@pns/db` package:

| Export | Kind | Key inputs | Key outputs | Notes |
|---|---|---|---|---|
| `schema` | Drizzle tables | | typed tables | one file per group under `src/schema/` |
| `nextOrderNumber(tx, orgId)` | function | open transaction, org id | `"PS-000123"` | `INSERT INTO org_counters (org_id, name, value) VALUES ($1, 'order_number', 1) ON CONFLICT (org_id, name) DO UPDATE SET value = org_counters.value + 1 RETURNING value` (row lock, gap free; works even if the counter row is missing) |
| `encryptField(plain)` / `decryptField(stored)` | functions | string | `v1:<kid>:...` / string | AES-256-GCM, keyring from `DATA_ENCRYPTION_KEYS` |
| `blindIndex(orgId, field, value)` / `blindTokens(orgId, field, value)` | functions | org id, field name, plain value | base64 hash / array of word hashes | HMAC-SHA256 with `DATA_INDEX_KEY`; the API hashes a search term the same way and matches on equality |
| `encryptShipTo({ orgId, orderId }, address)` / `decryptShipTo({ orgId, orderId }, row)` (bound to the order since 22 Dec 2026) | functions | address object | all `_enc` and `_bidx` columns / address object | the only way order code writes or reads ship to fields |
| `pnpm db:migrate` | script | `DATABASE_MIGRATOR_URL` | applied migrations | drizzle-orm migrator, forward only |
| `pnpm db:seed` | script | `DATABASE_MIGRATOR_URL`, `SEED_ORG_SLUG`, `SEED_ORG_NAME` | org, default warehouse, settings, counter | idempotent (org upserts on `slug`, warehouse on `(org_id, code)`, settings and counter `ON CONFLICT DO NOTHING`) |

### Value sourcing

| Action | Value | Source |
|---|---|---|
| create order (any source) | `org_id`, `client_id` | the store row (`stores.client_id`, `stores.org_id`), never the request |
| create order | `warehouse_id` | `clients.warehouse_id` at import time |
| create manual or CSV order | `number` | `nextOrderNumber()`, called only after the `(store_id, source_id)` lookup finds no existing order |
| create CSV order | `source_id` | `csv:` + the client's order id column when the file has one, else `csv:` + SHA-256 of the store id and the row's normalized content (feature 22 names the columns); stable across re-imports |
| create manual order | `source_id` | `manual:` + the request's idempotency key (required on the create command) |
| create Shopify order | `number`, `source_id` | Shopify order `name` and order id (feature 23) |
| create order | `placed_at` | channel's created time; for manual, `now()` |
| create client | its manual store | inserted in the same transaction by the client command (feature 11) |
| encrypt any ship to field | key id | first key listed in `DATA_ENCRYPTION_KEYS` (the active key) |
| blind index any ship to field | hash key | `DATA_INDEX_KEY` (one key; rotating it means recomputing every `_bidx` column in a backfill job) |
| any setting read | value | `org_settings` row, else the default in `packages/shared` settings schema |
| seed | org slug and name, default warehouse, counter | `SEED_ORG_SLUG` (default `pack-and-ship`), `SEED_ORG_NAME` (default "Pack and Ship"); warehouse code `MAIN`, name "Pack and Ship", timezone `America/New_York`; `org_counters` row `order_number` = 0 |

### Key invariants

- No row exists without its tenant columns, and no foreign key can cross tenants (composite keys).
- One default warehouse per org; one store per Shopify shop; one order per `(store_id, source_id)`.
- Customer name, address, email and phone never touch disk in plain text; only `ship_to_country` is plain.
- An `_enc` value and its `_bidx` hashes are always written together by `encryptShipTo`, so search never drifts from the stored value.
- Order numbers per org never repeat.
- Role and scope agree (client roles hold only client scopes, staff roles only warehouse scopes, `admin` and `finance` need none). This needs the role, so it is checked by the user commands and the policy (feature 7), not by a CHECK.

### Security model

Tables carry the columns RLS needs; feature 5 enables RLS on every org and client owned table and creates the app, migrator and relay roles. Until then only the migrator connection exists, and no app endpoint reads these tables. Visibility of PII (masking for roles without need) is enforced in the API (feature 7), helped by ship to fields being decrypted only on request (lists show the order number, client and status; the customer name is decrypted per page of results, at most the page size).

### Configuration required

- `DATABASE_MIGRATOR_URL`: privileged connection for `db:migrate` and `db:seed`.
- `DATA_ENCRYPTION_KEYS`: keyring, `kid1:base64key,kid2:base64key` (32 byte keys, first is active). Already named in spec 0001.
- `DATA_INDEX_KEY`: 32 byte base64 HMAC key for blind indexes. New; add to `.env.example` and the Render secrets.
- `SEED_ORG_SLUG`, `SEED_ORG_NAME` (optional, seed only).

### Critical test scenarios

- Happy path: migrate an empty database, seed, create a client with its manual store, a SKU, a manual order with two lines; read it back. Verifies **AC-1**, **AC-7**, **AC-8** (seed twice; the first order after seed is `PS-000001`).
- Catalog check: every table is classified and carries its tenant columns. Verifies **AC-2**.
- Failure: link an order to another client's store, a line to another client's order, a scope to another org's client; each fails. Verifies **AC-3**.
- Duplicates: same order twice, `abc` and `ABC` SKUs, one shop on two stores, one email twice. Verifies **AC-4**.
- Constraints: zero quantity, negative weight, unknown status, `updated_at` moves. Verifies **AC-5**.
- Encryption: round trip of every ship to field, rotation (write with key A, add key B as active, read the old row), raw select of the order row shows no plain text. Verifies **AC-6**.
- Search: find "Jane Smith" by `smith` and `JANE`, by email in other letter case, by phone with dashes, by postal code `10001-1234` as `10001`, by city; the same name in another org gives a different hash. Verifies **AC-12**.
- Concurrency: 50 parallel manual orders get 50 distinct sequential numbers, also for an org with no counter row yet. Verifies **AC-7**.
- Re-import: insert the same CSV rows twice and the same manual create key twice; order count and counter value are unchanged by the repeat. Verifies **AC-11**.
- Schema drift: `drizzle-kit generate` in CI finds nothing to generate. Verifies **AC-9**.
- Platform tables: duplicate event id, duplicate `(consumer, event_id)`, duplicate idempotency key. Verifies **AC-10**.

## Build plan

Tracer Bullet: one migration with the whole v0 model (it is small and every table is needed by feature 10's thread), then the helpers, then the proofs.

1. Test database helper in `packages/db`: create a throwaway database per test file from `DATABASE_URL` (or Testcontainers when it's unset and Docker is available) and migrate it. Satisfies **AC-1**.
2. Drizzle schema files per group (`tenancy.ts`, `catalog.ts`, `orders.ts`, `platform.ts`) and `drizzle-kit generate` the first migration; hand review it (composite keys, partial uniques, CHECKs, `citext` extension, `set_updated_at` trigger) and add what Drizzle can't express as reviewed SQL in the same migration. Satisfies **AC-1**, **AC-2**, **AC-3**, **AC-4**, **AC-5**, **AC-10**.
3. `db:migrate` script (drizzle-orm migrator on `DATABASE_MIGRATOR_URL`). Satisfies **AC-1**.
4. `encryptField` / `decryptField` with the keyring and Zod parsing of `DATA_ENCRYPTION_KEYS`; `blindIndex` / `blindTokens` with `DATA_INDEX_KEY`; `encryptShipTo` / `decryptShipTo`. Satisfies **AC-6**, **AC-12**.
5. `nextOrderNumber()` (upsert form) and the `source_id` builders for CSV and manual orders. Satisfies **AC-7**, **AC-11**.
6. Settings schema in `packages/shared` (keys, Zod values, defaults) and `db:seed`. Satisfies **AC-8**.
7. Integration tests for every scenario above, plus the catalog classification test. Satisfies **AC-1** to **AC-12**.
8. CI: run `drizzle-kit generate` and fail on a new file. Satisfies **AC-9**.

## Consequences

**Positive**:
- Tenant mistakes become database errors, not data leaks, which is what RLS (feature 5) and the isolation test (feature 10) need underneath.
- Later features are additive: new tables and nullable columns only.
- Manual, CSV and Shopify orders share one table and one dedupe rule.

**Negative / tradeoffs**:
- Composite keys add an extra unique index per parent and longer foreign keys; inserts must always carry `client_id` and `org_id`, so the app reads the parent first.
- Encrypted ship to fields can't be sorted or searched by partial text: search is whole word or whole value only (no `smi` for Smith, no typo tolerance), and lists can't sort by customer name or city.
- Every order write and every screen that shows an address pays a decrypt; fine at page sizes of 50 to 100.
- Reports grouped by state or postal code must decrypt (or use the hashes for counts); zone lookup for rates decrypts the postal code in the API.
- Blind indexes leak equality (two orders to the same city share a hash); acceptable, and per org keying stops cross org linking.
- `citext` and `CHECK` lists are Postgres specific; fine, Postgres is fixed by the stack.
- Gap free order numbers serialize number allocation per org (one row lock); fine at pilot volume, revisit for bulk imports above a few thousand rows.

**Neutral**:
- `users.email` is unique across the platform, so a person can't hold two logins in two orgs with one email; matches the single operator setup (ARCHITECTURE.md section 18 item 8).
- `ARCHITECTURE.md` section 7 stays the long range map; this spec is its first slice.

## Follow-up

- [x] Changed by spec 0014 (25 Dec 2026): `skus.barcode` moved to the table `sku_barcodes` (up to 20 live barcodes per product) and the column was dropped, because nothing read it.
- [x] Owner answers (20 Dec 2026): several stores per client sharing SKUs; a client user may see several granted clients; store's own number for Shopify, `PS-000001` for manual and CSV; encrypt every customer detail (name, address, email, phone) with blind indexes for search.
- [ ] Feature 5: RLS policies and the three database roles on these tables.
- [ ] Feature 6: link Better Auth's user to `users`, and decide MFA columns.
- [ ] Retention of customer PII after delivery (anonymize after N months?) before the pilot; owner decision.
- [ ] If staff later need partial name search, consider a separate search service fed from decrypted values in memory; not in v0.

## Rationale

See [rationale.md](rationale.md).
