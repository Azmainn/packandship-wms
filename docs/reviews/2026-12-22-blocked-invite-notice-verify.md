# Verify: admin notice for a blocked invite (spec 0010, 22 Dec 2026)

Verdict: PASS. "Ran" means seen working on this branch against a real Postgres 16. "Test" names are in `apps/api/src/invites/blocked-invites.e2e.test.ts` unless another file is named.

| AC | Proof | State |
|---|---|---|
| AC-1 | On the running app a client admin invited an email pending elsewhere: `201 {"status":"sent"}`, one mail in total for that address (the first client's), one `invite.blocked` row with the role only. Test: two clients named write two rows, no email or name in them | Ran |
| AC-2 | Test: the answer comes while the audit table is locked; with a trigger that refuses the row it is still 201 and one `audit.write_failed` line is logged | Ran |
| AC-3 | Tests: five tries count 5, a sixth stopped by the limit adds nothing; an admin's invite replaces the open one and writes no row; a blocked resend is recorded | Ran |
| AC-4 | Test: the answer comes while the mailer never answers, and is the same when it fails; both cases take the same fixed time. Also `auth-rules.e2e.test.ts` | Ran |
| AC-5 | On the running app: person, both clients, count, last time, role and who. Tests: newest first, 51 items give 50 and `truncated`, a staff invite never shows | Ran |
| AC-6 | Tests: stays after a resend and when expired; ends on accept, revoke, and an admin's invite that includes the client; a try after that shows again until a resend | Ran |
| AC-7 | On the running app: client admin and operator 403, signed out 401. Tests: every role (`policy.e2e.test.ts`), a second org's admin | Ran |
| AC-8 | Test: both client admins read the same `/invites`, `/users` and `/invites/options` before and after | Ran |
| AC-9 | `apps/web/e2e/blocked-invites.spec.ts` (admin, client admin, Resend, Revoke, failed load, axe); looked at on 1280 and 390 px | Ran |

Whole suite: `pnpm run ci` exit 0, 848 tests. `pnpm e2e` exit 0, 74 passed.

Found on the way and fixed here: the Users and Invites tabs had lost their pill style on the built app, because a server component read the class names from a client file. The new axe check on that page caught it.

Answer times, measured in process on a local database, 80 rounds each: an account 258.5 ms, a blocked try 258.4 ms (median). Before the fixed answer time the review measured 7.5 against 10 ms. Not proven: a database slower than 250 ms.
