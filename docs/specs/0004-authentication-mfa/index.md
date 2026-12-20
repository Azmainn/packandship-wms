# 0004. Authentication and two factor sign in

**Date**: 2026-12-21
**Status**: Proposed

## Summary

This spec decides how people get into the app. Accounts come only from an email invite. People sign in with email and a password (Argon2id hashed by Better Auth, the auth library chosen in spec 0001), and admin, finance and client admin users also enter an authenticator app code on every sign in. Staff sessions last 12 hours and client sessions 7 days. Repeated failures lock the email for 15 minutes, and leaked or short passwords are refused. When building, Better Auth handles credentials, sessions and the two factor codes, and our code adds invites, the role rules and a guard that turns each session into the tenant scope from spec 0003.

## Requirements

**User stories**:
- As an admin, I want to invite staff and client users by email, so that nobody can sign up on their own and nobody ever knows another person's password.
- As a client admin, I want to invite teammates into my own client, so that I don't wait on the warehouse team.
- As anyone with money, margin or user powers (admin, finance, client admin), I want a second factor on every sign in, so that a stolen password alone can't move money.
- As a warehouse operator on a shared scanner, I want my session to end after a shift, so that the next person doesn't act as me.
- As Ayaz (reviewer of security), I want brute force attempts throttled and leaked passwords refused, so that the common takeovers fail.

**Acceptance criteria**:
- **AC-1**: An invited user opens the invite link, sets a password, and is signed in. The link works once and expires 7 days after it is sent. A used, revoked or expired link shows "This invite is no longer valid" and changes nothing.
- **AC-2**: There is no public sign up. `POST /api/auth/sign-up/email` returns an error, and the web app has no sign up page.
- **AC-3**: A user signs in with email and password and signs out. After sign out the old session cookie gets `401` on every `/api/v1` route.
- **AC-4**: A user whose role is `admin`, `finance` or `client_admin` and who has two factor on must enter a 6 digit authenticator code (or one backup code) after the password on every sign in. No device is ever trusted to skip it.
- **AC-5**: A user with one of those roles who has not set up two factor yet gets a session that can only reach the two factor setup steps, `GET /api/v1/me` and sign out. Every other `/api/v1` route returns `403 { code: "MFA_ENROLLMENT_REQUIRED" }`. Setting up two factor shows a QR code, needs one valid code to finish, and shows 10 backup codes once.
- **AC-6**: Users with the other roles (`supervisor`, `operator`, `client_viewer`) may sign in with a password alone. They may turn two factor on for themselves, and then AC-4 applies to them.
- **AC-7**: Staff sessions (`admin`, `finance`, `supervisor`, `operator`) end 12 hours after sign in, whatever the activity. Client sessions (`client_admin`, `client_viewer`) last 7 days and renew while used. An expired session gets `401 { code: "SESSION_EXPIRED" }`.
- **AC-8**: Five failed sign ins (wrong password or wrong code) for one email within 15 minutes lock that email for 15 minutes. The answer for a locked email is the same as for an unknown email (`429 { code: "TOO_MANY_ATTEMPTS" }` once locked, the generic invalid credentials error before), so it never reveals whether an account exists. Per IP limits apply on top (see the security model).
- **AC-9**: Setting, resetting or changing a password refuses anything shorter than 12 characters, or anything found in the Have I Been Pwned breach list. Only the first 5 characters of the password's SHA1 hash leave our servers.
- **AC-10**: "Forgot password" emails a one time reset link that expires in 30 minutes. The answer is the same whether or not the email has an account. A successful reset ends all of that user's sessions.
- **AC-11**: Every `/api/v1` request with a valid session runs inside `withScope` with the scope from `resolveScope` (spec 0003). The org id comes from the session's user, never from the request. A user whose `users.status` is not `active` gets `401` and has their sessions ended.
- **AC-12**: Admins can invite any role into their org. Client admins can invite only `client_admin` or `client_viewer` users, and only into clients in their own scope. Any other invite gets `403 { code: "INVITE_NOT_ALLOWED" }`. An admin can revoke or resend an invite (a resend makes the old link stop working).
- **AC-13**: An admin can reset another user's two factor (for a lost phone). That ends the user's sessions, and if the role requires two factor, they must set it up again at their next sign in (AC-5). Users with a required role cannot turn two factor off themselves.
- **AC-14**: Every `POST`, `PUT`, `PATCH` and `DELETE` under `/api/v1` passes the Origin and Fetch Metadata check from spec 0001, or gets `403 { code: "CSRF_ORIGIN_REJECTED" }`. Session cookies are `__Host-` prefixed, `Secure`, `HttpOnly` and `SameSite=Lax`.
- **AC-15**: The first admin of an org can be created without the app: `pnpm auth:invite-admin` (run as the migrator) creates the user and prints a one time invite link to the terminal once. Nothing else ever prints a link or token outside development.

