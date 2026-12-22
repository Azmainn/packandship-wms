# Review, local/invite-notice, 2026-12-22

**Reviewed by**: Fable 5.2, fresh context, no build conversation (author on Opus 5.6)
**Scope**: 26 files, `local/invite-notice` vs `origin/main` (merge base `95ad265`, two commits; the first is docs only)
**Verdict**: Changes requested

## Summary

The change records each blocked invite as `invite.blocked` audit rows after the answer, sends the "you already have an account" mail after the answer, and shows admins a "Blocked invites" section read from those rows through `GET /api/v1/invites/blocking`. The privacy of the write and the read is sound: I found no way for a client role to read anything new, and the tests for it are real. One thing is not done: the speed fix is only partly true. A blocked answer is still about 2.4 ms (about 30%) slower than an "already has an account" answer, and the spec, spec 0004 and `AGENTS.md` now say the speed tells nothing. One gap in the approved rule also needs the owner: a client blocked by an invite that already names it is never shown, even when that invite has expired.

## Major

### The speed fix is incomplete: a blocked answer is still measurably slower, `apps/api/src/invites/invite-sender.ts:95`

**Problem**: The mail wait is gone (lines 102 to 115), but the two "sent, nothing created" answers still do different database work. The account case returns right after the user lookup (`#reusableInvited`, line 276). The blocked case goes on to update the user, call `app.auth_set_invited_name`, revoke, insert the invite, hit the unique index and roll back (lines 277 to 312, caught at 337 to 345). That is five more statements.

Measured on a copy of this branch (real API in process, local Postgres 16, 400 rounds with the three cases in rotating order, first 30 dropped, two runs):

| Case | p10 | p50 | p90 |
|---|---|---|---|
| Blocked by another client's invite | 8.1 to 8.7 ms | 9.8 to 10.2 ms | 13.3 to 13.5 ms |
| Has an account, same org | 6.0 to 6.5 ms | 7.4 to 7.7 ms | 9.7 to 9.9 ms |
| Has an account, another org | 5.5 to 5.9 ms | 6.9 to 7.0 ms | 9.1 ms |

The gap is the same with the audit write removed, so it does not come from this change's write (AC-2 holds). It comes from the rolled back transaction, which was there before and was hidden behind the much larger mail wait. The direction has flipped: before, the account case was slower by one mail call; now the blocked case is slower by about 2.4 ms.

**Why it matters**: The owner approved "Build with speed fix", and `rationale.md` says no client role may work out the block from "how long the answer takes". The spec summary and Consequences, spec 0004 line 120 and `AGENTS.md` line 42 now state that the speed tells nothing. That is not what the code does. A client admin who interleaves tries for a target email with tries for their own email (a known account) can compare the two. It is slow to use: 5 tries an hour per address and client, 30 an hour per sender, each blocked try is now recorded and shown to admins with its count, and each account try mails that account. So this is a weak signal, not an open door, and the branch is strictly better than `main`. But the stated goal is not met and the docs claim it is, so the next person will treat the channel as closed. AC-4 as written passes; its test only proves the mail is not awaited. The verify note says real answer times were not proven; they are now, and they differ.

**Suggested fix**: Pick one, and put the measurement in the verify note either way.
1. Give both "nothing created" answers a floor: in `InviteSender.send`, note the start time, and in both `return null` branches wait until a fixed time after it (well above the slowest database path, for example 200 ms) before returning. No migration. Test it with a clock: both cases resolve at the floor.
2. Decide before writing: after the user row is locked, ask through a small `SECURITY DEFINER` function whether an open invite exists that this scope cannot see, and return the blocked result there, without the update, insert and rollback. This needs a forward only migration and the two key review, and leaves one statement of difference.
3. If the owner accepts the remaining gap: record it under Consequences in spec 0010 with the numbers, and correct the three sentences that say the speed tells nothing (spec 0010 summary and Consequences, spec 0004 line 120, `AGENTS.md` line 42). This is an owner decision, not the builder's.

## Minor

### A client blocked by an invite that already names it is never shown, even when that invite expired, `apps/api/src/invites/blocked-invites.service.ts:34`

**Problem**: The rule drops every try whose client is among the open invite's clients. That follows AC-5 and AC-6 exactly, so the code is right by the spec; the gap is in the rule. Tried on a copy of the branch: an admin invites X for C1 and C2 (the remedy the section itself proposes: "invite the person yourself with every client they need"). The C1 client admin cannot see that invite (`GET /invites` does not list it; resend and revoke answer 404). Their next invite for X answers `201 sent`, sends no mail, writes an `invite.blocked` row, and `GET /invites/blocking` returns no item. The same after the invite's `expires_at` has passed: two rows, still no item.

**Why it matters**: This is the case the spec set out to end ("nobody can see it"), reached by following the notice's own advice. With an expired multi client invite the email is stuck, the client believes a mail went out, and no admin is told. With a live one the client admin also cannot resend to a person who lost the mail, and the role they asked for is silently not the role the person gets.

