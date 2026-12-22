# Review, local/sec-db (fixes for the app security audit, S-1 to S-10), 2026-12-22

**Reviewed by**: claude-fable-5-2, fresh context, no build conversation (author on Claude Opus 5.6, per the commit trailers)
**Scope**: 26 files, `21a39c9..local/sec-db` (3 commits: `c21848e` API, `fd70cc0` migration 0008, `3ff3fa0` verify record). Test signal: configured.
**Verdict**: Changes requested (2 majors, 10 minors, 11 nits, no blocker)

## Summary

The fixes for S-1, S-2, S-3, S-4, S-5 (the email pattern), S-6, S-7, S-9 and S-10 hold under attack, and every new test but one fails when its fix is taken out (22 mutations run). The first commit works on its own against the 0007 schema, and the old API works against the migrated schema. Two things should change before merge: the new 5 an hour invite budget per address is one counter for every client and every org, so one client admin can spend it for everyone else and read from the answer how many invite mails others sent that person; and the phone number rule of the name check has no test (removing it leaves all tests green). The minors are mostly about legitimate people being held up by the new limits, and about what S-8 still leaves open.

## How this was checked

Nothing in the worktree was changed. Copies of the tree in `/tmp/claude-0/s/561566714179/scratchpad/fable-review-secdb/` (`full` = this branch, `pr1` = first commit with the 0007 schema, `base` = API source of `21a39c9` on the 0008 schema; scripts in `tools/`). All runs used the real API on throwaway databases.

- **Ran**: the new tests (16 + 6 + 23 pass); 22 mutations, one fix removed at a time; attack tests for cookies, replay, body shapes, resets, invites, names; scrubber timings; migration 0008 as a login that is not a superuser, on a database with rows, twice; the same on a database whose auth functions belong to the restoring login; typecheck, Prettier, ESLint on the changed files, `drizzle-kit generate` (no drift).
- **First commit alone**: 89 `packages/db` tests and 197 API tests pass on the 0007 schema.
- **Old API, migrated database**: 179 API tests of `21a39c9` pass on the 0008 schema.
- **Not run**: `pnpm e2e` (the author is running it), so the web pages and the proxy are judged by reading only.
- A temporary role and two databases were made on the shared local Postgres for the migration run and removed again (checked: no role, membership or database left). No `pns_*` password or login was touched.

## Major

### 🟠 The per address invite budget is shared by every client and every org, `apps/api/src/invites/invite.service.ts:220`

**Problem**: the key is `pns-invites-to:<hmac of the email>`, with no org and no sender in it, and it is checked for staff too. Ran: a client admin of org 1 sent 5 invites to `new.hire@partner.example`. The admin of a different org then invited that address and got `429 TOO_MANY_INVITES`, "This address got several invites already. Try again in an hour." Org 1's own admin got the same. The attacker can repeat this every hour; it costs 5 of their 30 an hour, so six addresses can be held at any time per client admin.

The answer also tells the caller something about other tenants. The first refusal comes at the caller's attempt number k when others sent `6 - k` mails to that address in the last hour, so a client admin who gets refused before their own sixth try knows another client or org invited that person within the hour.

**Why it matters**: spec 0004 says the invite answer is the same "when the email already has an account, or an open invite at a client the inviter can't see" (API table, `POST /invites`) and that invite answers reveal nothing (key invariants, "Enumeration"). The code keeps that promise elsewhere on purpose (`#createInvite`, the `pendingElsewhere` branch and its comment). This one answer breaks it, narrowly: it needs mails inside the same hour. It also lets an outside party (a client admin) decide whether the warehouse's admin can invite a new hire. It is narrower than the known open item in `docs/handoff.md` (an open invite elsewhere already blocks an address), but it is new, it crosses orgs, and it is visible in the answer.

**Suggested fix**: keep the count per address, but do not let one tenant spend another's: put the org in the key, and for client senders the sender's client scope; or keep one counter and, once it is spent, answer `sent` and send nothing (as `pendingElsewhere` does) with a log line. Staff could keep a separate, larger budget. Add a test with two senders.

### 🟠 The phone number rule of the name check is not tested; one assertion can never fail, `apps/api/src/auth/auth-hardening.e2e.test.ts:296`

**Problem**: `assertPlainName` has three rules: allowed characters, no dot followed by two letters, at most three digits (`invite.service.ts:35-37`). Ran: with the digit rule changed to allow 300 digits, all 16 hardening tests still pass. The only phone number in the test, `"Call +1 555 0100"`, is refused by the `+`, not by the digits. `"Call 555 0100 now"` would get through such a regression. This is the one new rule where the tests do not fail without the fix.

