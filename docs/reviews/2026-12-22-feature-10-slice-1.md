# Review, claude/brave-tesla-kkynf2, 2026-12-22

**Reviewed by**: claude-fable-5-2 (author on Claude Opus 5.5, per the commit trailers and the verify ledger)
**Scope**: 42 files, branch vs `origin/main` (3 commits: `72ace5c`, `28eac63`, `261a04e`; merge base `8659079`), feature 10 slice 1 only (spec 0009 part B, AC-14 to AC-18, ADR 0005)
**Verdict**: Approve with nits

## Summary

The slice moves Better Auth's seven tables to their own login (`pns_auth`), takes every auth privilege away from `pns_app`, and routes the four writes that must commit with tenant rows through `SECURITY DEFINER` functions owned by a role that cannot log in. The SQL is careful (pinned search path, every name qualified, ids only, fixed refusal message), the catalog tests pin all three grant sets, and the wall holds in both directions when probed by hand. I found no blocker and no major. Seven minors are worth fixing or recording before the two key review: the documented restore silently hands the four functions to the database owner, an admin reset can lose a race against an accept (the race is older than this slice), the worker's sweep client can take the API down on a socket reset, the health check no longer covers sign in, the migration needs a right earlier migrations did not, the limit of the split against arbitrary SQL should be written down, and two error paths have no test.

What I ran, beyond reading: `pnpm run ci` (exit 0; the API suite ran fresh, 137 of 137; the rest replayed from the turbo cache), then `packages/db` `auth-login.test.ts` and `auth-schema.test.ts` (20 of 20) and the whole worker suite (26 of 26) without the cache; `scripts/check-migrations.mjs origin/main` (ok); snapshot 0006 equals 0005 apart from its ids. In a throwaway database I ran migrations 0000 to 0006 as an owner with `CREATEDB` and `CREATEROLE` that is not a superuser, then probed the functions as `pns_app` and `pns_auth`, and restored a schema dump the runbook's way. I did not run `pnpm e2e` (the ledger reports 56 of 56) or `check-render-yaml`.

## Minor

### The runbook's restore leaves the four functions owned by the database owner, `docs/runbooks/deploy.md:74`

