# WMS + OMS: Architecture and Build Spec

> Audience: Claude Code. Read this file and `CLAUDE.md` before every task.
> If a task conflicts with this spec, stop and ask. If the spec is silent, choose the simplest option, then record it in `docs/adr/NNNN-title.md`.

## 1. Product in one paragraph

A multi-client warehouse system (3PL). A warehouse operator manages stock and orders for many **clients**. Each client's store sends orders into the system automatically. Every order is tracked from `RECEIVED` to `SHIPPED`. The **OMS** half groups orders into **batches**, buys shipping labels for a whole batch from a third-party **label vendor**, prints them, and marks the orders `SHIPPED` (not delivered). The **WMS** half holds clients, users, warehouse locations (aisle, row, shelf, bin) and inventory. It must be usable by our own warehouse first, and sellable to other warehouse operators later (so it is multi-tenant from day one).

## 2. Scope

**v1 (build this):** organizations, users and roles, clients, warehouses (default "Pack and Ship"), locations, products, inventory ledger, receiving, moves, adjustments, cycle counts, order ingestion from ONE store platform (chosen in Phase 4), order status tracking, batches, label purchase and printing through ONE label vendor, mark shipped, audit log, basic dashboard.

**Not in v1 (do not build, do not design around):** returns, delivery tracking, client billing/invoicing, native scanner apps, forecasting, multiple label vendors, multiple store platforms. Keep adapter interfaces so these can be added later.

**Assumptions to confirm (open decisions):**
1. Label vendor and its API are not chosen yet. Build against the `LabelProvider` interface (section 8). Read the vendor's official docs before writing the adapter. Do not invent endpoints.
2. Labels are bought after packing, for the whole batch.
3. `SHIPPED` is set automatically once the label has been purchased AND printed (print confirmed in the UI, or by a print service callback). Handoff scanning is a later option.
4. Store platform for the first client: undecided. Use the `StoreConnector` interface (section 9).

## 3. Stack (defaults; change only through an ADR)

| Concern | Choice | Notes |
|---|---|---|
| Language | TypeScript (strict) everywhere | One language, shared types |
| Repo | pnpm workspaces monorepo | See section 4 |
| Database | PostgreSQL 16+ | Source of truth. Transactions and constraints matter. |
| ORM / migrations | Drizzle ORM + drizzle-kit migrations | SQL migrations committed to git |
| API | NestJS (modular monolith), REST, OpenAPI generated | One Nest module per domain |
| Validation | Zod at every boundary (HTTP, webhooks, jobs, env) | Shared schemas in `packages/shared` |
| Web UI | Next.js (App Router) + React + Tailwind + shadcn/ui, built as a PWA | Staff use phones, tablets and desktops |
| Auth | Better Auth (sessions in Postgres, TOTP MFA); decide in an ADR in Phase 1 | Do not hand-roll password handling |
| Background jobs | pg-boss (queue inside Postgres) | No Redis in v1 |
| File storage | S3-compatible object storage (labels PDF/ZPL, exports) | Private bucket, signed URLs |
| Testing | Vitest, Testcontainers (real Postgres), Playwright | See section 13 |
| CI/CD | GitHub Actions, Dependabot, secret scanning | See section 14 |
| Runtime | Docker; one image per app (api, web, worker) | |
| Observability | Structured JSON logs (pino), Sentry, `/healthz`, `/readyz` | |

## 4. Repository layout

```
apps/
  api/            NestJS HTTP API (no business logic in controllers)
  web/            Next.js UI (talks to api over HTTP only)
  worker/         pg-boss consumers (ingestion, allocation, label jobs)
packages/
  db/             Drizzle schema, migrations, RLS policies, seed
  shared/         Zod schemas, enums, status machines, types
  domain/         Pure business logic: ledger, allocation, state machines (no I/O)
  integrations/
    store/        StoreConnector interface + one adapter per platform
    labels/       LabelProvider interface + one adapter per vendor
docs/
  adr/            Architecture decision records
  runbooks/       Backup/restore, incident, deploy
ARCHITECTURE.md
CLAUDE.md
```

Rules: `packages/domain` imports nothing from `apps/*` or the database. `apps/api` modules never import each other's internals; they call each other through exported services.

## 5. System overview

