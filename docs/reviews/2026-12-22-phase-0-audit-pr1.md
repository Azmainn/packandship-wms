# Review, claude/amazing-johnson-9i79af (commit 50858bd), 2026-12-22

**Reviewed by**: Fable 5.2, fresh context, no build conversation (author on Opus 5.6)
**Scope**: 16 files, commit `50858bd` against `c46f6c4` (origin/main). Commit `caae4d6` (a proposed spec) is out of scope. Also checked: the merged list `docs/reviews/2026-12-22-phase-0-audit.md` against the four audit reports.
**Verdict**: Approve with nits

## Summary

The commit fixes eleven backend findings from the Phase 0 audit with small, well aimed changes, and each fix that can have a test has one that attacks the real failure. I found no blocker and no major: no rule in CLAUDE.md is broken, no migration changed, no new endpoint. Eight minors remain. The ones worth doing before Phase 1: the invite error mapping is wider than the case it describes, the new 409 and the "pending at another client" behaviour are not in spec 0004, and the `render.yaml` password check looks only at `value` fields.

## What I ran

- `pnpm run ci` on the working tree (its code is identical to `50858bd`): pass. domain 63, db 85, api 168, worker 26, web 353, shared 10, email 5, spike 5; typecheck, lint, format. Same counts as the verify file.
- The CI secret check, replayed in bash with a stand-in for `docker`: exit 0 on a clean log, exit 1 for each of the five CI secrets. The old form exits 0 with a secret in the log.
- `scripts/check-render-yaml.mjs` on the real file (passes) and on two altered copies (see M4).
- The journal order rule, replayed on bad journals: fails on an older entry appended last, on equal times and on an index gap.
- Read the installed Drizzle migrator, pg-pool 3.14 and better-call sources for the behaviours the fixes rely on.
- Not run: `pnpm e2e`, the Docker images job, anything on Render.

## The four questions asked of this review

1. **Does the invite error mapping hide a failure it should not?** For a client admin, no: every path I traced to that unique index (a live or expired invite at another client, an invite spanning more clients than theirs, a recovery invite, two client admins racing on a new email) is the case the comment describes, and the transaction is rolled back before the answer. For an inviter who can see every invite it would hide a real defect (M1). It also leaves the invited person with a mail that is not true for them (M2).
2. **Does the 409 break a real admin recovery path?** No. `app.auth_reset_credentials` never changes `users.status`, so a user who was reset stays `active` and a resend of their recovery invite still works. No code sets `disabled` or `archived` yet. An invited first admin is reissued through `auth:invite-admin`, an invited user through a new invite or a resend. What is missing is the contract and the wording (M3).
3. **Can runtime code still need the dropped variables?** No. The only readers of `BACKUP_*` are `predeploy.ts` (its own process, full environment) and nothing else in `apps` or `packages`; `backup-cli.ts` takes file arguments. `tool-env.ts` keeps them for owner tools, as it keeps the migrator URL. The original environment stays readable in `/proc` for the process; spec 0007 already records that tradeoff (index.md:111).
4. **Can the changed CI checks pass and fail when they should?** Yes for all three as the workflow stands today. The secret check has a latent weakness under `pipefail` (nit). The `render.yaml` check misses passwords outside `value` fields (M4).

## Minor

### M1. The open invite mapping also covers inviters who can see every invite, and leaves no trace, `apps/api/src/invites/invite.service.ts:337`
**Problem**: `existing && isOpenInviteElsewhere(e)` applies to any inviter. Under an all clients scope (an admin, `issueFirstAdmin`) row level security hides no invite of the org, and `#revokeOpen` has just revoked them all while holding the user row lock. There the unique index can only fire because of a defect (a policy regression, a writer that skips the lock). It is now answered `{ status: "sent" }` with a notice mail and only the ordinary `invite.existing_account` info line; the terminal path would print "An account with this email already exists elsewhere".
**Why it matters**: a broken invariant becomes a quiet success. Before this commit it was a 500 that reached Sentry. For the client admin case there is also no log line that tells support why an invite that "sent" never arrived.
**Suggested fix**: map the error only when `inviter.scope.clientIds !== "all"` and rethrow otherwise. Log the mapped case under its own event name (ids only).

### M2. A person with a pending invite elsewhere is told they have an account, and an expired invite elsewhere blocks them, `apps/api/src/invites/invite.service.ts:340`
**Problem**: the mapped case sends `existing_account` (`packages/integrations/email/src/index.ts:89-94`): "it already has an account ... Sign in as usual". This person has no password yet. The unique index has no expiry in its predicate (`0002_authentication.sql:113`), so an expired, unrevoked invite at another client takes the same path: the client admin is told "sent", the person gets a mail that leads nowhere, their old link is dead, and only the other client or an org admin can free the email. Spec 0004 AC-12 covers "an email that already has an account"; a pending invite at another client is not named there, and this commit settles it without a spec line.
**Why it matters**: wrong words to a real person, and a stuck email nobody on the inviting side can see. Evidence is by reading plus the audit's own run in FB-2 (expired invite, same path); the new test covers the live invite only.
**Suggested fix**: ask the owner, then record the decision as an amendment to spec 0004. Either give this case a notice that is true for someone who has not accepted yet, or accept the current text knowingly. Decide what an expired invite at another client should do, and add that case to the test.

