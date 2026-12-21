# Review, feature 6 auth (PR 80, merged as 1228500), 2026-12-21

**Reviewed by**: Sonnet 5.5 (author on Sonnet 5.5; separate fresh-context reviewer)
**Scope**: ~85 files (excluding lockfile and migration snapshots), branch vs main (merge base c31db75)
**Verdict**: Changes requested

Static review only: I read the diff, the full auth, invite, session guard, migration and web files, and the Better Auth 1.7.31 source in node_modules. I did not run the test suites.

## Summary
Better Auth is wired with a closed route allow list, an Express-level allow check before the library sees a request, a session guard that turns the session into a tenant scope, and a sound invite flow (locked rows, single claim, token only in the fragment, hashed at rest). The code is careful and mostly matches spec 0004. Findings are follow-ups: one AC-8 deviation in the lockout hook (read from Better Auth source), untested rate limit and client-IP plumbing, and some hardening. No blockers.

## Major
### 🟠 Lockout count is never cleared after a successful two factor sign in, `apps/api/src/auth/auth.ts` (after hook, TWO_FACTOR_STEP branch, about line 330)
**Problem**: The after hook finds the user's email through `pendingTwoFactorEmail` (signed pending cookie, then `findVerificationValue`). On a successful verify, Better Auth's `valid()` first calls `consumeVerificationValue(signedTwoFactorCookie)`, which deletes that verification row (`verify-two-factor.mjs`). The request cookie is still present, but the lookup now returns nothing, so `email` is null and the hook returns before `lockout.clear(email)`. For a user with two factor on, nothing ever clears the count (the password step deliberately doesn't). The failure branch is fine (the row still exists on a wrong code).
**Why it matters**: AC-8 says only a completed sign in (password plus code) clears the count. Two factor users (all admins, finance, client admins) keep failures across successful sign ins, so typos spread over a morning can lock the account for 15 minutes. Impact is bounded by the 15 minute window, but it is a spec deviation. The existing test covers "right password alone doesn't clear" and never signs in successfully after failures, so it can't catch this.
**Suggested fix**: Resolve the email before the endpoint runs (stash it from the before hook, for example in the hook context or a request-scoped map) and use that in the after hook. Alternatively clear by the user on the success response, which carries `user`. Add a test: failures, a full two factor sign in, then more failures that must not lock early.

### 🟠 Rate limits and client-IP plumbing have no test coverage, `apps/api/src/auth/auth.module.ts:~85`, `apps/api/src/bootstrap.ts`, `apps/api/src/testing/harness.ts`
**Problem**: Better Auth's limiter is turned off whenever `NODE_ENV === "test"`, and the harness overrides `PUBLIC_LIMIT` to 10,000. No test sends more than the limit to `/sign-in/email`, `/two-factor/*`, `/request-password-reset`, or to invite preview and accept. Nothing tests that `x-pns-client-ip` is taken from `req.ip` and that a client sent `x-pns-client-ip` or `x-forwarded-for` can't pick its own bucket. `takeRateLimit` (new SQL upsert with window reset) is untested.
**Why it matters**: These are the only brute force controls besides the per email lockout, and they sit on public routes. A wrong key name or header mismatch would silently leave them per-proxy or bypassable. Security relevant, so Major under the guide.
**Suggested fix**: Add an e2e that turns the limiter on (a settings flag instead of reading NODE_ENV) and asserts 429 at the budget and that a spoofed client IP header doesn't reset it. Add a unit or integration test for `takeRateLimit` (increment, window rollover, concurrent calls).

## Minor
### 🟡 Cursor paging can skip rows, `apps/api/src/invites/invite.service.ts` (list) and `apps/api/src/users/users.controller.ts` (list)
**Problem**: The cursor is `createdAt.toISOString()` (millisecond precision) and the next page filters `created_at < cursor`. Rows share a millisecond with the last row of a page (or have microsecond parts above the truncated cursor) are dropped, and equal timestamps are never tied-broken by id.
**Why it matters**: Bulk invites or seed data can make a user or invite silently invisible in the list. Low probability, but the list is the admin's audit view.
**Suggested fix**: Cursor on `(created_at, id)` with a row comparison and an `id` tiebreak in the order by; keep the cursor opaque.

### 🟡 `TRUST_PROXY` defaults to 0, `apps/api/src/config/env.ts:9`
**Problem**: The web app proxies `/api/*` through a Next rewrite, so behind it `req.ip` is the web server's address unless `TRUST_PROXY` is set. `.env.example` sets 1, but the code default is 0 and nothing warns in production.
**Why it matters**: A deploy that forgets it puts every user into one per-IP bucket: 30 sign in attempts per 15 minutes and 10 invite previews or accepts per 15 minutes for the whole company, which is a trivial denial of service for one attacker.
**Suggested fix**: Require the variable in production (fail startup when `NODE_ENV=production` and it is unset), and document the hop count for the chosen host in the deploy notes.

### 🟡 Password policy runs before authentication on change and reset, `apps/api/src/auth/auth.ts` (before hook, `/reset-password` and `/change-password`)
**Problem**: `passwords.check` (outbound call to Pwned Passwords, up to 3 s) runs before Better Auth validates the reset token or the session. `/change-password` with no session reaches it too.
**Why it matters**: An unauthenticated caller can make the server call a third party per request, limited only by Better Auth's default limiter, and it burns a worker for up to 3 s each time.
**Suggested fix**: For change-password, skip when `getSessionFromCtx` found no session. For reset, accept the cost but add a limiter rule for `/reset-password`.

### 🟡 `SECURITY DEFINER` function keeps `public` in its search path, `packages/db/migrations/0002_authentication.sql` (`app.open_invite`)
**Problem**: `SET search_path = pg_catalog, public`. The body already schema-qualifies `public.invites`, so `public` adds only exposure; on a cluster where `public` is writable by other roles, an object there could shadow an unqualified name.
**Why it matters**: It runs as the owner with RLS bypassed. Safe today (pg_catalog is first, everything qualified), but a later edit could break that silently.
**Suggested fix**: `SET search_path = pg_catalog, pg_temp`. Forward only, so do it in the next migration.

### 🟡 `pns_app` can read and write every Better Auth table, `packages/db/migrations/0002_authentication.sql` (grants), `apps/api/src/invites/invite.service.ts`
**Problem**: The same role runs all tenant transactions, and `auth.user`, `auth.account` (password hashes), `auth.session` (plain tokens), `auth.verification` and `auth.two_factor` have no RLS. The invite service reads and writes them inside a tenant `withScope` transaction, so tenant feature code can reach them as well.
**Why it matters**: The spec accepts auth tables outside tenant RLS, but "reached only by the auth path" isn't enforced by the database. Any later SQL injection or a mistaken join in a feature module would cross tenants and expose sessions and credentials. CLAUDE.md rule 9 expects RLS on tables with `org_id`.
**Suggested fix**: Record the accepted risk in an ADR, and plan a split (separate auth role or connection for `auth.*`, or RLS on `auth.user` and `auth.account` keyed by org) before more modules ship.

### 🟡 Recovery deletes credentials before the mail is sent, `apps/api/src/invites/invite.service.ts` (`#sendRecovery`)
**Problem**: The transaction deletes two factor, the password and all sessions, and creates the invite. The email is sent after commit; on `EmailSendError` the admin gets 502 and the user is already locked out until someone resends.
**Why it matters**: Intended for a lost phone, but a transient mail failure turns into a lockout. It also lets an admin reset themselves, which leaves nobody signed in if mail fails for the only admin (the terminal path is the recovery).
**Suggested fix**: Acceptable if documented; consider refusing self reset, and tell the admin in the 502 body that the reset already happened.

### 🟡 No per-email throttle on password reset mail, `apps/api/src/auth/auth.ts` (`rateLimit.customRules`)
**Problem**: `/request-password-reset` is limited per IP only (5 per hour).
**Why it matters**: Rotating IPs can flood one user's inbox with reset mails.
**Suggested fix**: Count per email key with the existing lockout style table, silently dropping the send past a small budget while keeping the answer identical.

## Nits
- ⚪ `apps/api/src/auth/password-policy.ts:~38`, length is counted in code points but Better Auth's `maxPasswordLength: 128` counts UTF-16 units, so a password of 65 to 128 emoji passes ours and fails there with a different error shape.
- ⚪ `apps/web/app/account/security/security-forms.tsx`, an MFA-required user without two factor can't call `/change-password` (the hook blocks it with `MFA_ENROLLMENT_REQUIRED`) but the form is shown on the same page; hide or disable it until two factor is on.
- ⚪ `apps/api/src/auth/lockout.ts`, one `sign_in_lockouts` row per attacker-chosen email; bounded by the IP limiter and the daily sweep, but worth a note on table growth from distributed attempts.
- ⚪ Security events (invite created or revoked, two factor reset, lockout) go to logs only; CLAUDE.md "definition of done" asks for audit rows, which isn't possible until the audit table exists. Track it for the next feature.

## Strengths
- Closed route model: allow list in Express before Better Auth, plus a `disabledPaths` list computed from the library itself so an upgrade can't open a route silently.
- Invite accept is correct under concurrency: user row locked before the invite (same order as replace), single `UPDATE ... RETURNING` claim, token hashed, only in the fragment, `no-referrer` set at both layers, session created after commit with a safe fallback.
- Session guard keeps the tenant scope derived from the session user only, re-checks status and org each request, ends all sessions of an inactive user, and enforces role based limits from `created_at`, not the sliding expiry. Better Auth's own signed-in routes get the same checks through the before hook.
- RLS on `invites` with `app.clients_visible` handles the empty client list case correctly, and the SECURITY DEFINER lookup is minimal (id and org only, open invites only).
- CSRF guard is strict (`same-site` refused, neither header refused) and e2e harness uses the real app shape (`configureApp`), with an independent TOTP implementation in the tests.

## Test coverage
Good coverage of the main flows: invite accept races, lockout, session limits, route allow list, role scoping and visibility, and Playwright flows for sign in, two factor and invites. Gaps: rate limits (Better Auth rules, invite limiter, client-IP header) are disabled or overridden in every test; no test for a successful two factor sign in clearing the lockout count (the bug above); no test for the cursor boundary case; the breach check timeout is tested but not the unauthenticated-caller path.

## Resolution (21 Dec 2026, same branch)
- Fixed, Major: lockout is cleared from the success response's user (`auth.ts`); test "a completed two factor sign in clears the count" fails without the fix and passes with it.
- Fixed, Major: `AUTH_RATE_LIMIT` turns Better Auth's limiter on per test file; `rate-limits.e2e.test.ts` covers reset mail 429 per IP, a spoofed `x-pns-client-ip`, and `takeRateLimit` on invite preview and accept. The live e2e stack shows the same (verify ledger).
- Fixed: keyset cursor on `(created_at, id)` at full precision (`common/cursor.ts`), with a same timestamp paging test.
- Fixed: production refuses `TRUST_PROXY=0`.
- Fixed: the breach check runs only for a signed in caller (change) or a live reset token (reset).
- Fixed: `app.open_invite` search path is `pg_catalog, pg_temp` (migration 0003).
- Fixed: at most 3 reset mails an hour per account (HMAC keyed).
- Open, for feature 7 (roles and policy): pns_app's full DML on `auth.*`; the recovery CLI order (delete before mail) and self reset.
