# 0003. Tenancy and row level security

**Date**: 2026-12-20
**Status**: In Progress

## Summary

This spec turns on Postgres row level security (RLS: the database itself filters every row by tenant) on all 14 tables from spec 0002. The app connects as its own database login that owns nothing and can't skip RLS. Each request runs inside `withScope`, which tells the database the organization and which clients the user may see. With no scope set, every tenant table looks empty. Migrations and the seed keep using a separate privileged login, and a third, narrow login lets the outbox relay (feature 8) read events across tenants and nothing else.

## Requirements

**User stories**:
- As Ayaz (reviewer of money, stock and data), I want the database to refuse cross tenant reads and writes, so that a bug or a forged id in app code can't show one client's data to another.
- As a developer building any endpoint or job, I want one `withScope(scope, fn)` call that sets the tenant for the whole transaction, so that I never filter by tenant by hand.
- As the operator, I want warehouse staff limited to their warehouse's clients and admin and finance to see every client, so that access follows the job, not a per client grant list.

**Acceptance criteria**:
- **AC-1**: Every table in the `public` schema has RLS enabled and at least one policy for the app role. A catalog test fails if a table is added without RLS, without a policy, or without its grants being listed in the test.
- **AC-2**: The app login (`pns_app`) is not a superuser, owns no table, has no `BYPASSRLS` and can't `SET ROLE` to the owner. A test reads `pg_roles` and `pg_tables` to prove it.
- **AC-3**: Outside `withScope` (no scope set), the app login reads zero rows from every tenant table and every insert into one fails. This holds on a pooled connection that just ran a scoped transaction, after both commit and rollback.
- **AC-4**: In a scope for org A and client A1, rows of client A2 or org B are invisible to the app login, even when the query names their ids directly (a forged id): a select returns no rows, and an update of them changes 0 rows without an error. (A delete fails earlier with `permission denied`, since the app role has no `DELETE` grant on business tables, AC-7.) A write that would put a row outside the scope fails with an RLS violation (`42501`): inserting a row with `client_id = A2` or `org_id = B`, or updating a visible row's `client_id` to A2.
- **AC-5**: The client list in the scope decides visibility. `all` shows every client of the org; a list shows only those clients; an empty list shows no client owned rows. Org level tables (warehouses, users, settings) show the org's rows in every scope.
- **AC-6**: `resolveScope(tx, userId)` builds the scope from our tables: `admin` and `finance` get `all` clients of their org; `supervisor` and `operator` get the clients whose `warehouse_id` is in their warehouse scopes; `client_admin` and `client_viewer` get exactly their granted clients; a user who is not `active`, or a staff user with no scopes, gets an empty client list.
- **AC-7**: The app login can't `DELETE` from any business table (`permission denied`), can't `UPDATE` or `DELETE` `processed_events`, and can't `UPDATE` an outbox row. It may delete expired `idempotency_keys` rows of its own org.
- **AC-8**: The relay login (`pns_relay`) can select unsent outbox rows of every org and set their `sent_at`, and can't read or write any other table.
- **AC-9**: `withScope` rejects a malformed scope (an org id that isn't a UUID, a client id that isn't a UUID) before it opens a transaction, and scope is set only with transaction local `set_config(..., true)`.
- **AC-11**: The API with its in process worker starts and runs jobs as `pns_app`: pg-boss is installed and every queue created by `db:migrate` as the migrator, the app role can send, fetch and complete jobs, and it can't create or drop anything in `pgboss`. A worker started against a missing queue fails at start, naming the queue.
- **AC-10**: Migrations and `db:seed` still run as the privileged login and are not filtered by RLS. `db:roles` creates or updates the two logins and their passwords, is safe to run again, and never prints a password.

## Decision

**Chosen option**: Option 2: RLS on every table with per transaction scope in settings, a client id list for client visibility, and three roles (see [rationale.md](rationale.md)).

Policies compare each row's `org_id` (and `client_id`) with transaction local settings that `withScope` writes. The app login is a plain role with table grants and no ownership; the privileged migrator owns the tables, so RLS doesn't filter it.

**Implementation skills**: `supabase-postgres-best-practices` (`supabase/agent-skills`, `.agents/skills/supabase-postgres-best-practices/`) · `nestjs-data` (`nestjs/agent-skills`, `.agents/skills/nestjs-data/`)

## Feature design

### Roles

| Role | Login | Owns tables | RLS | Used by |
|---|---|---|---|---|
| migrator (the Render default user, `packandship` locally) | yes | yes, all | bypassed (owner, RLS not forced) | `db:migrate`, `db:seed`, `db:roles`, tests' setup |
| `pns_app` | yes (password from `DATABASE_APP_PASSWORD`) | no | enforced | API and in process worker (`DATABASE_URL`) |
| `pns_relay` | yes (password from `DATABASE_RELAY_PASSWORD`) | no | enforced; one policy on `outbox` only | outbox relay, feature 8 (`DATABASE_RELAY_URL`) |

