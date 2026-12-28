# 0024. User management: deactivate, reactivate, change role and access

**Date**: 2026-12-27
**Status**: Accepted (Ayaz, 27 Dec 2026)

## Summary

Inviting people, accepting an invite, roles, scopes and two factor sign in are already built. This spec adds what is left of user management: deactivating and reactivating a person, and changing a person's role and the clients or warehouses they may see. Admins can do all of it; client admins can deactivate and reactivate the users of their own clients. For building, it means three routes, one new permission, a few rules in `packages/domain`, and row actions on the Users page. No table changes.

**Owner basis (Ayaz, 27 Dec 2026, ADR 0006)**: admins deactivate, reactivate and change the role and access of anyone; client admins deactivate and reactivate users of their own clients. Nobody deactivates themselves, the last admin stays, and staff never become client users or the reverse.

Scope row: 12 in `docs/scope/oms-core.md`. Build approach: Tracer Bullet. Tier: GA. One PR, two key (policy, auth). No migration expected.

## Context

Specs 0004, 0005 and 0010 built the invite (send, resend, revoke, accept), the role and scope chosen at invite time, two factor for admin, finance and client admin, the user list and the two factor reset. The session guard already signs out any user whose status is not `active` at their next request (spec 0004 AC-11).

What nobody can do yet is end someone's access or correct a role. An email that has an account can't be invited again, so today a wrong role stays wrong. Spec 0015 also left one rule here: an archived client must not be offered in an invite.

## Requirements

**User stories**:

- As an admin, I want to deactivate a person who left, so that their sign in stops working at once.
- As an admin, I want to change a person's role or clients, so that a mistake at invite time can be fixed.
- As a client admin, I want to deactivate a colleague of my own company, so that I don't wait for the warehouse.

**Acceptance criteria**:

- **AC-1**: The permission table gains `users.manage` (admin, client admin).
- **AC-2 (deactivate)**: Deactivating an `active` user sets `disabled`. Their next request with any session answers `401` and ends their sessions (the existing guard); a test signs in, deactivates, and shows the old cookie fails. A password reset for them sends no mail (already so). Their sessions are also deleted right after the save, best effort; the guard refuses them either way (Ayaz, 28 Dec 2026).
- **AC-3 (reactivate)**: Reactivating a `disabled` user sets `active`. They always have to sign in again, with their old password and second factor: their sessions are deleted before they become active, and if that fails they stay deactivated (Ayaz, 28 Dec 2026).
- **AC-4 (other statuses)**: A user who is `invited` answers `409 USER_NOT_ACTIVE` with the text "Revoke the invite instead"; an `archived` user answers `404`.
- **AC-5 (change)**: An admin changes a user's role and scopes in one save. The role must stay in its kind (staff to staff, client to client), else `422 ROLE_KIND_CHANGE`. The scopes must fit the role (`scopesFitRole`, spec 0005 AC-12), else `422 SCOPE_INVALID` naming the field. Every named client must not be archived. The change applies from the user's next request. A move into a role that requires two factor leads to the set up at that request (spec 0004 AC-5).
- **AC-6 (guards)**: Nobody may deactivate or change themselves (`409 CANNOT_CHANGE_SELF`). The last active admin of an org can't be deactivated or moved to another role (`409 LAST_ADMIN`); two such requests at the same moment leave one admin.
- **AC-7 (client admins)**: A client admin may only deactivate and reactivate, and only a user with a client role whose clients all lie inside the caller's own clients (the rule of the user list). Any other user answers `404`. A change of role or scope by a client admin answers `403`.
- **AC-8 (invites)**: `GET /api/v1/invites/options` leaves archived clients out, and an invite that names one answers `422 CLIENT_ARCHIVED`.
- **AC-9 (audit)**: Each change writes one audit row in its transaction: `user.deactivated`, `user.reactivated`, `user.role_changed` (details `from`, `to`), `user.scopes_changed` (details: counts of clients and warehouses before and after, and the ids of those added and removed, never a name; Ayaz, 28 Dec 2026).
- **AC-10 (screen)**: The Users page shows each person's status and, for a caller who may, a row menu: Deactivate or Reactivate (with `ConfirmDialog`), and for admins "Edit role and access" (a dialog with the role and the client or warehouse picker of the invite form). A person with no client left sees a plain message after sign in.
- **AC-11 (roles and isolation)**: Every role without `users.manage` gets `403`; a user of another org answers `404`.

## Options considered

### Option 1: Status and role changes in place, sessions ended by the guard

Three routes change `users.status`, `users.role` and `user_scopes`; the guard that exists ends sessions.

**Pros**:

