# Review, phase-1/0024-user-management, 2026-12-28

**Reviewed by**: claude-fable-5-2, fresh context, no build conversation (author on Opus 5.6, per the verify note)
**Scope**: 34 files, branch vs `origin/main` at `792771a` (10 commits, head `b7afb74`)
**Verdict**: Approve with nits

No blocker and no major. Five minors, of which the first is one word to fix and worth taking in this PR.

Nothing was run for this review: every finding comes from reading the diff, the changed files in full, the migrations that hold the policies (0001, 0004, 0005, 0008, 0011), the session guard, `resolveScope`, the invite services and the client commands. The verify note's two "take it out and N tests fail" claims were not repeated.

## Summary

The branch adds deactivate, reactivate and "change role and access" for users, the permission `users.manage`, a DELETE grant and policy on `user_scopes`, the archived client rule for invites, and the Users page menu and dialog. The rules sit in one pure function with a full matrix of unit tests, the service loads people under a lock and saves, and the integration tests hold real locks to prove the races. Tenant isolation, the last admin guard, the widened transaction for a client admin and the DELETE policy all hold up under a hard look. What is left: the user lock is stronger than it needs to be and can deadlock with a client command or a two factor reset; a waiting client admin's client list is not read again; sessions come back to life on reactivation when the person made no request in between; and two audit gaps.

## Minor

### 1. The user lock is `FOR UPDATE`, which can deadlock with a client command and a two factor reset, `apps/api/src/users/users.service.ts:358`

**Problem**: `#lockPeople` locks the target, the caller and every active admin with `FOR UPDATE`. That lock conflicts with `FOR KEY SHARE`, which every insert takes on the rows its foreign keys point to. `audit_log` points to `users` (the actor) and to `clients` (`packages/db/migrations/0005_audit_log.sql:18-19`), and `invites.invited_by` points to `users`. So:

- **Against a client command.** `clients.service.ts:98-111` locks the client row `FOR UPDATE`, and only later writes its audit row (`:411`), which needs a key share lock on the acting admin's user row. A deactivate or reactivate of a person with exactly one client does it the other way round: it locks every active admin first (`:229`), then writes its audit row with that one client (`:258`, `:264`), which needs a key share lock on the client. Admin A archives or edits client C while any admin deactivates a user whose only client is C: each waits for the other. The same holds for a change that moves a person off their only client, because the audit row names the client they had before, which is not among the clients share locked at `:220-228`. The comment at `:218-219` ("Clients before users") is true only for the clients named in the new access.
- **Against a two factor reset.** `invite-sender.ts:160-166` locks the reset person's row, then inserts the recovery invite (`:190-201`, `invited_by` is the acting admin) and the audit row. A user command that has the reset person in its lock set (they are the target, or an active admin) and reaches the acting admin's row first (lower id) waits for the reset, and the reset waits for it.
- **Without any deadlock**, a user command waits for every write an admin has in flight (each holds a key share lock on its own user row until commit), and every admin's write waits for the user command. A deactivate behind a long import by an admin waits as long as the import.

**Why it matters**: Postgres ends one of the two after a second with `40P01`. Nothing in this service retries it (only `skus.service.ts` does), so one request answers 500 and has to be sent again. No wrong data. The window is a few milliseconds, so it is rare; it is most likely in exactly the case where both things are done together, taking a client out of use. The repo treats this class as a defect: `stores.service.ts:26-31` uses `FOR NO KEY UPDATE` on the client for this very reason, and `AGENTS.md` records it.

**Suggested fix**: lock the people with `FOR NO KEY UPDATE`. It still makes two user commands, an invite accept and a two factor reset wait for each other (so the last admin count stays right), and it lets foreign key checks pass, which removes all three cases above. Then add a race test that runs the real archive route (the existing one at `user-management.e2e.test.ts:392-414` archives with a plain `UPDATE`, so it never takes the audit row's lock), and say the lock order for `users` in `AGENTS.md`.

### 2. A waiting client admin's client list is not read again, `apps/api/src/users/users.service.ts:245-251`

**Problem**: after the lock, the caller's status and role are read again, but the clients they hold are not. `auth.scope.clientIds` (set by the guard before the wait) feeds both the rule (`reaches`, `:233-243`) and the transaction's scope (`:209-210`), so row level security agrees with the old list.

**Why it matters**: a client admin whose client was taken away by an admin's save, or archived, while their deactivate waited on the lock still deactivates or reactivates a person of that client. The effect is the same as if their request had arrived a moment earlier, and it is deactivate and reactivate only, so the harm is small. But the check claims to cover "a caller who lost access while waiting", and it covers two of three ways. Two smaller effects of the same gap: a client admin who was *given* a client while waiting (or whose archived client was restored between the guard and `#ownArchivedClients`) can no longer lock their own row, so `caller` is undefined and they hear `401 UNAUTHENTICATED` though they are signed in.

**Suggested fix**: for a caller limited to clients, read the caller's own scope rows under the lock (the caller's row is already locked) and run the reach rule against them; answer `404` when the person is no longer in reach. Add the two tests that are missing for a client admin caller (deactivated while waiting: `401`; moved to client viewer while waiting: `403`): the admin versions exist (`:527-549`), but under a client scope the caller's row is read through `app.user_in_scope`, a different path.