```mermaid
flowchart LR
  subgraph Clients[Client stores]
    S1[Store A]
    S2[Store B]
  end
  S1 & S2 -- webhooks / polling --> API
  Staff[Staff browser PWA] --> WEB[apps/web] --> API[apps/api]
  API --> PG[(PostgreSQL)]
  API --> JOBS[[pg-boss queue in PG]]
  JOBS --> WRK[apps/worker]
  WRK --> PG
  WRK -- buy / void labels --> LBL[Label vendor API]
  WRK --> OBJ[(Object storage: labels)]
  WRK -- order status / stock sync back, later --> S1
  API --> OBJ
```

## 6. Tenancy and access model

Hierarchy: **Organization** (the warehouse operator, the SaaS tenant) → **Warehouses** → **Clients** (each assigned to exactly one warehouse; default "Pack and Ship" is created per organization) → products, orders.

- Every table that holds tenant data has `org_id uuid not null`. Client-owned tables (`products`, `orders`, `order_lines`, `stock_*`) also have `client_id`.
- **Postgres Row-Level Security is on for every tenant table.** The app connects as a non-owner role (owners bypass RLS). Each request/job opens a transaction and runs `SET LOCAL app.org_id = '<uuid>'` (and `app.client_id` for client-scoped users). Policies compare against these settings.
- Migrations run as a separate privileged role, never as the app role.
- Staff roles: `admin`, `manager`, `picker`, `packer`, `viewer`. Optional later: `client_user` (sees only its own client). Authorization is checked server-side on every endpoint with a central policy (`can(user, action, resource)`), never only in the UI.
- Tenant isolation tests are mandatory (section 13).

## 7. Data model

Conventions: UUIDv7 ids; `timestamptz` in UTC; money as integer minor units + ISO currency; weight in grams; dimensions in millimetres; soft-delete only where stated; every table has `created_at`, `updated_at`.

| Table | Key columns and rules |
|---|---|
| `organizations` | id, name |
| `users` | id, org_id, email (unique per org), name, role, mfa_enabled, status |
| `warehouses` | id, org_id, name, is_default; default row "Pack and Ship" |
| `clients` | id, org_id, name, status (`active`/`paused`), warehouse_id (FK, required) |
| `store_connections` | id, org_id, client_id, platform, credentials_encrypted, webhook_secret_encrypted, status, last_sync_at |
| `products` | id, org_id, client_id, sku (unique per client), name, barcode, weight_g, dims_mm, active |
| `locations` | id, org_id, warehouse_id, code (unique per warehouse, e.g. `A-03-2-B`), zone, aisle, row, shelf, bin, type (`storage`/`receiving`/`packing`/`staging`), active |
| `stock_movements` | **append-only ledger**: id, org_id, client_id, product_id, from_location_id?, to_location_id?, qty (>0), type, reason, ref_type, ref_id, actor_user_id, created_at |
| `stock_balances` | org_id, client_id, product_id, location_id, on_hand, reserved; PK on (product, location); `CHECK (on_hand >= 0 AND reserved >= 0 AND reserved <= on_hand)` |
| `orders` | id, org_id, client_id, source_platform, external_id, status, ship_to (jsonb, validated), service_requested, ordered_at, hold_reason?, exception_reason?; **unique (client_id, source_platform, external_id)** |
| `order_lines` | id, order_id, product_id (nullable until matched), sku, qty, qty_picked |
| `order_events` | append-only status history: id, order_id, from_status, to_status, actor (user or system), reason, batch_id?, at |
| `batches` | id, org_id, warehouse_id, status, created_by, selection_filter (jsonb snapshot), created_at |
| `batch_orders` | batch_id, order_id; **partial unique index: an order can be in only one active batch** |
| `shipments` | id, order_id, batch_id, provider, provider_shipment_id, carrier, service, tracking_number, cost_minor, currency, label_object_key, label_format, status (`purchased`/`printed`/`voided`), purchased_at, printed_at |
| `label_attempts` | id, order_id, batch_id, idempotency_key (unique), status (`started`/`succeeded`/`failed`/`unknown`), provider_request_id?, error?, started_at, finished_at |
| `webhook_inbox` | id, platform, connection_id, event_id, payload, received_at, processed_at; **unique (connection_id, event_id)** |
| `audit_log` | append-only: id, org_id, actor, action, entity_type, entity_id, diff (jsonb), ip, at |

