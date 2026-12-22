# 0005: Better Auth tables on their own database login

- Status: accepted, owner decision of 21 Dec 2026 (two key review of features 4 to 8, call 2). Built with feature 10 (walking skeleton) as its first slice; spec 0009 holds the exact function and secret list.
- Answers the feature 6 review finding "`pns_app` can read and write every Better Auth table" (`docs/reviews/2026-12-21-feature-6-auth.md`).

## Context

Better Auth keeps its tables in the `auth` schema (spec 0004): `auth.user`, `auth.account` (password hashes), `auth.session` (session tokens), `auth.verification` and `auth.two_factor`. They hold no `org_id` and have no row level security; spec 0004 accepted that because only the auth path should touch them.

Today the database does not enforce "only the auth path". Migration `0002_authentication.sql` grants `pns_app` full read and write on every `auth.*` table, and `pns_app` is the same login that runs every tenant transaction. So a SQL injection or a wrong join in any feature module could read sessions and credentials across tenants. The invite service also writes `auth.user`, `auth.account`, `auth.two_factor` and `auth.session` inside tenant `withScope` transactions.

## Decision

1. **A third login, `pns_auth`.** Created `NOLOGIN` by a forward only migration; `db:roles` turns on `LOGIN` and sets its password, as it does for `pns_app` and `pns_relay`. Not a superuser, no `BYPASSRLS`, owns no tables.
2. **`pns_auth` reaches only `auth.*`.** It gets `USAGE` on schema `auth` and `SELECT, INSERT, UPDATE, DELETE` on its tables (including `auth.rate_limit` and `auth.sign_in_lockouts`), except DELETE on `auth.user`, which migration 0004 removed on purpose. It has no grant on any tenant table or on `app.*` functions.
3. **`pns_app` loses `auth.*`.** The same migration revokes every grant on schema `auth` from `pns_app`.
4. **Better Auth and the session guard use their own pool.** `Database.authDb` connects as `pns_auth` (a second, small `pg` pool), not as `pns_app`. The API's boot check covers the new login too (not superuser, no owned tables, no `BYPASSRLS`).
5. **The few writes that must stay atomic with tenant rows go through narrow `SECURITY DEFINER` functions**, owned by a non-login role (`pns_auth_fn`) that holds only the `auth.*` grants they need plus read of a few columns of `public.users` and `public.invites` (two SELECT policies limited to the caller's org), `search_path = pg_catalog, pg_temp`, every name schema qualified, granted `EXECUTE` to `pns_app` only. Each one checks its own preconditions in the body, the same pattern as `app.open_invite`:
   - create the invited auth user (at invite create, where the code makes `auth.user` today);
   - set the name (a repeat invite);
   - set the credential (at invite accept, the password `auth.account` row);
   - reset credentials (admin recovery: delete `auth.two_factor`, the password `auth.account` row and every `auth.session` for one user, refusing unless the caller's org owns that user).
   Every other use of `auth.*` moves to the `pns_auth` pool, outside the tenant transaction: session lookups, rate limit counters, the cross org email lookup in invite create, the two factor flag shown by `GET /users`, the worker's daily `auth.cleanup` job and the auth CLIs. `app.open_invite` is called through the app login. Spec 0009 holds the exact list.

## Why not the alternatives

- **RLS on `auth.user` and `auth.account` keyed by org.** Better Auth's queries do not set our scope, and `auth.user` is global by design (one email, one person, spec 0004), so policies would either block Better Auth or be too loose to help.
- **Two transactions with compensation.** Accepting an invite would create an `auth.user` and then fail on `public.users`, leaving a half user to clean up. The functions keep it one transaction.
- **Do nothing.** It leaves credentials one bug away from every feature module, and the split costs less now than after more modules ship.

## Configuration

- New secrets `DATABASE_AUTH_PASSWORD` (for `db:roles`) and `DATABASE_AUTH_URL`, the same pattern as the app and relay logins (environment or secret manager only, CLAUDE.md rule 12). The API, the worker (its daily `auth.cleanup` job moves to the new pool), the `db:roles` job and CI all need them; `createTestDatabase` returns an `authUrl`. One API instance goes from 20 to 25 connections; update `docs/runbooks/connection-budget.md`.
- Render: add the secret to the API service and to the job that runs `db:roles`. Staging first.

## Tests that must exist when it is built

- As `pns_app`: `SELECT` on `auth.account` and `auth.session` fails with `permission denied`.
- As `pns_auth`: `SELECT` on `public.orders`, `public.clients` and `public.users` fails with `permission denied`.
- The invite, sign in, two factor, password reset and admin recovery e2e flows still pass.
- Each `SECURITY DEFINER` function refuses a call outside its preconditions (closed invite, a user who is not `invited`, another org's user).
- The boot check refuses to start if `pns_auth` is a superuser or has `BYPASSRLS`.

## Consequences

- One more pool (keep it small, about 5 connections) and one more secret.
- Every later change to the auth tables keeps both grant sets in step; the migration review checks it (CLAUDE.md rule 13).
- Spec 0004's statement that auth tables are "reached only by the auth path" becomes true in the database, not just by convention.

## Limit of the split (recorded 22 Dec 2026, feature 10 slice 1 review)

The split keeps auth data secret from the tenant login: a wrong join or an injection running as `pns_app` can read no password hash, session token or two factor secret, and reaches no auth table directly. It does not protect credentials against arbitrary SQL run as `pns_app`. The four functions trust `app.org_id()` and `app.all_clients()`, which that same login sets per transaction, so such SQL could set another org's scope, reset a user's credentials and set a password through `auth_set_credential` on a recovery invite it inserted. There is no fix inside the database while the scope is a setting the app login writes. The guards are the usual ones (parameterized queries only, Zod at every boundary, review), and every reset writes a `user.two_factor_reset` audit row; feature 60 should alert on resets with no acting user.

