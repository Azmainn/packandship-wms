# Verify, feature 8 (audit log, outbox relay, job queue), 2026-12-21

**Run by**: Claude Opus 5.5, against the real built app: `E2E_KEEP=1 pnpm e2e` (production builds; API :4100 with the worker in process, web :3100, fresh database), curl, and live SQL as the migrator, `pns_app` and `pns_relay` on that database.
**Spec**: [0006](../specs/0006-audit-log-outbox-queue/index.md).
**Verdict**: PASS. Every acceptance criterion has evidence below.

## Evidence ledger
| AC | Check | Command | Result |
| --- | --- | --- | --- |
| 1 | `pns_app` deletes from `audit_log` | live SQL as `pns_app` | `permission denied for table audit_log` |
| 1 | Update, delete, truncate as `pns_app` | `packages/db/src/audit.test.ts` | all refused (`42501`) |
| 1 | `pns_relay` reads `audit_log` | live SQL as `pns_relay` | `permission denied for table audit_log` |
| 2 | Actor comes from the scope | the 17 rows the Playwright run wrote | `user` rows carry the signed in user; invite accept, failed sign in and reset are `system` |
| 2 | Forged actor, rollback | `audit.test.ts` | forged `actor_user_id` refused by RLS; rolled back change leaves no row |
| 3 | No personal data in the log | `select count(*) from audit_log where row_to_json(audit_log)::text like '%@%'` on the live DB | 0 |
| 3 | Details schemas refuse free text and ids | `packages/shared/src/audit.test.ts`, `audit.test.ts` | only ids, enums, counts and booleans; route pattern refuses uuids |
| 4 | Invite created, accepted, scopes granted, two factor enabled, password reset | live rows from the Playwright stories | one row each, in order, counts instead of ids (`{"role":"operator","clientCount":0,"warehouseCount":1}`) |
| 4 | Resend, revoke, password change, two factor reset | `apps/api/src/audit/audit.e2e.test.ts` | one row each, against the invite the admin acted on |
| 5 | Sign in, wrong password, wrong code | live rows (Playwright story 4) | `auth.sign_in_failed` `{reason: password}` then `{reason: code}`, then `auth.sign_in` |
| 5 | Unknown email | `audit.e2e.test.ts` | no row written |
| 5 | `authz.denied` | `audit.e2e.test.ts` | operator on `GET /api/v1/audit` and the two factor reset route: two rows, route patterns only, no target |
| 6 | No session | `curl :4100/api/v1/audit` and `:3100/api/v1/audit` | 401, 401 |
| 6 | Roles, paging, filters, bad input, other org | `audit.e2e.test.ts` | admin 200, five other roles 403; pages of 7 with no repeats; filters hold; bad cursor, unknown action, limit 101, bad uuid give 422; other org's rows never listed |
| 7, 9 | `emitEvent`, `handleEventOnce` | `audit.test.ts` | unknown type and bad payload refused; second handle is a no op |
| 8, 11 | Live relay | inserted a `system.noop` outbox row on the running stack, waited 3 s | `sent_at` set; `pgboss.job` `system.event-probe` completed; one `processed_events` row |
| 8 | Two relays at once, resend, unrouted type | `apps/worker/src/relay.test.ts` | 3 rows give 3 jobs; resend adds none; unrouted row marked sent and logged |
| 10 | Dead letter | `relay.test.ts` | an always failing job reaches `system.dead-letter`; reporter called with queue, job id, event id only |
| 10 | Worker refuses to consume without `DATABASE_RELAY_URL` | `worker.test.ts` | throws at start |

## Checks run
- `pnpm run ci`: green after one fix (the health test now sets `DATABASE_RELAY_URL`).
- `pnpm e2e`: 6 of 6 passed.
- `pnpm --filter @pns/db run db:check`: no schema drift.

## Notes
- Auth events (sign in, two factor, password) are written in their own short transaction right after Better Auth commits, because Better Auth owns its transactions. A failed audit write logs `audit.write_failed` and never changes the answer. Recorded in spec 0006 AC-2.
