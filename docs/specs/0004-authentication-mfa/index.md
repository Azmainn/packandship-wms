# 0004. Authentication and two factor sign in

**Date**: 2026-12-21
**Status**: In Progress

## Summary

This spec decides how people get into the app. Accounts come only from an email invite. People sign in with email and a password (Argon2id hashed by Better Auth, the auth library chosen in spec 0001), and admin, finance and client admin users also enter an authenticator app code on every sign in. Staff sessions last 12 hours and client sessions 7 days (renewed while used, never past 30 days). Repeated failures lock the email for 15 minutes, and leaked or short passwords are refused. When building, Better Auth handles credentials, sessions and the two factor codes, and our code adds invites, the role rules and a guard that turns each session into the tenant scope from spec 0003.

## Requirements

**User stories**:
- As an admin, I want to invite staff and client users by email, so that nobody can sign up on their own and nobody ever knows another person's password.
- As a client admin, I want to invite teammates into my own clients, so that I don't wait on the warehouse team.
- As anyone with money, margin or user powers (admin, finance, client admin), I want a second factor on every sign in, so that a stolen password alone can't move money.
- As a warehouse operator on a shared scanner, I want my session to end after a shift, so that the next person doesn't act as me.
- As Ayaz (reviewer of security), I want brute force attempts throttled and leaked passwords refused, so that the common takeovers fail.

**Acceptance criteria**:
- **AC-1**: An invited user opens the invite link, sets a password, and is signed in. The link works once and expires 7 days after it is sent. A used, revoked or expired link shows "This invite is no longer valid" and changes nothing. Two accepts of the same link at the same moment: exactly one succeeds.
- **AC-2**: There is no public sign up. `POST /api/auth/sign-up/email` and every Better Auth endpoint not listed in this spec return `404`, and the web app has no sign up page.
- **AC-3**: A user signs in with email and password and signs out. After sign out the old session cookie gets `401` on every `/api/v1` route.
- **AC-4**: A user whose role is `admin`, `finance` or `client_admin` and who has two factor on must enter a 6 digit authenticator code (or one backup code) after the password on every sign in. No device is ever trusted to skip it.
- **AC-5**: A user with one of those roles who has not set up two factor yet gets a session that can only reach the two factor setup steps, `GET /api/v1/me` and sign out. Every other `/api/v1` route returns `403 { code: "MFA_ENROLLMENT_REQUIRED" }`. Setting up two factor shows a QR code, needs one valid code to finish, and shows 10 backup codes once.
- **AC-6**: Users with the other roles (`supervisor`, `operator`, `client_viewer`) may sign in with a password alone. They may turn two factor on for themselves, and then AC-4 applies to them.
- **AC-7**: Staff sessions (`admin`, `finance`, `supervisor`, `operator`) end 12 hours after sign in, whatever the activity. Client sessions (`client_admin`, `client_viewer`) last 7 days, renew while used, and never last more than 30 days after sign in. The limit follows the user's current role on every request. A request with a cookie whose session has ended gets `401 { code: "SESSION_EXPIRED" }`; a request with no session cookie gets `401 { code: "UNAUTHENTICATED" }`.
- **AC-8**: Five failed sign in steps (wrong password, or wrong code at the two factor step) for one email within 15 minutes of the first failure lock that email until 15 minutes after the fifth failure. While locked, every attempt (even with the right password and code) gets `429 { code: "TOO_MANY_ATTEMPTS" }` and doesn't extend the lock. Unknown emails are counted and answered the same way, so the answers never reveal whether an account exists. Only a fully completed sign in (password, plus code where on) clears the count.
- **AC-9**: Setting, resetting or changing a password refuses anything shorter than 12 or longer than 128 characters, and anything seen at least once in the Have I Been Pwned breach list (`422 { code: "PASSWORD_REJECTED", details: { reason: "too_short" | "too_long" | "breached" } }`). Only the first 5 characters of the password's SHA1 hash leave our servers.
- **AC-10**: "Forgot password" emails a one time reset link that expires in 30 minutes. The answer is the same whether or not the email has an account, and no email is sent unless the user is `active` and has a password. A successful reset ends all of that user's sessions; a password change ends all their other sessions.
- **AC-11**: Every `/api/v1` request with a valid session gets the scope from `resolveScope` (spec 0003) for that request. The org id comes from the session's user, never from the request, and must match `users.org_id` or the request gets `401`. A user whose `users.status` is not `active` gets `401` and has their sessions ended.
- **AC-12**: Admins can invite any role into their org. Client admins can invite only `client_admin` or `client_viewer` users, and only with clients all inside their own scope. Each role's invite carries exactly the scopes it needs (see the validation table). Any other invite gets `403 { code: "INVITE_NOT_ALLOWED" }` or `422` (since spec 0005, a role with no invite rights at all gets `403 FORBIDDEN` from the central policy instead). Inviting an email that already has an account answers exactly as a normal invite does, and the account owner gets a short notice email instead. Admins can list, resend and revoke any open invite; client admins only invites whose clients are all theirs. A resend makes the old link stop working.
- **AC-13**: An admin can reset another user's two factor (for a lost phone). That ends the user's sessions, removes their password, and emails them a 7 day recovery link to set a new one; if the role requires two factor they must set it up again right after (AC-5). Users with a required role cannot turn two factor off themselves. `pnpm auth:recover --email` (run as the migrator) does the same from the terminal, for when the last admin loses their phone.
- **AC-14**: Every `POST`, `PUT`, `PATCH` and `DELETE` under `/api/v1` passes the Origin and Fetch Metadata check from spec 0001, or gets `403 { code: "CSRF_ORIGIN_REJECTED" }`. The session cookie is named `__Host-pns.session_token` and is `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`, with no `Domain`.
- **AC-15**: The first admin of an org can be created without the app: `pnpm auth:invite-admin --email --name` (run as the migrator) creates the user and prints a one time invite link to the terminal once. Run again while that invite is open or expired, it revokes it and prints a new link; once the org has an active admin it refuses. Nothing else prints a link or token, except the `log` mail transport while no real customer data exists.

