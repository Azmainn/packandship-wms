# Review, claude/amazing-johnson-9i79af, 2026-12-22

**Reviewed by**: Fable 5.2, fresh context (author on Opus 5.6)
**Scope**: 28 files, branch vs `origin/main`. Three commits (`d9d39ed`, `7b3887d`, `2efb8e3`); the branch moved twice during the review and this file describes `2efb8e3`.
**Verdict**: Approve with nits

## Summary

The change adds a free staging setup on Render: one image holding both apps, a start step that migrates and then replaces itself with a small bash supervisor, a first admin invite driven by two typed values, and one advisory lock around the pre deploy steps (which the paid setup now uses too). I found no blocker and no major. The pieces the prompt asked about hold up when exercised: `start.sh` gave the right exit code in all eight signal and crash cases I ran, the "stays free" rules fail when the Blueprint is changed to a paid plan, automatic deploys, an open database or another Dockerfile, and the paid files are untouched. What is left is five minors: an acceptance criterion rewritten in the build commit, a memory proof that is skipped without saying so on some hosts, two places where the runbook can strand a non developer, one lock message the spec promised and one path does not give, and two start paths with no automated proof.

## Minor

### AC-22 was rewritten in the commit that builds it, `docs/specs/0007-environments-deploy-pipeline/0007-free-staging.md:43`
**Problem**: The build commit changes the approved criterion from "at or below 450 MB (`memory.peak`)" to "`anon` in `memory.stat` at or below 400 MB" (also lines 137 and 210). The spec gives the technical reason (the peak counter includes file cache), and the reason is sound. But nothing in the spec or the verify record says the owner or the spec writer agreed to the new bar, and the verify record (`docs/reviews/2026-12-22-free-staging-verify.md`, row 22) records only the heap readings, not the container number the criterion is about.
**Why it matters**: A criterion changed by the builder to what the build can meet is the one kind of change `CLAUDE.md` says must wait for the owner. `anon` also leaves out kernel memory and the program files both Node processes need in memory, so 400 MB of `anon` is not the same promise as 450 MB in total. The real guard is `oom_kill 0`, which is still asserted.
**Suggested fix**: Add one dated line to the spec saying the criterion was changed during the build and why, name it in the report to the owner, and put the measured number in the verify record (CI on `7b3887d` printed "at most 197 MB in use, of 512", with the sign in limit still on; take the number from the run on `2efb8e3`).

### The memory proof is skipped without a word where the cgroup file is missing, `deploy/free/ci-check.sh:120`
**Problem**: The whole block that asserts AC-22 (a reading exists, `anon` at or below 400 MB, `oom_kill 0`) sits inside `if [ -f "$group/memory.events" ]`. Where that file is absent (cgroup v1, or a path the script computes wrongly), the script prints nothing and goes on to "all good". Line 119 now also swallows the sampler having died for the same reason. The last commit removed the two checks that used to stand outside the block (`State.Running` and `State.OOMKilled` after the load), so on such a host nothing about memory is asserted at all.
**Why it matters**: On GitHub's runners the file exists and the block ran (the log shows the "at most ... MB" line), so today the proof is real. But a runner image change or a path change would turn AC-22 into a check that cannot fail, with a green tick. The previous PR on this branch was about exactly that kind of check.
**Suggested fix**: Fail when the file is missing and `CI` is set; elsewhere print a clear "memory check SKIPPED" line. Put the `OOMKilled` check back outside the block, it costs one line.