**Problem**: the restore procedure is `pg_restore --no-owner`, and `backup.test.ts:111` restores the same way. `--no-owner` gives every object to the login that restores. Run: I dumped the migrated local schema and restored it with that command; all four `app.auth_*` functions came back owned by the restoring login, still `SECURITY DEFINER`, still executable by `pns_app`. The grants and the `pns_app` revoke survive; only the ownership from `0006_auth_login.sql:193-196` is lost. Restoring without `--no-owner` as an owner that is not a superuser ends the same way, because `pns_auth_fn` no longer holds `CREATE` on schema `app` (line 197).
**Why it matters**: AC-15 rests on the functions running as `pns_auth_fn`, which holds ten table privileges and eleven column reads. After a real recovery they run as the table owner instead: row level security does not apply to them and they hold every privilege in the database (a superuser's, on a local restore). Their bodies still check the org and the state, so nothing leaks on day one, but the containment is gone and nothing says so. The next migration that does `SET ROLE pns_auth_fn` to change a function then fails with "must be owner".
**Suggested fix**: make the ownership self checking. The cheapest place is the API boot check (the app login can read `pg_proc`): refuse to start unless the four functions are owned by `pns_auth_fn`. Alternatively have `db:roles`, which runs as the owner on every pre deploy, repair it (lend `CREATE`, `ALTER FUNCTION ... OWNER TO`, take it back). Add one line to the restore section of the runbook, and assert the owner in the backup round trip test.

### An admin reset can lose a race against an accept and leave the new password in place, `apps/api/src/invites/invite.service.ts:643`

**Problem**: `#sendRecovery` reads the user without `FOR UPDATE`, then calls `app.auth_reset_credentials` (line 656). Accept (line 534) and a replacing invite (line 353) both lock the users row first; the reset does not. Run, two sessions as `pns_app` in the service's own order: the accept locked the user and called `auth_set_credential`; the reset started while that transaction was open, waited inside the function, and committed after it. Result: one `credential` row holding the hash the accept set, `two_factor_enabled` false, no two factor rows, and no open invite left for the reset to revoke. The function's `DELETE` cannot see a row another transaction has not committed yet. The code before this slice had the same gap (it deleted from `auth.account` directly, with the same missing lock), so this is carried over, not introduced.
**Why it matters**: the reset is the tool an admin reaches for when an account or a recovery link may be in the wrong hands. In either serial order the link holder ends with nothing (the link is revoked, or the credential is deleted). In the race they end with a working password and two factor wiped, which for a role that needs two factor means they enrol their own. The window is the length of one accept transaction, so it is narrow, and it needs a valid open link.
**Suggested fix**: add `.for("update")` to the user read in `#sendRecovery`, the same lock and the same order accept uses. The reset then waits for the accept and deletes the fresh credential, or runs first and the accept gets `PA001` and `410`. A test in the style of "two accepts at once" (`auth.e2e.test.ts:115`) can pin it.

### A socket error during the daily sweep crashes the process that hosts the worker, `apps/worker/src/worker.ts:152`

**Problem**: the sweep opens a bare `pg.Client` with no `error` listener and no `connectionTimeoutMillis`. `pg` emits `error` on the client when the socket fails, also while a query is running (`pg/lib/client.js:416-423`). Run, with the same shape as the handler: a socket reset in the middle of a statement ended Node with "Unhandled 'error' event" (exit 1); with a one line listener the query was rejected and the process lived. A clean server side termination (`pg_terminate_backend`) was survived in my run. Every pool in the repo already guards against this (`database.ts:67`, `relay.ts:150`, the pg-boss listener at `worker.ts:75`).
**Why it matters**: the worker runs inside the API (`WORKER_IN_PROCESS=true`), so a network reset or a database host failure during the few seconds of the 08:17 UTC sweep stops the API and drops its requests in flight, where the old code (pg-boss's own pool) only failed the job. Without a connect timeout a dead route also leaves the job hanging until the operating system gives up.
**Suggested fix**: add `client.on("error", ...)` that logs the message, and `connectionTimeoutMillis: 5_000` like `createPool`. A unit test can destroy the socket mid query and expect the handler to reject.

### `/api/health` no longer covers the pool every signed in request needs, `apps/api/src/health/health.controller.ts:30`

**Problem**: the health check pings the app pool and the queue. Before this slice Better Auth and the session guard used that same pool, so the ping covered them. Now they sit on the `pns_auth` pool, which nothing checks after boot.
**Why it matters**: if the auth login stops working at run time (its password changed in the database, its connections refused), every request with a session fails while health still answers `ok`, so Render keeps the instance and the `/healthz` check a person reads says all is well. The boot check covers a bad deploy; it does not cover drift afterwards.
**Suggested fix**: add an `auth` indicator that runs `select 1` on the auth pool (a `pingAuth()` beside `ping()` on `Database`), and assert it in `health.e2e.test.ts`.

### Migration 0006 needs `ADMIN` on `pns_auth_fn`, so it fails where the roles already exist under another creator, `packages/db/migrations/0006_auth_login.sql:185`

**Problem**: step 1 creates the two roles "only if missing", as migration 0001 does, because roles are cluster wide. Step 6 then grants `pns_auth_fn` to the current user, which on Postgres 16 only a role holding `ADMIN` on it may do; the creator gets that, nobody else. Run: with an owner that has `CREATEDB` and `CREATEROLE`, is not a superuser and did not create the `pns_*` roles, migrations 0000 to 0005 applied cleanly and 0006 stopped with `permission denied to grant role "pns_auth_fn"`. After I gave that owner the creator's state (`ADMIN` only, no inherit, no set) 0006 applied, the functions were owned by `pns_auth_fn`, `CREATE` on `app` was taken back and the owner held a set only membership, so AC-18 holds for the Render case.
**Why it matters**: it fails safe (the transaction rolls back and the deploy stops), and Render with one owner per instance is not affected. But a second environment on a shared Postgres server, or a developer who migrates as a plain owner on a cluster where a superuser first made the roles, could apply every migration until this one. The README says tests need only `CREATEDB` and `CREATEROLE`.
**Suggested fix**: say so where people will look: one sentence in the migration header and in the deploy runbook ("the migrator must have created `pns_auth_fn`, or hold `ADMIN` on it"). Optionally catch `insufficient_privilege` in the `DO` block and raise a message that names the fix.

### What the split does not stop should be written into ADR 0005, `packages/db/migrations/0006_auth_login.sql:139`

**Problem**: this is the first item on the ledger's second look list, and the ledger's answer is right as far as it goes: the functions trust `app.org_id()` and `app.all_clients()`, the same settings every policy trusts. The consequence is not written anywhere. Run, as `pns_app` with no application code: set the two settings to another org, call `auth_reset_credentials` for that org's admin, insert a recovery invite for them, call `auth_set_credential` with a hash of my choosing. The admin of the other org then had my password and no two factor.
**Why it matters**: ADR 0005 opens with "a SQL injection or a wrong join in any feature module could read sessions and credentials across tenants". After this slice a wrong join can reach no auth table, and an injection can read no hash, session token or two factor secret; that goal is met. An injection can still replace any user's credential in any org through the functions, and unlike a tenant data read that survives the injection being fixed. I see no fix inside the database while the scope is a setting the same login writes, so this is a limit to record, not a defect in the slice. A reviewer reading "passwords and sessions out of reach" should not take it to mean more.
**Suggested fix**: add a short paragraph to ADR 0005 and to the spec's security model: the split protects the secrecy of auth data and removes direct table access; it does not protect credentials against arbitrary SQL run as `pns_app`. Consider an alert on `user.two_factor_reset` audit rows with no acting user under feature 60.

### Two new error paths have no test, `apps/api/src/invites/invite.service.ts:656`

**Problem**: (1) the `PA001` to `404` mapping on the reset (lines 656-660) is exercised by nothing; the ledger lists it as "found and fixed" but no test came with it, and no API caller can reach it today. (2) The comment at line 568 ("thrown, not returned: the credential written above must roll back too") guards the case where the function wrote the credential and the guarded update then finds the invite revoked. The two accepts test reaches the `PA001` path, not this one.
**Why it matters**: both are error handling on a credential path. If someone later turns the throw at line 569 back into `return null`, the transaction commits a password for an invite that was revoked, and no test goes red.
**Suggested fix**: call `resetTwoFactor` directly with a client scope and expect `404` with nothing changed. For the second, revoke the invite from a second connection between the function call and the update (or run an accept against a revoke in a loop, as the swap test at `auth.e2e.test.ts:175` does) and assert that no `credential` row exists afterwards.

## Nits

- `packages/db/migrations/0006_auth_login.sql:106`, `auth_set_invited_name` updates zero rows without refusing when the auth user is missing (the ledger's third item). No app path reaches it, since the repeat invite branch runs only after the lookup found that auth user, but `IF NOT FOUND` after the `UPDATE` raising `PA001` would match the other three. The same missing row in `auth_set_credential` (line 133) surfaces as a foreign key error `23503` and a `500`.
- `packages/db/src/database.ts:106`, both boot checks look only for membership in a superuser or `BYPASSRLS` role. A grant of `pns_app` to `pns_auth`, or of `pns_auth` or `pns_auth_fn` to `pns_app`, passes boot; only the catalog test would see it, and that does not run against a deployed database. Refusing any membership for the auth login, and any privilege on schema `auth` for the app login, would be two short clauses.
- `packages/db/src/auth-login.test.ts:614`, the pool size test asserts the constant is 5, not that the auth pool was built with it.
- Commit `261a04e` is titled "fix: a refused credential reset answers not found" but holds only the verify ledger; the fix itself is in `28eac63`.
- `apps/api/src/deploy/runtime-env.ts:17`, one comment line runs to about 130 characters after the edit.

## Strengths

- The grants are pinned from both sides and by exclusion: every table privilege `pns_auth` and `pns_auth_fn` hold in any schema, column grants, schema usage and create, function execute rights, policies and memberships (`auth-login.test.ts:244-450`). A stray grant in a later migration fails the build.
- Each refusal test compares every row of four auth tables before and after, and checks the fixed message, so "writes nothing" and "names no id or email" are proven, not assumed.
- The functions are written defensively: `search_path = pg_catalog, pg_temp`, every object qualified, parameters qualified by function name, values copied from our own tables, and a second layer in the two org bound policies for `pns_auth_fn`. Probed by hand: `pns_app` cannot read any auth table or `SET ROLE` to either auth role and gets `PA001` with no scope; `pns_auth` cannot reach `public.users` or schema `app`, and cannot move an auth user to another org (the composite foreign key refuses).
- Accept now throws where it used to return null, so a lost claim rolls the credential back with everything else, and the email lookup moved out of the transaction with a retry keyed on the two real constraint names (`users_email_key`, `user_email_key`, both confirmed in the catalog).
- AC-18 is proven where it counts: the CI images job now creates a real owner that is not a superuser and checks who owns the functions, and the secret handling follows the existing pattern end to end (deploy only list, launcher drops the password, CI greps the log for it).

## Test coverage

Covered well: AC-14 (both `permission denied` directions, the three catalog pins, no membership), AC-15 (every refusal listed in the spec, each proving an unchanged auth schema; `pns_auth` and `pns_relay` cannot execute), AC-16 (the auth pool's login, `openInvite`, two accepts at once, two invites for one new email at once, the sweep on its own connection), AC-17 (env schema, launcher, pre deploy, the boot check against the app login, the owner, a `BYPASSRLS` role, a member of one and a table owner) and AC-18 (CI images job; repeated by hand here). The two factor flag on `GET /users` is asserted only in the browser suite (`e2e/auth.spec.ts:89`, `e2e/shell.spec.ts:407-413`), which is enough to catch a broken merge of the two queries.

Not covered: the two error paths in the last minor, the reset against accept race, function ownership after a restore, and the sweep's behaviour when its connection fails. This slice adds no endpoint, so no new tenant isolation or role visibility test is owed, and it changes no business write, so the existing audit rows are the right ones. `AGENTS.md` still describes two logins and two passwords; the spec already lists that under `/sync`.

## Resolution

Fixed by the author on the same branch, 22 Dec 2026. After the fixes: `pnpm run ci` green (api 139, db 81, worker 26, web 317) and `pnpm e2e` green.

| Finding | Outcome | Where, and the test that holds it |
| --- | --- | --- |
| Minor: restore leaves the functions owned by the restorer | Fixed | `db:roles` (`setupRoles`, run on every pre deploy) gives the four functions back to `pns_auth_fn`, lending `CREATE` on `app` only for the hand over. The API's boot check (`Database.checkLogin`) refuses to start while any `app.auth_*` function has another owner. The deploy runbook's restore section says so and gives the check query. Test: `auth-login.test.ts` changes one owner, sees the boot check name it, runs `setupRoles`, and sees the owners and `CREATE` restored |
| Minor: reset races an accept | Fixed | `#sendRecovery` reads the user `FOR UPDATE`, the same lock and order as accept |
| Minor: sweep client crashes the host on a socket error | Fixed | `client.on("error")` logs and the job fails; `connectionTimeoutMillis: 5_000` like every pool. No test: it needs a socket fault injected mid query |
| Minor: health misses the auth pool | Fixed | `Database.pingAuth()`; `/api/health` has an `auth` indicator. Tests: `health.e2e.test.ts` expects `auth: up`; `auth-login.test.ts` pings the auth pool, and a Database without one rejects |
| Minor: migration 0006 needs `ADMIN` on `pns_auth_fn` | Documented | the deploy runbook says the migrating owner must have created the roles or hold `ADMIN` on `pns_auth_fn`, and what the failure looks like. It fails safe; Render's single owner is unaffected. The migration file is left unchanged |
| Minor: what the split does not stop | Recorded | ADR 0005, new section "Limit of the split"; one sentence in spec 0009's security model. Feature 60 should alert on resets with no acting user |
| Minor: two error paths untested | Fixed | `auth.e2e.test.ts` "an accept and a revoke at once": the password exists exactly when the accept succeeded. "a credential reset from a client scope is refused as not found": it fails when the `PA001` to `404` mapping is removed (checked) |
| Nit: `auth_set_invited_name` updates zero rows silently | Left | no app path reaches it (the repeat branch runs only after the lookup found the auth user). Changing it means a new migration; it waits for the next one that touches these functions |
| Nit: boot checks miss membership between the app and auth roles | Fixed | `checkLogin` refuses `USAGE` on schema `auth` or membership in `pns_auth` or `pns_auth_fn`; `checkAuthLogin` refuses any role membership |
| Nit: pool size test asserts the constant | Left | the pool is private to `Database`; the constant is the only value it is built with |
| Nit: commit title of `261a04e` | Noted | the PR is squashed, so the merged title describes the whole slice |
| Nit: long comment line | Fixed | `runtime-env.ts` |