- The migration creates `pns_app` and `pns_relay` as `NOLOGIN` if they don't exist (roles are per cluster, so the check makes it safe across databases), revokes `PUBLIC` create on schema `public`, and grants table rights. `db:roles` turns on `LOGIN` and sets the passwords. Passwords never appear in a migration.
- No role gets `BYPASSRLS`: Render's default user isn't a superuser, so it can't grant it, and the relay doesn't need it.
- Tables keep plain `ENABLE ROW LEVEL SECURITY`, not `FORCE`, so the owner (migrator) is not filtered. The app never connects as the owner.

### Grants for `pns_app`

| Tables | Rights |
|---|---|
| `organizations` | `SELECT` |
| `warehouses`, `clients`, `users`, `user_scopes`, `stores`, `skus`, `orders`, `order_lines`, `org_settings`, `org_counters` | `SELECT, INSERT, UPDATE` |
| `idempotency_keys` | `SELECT, INSERT, UPDATE, DELETE` (the `DELETE` policy allows expired rows only) |
| `outbox` | `SELECT, INSERT` |
| `processed_events` | `SELECT, INSERT` |
| schema `pgboss` (all tables, sequences, functions) | `USAGE` on the schema; `SELECT, INSERT, UPDATE, DELETE` on its tables; `EXECUTE` on its functions; no `CREATE` |
| `drizzle.__drizzle_migrations`, schema `drizzle` | none |

`pns_relay`: `SELECT` on `outbox`, `UPDATE (sent_at)` on `outbox`, and the same `pgboss` rights as `pns_app` (it enqueues each job in the transaction that sets `sent_at`); nothing else. Both roles get `USAGE` on schemas `public` and `app`.

### The job queue (pg-boss)

pg-boss tables live in schema `pgboss`, outside tenant RLS: a job payload carries only ids (`org_id`, `client_id`, entity ids), never PII, and the job's database work runs inside `withScope` (spec 0001). Because pg-boss creates tables at install and a partition per queue at `createQueue`, which the app role must not do:

- `db:migrate` also installs or upgrades the pg-boss schema and creates every queue listed in `apps/worker/src/queues.ts` (plus the dead letter queue), connected as the migrator, so the migrator owns all `pgboss` objects.
- The migration sets `ALTER DEFAULT PRIVILEGES FOR ROLE <migrator> IN SCHEMA pgboss` to grant the rights above to `pns_app` and `pns_relay`, so tables made by later queue creation are covered too.
- The API and worker start pg-boss with `migrate: false` and `createSchema: false`. On start they check that every queue they consume exists and fail fast naming the missing one, rather than creating it.
- A new queue in a later feature is added to `queues.ts`; the next `db:migrate` creates it.

### Scope settings and helper functions

`withScope` sets, with `set_config(name, value, true)` (local to the transaction):

| Setting | Value |
|---|---|
| `app.org_id` | the org UUID |
| `app.client_ids` | `*` for all clients, else a comma separated UUID list, `''` for none |
| `app.user_id` | the acting user's UUID, or `''` for a system job (read later by the audit log, feature 8) |

A new schema `app` (owned by the migrator) holds three `STABLE` SQL functions the policies call:

- `app.org_id() → uuid`: `nullif(current_setting('app.org_id', true), '')::uuid`. Missing setting gives `NULL`, and `org_id = NULL` matches nothing.
- `app.client_visible(client uuid) → boolean`: true when `app.client_ids` is `*`, or `client` is in the list. Missing or empty gives false.
- `app.user_id() → uuid`: same pattern, for later use.

### Policies

One policy per table for `pns_app` (`FOR ALL`, `USING` and `WITH CHECK` the same unless noted):

| Tables | Condition |
|---|---|
| `organizations` | `id = app.org_id()` (`SELECT` only) |
| `warehouses`, `users`, `user_scopes`, `org_settings`, `org_counters`, `processed_events` | `org_id = app.org_id()` |
| `clients` | `org_id = app.org_id() AND app.client_visible(id)` |
| `stores`, `skus`, `orders`, `order_lines` | `org_id = app.org_id() AND app.client_visible(client_id)` |
| `outbox` | `org_id = app.org_id() AND (client_id IS NULL OR app.client_visible(client_id))` |
| `idempotency_keys` | three policies, not `FOR ALL`: `SELECT`, `INSERT` and `UPDATE` check `org_id = app.org_id()`; `DELETE` checks `org_id = app.org_id() AND expires_at < now()`. (Permissive policies are combined with OR, so a `FOR ALL` policy would let a live key be deleted.) |