### 3. Reactivating brings old sessions back when the person made no request in between, `apps/api/src/users/users.service.ts:261-269`

**Problem**: deactivate only sets the status. Session rows are deleted by the guard at the person's next request (`session.guard.ts:82-87`). If they make none while deactivated, reactivate makes every unexpired cookie work again, with no sign in and no second factor. The tests show "stays dead" only because they call `/me` between the two commands (`user-management.e2e.test.ts:130` then `:138-140`; `user-management.spec.ts:87-99`).

**Why it matters**: this is what the spec chose ("Sessions end at the person's next request", and the tradeoff under Consequences), so it is not a break of the spec. But the scope row says "deactivating a user ends their sessions", and the dialogs say "can't sign in until someone reactivates them" and "They can sign in again with the password and two factor they had" (`user-actions.tsx:80`, `:89`), which an admin will read as "they must sign in again". An admin who deactivates an account because a laptop was lost, and reactivates it a day later, gives the lost laptop its session back (client sessions live longest).

**Suggested fix**: an owner decision, since the spec made the call. The cheap way needs no migration: after the commit of a deactivate, delete the person's sessions through `db.authDb`, as the guard does at `session.guard.ts:84` (best effort; the guard still covers a failure). Either way add a test for deactivate, no request, reactivate, old cookie, so the behaviour is pinned and not an accident.

### 4. A client admin's refused change is not written as a security event, `apps/api/src/users/users.controller.ts:71-72`

**Problem**: `PATCH /users/:id` carries `@Can("users.manage")`, which a client admin holds, and the refusal is thrown in the handler (`assertMayChange`). The policy guard, which logs `authz.denied` and writes the audit row (spec 0006 AC-5), never sees it. The verify note lists this (difference 8).

**Why it matters**: a client admin who probes the route that changes roles leaves no audit row, while the same probe by a client viewer does. Other refusals inside handlers (`INVITE_NOT_ALLOWED`) are not audited either, so this follows a habit that exists; it is the one route here where the permission table itself says less than the rule.

**Suggested fix**: give the route its own permission, held by admin only (for example `users.change`). The guard then refuses, logs and audits it, the web reads it from `/me` instead of deriving "can edit" from the role kind (`users/page.tsx:17`), and `assertMayChange` and `mayChangeUsers` can go. AC-1 names one permission, so this needs the spec owner's yes; recording it is fine.

### 5. The audit row for a change of access says how many, not which, `apps/api/src/users/users.service.ts:327-337`

**Problem**: `user.scopes_changed` holds four counts. Moving a person from client A to client B reads `1 → 1`. Scope rows are now deleted for the first time, so after the save nothing in the database says which client was taken away, or that anything was.

**Why it matters**: "who could see client A on that day" can't be answered from the audit log. This is exactly what AC-9 asks for, so it is not a defect of the build; the spec's security model allows more ("ids and codes only").

**Suggested fix**: record it and ask the owner: add the ids added and removed to the details (ids only, no names), in a follow up that changes the audit shape.

## Nits