## Decision

**Chosen option**: Option 1: Better Auth for credentials, sessions and TOTP, with our own invite table, role rules and session guard (see [rationale.md](rationale.md)).

Better Auth (pinned `1.7.31`, the latest release on 18 Dec 2026, above the 1.7.16 security floor in spec 0001) runs inside the API under `/api/auth` with its tables in a separate Postgres schema `auth`. Our code owns who may be invited, which roles need two factor, how long a session lives per role, the email lockout, and turning a session into a tenant scope.

**Implementation skills**: `better-auth-best-practices` · `better-auth-security-best-practices` · `two-factor-authentication-best-practices` · `email-and-password-best-practices` · `create-auth` (`better-auth/skills`, `.agents/skills/`) · `nestjs-auth` (`nestjs/agent-skills`, for guard patterns only; sign in is Better Auth, per spec 0001)

## Feature design

### Data model

Better Auth's tables live in schema `auth`, created by our own Drizzle migration (`0002_authentication.sql`, drafted from the Better Auth CLI's Drizzle output and reviewed). They sit outside tenant RLS, as spec 0003 planned: they are reached only through the auth path.

| Table | Key fields | Notes |
|---|---|---|
| `auth.user` | `id uuid` PK (= our `public.users.id`), `email citext` unique, `name`, `email_verified bool`, `two_factor_enabled bool`, `org_id uuid` (Better Auth extra field), timestamps | Created only by our invite code, never by sign up. `org_id` lets the guard find the org before any scope exists. |
| `auth.session` | `id`, `token` unique, `user_id` FK, `expires_at`, `ip_address`, `user_agent`, timestamps | Better Auth's database sessions. |
| `auth.account` | `id`, `user_id` FK, `provider_id` (`credential`), `account_id`, `password` (Argon2id hash) | One credential row per user. |
| `auth.verification` | `id`, `identifier`, `value`, `expires_at` | Reset tokens and the 2FA sign in step. |
| `auth.two_factor` | `id`, `user_id` FK, `secret` (encrypted), `backup_codes` (encrypted) | From the `twoFactor` plugin. |
| `auth.rate_limit` | `key`, `count`, `last_request` | Better Auth's per IP limits, database storage. |
| `auth.sign_in_lockouts` (ours) | `email_key text` PK (HMAC SHA256 of the lowercased email with `BETTER_AUTH_SECRET`), `failures int`, `window_started_at`, `locked_until` | AC-8. Keyed by the submitted email, whether or not an account exists. No plain email stored. |
| `public.invites` (ours, RLS) | `id uuid` PK, `org_id`, `client_id` (null for staff), `user_id` FK to `users`, `invited_by` FK to `users`, `token_hash text` unique (SHA256), `expires_at`, `sent_at`, `accepted_at`, `revoked_at`, timestamps | At most one open invite per user (partial unique on `user_id` where `accepted_at` and `revoked_at` are null). Policy: `org_id = app.org_id() AND (client_id IS NULL OR app.client_visible(client_id))`. Grants `SELECT, INSERT, UPDATE` to `pns_app`. |

No change to `public.users`: an invite creates the `users` row with `status = 'invited'` plus its `user_scopes`, and accepting it sets `status = 'active'`. `users.email` and `auth.user.email` are written together and must match (email change is out of scope).

Grants: `pns_app` gets `USAGE` on schema `auth` and `SELECT, INSERT, UPDATE, DELETE` on its tables (signing out and cleanup delete sessions). `pns_relay` gets nothing there. The catalog test (spec 0003 AC-1) gains `invites`, and a new test pins the `auth` schema grants.

**Invite lifecycle**: `sent` (open) goes to `accepted`, `revoked` or expired (`expires_at` passed). A resend revokes the open invite and creates a new one.

### Better Auth configuration (the build pins these)

