# 0009. Tenant isolation thread (walking skeleton)

**Date**: 2026-12-21
**Status**: Accepted (owner, 22 Dec 2026: "accept spec 0009, start feature 10"; migration 0006's one-way revoke accepted as written)

## Summary

This spec builds the first real path through every layer: an admin signs in with two factor, creates a client and invites a client user, and that user sees only their own client, in the API and on screen, with an audit row at every step. It exists to prove the wall between clients before Phase 1 builds on it. First the sign in tables move to their own database login (ADR 0005), so a bug in a feature module can no longer reach passwords or sessions. For building, it means four slices: the login split, the clients API with its isolation test, two thin screens with a browser test of the whole path, and a short checklist a person walks on staging.

**Owner basis (21 Dec 2026)**: before leaving, the owner said "if any questions go for recommended". So every question in this spec carries its recommended answer, every recommended call stands, and the data model was confirmed as "This matches what I described (recommended)". The owner may overrule any of it in the morning; a change comes back as an update to this spec. The full list is in [rationale.md](rationale.md), "Decision log".

Scope row: feature 10 in `docs/scope/foundation.md`. Build approach: Tracer Bullet. Tier: GA. Every slice touches a two key path (auth, tenancy, db, migrations), so every PR needs both approvals.

## Requirements

**User stories**:
- As an admin, I want to create a client with a name and a short code, so that I can start onboarding them.
- As an admin, I want to invite that client's first user straight from the client, so that the handover takes one click.
- As a client user, I want to see my own client and its stores, so that I know my account exists and is set up.
- As a client, I want to be sure no other client can see or change my data, so that I can trust the platform with it.
- As Ayaz (two key reviewer), I want passwords and sessions out of reach of the login that runs tenant queries, so that one bad query cannot leak them.
- As the owner, I want a person to prove the whole path on staging, so that Phase 0 ends on evidence and not on a claim.

**Acceptance criteria** (AC-1 to AC-13 are the thread, AC-14 to AC-18 are the login split of ADR 0005, AC-19 is the staging check):

- **AC-1**: An admin sends `POST /api/v1/clients` with a name and a code and gets `201` with the new client. One transaction writes four rows: the `clients` row (org from the session scope, the org's default warehouse, status `onboarding`, `shipping_only` false, no return address), its `stores` row (channel `manual`, name "Manual and CSV", status `active`), one `client.created` audit row (target the client, `client_id` set, no details) and one `client.created` outbox event (`client_id` set, payload `{ clientId }`). If any of the four fails, none is written. The event has no route yet, so the relay marks it sent and creates no job.
- **AC-2**: The name is trimmed and must be 1 to 120 characters; two clients may share a name. The code is trimmed, turned into capitals, and must then be 2 to 12 characters from `A` to `Z`, `0` to `9` and the hyphen, starting and ending with a letter or a digit. A bad name or code answers `422 VALIDATION_FAILED` naming the field. A code already used in the org, in any letter case, answers `409 CLIENT_CODE_TAKEN` and writes nothing. The same code may exist in another org.
- **AC-3**: When the org has no default warehouse (no row with `is_default`, or that row is archived), create answers `409 DEFAULT_WAREHOUSE_MISSING` and writes nothing.
- **AC-4**: Only a role holding `clients.manage` (admin) may create. The other five roles get `403 FORBIDDEN` and the usual `authz.denied` audit row, and nothing else is written. The body accepts `name` and `code` only: any other key (for example `orgId`, `warehouseId` or `status`) answers `422` and writes nothing. There is no idempotency key; the unique code is the guard, so a repeated request gets `409`.
- **AC-5**: `GET /api/v1/clients` (needs `clients.read`, held by all six roles) lists the clients in the caller's scope, newest first, with the keyset cursor (`common/cursor.ts`), `limit` 1 to 100 (default 50). Each item carries `id`, `code`, `name`, `status`, `warehouse { id, code, name }` and `createdAt`. An admin and a finance user get every client of their org. A supervisor and an operator get the clients of their warehouses. A client admin and a client viewer get exactly the clients granted to them. No caller ever gets a row of another org. Archived clients (`archived_at` set or `status` `archived`) are left out. No field carries money or customer details.
- **AC-6**: `GET /api/v1/clients/:id` returns one client in the caller's scope with the same fields plus its stores (`id`, `channel`, `name`, `status`; up to 100, oldest first, with `storesTruncated`). A client outside the caller's scope, a client of another org and an id that does not exist all get the same answer: `404 { code: "NOT_FOUND", message: "Client not found" }`. That refusal writes no audit row; the normal request log line is its only trace.
- **AC-7**: Migration `0007_client_rules` puts three rules in the database. (1) A CHECK on `clients.code` holds the AC-2 format, and stored codes are capitals. (2) `pns_app` may update only `warehouse_id`, `name`, `status`, `shipping_only`, `return_address` and `archived_at` on `clients`, so an update of `code` fails with `permission denied` in any scope. (3) The policies on `clients` and `stores` are split: reading works as today (rows of the clients in scope), and insert and update work only from an all clients scope. Under a client scope an insert on `clients` or `stores` fails (`42501`) and an update changes zero rows, even for the caller's own client. `pns_app` still has no DELETE on either table.
- **AC-8**: `/stores` (Store management, shown to a role holding `clients.manage`, as in spec 0008) is a real page in place of the placeholder. It lists clients in a table with the columns Name, Code, Warehouse and Status, newest first, paged, with loading, empty and error states. Its one main action is "New client", which opens a form with Name and Code. The code is suggested from the name until the person edits the code field, is shown in capitals, and a hint says it cannot be changed later. A `422` or `409` shows under the field it names. On success a toast says "Client created", the list refreshes and the new client's drawer opens.
- **AC-9**: A row opens a read only drawer (`?client=<id>` in the URL, spec 0008 AC-8) that shows the client's name, code, status, warehouse, created date and its stores (name, channel, status). It has no edit control. For a caller holding `invites.manage` it shows the link "Invite user", which opens `/users/invites?clientId=<id>&role=client_admin`. The invite form then opens with that client ticked and the role Client admin chosen, but only when that client is in the caller's invite options and the role is one the caller may invite; otherwise the form opens as it does today. No invite rule changes.
- **AC-10**: The Overview page shows a "Your clients" sheet to a caller who holds `clients.read` but not `clients.manage`. It uses the same table columns and the same read only drawer (`/?client=<id>`), and says "No clients yet" when the list is empty. A link naming a client outside the caller's scope opens the drawer in its "not available" state, exactly as an id that does not exist. `/stores` for such a caller is the not found page (spec 0008 AC-16).
- **AC-11**: Every step of the thread leaves its audit row: the admin's sign in (`auth.sign_in`), the client (`client.created`), the invite (`invite.created`), the accept (`invite.accepted` and `user.scopes_changed`), the client admin's two factor setup (`user.two_factor_enabled`), the client user's sign in (`auth.sign_in`), and a refused create by another role (`authz.denied`). `client.created` is a new action in the audit registry with target type `client` and no detail keys. Audit rows whose target is an invite (`invite.created`, `invite.resent`, `invite.revoked`) carry `client_id` when the invite names exactly one client, and null otherwise. No row holds an email, a name or a code.
- **AC-12**: An API isolation test runs inside `pnpm run ci`. With two orgs, and two clients in org A on two warehouses, it calls the three client endpoints as each of the six org A roles and checks every line of the role table in Feature design: who lists what, who gets `404` for which id, who may create, that a forged body key is refused, that a signed out caller gets `401`, that an admin without two factor gets `403 MFA_ENROLLMENT_REQUIRED`, and that a refused read writes no audit row. It also checks AC-7 directly as `pns_app`.
- **AC-13**: A browser test of the whole thread runs inside `pnpm e2e`. The admin signs in with two factor, creates client A and client B on `/stores`, and invites a client admin for A from the drawer. That user accepts, sets a password and two factor, sees only A under "Your clients", opens its drawer and sees the "Manual and CSV" store. The link `/?client=<B id>` shows "not available", `/stores` shows the not found page, and `GET /api/v1/clients/<B id>` from that browser session answers `404`. A client viewer invited for B then sees only B and gets the same refusals for A. Last, the admin reads `GET /api/v1/audit` and finds the AC-11 rows.
- **AC-14**: Migration `0006_auth_login` creates the login `pns_auth` (`NOLOGIN`; `db:roles` turns on `LOGIN` and sets its password from `DATABASE_AUTH_PASSWORD`). It is not a superuser, has no `BYPASSRLS`, owns nothing and is a member of no role. It holds `USAGE` on schema `auth` and `SELECT, INSERT, UPDATE, DELETE` on the seven auth tables (`user`, `account`, `session`, `verification`, `two_factor`, `rate_limit`, `sign_in_lockouts`), except no `DELETE` on `auth.user`. It holds nothing on any table in `public`, on schema `app` or its functions, or on `pgboss`. The same migration takes every privilege on schema `auth` and its tables away from `pns_app`. Tests: as `pns_app`, `SELECT` on `auth.account` and `auth.session` fails with `permission denied`; as `pns_auth`, `SELECT` on `public.orders`, `public.clients` and `public.users` fails with `permission denied`, and so does a call to `app.open_invite`. The catalog test pins the grants of `pns_app`, `pns_auth` and `pns_auth_fn`.
- **AC-15**: Four `SECURITY DEFINER` functions (table in Feature design) are the only way a tenant transaction changes an auth table. They are owned by the role `pns_auth_fn` (no login), which holds only the grants listed there. Each has `search_path = pg_catalog, pg_temp`, names every object with its schema, takes ids (never an email or a name), copies values from our own tables, and may be executed by `pns_app` only. Each one refuses a call outside its preconditions with SQLSTATE `PA001` and writes nothing. Tests cover each refusal: a closed invite (accepted, revoked, expired), a user who is not `invited`, another org's user, a disabled or archived user, and a reset called from a scope that is not all clients.
- **AC-16**: `Database.authDb` connects as `pns_auth` through its own pool of 5 connections. No code reads or writes an auth table through the `pns_app` pool any more. Invite create, a repeat invite, invite accept and the two factor reset call the functions inside their existing transaction. The cross org email lookup, the two factor flag on `GET /users`, Better Auth, the session guard, the lockout, the rate limit counters, the daily `auth.cleanup` job and the two terminal commands use the `pns_auth` connection. `app.open_invite` is called through one narrow method, `Database.openInvite`, on the app login with no scope. Every existing invite, sign in, two factor, password reset and admin recovery test (API and browser) still passes with its checks unchanged. Invite accept is still one transaction: of two accepts at the same moment exactly one wins and the other gets `410 INVITE_INVALID`.
- **AC-17**: `DATABASE_AUTH_URL` is required by the API, by the worker when it consumes, and by the terminal commands. On Render the launcher derives it from the migrator URL and `DATABASE_AUTH_PASSWORD`, which joins the deploy only variables and is removed from the app's environment. `render.yaml` generates the password; `.env.example`, `turbo.json`, both CI jobs and `createTestDatabase` (which now returns `authUrl`) carry it. The API refuses to start when the auth pool's login is not `pns_auth`, or is a superuser, has `BYPASSRLS`, is a member of such a role, or owns a table. `docs/runbooks/connection-budget.md` shows one API instance at 25 connections (was 20).
- **AC-18**: Migration `0006_auth_login` runs under an owner that is not a superuser, as on Render. It grants the migrator the right to `SET ROLE` to `pns_auth_fn` and grants `pns_auth_fn` `CREATE` on schema `app` before it hands the functions over, then takes `CREATE` back. The CI images job proves it: it runs the pre deploy step and the launcher with an owner login that has `CREATEDB` and `CREATEROLE` but is not a superuser.
- **AC-19**: `docs/runbooks/isolation-check.md` holds a checklist of about 15 minutes (steps in Feature design). A person (Ayaz, per `docs/phases.md`) walks it on staging and records each step as pass or fail in the verify ledger (`docs/reviews/<date>-feature-10-verify.md`, section "Staging check") with the date and the commit shown by `/healthz`. The feature's PRs merge on CI evidence (AC-12, AC-13). The scope row keeps its own staging box, and Phase 0 is not passed until that box is ticked.

## Decision

**Chosen option**: Option 1: a thin real thread on real endpoints, with the login split first (see [rationale.md](rationale.md)).

Feature 10 builds the smallest real version of "create a client, invite its user, prove the wall": three client endpoints, one thin admin page, one sheet on Overview, the tests that prove the wall in CI, and a person's check on staging. It starts by moving the Better Auth tables to their own login, as ADR 0005 decided. Feature 10 owns create and read of clients. Feature 11 keeps edit, deactivate, store setup, return address and contract. (basis: `docs/scope/foundation.md` row 10; ADR 0005; spec 0005 AC-4; spec 0006)

**Implementation skills**: `nestjs` · `nestjs-data` · `nestjs-testing` · `supabase-postgres-best-practices` · `better-auth-best-practices` · `better-auth-security-best-practices` · `shadcn` · `tanstack-query` · `tanstack-table` · `playwright-cli` (all in `.agents/skills/`)

## Feature design

### Where things live

| What | Where (suggested; follow what spec 0008 slice 3 leaves in place) |
| --- | --- |
| Client code rule, suggestion, input schema | `packages/domain/src/clients/code.ts` (pure, with unit tests) |
| Audit action, event type | `packages/shared/src/audit.ts`, `packages/shared/src/events.ts` |
| Migrations | `packages/db/migrations/0006_auth_login.sql`, `0007_client_rules.sql` (hand written, forward only) |
| Auth pool, `openInvite`, auth login check | `packages/db/src/database.ts`, `roles.ts`, `testing.ts` |
| Clients API | `apps/api/src/clients/` (module, controller, service, isolation test) |
| Store management page | `apps/web/app/(app)/stores/` |
| Client drawer (shared by `/stores` and Overview) | `apps/web/components/app/client-drawer.tsx` |
| Browser thread | `apps/web/e2e/isolation-thread.spec.ts` |
| Staging checklist | `docs/runbooks/isolation-check.md` |

### Data model

No new table and no new column. Two forward only migrations change rules and grants.

**Part A: migration `0007_client_rules` (slice 2)**

Rows written by one create (AC-1):

| Table | Values |
| --- | --- |
| `clients` | `org_id` from the session scope (never the request); `warehouse_id` the org's default warehouse; `code` in capitals; `name` trimmed; `status` `onboarding`; `shipping_only` false; `return_address` null |
| `stores` | same transaction; `client_id` the new client; `channel` `manual`; `name` "Manual and CSV"; `status` `active` |
| `audit_log` | action `client.created`; target type `client`, target id the client; `client_id` set; no detail keys |
| `outbox` | type `client.created`; `client_id` set; payload `{ clientId }`; no route |

`users`, `user_scopes` and `invites` are unchanged.

Rule changes:

1. The migration first turns stored codes into capitals (`UPDATE clients SET code = upper(code::text)`; the unique rule is already blind to letter case, so nothing can collide). Then it adds `clients_code_format_check`: `code::text ~ '^[A-Z0-9][A-Z0-9-]{0,10}[A-Z0-9]$'`. The cast to `text` matters: on a `citext` column the `~` operator ignores letter case, so without the cast small letters would pass. A stored code that breaks the rule makes the migration fail, the deploy stops and the old version keeps serving; the staging checklist looks for such codes first.
2. `REVOKE UPDATE ON clients FROM pns_app`, then `GRANT UPDATE (warehouse_id, name, status, shipping_only, return_address, archived_at) ON clients TO pns_app`. `updated_at` is set by the `set_updated_at` trigger, which needs no column grant. So `code`, `org_id`, `id` and `created_at` are fixed in the database.
3. Drop `clients_app` and `stores_app` (`FOR ALL`). Create for `pns_app`:
   - `clients_app_select`: `USING (org_id = app.org_id() AND app.client_visible(id))`
   - `clients_app_insert`: `WITH CHECK (org_id = app.org_id() AND app.all_clients())`
   - `clients_app_update`: `USING` and `WITH CHECK (org_id = app.org_id() AND app.all_clients())`
   - `stores_app_select`: `USING (org_id = app.org_id() AND app.client_visible(client_id))`
   - `stores_app_insert`, `stores_app_update`: as for clients.
   This is the same split migration 0004 made for `warehouses`. (basis: spec 0005, migration `0004_policy_hardening`)

No database check on the name (Zod only) and no new index: the list pages on `(created_at, id)` over a few hundred rows per org at most.

State transitions: none. A client is created `onboarding` and nothing in this feature changes its status.

**Part B: migration `0006_auth_login` (slice 1, its own PR, ADR 0005)**

Roles:

| Role | Login | Holds |
| --- | --- | --- |
| `pns_auth` | yes (after `db:roles`) | `USAGE` on schema `auth`; `SELECT, INSERT, UPDATE, DELETE` on the seven auth tables, without `DELETE` on `auth.user`. Nothing else |
| `pns_auth_fn` | no | Owns the four functions. `USAGE` on schemas `auth` and `app`; `EXECUTE` on `app.org_id()` and `app.all_clients()`; `auth.user` (`SELECT, INSERT, UPDATE`); `auth.account` (`SELECT, INSERT, DELETE`); `auth.two_factor` and `auth.session` (`SELECT, DELETE`); `SELECT (id, org_id, email, name, status)` on `public.users`; `SELECT (id, org_id, user_id, accepted_at, revoked_at, expires_at)` on `public.invites` |
| `pns_app` | yes | Loses every privilege on schema `auth` and its tables. Gains `EXECUTE` on the four functions |

Both new roles are created `NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT` with the "only if missing" block migration 0001 uses. Two new policies let the functions read our tables inside the caller's org only: `users_auth_fn_select ON users FOR SELECT TO pns_auth_fn USING (org_id = app.org_id())` and `invites_auth_fn_select ON invites FOR SELECT TO pns_auth_fn USING (org_id = app.org_id())`.

Handing the functions over on Postgres 16 as an owner that is not a superuser (AC-18): the migration runs `GRANT pns_auth_fn TO CURRENT_USER WITH INHERIT FALSE, SET TRUE`, grants `pns_auth_fn` `CREATE` on schema `app`, creates the functions, runs `ALTER FUNCTION ... OWNER TO pns_auth_fn`, then revokes `CREATE` on schema `app` from `pns_auth_fn`. The migrator keeps the membership (set only, no inherit) so a later migration can change the functions; that migration grants `CREATE` again for its own run.

Functions (all `SECURITY DEFINER`, `SET search_path = pg_catalog, pg_temp`, every name schema qualified, `REVOKE ALL ... FROM PUBLIC`, `GRANT EXECUTE ... TO pns_app`):

| Function | Does | Refuses (raises `PA001`, nothing written) unless | Returns |
| --- | --- | --- | --- |
| `app.auth_create_invited_user(user_id uuid)` | Inserts the `auth.user` row with `id`, `org_id`, `email` and `name` copied from `public.users`, `email_verified` false | the user is in the caller's org (`app.org_id()`) and its status is `invited` | nothing |
| `app.auth_set_invited_name(user_id uuid)` | Sets `auth.user.name` (and `updated_at`) from `public.users.name` | the same two conditions | nothing |
| `app.auth_set_credential(invite_id uuid, password_hash text)` | Deletes the user's `credential` row in `auth.account`, inserts the new one (`account_id` the user id as text, `provider_id` `credential`, `password` the hash), sets `auth.user.email_verified` true | the invite is in the caller's org, not accepted, not revoked and not expired; its user is not `disabled` or `archived`; the hash is not empty | `auth.user.two_factor_enabled` (boolean) |
| `app.auth_reset_credentials(user_id uuid)` | Deletes the user's `auth.two_factor` rows, the `credential` row in `auth.account` and every `auth.session`; sets `two_factor_enabled` false | the user is in the caller's org and the caller's scope is all clients (`app.all_clients()`) | nothing |

The raise uses a fixed message that names the function only: no id, no email. A duplicate email on `auth_create_invited_user` surfaces as the normal unique violation (`23505`).

Two notes on `citext` (the type of both email columns, installed in schema `public`). `pns_auth` reaches the type through the `USAGE` on schema `public` that every role has by default; it holds no table grant there, and that default must stay. The functions compare ids only and copy emails without comparing them, so with their pinned search path they need no `citext` operator; keep it that way.

Code moves (AC-16):

| Path today | After |
| --- | --- |
| Invite create: email lookup on `auth.user` inside the tenant transaction | Lookup on `authDb` (as `pns_auth`) before the transaction. Inside it, a new user calls `auth_create_invited_user`; a repeat invite calls `auth_set_invited_name` after the existing lock and status check on `public.users` |
| Invite accept: writes `auth.account` and `auth.user` in the tenant transaction | Order in one transaction: lock the user row, call `auth_set_credential`, mark the invite accepted with the existing guarded `UPDATE`, then the rest as today. A `PA001` from the function rolls back and answers `410 INVITE_INVALID` |
| Two factor reset: deletes in the tenant transaction | One call to `auth_reset_credentials` in the same place. The service's own user check still answers `404` first |
| `GET /users`: left join to `auth.user` | List users in the tenant transaction, then one query on `authDb` for `two_factor_enabled` of those ids |
| `app.open_invite` through `authDb` | `Database.openInvite(tokenHash)` on the app pool, no scope |
| Worker `auth.cleanup` through pg-boss's connection | One short lived connection as `pns_auth`, opened for the job and closed after it, so the budget stays at 25 |
| `auth-cli` (`invite-admin`, `recover`) | Unchanged commands; `tool-env` derives `DATABASE_AUTH_URL` like the launcher |

The lookup now sits outside the transaction, so two invites for one new email can both see "no account". The second insert then fails on the unique email inside `auth_create_invited_user` and its transaction rolls back. The invite service retries the whole create once from the lookup; the second pass sees the account and takes the existing path. The answer to the caller is the same `{ status: "sent" }` as today.

### API surface

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/clients` | POST | body (strict): `name: string` (req), `code: string` (req) | `201` `ClientDetail` | session; `@Can("clients.manage")` | `401`; `403 MFA_ENROLLMENT_REQUIRED`; `403 FORBIDDEN`; `422 VALIDATION_FAILED`; `409 CLIENT_CODE_TAKEN` (`details.field` `code`); `409 DEFAULT_WAREHOUSE_MISSING` |
| `/api/v1/clients` | GET | query `cursor` (opt), `limit` 1 to 100 (default 50) | `{ items: ClientSummary[], nextCursor }` | session; `@Can("clients.read")` | `401`; `403 MFA_ENROLLMENT_REQUIRED`; `422` bad cursor or limit |
| `/api/v1/clients/:id` | GET | path `id: uuid` | `ClientDetail` | session; `@Can("clients.read")` | `401`; `403 MFA_ENROLLMENT_REQUIRED`; `404 NOT_FOUND` |

- `ClientSummary`: `{ id, code, name, status, warehouse: { id, code, name }, createdAt }`.
- `ClientDetail`: `ClientSummary` plus `{ stores: [{ id, channel, name, status }], storesTruncated: boolean }`.
- One response schema for every role: nothing here is money or customer detail. The web parses both shapes with Zod.
- The list has no filter or search in this feature. It leaves archived clients out, as `/me/context` does. Get by id returns any client in scope with its status.
- Create inserts with `ON CONFLICT (org_id, code) DO NOTHING RETURNING`; no row back means `409 CLIENT_CODE_TAKEN`, and the transaction rolls back.
- An id that is not a UUID is refused by `ParseUUIDPipe`, as on the existing routes.
- No new permission: `clients.manage` (admin) and `clients.read` (all six) already exist in the policy table.

Role table the isolation test pins (AC-12). Fixture: org A with warehouses W1 (default) and W2, client C1 on W1 and C2 on W2; org B with its own client X.

| Caller in org A | `GET /clients` | `GET /clients/:id` | `POST /clients` |
| --- | --- | --- | --- |
| admin | C1, C2 | C1, C2 ok; X `404` | `201` |
| finance | C1, C2 | C1, C2 ok; X `404` | `403 FORBIDDEN` |
| supervisor on W1 | C1 | C1 ok; C2, X `404` | `403 FORBIDDEN` |
| operator on W1 | C1 | C1 ok; C2, X `404` | `403 FORBIDDEN` |
| client admin of C1 | C1 | C1 ok; C2, X `404` | `403 FORBIDDEN` |
| client viewer of C2 | C2 | C2 ok; C1, X `404` | `403 FORBIDDEN` |

### Screens

- **Store management (`/stores`)**: page header "Store management", main button "New client". `DataTable` with Name, Code, Warehouse (name), Status (`StatusPill`), fed by `GET /api/v1/clients` with the `Pager`. Empty state: "No clients yet" with the same button. Error state with Retry.
- **New client form**: a dialog titled "New client" with Name and Code and the button "Create client". Suggested code: take the name, keep only the letters `A` to `Z` and the digits, in capitals, and take the first 6 characters; if fewer than 2 remain, suggest nothing. The suggestion follows the name until the person types in the code field. Hint under Code: "2 to 12 letters, digits or hyphens. It cannot be changed later." The button is disabled while saving. Whether a code is free is only known on save.
- **Client drawer**: `DetailDrawer` with `useDrawerParam("client")`. Title the client name; fields Code, Status, Warehouse, Created; a list "Stores" with name, channel label ("Manual and CSV" for `manual`, "Shopify" for `shopify`) and status. States: loading, error with Retry, and "not available" on `404`. Link "Invite user" for a caller with `invites.manage`.
- **Overview "Your clients"**: a sheet under the health status with the same table and drawer. Shown when `meCan(me, "clients.read")` and not `meCan(me, "clients.manage")`, so the web tests permissions and never a role name. It lists every client in scope and ignores the client switcher.
- **Status display**: add client statuses to `apps/web/lib/status.ts` (Onboarding grey, Active green, Paused amber, Archived grey) and store statuses (Active green, Paused amber, Disconnected red, Archived grey), each with a test that compares its keys with `CLIENT_STATUSES` and `STORE_STATUSES` from `@pns/db`.
- Everything uses the tokens and components of spec 0008; no new component.

### Value sourcing

| Action | Value produced / displayed | Source |
| --- | --- | --- |
| Create client | `org_id` | `auth.scope.orgId` from the session guard (spec 0003), never the body |
| Create client | `warehouse_id` | the row in `warehouses` with `is_default` and `archived_at` null, read in the same transaction (RLS limits it to the org); none means `409` |
| Create client | `code` | body `code`, trimmed and in capitals (`normalizeClientCode` in `@pns/domain`) |
| Create client | `name` | body `name`, trimmed |
| Create client | `status`, `shipping_only`, `return_address` | constants: `onboarding`, false, null |
| Create client | store `name`, `channel`, `status` | constants: "Manual and CSV", `manual`, `active` (spec 0002) |
| Create client | audit actor | `app.user_id` from the scope (spec 0006) |
| Create client | audit `client_id`, event `client_id` and `clientId` | the new row's `id` |
| List, get | which rows | RLS under `auth.scope` (`resolveScope`, spec 0003), read fresh on every request |
| List, get | warehouse `id`, `code`, `name` | join to `warehouses` (readable org wide by `pns_app`; a client user seeing the warehouse name is accepted in spec 0008) |
| List | order and cursor | `created_at` at full precision plus `id` (`common/cursor.ts`) |
| Get | stores | `stores` rows of the client, by `created_at`, first 100; `storesTruncated` when a 101st exists |
| Form | suggested code | `suggestClientCode(name)` in `@pns/domain`, rule above |
| Drawer | invite link | the client id in the drawer plus the constant role `client_admin` |
| Invite form | ticked client and chosen role | the two query params, kept only if found in `GET /api/v1/invites/options` and in the roles the form already offers |
| Overview | whether the sheet shows | `me.permissions` from `GET /api/v1/me` |
| Invite audit rows | `client_id` | the invite's `client_ids` when it has exactly one entry, else null |
| Auth functions | email, name, org of the auth user | copied from `public.users` by id inside the function, never passed in |
| Invite accept | password hash | Better Auth `ctx.password.hash` (Argon2id), as today |
| `GET /users` | `mfaEnabled` | `auth.user.two_factor_enabled` read on `authDb` for the page's user ids; false when no row |
| Runtime | `DATABASE_AUTH_URL` | set directly, or derived by the launcher from `DATABASE_MIGRATOR_URL` and `DATABASE_AUTH_PASSWORD` |
| Runtime | auth pool size | constant 5 in `@pns/db`; no new variable |
| Staging check | commit under test | `release.commit` from `/healthz` |

### Key invariants

- A client, its manual store, its audit row and its event commit together or not at all.
- A client's org comes from the session and its code never changes after create (grant, not only code).
- Inside one org a code is unique in any letter case and always stored in capitals.
- Only an all clients scope can insert or update `clients` and `stores`; a client scope can only read its own.
- A client the caller cannot see is indistinguishable from one that does not exist, in the API and on screen.
- The login that runs tenant queries cannot read or write any auth table; the login that runs auth cannot read any tenant table.
- A tenant transaction changes auth tables only through the four functions, each inside the caller's org.
- Invite accept stays one transaction, with the user row locked first.

### Security model

- **Who does what**: admin creates clients. All six roles read the clients in their scope. Nobody edits or deletes in this feature.
- **Three walls for a cross client read**: the policy guard (`@Can`), the service (zero rows means `404`), and RLS under the caller's scope. The web hides and shows "not available", but the server decides.
- **Tenant ids**: never taken from the body, the query or a cookie. The strict body schema refuses extra keys.
- **Denied means not found**: `404 NOT_FOUND`, same body as a missing id, no audit row (owner answer Q3). A refused action (wrong role) stays `403` with `authz.denied`, as spec 0005 and spec 0006 set.
- **Audit**: required here because the feature changes who can reach what. Rows hold ids only.
- **Auth tables**: reachable only by `pns_auth` and by four narrow functions. The functions take ids, check the org and the state themselves, and cannot be called by `pns_auth`, `pns_relay` or `PUBLIC`. This keeps auth data secret from the tenant login; it does not protect credentials against arbitrary SQL run as `pns_app`, which sets the scope the functions trust (ADR 0005, "Limit of the split").
- **Secrets**: `DATABASE_AUTH_PASSWORD` lives only in the environment or Render's secret group, is never logged, and is dropped from the app process by the launcher.
- **Compliance**: no regulated data is added. User emails and names stay where they are today.

### Configuration required

- `DATABASE_AUTH_URL`: the `pns_auth` connection string. API, worker (when it consumes), `auth-cli`. Derived on Render.
- `DATABASE_AUTH_PASSWORD`: the password `db:roles` sets on `pns_auth` (16 characters or more, like the other two). Pre deploy step, `db:roles`, tests, CI. Generated by `render.yaml` in `pns-staging-api-secrets`.
- Add both wherever `DATABASE_RELAY_URL` and `DATABASE_RELAY_PASSWORD` appear today: API and worker env schemas, `runtime-env.ts` (and its deploy only list), `predeploy.ts`, `tool-env.ts`, the test harness, `.env.example`, `turbo.json`, `render.yaml`, both jobs in `.github/workflows/ci.yml`.
- Render could not be reached while this spec was written, so it is not confirmed that a Blueprint sync creates a new generated value in a secret group that already exists. The deploy runbook tells the person to check that `DATABASE_AUTH_PASSWORD` exists before the slice 1 deploy and to add a long random value by hand if it does not. Without it the pre deploy step fails and the old version keeps serving.

### Staging checklist (`docs/runbooks/isolation-check.md`, AC-19)

1. Before the slice 1 deploy: `DATABASE_AUTH_PASSWORD` exists in `pns-staging-api-secrets` (add it by hand if not).
2. Before the slice 2 deploy: `select id, code from clients where upper(code::text) !~ '^[A-Z0-9][A-Z0-9-]{0,10}[A-Z0-9]$'` in the Render shell returns no row (the migration puts codes in capitals itself, so only length and characters can fail). Fix any row by hand first.
3. Sign in as an admin with two factor. Note the commit from `/healthz`.
4. Store management: create client A and client B.
5. Open A, "Invite user", send to a made up address. Staging mail goes to the log: read the link under `mail:log` (deploy runbook, section 2).
6. In a private window accept the invite, set a password and two factor. Overview shows only A. Its drawer shows the "Manual and CSV" store.
7. In that window open `/?client=<B id>` ("not available"), `/stores` (not found page), `/api/v1/clients/<B id>` (`404`, `NOT_FOUND`) and `/api/v1/clients` (only A).
8. As the admin, invite a client viewer for B. That user sees only B and gets the same three refusals for A.
9. As the admin open `/api/v1/audit?limit=100` and find the AC-11 rows, with no email in any of them.
10. Write each step as pass or fail in the verify ledger with the date, the person and the commit. Tick the staging box in the scope row.

The two test clients stay on staging; nothing deletes a client.

### Critical test scenarios

- Happy path: an admin creates a client; the four rows exist; a rollback forced after the store insert leaves none; the event is marked sent with no job, verifies **AC-1**.
- Validation: names of 0 and 121 characters, codes `A`, `-AB`, `AB-`, `A B`, 13 characters, and `ab-1` (stored as `AB-1`); a second `ab-1` in the same org gets `409`, in another org `201`, verifies **AC-2**.
- Failure case: an org whose default warehouse is missing or archived gets `409 DEFAULT_WAREHOUSE_MISSING` and no row, verifies **AC-3**.
- Failure case: two creates with the same code at the same moment: one `201`, one `409`, one client, one store, one audit row, verifies **AC-1**, **AC-4**.
- Auth and permission: the role table above, call by call; a body with `orgId` of org B gets `422`; signed out `401`; an admin without two factor `403 MFA_ENROLLMENT_REQUIRED`; a refused create writes `authz.denied`; a refused read writes no audit row, verifies **AC-4**, **AC-5**, **AC-6**, **AC-12**.
- Paging: 3 clients with `limit=2` give two pages with no repeat; an archived client is absent from the list, verifies **AC-5**.
- Database: as `pns_app` under a client scope, insert and update on `clients` and `stores` fail or change nothing; under an all clients scope `UPDATE clients SET code` fails with `permission denied`; a small letter code inserted by the owner fails the CHECK, verifies **AC-7**.
- Screens: the form suggests `ACMETE` for "Acme Tees", keeps a typed code, shows the `409` under Code; the drawer has no edit control; the invite link opens the form with the client ticked and Client admin chosen; a `clientId` not in the options is ignored, verifies **AC-8**, **AC-9**.
- Auth and permission on screen: a client admin sees only their client on Overview; another client's link shows "not available"; `/stores` is the not found page; an admin sees no "Your clients" sheet, verifies **AC-10**.
- Audit: after the thread, each listed action exists once per step; invite rows for one client carry its `client_id`, a staff invite carries null; no row contains the invited email, verifies **AC-11**.
- Whole thread in the browser, as written in AC-13, verifies **AC-13**.
- Grants: the two `permission denied` directions, the catalog pins, and `pns_app` is not a member of `pns_auth` or `pns_auth_fn`, verifies **AC-14**.
- Functions: each refusal listed in AC-15 raises `PA001` and leaves every table unchanged; `pns_auth` and `pns_relay` cannot execute them, verifies **AC-15**.
- Regression: the existing invite, sign in, two factor, password reset and recovery suites pass; two accepts at once give one winner and one `410`; two invites for one new email at once both answer `sent` and leave one user, verifies **AC-16**.
- Boot: the API refuses to start with `DATABASE_AUTH_URL` pointing at `pns_app`, at a superuser, or missing; the launcher derives the URL and drops the password, verifies **AC-17**.
- Deploy: the CI images job runs the pre deploy step as an owner that is not a superuser and the API then starts, verifies **AC-18**.

## Build plan

Tracer Bullet. The login split goes first because ADR 0005 sets it as this feature's first slice and it changes the ground the invite step stands on; the thread is then built and tested once, on the final layout. Slices 2 and 3 are the thread itself, API then screens. Each slice is one PR and needs both approvals.

**Slice 1: the auth login split (ADR 0005), its own PR**
1. Write migration `0006_auth_login.sql`: the two roles, grants, revokes, the two policies, the four functions and the hand over, satisfies **AC-14**, **AC-15**, **AC-18**.
2. Extend `db:roles`, `testPasswords` and `createTestDatabase` (`authUrl`); add the two variables everywhere listed under Configuration; update `render.yaml`, satisfies **AC-17**.
3. Give `Database` the auth pool (constant 5), `checkAuthLogin` and `openInvite`; wire the boot check, satisfies **AC-16**, **AC-17**.
4. Move the code paths in the table "Code moves": invite service, users controller, worker cleanup, `auth-cli`, satisfies **AC-16**.
5. Add the grant, function and boot tests; update tests that read auth tables as `pns_app`; run the whole auth suite (API and browser), satisfies **AC-14**, **AC-15**, **AC-16**.
6. Change the CI images job to run the pre deploy step as an owner that is not a superuser, satisfies **AC-18**.
7. Update `docs/runbooks/connection-budget.md` (25 per instance, peak about 55 of 100) and `docs/runbooks/deploy.md` (the secret check), satisfies **AC-17**.

**Slice 2: clients API, audit and the API isolation test**
8. Write migration `0007_client_rules.sql`; change the fixture code `Q` in `packages/db/src/schema.test.ts` and any RLS test that writes clients or stores from a client scope, satisfies **AC-7**.
9. Add the code rule, `normalizeClientCode`, `suggestClientCode` and the input schema to `@pns/domain` with unit tests, satisfies **AC-2**.
10. Add `client.created` to the audit registry and the event registry (no route), satisfies **AC-1**, **AC-11**.
11. Build the clients module: create, list, get, with their Zod response schemas, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-4**, **AC-5**, **AC-6**.
12. Set `client_id` on the invite audit rows that name one client, satisfies **AC-11**.
13. Write the API isolation test (two orgs, six roles, the role table, the database checks), satisfies **AC-12**.

**Slice 3: the screens and the browser thread (needs spec 0008 slice 3 merged)**
14. Replace the `/stores` placeholder with the list and the "New client" form, satisfies **AC-8**.
15. Build the client drawer and the invite link; make the invite form read `clientId` and `role`, satisfies **AC-9**.
16. Add the "Your clients" sheet to Overview; add the client and store status displays, satisfies **AC-8**, **AC-10**.
17. Write the browser thread test and run axe again on Overview with the sheet, satisfies **AC-13**, **AC-11**.

**Slice 4: the staging check**
18. Write `docs/runbooks/isolation-check.md`, satisfies **AC-19**.
19. A person walks it on staging and records the result in the verify ledger; the staging box in the scope row is ticked, satisfies **AC-19**.

## Consequences

**Positive**:
- The wall between clients is proven three ways: an API test for all six roles, a browser test of the whole path, and a person on staging.
- Passwords, sessions and two factor secrets are out of reach of the login that runs every tenant query, enforced by grants.
- Every later feature inherits a tested pattern: thin controller, RLS under the caller's scope, `404` for out of scope, audit and event in the same transaction.
- A client always has its "Manual and CSV" store, so manual orders and CSV import (features 16 and 22) have a home from day one.

**Negative / tradeoffs**:
- Slice 1 touches every auth path at once. The existing auth suites are the safety net; a gap in them is a gap here.
- Migration 0006 does not work with the API version before it (the old code reads auth tables as `pns_app`). Spec 0007 notes that migrations should stay compatible with the previous version so a rollback works. Here sign in breaks for the old instance during that one deploy (up to 60 seconds), and a rollback below slice 1 is not possible: fix forward. Accepted because production does not exist and staging has no users. See Follow-up.
- One more pool (5 connections per API instance), one more secret. A missing secret stops the deploy before any migration, which is safe but blocks.
- Three grant sets (`pns_app`, `pns_auth`, `pns_auth_fn`) must stay in step with every later change to the auth tables; a new auth table needs its `pns_auth` grant in the same migration.
- `clients` and `stores` can be written by staff scopes only. If a client admin should connect their own store later, feature 11 or 23 must loosen that in its own spec.
- A code is fixed for good. A typo needs the database owner, until feature 11 decides whether a rename path exists.
- Under a scope that lists clients (client users, supervisors, operators), `SELECT ... FOR UPDATE`, `FOR SHARE` or `FOR KEY SHARE` on `clients` or `stores` returns no rows, because Postgres applies the update policy to locking reads. Nothing locks these tables from such a scope today; a later feature that must lock a client row from one does it through an all clients scope or a narrow function.
- A cross client attempt leaves no audit row, so probing shows only in request logs until feature 60 adds burst alerts.
- `GET /users` now makes two queries on two logins.
- Finance, supervisor and operator users also see "Your clients" on Overview, because the web hides by permission and never by role name.
- Phase 0 stays open until a person walks staging, and staging does not exist yet (feature 3's last box).
- The two staging test clients stay there; nothing deletes a client.

**Neutral**:
- No new table or column; two hand written migrations, 0006 and 0007.
- The Store management nav row keeps `clients.manage`; only its placeholder is replaced.
- The invite create flow gains one retry for a rare race that exists today without it.
- ADR 0005 already carries the line "spec 0009 holds the exact function and secret list".

## Follow-up

- [x] Owner: confirm or overrule the answers taken as "recommended" (accepted 22 Dec 2026) (list in [rationale.md](rationale.md), "Decision log"), including the points added while writing.
- [x] Owner: decide the migration 0006 compatibility point above (accepted as written, 22 Dec 2026). Recommended: accept it as written, since nothing but staging runs it. The other way is to move the revoke on `pns_app` into migration 0007, which keeps a rollback possible but leaves the hole open until slice 2.
- [ ] Owner: create staging on Render (feature 3's open box). Slice 4 cannot run without it.
- [ ] Spec 0008 slice 3 (shell, `/me/context`, `/stores` placeholder, `/users/invites`) merges before slice 3 of this spec starts.
- [ ] Scope row 10: add a box for the staging check by a person, beside the usual boxes.
- [x] `/sync`: `docs/phases.md` and `docs/workflow.md` named `pnpm run gate phase-0`, which does not exist. The staging checklist is the Phase 0 exit check; both files corrected (23 Dec 2026).
- [ ] `/sync`: record in `AGENTS.md` the auth pool, the two variables, the four functions and the rule that a new auth table grants `pns_auth` in its own migration. Note in spec 0004 that its grants paragraph is amended by ADR 0005, and in spec 0008 that the Store management row is built (that last part done, 22 Dec 2026).
- [ ] Feature 11 (client and store management): edit, deactivate, store setup, return address, contract, an archived filter and search on the list, and whether a code can ever be renamed.
- [ ] Feature 60 (monitoring and alerts): alert on a burst of `404` answers on client routes from one user.
- [ ] When Render is reachable: confirm how a Blueprint sync treats a new generated secret in an existing group, and shorten the runbook step if it creates it.

## Build amendments (22 Dec 2026)

Made during slice 3 and its Fable review, on the owner's standing instruction to take the recommended answer; listed here so the owner can overrule them.

- **A1. A store's channel shows only when its name does not already say it (AC-9).** The default store is named "Manual and CSV", which is also its channel's label, so the drawer shows that text once. A renamed manual store, or any Shopify store, shows both lines.
- **A2. The invite link fills in client roles only, all or nothing (AC-9).** If the client or the role in the link is not one the caller may use, or the role is a staff role, the form opens as usual. The ticked client stays when the person switches between Client admin and Client viewer.
- **A3. The New client dialog cannot be closed while it saves (AC-8).** A client cannot be deleted, so Cancel must not seem to stop a create that is already on its way.

## Rationale

Reasoning, options and the decision log: see [rationale.md](rationale.md).