## Decision

**Chosen option**: Option 1: Better Auth for credentials, sessions and TOTP, with our own invite table, role rules and session guard (see [rationale.md](rationale.md)).

Better Auth (pinned `1.7.31`, the latest release on 18 Dec 2026, above the 1.7.16 security floor in spec 0001) runs inside the API under `/api/auth` with its tables in a separate Postgres schema `auth`. Our code owns who may be invited, which roles need two factor, how long a session lives per role, the email lockout, and turning a session into a tenant scope.

**Implementation skills**: `better-auth-best-practices` · `better-auth-security-best-practices` · `two-factor-authentication-best-practices` · `email-and-password-best-practices` · `create-auth` (`better-auth/skills`, `.agents/skills/`) · `nestjs-auth` (`nestjs/agent-skills`, for guard patterns only; sign in is Better Auth, per spec 0001)

## Feature design

### Data model

Better Auth's tables live in schema `auth`, created by our own Drizzle migration (`0002_authentication.sql`, drafted from the Better Auth CLI's Drizzle output with `pgSchema("auth")`, reviewed). They sit outside tenant RLS, as spec 0003 planned: they are reached only through the auth path. Because the Drizzle schema is ours, our invite code can write `auth.user` and `auth.account` in the same transaction as `public.users`.

| Table | Key fields | Notes |
|---|---|---|
| `auth.user` | `id uuid` PK (= our `public.users.id`), `email citext` unique, `name`, `email_verified bool`, `two_factor_enabled bool`, `org_id uuid` (Better Auth extra field, `input: false`), timestamps | Written only by our invite code, never by sign up or any client call. |
| `auth.session` | `id`, `token` unique, `user_id` FK, `expires_at`, `ip_address`, `user_agent`, timestamps | Better Auth's database sessions; `created_at` is the sign in time the guard checks. |
| `auth.account` | `id`, `user_id` FK, `provider_id` (`credential`), `account_id`, `password` (Argon2id hash) | At most one credential row per user. |
| `auth.verification` | `id`, `identifier`, `value`, `expires_at` | Reset tokens and the pending two factor step. |
| `auth.two_factor` | `id`, `user_id` FK, `secret` (encrypted), `backup_codes` (encrypted) | From the `twoFactor` plugin. |
| `auth.rate_limit` | `key`, `count`, `last_request` | Better Auth's per IP limits, database storage. |
| `auth.sign_in_lockouts` (ours) | `email_key text` PK (HMAC SHA256 of the lowercased, trimmed email with `BETTER_AUTH_SECRET`), `failures int`, `window_started_at`, `locked_until` | AC-8. Keyed by the submitted email, whether or not an account exists. No plain email stored. |
| `public.invites` (ours, RLS) | `id uuid` PK, `org_id`, `kind text` (`invite` or `recovery`), `user_id` FK to `users`, `client_ids uuid[]` (empty for staff), `invited_by` FK to `users` (null for the terminal commands), `token_hash text` unique (SHA256), `expires_at`, `sent_at` (null until the email went out), `accepted_at`, `revoked_at`, timestamps | At most one open invite per user (partial unique on `user_id` where `accepted_at` and `revoked_at` are null). |

