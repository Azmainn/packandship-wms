# 0032. Platform role, Master Control and the finance screen shell

**Date**: 2027-01-01
**Status**: Accepted (Ayaz, 1 Jan 2027)
Edited 2 Jan 2027: one update rule on `organizations`, for the 3PL's statement name of spec 0030 (Ayaz, 2 Jan 2027).

## Summary

Pack and Ship is both the software company (the platform) and one of the 3PLs that use the software. This spec gives a Pack and Ship staff account a second, stronger mode called Master Control: it can look at every 3PL's money, read only, with every look written down, and it is the only place where platform money rules are changed. The same account, in 3PL mode, keeps working as normal staff of Pack and Ship's own Florida 3PL (the house 3PL) and of no other. For building, it means one migration, a new kind of database scope with a flag, a second permission table, three terminal commands, a small set of `/api/v1/platform` routes and a screen shell that the markup and wallet specs fill in.

**Owner basis (Ayaz, 1 Jan 2027; ADR 0007)**:
- In Phase 2 Master Control opens money only. Orders, stores and shopper details come later, after Azman's yes on ADR 0007 item 7. The database rules (read only, every look logged) are built now.
- Two platform roles: `platform_admin` may do everything, `platform_finance` all the money work.
- Platform people are added, changed and recovered from the terminal only.
- A 3PL's admin sees platform changes that affect it, shown as "Pack and Ship platform", and never the platform's looks.
- Pack and Ship's own 3PL is the house 3PL: it pays no platform markup and no software fee, and still shows in the usage numbers.
- One account, two modes, with a toggle in the sidebar labelled "Master Control" and "3PL mode". Every platform person is an admin or finance user of the house 3PL.
- No extra code when entering Master Control. The code at sign in is enough.
- The same database login as the app, with a platform flag. The tables were confirmed as shown here.

Scope row: none yet (row 70 in `docs/scope/shipping.md` is owed). Build approach: Tracer Bullet. Tier: GA. Two key (tenancy, sign in, policy, audit, a migration). Phase 2: nothing merges before Phase 1's exit check passes (ADR 0007 item 10). Migration: 0021 assumed, after 0020 (spec 0026); the moderator confirms. This spec merges before spec 0029 PR 2 and spec 0030.

## Context

> ⚠️ Premise note: three older texts say something else, and the owner's answers of 1 Jan 2027 win.
> 1. ADR 0007 item 9 puts the platform console after Phase 2. The role, Master Control and the finance shell are now in Phase 2.
> 2. ADR 0007 says platform accounts are separate from 3PL staff accounts. For the house 3PL that is reversed: one account holds both. The cost is stated under "Consequences".
> 3. ADR 0007 item 7 (the platform sees shopper details) still waits for Azman. This spec returns no order, store or shopper data, so nothing here waits for him.
>
> ADR 0007 needs two amending lines. `ARCHITECTURE.md` section 6 and `CLAUDE.md` rules 8 and 9 still describe one operator with no platform level.

ADR 0007 turned one operator into three levels: the platform, each 3PL (an `organizations` row) and each client. Every label is bought through the platform's carrier account and every client's wallet money sits with the platform. So someone at the platform must set the platform's price grids for each 3PL, watch every wallet, pay each 3PL its share and change the money settings, at any time. Specs 0029 and 0030 both need a platform scope in the database, a check `app.is_platform()`, platform actions and a `platform_settings` table, and neither defines them.

Today the code knows no level above an organization:
- Every request gets its scope from the signed in user's own `users` row, and `users.org_id` is required.
- Sixteen foreign keys tie an acting user to its own org (notes, events, holds, invites, saved views), and `audit_log` does the same for its actor.
- The app connects as `pns_app` and sets its scope per transaction. ADR 0005 records the limit of that: SQL injected as `pns_app` could set any scope.

The forces:
- Tenant isolation must hold. A platform person must never become staff of another 3PL, and two scopes must never share a transaction.
- The platform changes nothing in a 3PL's operations (ADR 0007 item 7), and every platform look at a 3PL's data is written to the audit log.
- Sign in code is the most dangerous code we have, so the less new sign in code the better.
- The owner works in both roles every day and asked for one account.

## Requirements

**User stories**:

- As the platform owner, I want to flip between Master Control and 3PL mode on one account, so that I can set platform money rules and still run our own Florida 3PL.
- As the platform owner, I want to change a money setting at any time and see every past value, so that what I set stays and can be explained later.
- As a 3PL's admin, I want platform staff to be unable to change my operations, and to see the platform changes that affect me.
- As Ayaz (tenancy and money reviewer), I want the platform's powers to be enforced in the database, so that a wrong query can't cross a 3PL or write where it should only read.
- As the builder of specs 0029 and 0030, I want one way to open a platform scope and one place for platform actions and settings.

**Acceptance criteria**:

- **AC-1 (the two special organizations)**: After the migration exactly one organization has `kind = 'platform'`, and at most one has `is_house = true`, which is always a 3PL. A database that holds exactly one 3PL when the migration runs has it marked as the house 3PL; the seed marks its org on a new database. The platform organization can hold no user, warehouse or client: an insert is refused for `pns_app` in every scope. `pns_app` cannot change `kind` or `is_house`. One update rule exists on `organizations`: a platform scope may update the row of its target 3PL and no other row. A tenant scope and a home scope can update none. This migration grants `pns_app` no column of `organizations` to write, so on its own day every update still fails with `permission denied`; spec 0030 grants the one column `statement_name`.
- **AC-2 (grants from the terminal)**: `pnpm platform:grant --email --role` gives a platform role to a user, makes a revoked grant active again, or changes the role. It refuses, with the reason, when there is no house 3PL, when the user is unknown, is not in the house 3PL, is not `active`, or is not `admin` or `finance`. `pnpm platform:revoke --email` ends a grant. `pnpm platform:list` prints the grants. Each change writes one audit row under the platform organization with actor kind `system`. `pns_app` can only read `platform_members`: an insert, update or delete fails with `permission denied` in every scope, a platform scope included.
- **AC-3 (`app.is_platform()`)**: It is true only when the transaction carries the platform flag and `app.user_id` is a user with an active grant who is `active`, `admin` or `finance`, and in the house 3PL. It is false with the flag and no grant, with a revoked grant, for a deactivated user, for a user whose role is now `supervisor`, and with a grant but no flag.
- **AC-4 (opening a platform scope)**: `Database.withPlatformScope` is the only code that sets the flag. It refuses before running the caller's function when `app.is_platform()` is false (`PlatformScopeError`), and when the target organization does not exist or is the platform organization (`PlatformTargetError`). The settings last one transaction: the next transaction on the same connection has `app.is_platform()` false, after a commit and after a rollback. `withScope` sets the flag to empty.
- **AC-5 (one 3PL at a time)**: A target scope on 3PL A reads A's rows for all its clients and no row of 3PL B. A home scope reads no 3PL's tenant rows. The only read across 3PLs is the list of organizations, which a platform scope can read and a tenant scope cannot (it still reads only its own row).
- **AC-6 (read only, in the database)**: In a platform scope, on every tenant table that is not on the allow list, an insert fails with `42501`, an update and a delete change no row, and a locking read returns no row. The allow list on the day of this migration is `audit_log` (insert), `outbox` (insert), `idempotency_keys` and `platform_settings`. The catalog test fails for any table `pns_app` can write that has neither the three `_no_platform_` policies nor an entry in the test's allow list naming its spec.
- **AC-7 (every look is logged)**: Every target scope writes exactly one `platform.accessed` audit row under the target 3PL, in the same transaction and before the caller's function runs, with the route pattern and whether the route writes. If that insert fails, nothing is read. A home scope writes no such row.
- **AC-8 (which mode acted)**: A row written in a platform scope has actor kind `platform` and the person as actor. A row written in a tenant scope has `user` or `system`, as today. The database refuses (`42501`) a `platform` row from a tenant scope and a `user` row from a platform scope. The actor must be an existing user, of any organization.
- **AC-9 (what a 3PL sees)**: A scope that is not a platform scope reads no `platform.accessed` row, even by a direct query. `GET /api/v1/audit` returns a 3PL's other platform rows with `actorKind: "platform"` and no actor id, and its `actorUserId` filter never matches a platform row. This holds in the house 3PL too.
- **AC-10 (the mode is the route)**: The session guard sets `auth.platform` (the role) only for a user with an active grant who is `admin` or `finance`. Every route under `/api/v1/platform/` carries `@CanPlatform(action)` and answers `403 FORBIDDEN` with an `authz.denied` audit row to anyone else. The API refuses to boot when a route under that path lacks `@CanPlatform`, when `@CanPlatform` sits on any other path, or when a route carries none or more than one of `@Can`, `@CanPlatform` and `@Public`.
- **AC-11 (never staff of another 3PL)**: A platform person's call to any tenant route runs in the scope of their own `users` row, with no flag, exactly as before this spec. No route, header, cookie or body field gives a tenant scope for another organization: another 3PL's order id on a tenant route answers `404`.
- **AC-12 (platform permissions)**: `PLATFORM_PERMISSIONS` holds the actions of "Security model", with a snapshot test. `canPlatform` is false for an unknown role, an unknown action and a tenant role. The tenant table `PERMISSIONS` and the six roles are unchanged.
- **AC-13 (`GET /api/v1/me`)**: The answer gains `platform`: the role and its actions for a platform person, and `null` for everyone else. After a revoke the next request answers `null`.
- **AC-14 (the 3PL list and one 3PL)**: `GET /api/v1/platform/orgs` pages every 3PL, newest first, with `id`, `slug`, `name`, `status` and `isHouse`, and takes an exact `slug` filter. It never returns the platform organization. `GET /api/v1/platform/orgs/:orgId` returns the same fields plus the counts of warehouses and clients, and writes one access row. An unknown id or the platform organization's id answers `404`; a value that is no UUID answers `422`.
- **AC-15 (reading settings)**: `GET /api/v1/platform/settings` returns every key of the registry with its current value (the newest row, else the registry's default), `isDefault`, and the newest row's `rowId`, `setAt` and `setBy`. `GET /api/v1/platform/settings/:key/history` pages every past row, newest first. A row whose key is not in the registry is never returned.
- **AC-16 (changing a setting)**: `PUT /api/v1/platform/settings/:key` checks the value against the key's schema (`422`), answers `404` for an unknown key, and `409 SETTING_CHANGED` when `expectedRowId` is not the newest row's id (none when no row exists). A change adds one row and never updates or deletes one. Of two changes sent at the same moment with the same `expectedRowId`, exactly one wins. Each change writes one `platform.setting_changed` audit row under the platform organization, with the key and no value.
- **AC-17 (settings in the database)**: Every scope can read `platform_settings`. Only a platform scope can insert, and only with `set_by` equal to the scope's user (`42501` otherwise). `pns_app` has no update or delete grant.
- **AC-18 (a platform person's account)**: The web routes that change a user's role, access or status, reset two factor or send a recovery link answer `409 USER_IS_PLATFORM_MEMBER` when the target holds an active grant, whoever calls. The database refuses the same in any transaction that has an acting user: an update of that `users` row changes no row, and an insert of an `invites` row for that user fails with `42501`. `pnpm auth:recover` (no acting user) still works.
- **AC-19 (sign in is unchanged)**: A platform person signs in on the normal page. Two factor is always required for them, because `admin` and `finance` require it (spec 0004 AC-4 and AC-5): without it set up, a platform route answers `403 MFA_ENROLLMENT_REQUIRED`. The session ends 12 hours after sign in. Entering Master Control asks for no further code.
- **AC-20 (the web shell)**: A platform person sees the toggle "Master Control" and "3PL mode" in the sidebar in both modes; nobody else does. Every page under `/platform` answers the not found page to anyone without a grant. Master Control shows its own nav (3PLs, Weight rules, Settings, and under a chosen 3PL: Price grids, Wallets, Payouts). A page whose spec has not shipped shows the existing "comes with" note. Sign in lands in 3PL mode. The place of the client switcher holds the 3PL picker, with the house 3PL marked "House".
- **AC-21 (the settings screen)**: `/platform/settings` lists every key with its value, who set it and when. Saving asks for a confirmation, shows a Sonner toast, and on `SETTING_CHANGED` says that someone else changed it and reloads the value. Each key opens its history.
- **AC-22 (platform activity)**: `GET /api/v1/platform/audit` needs `platform.audit.read`. Without `orgId` it pages the platform organization's rows. With `orgId` it pages that 3PL's rows whose actor kind is `platform`, access rows included, with the actor's id and name. It takes the filters of `GET /api/v1/audit`.
- **AC-23 (contacts for other specs)**: `readPlatformContacts(db, role?)` returns the id, name and email of every person with an active grant, for server jobs only. No route returns it.
- **AC-24 (isolation and role tests)**: For every new route there is a test that a user without a grant, a user with a revoked grant, a `supervisor` and a client user each get `403`, and that a target scope on 3PL A returns nothing of 3PL B.

## Options considered

### Option 1: A grant on a house 3PL staff account, a flag on the app login, the mode taken from the route

A platform person is a normal `admin` or `finance` user of the house 3PL with a row in `platform_members`. Platform routes open a flagged scope; every other route uses the person's own scope.

**Pros**:
- No new sign in, invite or recovery path, and the owner's account of today keeps working.
- 3PL mode needs no code: all sixteen foreign keys and every role lookup see a normal house user.
- Nothing is stored about the mode, so a request can't be in the wrong one.

**Cons**:
- One stolen session reaches both the 3PL app and the platform powers.
- The flag is a setting that `pns_app` writes, so it shares the limit recorded in ADR 0005.
- A platform person can't be kept out of the house 3PL.

### Option 2: Platform accounts in the platform organization, with their own roles

Two new values in `users.role`, allowed only in a platform organization, invited like any user. This was the first design of this spec.

**Pros**:
- Full separation: no 3PL admin can see or touch a platform account.
- A platform person needs no place in any 3PL.

**Cons**:
- A person in both jobs needs two accounts and two email addresses, which the owner refused.
- To act in the house 3PL the account would need a second, linked user row and a relaxed email rule.

### Option 3: A separate database login and pool for the platform

A fourth login, `pns_platform`, with read only grants on tenant tables and write grants on platform tables.

**Pros**:
- SQL injected into a tenant route can never reach platform powers.
- Read only comes from grants, with no policy per table.

**Cons**:
- A new secret, five more connections, a twin policy on every table, and new deploy steps.
- Spec 0029's policies and tests are written for `pns_app`.
- Injected SQL as `pns_app` can already set any 3PL's scope, so the gain is small.

### Option 4: The mode stored on the session, with a switch route and a code

A switch route flips the session into Master Control after a two factor code.

**Pros**:
- A stolen 3PL session can't enter Master Control without the code.

**Cons**:
- Session state to keep right, and a second thing that can be out of step with the page.
- The owner chose no extra step.

## Decision

**Chosen option**: Option 1: a grant on a house 3PL staff account, a flag on the app login, the mode taken from the route.

Platform power is a terminal made grant on a house 3PL staff account, used only through `/api/v1/platform` routes that open a flagged, logged, read only scope on one 3PL at a time.

**Implementation skills**: `supabase-postgres-best-practices` (`.claude/skills/supabase-postgres-best-practices/`) for the policies and functions · `nestjs` and `nestjs-testing` (`.claude/skills/`) for the guards and tests · `better-auth-security-best-practices` (`.claude/skills/`) for what must not change in the session path.

Calls made with the owner's agreement (each with its runner up):

1. Platform people are house 3PL staff with a grant. Runner up: Option 2.
2. One app login with a flag. Runner up: Option 3.
3. A platform scope names one 3PL, or the platform's own home. Runner up: one scope that reads every 3PL.
4. Read only is enforced by restrictive policies (rules that narrow every other rule), not only by the permission table. Runner up: the permission table alone.
5. One access row per target scope, never collapsed. Runner up: one row per person, 3PL and route per minute.
6. The target 3PL comes from the URL and is checked on the server. Runner up: an "acting 3PL" on the session.
7. Two permission tables. Runner up: platform roles inside `ROLES`.
8. One flag, `is_house`, means no platform markup, no software fee and the home of platform people. Runner up: separate exemption flags.
9. `platform_settings` is append only; the newest row per key is the value. Runner up: one row per key, updated in place.
10. A platform person's account can't be changed from the web. Runner up: platform admins may do it on the Users page.
11. Sign in lands in 3PL mode. Runner up: the mode used last.
12. The platform organization stays as the home of rows that belong to no 3PL. Runner up: keep those rows under the house 3PL and hide them.

## Rationale

The owner works in both jobs and refused a second account, and sixteen foreign keys tie an acting user to its own org. Only a real house user can act in the house 3PL without touching those keys, so the platform power had to become an addition to that user, not a second identity. That also leaves the sign in, invite, recovery and lockout code exactly as it is, which is the safest outcome for the most dangerous code.

Isolation then rests on three things that can each be tested in the database. The scope of a tenant route still comes only from the person's own `users` row, so staff access to another 3PL cannot be asked for. A platform scope names one 3PL, is opened by one function, and writes its access row before anything is read. And write access in that scope is closed by rules on every table, with a catalog test that fails when a new table forgets them.

The flag on the app login was chosen over a separate login because spec 0029 already builds on it and because the stronger wall would protect little: SQL injected as `pns_app` can already choose any scope (ADR 0005). The grant table is the one part with a real wall: `pns_app` can only read it, so nothing in the web app, injected or not, can make a platform person.

## Feature design

### Data model (one migration, 0021; confirmed by Ayaz, 1 Jan 2027)

**`organizations`** (changed):

| Column | Type | Rule |
| --- | --- | --- |
| `kind` | text, required, default `three_pl` | `three_pl` or `platform`; at most one `platform` row (partial unique index) |
| `is_house` | boolean, required, default false | at most one true (partial unique index); check: true only when `kind = 'three_pl'` |

- New unique `(id, is_house)`, so `platform_members` can point only at the house 3PL.
- The migration inserts the platform row: slug `pns-platform`, name "Pack and Ship Platform", status `active`.
- The migration sets `is_house` on the only 3PL when exactly one exists. `db:seed` sets it on its org when no house 3PL exists.
- Grants to `pns_app` stay `SELECT` only in this migration. Spec 0030's migration adds `UPDATE (statement_name)` and nothing else, so `kind`, `is_house`, `slug`, `name` and `status` stay closed to the app.

**`users`**: no change. The six roles stay.

**`platform_members`** (new, class `org`):

| Column | Type | Rule |
| --- | --- | --- |
| `user_id` | uuid | primary key; one row per person |
| `org_id` | uuid, required | composite foreign key `(user_id, org_id)` to `users (id, org_id)` |
| `org_is_house` | boolean, required, default true | check: always true; composite foreign key `(org_id, org_is_house)` to `organizations (id, is_house)` |
| `role` | text, required | `platform_admin` or `platform_finance` |
| `status` | text, required, default `active` | `active` or `revoked` |
| `granted_at` | timestamptz, required | |
| `revoked_at` | timestamptz, optional | check: set exactly when `status = 'revoked'` |
| `created_at`, `updated_at` | timestamptz | |

- Grant to `pns_app`: `SELECT`. Rows are written only by the owner login, from the terminal.

**`platform_settings`** (new, class `global`, no org):

| Column | Type | Rule |
| --- | --- | --- |
| `id` | uuid | primary key |
| `key` | text, required | matches `^[a-z][a-z0-9_]{1,59}$` |
| `value` | jsonb, required | a JSON `null` means "none" |
| `set_by` | uuid, required | foreign key to `users (id)`; default `app.user_id()` |
| `set_at` | timestamptz, required | |

- Index `(key, set_at DESC, id DESC)`. Grants to `pns_app`: `SELECT, INSERT`.
- The current value of a key is its row with the latest `set_at`. No row means the registry's default.

**`audit_log`** (changed):

- `actor_kind` allows `platform`. Check: the actor is set exactly when the kind is `user` or `platform`.
- The default of `actor_kind` becomes: `platform` when the flag is set, else `system` with no user, else `user`.
- `audit_log_actor_fk` on `(actor_user_id, org_id)` is dropped. A new foreign key ties `actor_user_id` to `users (id)` alone.
- New partial index `(org_id, occurred_at DESC, id DESC)` where `actor_kind = 'platform'`.
- Rows about a 3PL sit under that 3PL. Rows that belong to no 3PL (settings, weight rules, grants) sit under the platform organization.

**State transitions**: a grant goes `active` → `revoked` → `active`, only from the terminal. Nothing else here has states.

### Database functions and rules (same migration)

All functions live in schema `app`, are `STABLE`, pin `search_path = pg_catalog, pg_temp`, and grant `EXECUTE` to `pns_app` only.

| Function | Returns | Notes |
| --- | --- | --- |
| `app.platform_org_id()` | uuid | `SECURITY DEFINER`; the one `platform` row |
| `app.house_org_id()` | uuid or null | `SECURITY DEFINER`; the `is_house` row |
| `app.is_platform_member(target uuid)` | boolean | `SECURITY DEFINER`; true for an active grant whose user is `active`, `admin` or `finance`, in the house 3PL |
| `app.is_platform()` | boolean | a `CASE` that returns false at once when `app.platform` is not `1`, else `app.is_platform_member(app.user_id())` |

The definer functions run as the owner and rely on `users`, `organizations` and `platform_members` not using `FORCE ROW LEVEL SECURITY` (as `app.user_in_scope` does). Policies call `(SELECT app.is_platform())`, so the check runs once per statement.

Rules, all `TO pns_app`:

- **No platform writes.** For each tenant table `pns_app` can write today, except the allow list of AC-6, three restrictive policies: `<table>_no_platform_insert` (`WITH CHECK (NOT (SELECT app.is_platform()))`), `<table>_no_platform_update` and, where a delete grant exists, `<table>_no_platform_delete` (`USING` the same). The migration names every table by hand.
- **`organizations`**: the read rule becomes `id = app.org_id() OR (SELECT app.is_platform())`. One update rule, `organizations_platform_update`, with the same expression for `USING` and `WITH CHECK`: `(SELECT app.is_platform()) AND id = app.org_id() AND kind = 'three_pl'`. So only a platform scope on a target can update, and only that 3PL's row; the platform organization's own row is closed even to a home scope. Which columns can change is decided by column grants alone (none here; `statement_name` with spec 0030). The spec that grants a column audits its change.
- **`users`**: one more read rule, so platform people can see each other's names: `(SELECT app.is_platform()) AND app.is_platform_member(id)`. One restrictive update rule: `app.user_id() IS NULL OR NOT app.is_platform_member(id)`.
- **`invites`**: one restrictive insert rule: `app.user_id() IS NULL OR NOT app.is_platform_member(user_id)`.
- **`users`, `warehouses`, `clients`**: one restrictive insert rule each: `org_id IS DISTINCT FROM (SELECT app.platform_org_id())`.
- **`platform_members`**: row level security on; read with `org_id = app.org_id() OR (SELECT app.is_platform())`.
- **`platform_settings`**: row level security on; everyone reads; insert needs `(SELECT app.is_platform()) AND set_by = app.user_id()`.
- **`audit_log`**: the insert rule also needs `(actor_kind = 'platform') = (SELECT app.is_platform())`. The read rule also needs `action <> 'platform.accessed' OR (SELECT app.is_platform())`.

### The platform scope (`packages/db`)

| Export | Inputs | Output | Notes |
| --- | --- | --- | --- |
| `Database.withPlatformScope(scope, access, fn)` | `scope`: `userId` and `target` (`{ orgId }` or `"home"`); `access`: `route` and `write`, required for a target | the result of `fn` | one transaction; steps below |
| `PlatformScopeError`, `PlatformTargetError` | | | thrown before `fn`; never echo ids |
| `readPlatformSetting(tx, key)` | any scope | the typed value, or the default | for specs 0029 and 0030 |
| `writePlatformSetting(tx, key, value, expectedRowId)` | a platform scope | the new row | `SETTING_CHANGED` |
| `readPlatformContacts(db, role?)` | none | `id`, `name`, `email` per person | opens a bootstrap scope on the house 3PL |

Steps of `withPlatformScope`, in order, all in the one transaction:

1. Check the shape with Zod (`ScopeError` on failure).
2. Set `app.org_id` (the target, or `app.platform_org_id()` for home, read once and kept), `app.client_ids = '*'`, `app.user_id` and `app.platform = '1'`, all with `set_config(..., true)`.
3. `SELECT app.is_platform()`; false throws `PlatformScopeError`.
4. For a target: read its `organizations` row; none, or `kind = 'platform'`, throws `PlatformTargetError`.
5. For a target: `recordAudit` of `platform.accessed`.
6. Run `fn`.

`withScope` also sets `app.platform` to empty.

### Permissions (`packages/domain/src/policy/platform.ts`)

`PLATFORM_ROLES`: `platform_admin`, `platform_finance`. `canPlatform(role, action)` and `platformPermissionsFor(role)` mirror `can` and `permissionsFor`.

| Action | Roles |
| --- | --- |
| `platform.orgs.read` | both |
| `platform.pricing.manage` (routes come with scope row 28) | both |
| `platform.settings.read` | both |
| `platform.settings.manage` | both |
| `platform.audit.read` | `platform_admin` |

Spec 0030 adds its own actions to this table. People are managed from the terminal, so in this spec the only thing `platform_admin` holds alone is the activity log.

### API surface

`RequestAuth` gains `platform: { role } | null`. The session guard reads `platform_members` in the bootstrap transaction it already opens. `@CurrentPlatform()` gives a platform route the person's id and role. The route pattern of the access row comes from the matched route, as `authz.denied` takes it.

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/me` | GET | none | as today, plus `platform`: `role`, `permissions`, or `null` | `me.read` | none new |
| `/api/v1/platform/orgs` | GET | `cursor`, `limit` (1 to 100, default 50), `slug` (optional) | page of `id`, `slug`, `name`, `status`, `isHouse` | `platform.orgs.read` | 422 |
| `/api/v1/platform/orgs/:orgId` | GET | none | the same, plus `warehouseCount`, `clientCount` | `platform.orgs.read` | 404, 422 |
| `/api/v1/platform/settings` | GET | none | list of `key`, `value`, `isDefault`, `rowId`, `setAt`, `setBy` (`id`, `name`) | `platform.settings.read` | none |
| `/api/v1/platform/settings/:key` | PUT | `value`, `expectedRowId` (uuid or null) | the key as above | `platform.settings.manage` | 404, 422, 409 `SETTING_CHANGED` |
| `/api/v1/platform/settings/:key/history` | GET | `cursor`, `limit` | page of `rowId`, `value`, `setAt`, `setBy` | `platform.settings.read` | 404 |
| `/api/v1/platform/audit` | GET | `orgId` (optional), the filters of `/api/v1/audit`, `cursor`, `limit` | page of audit rows with `actorUserId`, `actorName` | `platform.audit.read` | 404, 422 |

Terminal commands (`apps/api/src/scripts/platform-cli.ts`, run with `DATABASE_MIGRATOR_URL`):

| Command | Inputs | Result |
| --- | --- | --- |
| `pnpm platform:grant` | `--email`, `--role` | the grant; audit `platform.member_granted` |
| `pnpm platform:revoke` | `--email` | the grant ended; audit `platform.member_revoked` |
| `pnpm platform:list` | none | email, role, status per grant; no audit row |

Audit actions (`packages/shared/src/audit.ts`):

| Action | Target | Details |
| --- | --- | --- |
| `platform.accessed` | none | `route` (the pattern), `write` (boolean) |
| `platform.setting_changed` | `platform_setting`, the new row's id | `key` (an enum of the registry) |
| `platform.member_granted` | `user` | `role`, `reactivated` (boolean) |
| `platform.member_revoked` | `user` | none |

`AUDIT_ACTOR_KINDS` gains `platform`. This spec emits no event.

**The settings registry** (`packages/shared/src/platform-settings.ts`): one entry per key with a Zod schema and a default. A key not in the registry can't be written or read. This spec ships one key, `platform_timezone` (an IANA zone name the runtime accepts, default `America/New_York`); spec 0030 adds its nine.

**Changing a setting**: `writePlatformSetting` takes `pg_advisory_xact_lock(hashtext(key))`, reads the newest row, compares its id with `expectedRowId`, and inserts with `set_at` as the later of `clock_timestamp()` and the newest row's `set_at` plus one microsecond.

**Web** (`apps/web`):

- Route group `app/(platform)/platform/`, drawn in the same shell and look (specs 0008 and 0011), with `PLATFORM_NAV` in `lib/nav.ts` and `requirePlatformNav(key)` in `lib/server-api.ts` (not found unless `me.platform` holds the item's action).
- Pages: `/platform` (the 3PL list), `/platform/orgs/<slug>` (one 3PL), `/platform/orgs/<slug>/price-grids`, `/wallets`, `/payouts` (notes until scope row 28 and spec 0030 ship), `/platform/weight-rules` (note until row 28), `/platform/settings`.
- The toggle is two links at the top of the sidebar, in both shells, drawn only when `me.platform` is set. The current mode is read from the path.
- The 3PL picker reads `GET /platform/orgs`; a page under a 3PL resolves its slug with the `slug` filter and then calls routes by id.

**Value sourcing**:

| Action | Value | Source |
| --- | --- | --- |
| any platform route | the person | the session's user id, never the request |
| any platform route | the platform role | `platform_members.role`, read by the session guard |
| target route | the 3PL | `:orgId` in the path, checked in step 4 of `withPlatformScope` |
| home route | the organization | `app.platform_org_id()` |
| access row | `route` | the matched route pattern |
| access row | `write` | true when the method is not `GET` |
| any audit row | actor and actor kind | the column defaults, from `app.user_id` and `app.platform` |
| 3PL list | `isHouse` | `organizations.is_house` |
| one 3PL | the two counts | counts of `warehouses` and `clients` in the target scope, archived ones left out |
| settings read | `value`, `isDefault` | the newest `platform_settings` row of the key, else the registry default |
| settings read, history | `setBy.name` | `users.name`, readable through the platform members read rule |
| settings write | `set_by` | `app.user_id()` |
| settings write | `set_at` | as in "Changing a setting" |
| platform audit | `actorName` | `users.name` through the same rule; none for a `system` row |
| 3PL's audit | the actor of a platform row | withheld; the web shows "Pack and Ship platform" from `actorKind` |
| grant | the user | `users.email`, lower case, looked up by the owner login |
| grant | the house 3PL | `organizations.is_house` |
| toggle | shown or not | `me.platform` |
| toggle | current mode | the path: under `/platform` or not |
| house marking | which 3PL | the only `three_pl` row at migration time; the seed's org afterwards |

**Key invariants**:

- A tenant scope comes only from the signed in user's own `users` row. Nothing in this spec adds another source.
- The platform flag is set by `withPlatformScope` and by nothing else, and it never outlives its transaction.
- One transaction has one scope. A platform route and a tenant route never share one.
- No target scope without its access row.
- A platform scope writes only to the allow list and to tables whose own spec opens them. On `organizations` it can write the target 3PL's row only, and only the columns a later spec grants.
- `pns_app` can never make, change or end a grant, nor mark an organization as house or platform.
- A setting's past values are never changed or removed.

**Security model**:

- Who may do what: the table under "Permissions". A platform route checks the platform role; a tenant route checks the tenant role. Neither table grants anything in the other.
- Row level security is on for both new tables, in the same migration, with the grants listed above. No table here grants delete or truncate.
- Money in Master Control is read at the money level `platform` (spec 0029). In 3PL mode the person has the level of their house role. No route of this spec returns money, order or shopper data.
- A 3PL never learns which person acted as the platform, and never sees a platform look.
- **The stated limit**: the flag and the scope are settings that `pns_app` writes. SQL injected as `pns_app` could set the flag with a platform person's id, as it can already set any 3PL's scope (ADR 0005). The guards are the usual ones: parameterized queries, Zod at every boundary, review. The grant table is outside this limit, because `pns_app` can't write it.
- **One account, two modes**: a stolen session of a platform person reaches Master Control with no further step. The owner accepted this on 1 Jan 2027. What stands against it: two factor on every sign in, 12 hour sessions, terminal only grants and recovery, and the rule that no web route can change a platform person's account.
- Compliance scope: none new. No card data and no shopper data pass through these routes. Audit rows hold ids, enums, booleans and route patterns only.

**Configuration required**: no new environment variable. Three new `pnpm` scripts in the root `package.json`.

**Critical test scenarios**:

- A fresh database: one platform row; an insert of a user, warehouse and client for it fails; two house rows are refused; a house flag on the platform row is refused, verifies **AC-1**.
- The catalog shows one update rule on `organizations` for `pns_app`, with the expression above, and no column grant for update; an update of any column in a tenant, a home and a target scope fails with `permission denied`, verifies **AC-1**. Spec 0030 tests the write itself once it grants its column.
- Grant, revoke, grant again and a role change from the terminal, each with its audit row; every refusal; `pns_app` writing `platform_members` in a tenant, a home and a target scope, verifies **AC-2**.
- The six cases of `app.is_platform()`, verifies **AC-3**.
- `withPlatformScope` for a user without a grant, for an unknown target and for the platform organization as target; on a pool of one connection a tenant transaction right after a committed and a rolled back platform one, verifies **AC-4**.
- Two 3PLs with data: target A, target B, home and a tenant scope read the right rows; the organization list per scope, verifies **AC-5**.
- In a target scope: insert, update, delete and `FOR UPDATE` on an order, a client and a user; the catalog test with a made up table that has no policy, verifies **AC-6**.
- One access row per target scope and none for home; a failing audit insert stops the read, verifies **AC-7**.
- Actor kinds per scope; both forgeries; an actor that is no user, verifies **AC-8**.
- A 3PL admin's audit list and a direct query after platform looks and one platform change; the `actorUserId` filter; the same in the house 3PL, verifies **AC-9**.
- A user without a grant, a revoked grant, a `supervisor` and a client admin on every platform route; the three boot check failures, verifies **AC-10**, **AC-24**.
- A platform person reads orders on the tenant route and gets house orders only; another 3PL's order id gives `404`, verifies **AC-11**.
- The permission snapshot; `platform_finance` on the audit route, verifies **AC-12**, **AC-22**.
- `/me` before a grant, after it and after a revoke, verifies **AC-13**.
- The 3PL list with the slug filter and paging; one 3PL by id, by an unknown id, by the platform organization's id and by a bad id, verifies **AC-14**.
- Settings: default shown, changed, history; a bad value; an unknown key; two changes at once; a stale `expectedRowId`; a tenant scope reads and can't insert; a forged `set_by`, verifies **AC-15**, **AC-16**, **AC-17**.
- Another house admin tries to deactivate, change the role of and reset two factor for a platform person, on the API and by a direct update; `auth:recover` works, verifies **AC-18**.
- A platform person without two factor set up calls a platform route; a session of 12 hours and one minute, verifies **AC-19**.
- Playwright: the toggle for a platform person and not for another admin; `/platform` as another admin; the nav, the notes and the picker; a setting changed and its history, verifies **AC-20**, **AC-21**.
- `readPlatformContacts` with one active and one revoked grant, verifies **AC-23**.

## Build plan

Two PRs, both two key. PR 1 (tasks 1 to 6) proves the whole thread: a grant in the terminal, sign in, the toggle, the 3PL list. PR 2 (tasks 7 to 11) adds the rest. Neither needs spec 0029 PR 1.

1. Migration 0021: the two `organizations` columns, the platform row, the house mark and the update rule `organizations_platform_update`; `platform_members`; `platform_settings`; the `audit_log` changes; the four functions; every rule of "Database functions and rules"; the schema files, `TABLE_CLASSES` and the catalog test of `rls.test.ts`; the seed's house mark, satisfies **AC-1**, **AC-3**, **AC-6**, **AC-8**, **AC-17**, **AC-18**.
2. `withPlatformScope`, the flag cleared in `withScope`, the two errors and the `platform.accessed` action, satisfies **AC-4**, **AC-5**, **AC-7**.
3. `packages/domain/src/policy/platform.ts` and the `platform` part of the `/me` shape in `packages/shared` (the web learns it first), satisfies **AC-12**.
4. The three terminal commands with their audit actions, satisfies **AC-2**.
5. API: `auth.platform` in the session guard, `@CanPlatform`, `@CurrentPlatform`, the policy guard, the boot check, `/me`, and `GET /platform/orgs`, satisfies **AC-10**, **AC-11**, **AC-13**, **AC-14**, **AC-19**.
6. Web: the toggle, the platform shell, `PLATFORM_NAV`, `requirePlatformNav`, the 3PL list and the note pages, satisfies **AC-20**.
7. `GET /platform/orgs/:orgId` and the page of one 3PL with the picker, satisfies **AC-14**, **AC-7**.
8. Settings: the registry with `platform_timezone`, the reader and writer, the three routes and the screen, satisfies **AC-15**, **AC-16**, **AC-17**, **AC-21**.
9. Audit: the 3PL reader's handling of platform rows and `GET /platform/audit`, satisfies **AC-9**, **AC-22**.
10. The `USER_IS_PLATFORM_MEMBER` checks in the users and invites services, satisfies **AC-18**.
11. `readPlatformContacts`, and the isolation and role tests for every new route, satisfies **AC-23**, **AC-24**.

## Consequences

**Positive**:

- One account and one sign in for both jobs, with no new sign in code.
- Specs 0029 and 0030 get one way to open a platform scope, one permission table and one settings table.
- Read only, one 3PL at a time and "every look logged" are database facts with tests, not habits.
- Nothing in the web app can make a platform person.

**Negative / tradeoffs**:

- A stolen session of a platform person reaches Master Control at once. A code on entering can be added later (one table and one route) without changing this model.
- The house 3PL's `admin` and `finance` users see a platform price that equals the real carrier cost, because the house 3PL pays no platform markup. ADR 0007 item 8 can't hold there.
- A platform person always has admin or finance powers in the house 3PL. A platform only person is not possible without a later spec.
- A lost phone, a role change or a new platform person needs someone with the database owner login.
- Every write statement in the app now evaluates `app.is_platform()` once. It returns at the flag check for tenant traffic.
- In a platform scope a locking read of a tenant table returns no row, so a platform command can lock only tables its own spec opens.
- Access rows are kept forever. Three people browsing make a few hundred rows a day per 3PL.
- A route that spans several 3PLs must open one target scope per 3PL.

**Neutral**:

- The platform organization is a real `organizations` row. Any job that walks all organizations will meet it and find it empty; a list of 3PLs must filter on `kind`.
- `audit_log` no longer ties the actor to the row's org in the database; the insert rule still pins the actor to the scope's user.
- `platform_admin` and `platform_finance` are values of `platform_members.role`, never of `users.role`.

## Changes owed by other specs

**Spec 0029 (markup engine)**, for the house 3PL:

- AC-4: the house 3PL needs no platform plan. Its platform layer is a recorded zero: platform markup 0 and platform price equal to the carrier cost. It is never `NO_PLATFORM_RULE` and never a silent zero.
- The reader and the engine: `readPlansForQuote` reads `organizations.is_house` and returns the platform part as `house_exempt`; `priceQuote` accepts that third form.
- The snapshot: `platform.scope` gains `house_exempt`, with no plan or version id and zero cell values. `percentBase` is recorded as `platform_price`.
- AC-17 and the writers: no platform layer plan, warehouse override or percent base can be saved for the house 3PL (`HOUSE_ORG_EXEMPT`), in the writer and in the insert rule.
- AC-18 gains one test: a platform scope can't insert a platform plan for the house 3PL.
- The house 3PL's own grids for its clients, and the weight rules, work as for any 3PL.
- A platform scope is either a target or home. The weight rules are written in a home scope, and their audit rows sit under the platform organization.
- `created_by` and `published_by`: spec 0029 PR 2 declares the foreign key to `users (id)` itself, because its tables are made after this migration.
- The platform layer and weight rule writers check `platform.pricing.manage` through `canPlatform`.

**Spec 0030 (wallet and Stripe)**:

- Its platform actions go into `PLATFORM_PERMISSIONS` and its routes carry `@CanPlatform`. It names actions, never the role strings, and never adds the platform roles to `PERMISSIONS`.
- The house 3PL's share still posts to the share ledger, so the numbers are whole. A payout to the house 3PL is marked internal, with no bank transfer and no bank reference.
- `/wallet-worklist` spans 3PLs: it opens one target scope per 3PL, each with its access row.
- Its platform commands lock only its own tables; a locking read of `clients` or `orders` in a platform scope returns no row.
- `platform_timezone` ships here; spec 0030 adds the other nine keys to the registry and uses `readPlatformSetting` and the settings routes of this spec. Its migration no longer creates `platform_settings`.
- The freeze email reads its platform recipients with `readPlatformContacts`.
- Its follow up on a separate database login is closed: the same login with a flag was chosen.
- The statement name: this spec's migration carries the update rule on `organizations`. Spec 0030's migration grants `UPDATE (statement_name)`, adds `organizations` to the allow list of AC-6 under its own name, writes the column only in a target scope, and writes the audit row `org.statement_name_changed` under the target 3PL in the same transaction.
- Its policies call `(SELECT app.is_platform())`.

**Later, the software invoice and usage meter**: the house 3PL's usage is counted and shown; its invoice lines are zero and marked "exempt (house)".

## Follow-up

- [ ] Scope: add row 70, "Platform role, Master Control and finance shell", to `docs/scope/shipping.md` (Phase 2, Ayaz, two key) and link this spec.
- [ ] ADR 0007: two amending lines (the role and shell are in Phase 2; one account holds both jobs in the house 3PL), and a note that item 8 can't hold in the house 3PL.
- [ ] `/sync`: `ARCHITECTURE.md` section 6, `CLAUDE.md` rules 8 and 9, `AGENTS.md` (the platform scope, `@CanPlatform`, the allow list, the terminal commands), and a runbook for `platform:grant` and `auth:recover`.
- [ ] Specs 0005 and 0006: note the second permission table and the `platform` actor kind.
- [ ] A code on entering Master Control, if the owner later wants it. Better Auth's documentation names `POST /two-factor/verify-totp` and does not say whether it accepts a signed in session; prove that in a test before building on it.
- [ ] Feature 60 (monitoring): alert on a `platform.member_granted` row, and on a `platform.accessed` row whose actor holds no grant.
- [ ] The later platform console: orders, stores and shopper details in Master Control after Azman's yes on ADR 0007 item 7; a screen for the platform activity log; platform only people, if ever needed.
- [ ] Staging: after the migration, check that the Florida 3PL is the house 3PL, then run `platform:grant` for Ayaz.

## References

**Project sources**:
- ADR 0007 (three levels; items 7, 8, 9), ADR 0005 (the app login and its stated limit), ADR 0006 (how specs are written and merged).
- `CLAUDE.md` rules 8, 9, 10 and 12; `ARCHITECTURE.md` section 6.
- Specs 0003 (row level security and scope), 0004 (sign in and two factor), 0005 (permissions), 0006 (audit), 0008 and 0011 (shell and look), 0024 (user management), 0029 and 0030 (what they need from this spec).
- `packages/db/src/database.ts`, `scope.ts`, `audit.ts`; migrations 0001, 0004, 0005 and 0013; `packages/domain/src/policy/`; `apps/api/src/auth/session.guard.ts` and `policy.guard.ts`; `apps/api/src/scripts/auth-cli.ts`; `apps/web/lib/nav.ts`.

**Practices & standards**:
- Deny by default, with the check repeated in the database.
- Least privilege: the strongest grant is writable only outside the app.
- Append only records for settings that price money.
- One scope per transaction, set with transaction local settings.