- No table and no migration; the smallest build that meets the row.
- A change of role keeps the person's history and their second factor.

**Cons**:

- A session row lives until its owner's next request (it is refused then, not before).

### Option 2: Deactivate only, change by a fresh invite

No edit; a wrong role is fixed by deactivating and inviting again.

**Pros**:

- One route fewer.

**Cons**:

- An email with an account can't be invited again, so a role could never change.

## Decision

**Chosen option**: Option 1: status and role changes in place, sessions ended by the guard.

**Implementation skills**: `better-auth-security-best-practices` · `nestjs` · `nestjs-testing` (`.agents/skills/`)

**Calls made by the spec writer** (the owner may overrule):

- Sessions end at the person's next request, through the guard (runner up: a fifth `app.auth_*` function that deletes them at once, which needs a migration).
- A changed role or client list applies from the person's next request; nobody is signed out for it.
- A person with an open invite is handled by revoking the invite.
- A client admin can't change roles, also not between client admin and client viewer.

## Rationale

The guard already reads the user's status, role and scopes on every request, so a change is in force the moment it is saved. That makes deleting session rows unnecessary and keeps this feature out of the auth schema and out of the migration line. An edit is needed because the invite path refuses a known email.

## Feature design

**Data model sketch**: no change. Written: `users.status` (`active`, `disabled`), `users.role`, rows of `user_scopes`. The builder checks that `pns_app` holds the grants for these writes; if one is missing, this PR carries a small migration in the next free slot and says so.

**State transitions**: `active` to `disabled` (deactivate), `disabled` to `active` (reactivate). `invited` and `archived` are not touched here.

**API surface** (under `/api/v1/users`):

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/:id/deactivate` | POST | none | the user | `users.manage` | `404`; `409 USER_NOT_ACTIVE`, `CANNOT_CHANGE_SELF`, `LAST_ADMIN` |
| `/:id/reactivate` | POST | none | the user | `users.manage` | `404`; `409 USER_NOT_DISABLED` |
| `/:id` | PATCH | `role`, `clientIds`, `warehouseIds` | the user | `users.manage`, admin only | `403`; `404`; `409 CANNOT_CHANGE_SELF`, `LAST_ADMIN`; `422 ROLE_KIND_CHANGE`, `SCOPE_INVALID`, `CLIENT_ARCHIVED` |

**Value sourcing**:

| Action | Value | Source |
| --- | --- | --- |
| any | the caller | the session (`auth.userId`, `auth.scope`), never the body |
| client admin's reach | who they may act on | the rule of `UsersService.list` (`withinClients`) |
| last admin | the count | active admins of the org, read under `FOR UPDATE` in the same transaction |
| change | role kind | `roleKind` in `packages/domain` |
| screen | which actions show | `meCan(me, "users.manage")` and the caller's role kind from `/me` |

**Key invariants**:

- The rules (self, last admin, role kind, reach) live in one pure function in `packages/domain/src/users/`, unit tested; the service only loads and saves.
- The auth tables are not written; `pns_app` reaches none of them.
- Out of reach is `404`, never `403`.

**Security model**: admin over the whole org; client admin over client users of their own clients; all other roles none. Every change is audited with ids and codes only.

**Critical test scenarios**:

- A deactivated user's cookie answers `401` on the next call and stays dead; after reactivating they sign in again, verifies **AC-2**, **AC-3**.
- Two admins deactivate each other at the same moment: one succeeds, verifies **AC-6**.
- A supervisor moved to finance must set up two factor at the next request, verifies **AC-5**.
- A client admin deactivates a colleague, gets `404` on a user of another client and on a staff user, and `403` on a role change, verifies **AC-7**.
- An invite that names an archived client is refused, verifies **AC-8**.

## Build plan

1. The permission row, the pure rules and their unit tests, satisfies **AC-1**, **AC-5**, **AC-6**.
2. The three routes, the audit actions and the invite rule, with integration tests, satisfies **AC-2** to **AC-4**, **AC-7** to **AC-9**, **AC-11**.
3. The row menu, the edit dialog and the browser tests, satisfies **AC-10**.

## Consequences

**Positive**:

- Access can be ended and corrected without the terminal.
- The scope row closes with one PR and no migration.

**Negative / tradeoffs**:

- Session rows of a deactivated user stay in the table until they are next used or expire.
- A client admin still needs an admin to change a colleague's role.

**Neutral**:

- The status `archived` for users stays unused.

## Follow-up

- [ ] Spec 0005: the permission table gains `users.manage`.
- [ ] Spec 0015: tick its follow up for feature 12.
- [ ] Scope row 12: reword it; most of the row was built by specs 0004, 0005 and 0010.