- `apps/api/src/users/users.service.ts:245`: `LAST_ADMIN` is answered before the caller is read again, so a caller who was deactivated or moved while waiting can hear `409 LAST_ADMIN` where `401` or `403` would be true. Nothing is written.
- `apps/api/src/invites/invite.service.ts:247-252` and `invite-errors.ts:5-7`: `CLIENT_ARCHIVED` is `409` on a client admin's resend and `422` everywhere else. One status for one code.
- `apps/api/src/invites/invite-sender.ts:413-419`: the archived check reads the clients with no lock, where the user change takes a share lock (`users.service.ts:220-228`); an invite and an archive at the same moment can still pass each other. It also runs after `takeMail` took one from the address's hourly count.
- `packages/db/migrations/0015_user_scopes_delete.sql:5`: `CREATE POLICY` takes the strongest lock on `user_scopes`, which every request of a warehouse or client user reads (`resolveScope`). Migrations 0013 and 0014 set `SET LOCAL lock_timeout`; consider the same when the file is made again for its final number.
- `apps/api/src/users/users.service.ts:134-137`: a warehouse is checked to exist, not to be live, so an archived one can be granted (the invite path does the same; one warehouse in the MVP).
- `apps/api/src/users/users.controller.ts:68` and `users.service.ts:200-201`, `:230`: ids are compared as text. A valid id in capitals in the URL answers `404` for a person who exists (it fails closed), and capitals in the body make a save that changes nothing delete and add the same rows and write an audit row. Lower case them once.
- `apps/api/src/users/users.service.ts:189-195`: `assertMayChange` runs in the controller and again in `change`; one is enough if minor 4 is not taken.
- `packages/db/src/rls.test.ts:750`: the title now names scope rows, the body does not test them (the new test at `:1108` does).
- `docs/specs/0024-user-management.md:150-152`: the three follow ups are open, and `AGENTS.md` does not yet say that `user_scopes` rows can be deleted from an all clients scope, or name the three routes. For `/document` and `/sync`.

## Differences from the spec

The verify note lists twelve. All twelve are there in the code as described. With them, and what I found besides:

| # | Difference | Matters? |
| --- | --- | --- |
| 1 | A migration (DELETE grant and policy on `user_scopes`); the spec expected none but allowed for it | No. Needed, narrow (`all_clients()` only), tested. Needs the human review of rule 13 |
| 2 | Deactivate and reactivate by a client admin run in a scope widened by the caller's own archived clients | No. Sound, see "Checked and found sound" |
| 3 | `invited` is `409` and `archived` `404` on all three routes; a deactivated person can be edited | No |
| 4 | A person's archived client is dropped on save, with a note in the dialog | A little: a save that only changes the role also takes the archived client away for good. The note says so |
| 5 | `clientIds` and `warehouseIds` in the user list and the command answers | No. Only for a caller with every client who holds `users.manage`, so only admins; tested for a client admin |
| 6 | A client admin hears `422 CLIENT_ARCHIVED` for their own archived client, `403` for any other | No. Tells them nothing they did not know |
| 7 | `user.scopes_changed` gains two optional counts | No. See minor 5 for what it still lacks |
| 8 | A client admin's refused change writes no `authz.denied` row | A little. Minor 4 |
| 9 | An admin's resend of an invite whose client was archived since is refused | No. Follows AC-8 |
| 10 | "deactivated" on the page for `disabled`; "Reset two factor" hidden for people who aren't active | No |
| 11 | The message for a person with no client left is on Overview only | No |
| 12 | The invite form and the dialog share one picker | No. The invite form behaves as before |
| 13 | "The role must stay in its kind" is built as two kinds (client, not client), not the three of `roleKind`: an operator can become admin | No. It is what the spec's own scenario needs (supervisor to finance) |
| 14 | Reactivating an invited person answers `USER_NOT_ACTIVE`; the spec's row for reactivate lists only `USER_NOT_DISABLED` | No |
| 15 | `LAST_ADMIN` is answered before the caller's own state | No. Nit above |
| 16 | "Stays dead" after a reactivation holds only if the person made a request while deactivated | Yes, as a decision to confirm. Minor 3 |
| 17 | Only the caller's status and role are read again under the lock, not their clients | A little. Minor 2 |
| 18 | A save that changes role and access writes two audit rows, one each | No. AC-9 lists them as two actions |
| 19 | No outbox event for a user change | No. The spec asks for audit rows only, and invites write none either |
| 20 | Two existing tests were changed (`client-management.e2e.test.ts`) | No. See below |

## Checked and found sound

