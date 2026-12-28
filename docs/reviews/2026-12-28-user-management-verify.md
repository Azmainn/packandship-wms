# Verify: user management (feature 12, spec 0024)

**Date**: 28 Dec 2026 · **Branch**: `phase-1/0024-user-management`, from `main` at `792771a` · **By**: builder agent (Opus 5.6)
**Contract**: [spec 0024](../specs/0024-user-management.md), all of it.
**Verdict**: PASS on every criterion, with the tests named here. GitHub ran every suite green on `b7afb74`, before the [review](2026-12-28-user-management.md) fixes.

"API test" is `apps/api/src/users/user-management.e2e.test.ts` (42 tests on the real API and PostgreSQL 16). "Rules" is `packages/domain/src/users/manage.test.ts`. "Browser test" is `apps/web/e2e/user-management.spec.ts` (8 tests).

## For the reviewer: two places to look at

1. **The widened transaction** (`UsersService.#commandScope`). The user list shows a client admin a colleague who also holds an archived client of the caller's own, but row level security refuses to write that person under the caller's scope. So deactivate and reactivate run with the caller's own archived clients added. The ids come from the caller's scope rows in the database, never from input. The API test `only the command's own transaction is widened…` records every scope the app opens: one transaction is wide, it changes one status and writes one audit row, and no other call of the same person sees the archived client. A colleague whose archived client the caller does not hold answers `404`.
2. **The lock** (`UsersService.#lockPeople`). The target, the caller and every active admin are locked in id order with `FOR NO KEY UPDATE` (the spec says `FOR UPDATE`, which deadlocked with a client archive), then the caller's status, role and clients are read again. With the lock taken out 10 API tests fail; with the widening taken out, 3 failed. So the widened transaction also reads the caller's own scope rows and clients.

## Evidence ledger

| AC | Check | Where | Result |
| --- | --- | --- | --- |
| 1 | The permission | `policy.test.ts` snapshot; API test `AC-1, AC-11` | `users.manage`: admin and client admin |
| 2 | Deactivate | API tests; browser test | the sessions are deleted with the command, the old cookie is `401`, and signing in gives nothing that works. When the delete fails the deactivation still counts, one log line with ids says so, and the reactivation deletes them |
| 2 | Password reset | API test `a password reset asked for…` | no mail while deactivated, a mail again afterwards |
| 3 | Reactivate | API tests; browser test | always a new sign in: a session nobody used while deactivated is dead afterwards; the old password and second factor work; a failed delete leaves the person deactivated and writes nothing; no tenant transaction is open while the delete waits; a reactivation that is refused ends no session |
| 4 | Other statuses | API test `each status takes its own command…`; rules | `invited` is `409 USER_NOT_ACTIVE` "Revoke the invite instead" on all three routes; `archived` is `404`; nothing written |
| 5 | Change role and access | API tests `a new role and access apply…`, `refusals name the field…` | the same session sees the new clients on its next request; `ROLE_KIND_CHANGE`, `SCOPE_INVALID` and `CLIENT_ARCHIVED` are `422` with the field, and nothing is saved |
| 5 | Two factor | API test `a supervisor moved to finance…` | next request `403 MFA_ENROLLMENT_REQUIRED`; after the set up they are finance |
| 5 | A client archived at the same moment | API test `waits for an archive…` | the save waits for the archive and is then refused |
| 6 | Yourself | API test; rules | `409 CANNOT_CHANGE_SELF` on all three, for an admin and a client admin |
| 6 | The last admin under a race | API tests `of two admins acting on each other…` (3 mixes of deactivate and role change), `with no lock held…` | both requests are past every guard and wait on the lock; one is `200`, the other `409 LAST_ADMIN`, one admin stays |
| 6 | A caller who lost access while waiting | API tests | deactivated: `401`; moved to another role: `403`; a client admin whose client was taken away or archived: `404`; the target is untouched |
| 7 | Client admins | API tests `AC-7…`; browser test | a colleague: yes. Staff, another client's user, one who holds the caller's client and another one: `404`. Any change of role or access: `403`, also with a bad body |
| 8 | Archived clients and invites | API tests `AC-8…` | left out of the options; an invite that names one, or a resend, is `422 CLIENT_ARCHIVED` and creates no user |
| 9 | Audit | API tests; `audit.e2e.test.ts` | one row per change with the caller, in the same transaction; counts before and after, and the ids of the clients and warehouses added and removed; a save that changes nothing writes nothing; no email in the audit answer |
| 10 | The screen | browser tests; `apps/web/lib/users.test.ts` | the menu by status and caller, both questions, the dialog, a refusal inside the dialog, a stale row, the archived client's notice, the message for a person with no client left; axe on the dialog, and at 390 px |
| 11 | Roles and isolation | API tests | finance, supervisor, operator and client viewer `403` on all three routes; another org's user `404`; signed out `401` |
| Migration | The grant and policy | `packages/db/src/rls.test.ts` | a client scope, an empty scope and another org delete no scope row; an all clients scope does |