**Suggested fix**: Ask the owner, since it changes AC-5 and AC-6. One option: also count a try when it happened after the open invite was created (`a.occurred_at > i.created_at`), whatever its client, so "tried again since" shows; `rationale.md` rejected a pure date rule because a resend by the holder would wipe it, but an OR of the two rules keeps the old tries. A smaller option: count tries of an included client only when the open invite is expired. Whichever rule stands, pin it with a test; today no test has a blocked try from a client the open invite names when the try comes after the invite.

### "One row per distinct client" is untested, `apps/api/src/invites/invite-sender.ts:216`

**Problem**: Replacing `new Set(input.clientIds)` with the plain list leaves all nine tests in `blocked-invites.e2e.test.ts` green. `inviteInputSchema` does not remove duplicates, so a try with `clientIds: [c1, c1]` would then write two rows and show "2 times" for one try.

**Why it matters**: AC-1 says one row per distinct client. The count is what the admin acts on, and it is the only abuse signal for the finding above.

**Suggested fix**: In the AC-1 test, name one client twice and expect one row for it.

## Nits

- `apps/web/app/(app)/users/invites/blocked-invites.tsx:62`, with `page.tsx:16`: Resend and Revoke are shown to anyone with `audit.read`, while the Sent list asks for `invites.manage`. Both are admin only today; pass `canManage` down so the two cannot drift.
- `apps/api/src/invites/blocked-invites.service.ts:31`: `kind = 'invite'` is already implied by `cardinality(client_ids) > 0` (constraint `invites_recovery_grants_nothing`), and removing it fails no test. Harmless and it matches the spec's SQL; a word in the comment would stop the next reader from looking for the missing test.
- `apps/api/src/invites/invite-sender.ts:226`: the failure line carries only the error name, which for a wrapped Postgres error says nothing. The SQLSTATE (no personal data) would tell a refused policy from a lost connection. A lasting failure here makes the section silently empty, so this line is the only sign. AC-2 says "action and error name only", so this needs a one word spec change.
- `apps/web/app/(app)/users/invites/blocked-invites.tsx:73`: the key `["invites", "blocking"]` sits in the slot where `usePagedList` puts the page cursor (`["invites", cursor]`). It cannot collide with today's cursors, and the shared prefix is wanted; a third segment would make that plain.
- `apps/web/app/(app)/users/invites/invite-actions.tsx:14`: each row now holds its own "resending" state, so Resend on two rows can run at once; before, one resend disabled the others. Harmless, but it is a change in behaviour the commit does not mention.
- `docs/specs/0006-audit-log-outbox-queue/index.md:153`: the new follow-up line is an unticked box for work this branch finished.

## Strengths

- The write is private by construction: the row is written in the caller's own scope, the insert policy pins org, client and actor, and the select policy returns nothing outside an all clients scope. The AC-8 test compares `/invites`, `/users` and `/invites/options` for both client admins before and after, and both get 403 on `/invites/blocking` and `/audit`.
- The "after the answer" tests are honest: the answer is asked for while `audit_log` is locked and while the mailer never settles. Awaiting the audit write or the mail in a copy made them fail. Dropping the "client not in the invite" rule or the `cardinality` rule also failed a test.
- The background write does not slow the answer: timings were the same with and without it.
- No migration and no stored state: the notice ends by itself on accept, revoke or a wider invite, each covered by a test, and `InfraModule` waits for background work before it closes the database.
- The classification is tight: `pendingElsewhere` now needs a found user in the same org, so the audit target is always a user of the caller's org, and same client races are serialised by the user row lock, so they write no false rows.
- The tab class fix is the right one (a server component cannot read a value from a `"use client"` file), and `AGENTS.md` now says so.

## Test coverage

Run by me on this branch: `npx vitest run src/invites` 9 passed; `auth-rules`, `policy` and `audit` e2e files 56 passed; `packages/shared` 14 passed; web unit tests 390 passed; `tsc --noEmit` clean for api, web and shared; ESLint and Prettier clean on the changed files. Not run: `pnpm e2e` and the full `pnpm run ci`, because a browser run was using this worktree's build and ports; AC-9 rests on the verify note and on reading `apps/web/e2e/blocked-invites.spec.ts`, which covers the admin view, the client admin making no request to the route, Resend, Revoke, a failed load and axe.

Covered well: AC-1 to AC-8, the six roles on the new route (`policy.e2e.test.ts`), a second org, truncation at 50, the blocked resend. Not covered: equal answer times (the Major above; no test can show it today because they are not equal), duplicate client ids in one try, and a try from a client the open invite already names.

Process notes, not findings: the spec names invites and the audit registry as two key paths, and the new scope row has no two key tick, so the PR needs the second person. The worktree also holds an uncommitted change to `docs/learn/phase-0.html` that is in neither commit and was not reviewed.

