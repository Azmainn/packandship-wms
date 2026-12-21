# 0006. Audit log, outbox relay and job queue: rationale

## Context

Feature 8 in the scope: an append only audit log, a Postgres outbox committed with state, and a queue with retries and a dead letter queue, with a relay from outbox to queue. Specs 0001 and 0003 and ADR 0003 already fixed the queue (pg-boss on our Postgres), the relay shape (poll about every second, `FOR UPDATE SKIP LOCKED`, enqueue in the same transaction, keyed by event id), the `pns_relay` login and the `processed_events` dedupe table. Feature 10 (the walking skeleton) needs an audit row at every step.

Owner decisions (Azman, 21 Dec 2026, the recommended picks): audit business changes plus security events; store field names, never values of personal data; admins read through the API only; keep forever; append only through grants, no hash chain; dead letters logged and reported, admin screen later.

## Options considered

### Option 1: Our own audit table and relay (chosen)

One table with RLS and grants, two helper calls, a relay loop in the worker.

**Pros**: same transaction as the change, so audit and state never disagree; uses what we run already; small.
**Cons**: we own the relay loop and its tests.

### Option 2: Database triggers for audit

A trigger on each table writes the audit row.

**Pros**: can't be forgotten in code.
**Cons**: triggers see columns, not intent (no "invite resent" vs "updated"); they would copy encrypted personal data or need per table rules; security events (sign in failed, refused) aren't table writes at all. Rejected.

### Option 3: pg-boss publish and subscribe instead of our routes

**Pros**: built in fan out.
**Cons**: no job id per subscriber that we control, so "one job per event per queue" is harder to prove. Rejected for now; the registry routes do the same job explicitly.

## Rationale

Option 1 keeps every rule of CLAUDE.md (state, audit and events in one transaction; no personal data in logs) and reuses the decided queue. Hash chains and an audit screen can be added later without changing the table.

## References

- Spec 0001 (stack), spec 0003 (RLS, relay login), ADR 0003 (pg-boss).