RLS on `invites` (policy `invites_app`, `FOR ALL TO pns_app`): `org_id = app.org_id() AND app.clients_visible(client_ids)`, where the new helper `app.clients_visible(uuid[])` is true when the array is empty and the scope is `*`, or when every id passes `app.client_visible`. So a client admin never sees staff invites or invites that touch another client. Grants `SELECT, INSERT, UPDATE` to `pns_app`.

Token lookup before any scope: a migrator owned `SECURITY DEFINER` function `app.open_invite(token_hash text) RETURNS TABLE (invite_id uuid, org_id uuid)` (with `search_path` pinned to `pg_catalog, public`) returns the one invite whose hash matches and which is not accepted, revoked or expired, else nothing. `EXECUTE` goes to `pns_app` only. It reveals nothing without the token, and everything after it runs in `withBootstrapScope(org_id)`.

No change to `public.users`: an invite creates the `users` row with `status = 'invited'`, its `user_scopes`, and the `auth.user` row, in one transaction. Accepting sets `status = 'active'`. `users.email` and `auth.user.email` are written together and must match (email change is out of scope). Inviting an email that has an `invited` user in the same org reuses that user (updates role and scopes) and replaces the open invite.

Grants: `pns_app` gets `USAGE` on schema `auth` and `SELECT, INSERT, UPDATE, DELETE` on its tables (signing out and cleanup delete sessions). `pns_relay` gets nothing there. The catalog test (spec 0003 AC-1) gains `invites`, and a new test pins the `auth` schema grants and the `app.open_invite` owner and grants.

**Invite lifecycle**: created, then `sent` (email went out), then `accepted`, `revoked` or expired (`expires_at` passed). A resend revokes the open invite and creates a new one. Every change of state is one guarded `UPDATE ... RETURNING`, with two guards. Accept uses `WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()`, so an expired link can never be used. Revoke, resend and `auth:invite-admin` use `WHERE accepted_at IS NULL AND revoked_at IS NULL` (no expiry check), so an expired invite can still be revoked and its slot in the one open invite per user index freed for the replacement. Zero rows means the invite is no longer valid for that action.

**Invite validation**:

| Role invited | `warehouseIds` | `clientIds` | Who may invite |
|---|---|---|---|
| `admin`, `finance` | none | none | admin |
| `supervisor`, `operator` | at least 1, all in the org | none | admin |
| `client_admin`, `client_viewer` | none | at least 1, all in the org | admin, or a client admin when every id is in their scope |

### Better Auth configuration (the build pins these)