### M3. The new 409 is not in the spec, its message does not say what to do, and one of its three paths is tested, `apps/api/src/invites/invite.service.ts:687`
**Problem**: spec 0004's endpoint table (`docs/specs/0004-authentication-mfa/index.md:112` and `:116`) lists 403, 404, 502 for the reset and 404, 410, 502 for resend. `409 USER_NOT_ACTIVE` now comes from both, because a resend of a recovery invite goes through `#sendRecovery` (`:502`). The message "Only an active user can be reset" is what `auth:recover` prints for an invited admin, with no hint to run `auth:invite-admin` or resend the invite (the audit's fix asked for that hint). The test covers an invited user through the reset route only; the audit asked for a disabled user too.
**Why it matters**: a new error code is a contract change; the next reader of the spec, and the web's error handling, will not know it exists.
**Suggested fix**: add the 409 to both table rows; say "resend their invite instead" in the message; add a test for a disabled user (set the status as the owner in the test).

### M4. The password check on `render.yaml` reads only `value` fields, and has no test, `scripts/check-render-yaml.mjs:32`
**Problem**: the pattern is applied to `node.value` only. Ran: a copy of `render.yaml` with `preDeployCommand: DATABASE_MIGRATOR_URL=postgres://u:p@h/db node dist/deploy/predeploy.js` exits 0 with "matches Render's Blueprint schema". The same URL under an env var is refused, as intended. The rule lives inline in a script that needs the network, so nothing tests it.
**Why it matters**: the check's stated aim is "no literal secret values in the file"; a command line is a likely place for one.
**Suggested fix**: test every string in the document (the walk already visits them). Move the two secret rules into a small exported function with a unit test that needs no network.

### M5. A malformed header is answered 500 and reported as an unexpected error, `apps/api/src/bootstrap.ts:38`
**Problem**: the process no longer dies, which was the bug. But the answer goes through Nest's exception handler: an error log with a stack and, with a DSN, a Sentry event. The throw happens before Better Auth's rate limit, so any caller without a session can produce these at will. The error text carries the caller's URL, query string included; `scrubText` removes emails and SQL parameters, not URL queries. No allowed auth route takes a secret in the query today (the reset token goes in the body), so nothing leaks now. The new test pins the 500.
**Why it matters**: 5xx alerts and the error tracker become noise an outsider controls, and the honest status for a bad request is 400.
**Suggested fix**: keep `.catch(next)` as the net. In front of it, refuse an `x-forwarded-proto` whose first value is not `http` or `https` with a 400 in the house shape, and change the test to expect it.

### M6. The relay's use of the new listener has no test, `apps/worker/src/relay.ts:151`
**Problem**: `surviveLostConnections` is tested through `Database` (`packages/db/src/database.test.ts:33`). The relay pool, which the audit named as the second crash site, is wired by one call that no test would miss if it were removed. The verify file shows it held on the running app once.
**Why it matters**: this is error handling for a process that carries the outbox; a later refactor of `startRelay` can drop it silently. I rate it minor, not major, because the helper itself is tested and the wiring is one line.
**Suggested fix**: one relay test that ends the `pns-relay` backend during a pass and expects the next pass to send.