`pns_relay` has one policy, on `outbox` only: `FOR SELECT USING (true)` and `FOR UPDATE USING (sent_at IS NULL) WITH CHECK (true)`. With no policy on other tables and no grants, it sees nothing else.

`users` and `user_scopes` stay org level in RLS: a client user can see the org's user list at the database layer, and which endpoint returns which user is the policy layer's job (feature 7). This is deliberate. Filtering users by client would block `resolveScope` from reading the caller's own scopes.

### `@pns/db` surface

| Export | Kind | Inputs | Output | Notes |
|---|---|---|---|---|
| `Database.withScope(scope, fn)` | method | `TenantScope`, `(tx) => Promise<T>` | `T` | Zod checks the scope, opens one transaction, sets the three settings, runs `fn`, commits; rolls back on throw. Replaces `Database.transaction` |
| `TenantScope` | type | | `{ orgId: string; clientIds: "all" \| readonly string[]; userId: string \| null }` | |
| `resolveScope(tx, userId)` | function | open transaction, user id | `TenantScope` | runs inside a bootstrap scope (below); rules in AC-6 |
| `withBootstrapScope(db, orgId, fn)` | function | org id | `T` | scope `{ orgId, clientIds: "all", userId: null }`; for `resolveScope` and system jobs that are org wide. Callers must have the org id from a trusted source (session lookup, job payload) |
| `MigratorDatabase` | class | `DATABASE_MIGRATOR_URL` | `transaction(fn)` | the old unscoped transaction, for `db:seed`, `db:roles` and tests only; the API and worker never construct it |
| `pnpm db:roles` | script | `DATABASE_MIGRATOR_URL`, `DATABASE_APP_PASSWORD`, `DATABASE_RELAY_PASSWORD` | logins ready | `ALTER ROLE ... LOGIN PASSWORD` with the value escaped by `pg`'s `escapeLiteral`; never logs it |

Feature 6 resolves the session to a user, and finding a user by email happens before any org is known. That lookup goes through Better Auth's own tables, which sit outside tenant RLS (spec 0001). Feature 6 adds what it needs, so this spec adds no cross org lookup to the app role.

### Value sourcing

| Action | Value | Source |
|---|---|---|
| any request | `orgId` | `users.org_id` of the session's user, read by `resolveScope` under a bootstrap scope whose org id comes from the session record (feature 6), never from the request |
| any request | `clientIds` | `resolveScope` from `users.role`, `user_scopes` and `clients.warehouse_id` (AC-6) |
| any request | `userId` | the session's user id (feature 6) |
| worker job | `orgId`, `clientIds` | the job payload as the outbox row recorded it: `clientIds = [client_id]` when the event has one, else `all` (spec 0001 wiring rules) |
| `db:roles` | passwords | `DATABASE_APP_PASSWORD`, `DATABASE_RELAY_PASSWORD` (Render env group; local `.env`) |
| app connection | login | `DATABASE_URL` now names `pns_app`, not the migrator |

### Key invariants

- No app code path connects as the owner. At boot the API checks that its login is not a superuser, owns no `public` table and has no `BYPASSRLS`, and refuses to start otherwise.
- Scope is set only with `set_config(..., true)`, never plain `SET`, so a pooled connection can't carry one request's scope into the next.
- A missing or malformed scope means zero rows, never all rows.
- Every new table in a later migration must enable RLS, add its policy and list its grants in the same migration; the catalog test (AC-1) enforces it.

### Security model

RLS is the last line of defence, not the only one: the central policy (feature 7) still authorizes each action and decides field visibility (cost, markup, margin). RLS guarantees that even a wrong query can't cross org or client lines. Tenant ids in the scope come from the session or the job, never from the UI (CLAUDE.md rule 9).

### Configuration required

- `DATABASE_URL`: now the `pns_app` login (local: `postgres://pns_app:<password>@localhost:5432/packandship`).
- `DATABASE_MIGRATOR_URL`: required wherever migrations, seed or `db:roles` run (Render pre deploy; local `.env`).
- `DATABASE_APP_PASSWORD`, `DATABASE_RELAY_PASSWORD`: read by `db:roles` only.
- `DATABASE_RELAY_URL`: named now, used by feature 8.

### Critical test scenarios