- `emailAndPassword`: enabled, `disableSignUp: true`, `minPasswordLength: 12`, `maxPasswordLength: 128`, Argon2id `hash` and `verify` hooks (as the spike proved), `resetPasswordTokenExpiresIn: 1800`, `revokeSessionsOnPasswordReset: true`, `sendResetPassword` checks the user is `active` with a credential, then calls the mailer; all of it runs after the answer (`advanced.backgroundTasks`), so timing doesn't reveal accounts.
- `plugins: [twoFactor({ issuer: "Pack and Ship" })]` with its defaults (6 digits, 30 second steps, encrypted secret and 10 encrypted backup codes). No trusted device option is ever offered (AC-4).
- `session`: `expiresIn` 7 days, `updateAge` 1 day, `cookieCache` off (so an ended session is refused at once). The staff 12 hour and the 30 day limits are checked by our guard against `session.created_at`, never against `expires_at`, which renewal moves.
- `user.additionalFields.orgId`: `{ type: "string", required: true, input: false }`.
- `disabledPaths`: every route not in the API surface below, including `/sign-up/email`, `/update-user`, `/change-email`, `/delete-user`, `/set-password`, `/list-sessions`, `/revoke-session`, `/revoke-sessions`, `/revoke-other-sessions`, `/verify-email`, `/send-verification-email`, `/two-factor/get-totp-uri`, social and link account routes. A test lists Better Auth's routes and fails on any open route not in the allow list.
- `rateLimit`: enabled, `storage: "database"`, custom rules per IP: `/sign-in/email` 30 per 15 minutes (a warehouse shares one IP at shift start; the per email lockout does the real work), `/two-factor/*` 30 per 15 minutes, `/request-password-reset` 5 per hour. The client IP comes from `X-Forwarded-For` (`advanced.ipAddress.ipAddressHeaders`), trusted for the `TRUST_PROXY` hops Express already uses. Corrected by [spec 0012](../0012-visitor-address-rate-limits.md) (23 Dec 2026): when deployed the client IP comes from `CF-Connecting-IP`, with this as the fallback, and the invite limiter groups IPv6 by /64 like Better Auth does.
- `advanced`: `database.generateId: false` (we pass our UUIDs), `useSecureCookies: true` outside development, the session cookie named exactly `__Host-pns.session_token` through `advanced.cookies.session_token.name` (not a prefix, since Better Auth would add its own `__Secure-`), `trustedOrigins: [WEB_ORIGIN]`, Better Auth's CSRF check left on, telemetry off.
- `hooks.before`: on `/sign-in/email` and `/two-factor/verify-totp` and `/two-factor/verify-backup-code` check the lockout first (for the two factor step, the email comes from the user of the pending two factor verification record); on `/reset-password` and `/change-password` run our password check; on `/two-factor/disable` refuse for required roles; on `/two-factor/enable` for a user already enrolled, require a valid current code. `hooks.after` counts failures with one atomic upsert (`failures + 1`, window restarted when older than 15 minutes, `RETURNING`), and clears the count only when a sign in is complete (password with no two factor, or a successful code step).
- `databaseHooks.session.create.before`: refuse when `users.status` isn't `active`.
- `change-password` is always called with `revokeOtherSessions: true`.

### Request flow

1. The session guard runs on every `/api/v1` route not marked `@Public()`. It reads the session through Better Auth (`getSession` with the request headers). No cookie: `401 UNAUTHENTICATED`. Cookie but no live session, or past the staff 12 hour or 30 day limit: `401 SESSION_EXPIRED` (an over limit session is deleted first).
2. In one short bootstrap transaction (`withBootstrapScope(auth.user.org_id)`) the guard loads the `users` row, checks `org_id` matches and `status` is `active`, runs `resolveScope`, and reads whether two factor is on. A non active user's sessions are deleted in their own statement after that transaction ends, then `401`.
3. Required role without two factor: only `/me` and the two factor routes pass; others get `403 MFA_ENROLLMENT_REQUIRED`.
4. The guard puts `{ userId, orgId, role, scope, mfa }` on the request. Handlers call `db.withScope(req.scope, fn)` around their own database work only, so no connection is held during calls to outside services.
5. Server components in `apps/web` only make `GET` calls to the API, forwarding the cookie; every change is a browser request, so the CSRF guard always sees an `Origin` or `Sec-Fetch-Site` header.

### API surface

