# 0003. Tenancy and row level security: rationale

Decision record for [index.md](index.md). `/develop` builds from `index.md`; this file holds the why.

## Context

Feature 5 (`docs/scope/foundation.md`) asks for Postgres RLS on every tenant table, with the app connecting as a non owner role and setting org, client and warehouse scope per transaction, so that client A can't read or write client B's rows through the app role, even with a forged id, and a missing scope denies by default.

Spec 0001 already fixed the shape: `packages/db` exports `withScope(ctx, fn)`, scope is set with `set_config(..., true)` on one pooled client, worker jobs take scope from the job payload, and there are three roles (app, migrator, relay with cross tenant read of `outbox` only). Spec 0002 put `org_id` and `client_id` on every row and composite foreign keys under them, so policies can filter on columns that are always there.

What is left to decide is how client visibility is expressed (a list, a warehouse rule, or a role flag), which rights each role has, how logins and passwords are created on Render (whose default user is not a superuser), and how the scope is built from a user. Getting it wrong is costly in both directions: too loose and RLS is decoration; too tight and every feature fights it.

## Options considered

### Option 1: Org level RLS only, client filtering in app code

Policies check `org_id` only. Client and warehouse limits live in the policy layer and in each query.

**Pros**:
- Simplest policies; no list in the setting.

**Cons**:
- The worst bug (one client's data in another client's portal) is exactly the one left to app code. Fails the feature's own "done when" (client A vs client B).

### Option 2: Org plus client id list in a transaction setting (chosen)

`app.org_id` and `app.client_ids` (`*` or a list). Client owned tables check both. The app computes the list from the user's role and scopes.

**Pros**:
- One rule covers staff, warehouse staff and portal users.
- Client isolation holds in the database, which is what Ayaz signs off.
- Cheap: the checks hit columns that lead existing indexes.

**Cons**:
- The list is computed per request; long lists for big warehouse scopes (not a pilot concern).

### Option 3: Policies that join to `user_scopes`

Set only `app.user_id`; each policy looks up the user's role and scopes in a subquery.

**Pros**:
- Nothing to compute in app code; always current.

**Cons**:
- A subquery per row on every table, recursion problems because `user_scopes` itself has RLS, and worker jobs (no user) need a second path. Harder to reason about and slower.

## Rationale

Option 2 keeps the policies trivial (two comparisons) and moves the one non trivial step, turning a user into a client list, into a single tested function (`resolveScope`). That function encodes the owner's answers: warehouse staff see their warehouse's clients, admin and finance see all clients, and client users see their grants. Worker jobs fit with no special case, since the outbox row already names the org and client.

Smaller calls made in this spec, each with its runner up:

- **Transaction local settings, not `SET ROLE` per tenant**: one app role, many tenants; per tenant roles don't scale and need a superuser. Runner up: none worth it.
- **`ENABLE`, not `FORCE`, RLS**: the owner is the migrator, which must seed and migrate unfiltered; the app never connects as the owner, and boot checks that. Runner up: `FORCE` plus a policy for the migrator (more policies, no real gain).
- **No `BYPASSRLS` anywhere**: Render's default user can't grant it, and a policy scoped to the relay role is narrower anyway.
- **Passwords set by a script, not a migration**: migrations are committed, so they must hold no secrets. Runner up: create logins by hand in the Render shell (not repeatable).
- **No deletes for the app role** (owner's choice): the data model archives instead of deleting; the database now enforces it. Only expired idempotency keys can be deleted.
- **Users and scopes readable org wide in RLS**: `resolveScope` must read the caller's own scopes before any client list exists; finer limits on who sees which user belong in the policy layer.

## References

- Spec 0001 wiring rules (tenant scope everywhere, auth boundary) and its feature 5 constraint.
- Spec 0002 data model (tenant columns, composite keys).
- PostgreSQL 16 docs: row security policies, `set_config`, `CREATE ROLE` (a non superuser can't grant `BYPASSRLS`).
- Render community answer on Postgres permissions: the default user has many privileges but isn't a superuser and can create less privileged users.
