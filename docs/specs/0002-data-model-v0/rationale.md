# 0002. Data model v0: rationale

Decision record for [index.md](index.md). `/develop` builds from `index.md`; this file holds the why.

## Context

Feature 4 (`docs/scope/foundation.md`) asks for the core entities every module builds on (organizations, warehouses, clients, users and scopes, stores, SKUs, orders and lines) and the money, stock and time conventions, with every tenant table carrying `org_id` (and `client_id` where client owned), so that reservations, labels and the wallet can be added later without a breaking migration. Spec 0001 adds four platform tables to this feature: org settings, idempotency keys, the outbox with a unique event id, and processed events unique on `(consumer, event_id)`.

The product holds many clients' orders, customer addresses and, later, money and stock in one database. CLAUDE.md rule 9 requires `org_id` and `client_id` on tenant tables with Postgres RLS, and never trusting tenant ids from the UI. Rule 12 requires PII to be encrypted at rest. Rule 13 makes migrations forward only, so a wrong shape now is expensive: every fix is a new migration, and anything already in production can't be renamed away.

Two developers and Claude will write most of the code. A tenant bug in app code is the most likely failure, and the one that hurts most (one client sees another's customers). The schema should make that class of bug fail loudly in the database rather than depend on every query being written right.

Volumes are pilot scale: hundreds to low thousands of orders a day, one warehouse, US addresses.

## Options considered

### Option 1: `org_id` everywhere, checks in app code

Every tenant table has `org_id`; client owned tables have `client_id`; foreign keys are plain (`store_id → stores.id`). The app makes sure a store and an order belong to the same client.

**Pros**:
- The simplest schema and the shortest foreign keys.
- The usual pattern in many SaaS codebases; easy for anyone to read.

**Cons**:
- Nothing stops `orders.client_id = A` with `store_id` pointing at client B's store; RLS would then show the order to A with B's store. The guarantee lives only in code review.

### Option 2: Tenant columns plus composite foreign keys (chosen)

The same columns, but each parent also has a unique `(id, org_id)` or `(id, client_id, org_id)`, and children reference that tuple. A child can only point at a parent of the same tenant.

**Pros**:
- Cross tenant links are impossible at the database level, whatever the app does.
- RLS policies stay simple column comparisons, because the columns are always present and consistent.

**Cons**:
- One extra unique index per parent, longer foreign keys, and every insert must carry the tenant columns (the app reads the parent first anyway).
- Less familiar; reviewers need the convention written down (it is, in index.md).

### Option 3: A Postgres schema (namespace) per client

Each client gets its own schema with identical tables; the connection's `search_path` picks the client.

**Pros**:
- Strong separation; a missing filter can't leak across clients.

**Cons**:
- Migrations run once per client, cross client screens (the staff Orders queue across all clients) need unions over many schemas, and Drizzle has no first class support. Wrong fit for a 3PL whose staff work across all clients every day.

## Rationale

Staff work across all clients in one queue, so tenants must share tables (ruling out Option 3). Between the shared table options, the risk named in Context (a tenant bug in code written fast by a small team) is exactly what Option 2 removes at low cost: an extra index per parent table at pilot volume is negligible, and the app already loads the parent (store, client) to fill in tenant columns, because rule 9 forbids taking them from the request.

Smaller calls made in this spec, each with its runner up:

- **`text` + `CHECK` for statuses**, not enum types: forward only migrations can widen a CHECK, but enum values can't be removed or renamed. Runner up: Postgres enums (slightly tighter typing).
- **Ship to address inline on `orders`**, not an `addresses` table: an order's address is a snapshot that must never change when something else changes; edits version the order (ARCHITECTURE.md section 8). Runner up: an address table with copy on write.
- **Encrypt every customer detail, with blind indexes for search** (owner's choice, 20 Dec 2026: "privacy first"; I had recommended email and phone only so name and city stay freely searchable). Name, company, street, city, region, postal code, email and phone are AES-256-GCM ciphertext; keyed HMAC hashes per org give exact whole word or whole value search. Cost: no partial or sorted search on those fields, and a decrypt on every read. Runner up: encrypt email and phone only.
- **Store number for Shopify, `PS-000123` for manual and CSV** (owner confirmed, 20 Dec 2026): people search the number their customers quote. Runner up: always our own number.
- **Several stores per client sharing one SKU list and stock** (owner confirmed, 20 Dec 2026): it matches ARCHITECTURE.md (SKUs and stock belong to the client). Runner up: one store per client.
- **A client user may hold several client scopes** (owner confirmed, 20 Dec 2026, only clients explicitly granted): no extra cost in the model. Runner up: one client per user.
- **Gap free order numbers from a counter row** rather than a Postgres sequence: sequences skip numbers on rollback, and clients notice gaps. The row lock costs little at pilot volume.
- **`gen_random_uuid()` keys** rather than app generated UUIDv7: simpler, and index locality doesn't matter at this size.
- **A manual store per client** for manual and CSV orders: keeps `orders.store_id` NOT NULL and one dedupe rule for every source.