- **The widened scope** (`#ownArchivedClients`, `#commandScope`). The ids come from the caller's own scope rows, read in the org of the session; no input reaches them. In the widened transaction the only reads are the target and the caller under `FOR UPDATE` (so through the UPDATE policy) and the target's scope rows; the only writes are one status and one audit row. A person who holds only the archived client, or no client, can be locked there but is refused by the reach rule (`manage.ts:54-63`) before anything is written. A client user of another client, staff, a missing id and another org all take the same path to the same `404`. A client admin never gets `clientIds`. I found no answer that tells one case from another.
- **The last admin guard.** Every staff command locks the same set in id order, and under READ COMMITTED a row that changed while waiting is read again, so the count can only be too low, never too high. Invite accept and reactivate only add admins. A two factor reset leaves the status alone. I found no order of requests that ends with no active admin.
- **A caller who lost status or role while waiting** is refused (`401`, `403`) before anything is written; tested for admins.
- **Wider access than meant.** The guard reads role, status and scope on every request, the session limit follows the new role, no device is ever trusted, and a move into a two factor role is stopped at the next request until set up. Better Auth's own signed in routes apply the same status check (`hooks/before.ts:50-59`). A deactivated person can't accept a recovery link, gets no reset mail and no session.
- **The DELETE policy.** Org and `all_clients()`; the UPDATE policy already lets the same scope point a row anywhere, so it adds no new power. A client scope, an empty scope and another org delete nothing, proven with the row present.
- **Error codes and order.** Role first, then out of reach as `404`, then everything else. A client admin's change is `403` before the body is parsed.
- **Invites and archived clients.** Refused inside the transaction before anything is known about the address, so the answer does not tell whether the email has an account.
- **The edits to existing tests.** The two invites are now sent before the archive, and one `403` became `422 CLIENT_ARCHIVED`. Both follow from AC-8, and the tests still prove what they were written for (revoke and replace an invite that names an archived client).

## Strengths

- The rules are one pure function (`packages/domain/src/users/manage.ts`), with out of reach decided before anything that could tell a hidden person from a missing one, and a test for every pair of roles.
- The race tests hold the rows from a second connection and wait until Postgres itself reports the requests as blocked (`pg_blocking_pids`), so they prove the lock and not luck.
- The widening is proven by recording every scope the app opens during the command and after it.
- Refusals are checked against a snapshot of users, scope rows, clients and audit rows, so "nothing was written" is shown, not assumed.
- Input is a strict Zod object, the caller never comes from the body, and the log lines carry ids only.

## Test coverage

Strong: 30 integration tests on the real API and database, the domain matrix, a row level security test for the new policy, 8 browser tests, and unit tests for the dialog's logic. Every acceptance criterion has a test that would fail without the code.

Not covered:

- A user command against the real client archive route, and against a two factor reset (minor 1).
- A client admin as the waiting caller: deactivated, moved to client viewer, or with a client taken away (minor 2).
- Deactivate, no request by the person, reactivate, old cookie (minor 3).

## Resolution (builder, 28 Dec 2026)

| Finding | What was done |
| --- | --- |
| Minor 1 | Fixed. People are locked with `FOR NO KEY UPDATE`; the comment on the lock order is corrected. New test through the real archive route: with the old lock it answers `500` (a real deadlock), now both are `200`. With no lock at all 10 tests fail, the last admin races among them |
| Minor 2 | Fixed. The caller's own clients, and which of them are archived, are read again under the lock, and reach is decided on those. New tests with a waiting client admin: client lost or archived `404`, deactivated `401`, moved to viewer `403`, nothing written. One who is given a client meanwhile no longer hears a false `401` |
| Minor 3 | Fixed (Ayaz, 28 Dec 2026: always sign in again). Deactivate deletes the sessions after its commit, best effort. Reactivate checks the command, deletes the sessions on the auth login with no tenant transaction open, then checks everything again and saves; a failed delete leaves the person deactivated, and a change in between answers `409 USER_CHANGED` |
| Minor 4 | Recorded, stays as it is: a client admin's refused change writes no `authz.denied` row |
| Minor 5 | Fixed (Ayaz, 28 Dec 2026). `user.scopes_changed` also holds the ids added and removed, clients and warehouses, also when an invite is accepted. A list may be as long as a count may say (10,000) |
| Nit: ids in capitals | Fixed, with a test |
| Nit: `assertMayChange` twice | Fixed: the controller asks once, and the domain rule still refuses |
| Nit: `LAST_ADMIN` before the caller's own state | Recorded: kept, so the slower of two admins who deactivate each other hears why, as AC-6 says |
| Nit: `CLIENT_ARCHIVED` is `409` on a client admin's resend | Recorded: spec 0015's answer, pinned by its test |
| Nit: an invite and an archive at the same moment | Recorded: such an invite opens nothing while the client is archived |
| Nit: `lock_timeout` in the migration | Recorded: to decide when the file is made again as 0016 |
| Nit: an archived warehouse can be granted | Recorded: the invite does the same, and there is one warehouse in the MVP |
| Nit: the title in `rls.test.ts` | Recorded: the test at `spec 0024: deletes no scope row` covers it |
| Nit: spec follow ups and `AGENTS.md` | Recorded: for `/document` and `/sync` |
