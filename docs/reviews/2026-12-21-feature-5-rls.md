# Review, feature 5 (tenancy and Postgres RLS, PR 78), 2026-12-21

**Reviewed by**: Sonnet 5.5 (fresh reviewer; author model not stated)
**Scope**: 28 files (merged PR, 9d947d1..71ce467), branch vs main; later main (0002 auth migration) read only where it bears on a finding
**Verdict**: Approve with nits

## Summary
Adds migration 0001 (roles `pns_app` / `pns_relay`, schema `app` helper functions, grants, ENABLE RLS and policies on all 14 tables, `pgboss` grants), `Database.withScope`, `resolveScope`, `withBootstrapScope`, `MigratorDatabase`, `db:roles`, a boot-time login check, and queue setup moved to the migrator (`migrate:false`, missing-queue failure at start). The core design matches spec 0003 and CLAUDE.md rules 8, 9 and 10: transaction-local `set_config`, deny-by-default when unset, no DELETE grants, one policy per command on `idempotency_keys`, a column-level `UPDATE (sent_at)` relay grant, composite FKs that keep client and org consistent. I found no blockers or majors. The issues are defence-in-depth gaps on org-level tables, per-row policy cost, and small hardening items.

## Minor
### 🟡 Org-level tables are writable from every scope, including client users and the empty scope, `packages/db/migrations/0001_row_level_security.sql:96-105` (and grants at `:61-63`)
**Problem**: `users`, `user_scopes`, `org_settings`, `org_counters`, `warehouses` have `FOR ALL` policies on `org_id` only, and `pns_app` holds INSERT/UPDATE on them. A transaction scoped to one client (or to `[]` for an inactive user) can therefore insert `user_scopes` rows for any client of the org, or update `users.role`, as far as the database is concerned. `user_scopes` carries a `client_id`, so this contradicts the spirit of AC-4 (a write that puts a row outside the scope should fail) for that table. The spec records the read side as deliberate; the write side is not discussed.
**Why it matters**: RLS is billed as the last line of defence. For privilege escalation (grant self a client, change role) it offers none, and the whole defence rests on feature 7 policy code that does not exist yet.
**Suggested fix**: Keep reads org-wide but tighten writes before feature 7: make the `user_scopes` WITH CHECK also require `client_id IS NULL OR app.client_visible(client_id)`, and consider column-level UPDATE grants on `users` that exclude `role`, `org_id` and `status`, or split the policies per command. If left as is, add an explicit line to the spec and a feature 7 test that a client-scoped transaction cannot write these tables.

### 🟡 `app.client_visible` re-parses the client list per row and is not index friendly, `packages/db/migrations/0001_row_level_security.sql:41-47`
**Problem**: The CASE wrapper evaluates `string_to_array(current_setting(...))::uuid[]` for each candidate row (a STABLE expression is not folded into a constant inside CASE), and the `client_id = ANY(...)` sits inside the CASE, so it cannot become an index qual. Only `org_id = app.org_id()` can drive an index.
**Why it matters**: An operator or client user with many clients scanning orders or order_lines pays an O(rows x clients) cost per query; the spec's "EXPLAIN new hot queries" note leaves this to later.
**Suggested fix**: Put the `'*'` and `''` branches in the policy as plain OR terms and compare against a once-per-statement array, for example `client_id = ANY(app.client_ids())` where `app.client_ids()` is a STABLE function returning `uuid[]`. Check the plan on orders with a few thousand rows before feature 11.

### 🟡 Role passwords travel in a plain `ALTER ROLE ... PASSWORD '<literal>'`, `packages/db/src/roles.ts:30-35`
**Problem**: The script is careful not to print the password, but the statement itself is sent in cleartext SQL. With `log_statement` set to `ddl` or `all`, or on any error (default `log_min_error_statement = error`), the server log contains it.
**Why it matters**: CLAUDE.md rule 12 says never log secrets; the Postgres server log is a log.
**Suggested fix**: Pre-hash client-side as `SCRAM-SHA-256$...` (or at least `SET LOCAL log_statement = 'none'` and `SET log_min_error_statement = panic` for the session, which needs privileges the migrator may lack on Render) and send the verifier instead of the password.