### M7. The merged list: majors complete, some entries filed or labelled loosely, `docs/reviews/2026-12-22-phase-0-audit.md:90`
**Checked and correct**: all ten majors are there (FB-1, FB-2, OB-1 to OB-4, OW-1 to OW-4), and every numbered minor of the four reports appears in a PR row. The OB-17 disagreement is stated.
**Problems**:
- Line 90 covers all 29 nits with one sentence. Several sit in files no listed PR names, so nobody owns them: OB-23 (`infra.module.ts`: `db.close()` is skipped when the worker's stop rejects), OB-26, OB-27, FB-29, FB-32, FB-33, OW-26, FW-24. PR 1 itself touched `database.ts` and did not pick up OB-25: the relay now logs a lost connection, the API pools still swallow it.
- Line 65 files FB-24 under "Stale comments, documents and settings". FB-24 also holds open work: the server half of `Idempotency-Key` on `POST /invites` (an input in spec 0004's table), `project()` trusting the caller's schema, the API image size. They are still in `docs/handoff.md`, so not lost, but this file calls itself the one work list. The web item "the Client created toast covers the Invite user button" (Fable web report, handoff section) is in no row.
- Line 30, OB-2 "fixed, tested": the fix is itself a test over the real journal. Nothing automated shows it fails on a bad one (I replayed it; it does). Line 33, OB-5 "tested": invited only (M3).
- PR 1 also did parts of later rows: FB-21's missing status assertion and its "one ping test" remark, and FB-26's comment in `database.test.ts`. Lines 65 and 88 still list them whole.
- Two disagreements are not noted the way OB-17's is: `dataProtectionEnvSchema` (Fable: delete or keep with a comment; Opus: must stay) and `SEED_DEFAULTS` (OB-11 drops its re-export, FB-18 wants `auth-cli.ts` to import it). FW-12's question for the owner (health internals shown to client users) is folded into "small repeats".
**Suggested fix**: one row per PR for its nits, with the unowned ones placed; move FB-24's open items into rows; mark the partly done findings; note the two disagreements.

### M8. The dropped variable test pins three of seven names and would not notice a new one, `apps/api/src/deploy/runtime-env.test.ts:11`
**Problem**: the fixture holds `BACKUP_BEFORE_MIGRATE` and the two S3 keys. Removing the other four names from `DEPLOY_ONLY_VARS` passes, and a `BACKUP_*` variable added to `predeployEnvSchema` later would stay in the running API with no test failing.
**Why it matters**: the list is a security control kept by hand in a second file.
**Suggested fix**: build the fixture from the `BACKUP_*` keys of `predeployEnvSchema`, so the test fails when the two drift.

## Nits

- `packages/db/src/database.ts:69`, a lost idle connection calls `onLost` twice (pg-pool's idle listener re-emits on the pool, and the per client listener fires too), so the relay writes two lines for one event.
- `apps/api/src/invites/invite.service.ts:369`, the comment on `#reusableInvited` still claims a check the query cannot make (hidden invites return no rows); point it at `isOpenInviteElsewhere`.
- `.github/workflows/ci.yml:158`, correct under the default `bash -e`. If a `shell: bash` is ever set, GitHub adds `pipefail`; then a log larger than the pipe buffer makes `docker logs` die of SIGPIPE when grep matches, and the `if` reads that as no match (ran: exit 0 with the secret on line 1 of a large log). Write the log to a file and grep the file; same for line 156.
- `apps/api/src/deploy/backup.ts:190`, a deadline during the upload or the read back still surfaces the raw abort error; only the dump stage got the clear message.
- `apps/api/src/deploy/backup.test.ts:216`, the test compares every `pns-backup-*` folder in the shared temp directory, so another run on the same machine can make it fail.
- `.github/CODEOWNERS:16`, `AGENTS.md:54` now lists fewer two-key paths than the file. `apps/api/src/bootstrap.ts` (auth mount, allow list, trust proxy; where FB-1 lived), `apps/api/src/observability/` (log scrubbing) and the Dockerfiles are still one-key.
- `packages/db/src/database.test.ts:8`, a one line pointer from `scripts/check-migrations.mjs` to this test would help the next reader find the second half of the migration rules.

## Strengths

- Each fix is the smallest change that removes the failure, and the tests go at the failure itself: a backend ended with `pg_terminate_backend` inside a transaction, an `unhandledRejection` listener around the hung dump, the first client's link still working after the second invite, the invited user still getting their client after the refused reset.
- The mapping in `#createInvite` runs after the rollback and keeps the uniform answer, so the non-disclosure rule of spec 0004 holds where it used to answer 500.
- The status check in `#sendRecovery` sits after the row lock, so it cannot race an accept.
- The CI secret check now covers the app and relay passwords and the auth secret as well, and can fail.
- The journal test is strict (unique, ascending, dense index) and, together with the unchanged prefix check, closes both ways of merging an older migration.
- `.expect(201)` was added to an assertion that used to pass on a 500.

## Test coverage

Covered by new tests on a real Postgres: FB-1, OB-1 (through `Database`), FB-2 (live invite), OB-2 (the real journal), OB-5 (invited user, reset route), OB-7 and FB-4, FB-5 (three names). Not covered: the relay wiring (M6), a disabled user and the recovery resend path (M3), an expired invite elsewhere (M2), the `render.yaml` rule (M4), the full variable list (M8). OB-3 and OB-4 cannot have a unit test; OB-3 was replayed by hand here. No new endpoint was added, so no new isolation or role visibility test is owed.

## What was done about it

Fixed: M1, M2 (no untrue email; the question for the owner is in `docs/handoff.md`), M3, M4 (every
string is checked), M5 (400), M7, M8, and the nits on the comment, the CI log check, AGENTS.md and
the pointer. Moved to PR 5 of the audit list: M6 and the unit test in M4. Left: the double log line,
the raw abort message during upload, and the shared temp folder in the backup test.