### Two runbook steps can strand a non developer, `docs/runbooks/staging-free.md:19`
**Problem**: (a) Step 2.1 says to search the log for `first-admin`; the link is on the next line, which does not contain that text. If Render's log search shows only matching lines, the reader sees "invite link follows" and no link. (b) Line 31 says "Change `FIRST_ADMIN_EMAIL` under Environment and save. The service restarts". With automatic deploys off, a save that does not also deploy changes nothing, and the old link keeps working. (c) Line 39 uses `<address>` without saying where the address is found. (d) Line 20 says nobody can reset the only admin, but not what to do then (the spec's answer is to start again, section 5 A). (e) For a lost link the spec also names "wait 7 days until it expires"; the runbook offers only a different address, which makes the owner an admin under an address they may not want.
**Why it matters**: AC-24 is that a person who is not a developer can become the first admin. (a) and (b) are on that path. I could not open Render from here, so both are stated as risks, not as observed failures; the verify record also says the Render steps have not been walked yet.
**Suggested fix**: Tell the reader to search for `/invite#` (the link line itself). Name the exact button that saves and deploys, and say that the new link appears only after the service has started again. Add where the address is shown, one line pointing a locked out admin to section 5 A, and the "or wait 7 days" option. Correct all of it on the first real walk.

### A lost lock connection while waiting is not reported as the deploy lock, `packages/db/src/migrate.ts:55`
**Problem**: AC-17 says a run that loses the lock's connection fails with a message that names the deploy lock. That holds once the lock is held (line 66). While the run is still waiting for the lock, only error code `55P03` is renamed; any other failure is passed through as it comes. I ended the waiting session by hand and the run reported "terminating connection due to administrator command", with no mention of the lock.
**Why it matters**: This function stays after the free files are deleted and now wraps the paid pre deploy step, production later included. A failed deploy whose message does not say "deploy lock" sends the reader to look for a migration problem. The paid runbook (`docs/runbooks/deploy.md`) also has no line for either lock message.
**Suggested fix**: Wrap every failure of the lock query that is not `55P03` in a "deploy lock: connection lost while waiting" error with the cause attached, add that case to `deploy-lock.test.ts`, and add two lines to `deploy.md`: what the two messages mean and that running the deploy again is safe.

### Two start paths have no automated proof, `apps/api/src/deploy/free-start.ts:163`
**Problem**: `main()` (the order of the steps, exit 1 before any port opens when a step fails, the hand over) is run only by the CI image check, and only on the path where everything works. AC-15's "a failing start step exits non zero before any port opens" is asserted nowhere. In `deploy/free/start.sh` the CI check covers a stop request and the API dying once both apps are up; the API dying or hanging while it starts (lines 53 to 60), the web app dying, and an app that ignores the stop request are not covered.
**Why it matters**: These are the error paths, and a wrong exit code there means Render keeps a broken container or kills a good one. I ran the committed script against stand in processes for eight cases (API dies while starting, stop request during the start, stop request with both up, API killed, web killed, API dies right after its port opens, web ignores the stop request, API ignores the stop request) and every exit code and clean up matched AC-18, so this is a gap in proof, not a bug. With the files due for deletion in a few weeks I rate it minor, not major.
**Suggested fix**: One more case in `ci-check.sh` is enough: start the image with a wrong owner password, expect a non zero exit code and nothing listening on port 10000.

## Nits

- `apps/api/src/deploy/free-start.ts:110`, the revoke writes the `invites` table directly, a second copy of `InviteService.revoke` without its `accepted_at is null and revoked_at is null` guard on the update; an accept landing between the select and the update would leave a row both accepted and revoked. Add the guard.
- `deploy/free/ci-check.sh:47`, the heading still says "only what Render gives", but the container now also gets `AUTH_RATE_LIMIT=false`. Say so in the heading.
- `deploy/free/ci-check.sh:73`, if `hostname -I` prints nothing the "refused from outside" check passes without testing anything. Fail when `outside` is empty.
- `deploy/free/ci-check.sh:30`, the health poll has no `-m`, so one hung connection can outlast the 180 second budget.
- `scripts/check-render-yaml.mjs:41`, the free rules apply only when the file is called exactly `render.free.yaml`; a renamed file would skip them silently.
- `deploy/free/start.sh:41`, when `fail` runs before any app has started, `wait` has no process id and waits for the 15 second timer itself.
- `packages/db/src/migrate.ts:65`, the final `select 1` has no time limit; on a half open connection it can hang for minutes.
- Not from this change: the paid API image still carries `node_modules/@pns/*/src` (its prune and its CI check look only at the top level `src`). The free Dockerfile fixes this for itself at line 19; the paid one could take the same line.