**Inventory ledger rules (critical):**
1. Stock is never overwritten. Every change inserts a `stock_movements` row and updates `stock_balances` in the **same transaction**, locking balance rows (`SELECT … FOR UPDATE`) in a consistent order (by location_id) to avoid deadlocks.
2. Movement types: `RECEIVE`, `MOVE`, `ADJUST`, `COUNT_ADJUST`, `PICK`, `SHIP`. `PICK` moves units from the storage bin to a packing/staging location and releases their `reserved` count; `SHIP` removes them from the packing location. Allocation only changes `reserved` (a balance update logged in `order_events`, not a movement).
3. A nightly job verifies `stock_balances` equals the sum of the ledger and alerts on any difference.
4. Adjustments require a reason and the `manager` role or above.

## 8. Order lifecycle

```mermaid
stateDiagram-v2
  [*] --> RECEIVED
  RECEIVED --> READY: stock allocated
  READY --> IN_BATCH: batch created
  IN_BATCH --> READY: removed from batch / batch cancelled
  IN_BATCH --> PICKED
  PICKED --> PACKED
  PACKED --> LABELED: label purchased and stored
  PACKED --> EXCEPTION: label rejected / error
  EXCEPTION --> PACKED: fixed, retry
  LABELED --> SHIPPED: label printed
  RECEIVED --> ON_HOLD
  READY --> ON_HOLD
  ON_HOLD --> RECEIVED
  RECEIVED --> CANCELLED
  READY --> CANCELLED
  SHIPPED --> [*]
```

Rules:
- Transitions live in ONE pure function in `packages/domain` (`transition(order, event)`) and are the only way to change `orders.status`. Every transition writes an `order_events` row in the same transaction. Illegal transitions throw.
- `RECEIVED → READY` happens when allocation reserves stock for every line. If stock is short, the order stays `RECEIVED` with a visible reason; a periodic job retries allocation when stock arrives.
- Cancel after `LABELED` requires voiding the label first (vendor permitting). After `SHIPPED`, orders cannot be cancelled in v1.
- `ON_HOLD` returns to the status it came from (store it in `hold_from`).

## 9. Integrations

### 9.1 Store connector (orders in)

```ts
interface StoreConnector {
  platform: string;
  verifyWebhook(headers: Headers, rawBody: Buffer, secret: string): boolean;
  parseWebhook(rawBody: Buffer): NormalizedOrderEvent[];     // created / updated / cancelled
  fetchOrders(since: Date, conn: StoreConnection): AsyncIterable<NormalizedOrder>; // reconciliation
}
```

Flow: `POST /webhooks/:platform/:connectionId` → verify signature on the **raw body** → insert into `webhook_inbox` (unique on event id; duplicates ignored) → return 200 fast → worker normalizes and **upserts** the order by `(client_id, source_platform, external_id)`. A scheduled reconciliation job polls each connection so missed webhooks are caught. Unknown SKUs create the order with `product_id = null` and a visible "unmatched SKU" flag; they cannot become `READY` until matched.

### 9.2 Label provider (OMS, labels out): the hard part

```ts
interface LabelProvider {
  name: string;
  purchaseLabel(req: PurchaseLabelRequest, idempotencyKey: string): Promise<PurchaseLabelResult>;
  voidLabel(providerShipmentId: string): Promise<VoidResult>;
  lookupByReference(reference: string): Promise<PurchaseLabelResult | null>; // reconcile unknown outcomes
}
```

```mermaid
sequenceDiagram
  participant M as Manager (UI)
  participant A as API
  participant W as Worker
  participant V as Label vendor
  participant O as Object storage
  M->>A: select orders, create batch
  A->>A: one tx: lock orders READY→IN_BATCH, insert batch + batch_orders
  Note over M,A: staff pick and pack (orders PICKED, then PACKED)
  M->>A: buy labels for batch (Idempotency-Key)
  A->>W: enqueue label job per order, batch → LABELING
  loop each PACKED order in batch
    W->>W: insert label_attempt (started) BEFORE calling vendor
    W->>V: purchaseLabel(idempotencyKey = batchId:orderId)
    V-->>W: tracking number + label
    W->>O: store label file
    W->>W: tx: shipment (purchased), order → LABELED, attempt succeeded
  end
  M->>A: print labels (batch PDF or per label)
  A->>A: tx: shipment printed, order → SHIPPED, SHIP ledger rows remove the stock
  A->>A: batch → COMPLETED (or COMPLETED_WITH_ERRORS)
```