Also `:98`: `select 1 from auth.verification where identifier like 'trust-device%'` is always empty now, because identifiers are stored hashed (S-2). The cookie assertion above it does the real work (it fails without the fix, checked); this line only looks like a check.

**Why it matters**: the digit rule is what keeps a phone number out of the first line of a mail sent from our domain (S-8). By the review guide, new security logic with no test is a major. It is small to fix.

**Suggested fix**: add a name with a phone number and no other forbidden character to the refused list, and one with exactly three digits to the accepted list. Replace the `like` check with a count of the user's verification rows before and after, or drop it.

## Minor

### 🟡 Repeating a code counts as a wrong code: five repeats lock the account for 15 minutes, `apps/api/src/auth/auth.ts:434`

**Problem**: a used code goes on as an empty one, so it is answered "Invalid code" and counted by the lockout. Ran: after one good sign in, six more tries with the same code (the one the authenticator still shows) gave `401` each, then `auth.sign_in_lockouts` showed `failures: 5, locked: true` and the next password sign in got `429`. Better Auth's own counter on `auth.two_factor` went to 5 as well.
**Why it matters**: a code is shown for 30 seconds. Someone who signs in on a second device, or whose first answer got lost, types the same code again and is told it is wrong, with no hint to wait for the next one. Nobody else can do this to them (it needs their password), so it is a nuisance, not a hole.
**Suggested fix**: answer a repeat with its own code and message ("This code was already used. Wait for the next one."); the caller has already proved the password, so nothing is given away. Consider not counting a repeat of a code that this user just used successfully.

### 🟡 A POST with no body to `/api/auth/*` is now refused, `apps/api/src/bootstrap.ts:68`

**Problem**: an empty buffer becomes the string `""`, which Better Auth then tries to read as a body. Ran against `21a39c9` and this branch: `POST /api/auth/sign-out` with `Content-Length: 0` and no content type was `200`, now `415 "Content-Type is required"`; with `Content-Type: application/json` and `Content-Length: 0` it was `200`, now `400 "Invalid JSON in request body"`. A browser `fetch(url, { method: "POST" })` sends exactly the first form.
**Why it matters**: the web app always sends `{}` (`apps/web/lib/sign-out.ts:21`), so nothing breaks today. The next caller that signs out without a body gets an error, and a failed sign out on a shared station matters.
**Suggested fix**: leave `req.body` undefined when the buffer is empty. Tried in the copy: both cases answer `200` again and the hardening and sign in tests still pass. Add the case to the S-3 tests.

### 🟡 The cap of 50 open invites counts expired invites and other people's, `apps/api/src/invites/invite.service.ts:206`

**Problem**: the count is every invite the scope can see that is neither accepted nor revoked. Expired ones are included (the test at `auth-hardening.e2e.test.ts:285` inserts them with `expires_at = now()`), and so are invites sent by staff or by another admin of the same client. The list shows such rows as `expired` (`statusOf`), while the error says "Too many invites are still open. Revoke some first." The verify record and spec 0004 say "50 open per client user"; it is per client scope.
**Why it matters**: invites that were never used pile up for good. Once a client has 50 of them, none of its admins can invite anyone until someone revokes old rows one by one, and the message points at rows the screen does not call open.
**Suggested fix**: decide what the cap protects. If it is pending users that hold an address, say "unused" in the message and the docs and keep expired rows; if it is live links, add `expires_at > now()`. Either way correct "per client user".

### 🟡 The name rule still lets a message through, and refuses some real names, `apps/api/src/invites/invite.service.ts:33`

**Problem**: ran through the API. Accepted (`201`): "there. Your Pack and Ship account is locked. Reply to this mail with your password to unlock it", "there. Your account was suspended. Call five five five, zero one zero zero", "evil dot example slash unlock", 120 letters, text with stacked combining marks. Refused (`422`): "Dr.Mehmet Oz", "St.John Smith", "J.Smith", "john.smith", "Jean–Luc Picard" (en dash), "علی‌رضا کریمی" (the joiner Persian names use), "山田・太郎", "Gal·la Placídia", "Jo Ann" with a no-break space, "Team 2025", "Dock 12 Bay 34".
**Why it matters**: links, addresses and digits are gone, which was the worst of S-8. A sentence that asks for a reply still opens a mail from our domain. On the other side a client admin gets "Use a plain name" for a real person and cannot tell why.
**Suggested fix**: shorten the limit for this field (a name fits in about 60 characters and four or five words) and allow at most one or two full stops; or drop the name from the greeting of a mail to someone who has no account yet. Add the middle dot, en dash, no-break space and U+200C/U+200D to the allowed set, and cap combining marks per letter. Say in the message which part was refused.