An open menu fails axe's `aria-hidden-focus`. That is the shared Radix menu, and the rule is set aside for open menus as `apps/web/e2e/a11y.spec.ts` already does, with its reason.

## Differences from the spec, and gaps filled

1. **There is a migration.** `pns_app` could not delete a `user_scopes` row, so access could not be taken away. The file is `0015_user_scopes_delete.sql` here because it was made right after 0014; it holds slot 0016 and is made again if spec 0021 merges first.
2. **The colleague with an archived client** (above): the spec did not say how the write gets past row level security.
3. **Editing people who aren't active.** `invited` is `409` and `archived` `404` on all three routes; a deactivated person can be edited, so their access can be fixed before they come back.
4. **A person who holds an archived client.** The dialog leaves that client out and says it will be removed on save. The server refuses an archived client that is named.
5. `GET /users` and the commands also return `clientIds` and `warehouseIds`, only to a caller with every client who holds `users.manage`.
6. A client admin who invites to their own archived client gets `422 CLIENT_ARCHIVED`; to anyone else's, the plain `403` as before.
7. `user.scopes_changed` already existed; it keeps its two counts (now "after") and gains two for "before".
8. A client admin's refused change (`403`) writes no `authz.denied` audit row: the guard's writer is private to the guard, and the guard was not changed.
9. Resending an open invite whose client was archived since is now refused for admins too (`422`); before, it was sent.
10. The page says "deactivated" where the API says `disabled`, and "Reset two factor" is hidden for a person who isn't active, since the server refuses it.
11. The message for a person with no client left is on Overview (`apps/web/app/(app)/page.tsx`, `your-clients.tsx`), next to "No clients yet".
12. The invite form and the edit dialog share one role and access picker (`access-fields.tsx`), so the invite form's file changed too.

13. A person who is changed by someone else while their reactivation is on its way answers `409 USER_CHANGED` ("Try again"), a code the spec does not name.
14. Reactivate runs two transactions, both with the caller's archived clients added; the first one only checks.

**Known limit**: two admins who edit the same person at the same time both succeed, and the later save wins.

## Two existing tests changed

`apps/api/src/clients/client-management.e2e.test.ts` sent invites to a client that was already archived, which AC-8 refuses. They are now sent before the archive, and one `403` is `422 CLIENT_ARCHIVED`. No assertion was dropped.

## Runs (local)

- Typecheck, lint, knip and format check: clean.
- Domain 255, shared 19 and web 731 tests passed. Five database files (row level security, migrations, auth login, schema, audit): 81 passed.
- API, the folders users, invites, auth, audit and clients: 263 passed and 2 failed before that change. After the review fixes the users, invites and clients files were run again: 141 passed.
- Browser: `auth`, `user-management`, `invites`, `shell`, `new-light`, `client-management`, `account-security`: 112 passed.
- After Ayaz's answers on sessions and the audit log (28 Dec 2026): the API folders users, invites, auth, audit and clients, 17 files and 277 tests, all passed, but not in one run. The first run passed 165 in 11 files; the other 6 files never started (Vitest's worker start limit). Running those 6, 109 passed and 3 hit their time limit while the Mac was asleep (its power log shows sleep from 09:37 to 09:55). The 3 files, run again awake with the same limits, passed (68). Browser: `auth` and `user-management`, 15 passed. The other browser files were not run again.
- Open: `packages/shared/src/audit.test.ts` fails (1 of 19), here and on GitHub. That guard refuses lists of ids in audit details, and `user.scopes_changed` now has four. Whether to list those four there as allowed waits for a decision. The shared count above is from before this change.
- Not run here: the script tests, the worker suite, the other API and database files, and the other browser files. GitHub runs them. No secret scan was run (`gitleaks` is not on this Mac).
