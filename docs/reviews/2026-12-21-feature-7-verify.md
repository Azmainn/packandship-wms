# Verify, feature 7 (roles and authorization policy), 2026-12-21

**Run by**: Claude Opus 5.5, against the real built app: `E2E_KEEP=1 pnpm e2e` (production builds; API :4100, web :3100, fresh database), curl through the web origin, and live SQL as `pns_app` on that database.
**Spec**: [0005](../specs/0005-roles-authorization-policy/index.md).
**Verdict**: PASS. Every acceptance criterion has evidence below. No open findings from the run.

## Evidence ledger
| AC | Check | Command | Result |
| --- | --- | --- | --- |
| 1 | Table pinned role by action | `pnpm --filter @pns/domain test` | 19 passed, inline snapshot of all 6 roles x 25 actions |
| 2 | Every Nest route has exactly one of `@Can` / `@Public` | `RoutePolicyCheck.problems()` in `policy.e2e.test.ts`; a bad controller in `route-policy.check.test.ts` | empty list on the real app; boot throws on the bad one |
| 3 | Operator calls `POST /api/v1/invites` | curl with operator session | 403 `{ code: "FORBIDDEN", message: "Not allowed" }` |
| 3 | Operator calls `GET /api/v1/users` | curl | 403 `FORBIDDEN` |
| 3 | No session | `GET /api/v1/me` | 401 `UNAUTHENTICATED` (session guard runs first) |
| 3 | Every role against every route it may not call, nothing written | `policy.e2e.test.ts` | all 403, invite count unchanged |
| 4 | Another client's invite resend and revoke as client admin | `policy.e2e.test.ts` | 404 `NOT_FOUND` |
| 5, 6 | `project` and `maskShipTo` | domain unit tests | pass (no money or ship to endpoints exist yet) |
| 7 | Client admin users list | Playwright story 6 | sees only themselves; no owner, no operator, no reset button |
| 7 | Client admin users list paging | `policy.e2e.test.ts` | filter runs in SQL before the limit |
| 8 | `/me` as operator | curl | `visibility { money: none, customer: full }`, 9 permissions, no `invites.*` or `users.*` |
| 8 | Web hides what a role can't use | Playwright stories 3 and 6 | operator: no Invites link, `/settings/users` 404; client admin: Users and Invites, client roles only in the role picker |
| 9 | Client only scope as `pns_app` inserts an operator | live SQL | `new row violates row-level security policy for table "users"` |
| 9 | Client only scope updates staff users and warehouses | live SQL | `UPDATE 0`, `UPDATE 0` |
| 9 | Control: all clients scope, same updates | live SQL | `UPDATE 2`, `UPDATE 1` (rolled back) |
| 9 | Scope rows: other client, warehouse, staff, a user who also holds another client, moving a row | `rls.test.ts` (spec 0005 block) | all refused |
| 10 | `pns_app` delete on `auth."user"` / `auth.session` | `has_table_privilege` on the live DB | false / true |
| 10 | Sign out, reset and two factor flows still work | Playwright stories 1 to 5 | pass |
| 11 | Refusal log line | API log after the operator calls | `{ event: 'authz.denied', userId, role: 'operator', action: 'invites.manage', route: 'POST /api/v1/invites' }` |
| 11 | Route is the pattern, not the URL | `POST /api/v1/invites/<uuid>/resend?x=1` | `route: 'POST /api/v1/invites/:id/resend'`, no id or query |
| 12 | Wrong scopes for a role | `invite.service` tests | 422 `INVITE_SCOPE_INVALID` |

## Suites
- `pnpm run ci`: all packages green (domain 19, db 58, api 59, web 2, worker 7, shared 7, email 5).
- `pnpm e2e`: 6 of 6 passed, including the new client admin story.

## Note for the next run
A `next-server` left over from an earlier `E2E_KEEP=1` run kept port 3100, so the new build's pages loaded the old build's chunks (blank invite page). Stop the kept stack before running `pnpm e2e` again.