## Answers (22 Dec 2026)

- **Major, speed**: fixed with option 1. A client user's answer that created nothing comes 250 ms after the work began (`NOTHING_CREATED_MS`, spec 0010 A1). Measured again, 80 rounds each in alternating order, p10 / p50 / p90: account 257.29 / 258.54 / 259.93 ms, blocked 257.01 / 258.41 / 260.42 ms. A test fails without the wait.
- **Minor, client named by an invite it can't see**: fixed (spec 0010 A2). A try made after the open invite shows, whatever its client; a resend answers it. Tested.
- **Minor, one row per client**: the AC-1 test now names one client twice, and fails without the `Set`.
- **Nits**: the section's buttons now also need `invites.manage`; the failure line carries the SQLSTATE; the comment on `cardinality` names recovery invites; the spec 0006 line is ticked. Left: the query key (the shared prefix is wanted and cannot collide), and Resend on two rows at once (two different invites, harmless).
- **Process**: the two key review of this change goes with feature 6's (Ayaz), as the scope row now says.

## Recheck (22 Dec 2026, commit 16f65a9)

**Rechecked by**: Fable 5.2, same reviewer, changed lines only
**Verdict**: Approve with nits. The Major and both Minors are fixed; nothing the fixes touched is broken. One small thing is left to write down, and one to tell the owner.

**The fixed answer time (A1), `apps/api/src/invites/invite-sender.ts:95`**: fixed. Measured again on a copy (220 rounds, three cases in rotating order, first 20 dropped):

| Case | p10 | p50 | p90 | mean |
|---|---|---|---|---|
| Blocked by another client's invite | 256.76 | 258.17 | 259.69 | 258.41 ms |
| Has an account, same org | 256.68 | 258.20 | 259.73 | 258.24 ms |
| Has an account, another org | 256.70 | 258.03 | 259.52 | 258.15 ms |

The medians are within 0.2 ms and the means within 0.3 ms, which is the noise of this measurement; the 2.4 ms gap is gone. An admin's same request took 8.8 ms, so staff do not wait. The wait starts after the transaction has ended, so it holds no connection and no lock, and the limits (30 an hour per sender) bound how many requests can sit in it. Removing the wait from either branch fails the new AC-4 test.

**Left open, Minor, to record in A1**: the wait hides the answer's own time, not what another request sees. A real invite sent at the same moment by the same client user waits on the same per client lock, and on a copy it took 19.2 ms (p50) beside a blocked try and 17.5 ms beside an account try (alone 16.4 ms; 130 rounds each, memory mailer). In production each such sample costs a real invite and mail, the mail call adds far more noise than 1.7 ms, and the 5 an hour per address limit still applies, so I would not hold the merge for it. Add one sentence to A1 next to the "database slower than 250 ms" limit, so nobody reads the channel as fully closed.

**The new counting rule (A2), `apps/api/src/invites/blocked-invites.service.ts:35`**: fixed, and it matches the amended AC-5 and AC-6. Both queries share the condition, so the count and "last" agree with the list. `occurred_at` and `created_at` both come from the database clock, and a blocked try can only be written after the invite that blocked it was committed, so the comparison cannot miss a real try. Dropping the date half fails the new AC-6 test; dropping the client half fails six tests. The section's wording and the spec's SQL were updated to match.

**The rest**: the AC-1 test now names a client twice and fails without the `Set`. The buttons need `invites.manage`. The failure line carries the code and the test pins it (`P0001`); note that `pgError` returns any string `code` in the cause chain, so a Node code such as `ECONNRESET` can appear there too, which is fine and holds no personal data. The spec 0006 line is ticked. The study guide line for the new route (`docs/learn/phase-0.html`), uncommitted at the first review, is now in this commit and is correct.

**Nits**:
- `docs/specs/0010-blocked-invite-admin-notice/rationale.md:71` and `index.md:132` still say "the rule looks at the client, not the date". Since A2 it looks at both.
- `apps/api/src/invites/blocked-invites.e2e.test.ts` (new AC-4 test): it proves each case waits at least the floor, not that the two are equal. That is the right trade against a flaky test; the numbers above are the proof of equality, so keep them in the verify note.

**For the owner**: A1 follows the approved "speed fix". A2 changes AC-5 and AC-6, which the owner approved, and the spec records it as "from the review" with no owner go. It should be named in the report so the owner can confirm or reverse it.

**Run by me on 16f65a9**: `src/invites`, `auth-rules`, `policy` and `audit` e2e files, 67 passed; `tsc --noEmit` clean for api and web; ESLint and Prettier clean on the changed files. Not run: `pnpm e2e` and the full `pnpm run ci` (the browser run was using the build and the ports), so the browser test after the wording change rests on the verify note.

Both nits on the spec text and the sentence for A1 are done.
