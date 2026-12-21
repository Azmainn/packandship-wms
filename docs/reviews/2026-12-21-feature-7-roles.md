# Review, feature 7 (roles and authorization policy), 2026-12-21

**Reviewer**: Claude Sonnet (fresh model family; the code was written by Claude Opus 5.5).
**Scope**: `git diff origin/main...HEAD` for spec [0005](../specs/0005-roles-authorization-policy/index.md).
**Verdict**: Approve. No blockers, no majors. The reviewer ran the db (58) and api (59) suites.

## Checked and found sound
- Guard order (CSRF, session, policy), every route has `@Can` or `@Public`, a route without an action is denied at runtime too, class `@Public` with method `@Can` is reported as "both".
- Migration 0004: definer function pinned and org checked, `WITH CHECK` on every insert and update, no DELETE lost, invite accept (all clients bootstrap scope) still works.
- `withinClients` user filter is one bound parameter cast to `uuid[]`, applied before the cursor and limit.
- Invite service matches spec 0004 behaviour; the log line has no body, email or URL ids.

## Findings and what happened
| # | Severity | Finding | Outcome |
| --- | --- | --- | --- |
| 1 | Minor | Invites page passed `isAdmin` from the role string | Fixed: `canInviteStaff = meCan(me, "invites.manage") && clientIds === "all"` |
| 2 | Minor | Boot check skipped controllers with no instance (request scoped) | Fixed: reads the class prototype; a controller it can't inspect is a boot problem |
| 3 | Minor | A client user with no scopes left counts as in scope for updates | Recorded as accepted (spec 0005 allows new users with no scopes; such a user can only be given client roles). Comment in the migration |
| 4 | Minor | No test pins a client admin switching a client user between client roles | Fixed: test added in `rls.test.ts` |
| 5 | Minor | The definer check silently breaks if FORCE RLS is ever added | Fixed: test asserts no FORCE on `users`, `user_scopes`; migration comment and AGENTS.md line |
| 6 | Gap | AC-12 422 code not asserted in API tests | Fixed: `auth-rules.e2e.test.ts` now checks `INVITE_SCOPE_INVALID` |
| 7 | Gap | Resend of a stored invite with a wrong shape has no API test | Open (minor): such a row can only come from a direct database write; the check is unit level |
| - | Nits | import order in `me.controller.ts`, nested ternary in `assertScopesFit`, `(unknown)` route fallback | Left as is |