- `emailAndPassword`: enabled, `disableSignUp: true`, `minPasswordLength: 12`, `maxPasswordLength: 128`, Argon2id `hash` and `verify` hooks (as the spike proved), `resetPasswordTokenExpiresIn: 1800`, `revokeSessionsOnPasswordReset: true`, `sendResetPassword` calls the mailer without awaiting it (so timing doesn't reveal accounts).
- `plugins: [twoFactor({ issuer: "Pack and Ship" })]` with default encrypted backup codes (10). No trusted device option is ever offered (AC-4).
- `session`: `expiresIn` 7 days, `updateAge` 1 day. The staff 12 hour limit is enforced by our guard on `session.created_at` and by a `session.create` hook that sets `expires_at` to 12 hours for staff roles (AC-7).
- `rateLimit`: enabled, `storage: "database"`, custom rules: `/sign-in/email` 10 per 15 minutes per IP, `/two-factor/*` 10 per 15 minutes per IP, `/request-password-reset` 3 per hour per IP.
- `advanced`: `database.generateId: false` (we pass our UUIDs), `useSecureCookies: true` outside development, cookie prefix `__Host-pns`, `trustedOrigins: [WEB_ORIGIN]`, Better Auth's CSRF check left on, telemetry off.
- `hooks.before`: on `/sign-in/email` and `/two-factor/verify-*` check the lockout table first; on `/reset-password` and `/change-password` run our breach check; on `/two-factor/disable` refuse for required roles. `hooks.after` counts failures and clears the counter on success.
- `databaseHooks.session.create.before`: refuse when `users.status` isn't `active`.

### API surface

Better Auth endpoints the web app uses (under `/api/auth`, Better Auth's own CSRF check): `POST sign-in/email`, `POST sign-out`, `GET get-session`, `POST request-password-reset`, `POST reset-password`, `POST change-password`, `POST two-factor/enable`, `POST two-factor/verify-totp`, `POST two-factor/verify-backup-code`, `POST two-factor/generate-backup-codes`. `sign-up/email` is off.

Our endpoints (under `/api/v1`, Zod validated, CSRF guard):

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/me` | GET | none | `id, email, name, role, orgId, clientIds, mfa: { required, enabled }` | session (allowed before MFA setup) | 401 |
| `/invites` | POST | `email`, `name`, `role`, `clientIds?` (client roles), `warehouseIds?` (supervisor, operator); idempotency key header | `inviteId, expiresAt` | admin, or client admin within scope | 403 `INVITE_NOT_ALLOWED`, 409 `EMAIL_IN_USE`, 422 |
| `/invites/:id/resend` | POST | none | `inviteId, expiresAt` | as above | 404, 409 `INVITE_ALREADY_ACCEPTED` |
| `/invites/:id/revoke` | POST | none | `{ revoked: true }` | as above | 404, 409 |
| `/invites/preview` | POST | `token` | `email, orgName` | public, rate limited | 410 `INVITE_INVALID` |
| `/invites/accept` | POST | `token`, `password` | sets the session cookie; `{ userId }` | public, rate limited | 410 `INVITE_INVALID`, 422 `PASSWORD_REJECTED` |
| `/users/:id/two-factor/reset` | POST | none | `{ reset: true }` | admin | 403, 404 |

Web pages (Next.js, plain invoice style per CLAUDE.md, feature 9 restyles them later): `/sign-in`, `/sign-in/code`, `/forgot-password`, `/reset-password`, `/invite/[token]`, `/account/security` (set up two factor, backup codes, change password). Any page behind sign in redirects to `/sign-in`, and a required role without two factor is sent to `/account/security`.

### Value sourcing

| Action | Value | Source |
|---|---|---|
| any `/api/v1` request | user id | Better Auth session (`auth.session.user_id`) |
| any `/api/v1` request | org id | `auth.user.org_id`, written at invite from the inviter's scope |
| any `/api/v1` request | scope | `resolveScope` inside `withBootstrapScope(orgId)` (spec 0003) |
| MFA required? | flag | derived from `users.role` in (`admin`, `finance`, `client_admin`); never stored |
| session length | 12 h or 7 d | derived from `users.role` (staff vs client) |
| invite | org id, client ids | org from the inviter's scope; client ids from the input, each checked visible in the inviter's scope; warehouse ids likewise |
| invite | token | 32 random bytes, base64url, generated at send; only its SHA256 is stored |
| invite email | link | `WEB_ORIGIN` + `/invite/` + token |
| invite email, reset email | sender | `EMAIL_FROM` (domain still to be confirmed by Azman) |
| reset email | link | Better Auth's `url`, rewritten to `WEB_ORIGIN/reset-password?token=` |
| lockout key | email key | HMAC SHA256 of the lowercased, trimmed email with `BETTER_AUTH_SECRET` |
| breach check | hash prefix | first 5 hex characters of the SHA1 of the password, sent to `https://api.pwnedpasswords.com/range/` with `Add-Padding: true` |
| first admin | email, name | `pnpm auth:invite-admin --email --name`, org from `SEED_ORG_SLUG` |

### Key invariants

- Our code never hashes or compares a password itself: every hash goes through Better Auth's configured Argon2id hooks (`ctx.password.hash`), including invite acceptance.
- No account exists without an invite: `auth.user` rows are created only by the invite service, in the same transaction as the `users` row.
- A token (invite or reset) is stored only as a hash and is usable once.
- A required role can't reach business routes without two factor set up, and can't turn it off.
- A session is never trusted for a user who isn't `active`.
- Tenant scope is built from the session's user only (CLAUDE.md rule 9).

### Security model

- Invite rules (AC-12) are checked on the server in the invite service. Feature 7's central policy will take these rules over unchanged.
- Rate limits: per IP (Better Auth rules above) plus per email (our lockout). Invite preview and accept are limited to 10 per 15 minutes per IP.
- Enumeration: sign in, reset request and locked answers don't reveal whether an email exists.
- Breach check failure (Have I Been Pwned unreachable for 3 seconds): fail open, keep the length rule, log a warning to Sentry. Availability wins for resets; the length rule still holds.
- Secrets: `BETTER_AUTH_SECRET` signs cookies and encrypts the two factor secrets (Better Auth's own AES encryption, see rationale). Never logged.
- Logs: sign in success and failure, lockouts, MFA enable, disable and reset, invite create, resend, revoke and accept are logged as structured events with user id and org id, never email or IP in plain text. Feature 8 moves them into `audit_log`.
- PII: staff and client user emails are plain in `users.email` (as spec 0002 left them). Session IP and user agent are kept for security review and removed with the session (daily cleanup deletes expired sessions, verifications and old lockout rows).

### Configuration required

- `BETTER_AUTH_SECRET`: at least 32 random bytes. Signs sessions and encrypts the two factor secrets.
- `BETTER_AUTH_URL`: the public origin the auth routes run under (same as `WEB_ORIGIN` behind the proxy).
- `ARGON2_MEMORY_KIB`, `ARGON2_ITERATIONS`, `ARGON2_PARALLELISM`: hashing cost (spec 0001; defaults 19456, 2, 1).
- `RESEND_API_KEY`: sending invite and reset emails (staging and production).
- `EMAIL_FROM`: sender address, for example `Pack and Ship <no-reply@mail.yourdomain.com>`. The domain must be verified in Resend.
- `MAIL_TRANSPORT`: `resend` (default outside development), `log` (development: prints the link to the console, refused when `NODE_ENV=production`), or `memory` (tests).
- Prerequisite: a Resend account with the sending domain verified (SPF and DKIM DNS records) before staging sends real email.

### Critical test scenarios

- Invite to sign in: admin invites an operator, the link sets a password, the operator signs in, signs out, and the old cookie gets 401. Verifies **AC-1**, **AC-3**.
- Invite link reuse, expiry (clock moved 7 days), revoke and resend all show invalid and change nothing. Verifies **AC-1**, **AC-12**.
- Sign up endpoint is refused. Verifies **AC-2**.
- Finance user without two factor: only `/me`, setup and sign out work, everything else 403 `MFA_ENROLLMENT_REQUIRED`; after setup the next sign in asks for the code; a backup code works once. Verifies **AC-4**, **AC-5**.
- Operator signs in with a password only; turns two factor on and is then asked for a code. Verifies **AC-6**.
- Staff session refused 12 hours after sign in (clock moved); client session renews and lasts. Verifies **AC-7**.
- Five wrong passwords lock the email; a sixth try with the right password gets 429; an unknown email gets the same answers; the lock lifts after 15 minutes. Verifies **AC-8**.
- Password `password1234` and an 11 character password are refused at invite accept, reset and change (breach API stubbed); stub timeout fails open. Verifies **AC-9**.
- Reset for a known and an unknown email give the same answer; the reset ends all sessions; the token works once and not after 30 minutes. Verifies **AC-10**.
- A request's scope matches `resolveScope`; a disabled user's session gets 401. Verifies **AC-11**.
- Client admin invites into their own client (ok), into another client, as `admin` role, or as `operator` (403). Verifies **AC-12**.
- Admin resets a client admin's two factor: sessions end, setup required again; the client admin can't disable their own. Verifies **AC-13**.
- Cross origin POST and POST with neither header get 403 `CSRF_ORIGIN_REJECTED`; cookie attributes checked. Verifies **AC-14**.
- `auth:invite-admin` twice: second run says an admin invite is already open; output has the link once; in production mode the log transport is refused. Verifies **AC-15**.

## Build plan

Tracer Bullet: first one thin path through every layer (invite a user, accept, sign in, a guarded `/me` with the right scope), then thicken with two factor, limits, reset and the rules.

1. Migration `0002_authentication.sql`: schema `auth` with the Better Auth tables (from the CLI's Drizzle output, `pgSchema("auth")`), `auth.sign_in_lockouts`, `public.invites` with RLS, policy and grants; catalog test updated. Satisfies **AC-1**, **AC-11**.
2. `apps/api` auth module: Better Auth instance (config above, Argon2id hooks from the spike, Drizzle adapter on the `pns_app` pool), mounted at `/api/auth`; env schema additions. Satisfies **AC-2**, **AC-3**, **AC-14**.
3. Mailer port in `packages/integrations/email` with `resend`, `log` and `memory` transports. Satisfies **AC-1**, **AC-10**.
4. Invite service and endpoints (create, preview, accept, resend, revoke) with the role rules, and `pnpm auth:invite-admin`. Satisfies **AC-1**, **AC-12**, **AC-15**.
5. Session guard and `GET /me`: session to user, status check, staff 12 hour cut off, `resolveScope`, request scoped `withScope`; `@Public()` for the open routes; CSRF guard. Satisfies **AC-3**, **AC-7**, **AC-11**, **AC-14**.
6. Web pages: sign in, invite accept, sign out, and the redirect when signed out. This closes the end to end thread. Satisfies **AC-1**, **AC-3**.
7. Two factor: plugin, setup page with QR and backup codes, the code step at sign in, the `MFA_ENROLLMENT_REQUIRED` gate, the disable block, and the admin reset endpoint. Satisfies **AC-4**, **AC-5**, **AC-6**, **AC-13**.
8. Limits and password rules: Better Auth rate limit rules, the email lockout hooks, the breach check helper used at invite accept, reset and change. Satisfies **AC-8**, **AC-9**.
9. Forgot and reset password pages and flow. Satisfies **AC-10**.
10. Daily cleanup job (expired sessions, verifications, lockout rows) on the existing queue; e2e tests for the main flows (Playwright: invite to sign in, two factor sign in). Satisfies **AC-3**, **AC-4**, **AC-7**.

## Consequences

**Positive**:
- No password or token code of our own beyond invites; the hard parts are Better Auth's, which the spike proved works with Argon2id.
- Sessions sit in our Postgres next to roles and scopes, so a disabled user is cut off on the next request.
- The guard is the one place a session becomes a tenant scope, so every later endpoint gets isolation for free.

**Negative / tradeoffs**:
- Better Auth moves fast and had 12 advisories in Nov 2026: pinning plus prompt patching is an ongoing duty (Dependabot watches it).
- Invite acceptance uses Better Auth's server side context (`ctx.password.hash`, `internalAdapter`), which is less stable than its public endpoints; a test pins that path so an upgrade that breaks it fails CI.
- The email lockout lets someone who knows a staff email lock that person out for 15 minutes at a time. Per IP limits slow this, and admins can see it in the logs.
- Two factor secrets are encrypted with `BETTER_AUTH_SECRET`, not our keyring, so rotating that secret means everyone sets up two factor again.
- Signing in once per shift with a code adds a few seconds for admins and finance.

**Neutral**:
- The web app gains its first real pages; feature 9 restyles them.
- Email sending starts here with a direct mailer call; feature 8 can move it onto the outbox.

## Follow-up

- [x] Owner answers (Azman, 21 Dec 2026): two factor for admin, finance and client admin; invite by email only; email reset link; staff 12 hours, clients 7 days; code on every sign in, no trusted devices; 12 character minimum plus breach check; email and password only; admins invite anyone, client admins only into their own clients.
- [ ] Azman: confirm the sending domain for `EMAIL_FROM` and set up Resend with it before staging (feature 3).
- [ ] Feature 7: move the invite rules and `admin`-only checks into the central policy.
- [ ] Feature 8: write the auth events listed above into `audit_log`, and consider sending email through the outbox.
- [ ] Feature 3: add `BETTER_AUTH_SECRET`, `RESEND_API_KEY`, `EMAIL_FROM` to the Render env group and the secret rotation runbook.
- [ ] Spec 0001 said our keyring would cover the two factor secrets; this spec uses Better Auth's own encryption instead (see rationale). Revisit if Better Auth adds secret rotation.

## Rationale

Reasoning and options: see [rationale.md](rationale.md).