### 🟡 S-8's blocking case is still open and the verify record does not list it as left, `docs/reviews/2026-12-22-security-app-fixes-verify.md:25`

**Problem**: ran: client 1's admin invited 30 addresses of client 2's staff (all `201`). Client 2's own admin then invited one of them: `201 { status: "sent" }`, no mail sent, nothing in their invite list. The new limits make it 30 an hour and 50 at a time instead of unlimited; the effect is the same. The audit asked to "decide the open item with this abuse in mind"; `docs/handoff.md:69` still shows it as undecided.
**Why it matters**: a reader of the verify table takes S-8 as closed. The part that hurts a client most (their people cannot be invited and nobody is told) is not.
**Suggested fix**: add it under "Left, with reasons" and to the report, and put the decision to the owner with these numbers.

### 🟡 On a database restored with `--no-owner`, migration 0008 fails before `db:roles` can repair the owners, `packages/db/migrations/0008_account_guards.sql:23`

**Problem**: the migration replaces the two functions as `pns_auth_fn`, which works only while `pns_auth_fn` owns them. Ran, as a login that is not a superuser, on a 0007 database whose `app.auth_*` functions belong to the restoring login (what `pg_restore --no-owner` leaves): `must be owner of function auth_set_credential`, nothing applied. Pre deploy runs migrate before roles (`apps/api/src/deploy/predeploy.ts`, `runSteps`), so the repair in `db:roles` never gets its turn. The comment at `packages/db/src/roles.ts:65` ("the next deploy puts it right") and the runbook's "it runs on every pre deploy" (`docs/runbooks/deploy.md:95`) are no longer true for a deploy that carries 0008.
**Why it matters**: the backup taken before a migration is the one most likely to be restored, and it is one migration behind. It fails safe (rolled back, old version kept), but in the middle of a recovery the error does not say what to do. The runbook does tell the operator to run `db:roles` after a restore; whoever follows it is fine.
**Suggested fix**: say in the runbook that `db:roles` must run before the next deploy, not that the deploy does it; correct the comment in `roles.ts`. Better: run the owner repair before `migrate` in pre deploy when the functions exist, and add this case to `auth-login.test.ts`.

### 🟡 The scrubber's other pattern is still quadratic inside the 20,000 character cut, `apps/api/src/observability/scrub.ts:8`

**Problem**: the email pattern is linear now (measured: 200,000 characters in 4 ms; the worst shapes I could build, 9 ms). `QUERY_PARAMS` is not: in `(?=\n\s+at |$)` the `\s+` also eats newlines, so a run of newlines after `\nparams: ` is rescanned from every position. Measured: 5,000 newlines 14 ms, 10,000 newlines 52 ms, 20,000 newlines 199 ms.
**Why it matters**: 0.2 seconds of blocked event loop per log line, the cost S-5 was about. It is hard to reach today: the text must hold real newlines, so it has to come through a failed query whose parameter is long, and every field that reaches a query now has a small Zod limit. The first import or notes field changes that.
**Suggested fix**: make the lookahead not cross lines (`\n[ \t]+at `), or redact from `\nparams: ` to the next `\n    at ` with `indexOf` instead of a pattern. Add a timing case with newlines to `scrub.test.ts`.

### 🟡 An address that falls across the cut is written half unmasked, `apps/api/src/observability/scrub.ts:12`

**Problem**: the text is cut first and masked after. Ran: an address starting just before character 20,000 comes out as `… owner@exa [cut]` or `… owner@example.o [cut]`. Two characters later it is masked.
**Why it matters**: rule 12, no personal data in logs. It needs a string over 20,000 characters with an address exactly at the cut, so it is rare.
**Suggested fix**: after cutting, drop the last run of non space characters when it contains `@` (or cut at the last whitespace before the limit).

### 🟡 Old trust device rows are left in the database, and Better Auth still finds them, `apps/api/src/auth/auth.ts:311`