### 🟡 `pns_app` can read and rewrite every tenant's queue rows, and (on main) every auth table, `packages/db/migrations/0001_row_level_security.sql:134-147`; main `0002_authentication.sql:121-123`
**Problem**: `pgboss` has full SELECT/INSERT/UPDATE/DELETE for `pns_app` and `pns_relay` and no RLS; the 0002 migration on main gives `pns_app` full access to every `auth.*` table (password hashes, TOTP secrets, sessions) of all orgs. Both are accepted by the spec as "outside tenant RLS".
**Why it matters**: Any SQL injection or a mis-scoped raw query in the app role crosses tenants through these schemas, which is the exact failure RLS is meant to bound. Payloads are ids only, so pgboss is low impact; auth is not.
**Suggested fix**: No change needed for 0001. For auth, consider revoking DELETE on tables that do not need it, hashing or encrypting the 2FA secrets (confirm in feature 6), and note the residual risk in the feature 10 isolation test plan. For `pns_relay`, grant only the pgboss tables it needs rather than all.

## Nits
- ⚪ `packages/db/src/index.ts` (withBootstrapScope): exported from the package root, so any module can mint an all-clients scope by convention only. Consider an ESLint `no-restricted-imports` or a naming/lint rule limiting it to the auth module and job entry points.
- ⚪ `apps/api/src/infra.module.ts` (`assertRestrictedLogin`): checks the login is unprivileged but not that it is `pns_app`; `DATABASE_URL` pointed at `pns_relay` passes the boot check and then fails later with permission errors.
- ⚪ `packages/db/src/rls.test.ts:195-237`: `has_table_privilege` ignores column-level grants, so a stray column grant to `pns_app` would pass the catalog test. Add a `column_privileges` check for `pns_app` (as done for the relay).
- ⚪ `packages/db/migrations/0001_row_level_security.sql:14-23`: if a role already exists in the cluster with different attributes (for example left over from a manual setup), the migration skips it silently. Add an assertion that existing `pns_app` / `pns_relay` have no BYPASSRLS / SUPERUSER.
- ⚪ `packages/db/migrations/0001_row_level_security.sql:134-147`: the spec says `ALTER DEFAULT PRIVILEGES FOR ROLE <migrator>`; the SQL omits `FOR ROLE`, so it covers only objects created by whichever role runs the migration. It works because `db:migrate` and `queues:setup` both use `DATABASE_MIGRATOR_URL`; a comment saying so would prevent a future split from breaking it.
- ⚪ `.env.example`: well known local passwords (18 chars) pass the 16-char minimum in `db:roles`; consider a production-only check that rejects the `-local-only` values.

## Strengths
- Policies are deny-by-default: unset or empty settings yield NULL or false, tested on a one-connection pool after both commit and rollback (AC-3).
- `idempotency_keys` split into four per-command policies, with an explicit comment on why `FOR ALL` would let a live key be deleted; relay limited to `UPDATE (sent_at)` with a test that checks the column list.
- `checkLogin` uses `pg_has_role(..., 'MEMBER')`, so superuser, BYPASSRLS or owner access reached through role membership is refused at boot, with a test for it.
- `withScope` validates with Zod before opening a transaction, never echoes values in `ScopeError`, and sets all three settings in one `set_config(..., true)` statement.
- Queue setup moved to the migrator with `migrate:false`, `createSchema:false`, `reindex:false` and a fail-fast `MissingQueueError`; default privileges cover per-queue partitions.
- Composite foreign keys (id, client_id, org_id) mean RLS-exempt FK checks cannot link rows across clients or orgs.
- CI runs migrate, roles and seed twice (AC-10) and integration tests fail instead of skip when `CI` is set.

## Test coverage
Configured. `rls.test.ts` has one test or more per AC-1 to AC-10 (catalog of RLS, policies and exact grants; role attributes and membership; no-scope reads and inserts; forged ids; 42501 writes; client lists; `resolveScope` per role; delete rules; relay; malformed scope; migrator repeatability), and `worker.test.ts` covers AC-11. Gaps: no test for writes to org-level tables from a client-only scope (see first Minor), no column-privilege assertion for `pns_app`, and `resolveScope` for all roles sits in one test, so a failure will not say which role broke.

## Resolution (21 Dec 2026)
- Open, for feature 7 (roles and policy, two key): org level tables writable from client scopes, pns_app reads of `pgboss` and `auth.*`. Policy and grants change with the central policy.
- Open, low: `client_visible` per row parse (performance, fix when lists grow); SCRAM verifier for `db:roles` instead of a cleartext ALTER ROLE.
