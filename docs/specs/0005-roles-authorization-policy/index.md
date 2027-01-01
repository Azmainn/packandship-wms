# 0005. Roles and authorization policy

**Date**: 2026-12-21
**Status**: In Progress

## Summary

This spec decides who may do what. Every org has the same six fixed roles, and each user holds exactly one. A single permission table in `packages/domain` lists every action and the roles allowed to do it. The API checks that table on every route, and anything not listed is refused. The same module decides what each role may see: warehouse roles see no money at all, finance sees customer details masked, and client users see only their own clients. When building, controllers declare the action they perform, a guard checks it before any work happens, and responses go through a shape made for the caller's audience, so hidden fields are never sent.

## Requirements

**User stories**:
- As an owner, I want each role to reach only the work it does, so that a mistake or a stolen login can't reach money, users or other clients.
- As a warehouse operator, I want a screen that shows only my floor work, with no prices, so that I'm not distracted and can't leak margins.
- As finance, I want cost, markup and margin, but not full customer addresses, so that I can bill without handling private data I don't need.
- As a client admin, I want to manage my own team and orders, and never see another client's data.
- As Ayaz (two key reviewer), I want one table that lists every permission, so that I can review access in one place.

**Acceptance criteria**:
- **AC-1**: `packages/domain/src/policy` holds the six roles, the action list and one permission table (Feature design, Permission table). `can(role, action)` returns true only for a role listed for that action; an unknown action, an unknown role or an empty list returns false. A unit test pins the whole table (every role against every action), so any change to access shows up as a reviewed diff.
- **AC-2**: Every Nest route under `/api` (the `v1` routes and `health`) declares exactly one action with `@Can(action)`, or is marked `@Public()`, at method level or inherited from the class (read with `getAllAndOverride`, method wins). The API refuses to start if any route has neither or both, and a test lists every registered route and checks it the same way. Better Auth's `/api/auth/*` routes are not Nest routes; spec 0004's allow list covers them, and the sign in and security pages need no action.
- **AC-3**: A signed in user whose role may not do the route's action gets `403 { code: "FORBIDDEN", message: "Not allowed" }` before the handler runs, with no database write. The guard runs after the session guard, so a missing session is still `401` and a missing two factor setup is still `403 MFA_ENROLLMENT_REQUIRED` (spec 0004). This changes one code from spec 0004: a role outside `invites.manage` (for example an operator calling `POST /invites`) now gets `FORBIDDEN`, not `INVITE_NOT_ALLOWED`. `INVITE_NOT_ALLOWED` stays for a client admin inviting a role or client they may not; the test in `auth-rules.e2e.test.ts` and spec 0004 AC-12 are updated to match.
- **AC-4**: A record outside the caller's scope answers `404 { code: "NOT_FOUND" }`, exactly as a record that doesn't exist, never `403`. Row level security (spec 0003) hides it, and the service treats zero rows as not found.
- **AC-5**: Money visibility follows the role. `admin` and `finance` may receive carrier cost, markup, margin and client price. Client roles may receive client price only. `supervisor` and `operator` receive no money field at all. Each response with money goes through `project(audience, value)` from the policy module with one Zod output schema per audience, and unknown keys are stripped. A test per such endpoint (from feature 11 on) signs in as each role and checks the keys present. In this feature the projection is covered by domain unit tests.
- **AC-6**: Customer details (ship to) are shown in full to `admin`, `supervisor`, `operator` and client roles (their own orders only), and masked for `finance`. Masking uses `maskShipTo` from the policy module: name becomes initial plus masked surname (`"J. D***"`), company, address lines, email and phone become null, postal code keeps its first 3 characters (`"787**"`), and city, region and country stay. Masking happens on the server before the response is built. Unit tests cover each field and empty values.
- **AC-7**: The routes that exist today move to the policy, and their behaviour stays as spec 0004 defined it: `me.read` (every role), `invites.read`, `invites.manage` (admin, client admin, with the invite validation rules unchanged), `users.read` (admin sees all users; client admin now sees only users who hold at least one client scope, all of them inside the caller's clients, and no warehouse scope; applied in SQL before the cursor and limit, so pages are never short; pending invitees are not users with scopes yet and show under `/invites`), `users.reset_two_factor` (admin). The handwritten role checks in `users.controller.ts`, `invites.controller.ts` and `invite.service.ts` are removed.
- **AC-8**: `GET /api/v1/me` also returns `permissions: string[]` (every action in the table the caller's role may do, including ones without endpoints yet) and `visibility: { money: "full" | "client_price" | "none", customer: "full" | "masked" }`. The web app hides every navigation item and button whose action is not in `permissions`. The server still enforces every check.
- **AC-9**: A transaction with a client only scope (as `pns_app`) cannot: insert a `user_scopes` row for a warehouse, for a client outside its scope, or for a user who is staff or already holds a client outside its scope, or update any `user_scopes` row whose current client is outside its scope; insert a `users` row with a staff role, or update any `users` row that is a staff user or holds a scope outside its clients; or write `org_settings` or `warehouses`. Each attempt fails with `42501` (insert) or touches zero rows (update). Reads of `users` and `user_scopes` stay org wide at the database layer, because `resolveScope` reads the caller's own scopes (spec 0003); which users an endpoint returns is the service's job (AC-7). All clients scopes (`clientIds: "all"`: admin, finance and the bootstrap scope for invite accept) still can write; finance is stopped by the policy, not the database, which is accepted because no finance endpoint writes these tables. This closes the feature 5 review finding. Added 22 Dec 2026 (security audit S-6, migration `0008_account_guards`): nor write an `invites` row for a user who is staff or holds a client outside its scope. In any scope, `app.auth_set_credential` accepts an ordinary invite only for an `invited` user and a recovery link only for an `active` one, and a recovery link can name no clients or warehouses.
- **AC-10**: `pns_app` can no longer `DELETE` from `auth.user` (nothing in our code or the allowed Better Auth routes deletes users; cascades run from the child tables), checked with `has_table_privilege`. Column level limits on `auth.user` updates are out of scope. Better Auth's sign out, session cleanup and two factor reset still work (they delete from `auth.session`, `auth.verification`, `auth.two_factor`, `auth.account`), checked by the existing spec 0004 tests.
- **AC-11**: Every refusal from AC-3 writes one structured log line through Nest's `Logger("Authz")`: `{ event: "authz.denied", userId, role, action, route }`, where `route` is the matched pattern (`POST /api/v1/invites/:id/resend`), never the URL with ids or query. No customer data, request body or token. `MFA_ENROLLMENT_REQUIRED` and `401` answers don't log it. Feature 8 later moves this into the audit log.
- **AC-12**: A user's role and scopes always agree, checked by `scopesFitRole(role, { clientIds, warehouseIds })` in the policy module: `admin` and `finance` hold no scopes; `supervisor` and `operator` hold at least one warehouse scope and no client scope; client roles hold at least one client scope and no warehouse scope. Today the only writer is the invite service: it runs the check on the invite payload at create and on the stored invite at resend, replacing the shape part of its own `authorize()`, and keeps the error `422 { code: "INVITE_SCOPE_INVALID" }`. Recovery invites (two factor reset, `auth:recover`) keep the user's existing scopes and are exempt. Scopes are written to `user_scopes` at accept, as the code does today.

## Decision

**Chosen option**: Option 1: our own permission table and guard (see [rationale.md](rationale.md)).

A pure table in `packages/domain` (no I/O, no Nest), a `@Can(action)` decorator plus a global `PolicyGuard` in the API, per audience output schemas for money, and `maskShipTo` for customer details. Row level security stays the last line of defence; this layer decides actions and fields. Roles are fixed (six, one per user, no custom roles), per the owner on 21 Dec 2026.

**Implementation skills**: `nestjs` · `nestjs-feature` · `nestjs-testing` (`.agents/skills/`), for guard and decorator patterns. `nestjs-auth` describes `@nestjs/authorization`, which we do not use (rationale).

## Feature design

### Roles (fixed, one per user)

| Role | Kind | Works on | Two factor (spec 0004) |
| --- | --- | --- | --- |
| `admin` | staff | everything in the org | required |
| `finance` | staff | money, markup, billing; no users, no floor work | required |
| `supervisor` | warehouse | floor work plus approvals, voids, holds, batches | optional |
| `operator` | warehouse | receive, pick, pack, scan, buy and print labels | optional |
| `client_admin` | client | own clients: team, orders, wallet top up | required |
| `client_viewer` | client | own clients: read only | optional |

### Permission table

`A` admin, `F` finance, `S` supervisor, `O` operator, `CA` client admin, `CV` client viewer. Client roles act only inside their own clients (RLS), warehouse roles only inside their warehouses' clients (spec 0003). Actions without an endpoint yet are listed so later features add routes, not rules; changing a row is a two key change.

| Action | A | F | S | O | CA | CV | Endpoint today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `me.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `GET /me` |
| `users.read` | ✓ | | | | ✓ | | `GET /users` |
| `users.reset_two_factor` | ✓ | | | | | | `POST /users/:id/two-factor/reset` |
| `invites.read` | ✓ | | | | ✓ | | `GET /invites`, `GET /invites/options` |
| `invites.manage` | ✓ | | | | ✓ | | `POST /invites`, `/:id/resend`, `/:id/revoke` |
| `clients.read` (names, for lists and invite options) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | later (used by `GET /invites/options` today through `invites.read`) |
| `clients.manage` (store management, onboarding) | ✓ | | | | | | later |
| `orders.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | later (feature 11) |
| `orders.create` (manual and CSV) | ✓ | | ✓ | | ✓ | | later |
| `orders.edit` (complete an incomplete order, spec 0019) | ✓ | | ✓ | | ✓ | | later |
| `orders.hold` (hold, release, cancel before shipping) | ✓ | | ✓ | | ✓ | | later |
| `orders.notes` | ✓ | ✓ | ✓ | ✓ | ✓ | | later |
| `labels.buy` (and print, reprint) | ✓ | | ✓ | ✓ | | | later |
| `labels.void` (before handoff) | ✓ | | ✓ | | | | later |
| `batches.manage` | ✓ | | ✓ | | | | later |
| `dispatch.work` (scan, SCAN form, handoff) | ✓ | | ✓ | ✓ | | | later |
| `stock.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | later |
| `catalog.manage` (add and edit products; spec 0014, 25 Dec 2026) | ✓ | | ✓ | | | | `POST /skus`, `PATCH /skus/:id` |
| `stock.work` (receive, pick, pack, count) | ✓ | | ✓ | ✓ | | | later |
| `stock.approve` (adjustments, count variances, special work) | ✓ | | ✓ | | | | later |
| `returns.work` | ✓ | | ✓ | ✓ | | | later |
| `returns.request` (open an RMA) | ✓ | | ✓ | | ✓ | | later |
| `markup.manage` | ✓ | ✓ | | | | | later |
| `billing.read` (wallet, transactions, invoices) | ✓ | ✓ | | | ✓ | ✓ | later |
| `wallet.top_up` | ✓ | ✓ | | | ✓ | | later |
| `billing.manage` (service charges, credits) | ✓ | ✓ | | | | | later |
| `reports.read` | ✓ | ✓ | ✓ | | ✓ | ✓ | later |

### Visibility

| Role | `money` | `customer` |
| --- | --- | --- |
| `admin` | `full` (cost, markup, margin, client price) | `full` |
| `finance` | `full` | `masked` |
| `supervisor`, `operator` | `none` (no money field at all) | `full` (needed to pack and ship) |
| `client_admin`, `client_viewer` | `client_price` | `full`, own orders only |

**Changed by spec 0029 (1 Jan 2027, ADR 0007 item 8), in force once 0029 PR 1 is on `main`:** the money levels become `platform`, `three_pl` and `client_price`; `full` and `none` go away. `admin` and `finance` get `three_pl` (the platform's price to the 3PL, the 3PL's own markup and the client price, never the carrier cost, except in the house 3PL, whose platform markup is zero). `supervisor`, `operator`, `client_admin` and `client_viewer` get `client_price`. No role maps to `platform`; only a platform scope in Master Control reads at that level (spec 0032), through a second permission table, `PLATFORM_PERMISSIONS`, and the audit actor kind `platform`. The `customer` column is unchanged.

### Code shape

- `packages/domain/src/policy/`: `roles.ts` (`ROLES`, kinds), `actions.ts` (`ACTIONS` as a const list), `table.ts` (`PERMISSIONS: Record<Action, readonly Role[]>`), `can.ts`, `visibility.ts` (`visibilityFor(role)`, `project(audience, value, schemas)`), `mask.ts` (`maskShipTo`), `scopes.ts` (`scopesFitRole`). Pure, only `zod`.
- Roles have one source: `packages/domain` owns `ROLES` with each role's kind and whether two factor is required; `session-policy.ts` and the database schema import them.
- `apps/api/src/auth/policy.guard.ts`: global guard registered as an `APP_GUARD` after `CsrfGuard` and `SessionGuard` in the same providers list in `auth.module.ts`. Reads `@Can` metadata; `@Public` routes skip it. On refusal: log `authz.denied` (AC-11), throw `ApiError(403, "FORBIDDEN", "Not allowed")`.
- `apps/api/src/auth/decorators.ts`: `Can(action: Action)`, beside `Public` and `AllowWithoutMfa`.
- Boot check: on `onApplicationBootstrap`, walk every Nest controller route the `DiscoveryService` finds (everything served under `/api`, `health` included) and throw if any has neither or both of `@Can`/`@Public` (AC-2). Only Better Auth's handler, mounted outside Nest at `/api/auth/*`, is outside the scan.
- `RequestAuth` gains nothing new: role and scope already come from the session guard. Object rules (a client admin only managing invites whose clients are all theirs) stay in the service, backed by RLS, and answer 404 when out of scope (AC-4).

### API surface (changes only)

| Endpoint | Method | Change | Auth | Errors |
| --- | --- | --- | --- | --- |
| `/me` | GET | adds `permissions`, `visibility` | `me.read` | 401 |
| `/users` | GET | client admin allowed, sees only users whose scopes are all in their clients | `users.read` | 401, 403 |
| every other `/api/v1` route | any | role check moves from code to `@Can` | as the table | 403 `FORBIDDEN` |

### Value sourcing

| Action | Value | Source |
| --- | --- | --- |
| any route | caller's role | `public.users.role` via the session guard (spec 0004), never the request |
| any route | the action | the route's `@Can` metadata |
| `GET /me` | `permissions` | `PERMISSIONS` filtered by role |
| `GET /me` | `visibility` | `visibilityFor(role)` |
| a money response | which fields | `visibilityFor(role).money`, then the audience's output schema |
| a ship to response | masked or full | `visibilityFor(role).customer`, then `maskShipTo` |
| `GET /users` (client admin) | which users | `user_scopes` rows: at least one client row, every row's `client_id` in the caller's scope, no warehouse rows (SQL filter before paging) |

### Database changes (migration `0004_policy_hardening`, forward only)

- Helper `app.all_clients() RETURNS boolean`: exactly `current_setting('app.client_ids', true) = '*'`, `STABLE`, `REVOKE ALL FROM PUBLIC`, `EXECUTE` to `pns_app`, like the other helpers.
- Helper `app.user_in_scope(target uuid) RETURNS boolean`, `SECURITY DEFINER` owned by the migrator (so it reads `users` and `user_scopes` without RLS recursion), `search_path` pinned to `pg_catalog, pg_temp`, `EXECUTE` to `pns_app` only: true when the target user is in the current org, has a client role, and every `user_scopes` row it already holds has a `client_id` that passes `app.client_visible`.
- `user_scopes` policy `WITH CHECK`: `org_id = app.org_id() AND (app.all_clients() OR (client_id IS NOT NULL AND app.client_visible(client_id) AND app.user_in_scope(user_id)))`. So a client only scope can grant its clients only to a client user who is already wholly inside its clients (or a new user with no scopes yet), never to another team's user, and an update can't move a row to such a user.
- `user_scopes` gets per command policies: `SELECT` stays `org_id = app.org_id()`; `UPDATE` adds `USING (org_id = app.org_id() AND (app.all_clients() OR (client_id IS NOT NULL AND app.client_visible(client_id) AND app.user_in_scope(user_id))))`.
- `users` policy `WITH CHECK`: `org_id = app.org_id() AND (app.all_clients() OR role IN ('client_admin', 'client_viewer'))`; per command `UPDATE USING` adds `app.all_clients() OR app.user_in_scope(id)`. `SELECT` stays org wide.
- `org_settings`, `warehouses`: `USING` unchanged, `WITH CHECK` adds `app.all_clients()`.
- `org_counters` unchanged (client admins create manual orders, which take a number).
- `REVOKE DELETE ON auth.user FROM pns_app`.

### Key invariants

- Deny by default: a route with no `@Can` cannot start the app; an action not in the table is refused.
- The role always comes from the database through the session, never from the request.
- A field a role may not see is never serialized (stripped by the audience schema), never just hidden in the UI.
- Role and scopes agree (AC-12).

### Security model

Three layers, each enough on its own for its job: the policy guard (may this role do this action), the service plus RLS (on which records), and the audience schemas and masking (which fields). Two key paths: `packages/domain/src/policy/`, `apps/api/src/auth/`, migrations.

### Configuration required

None.

### Critical test scenarios

- Table snapshot: all 6 roles against all actions, verifies **AC-1**.
- Route scan: every Nest route under `/api` (`health` and all `v1` routes) has exactly one of `@Can` or `@Public`; a test controller missing both stops the boot, verifies **AC-2**.
- As `pns_app` with a client only scope: granting its own client to another team's user, or moving an allowed `user_scopes` row to that user, fails; granting to its own client user succeeds, verifies **AC-9**.
- Each role calls each existing route: allowed ones answer as before, others `403 FORBIDDEN` with nothing written, verifies **AC-3**, **AC-7**.
- A client admin resends another client's invite by id: `404`, verifies **AC-4**.
- `project` for each audience on a sample money object; `maskShipTo` on full and partial addresses, verifies **AC-5**, **AC-6**.
- `GET /me` for each role returns the expected `permissions` and `visibility`; the web hides Users and Invites for operators (Playwright), verifies **AC-8**.
- As `pns_app` with a client scope: each forbidden write gets `42501`; with an all clients scope it succeeds, verifies **AC-9**.
- Grants test on schema `auth`, plus the spec 0004 suites still green, verifies **AC-10**.
- A refused call logs one `authz.denied` line without the body, verifies **AC-11**.
- Invites and user writes with mismatched role and scopes get `422`, verifies **AC-12**.

## Build plan

Tracer bullet: one route goes through the whole path first, then the rest move over.

1. Policy module in `packages/domain` (roles, actions, table, `can`, `visibilityFor`, `maskShipTo`, `scopesFitRole`, `project`) with unit tests and the table snapshot, satisfies **AC-1**, **AC-5**, **AC-6**, **AC-12**.
2. `@Can`, `PolicyGuard`, the denial log line and the boot check; put `GET /me` through it end to end and add `permissions` and `visibility`, satisfies **AC-2**, **AC-3**, **AC-8**, **AC-11**.
3. Move `users` and `invites` routes onto `@Can`, remove the handwritten checks, add the client admin user list, use `scopesFitRole` in the invite service, satisfies **AC-4**, **AC-7**, **AC-12**.
4. Migration `0004_policy_hardening` with the RLS and grant tests; update any existing test that writes these tables under a client only scope (`rls.test.ts`, `schema.test.ts`, `packages/shared` settings tests) and any that deletes `auth.user` as `pns_app`, satisfies **AC-9**, **AC-10**.
5. Web: read `permissions` from `/me` and hide what the role can't use; the Users page also serves client admins (filtered list). Playwright adds an operator and a client admin, invited through the e2e global setup's first admin, satisfies **AC-7**, **AC-8**.
6. Role by route integration test across all six roles, satisfies **AC-3**, **AC-7**.

## Consequences

**Positive**:
- One reviewed table answers "who can do what" for the whole product; later features add routes against existing actions.
- Money and customer data are cut on the server, so a UI bug can't leak them.
- The client scope gap in org level tables (feature 5 review) is closed in the database too.

**Negative / tradeoffs**:
- Fixed roles: an org that wants, say, a "read only finance" role needs a code change and a new row in the table.
- Every new endpoint needs an action and, for money, an audience schema per role kind. This is more code per endpoint, on purpose.

**Neutral**:
- `GET /users` now allows client admins, so the web needs a client admin view of Users (same page, filtered).
- `@nestjs/authorization` can be revisited when the API moves to Nest 12.

## Follow-up

- [ ] Feature 8: move `authz.denied` into the audit log; log role and scope changes there too.
- [ ] Feature 11 onward: each endpoint with money or ship to fields adds its audience schemas and a per role key test (AC-5, AC-6).
- [ ] When Nest 12 is possible (nestjs-zod support), weigh `@nestjs/authorization` against this module.

## Rationale

See [rationale.md](rationale.md).