Better Auth endpoints left open (under `/api/auth`, Better Auth's own CSRF check): `POST sign-in/email`, `POST sign-out`, `GET get-session`, `POST request-password-reset`, `POST reset-password`, `POST change-password`, `POST two-factor/enable`, `POST two-factor/verify-totp`, `POST two-factor/verify-backup-code`, `POST two-factor/generate-backup-codes`, `POST two-factor/disable` (blocked for required roles). Everything else is in `disabledPaths`.

Our endpoints (under `/api/v1`, Zod validated, CSRF guard, errors `{ code, message, details? }`):

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/me` | GET | none | `id, email, name, role, orgId, clientIds: "all" \| string[], mfa: { required, enabled }` | session (allowed before two factor setup) | 401 |
| `/invites` | GET | `cursor?`, `limit` (max 100) | open and recent invites: `id, email, name, role, clientIds, status, expiresAt, sentAt` | admin, client admin (RLS filtered) | 401, 403 |
| `/invites` | POST | `email`, `name`, `role`, `clientIds?`, `warehouseIds?`; `Idempotency-Key` header | `{ status: "sent" }` (same answer when the email already has an account, or an open invite at a client the inviter can't see) | admin, or client admin within scope | 403 `INVITE_NOT_ALLOWED`, 422 (also `INVITE_NAME_INVALID`), 429 `TOO_MANY_INVITES`, 502 `EMAIL_SEND_FAILED` |
| `/invites/:id/resend` | POST | none | `{ status: "sent", expiresAt }` | as listed | 404, 409 `USER_NOT_ACTIVE` (a recovery link for an account that is not active), 410 `INVITE_INVALID`, 502 |
| `/invites/:id/revoke` | POST | none | `{ revoked: true }` | as listed | 404, 410 |
| `/invites/preview` | POST | `token` | `email, orgName, kind` | public, 10 per 15 min per IP | 410 `INVITE_INVALID` |
| `/invites/accept` | POST | `token`, `password` | sets the session cookie; `{ userId, mfaSetupRequired }` | public, 10 per 15 min per IP | 410 `INVITE_INVALID`, 422 `PASSWORD_REJECTED` |
| `/users` | GET | `cursor?`, `limit` (max 100) | `id, name, email, role, status, mfaEnabled` | admin | 401, 403 |
| `/users/:id/two-factor/reset` | POST | none | `{ reset: true }` | admin | 403, 404, 409 `USER_NOT_ACTIVE` (not accepted yet, or turned off), 502 |

**Invite accept** (one transaction, AC-1): `app.open_invite(hash)` gives the org; check the password (AC-9, including the breach lookup that may wait up to 3 seconds) before opening any transaction, so a slow lookup never holds a database connection; then in `withBootstrapScope(org)`: claim the invite with the guarded `UPDATE`, hash with Better Auth's `ctx.password.hash` (the Argon2id hook), insert or replace the `auth.account` credential row, set `auth.user.email_verified = true` and `users.status = 'active'`; commit. After the commit, create the session with Better Auth's `internalAdapter.createSession` and set the cookie. If that last step fails the user simply signs in; a retry of accept gets `410` and the page links to sign in.

**Invite create and send**: one transaction writes `users` (or reuses the invited one), `user_scopes`, `auth.user` and the invite row with `sent_at` null. Then the email is sent and awaited; on success `sent_at` is set, on failure the answer is `502 EMAIL_SEND_FAILED` and the invite stays for a resend. When the email already has an account (any org), nothing is created, the owner gets a "someone tried to invite you" email, and the answer is the normal `{ status: "sent" }`. An email with an open invite at a client the inviter can't see gets the same answer, but no email: they have no account yet and their first invite still works (22 Dec 2026, Phase 0 audit). Spec [0010](../0010-blocked-invite-admin-notice/index.md) adds to this (owner, 22 Dec 2026): the org's admins see that blocked case as a notice on the Invites page, and the "someone tried to invite you" email goes out after the answer, which comes after a fixed time in both cases, so its speed tells nothing.

**Two factor reset** (AC-13): one transaction deletes the user's `auth.two_factor` row and `auth.account` credential, sets `two_factor_enabled = false`, deletes their sessions, and creates a `recovery` invite (7 days). Then the recovery email is sent. Accepting it sets a new password, and the required roles then go straight to two factor setup.

Web pages (Next.js, plain invoice style per CLAUDE.md; feature 9 restyles them later): `/sign-in`, `/sign-in/code`, `/forgot-password`, `/reset-password`, `/invite`, `/account/security` (set up two factor, backup codes, change password), `/settings/invites` (invite form, list, resend, revoke) and `/settings/users` (list, reset two factor, admin only). Links carry the token in the URL fragment (`/invite#t=…`, `/reset-password#t=…`), so it never reaches server or proxy logs, and these pages send `Referrer-Policy: no-referrer`. Any page behind sign in redirects to `/sign-in`, and a required role without two factor is sent to `/account/security`.

### Value sourcing

| Action | Value | Source |
|---|---|---|
| any `/api/v1` request | user id | Better Auth session (`auth.session.user_id`) |
| any `/api/v1` request | org id | `auth.user.org_id` (set only by our invite code), checked against `users.org_id` |
| any `/api/v1` request | scope | `resolveScope` inside `withBootstrapScope(orgId)` (spec 0003) |
| any `/api/v1` request | sign in time | `auth.session.created_at` |
| MFA required? | flag | derived from current `users.role` in (`admin`, `finance`, `client_admin`); never stored |
| session limit | 12 h or 7 d sliding, 30 d cap | derived from current `users.role` (staff vs client) |
| `/me` | `clientIds` | `"all"` when the scope is all, else the scope's id list |
| invite preview, accept | org id | `app.open_invite(token_hash)` |
| invite preview | org name | `organizations.name` read in the bootstrap scope |
| invite | org id | the inviter's scope |
| invite | client ids, warehouse ids | the input, checked against the validation table and the inviter's scope |
| invite | token | 32 random bytes, base64url, made at send; only its SHA256 is stored |
| invite email | link | `WEB_ORIGIN` + `/invite#t=` + token |
| reset email | link | the token from Better Auth's `sendResetPassword`, as `WEB_ORIGIN/reset-password#t=` + token |
| emails | sender | `EMAIL_FROM`, on the `mail.` subdomain of our domain (Azman, 20 Dec 2026); the root domain is not bought yet |
| lockout, sign in step | email key | HMAC SHA256 of the submitted email |
| lockout, two factor step | email key | the email of the user in the pending two factor verification record |
| rate limit | client IP | `X-Forwarded-For`, trusted for `TRUST_PROXY` hops; when deployed `CF-Connecting-IP` first ([spec 0012](../0012-visitor-address-rate-limits.md)) |
| breach check | hash prefix | first 5 hex characters of the password's SHA1, sent to the Pwned Passwords range API with `Add-Padding: true`; refuse on any count of 1 or more |
| first admin, recovery | email, name, org | command flags; org from `SEED_ORG_SLUG` |

### Key invariants

- Our code never hashes or compares a password itself: every hash goes through Better Auth's configured Argon2id hooks (`ctx.password.hash`), including invite accept.
- No account exists without an invite: `auth.user` rows are created only by the invite service, in the same transaction as the `users` row; `auth.user.org_id` can't be set by any client call.
- A token (invite, recovery or reset) is stored only as a hash and is usable once; claiming it is one guarded update.
- A required role can't reach business routes without two factor set up, and can't turn it off.
- A session is never trusted for a user who isn't `active` or whose org doesn't match.
- Session limits are measured from sign in (`created_at`), never from `expires_at`.
- Tenant scope is built from the session's user only (CLAUDE.md rule 9).

### Security model

- Invite rules (AC-12, validation table) are checked on the server in the invite service, and RLS on `invites` backs them. Feature 7's central policy will take these rules over unchanged.
- Rate limits: per IP (Better Auth rules above) plus per email (our lockout). The lockout lets someone who knows an email lock it for 15 minutes; logs show it, and admins can see it.
- Enumeration: sign in, reset request, locked and invite answers don't reveal whether an email exists.
- Breach check failure (Pwned Passwords unreachable within 3 seconds): fail open, keep the length rule, log a warning to Sentry. The check is never run inside an open database transaction (accept, reset and change password alike).
- Secrets: `BETTER_AUTH_SECRET` signs cookies, keys the lockout HMAC and encrypts the two factor secrets (Better Auth's own encryption, see rationale). Never logged.
- Logs: sign in success and failure, lockouts, two factor enable, disable and reset, invite create, resend, revoke and accept are structured events with user id and org id, never email, IP or tokens. Feature 8 moves them into `audit_log`.
- PII: staff and client user emails are plain in `users.email` (as spec 0002 left them). Session IP and user agent are kept for security review and removed with the session (daily cleanup deletes expired sessions, verifications and lockout rows older than a day).

### Configuration required

- `BETTER_AUTH_SECRET`: at least 32 random bytes.
- `BETTER_AUTH_URL`: the public origin the auth routes run under (same as `WEB_ORIGIN` behind the proxy).
- `ARGON2_MEMORY_KIB`, `ARGON2_ITERATIONS`, `ARGON2_PARALLELISM`: hashing cost (spec 0001; defaults 19456, 2, 1).
- `RESEND_API_KEY`: sending emails (staging and production).
- `EMAIL_FROM`: sender address on the `mail.` subdomain (decided by Azman, 20 Dec 2026), for example `Pack and Ship <no-reply@mail.<domain>>`. The root domain is not chosen yet, so this stays a config value and is never hard coded; the subdomain must be verified in Resend before `resend` is used.
- `MAIL_TRANSPORT`: `resend`, `log` (prints the link, token included, to the console; the one allowed exception to "never log tokens", acceptable only while no real customer data exists), or `memory` (tests). Default is `log` until the domain exists, including staging; `pnpm auth:invite-admin` also prints the link. Boot refuses `log` when `REAL_CUSTOMER_DATA=true` (set on production once the first client is live), and refuses `resend` when `EMAIL_FROM` is unset.
- Prerequisite: a Resend account with the sending domain verified (SPF and DKIM records) before staging sends real email.

### Critical test scenarios

- Invite to sign in: admin invites an operator, the link sets a password, the operator signs in, signs out, and the old cookie gets 401. Verifies **AC-1**, **AC-3**.
- Invite link reuse, expiry (clock moved 7 days), revoke, resend and two parallel accepts: only one accept wins, the rest are invalid and change nothing. Verifies **AC-1**, **AC-12**.
- Every Better Auth route outside the allow list, sign up included, returns 404. Verifies **AC-2**.
- Finance user without two factor: only `/me`, setup and sign out work; after setup the next sign in asks for the code; a backup code works once; enabling again without a code can't swap the secret. Verifies **AC-4**, **AC-5**.
- Operator signs in with a password only; turns two factor on and is then asked for a code. Verifies **AC-6**.
- Staff session refused 12 hours after sign in even after renewals; client session renews and is refused at 30 days; a role change from client to staff applies at the next request; no cookie vs ended session give the two codes. Verifies **AC-7**.
- Five wrong passwords lock the email; the right password and code then get 429; an unknown email gets the same answers; wrong codes at the two factor step count; a right password alone doesn't clear the count; the lock lifts 15 minutes after the fifth failure. Verifies **AC-8**.
- `password1234`, an 11 character and a 129 character password are refused at invite accept, reset and change (breach API stubbed); a stub timeout fails open. Verifies **AC-9**.
- Reset for a known, an unknown, an invited and a disabled email give the same answer, and only the active one gets an email; the reset ends all sessions; a password change ends the others; the token works once and not after 30 minutes. Verifies **AC-10**.
- The request scope matches `resolveScope`; a disabled user's session gets 401 and is gone; an `auth.user.org_id` edited to another org gets 401. Verifies **AC-11**.
- Client admin invites into their own clients (ok), with one foreign client, as `admin` role, or as `operator` (403); can't see staff invites; an existing email gets the normal answer and a notice email. Verifies **AC-12**.
- Admin resets a client admin's two factor: sessions end, the old password fails, the recovery link sets a new one and leads to setup; the client admin can't disable their own; `auth:recover` works from the terminal. Verifies **AC-13**.
- Cross origin POST and POST with neither header get 403; the cookie's exact name and attributes are checked. Verifies **AC-14**.
- `auth:invite-admin` twice reissues the link; after the admin accepts, it refuses; it reissues an expired invite; boot refuses the log transport when `REAL_CUSTOMER_DATA=true`; a revoke or resend works on an expired invite. Verifies **AC-15**.

## Build plan

Tracer Bullet: first one thin path through every layer (invite a user, accept, sign in, a guarded `/me` with the right scope), then thicken with two factor, limits, reset and the rules.

1. Migration `0002_authentication.sql`: schema `auth` with the Better Auth tables, `auth.sign_in_lockouts`, `public.invites` with RLS, `app.clients_visible`, `app.open_invite`, and grants; catalog and grant tests updated. Satisfies **AC-1**, **AC-11**, **AC-12**.
2. `apps/api` auth module: Better Auth instance (config above, Argon2id hooks from the spike, Drizzle adapter on the `pns_app` pool), mounted at `/api/auth`, `disabledPaths` with the route allow list test, cookie name, env schema additions. Satisfies **AC-2**, **AC-3**, **AC-14**.
3. Mailer port in `packages/integrations/email` with `resend`, `log` and `memory` transports. Satisfies **AC-1**, **AC-10**.
4. Invite service and endpoints (create, list, preview, accept, resend, revoke) with the validation table, and `pnpm auth:invite-admin`. Satisfies **AC-1**, **AC-12**, **AC-15**.
5. Session guard, request flow and `GET /me`: limits from `created_at`, status and org checks, `resolveScope`, `@Public()`, CSRF guard. Satisfies **AC-3**, **AC-7**, **AC-11**, **AC-14**.
6. Web pages: sign in, invite accept, sign out, redirect when signed out. This closes the end to end thread. Satisfies **AC-1**, **AC-3**.
7. Two factor: plugin, setup page with QR and backup codes, the code step at sign in, the `MFA_ENROLLMENT_REQUIRED` gate, the disable and enable blocks, `GET /users`, the admin reset with recovery invites, and `pnpm auth:recover`. Satisfies **AC-4**, **AC-5**, **AC-6**, **AC-13**.
8. Limits and password rules: Better Auth rate limit rules and IP header, the email lockout hooks, the password check used at invite accept, reset and change. Satisfies **AC-8**, **AC-9**.
9. Forgot and reset password pages and flow, and the invites settings page. Satisfies **AC-10**, **AC-12**.
10. Daily cleanup job (expired sessions, verifications, old lockout rows) on the existing queue; Playwright e2e for invite to sign in and two factor sign in. Satisfies **AC-3**, **AC-4**, **AC-7**.

## Consequences

**Positive**:
- No password or token code of our own beyond invites; the hard parts are Better Auth's, which the spike proved works with Argon2id.
- Sessions sit in our Postgres next to roles and scopes, so a disabled user or a role change takes effect on the next request.
- The guard is the one place a session becomes a tenant scope, so every later endpoint gets isolation for free.

**Negative / tradeoffs**:
- Better Auth moves fast and had 12 advisories in Nov 2026: pinning plus prompt patching is an ongoing duty (Dependabot watches it), and the route allow list test catches new routes an upgrade opens.
- Invite accept writes Better Auth's tables directly and uses `ctx.password.hash` and `internalAdapter.createSession`, which are less stable than its public endpoints; tests pin that path so an upgrade that breaks it fails CI.
- The email lockout lets someone who knows a staff email lock that person out for 15 minutes at a time.
- Two factor secrets are encrypted with `BETTER_AUTH_SECRET`, not our keyring, so rotating that secret means everyone sets up two factor again.
- Signing in once per shift with a code adds a few seconds for admins and finance.
- `app.open_invite` is a second, narrow way around RLS (after the relay); it is the only `SECURITY DEFINER` function and must stay that small.

**Neutral**:
- The web app gains its first real pages; feature 9 restyles them.
- Email sending starts here with a direct mailer call; feature 8 can move it onto the outbox.

## Follow-up

- [x] Owner answers (Azman, 21 Dec 2026): two factor for admin, finance and client admin; invite by email only; email reset link; staff 12 hours, clients 7 days; code on every sign in, no trusted devices; 12 character minimum plus breach check; email and password only; admins invite anyone, client admins only into their own clients.
- [x] Cross check by another model (21 Dec 2026): 14 gaps found; Azman chose to apply all recommended fixes (invite token lookup, lockout counting, enumeration, two factor recovery, shared warehouse IPs, the 30 day cap, endpoint allow list, accept atomicity, cookie name, request transactions, email failures, re-invites, invite list, reset edge cases).
- [ ] Azman: buy the root domain, then verify `mail.<domain>` in Resend (SPF and DKIM) and switch `MAIL_TRANSPORT` to `resend`. Until then emails are log only.
- [ ] Feature 7: move the invite rules and the admin only checks into the central policy, and add client admin user lists.
- [ ] Feature 8: write the auth events listed above into `audit_log`, and consider sending email through the outbox.
- [ ] Feature 3: add `BETTER_AUTH_SECRET`, `RESEND_API_KEY`, `EMAIL_FROM` to the Render env group and the secret rotation runbook.
- [ ] Spec 0001 said our keyring would cover the two factor secrets; this spec uses Better Auth's own encryption instead (see rationale). Revisit if Better Auth adds secret rotation.
- [x] Build check: Better Auth accepts a code again within its window, so each tried code is remembered for two minutes (a keyed hash per user and code) and refused (22 Dec 2026).
- [x] Security audit (22 Dec 2026, `docs/reviews/2026-12-22-security-app.md`), added to this spec: a request to trust a device is dropped and a trust cookie ignored (AC-4); reset tokens are stored hashed; `/api/auth` bodies are capped at 20 KB (413); a completed reset ends the user's other reset links and an open recovery link; a link gives no session to a user with two factor on; an admin's two factor reset also ends reset links mailed before it (migration `0008_account_guards`); one client, or the staff, can send an address at most 5 invite mails an hour, a client admin sends at most 30 an hour, and at most 50 working links are open for their clients; an invite's name must be a plain name of at most 60 characters. A two factor code can be tried once: a repeat answers 409 `CODE_ALREADY_TRIED` and is not counted as a wrong one.

## Rationale

Reasoning and options: see [rationale.md](rationale.md).