**Problem**: the audit's fix for S-1 had three parts; the third (delete the `trust-device-*` rows) was not done. The comment says every identifier is stored as a hash, but Better Auth 1.7.31 falls back to the plain identifier when the hashed one is not found (`dist/db/internal-adapter.mjs`, `findVerificationValue` and `consumeVerificationValue`). Ran: with a plain `trust-device-…` row as an older release left it and a correctly signed cookie, sign in still asked for the code in all 11 cookie header shapes tried, so the filter in `bootstrap.ts` holds. It is the only thing that does: with the filter removed, the existing test signs in with no code.
**Why it matters**: the blocker of the audit now rests on one string filter. The rows stay valid for up to 30 days.
**Suggested fix**: `DELETE FROM auth.verification WHERE identifier LIKE 'trust-device-%'` in migration 0008 (the owner may), and correct the comment: new rows are hashed, old plain rows are still read. The same fallback keeps reset links mailed just before the deploy working, which is welcome.

### 🟡 The first commit on its own leaves the admin reset half of S-7 open, and makes its outcome a little worse, `apps/api/src/auth/auth.ts:600`

**Problem**: ran on the first commit with the 0007 schema: a reset mail is requested, then an admin resets the user's two factor. The older reset link still sets a password (`200`), the sign in gives a session with no code (two factor is gone), and the completed reset now also revokes the recovery link the admin just sent. With migration 0008 the older link is refused (`400 INVALID_TOKEN`), as intended. S-6 is likewise only in the second commit.
**Why it matters**: it needs the user's mailbox, as the audit said, and it was open before. But the first PR's title names S-7, and between the two merges the person holding the old mail wins against the recovery link.
**Suggested fix**: say in the first PR's body that the admin reset part of S-7 and all of S-6 arrive with migration 0008, and merge the second PR right behind it.

## Nits

- ⚪ `docs/specs/0004-authentication-mfa/index.md:110`, the API table for `POST /invites` does not list `429 TOO_MANY_INVITES` or `422 INVITE_NAME_INVALID`.
- ⚪ `apps/api/src/invites/invite.service.ts:213`, a try refused for the address still uses one of the sender's 30 (ran: counter at 8 after 5 sent and 3 more).
- ⚪ `apps/api/src/invites/invite.service.ts:192`, the name rule sits in the service, not in `inviteInputSchema` (rule 10 reads better with it there); resend sends a stored name without the check, so names saved before this change can go out for another 7 days.
- ⚪ `apps/api/src/auth/auth.ts:432`, a second `getSessionFromCtx` a few lines after the first; one read would do.
- ⚪ `apps/api/src/auth/auth.ts:135`, one more use of `BETTER_AUTH_SECRET` (audit list item 7).
- ⚪ `apps/api/src/bootstrap.ts:59`, the `413` is sent only after the whole upload was read and thrown away (64 MB: 0.25 s locally). Memory stayed flat (see below), so this is only bandwidth; closing the connection would end it sooner.
- ⚪ `apps/api/src/invites/invite.service.ts:709`, a link for a user who has two factor on still replaces the password and leaves their sessions. No normal flow makes such a link (the admin reset turns two factor off first), so refusing it with `410` would be stricter than a half accept. The web then lands on the sign in page with no word of what happened (`apps/web/app/invite/page.tsx:50`).
- ⚪ `apps/api/src/observability/scrub.ts:3`, an address with more than 64 characters before the `@` keeps its first characters (`first.mi[email]` for 70). Not a valid address, but it used to be masked whole.
- ⚪ `apps/api/src/observability/scrub.test.ts:39`, a 200 ms wall clock limit; the run takes about 5 ms, so there is room, but a count of steps or a ratio between two lengths would not depend on the machine.
- ⚪ `apps/api/src/auth/auth-hardening.e2e.test.ts:328`, the S-10 test reads the setting. A request from another origin that is refused under `NODE_ENV=test` would test the behaviour.
- ⚪ `apps/web/e2e/totp.ts:32`, the browser tests delete the code memory before every sign in, so no browser test shows what the user sees when a code is refused as used.

## Tried and held