Non-negotiable rules for label buying (money is spent):
1. **Write-ahead:** persist a `label_attempts` row (`started`) before calling the vendor. Idempotency key = `${batch_id}:${order_id}`.
2. **Never double-buy.** If a call times out or the response is lost, set the attempt to `unknown` and reconcile with `lookupByReference` (or the vendor's idempotency support) BEFORE any retry. Never blindly retry a purchase.
3. **Per-order isolation.** One failing order does not fail the batch. Failed orders go to `EXCEPTION` with the vendor's reason; the batch ends `COMPLETED_WITH_ERRORS`; a manager fixes the order (address, weight) and retries only that order.
4. Rate-limit and back off per the vendor's documented limits. Run label jobs with bounded concurrency.
5. Store the label file and tracking number before marking `LABELED`. Costs are stored per shipment.
6. A batch cannot be cancelled once any label is purchased, unless those labels are voided first.
7. Credentials for the vendor are secrets (section 11), never logged, and never sent to the browser.
8. Printing in v1: the browser opens the stored label (PDF/ZPL-as-PDF) for printing and the UI confirms "printed". Direct thermal printing through a print service is a later adapter. Confirm which printers exist before building this.

## 10. Batches

- Selection: manager filters orders (`READY` only) by client, carrier/service, order date, SKU count, etc., and selects them. The filter used is stored on the batch as a snapshot.
- Creating a batch is ONE transaction: `UPDATE orders SET status = 'IN_BATCH' … WHERE id = ANY($1) AND status = 'READY'`, verify the affected row count equals the number selected (otherwise roll back and tell the user which orders changed), then insert `batches` and `batch_orders`. The partial unique index is the second line of defense.
- Batch statuses: `OPEN` (orders locked, being picked/packed) → `LABELING` → `COMPLETED` | `COMPLETED_WITH_ERRORS`; `CANCELLED` (only before any label is purchased; orders return to `READY`).
- The batch generates a consolidated **pick list** sorted by location code (aisle → row → shelf → bin) so pickers walk one path. Picking writes `PICK` ledger rows (bin → packing location) as defined in section 7; packing confirms contents and records weight.

## 11. Security requirements

- Auth: server-side sessions, Argon2id password hashing (library defaults or stronger), TOTP MFA mandatory for `admin` and `manager`, rate limiting and lockout on login, secure + HttpOnly + SameSite cookies, CSRF protection.
- Authorization: central policy function, deny by default, tested per role.
- Tenant isolation: RLS (section 6) plus tests. Never trust a client-supplied `org_id`/`client_id`; derive from the session.
- Input: Zod on every boundary; parameterized queries only (no string-built SQL); output-encode in the UI; file uploads limited by type and size.
- Webhooks: verify signatures on the raw body, constant-time compare, replay protection via event id uniqueness, strict body size limits.
- Secrets: environment/secret manager only, never in git. Store connection and vendor credentials encrypted at rest (AES-256-GCM, key from the secret manager, key rotation documented). Never log secrets or full payment/label credentials. Redact PII in logs.
- Transport: HTTPS only, HSTS, security headers (CSP, frame-ancestors, referrer policy), CORS limited to our web origin.
- Data: automated daily backups with point-in-time recovery, restore tested and documented in `docs/runbooks`. Encryption at rest for database and object storage. Customer data deletion procedure for GDPR (EU users).
- Supply chain: lockfile committed, Dependabot, `pnpm audit` and secret scanning in CI, pinned base images, non-root containers.
- Audit: every create/update/delete of business entities and every login/permission change writes `audit_log`. The table is append-only for the app role (no UPDATE/DELETE grant).
- Reference: aim to meet OWASP ASVS Level 2 for the web app. Review the OWASP Top 10 before the pilot.

## 12. API conventions

- REST, JSON, prefix `/v1`, OpenAPI generated from Zod schemas, errors as `{ code, message, details? }`.
- Cursor pagination, filter and sort via query params.
- Mutating endpoints that spend money or create documents accept an `Idempotency-Key` header and store the result.
- Resource sketch: `/clients`, `/users`, `/warehouses`, `/locations`, `/products`, `/inventory/receipts`, `/inventory/moves`, `/inventory/adjustments`, `/inventory/counts`, `/orders`, `/orders/:id/events`, `/batches`, `/batches/:id/pick-list`, `/batches/:id/labels` (POST buys), `/shipments/:id/print`, `/webhooks/:platform/:connectionId`, `/audit-log`.

## 13. Testing strategy

- **Unit (Vitest):** order and batch state machines, ledger math, allocation, SKU matching. Pure code in `packages/domain` gets near-complete coverage.
- **Integration (Testcontainers + real Postgres):** transactions, locking under concurrent requests, RLS policies, idempotent ingestion, batch creation races (two managers selecting the same order).
- **Tenant isolation tests (required):** a user of org A cannot read or write org B rows through any endpoint; a client user sees only their client; each role is tested against the policy matrix.
- **Adapter tests:** webhook signature and payload fixtures per platform; label provider tested against the vendor's sandbox or a recorded-fixture fake that simulates success, rejection, timeout and duplicate-purchase cases.
- **E2E (Playwright):** order arrives → ready → batch → pick → pack → labels (fake provider) → print → shipped, plus a partial label failure and retry.
- **Failure drills before pilot:** kill the worker mid-batch and confirm no label is bought twice; restore a backup into a clean environment.

## 14. Environments and delivery

- Local: `docker compose up` (Postgres, object storage emulator, mailpit). `pnpm dev` runs all apps. A seed script creates one org, the default "Pack and Ship" warehouse, sample clients, locations and products.
- CI on every PR: typecheck, lint, unit, integration, e2e (smoke), `pnpm audit`, secret scan, migration check (apply to an empty DB and to a copy of the previous schema).
- Environments: `staging` and `production`, each with its own database, secrets and buckets. Deploy is automated from `main` to staging; production deploy is a manual approval.
- Migrations are forward-only, reviewed by a human, run as a separate step before the new app version starts, and **never run against production without a fresh backup**.
- Deploy target: any Docker host (managed platform or EU VPS) with managed Postgres. Decide in an ADR in Phase 1. Deploy a "hello world" with login on day one.

## 15. Build phases

Each phase ends with working, deployed, tested software. Do not start a phase before the previous one's acceptance criteria pass. Work in thin vertical slices (schema → domain → API → UI → tests).

| # | Phase | Deliver | Acceptance |
|---|---|---|---|
| 1 | Foundation | Monorepo, CI, Docker, auth with MFA, roles, org + default warehouse, RLS scaffold, audit log, deployed to staging | Login works in staging; RLS isolation test passes; CI green |
| 2 | Clients and locations | Client CRUD (assign warehouse, default Pack and Ship), user management, location CRUD (aisle/row/shelf/bin), products per client, location label printing | Admin can add a client, define locations, create products; client data scoped correctly |
| 3 | Inventory | Receiving, putaway, moves, adjustments, cycle counts, ledger + balances, stock by location view | Concurrent moves never produce negative stock; nightly ledger check passes |
| 4 | Orders | First store connector (webhook + reconciliation), order list and detail with event history, allocation, holds, cancels | An order placed in a test store appears within seconds, exactly once; statuses and history correct |
| 5 | Batches and labels | Batch selection and creation, pick lists, pick and pack screens, `LabelProvider` adapter, label buying with idempotency, printing, mark shipped | Full e2e passes; killed worker never double-buys; partial failures recover |
| 6 | Hardening and pilot | Security review, load test, backup restore drill, runbooks, error monitoring, pilot with one real client | Restore drill succeeded; no critical findings; pilot orders shipped correctly |

## 16. Open decisions (record answers as ADRs)

1. Label vendor and its API capabilities (idempotency support, void, rate limits, sandbox).
2. First store platform and its webhook/signature scheme.
3. Hosting target (managed platform vs EU VPS) and object storage provider.
4. Whether `SHIPPED` also requires a handoff scan.
5. Printers and label formats (PDF 4x6, ZPL), direct vs browser printing.
6. Lot, serial or expiry tracking needs for any client's products.
7. Auth library final choice (Better Auth vs alternative).