- Catalog: every `public` table has RLS on, a policy for `pns_app`, and exactly the grants in the table above. Verifies **AC-1**, **AC-7**, **AC-8**.
- Role check: `pns_app` isn't superuser, owns nothing, has no `BYPASSRLS`, isn't a member of the owner role. Verifies **AC-2**.
- No scope: as `pns_app`, select from all 14 tables returns 0 rows; an insert fails; repeat on a one connection pool right after a scoped commit and a scoped rollback. Verifies **AC-3**.
- Forged ids: in scope (org A, client A1), select B's order by id (no rows); update it (0 rows changed, no error); delete it (`permission denied`, AC-7); insert an order with `client_id = A2` or `org_id = B` (`42501`); update a visible A1 order's `client_id` to A2 (`42501`). Verifies **AC-4**.
- Client lists: `all`, `[A1]`, `[]` over the same data. Verifies **AC-5**.
- `resolveScope` for each of the six roles, an inactive user, a staff user with no scopes, an operator with two warehouses. Verifies **AC-6**.
- Deletes: `DELETE` on orders, clients, skus fails; `DELETE` of an expired idempotency key works, of a live one removes nothing. Verifies **AC-7**.
- Relay: as `pns_relay`, read outbox rows of two orgs, set `sent_at`; select from `orders` fails with permission denied. Verifies **AC-8**.
- Bad scope: non UUID org or client id throws before any query. Verifies **AC-9**.
- Queue: as `pns_app`, start the worker, send `system.noop` and see it complete; `CREATE TABLE pgboss.x` fails; a worker with an unknown queue fails at start. Verifies **AC-11**.
- Migrator: seed and migrate twice still pass; `db:roles` twice; captured output has no password. Verifies **AC-10**.

## Build plan

Tracer Bullet: prove one table end to end first (orders, as `pns_app`, inside `withScope`), then widen to every table.

1. Second migration (`0001_row_level_security.sql`, hand written SQL, reviewed): create roles if missing, schema `app` and its three functions, grants, `ENABLE ROW LEVEL SECURITY` and policies on `orders` first. Satisfies **AC-2**, **AC-4**.
2. `withScope` and `TenantScope` with Zod checks; rename the unscoped path to `MigratorDatabase`; move `createOrderOnce` callers to `withScope`. Satisfies **AC-3**, **AC-9**.
3. `db:roles` script, local `.env.example` and `docker-compose.yml` updates, test helper that runs `db:roles` with a test password and returns a `pns_app` URL. Satisfies **AC-10**.
4. Forged id and no scope tests on `orders`, then widen the migration to every table and turn on the catalog test. Satisfies **AC-1**, **AC-3**, **AC-4**, **AC-5**.
5. Grants and the delete rules, relay role and policy. Satisfies **AC-7**, **AC-8**.
6. `resolveScope` and `withBootstrapScope`, with the role table tests. Satisfies **AC-6**.
7. Queue: `db:migrate` installs pg-boss and creates the queues as the migrator; grants and default privileges on `pgboss`; `startWorker` runs with `migrate: false`, `createSchema: false` and the queue existence check; the worker and API e2e tests run as `pns_app`. Satisfies **AC-10**, **AC-11**.
8. API: the boot check on its own login (not superuser, no owned tables, no `BYPASSRLS`); health check keeps working as `pns_app`; CI runs `db:roles` before tests. Satisfies **AC-2**, **AC-10**.

## Consequences

**Positive**:
- A tenant bug becomes an empty result or an error, never a leak. Feature 10's isolation test has something real to test.
- One mechanism (a client id list) covers staff, warehouse staff and client portal users.
- Later tables follow one recipe, and the catalog test catches a forgotten policy.

**Negative / tradeoffs**:
- Every query pays the policy check; cheap here because `org_id` and `client_id` lead the existing indexes, but `EXPLAIN` new hot queries.
- A scope with a long client list (an operator over hundreds of clients) makes the setting long; fine at pilot size. If it grows, move warehouse staff to a warehouse id setting checked through `clients`.
- Tests and local dev need two logins instead of one; `db:roles` hides that.
- Debugging as `pns_app` without a scope shows empty tables, which can confuse at first; the README notes it.

**Neutral**:
- Better Auth tables (feature 6) sit outside tenant RLS, reached only through the auth path.

## Follow-up

- [x] Owner answers (Azman, 20 Dec 2026): warehouse staff see only their warehouse's clients; admin and finance see all clients of the org with no per client grants; the app login can't delete rows (only expired idempotency keys).
- [ ] Feature 3: Render pre deploy runs `db:migrate`, then `db:roles`, then (staging only) `db:seed`.
- [ ] Feature 6: session to user lookup outside tenant RLS, then `resolveScope`.
- [ ] Feature 8: `audit_log` reads `app.user_id()`; the relay connects as `pns_relay`.
- [ ] Feature 10: staging isolation test, run by Ayaz.

## Rationale

Reasoning and options: see [rationale.md](rationale.md).
