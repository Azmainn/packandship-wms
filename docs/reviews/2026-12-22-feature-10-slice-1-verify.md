# Verify, feature 10 slice 1 (auth login split, ADR 0005), 2026-12-22

**Run by**: Claude Opus 5.5. Checks: `pnpm run ci`, `pnpm e2e` (fresh database, production builds), live SQL against the local database after `pnpm db:migrate` and `pnpm db:roles`, and a scratch Postgres 16 cluster run by the build subagent with a non superuser owner.
**Spec**: [0009](../specs/0009-tenant-isolation-thread/index.md), slice 1 (build plan steps 1 to 7), AC-14 to AC-18.
**Verdict**: PASS for slice 1. AC-18 is proven on a scratch cluster here; the CI images job proves it again on the PR.

## Found and fixed during build and verify
- **Two invites for one new email at once.** `users.email` is unique across orgs, so the race fails on the `users` insert, before `auth_create_invited_user` runs. The invite create retries once on a unique violation from either email constraint. A new test sends two invites at once: both answer `sent` and one user exists. With the retry disabled, the test gets a 500.
- **A refused two factor reset would answer 500.** Only an admin, who always has an all clients scope, reaches it today. A `PA001` from `auth_reset_credentials` now answers `404 NOT_FOUND`, never a 500.
- **A superuser migrating in parallel raced on the role membership.** The `GRANT pns_auth_fn TO current_user` now runs only when the owner cannot already `SET ROLE` to it. A superuser always can; the non superuser path still runs it.

## Evidence ledger
| AC | Check | Command | Result |
| --- | --- | --- | --- |
| 14 | `pns_app` cannot reach the auth tables | live: `psql $DATABASE_URL` | `select … from auth.account` and `auth.session`: `permission denied for schema auth` |
| 14 | `pns_auth` cannot reach tenant tables, schema `app` or its functions | live: `psql $DATABASE_AUTH_URL` | `public.orders`, `public.clients`, `public.users`: `permission denied for table …`; `app.open_invite`: `permission denied for schema app` |
| 14 | `pns_auth` reads and writes auth tables but deletes no auth user | live, and `auth-login.test.ts` | `select from auth.account` works; `delete from auth."user"`: `permission denied for table user` |
| 14 | Catalog pins for `pns_auth`, `pns_auth_fn`, `pns_app`; no membership between them | `packages/db/src/auth-login.test.ts` (the three pin tests) | pass: no superuser, no BYPASSRLS, owns nothing; `pns_auth_fn` has only the listed table and column grants; `pns_app` and `pns_relay` are members of neither role |
| 15 | Four functions owned by `pns_auth_fn`, executable by `pns_app` only | live: `pg_proc` owner query; `auth-login.test.ts` | all four owned by `pns_auth_fn`; `pns_auth` calling one gets `permission denied for schema app` |
| 15 | Each refusal raises `PA001` and writes nothing | `auth-login.test.ts` (four function tests); live: `auth_reset_credentials` on an unknown id as `pns_app` | each refusal case in AC-15 is covered and leaves the auth tables unchanged. Live: `app.auth_reset_credentials refused`, SQLSTATE `PA001` |
| 16 | Auth reads and writes moved onto the `pns_auth` pool (5); `openInvite` on the app login | `auth-login.test.ts` "authDb runs as pns_auth on its own small pool" | pass |
| 16 | Every existing auth path still works, checks unchanged | `pnpm run ci` (api 137), `pnpm e2e` (auth 6 of 6, 56 of 56 overall) | invite, accept, sign in, two factor, password reset, recovery, client admin all pass |
| 16 | Accept is one transaction: two accepts at once, one winner | `auth.e2e.test.ts` "two accepts of the same link at once: exactly one wins" | pass (one 200, one 410 `INVITE_INVALID`) |
| 16 | Two invites for one new email at once | `auth.e2e.test.ts` (new) | both `sent`, one user |
| 17 | `DATABASE_AUTH_URL` required; launcher derives it and drops the password | `config/env.test.ts`, `deploy/runtime-env.test.ts`, `deploy/predeploy.test.ts` | a missing or malformed URL is refused; the derived URL names `pns_auth`; the password is not in the app's environment |
| 17 | API refuses an auth pool that is not a clean `pns_auth` | `auth-login.test.ts` "checkAuthLogin passes pns_auth and names what is wrong" | `pns_app`, a superuser and a table owner are each refused with the reason |
| 17 | Connection budget | `docs/runbooks/connection-budget.md` | 25 per API instance, peak about 55 of 100 |
| 18 | Migration under an owner that is not a superuser | scratch PG 16 cluster, owner `pns_owner` (CREATEDB, CREATEROLE, not a superuser), run by the build subagent | `predeploy.js` ran twice (exit 0); the functions are owned by `pns_auth_fn` and `CREATE` on `app` was taken back; `auth-cli invite-admin`, the launcher, `/api/health`, invite accept and sign in all worked; no secret in the log |
| 18 | The same in CI | `.github/workflows/ci.yml` images job: `pns_owner` NOSUPERUSER, function owner check | runs on the PR |

## Checks run
- `pnpm run ci`: green (db 79, api 137, worker 26, web 317, domain 20, shared 10, email 5, spike 5).
- `pnpm e2e`: 56 of 56.
- `drizzle-kit generate` finds no schema drift; `check-migrations` passes. `check-render-yaml` was not run, because render.com is unreachable from here.

## For /check review
- The four functions trust `app.org_id()` and `app.all_clients()`, which come from the per transaction settings that `pns_app` sets. That is the same trust as every RLS policy today.
- The invite create retry covers both unique email constraints (`auth.user` and `users`).
- `auth_set_invited_name` updates zero rows, without refusing, when the auth user row is missing.
- The worker sweep opens one short lived `pns_auth` connection per run.