- **Trusting a device**: `trustDevice: true` by JSON, by duplicate keys, in the query string, as a form body (`415`): no trust cookie. A genuine signed cookie with its row, sent as `x=1;pns.trust_device=…`, with spaces or a tab around the name, quoted, upper case, behind a nameless pair, after a comma, with the `__Secure-` prefix, twice: the code was asked every time. Better Auth's cookie reader and the filter split the header the same way (read).
- **Replaying a code**: the same code with a space before or after, a newline, a NUL, a leading zero, `.0`: `401`. Two at once: one `200`, one `401`. A number instead of a string: `400`, and the real code still worked after. Using up someone else's code needs their password or their session, and a guess costs a lockout failure, so it adds nothing to the lockout that already exists.
- **Body cap**: 20,480 bytes pass, 20,999 get `413`; chunked, `text/plain`, a GET with a body: `413`. A gzip body is refused (`400`) and never inflated (a 48 KB body that inflates to 50 MB: `400`). Twelve 64 MB and twelve 256 MB chunked uploads from other processes (3.8 GB): all `413`, memory rose about 105 MB once and then stayed (255 MB before, 395 MB at the end). Form sign in still works.
- **Reset**: two tokens used at the same moment: one `200`, one `400`, one audit row. Another user's token is untouched. Only rows whose value is that user's id are deleted.
- **Account existence**: the address and sender counters are taken before the account lookup, the name rule and the cap do not depend on it, a replay answers like a wrong code, a dead reset token answers like an unknown one. No new answer tells whether an account exists. (What the address counter tells about other tenants is the first major.)
- **Migration 0008** as a login that is not a superuser, on a database with open, accepted and revoked invites, an open recovery link and verification rows: applied; second run did nothing; the functions still belong to `pns_auth_fn`; its `CREATE` on `app` is gone; `PUBLIC` cannot execute them; the constraint is validated. From a client scope: an invite for the admin `42501`, moving an own invite to the admin `42501`, a recovery link for an own user `42501`, an ordinary invite for an own active user is written but `auth_set_credential` refuses it (`PA001`). Revoking and re-sending an own invite still work. A recovery row that names a client makes the migration fail; no code since feature 6 writes one (`clientIds: []` at `invite.service.ts:782`).
- **Deploy order**: old API on the new schema, 179 tests pass; new API on the old schema, 197 pass. Either PR can go first.
- **Origin check**: `skipOriginCheck` and `skipCSRFCheck` are both false under `NODE_ENV=test` (read in `create-context.mjs` and `origin-check.mjs`).

## Strengths

- Tests that bite: 21 of 22 mutations made a named test fail, including the cookie filter, the body merge, the hashed storage, both ends of the body cap, each invite limit on create and on resend, each part of the migration.
- The used code memory is one atomic insert, so two requests cannot both win, and it stores only a keyed hash that the daily sweep removes.
- The migration is careful: `SET LOCAL ROLE`, `CREATE` lent and taken back in the same transaction, `CREATE OR REPLACE` so grants and owner stay, and it is honest that it changes nothing the app does today.
- Both halves of the S-1 fix are in (the body and the cookie), with a test that forges a correctly signed cookie instead of trusting that none exists.
- The verify record says what was left and why.

## Test coverage

Covered and proven by mutation: S-1 (both halves), S-2, S-3 (with and without a length, any content type), S-4 (in sequence, together, and the enrollment code), S-6 (policy, function, constraint), S-7 (other reset links, the recovery link, the admin reset, no session past two factor), S-8 (per address with resend, per sender, the cap, the character and dot rules), S-9, S-10 (as a setting), no-store, the email pattern and the cut.

Not covered: the digit rule (major above); the address budget with two senders or two orgs; a POST with no body; an update of an invite's `user_id` from a client scope (refused, checked by hand; the insert is tested); the scrubber with newlines after `params:` and with an address at the cut; migration 0008 on a database restored with `--no-owner`; a refused backup code request writing no audit row (only the refused disable is tested); what the web shows for a used code or for an accept without a session.

No new endpoint was added, so no new tenant isolation or role visibility test is owed. Audit rows are written for the two new actions and for the recovery link a completed reset revokes.

## What was done with the findings (22 Dec 2026)

- **Both majors fixed**, each with a test: the count per address is kept apart per org and per client, and the digit rule has its own refused name. The assertion that could not fail is gone.
- **Minors fixed**: repeated codes (409, not counted), a POST without a body, expired invites in the cap, the name rules, owner repair before migrations, the second scrub pattern, the half address at the cut, old trust device rows. The first commit is no longer merged alone: both parts go in one pull request.
- **Recorded, owner to decide**: the blocking case of S-8.
- **Nits**: the spec table is corrected; the others are left.
- **Greptile, both fixed with tests**: the count per address follows the clients invited to, so admins who share a client share its count; the 50 link cap is checked inside the transaction that writes the invite, one at a time per client, also for "send again".
