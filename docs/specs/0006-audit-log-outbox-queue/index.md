# 0006. Audit log, outbox relay and job queue

**Date**: 2026-12-21
**Status**: In Progress

## Summary

This spec adds the record of who did what (the audit log) and finishes the path from a business change to background work (the outbox relay). Every business change and every security event writes one audit row in the same transaction as the change. The row names the actor, the action, the target and which fields changed, but never stores customer details. Admins read it through the API. Business events go into the outbox in the same transaction too. A relay in the worker moves them into pg-boss about once a second, at least once. Consumers skip events they have already handled. A job that keeps failing lands in the dead letter queue, which logs an error and reports it.

## Requirements

**User stories**:
- As an owner, I want a permanent record of every change and every sign in problem, so that I can answer "who did this, and when" and spot abuse.
- As Ayaz (two key reviewer), I want the log to be append only at the database level, so that nobody, including a bug in the app, can rewrite history.
- As a developer, I want one call to record an audit row and one to emit an event, both inside my transaction, so that state, audit and events can never disagree.
- As an operator of the system, I want failing jobs to stop retrying and show up loudly, so that nothing fails silently.

**Acceptance criteria**:
- **AC-1**: A table `audit_log` (Data model) is append only for the app: `pns_app` holds `SELECT, INSERT` only, so `UPDATE`, `DELETE` and `TRUNCATE` fail with `permission denied`. `pns_relay` has no access. Rows are kept forever; nothing in the app deletes them.
- **AC-2** (build note: Better Auth owns its own transactions, so sign in, two factor and password events are written in a short transaction of their own right after Better Auth commits; a failed audit write is logged as `audit.write_failed` and never changes the answer. The same holds for `authz.denied`, where nothing else is written): `recordAudit(tx, entry)` in `@pns/db` inserts one row inside the caller's transaction, so a rollback removes it with the change. The actor comes from the transaction's scope (`app.user_id`), not from the caller: the column defaults to it, and RLS rejects a row whose `actor_user_id` differs from `app.user_id()` (`42501`). A system job (`app.user_id = ''`) writes `actor_user_id = NULL` with `actor_kind = 'system'`.
- **AC-3**: The log holds no customer or personal data. `changed_fields` lists field names only (for example `["status", "ship_to.name"]`), never values. `details` is validated per action by a Zod schema in `@pns/shared` that allows only ids, enums, counts and booleans; an unknown action or a field outside its schema is refused before the insert. No email, name, address, phone, IP address, token or request body is stored.
- **AC-4**: These existing changes write an audit row in their own transaction: invite created, resent and revoked; invite accepted (account created); two factor reset by an admin; two factor turned on or off by the user; new backup codes made (both added 22 Dec 2026, security audit S-9); password changed and password reset completed; role or scopes changed (today only through invite accept). Each row names the target (`target_type`, `target_id`) and, for client owned targets, `client_id`.
- **AC-5**: These security events write an audit row: sign in completed; sign in failed (wrong password or wrong code) for an email that belongs to a user, with the reason (`password` or `code`) and whether it locked the account; account locked; and every `authz.denied` refusal from spec 0005 (action and route pattern in `details`). A failed sign in for an unknown email writes no row (no org is known, and storing the email would be personal data); it keeps the existing log line. The spec 0005 `authz.denied` log line stays as well.
- **AC-6**: `GET /api/v1/audit` lists rows newest first with the keyset cursor (`common/cursor.ts`), filters by `action`, `targetType`, `targetId`, `actorUserId` and a time range, `limit` 1 to 100 (default 50). It needs the new action `audit.read`, held by `admin` only. RLS also hides every row from a scope that is not all clients, so a client scope reads nothing even by a direct query.
- **AC-7**: `emitEvent(tx, { type, clientId?, payload })` in `@pns/db` inserts one outbox row in the caller's transaction. `type` must be listed in the event registry in `@pns/shared` (`events.ts`), and `payload` is parsed by that type's Zod schema (ids and enums only, no personal data) before the insert.
- **AC-8**: The relay runs in the worker as `pns_relay` (`DATABASE_RELAY_URL`). About once a second it opens one transaction, takes up to 100 unsent rows oldest first with `FOR UPDATE SKIP LOCKED`, sends one pg-boss job per queue that the registry routes the event type to, using the same transaction, then sets `sent_at` on those rows. The job id is derived from the event id and queue name, so a repeated send of the same event creates no second job. An event type with no route is marked sent with no job. Two relays running at once never deliver the same row twice in one pass (SKIP LOCKED), and a crash before commit leaves the rows unsent for the next pass (at least once).
- **AC-9**: A consumer handles an event once: `handleEventOnce(tx, consumer, { eventId, orgId }, fn)` inserts into `processed_events` with `ON CONFLICT DO NOTHING` and runs `fn` only when the insert added a row, in the same transaction as the consumer's own writes. A second delivery of the same event is a no-op.
- **AC-10**: Every queue has a retry limit with backoff and sends exhausted jobs to `system.dead-letter`. The worker consumes the dead letter queue: for each job it writes one error log line (queue, job id, event id; no error text and no payload values, since either could carry personal data) and calls the `ErrorReporter` port. Today the reporter writes the log line only; feature 3 plugs Sentry in behind the same port when it sets up the environments.
- **AC-11**: The flow works end to end in one test: a change that records an audit row and emits a routed event commits both together; the relay delivers the job; the consumer runs once even when the job is sent again; a consumer that always throws ends in the dead letter queue and is reported.

