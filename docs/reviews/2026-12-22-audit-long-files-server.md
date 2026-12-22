# Review, local/audit-5 (commit e887ae3), 2026-12-22

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6, per the commit trailers)
**Scope**: 27 files, `local/audit-5` against its merge base with `local/audit-4-fix` (`7748840`), five commits, server side of "PR 5: long files, tests and CI". The web half is on another branch and is not reviewed here.
**Verdict**: Approve with nits

`local/audit-4-fix` gained a commit while I was reading (`7b0cba3`, a verify note). A two dot diff now shows that note as deleted; this branch never touched it. Everything below is against the merge base.

## Summary

The two splits are careful. Every answer, status code, lockout count, code reuse rule, limit and audit row is the same as before, and the Better Auth options block is byte for byte the old one. Two things did change that the commits call a pure refactor: four audited security events now reach the audit log through a second lookup by email that nobody intended (same rows today), and `revoke` and `resend` lost their own permission check (the route's `@Can` still guards them). The rest is sound: the checksum fix is safe, and the three new tests I tried to break all fail for the right reason. Six minors, none of them blocking, and a few nits.

No rule in `CLAUDE.md` is broken. No migration, schema, ledger, order, label or pricing code is touched, no endpoint is added, and tenant scopes are passed exactly as before.

## What I ran

All in my own worktree of `e887ae3` under the scratchpad, removed afterwards. Nothing in `audit5` was changed except this file.

- Typecheck (turbo, 12 tasks), knip, the script tests (6), ESLint and Prettier on every changed folder: all pass. I did not run `pnpm run ci` as one command, and I did not run the web unit tests.
- Tests: API 27 files, 241 tests; worker 4 files, 27 tests; db 10 files, 94 tests. All pass.
- `pnpm e2e` under the shared lock: 68 passed.
- Old against new, three ways: read side by side; a diff of the two as sets of trimmed lines; exact diffs of the regions that moved. Result in the next section.
- A probe in `hooks/audit.ts` that recorded which path each audit call took (M1).
- Thirteen one line mutations of `hooks/before.ts` and `hooks/after.ts` against the auth, audit, users and invites tests. Twelve were caught. See "Test coverage".
- The new tests, each against the code with its fix taken out: the S3 store without the two checksum settings fails (the stored bytes differ); the relay without its lost connection handler fails (uncaught exception); the auth audit made to rethrow fails (sign in answers 500).
- The new relay test four times, and the audit, auth rules and two new deploy test files three times: no flake.
- `check-render-yaml.mjs`: passes for `render.yaml` and `render.free.yaml` (through this session's proxy); with an unreachable host it tries three times, takes 15 seconds and exits 1.
- A probe of `Database` with one idle connection cut from outside (M4).
- Not run: `deploy/free/ci-check.sh` and the images job (no Docker here), anything on Render or R2. There is no verify file for this round, so nothing proved in the running app is on record.

## Did the splits change behaviour?

### `auth.ts` into `auth.ts` and `hooks/`

| Area | Answers, counts, rows | What differs inside |
|---|---|---|
| Options: reset mail, rate limits, cookies, session create hook, allow list, `createAuth` | Same | Nothing. The block (old 295 to 412, new 72 to 189) and `createAuth` are identical |
| Session rules on signed in routes (`checkExistingSession`) | Same | Nothing |
| Sign in: locked check, count on 401, clear on success without two factor, audit rows, failed row written after the answer | Same | Nothing |
| Two factor step: locked check, code reuse (409), `trustDevice: false`, count on 401, clear on success, sign in row only for the sign in step | Same | The session is read once, not twice. An error other than 401 no longer reads the pending cookie. The enrollment row goes through the email lookup (M1) |
| Password reset: breach check only with a live token, audit row, older links ended | Same | The token is read once, not twice (OB-13 asked for this) |
| Password change: breach check only when signed in, other sessions ended, audit row | Same | The audit row goes through the email lookup (M1) |
| Two factor enable, disable, new backup codes | Same | Enable no longer remembers a value nothing read. The disable and backup code rows go through the email lookup (M1) |
| Log lines | Same events | `audit.write_failed` after a failed email lookup now names the action and error; it was an empty object |

The map of what the before hook learned is now one per module, not one per Better Auth instance. It is keyed by the request object, so nothing can cross.

### `invite.service.ts` into rules, errors, sender, accept and manage

| Area | Result |
|---|---|
| Limits: 5 mails per address, 30 per client user per hour, 50 open links, the lock per client | Identical statements |
| Who may invite which role (`authorize`), the name rule, scope checks | Identical |
| Writing the invite, the retry on a new email race, "pending elsewhere", the existing account notice | Identical. `send` lost its `kind` argument; all three callers passed `"invite"` |
| Accept and preview | Identical, apart from the `isRefusedByAuth` helper |
| Recovery and two factor reset | Identical. `resetTwoFactor` now returns `string`, not `string or null`; it never returned null |
| Revoke and resend | **Changed**: the service's own permission check is gone (M2) |
| List and options | Identical |

## Minor

### M1. Four security events are found again by email, because the remembered user is the whole session user, `apps/api/src/auth/hooks/audit.ts:30`

**Problem**: `audit()` takes "an id pair or an email" and tells them apart with `"email" in who`. The before hook remembers `me`, which is Better Auth's session user: it has `id` and `orgId`, and also `email`, `name`, `image` and the rest (`hooks/before.ts:113`, `:144`, `:163`, `:169`). The cast in `signedIn` hides that from TypeScript. So for `user.two_factor_enabled`, `user.password_changed`, `user.two_factor_disabled` and `user.backup_codes_regenerated` the audit takes the email branch and runs a second query on the auth login. The old code wrote these rows straight from the two ids. My probe, over the audit and auth rules tests: all 17 of these calls took the email path, with keys `createdAt,email,emailVerified,id,image,name,orgId,twoFactorEnabled,updatedAt`.

**Why it matters**: Today the rows are the same: the email is unique, compared without case, and the lookup returns the same user. But the audit of "someone changed a password" or "turned two factor off" now depends on a read that was not there before, and if that read finds nobody the row is dropped with no log line (`audit.ts:31`). The comment on `AuthUserRef` ("ids only") is not true of what is stored, and the map now holds emails and names that it was written not to hold. This is the one place where the split is not a pure move.

**Suggested fix**: Remember only the two ids (`{ id: me.id, orgId: me.orgId }`), as the old code did. Make `audit()` tell its two inputs apart by something that can't overlap: check for `id` first, or take the email form through a second, named function. Add a small test of `createAuthAudit` with an object that has both.

### M2. Revoke and resend lost their own permission check, `apps/api/src/invites/invite.service.ts:181` and `:202`

**Problem**: The old `revoke` and `resend` began with `#assertManager(actor)` (`can(actor.role, "invites.manage")`, else 403). Both calls and the method are gone. `authorize()` in the same file keeps the same check, with the comment "this guards direct callers" (`:50`). The commit is a refactor and says nothing about it.

**Why it matters**: Over HTTP nothing changes: both routes carry `@Can("invites.manage")`, and the API won't boot with a route that has neither `@Can` nor `@Public`. But the second line of defence for a direct caller (a job, a script, a later service) is gone from two of the three write paths, on a rule 10 path, without a decision on record. Spec 0005 AC-7 does ask for handwritten role checks to leave this file, so removing it may well be right; then it should be removed on purpose and from `authorize()` too.

**Suggested fix**: Decide once and make the three paths agree. Either put the check back on `revoke` and `resend`, or drop it from `authorize()` as well and say so in the commit and the work list.

### M3. The free image check now runs its load at 2 processors; the spec says 0.1, and the change has not been run, `deploy/free/ci-check.sh:74`

**Problem**: After the first `/healthz` the script raises the container from `--cpus=0.1` to 2. Spec 0007 (free staging) AC-22 reads "Run with 512 MB of memory, no swap and 0.1 CPU ... stays at or below 400 MB under load", and its test list gives `--cpus=0.1` for the whole run. The spec was not changed. The reason in the comment ("more load at once is the harder memory test") is not measured anywhere, and the script cannot run in these sessions, so this line has not been executed.

**Why it matters**: The 200 sign ins and 100 pages are the memory proof for a container that really has a tenth of a processor. At 2 processors the load ends in seconds, and the reading is taken once a second, so a short peak is easier to miss. Requests are capped at 10 at a time either way, so the claim may be right, but nothing shows it. If it is wrong, CI stays green while free staging is killed for memory. Small stakes (made up data, a temporary setup), but it is an acceptance proof in a two key path.

**Suggested fix**: Either keep 0.1 for the memory step and raise it only for the steps after it (restart, stop, kill), or keep the change and record it: one CI run that prints the peak at 0.1 and at 2, and AC-22 and the test list in the spec updated to match. Check the first CI run of this branch either way.

### M4. The new worker log line loses its text, and one lost connection is reported twice, `apps/worker/src/worker.ts:111`

**Problem**: The new line is `logger.error("worker database connection lost", { message: error.message })`. Both loggers the worker gets build the line as `{ message, ...meta }` (`apps/api/src/infra.module.ts:54`, `apps/worker/src/main.ts:10`), so the `message` in `meta` replaces the text. What is written is only Postgres's own sentence, for example "terminating connection due to administrator command". Three older lines have the same fault (`worker.ts:75`, `:164`, `relay.ts:150`), so the four can't be told apart in the log. Separately, `surviveLostConnections` gives the same callback to the pool and to each client (`packages/db/src/database.ts:71-72`); I cut one idle connection and the callback ran twice.

**Why it matters**: OB-25 was "these errors are swallowed with no log line". The line now exists, but in production (the worker runs inside the API) it does not say which of four connections broke, and a Postgres restart writes two lines per idle connection, up to 26 for the API's two pools.

**Suggested fix**: Name the field `error` in all four lines, as the API's own "database connection lost" line already does. For the double report, either accept it and say so in the comment, or report once per client. The relay test can assert the text it expects.

### M5. The work list still says "next" for what this branch did, `docs/reviews/2026-12-22-phase-0-audit.md:97`, `:100`, `:102`

**Problem**: The list is "the one work list" and "each change to it goes in the pull request that does the work". The rows for OB-13, OB-14 and FB-19 (the two splits), FB-21 (the failed audit write and backup tool tests) and OB-23 and OB-25 still read "next". The OB-18 row (`:99`) lists what was not done but leaves out three things the finding asked for: the browser tests as their own job, copying manifests before source in the Dockerfiles, and pinning `postgres:16` by digest. From OB-14, the one "issue and mail" helper was not made (`send` and `sendRecovery` still each build the link, mail it and mark it sent) and `resetTwoFactor` still only forwards; from FB-21, the test of a cron made job arriving under `pns_app` was not added. None of that is recorded.

**Why it matters**: The next reader can't tell what is done, what was decided against and what is still owed. That is what the list is for.

**Suggested fix**: Set each row to its real state, server part and web part named separately where they are on different branches, and give the reason for each item left out.

### M6. The shut down fix has no test, `apps/api/src/infra.module.ts:72` and `apps/worker/src/worker.ts:199`

**Problem**: The commit says "shut down always closes the database". No test makes `worker.stop()` or `boss.stop()` reject and checks that the database was closed. The retry in `check-render-yaml.mjs` has no test either; I checked it by hand.

**Why it matters**: Both are a few lines and read correctly, so this is small. But it is error handling, added because the old code got it wrong, and nothing would notice if a later edit put the close back inside the `try`.

**Suggested fix**: One worker test that starts a worker whose relay or queue fails to stop, and asserts the consumers' pool is ended. Move the fetch with retries into `render-yaml-rules.mjs`, or a small module beside it, so `pnpm test:scripts` can cover it with a fake `fetch`.

## Nits

- `apps/worker/src/worker.ts:199-204`: if `relay.stop()` rejects, `boss.stop()` is skipped and its connections stay open. Give each its own `try`/`finally`.
- `apps/api/src/audit/audit.e2e.test.ts:178`: the failed sign in row is written after the answer, most likely after the `finally` has given the grant back, so that line does not test a failed write. Wait for the background work before the `finally`, or drop the line. The denied and sign in lines do the proving.
- `scripts/check-render-yaml.mjs:24`: the message is only "fetch failed"; print `e.cause?.message` too, so a DNS failure and a timeout read differently.
- `deploy/free/ci-check.sh:74`: `docker update --cpus=2` fails on a machine with one processor, and `set -e` ends the script without the `fail` message and the container log.
- `apps/api/src/scripts/auth-cli.ts:62`: `let link: string | null` can be `string` now.
- `apps/api/src/invites/invite-sender.ts`: at 408 lines it is the new longest file of the area. Fine for now; the shared helper in M5 would shorten it.
- `apps/api/src/deploy/object-store.ts:31`: "that R2 has refused" has no source. Add the link to Cloudflare's note, so the setting isn't removed as folklore later.
- `apps/api/src/deploy/object-store.test.ts:65`: the small server checks only that a signature header is there, not that it is right. The comment already says the real proof is the first backup; fine.
- `packages/db/src/database.ts:27`: `onConnectionLost` is optional and the default still says nothing, so the next `new Database` can swallow the error again. Consider making it required.
- `docs/specs/0001-stack-architecture/index.md` and `0007-environments-deploy-pipeline/index.md` still name MinIO, which is gone. Not from this diff; for `/sync`.

## Strengths

- The splits were done with care where it counts. The options block and `createAuth` are identical to the old file, and accept, preview, recovery and every limit moved without a changed statement.
- The auth tests are a real net for this refactor: twelve of thirteen one line security regressions in the new hook files were caught (trusted device, code reuse, other sessions on a password change, both lockout counts, both locked checks, older links after a reset, enrolling twice, turning off a required second factor, the breach check without a session, the lockout cleared by a password alone).
- Each new test can fail, and for the right reason. The S3 test found a real problem before the first production backup did.
- The checksum change is safe: `backup.ts` reads every backup back and compares its SHA-256, and a refused upload stops the deploy before any migration.
- One `audit()` with one `try` replaces two nested wrappers, and the reset token is read once.

## Test coverage

Covered: the split auth and invite code by the existing API tests (241) and the browser tests (68); the S3 store; the backup tool's key file mode, round trip and refusal to replace a key; a failed audit write on a refusal and on a sign in; the relay after its connections are cut; the `Database` callback when a connection in use is killed.

Not covered: the shut down path (M6); the retry in the Render check (M6); `createAuthAudit` on its own (M1); the API's and worker's new log lines (M4).

One gap is older than this branch and worth one test, since this is the code Phase 1 will copy: a reset with an expired token must not get the breach check (`hooks/before.ts:136`). Taking the expiry test out broke no test. The old file had the same gap.

## What was done (author, 22 Dec 2026)

- **M1** fixed: the hooks remember only `{ id, orgId }`, and `audit()` looks for `id`, so those four rows are written straight from the ids again.
- **M2** fixed: `revoke` and `resend` have the check back; all three paths use one `#assertManager`.
- **M3** kept on purpose, now in spec 0007: the start is timed at the free plan's 0.1 processor, the rest runs with 2. A machine with one processor keeps its limit and says so. Only CI can run it.
- **M4** fixed: the four log lines carry the reason as `error`, so their own message stays; one cut idle connection is told once.
- **M5** fixed in the work list, with what was not done and why.
- **M6** the API's shut down order has a test. The worker's two `finally` blocks and the schema retry have none: small, and each would need a fake of a whole library.
- **Nits** fixed: each worker part stops even if the one before fails; the failed sign in line of the audit test now proves something; the fetch error names its cause; the link to Cloudflare's note; `string` in the auth tool; MinIO out of the specs. Left: `onConnectionLost` stays optional (tests make many databases), `invite-sender.ts` stays one file.
- The gap older than this branch, a reset link that ran out still getting the breach check, now has a test. It fails without the expiry check.
