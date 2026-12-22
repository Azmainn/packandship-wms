# Security audit of the application, 2026-12-22

**Reviewed by**: Fable 5.2, fresh context, no build conversation. Read only: no code, branch or commit was changed.
**Scope**: the whole application at `73bc364` (branch `claude/amazing-johnson-9i79af`): sign in, sessions, two factor, password reset, invites, roles and policy, row level security and database logins, encryption of personal data, audit log, outbox and jobs, every API endpoint, the web app. CI, dependencies, Docker, deploy scripts and config belong to another reviewer and are left out.
**Verdict**: Blocked. 1 blocker, 2 majors, 7 minors, 4 nits.

## Summary

The tenancy and role foundation held under attack: no route, role or database login reached another client's or another org's data, and no lower role reached an admin action. The sign in layer did not hold everywhere. Better Auth's "trust this device" feature is still reachable through the API, so one code lets a browser skip two factor for 30 days, renewed at every sign in, which spec 0004 AC-4 and the owner's decision forbid. Password reset tokens are stored in clear although spec 0004 says hashed, and the auth routes accept request bodies of any size with no sign in, which can end the API process. The rest are smaller gaps and second layers that are missing.

## Method

Trail of Bits skills, used as methods only (nothing installed, no extra agents, nothing sent out): audit-context-building (read every backend file in scope and the web app's data paths before judging), sharp-edges (defaults, config and library options), variant-analysis (for each root cause, where else it occurs), spec-to-code-compliance (specs 0003, 0004, 0005, 0006, 0009), and fp-check on every candidate before it was written down.

Attack scripts are in `/tmp/claude-0/s/561566714179/scratchpad/sec-app/` (`a1` to `a8`, `b1`, `c1`, with their `.log` results). They boot the real API through `apps/api/src/testing/harness.ts` on throwaway databases, which were dropped. Better Auth turns its origin checks off under `NODE_ENV=test`, so those were run again outside test mode (`b1`, `devharness.ts`).

"Ran" below means the attack was executed and the result is in a log. "Read" means it rests on the code only.

Already known and not repeated: `docs/reviews/2026-12-22-phase-0-audit.md` and its folder, `docs/handoff.md` open items, the limit recorded in ADR 0005. Where one of those turned out worse than recorded it says so.

## Blocker

### S-1 A device can be trusted to skip two factor for 30 days, renewed for ever

**Where**: `apps/api/src/auth/auth.ts:330` (the two factor plugin with its defaults), `:361-378` (the before hook passes the body through), `apps/api/src/bootstrap.ts:44`. Spec 0004 AC-4: "No device is ever trusted to skip it"; build pin line 82: "No trusted device option is ever offered".

**Attack** (ran, `a3.log`, `a5.log`):
1. Sign in as an admin with the password. The API asks for the code.
2. Send the code to `POST /api/auth/two-factor/verify-totp` with one extra field: `{"code":"123456","trustDevice":true}`. The web form never sends it; any HTTP client can.
3. The answer sets `pns.trust_device` (HttpOnly, 30 days).
4. From then on, password plus that cookie signs in with no code: `sign in again with ONLY the trust cookie + password: 200 ... /me 200`.

What the cookie survived in the run: sign out, the victim changing the password, a mailed password reset, and the 12 hour staff session limit. Each sign in renews it for another 30 days (`29 days later: session=true codeAsked=false renewedAgain=true`). It did not work for another user. The backup code route takes the same field (read).

**Why it matters**: two factor on admin, finance and client admin becomes one factor for whoever holds that cookie. Someone with the password and a single code (a phishing page that relays it, or a code read over a shoulder, see S-4) keeps access after the user changes the password, as long as they learn the new one. Any user with a required role can also switch the rule off for themselves on a shared station.

**Fix**: in the before hook for the two code routes, force `trustDevice: false` in the body (the same way `revokeOtherSessions` is forced at `auth.ts:408`). Drop any `pns.trust_device` cookie from the request before Better Auth reads it. Delete the `trust-device-*` rows in `auth.verification`. Add a test: `trustDevice: true` sets no trust cookie, and a trust cookie never skips the code.
**Size**: small.

## Major

### S-2 Password reset tokens are stored in clear

**Where**: `apps/api/src/auth/auth.ts:250-262` (no `verification` option), spec 0004 key invariants line 155: "A token (invite, recovery or reset) is stored only as a hash".

**Attack** (ran, `a3.log`): after `POST /api/auth/request-password-reset`, `auth.verification.identifier` holds `reset-password:<the token from the link>`. Invite and recovery tokens are hashed; reset tokens are not.
1. Anyone who can read the auth tables (the `pns_auth` login, a database console, a read replica, a dump taken in the last 30 minutes) asks for a reset for any active user. That route is public.
2. They read the token from `auth.verification` and call `POST /api/auth/reset-password`.
3. For supervisor, operator and client viewer (no two factor) that is the whole account. For the other roles it is the password.

**Why it matters**: password hashes, session tokens (useless without the cookie signing secret) and two factor secrets (encrypted) all resist a read of these tables. The reset token is the one value there that works as it is. The spec says it must not be.

**Fix**: Better Auth 1.7.31 has `verification: { storeIdentifier: "hashed" }` (`dist/db/verification-token-storage.mjs`). Turn it on, check that the hooks that call `findVerificationValue` still find their rows, and add a test that no stored identifier contains a mailed token.
**Size**: small.

### S-3 The auth routes take request bodies of any size, with no sign in

**Where**: `apps/api/src/bootstrap.ts:25-44`. Better Auth's handler is mounted before the JSON parser, so the 1 MB cap at `:47` does not cover it, and `toNodeHandler` is given no limit.

**Attack** (ran, `a6.log`):
1. Send four `POST /api/auth/sign-out` requests at once, each with a 64 MB JSON body. No cookie needed.
2. Memory rose by 396 MB over a 258 MB baseline. The instance has 512 MB (comment in `observability/sentry.ts`), and the worker runs in the same process.
3. One 64 MB body sent chunked (no `Content-Length`) to `/api/auth/request-password-reset` was read in full and answered `200`.

The same body to `/api/v1/invites/accept` is refused at once. Better Auth's rate limit runs before the body is read, but it allows 100 requests per 10 seconds per address on routes without their own rule.

**Why it matters**: a stranger can end the API and the in process worker with a handful of requests, and repeat it after every restart. Once labels exist, a kill in mid purchase is what leaves attempts in `unknown` (rule 5).

**Not tested**: whether the web app's proxy or Render's edge caps the size first. Nothing in our code does.

**Fix**: in the `/api/auth` middleware refuse a `Content-Length` over about 100 KB with `413`, and count bytes for bodies without one. Or parse the body there with the same JSON parser and a small limit (better-call accepts an already parsed body). Add a test.
**Size**: small.

## Minor

### S-4 A two factor code works more than once

**Where**: `apps/api/src/auth/auth.ts:330`. Spec 0004 follow up, still unticked: "confirm Better Auth refuses a TOTP code reused within its window; if not, add a last used step check".

**Attack** (ran, `a3.log`): the same code completed two separate sign ins (`REPLAY same code, new sign in: 200`). A code from the previous 30 second step also worked; 60 seconds old did not.

**Why it matters**: a code seen once (over a shoulder at a station, through a relaying phishing page) is good for up to about a minute. With S-1 that one code is enough for 30 days.

**Fix**: remember each accepted code per user for 90 seconds (a keyed hash of user and code, in the before and after hooks) and refuse a repeat. Tick the spec box with the test.
**Size**: small.

### S-5 The log scrubber takes quadratic time on a long URL

**Where**: `apps/api/src/observability/scrub.ts:1,11` (the email pattern), reached for every request through `logging.ts:72` (the path is logged) and `:94-95` (every string of every log line is scrubbed).

**Attack** (ran, `c1.log`, `redos.mjs`): request `GET /api/aaaa…` with a 15,000 character path, no sign in. Each request held the event loop for about 125 ms (6 ms for a short path). A health check sent behind ten of them waited 1,248 ms. About eight such requests a second keep the API busy for everyone.

**Why it matters**: cheap, needs no account, and nothing rate limits unknown paths.

**Fix**: cut the logged path to a few hundred characters before it is scrubbed, cap the length of any string the scrubber handles, and make the pattern linear (bound the part before `@` to 64 characters).
**Size**: small.

### S-6 From a client scope the database lets an invite be attached to any user, and accepting it takes that account over

**Where**: `packages/db/migrations/0002_authentication.sql:141-143` (the invites policy checks the clients, not the user), `0006_auth_login.sql:112-128` (`auth_set_credential` accepts an active user on an ordinary invite), `apps/api/src/invites/invite.service.ts:653` (accept always creates a session).

**Attack** (ran at the database, `a2.log`). No API route reaches this today; it needs a query bug or an injection inside a client scoped transaction:
1. In the scope of client admin A, with no change to the scope settings, insert an `invites` row for the admin's user id with `client_ids = {A}` and a token hash of your choosing. Row level security allows it.
2. Call the public `POST /api/v1/invites/accept` with that token and a new password.
3. Answer `200`, a session for the admin, `mfa.enabled: true`, and no code was asked. The admin's password is now the attacker's.

The same run confirmed the neighbours hold: the client scope could not make itself admin, grant itself client B, or call `auth_reset_credentials`.

**Why it matters**: spec 0003 calls row level security the last line that holds "even a wrong query". For the account tables it does not yet. Phase 1 adds user management routes (edit, re-invite), which is where a missing check on a user id would appear.

**fp-check**: not exploitable through any route that exists today. Reported as a missing second layer, not as a live hole.

**Fix**: a new migration. (1) The invites insert and update policies also need `app.all_clients() OR app.user_in_scope(user_id)`. (2) `auth_set_credential` requires an `invited` user for kind `invite` and an `active` user for kind `recovery`. (3) A CHECK that a recovery invite has no clients. (4) Accept creates no session when the user has two factor on; they sign in normally. Extend spec 0005 AC-9 and its test with these cases.
**Size**: medium.

### S-7 Links that outlive the event that should end them

**Where**: `packages/db/migrations/0006_auth_login.sql:144-163` (`auth_reset_credentials` leaves reset tokens alive), `apps/api/src/auth/auth.ts:268-269`, `apps/api/src/invites/invite.service.ts:653`.

**What happens** (ran, `a3.log`):
- Two reset mails give two live tokens. After the first is used, the other still works for its 30 minutes (`OLDER/OTHER token t2 still works after a completed reset: 200`).
- After an admin's two factor reset ("removes their password", AC-13), a reset link mailed just before still sets a password and signs in with no second factor.
- A recovery link stays good for 7 days even after the account was secured again another way. Used then, it replaces the password and gives a full session to a user who has two factor on, with no code.

**Why it matters**: each case needs the victim's mailbox, which is what a recovery link trusts anyway, so the extra reach is small. But "one time" and "ends everything" are promises in spec 0004 (AC-10, AC-13) that do not fully hold.

**Fix**: a completed reset and `auth_reset_credentials` delete the user's other `reset-password:*` rows; a completed password reset revokes the user's open recovery invite; point (4) of S-6.
**Size**: small.

### S-8 A client admin can use invites to flood, to phish and to block

**Where**: `apps/api/src/invites/invites.controller.ts:72-77` (no limit on `POST /invites`), `invite.service.ts:29` (`name` is free text), `packages/integrations/email/src/index.ts:57` (`Hi ${name},`).

**Attack** (ran, `a8.log`, `a2.log`), as a client admin, an outside party:
- 30 invites to one outside address: 30 mails in under a second, from our sending domain.
- The mail opens with the attacker's text: `Hi there. Your Pack and Ship account is locked. Call +1 555 0100 or open http://evil.example/unlock,`. HTML is escaped; the words and the link text are not limited.
- An invite to any existing account, in any org, sends that person the "someone tried to invite you" notice, as often as wanted.
- 60 invites to the addresses of client B's staff created 60 pending users. Client B's admin then invited one of them: answer "sent", no mail. Worse than the handoff's open item records: a hostile client can do this on purpose, for any number of addresses, and only an admin can free them.

**Why it matters**: abuse of our mail domain gets the provider account suspended, and then no invite, reset or recovery mail goes out for anyone.

**Fix**: a per sender and per recipient limit on invite create and resend (the `takeRateLimit` helper is there); a stricter name rule (letters, spaces and common name marks, no digits, no `/`, `:` or `.` runs); a cap on pending invites per client. Decide the open item with this abuse in mind.
**Size**: small.

### S-9 Turning two factor off and making new backup codes leave no audit row

**Where**: `apps/api/src/auth/auth.ts:415-437`, `packages/shared/src/audit.ts:26-55` (no action for either).

**Evidence** (ran, `a7.log`): a supervisor turned two factor on, then off; a finance user made new backup codes. The audit table held `user.two_factor_enabled` and nothing for the other two.

**Why it matters**: both weaken an account and are what someone holding a stolen session and password would do. Spec 0006 AC-4 lists only "turned on", so this is a gap in the spec as much as the code. The definition of done asks for an audit row for such changes.

**Fix**: add `user.two_factor_disabled` and `user.backup_codes_regenerated` to the registry and write them in the after hook; amend spec 0006.
**Size**: small.

### S-10 Safety checks that a wrong environment value silently turns off

**Where**: `apps/api/src/config/env.ts:40`, `auth.module.ts:90-92`, `packages/shared/src/env.ts:68`.

**What** (read; the test mode effect was seen in `a1.log`):
- `AUTH_RATE_LIMIT=false` is accepted on staging and production. `PUBLIC_RATE_LIMIT_MAX` is refused there; this flag is not.
- `DEPLOY_ENV` defaults to `development`. Every "staging or production only" rule in `env.ts` (mail must be real, no test limits, `NODE_ENV` must be production) is skipped when it is simply missing.
- Better Auth drops its origin and CSRF checks when `NODE_ENV=test` or when a variable named `TEST` is truthy. In that mode a sign out and a password change from another origin went through. The API does not refuse to start with either on a deployed box.

**Fix**: refuse `AUTH_RATE_LIMIT=false` and a truthy `TEST` unless `DEPLOY_ENV=development`; require `DEPLOY_ENV` to be set when `NODE_ENV=production`; set `advanced.disableOriginCheck: false` so the library's test default can never apply.
**Size**: small.

## Nits

- `apps/api/src/bootstrap.ts`: `/api/v1` answers carry an `ETag` and no `Cache-Control` (ran, `a7.log`). Add `no-store` before orders with customer details exist; stations are shared.
- `apps/api/src/auth/auth.ts:361-364`: a signed in session can try `verify-totp` without limit; the lockout only counts the sign in step (ran: 12 wrong codes, not locked). No gain today; it matters once a code is used to confirm dangerous actions.
- `GET /api/auth/get-session` returns the raw session token, IP address and user agent to page script (ran). The token alone is refused as a cookie or bearer value, so no hole; do not add anything that accepts it.
- `packages/db/migrations/0000_data_model_v0.sql` (`processed_events_pkey`): the key is `(consumer, event_id)` without the org, and the policy lets any scope of the org insert. A row for an event id marks it handled before its consumer runs (ran). Bind it to the org and, for client events, the client.

## Tried and held

Stranger (`a1.log`, `b1.log`):
- All 38 Better Auth routes: only the 11 on the allow list answer; 13 path tricks (trailing slash, double slash, capitals, encoded slash, `..`, the token callback with a redirect) got `404`. No sign up.
- `/api/v1` writes with no origin headers, cross site, same site, `Origin: null`, look alike origins, `text/plain`: all `403 CSRF_ORIGIN_REJECTED`.
- Better Auth outside test mode: a cookie with a foreign, missing or `null` origin is refused; sign in from another origin, by fetch or by form, is refused.
- Session cookie without its signature, with a bad one, or as a bearer token: `401`.
- Password reset: a forged `Host` and `redirectTo` did not move the link; unknown email gets the same answer; a wrong password and an unknown email get the same answer.
- Nest routes refuse bodies over 1 MB; a `__proto__` body changed nothing.
- Entries added to the left of `X-Forwarded-For` gave no new rate limit bucket (30 allowed, then `429`).

Client admin of A (`a2.log`):
- Client B and another org's client: `404`. Lists show only A's client, users and invites.
- Invites for admin, finance, operator, into B, into A and B together, into another org: `403`. Extra body keys (`status`, `orgId`, `userId`, `kind`) are ignored.
- Inviting the admin's, B's admin's and another org's admin's email changed none of those accounts.
- B's invite by id: `404` for revoke and resend. A SQL fragment in the cursor: `422`.
- A staff invite that was revoked, then invited again by the client admin as a viewer: the person got the "existing account" notice, not a link, and stayed out. This holds because `SELECT … FOR UPDATE` on `users` applies the update policy. Nothing tests that; add a test so it cannot regress.

Roles (`a7.log`): finance, supervisor, operator, client admin and client viewer against 11 routes each matched the permission table. Warehouse roles get `money: none`. A finance user without two factor reaches `/me` only.

Stolen session or link (`a3.log`):
- A stolen admin session cannot change the password, turn two factor off, swap its secret or make backup codes without the password. A password change ends the thief's session. Sign out ends the session on the server.
- A disabled user gets `401`, loses every session, gets no reset mail, and an old cookie stays dead after re-enabling.
- Invite links: only a hash is stored; four accepts at once gave one `200` and three `410`; resend and revoke kill the old link; short and breached passwords are refused.
- Five wrong codes lock the email, then even the right code gets `429`. A backup code works once. After a reset, two factor is still asked.

Database, in a client scope (`a2.log`): could not make itself admin, grant itself client B, write an outbox row for client B, forge an audit row as the admin or as the system, read the audit log, or reset the admin's credentials.

Database logins (`a4.log`):
- `pns_app`: no auth schema, no `SET ROLE`, no DDL in `public` or `app`, `row_security = off` gives an error and no rows, no `UPDATE`, `DELETE` or `TRUNCATE` on `audit_log`, no file or program access, `pg_stats` empty for tenant tables, zero rows with no scope.
- `pns_relay`: reads the outbox and may mark unsent rows sent; no other table, no functions, cannot change a payload or un-send a row.
- `pns_auth`: no tenant table, no `app` function, no job table, cannot delete an auth user, and the foreign key stops it moving a user to another org.

Web (read): no `dangerouslySetInnerHTML`, `eval` or redirect built from input; link tokens live only in the URL fragment and are removed from the address bar; no `NEXT_PUBLIC_` value; server components only send `GET`; pages may not be framed and send no referrer.

Encryption (read): AES-256-GCM with a fresh IV, bound to org and field, keyed blind indexes. The missing bind to the order row is FB-8, already decided.

Known limits confirmed, not worse than recorded:
- ADR 0005: with the `pns_app` login alone, `auth_reset_credentials` plus an inserted recovery invite plus the public accept route gave an admin session (ran). The org id it needs is not secret: `/me` returns it.
- `pns_app` and `pns_relay` can insert and delete any job (ran). Accepted in the handoff "for now (ids only)"; see the list below.
- Per email lockout (AC-8): a stranger can keep any known email locked with five requests every 15 minutes, and a mailed reset does not unlock it (ran). By spec; revisit before real customers.
- CSP and HSTS are absent, planned as hardening item 62.

## Before real money and real customers

Controls Phases 1 to 4 need that the foundation does not have yet. Design them in now.

1. **Idempotency keys bound to client and caller** (rule 2, rule 5). `idempotency_keys` has no `client_id` and its policy is org wide: client A's scope inserted and read rows there (ran). Key by org, client, command and key; hash the caller into `request_hash`; store ids in `response`, never prices or addresses.
2. **Money columns guarded below the API** (rule 8, spec 0005 AC-5). Today only `project()` stands between a warehouse role and cost, and it trusts the caller's schema (handoff). Put the role in the scope (`app.role`) and give cost, markup and margin tables a policy that needs admin or finance. Never keep markup rules in `org_settings`: every scope can read it.
3. **Ledger tables the app cannot rewrite** (rules 1, 2). Wallet entries and stock movements get the audit log's grants (insert and select only), a unique business event key, and a database check against negative available. Consider a separate login for money writes, as was done for auth.
4. **A webhook guard, not `@Public()`** (rule 11, spec 0004 AC-14). The CSRF guard refuses any POST without browser headers, so the first webhook will need a way round it. Make it one decorator that swaps the origin check for a signature check on the raw body, a size cap, a timestamp window and a unique event id.
5. **Job payloads are not proof** (rules 5, 9). Consumers build their scope from the job's `orgId` and `clientId` (`apps/worker/src/worker.ts`), and two logins can write jobs. Before a job can buy a label or move money, the consumer must load the outbox row by event id and take the tenant from it. Narrow the `pgboss` grants.
6. **A fresh code for dangerous actions** (rule 10, spec 0004). A stolen admin session alone invited a new admin (ran). Ask for a recent two factor code before: inviting admin or finance, a two factor reset, publishing markup, wallet adjustments, voids above a limit, store credentials.
7. **Secrets for integrations** (rule 12). Shopify and carrier credentials through the keyring, bound to their row; a written rotation path for the data keys, the index key and `BETTER_AUTH_SECRET` (one secret now signs cookies, keys the lockout and encrypts two factor secrets).
8. **Label files** (rule 12, rule 5). Private storage, a signed URL per request after a scope check, minutes not days, never logged; reprint serves the stored file only.
9. **CSP and HSTS before the first product photo and label PDF** (ARCHITECTURE section 12, hardening item 62). Phase 1 brings image URLs from storefronts. A policy written with the pages is cheap; fitted in Phase 5 it is not. Add `Cache-Control: no-store` to the API at the same time.
10. **Limits on what costs money** (rules 6, 15). Per client and per user limits on rate quotes, label buys and batch size, enforced on the server, plus the bulk buying switch from rule 15 as a server flag.
11. **Store connection** (rules 3, 14). `stores_shop_domain_key` is unique across all orgs, so the first to claim a shop domain owns it. Insert the store only after the OAuth proof, validate the shop host, check the state value and the HMAC.
12. **CSV in and out** (rule 11). Size and row caps, parsing in the worker, every bad row reported, and cells starting with `=`, `+`, `-` or `@` made safe on export.
13. **An audit trail that shows tampering** (spec 0006). The app login can write audit rows as any user of the org (ran, ADR 0005's limit). Before the log is evidence for money disputes, chain the rows or copy them daily to storage the app cannot change, and alert on bursts of `authz.denied`.
14. **Database reach** (rule 9, spec 0003). `pns_app` may connect to every database on the cluster (ran). Revoke `CONNECT` from `PUBLIC`, keep staging and production on separate servers, and set statement, lock and idle in transaction timeouts for the app logins.

## Not covered

- The built web app in a browser (no Playwright run), so the proxy's handling of large bodies, long URLs and forwarded headers is unproven. Check `X-Forwarded-For` on staging: `TRUST_PROXY=1` is right only if Render adds exactly one entry.
- Timing differences (OB-6, FB-3 are known). Better Auth's and pg-boss's own code beyond the paths touched here.
- `apps/api/src/deploy/*` (backups, launcher) and everything the other reviewer holds.
- Another session committed deploy work on this branch during the audit (`d9d39ed`, `7b3887d`, `2efb8e3`: `LISTEN_HOST` in `bootstrap.ts`, `env.ts`, `main.ts`, and `deploy/free/`). It is not part of this review. It changes none of the code the findings rest on, and the line numbers above also match `2efb8e3`.
- Three older `pns_test_*` databases (created 09:27, 09:38 and 14:25 UTC, before this audit started) are still on the local server. They are not mine and were left alone.

## fp-check result

15 candidates checked. 14 true positives as written above (S-6 and the nits are true as stated, with their reach limited as each one says). 1 false positive, dropped after running it: "a client admin can bring back a revoked staff invite and make that person an admin" (held, see Tried and held).