## Decision

**Chosen option**: Option 1: our own audit table and relay on the existing pg-boss and outbox (see [rationale.md](rationale.md)).

The queue, relay and dedupe shape were already decided in spec 0001, spec 0003 and ADR 0003; this spec builds them. The audit choices are the owner's (Azman, 21 Dec 2026): business changes plus security events, field names but no values for personal data, admins only through the API, kept forever, append only by grants with no hash chain, dead letters logged and reported.

**Implementation skills**: `nestjs` · `nestjs-testing` (`.agents/skills/`) for the audit endpoint and guard change; `supabase-postgres-best-practices` for the grants and RLS.

## Feature design

### Data model (migration `0005_audit_log`, forward only)

`audit_log`

| Column | Type | Rule |
| --- | --- | --- |
| `id` | uuid | primary key, `gen_random_uuid()` |
| `org_id` | uuid | not null, references `organizations` |
| `client_id` | uuid | null; composite FK `(client_id, org_id)` to `clients` when set |
| `actor_kind` | text | `user`, `system`; check |
| `actor_user_id` | uuid | null; default `nullif(current_setting('app.user_id', true), '')::uuid`; FK `(actor_user_id, org_id)` to `users` |
| `action` | text | not null, dotted name from the registry (`invite.created`, `auth.sign_in_failed`, `authz.denied`) |
| `target_type` | text | null (for example `invite`, `user`, `order`) |
| `target_id` | uuid | null |
| `changed_fields` | text[] | not null, default `{}` |
| `details` | jsonb | not null, default `{}` |
| `occurred_at` | timestamptz | not null, default `now()` |

Indexes: `(org_id, occurred_at desc, id desc)` for the list; `(org_id, target_type, target_id)`; `(org_id, actor_user_id, occurred_at desc)`.

Check: `actor_kind = 'user'` requires `actor_user_id is not null`; `actor_kind = 'system'` requires it null.

RLS on `audit_log` for `pns_app`:
- `INSERT WITH CHECK (org_id = app.org_id() AND (client_id IS NULL OR app.client_visible(client_id)) AND actor_user_id IS NOT DISTINCT FROM app.user_id())`
- `SELECT USING (org_id = app.org_id() AND app.all_clients())`

Grants: `pns_app` `SELECT, INSERT`; `pns_relay` nothing. `outbox` and `processed_events` are unchanged from spec 0003.

### Registries (`@pns/shared`)

- `audit.ts`: `auditActions`, a map from action name to `{ targetType, details: ZodObject }`. Detail schemas use `z.strictObject` with uuid, enum, int and boolean fields only.
- `events.ts`: `events`, a map from event type to `{ payload: ZodObject, routes: queue name[] }`. The first entry is `system.noop` routed to `system.noop` (used by the end to end test and as a health probe). Business events arrive with their features.

### Code shape