## Strengths

- The hand over replaces process 1 and its environment in one call, and the CI check reads `/proc/<pid>/environ` of every process from outside the container, after first proving it can find the API's own login there. That is a check that can fail.
- `start.sh` is short and correct on the awkward cases: a stop request during the start loop is not lost, a child that had already exited is still noticed by `wait -n`, and a child that ignores the stop request is killed after 15 seconds.
- The "stays free" rules fail under mutation: a paid database plan, a paid web plan, automatic deploys, an open or missing allow list, a pre deploy command and another Dockerfile each gave exit 1.
- The lock tests cover the three cases that matter (held too long, connection lost after the work, the work's own error), and the two runs at once test uses a really empty database.
- Nothing changed for the paid setup by accident: `render.yaml`, both existing Dockerfiles and `.dockerignore` are byte for byte the same; the only behaviour changes are the lock (intended, AC-17) and the optional `LISTEN_HOST`, which keeps the old call when unset.
- No secret or email value reaches a log line in the paths I read; the CI failure output hides the invite token.

## Test coverage

Ran here: `free-start.test.ts`, `predeploy.test.ts`, `bootstrap.test.ts` (19 pass) and `deploy-lock.test.ts` (3 pass) against the local Postgres; `check-render-yaml.mjs` on both Blueprints and on seven mutated copies; the committed `start.sh` against stand in processes, eight cases. CI on `7b3887d` was green including the image check (ready after 57 seconds, at most 197 MB, exit 0 on stop, exit 1 when the API dies). CI on `2efb8e3`, which turns the sign in limit off so that all 200 sign ins do the password work and must answer 401, was still running when this was written; its result decides whether the stricter load check is stable at 0.1 CPU.

Covered: the lock (timeout, lost connection, error pass through, two runs at once), the first admin rules on a real database (needed, open invite, expired, active admin, corrected address with its audit row, two at once, a failing command), the address default, the handed over environment, `LISTEN_HOST` set and unset. Not covered: `main()` of the start step on a failing step, the start loop's failure paths in `start.sh`, a lock connection lost while waiting, and the runbook's Render steps (to be walked when staging is created).

## After the review

All five minors fixed: the changed AC-22 text carries a dated note and is named in the report to the owner; the memory check fails in CI when it has no numbers; the runbook searches for `/invite#`, says which save deploys, where the address is, and what a locked out admin does; every failure while waiting names the deploy lock (with a test); CI starts the image with a login that fails. Of the start paths still without automated proof, the reviewer ran eight cases by hand and all were right. Nits fixed: the invite revoke guard, the heading, the empty address, the health poll limit. Left: the file name rule, the 15 second wait when nothing has started, the final `select 1` without a limit, and the paid image's extra source files (paid image: audit PR 5).

## Reviewer's follow up on `21a39c9`

Read by the same reviewer (Fable 5.2), fixes only, not a second full review. The five minors are answered as the section above says: the lock message and its new test (`deploy-lock.test.ts`, 4 pass here), the guarded revoke (`free-start.test.ts`, 9 pass here), the memory check that fails in CI without numbers, the runbook lines, the dated note on AC-22, and the failing start case in `ci-check.sh`. The verdict stays Approve with nits.

Still open:
- The image check has not passed in CI in its present form. The last green run was on `7b3887d`, before the sign in limit was turned off; the run on `2efb8e3` was cancelled before that step. So "all 200 sign ins answer 401 at 0.1 CPU" and the new failing start case are unproven until the run on `21a39c9` finishes. Do not merge before it is green, and put its memory number in the verify record.
- `deploy/free/ci-check.sh:153`, the failing start case accepts any exit 1. A missing variable would pass it as well as the wrong login it means to test. Also check that the output names the database login. Nit.
- `packages/db/src/migrate.ts:58`, every failure of the lock query other than the timeout now reads "connection was lost while waiting", also one that is not a lost connection (the cause is attached, but `predeploy.ts` prints only the message). Nit.
- The runbook's Render steps (log search, which save button deploys, day 25) are still unwalked; the first real walk corrects them.