- `@pns/db`: `recordAudit(tx, entry)`, `emitEvent(tx, event)`, `handleEventOnce(tx, consumer, { eventId, orgId }, fn)`. Each validates with the registry first.
- `apps/worker`: `relay.ts` (the loop, its own `pg.Pool` on `DATABASE_RELAY_URL`, pg-boss `send` with `{ id, db }` on the relay's client), the dead letter handler, and the `ErrorReporter` port with a log implementation.
- `apps/api`: `AuditController` (`GET /api/v1/audit`, `@Can("audit.read")`); the invite service, the users controller and the Better Auth hooks call `recordAudit`; `PolicyGuard` writes the `authz.denied` row in its own short transaction under the caller's scope.

### API surface

| Method | Path | Action | Input | Output | Errors |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/v1/audit` | `audit.read` | query `cursor`, `limit`, `action`, `targetType`, `targetId`, `actorUserId`, `from`, `to` | `{ items: AuditRow[], nextCursor }` | 401, 403 `FORBIDDEN`, 422 bad cursor or filter |

`AuditRow`: `id, occurredAt, actorKind, actorUserId, action, targetType, targetId, clientId, changedFields, details`.

### Value sourcing

| Value | Source |
| --- | --- |
| actor | `app.user_id` set by the scope (session guard, spec 0003) |
| org, client | the scope and the target row |
| security event user | the user row found by the hook (lockout code already looks it up) |
| route pattern | `req.baseUrl + req.route.path` (as spec 0005) |
| relay batch size, interval | constants: 100 rows, 1000 ms |
| retry limits | per queue in `apps/worker/src/queues.ts` |

### Key invariants

- An audit row and its change commit or roll back together; so do an outbox row and its change.
- No personal data in `audit_log.details`, `changed_fields` values or outbox payloads.
- The app can't edit or delete audit history.
- One job per event per queue; one handling per event per consumer.

### Security model

Admin only reads (policy plus RLS). Writes only under a scope, actor pinned by RLS. The relay login sees only `outbox` and `pgboss`. Accepted: a database owner can still change rows (no hash chain, owner decision).

### Configuration required

- `DATABASE_RELAY_URL` (named in spec 0003) becomes required wherever the worker consumes (`WORKER_IN_PROCESS=true` in the API, or the standalone worker).

### Critical test scenarios

- As `pns_app`: update, delete and truncate `audit_log` fail; insert with a forged actor fails; a client scope selects zero rows, verifies **AC-1**, **AC-2**, **AC-6**.
- A rolled back transaction leaves neither the audit row nor the outbox row, verifies **AC-2**, **AC-7**.
- `recordAudit` refuses an unknown action and a detail key outside the schema; a test scans every registry schema for disallowed field types, verifies **AC-3**.
- Each listed change and security event writes exactly one row with the right action and no email in the row, verifies **AC-4**, **AC-5**.
- `GET /audit` as each role: admin 200, others 403; paging and filters, verifies **AC-6**.
- Two relays on the same rows deliver each once; a resend makes no second job; an unrouted event is marked sent, verifies **AC-8**.
- A consumer called twice for one event changes state once, verifies **AC-9**.
- An always failing job reaches `system.dead-letter` and the reporter is called, verifies **AC-10**, **AC-11**.

## Build plan

Tracer bullet: one audited, evented change goes all the way through first.

1. Migration `0005_audit_log`, registries, `recordAudit`, `emitEvent`, `handleEventOnce`, with the DB tests, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-7**, **AC-9**.
2. Relay, dead letter handler and `ErrorReporter` in the worker; `DATABASE_RELAY_URL` wiring in the API and harness; the end to end test, satisfies **AC-8**, **AC-10**, **AC-11**.
3. Audit the existing changes and security events (invite service, users, Better Auth hooks, `PolicyGuard`), satisfies **AC-4**, **AC-5**.
4. `audit.read` in the policy table and `GET /api/v1/audit`, satisfies **AC-6**.

## Consequences

**Positive**:
- Every later feature gets audit and events with one call each, inside its own transaction.
- History can't be rewritten by the app, and it holds no customer data to leak.

**Negative / tradeoffs**:
- An extra insert per change; an extra short transaction per refused request.
- No tamper evidence against a database owner (no hash chain).

**Neutral**:
- No audit screen yet; admins use the API.

## Follow-up

- [x] Feature 3: plug Sentry into `ErrorReporter` (spec 0007). Alert on dead letter count: feature 60.
- [ ] Feature 10: create client and invite steps write audit rows (uses this feature).
- [ ] An admin audit screen and a dead letter screen, later.
- [ ] Each later feature adds its audit actions and event types to the registries.
- [ ] Spec [0010](../0010-blocked-invite-admin-notice/index.md) adds the action `invite.blocked` (target the invited user, `client_id` the client that tried, details `role`), written after the answer in the caller's scope, and reads it back for admins through `GET /api/v1/invites/blocking`.

## Rationale

See [rationale.md](rationale.md).
