# 0009. Tenant isolation thread (walking skeleton): rationale

The decision record for [index.md](index.md). A build does not need this file.

## Context

> ⚠️ Premise note: this spec carries two things, the thread itself and the move of the sign in tables to their own database login. Two decisions in one spec is usually a smell. They stay together because ADR 0005 (owner, 21 Dec 2026) sets the login split as feature 10's first slice and names this spec as the home of its exact list, and because the thread's invite step runs on the very code the split changes. The split still ships alone, as its own PR. The feature also leans on two things that do not exist yet: the shell of spec 0008 slice 3 (for the screens) and staging itself (for the last check). Both are named as conditions in the build plan, not assumed.

Phase 0 ends when a person proves on staging that one client cannot see another (`docs/phases.md`, `docs/scope/foundation.md` row 10). The parts for that proof are built: sign in with two factor, invites for client users, six roles with a central policy, row level security, an audit log. What is missing is the path that joins them. Nothing in the product creates a client; every test seeds one with SQL. There is no way to read clients through the API, no screen where a client user sees their own client, and no test that walks the whole path as each role.

The forces:

- **The wall must be proven, not asserted.** `CLAUDE.md` rule 9 says tenant ids are never trusted from the UI and every tenant table sits behind RLS. Spec 0005 AC-4 says an out of scope record answers `404`. Each rule has its own test, but no test crosses all the layers in one go.
- **Credentials are one bug away from every module.** The feature 6 review found that `pns_app`, the login that runs every tenant query, can read and write every Better Auth table. The owner decided the fix in ADR 0005 and tied it to this feature.
- **Feature 11 owns client management.** Create, edit, deactivate, stores, return address and contract belong to Phase 1. Anything built here that feature 11 would build again is waste; anything left out that the thread needs is a gap.
- **The screens have no frame yet.** Spec 0008 slice 3 (shell, `/me/context`, the `/stores` placeholder, `/users/invites`) is not built.
- **Staging does not exist.** Feature 3 is built, but the owner has not created the Render services. The scope row says "on staging".
- **No gate script exists.** `docs/workflow.md` names `pnpm run gate phase-0`; nothing implements it.
- **Every path here is two key.** Auth, tenancy, the database package and migrations need both developers, so each PR should be small and single purpose.
- **Render could not be reached** while writing, so nothing about its behaviour beyond the repo's own files is claimed.

Not deciding means Phase 1 starts on a wall nobody has walked end to end, with passwords and sessions still readable by the tenant login.

## Options considered

### Option 1: a thin real thread on real endpoints, login split first (chosen)

Three client endpoints (create, list, get), a thin admin page, a sheet on Overview, an API test for all six roles, one browser test of the whole path, and a person's checklist on staging. The login split of ADR 0005 ships first as its own PR. (basis: `docs/scope/foundation.md` row 10; ADR 0005)

**Pros**:
- The proof runs on the same endpoints and screens real users will use, so it stays true as the product grows.
- Feature 11 starts from a working create and read and only adds to them.
- The thread is tested once, on the final login layout.

**Cons**:
- Four slices and two migrations for a feature the scope row describes in two lines.
- Depends on spec 0008 slice 3 and on staging, both outside this feature.

### Option 2: prove the wall with seeded data only

Seed two clients with SQL, add only the read endpoint, and prove isolation with an API test. No create endpoint, no screens.

**Pros**:
- Smallest build: one endpoint and one test.
- No dependency on the shell.

**Cons**:
- It does not do what the scope row says: "creates a client", "in both the API and the UI", "every step writes an audit row".
- The create path, where a forged org id would do the most harm, stays untested until feature 11.

### Option 3: build client and store management in full now

Pull feature 11 forward: create, edit, deactivate, stores, return address, contract, with the thread as its test.

**Pros**:
- One pass over the client screens instead of two.

**Cons**:
- Feature 11 is tagged "needs a decision" (contract version, return address, deactivate rules) and those are business calls nobody has made.
- It holds the Phase 0 exit behind Phase 1 work. (basis: `docs/phases.md`, phases run in order)

### Option 4: the thread first, the login split after

The same content as option 1 in the other order.

**Pros**:
- The visible thread lands sooner.

**Cons**:
- The invite and accept steps would be tested, then rewritten by the split, then tested again.
- It goes against ADR 0005, which sets the split as the first slice.

## Rationale

Option 1 is the only one that meets the scope row as written: a real create, a real invite, a refusal in the API and on screen, an audit row at every step, and a check on staging. Option 2 proves less than the row asks. Option 3 answers questions the owner has not been asked. Option 4 costs a second pass over the most sensitive code and reopens a recorded decision.

Inside option 1 the calls follow the forces. Denied reads answer "not found" because spec 0005 already set that rule and a different answer would tell a stranger which ids exist (basis: spec 0005 AC-4; no existence leak for out of scope records). Writes to `clients` and `stores` are closed to client scopes in the database now, while there is exactly one writer, because tightening a policy after features 11 and 23 ship means finding every caller (basis: least privilege; migration `0004_policy_hardening`). The code is fixed by a column grant because exports, labels and support talk will all quote it, and a grant cannot be forgotten by a later endpoint. The functions take ids and copy email and name from our own tables so a caller cannot make an auth user that disagrees with `public.users` (basis: ADR 0005, decision 5; `SECURITY DEFINER` functions with a pinned search path, as `app.open_invite`). The staging check is a person with a checklist because the gate script does not exist and writing one for a single use would be the larger build; the same path runs in CI on every PR, so the person's walk is the proof of the deployed setup, not the only proof of the logic (basis: `docs/phases.md`, Phase 0 exit check).

The cost is honest: slice 1 moves every auth path at once, and its migration cannot be rolled back under the old code. That is acceptable only because nothing but staging will ever run the old version.

## Decision log

### Owner basis

On 21 Dec 2026, before leaving, the owner said "if any questions go for recommended". Each question below was therefore answered with its recommended option, each recommended call stands, and the data model confirm was answered "This matches what I described (recommended)". The owner may overrule any line; a change comes back as an update to this spec.

### Questions for the owner (answered as recommended)

| # | Question | Answer taken |
| --- | --- | --- |
| Q1 | What does an admin enter to create a client? | Name plus a short code. The code is suggested from the name, editable before saving, unique in the org, 2 to 12 letters, digits or hyphens, shown in capitals, fixed once saved. Set for them: default warehouse, status onboarding, shipping only off, no return address |
| Q2 | What does a client user see? | Overview shows a "Your clients" sheet (name, code, status, warehouse). A row opens a read only drawer with details and stores. A link to another client's details shows the normal not found |
| Q3 | Are cross client attempts written to the audit log? | No audit row. "Not found", the same as a missing id. The request log still has it. Burst alerts come with feature 60 |
| Q4 | How is the staging check done? | A person (Ayaz, per `docs/phases.md`) walks a written checklist on staging, about 15 minutes, results in the verify ledger. The same flow runs in CI on every PR against a local stack |

### Recommended calls (all stand)

The "Not chosen" column was rebuilt from each call's wording when the spec was written; the earlier rounds were carried in summary form.

| # | Call | Not chosen |
| --- | --- | --- |
| 1 | Only an admin creates clients, through `clients.manage` | Widening the policy table to finance or supervisor |
| 2 | A new client starts `onboarding` and gets its "Manual and CSV" store in the same transaction | Making the store at the first manual order |
| 3 | `/stores` becomes a thin real page (list, one main action, read only drawer); edit, deactivate and store setup stay in feature 11 | Keeping the placeholder and creating through the API only |
| 4 | Invites get no new rule; the drawer's "Invite user" opens the existing Invites tab with the client and Client admin chosen | A second invite form inside the drawer |
| 5 | Denied means not found, in the API (`404 NOT_FOUND`) and on screen | `403` for an out of scope id |
| 6 | Three endpoints; a taken code is `409 CLIENT_CODE_TAKEN`; no idempotency key | An idempotency key on create |
| 7 | Audit action `client.created` with `client_id`; an invite naming exactly one client also carries it | Leaving invite rows without a client |
| 8 | Event `client.created` with ids only and no route yet | No event until a consumer exists |
| 9 | ADR 0005 is slice 1 in its own PR | Folding it into the clients PR |
| 10 | `DATABASE_AUTH_PASSWORD` and `DATABASE_AUTH_URL`, a pool of 5, four narrow functions; the email lookup, the two factor flag on `GET /users`, `auth.cleanup` and the two terminal commands move to the `pns_auth` connection | One wide function; a larger pool |
| 11 | Isolation tests in CI: an API test (two orgs, two clients, six roles) and a browser test of the whole thread, inside the existing `pnpm run ci` and `pnpm e2e` | A separate gate script |
| 12 | Four slices; merges on CI evidence; the scope row gets its own staging box; Phase 0 is not passed until it is ticked | Holding every merge until staging exists |
| 13 | Name 1 to 120 characters, trimmed, repeats allowed | Unique names per org |
| 14 | References name project sources only | Sources plus links |
| 15 | Writes on `clients` and `stores` need an all clients scope from now on | Leaving `FOR ALL` until feature 11 |
| 16 | The code format is a database CHECK and codes are stored in capitals | Zod only |
| 17 | The code is fixed by a column level update grant | A trigger, or an app rule only |
| 18 | No database check on the name and no new index | A length CHECK |
| 19 | No default warehouse answers `409 DEFAULT_WAREHOUSE_MISSING` and writes nothing | Asking the admin to pick a warehouse |
| 20 | Event payload `{ clientId }`, no route | A payload with name and code |
| 21 | The functions copy values from our tables | Passing email and name as arguments |
| 22 | Invite accept order: lock the user row, call `auth_set_credential`, mark the invite accepted, one transaction | Marking accepted first |
| 23 | `app.open_invite` gets one narrow `Database` method on the app login with no scope | Granting `pns_auth` execute on it |
| 24 | Migration 0006 is the auth split, 0007 the client rules | One migration for both |

### Data model confirm

Confirmed as "This matches what I described (recommended)": no new table or column; migration 0007 (client rows per create, the code CHECK, the column grant, the split policies) and migration 0006 (`pns_auth`, `pns_auth_fn`, the grants and revokes, the two SELECT policies, the four functions, the auth pool of 5).

### Conflicts found and their fixes

| Conflict | Fix |
| --- | --- |
| The blueprint calls the nav item "Clients"; `ARCHITECTURE.md` v3 calls it "Store management" | The owner chose the v3 nav in spec 0008; this spec uses it. No other disagreement between the two on this feature |
| ADR 0005 as first written did not match the code (delete on `auth.user`, refusal wording, what `pns_auth_fn` reads, who needs the secrets) | The spec holds the exact list; the ADR was amended to match and says so on its status line (the amended file is in the working tree) |
| The scope row says "on staging"; staging does not exist | Merges go on CI evidence; a separate staging box holds Phase 0 open (call 12) |
| Feature 10 overlaps feature 11 | Feature 10 owns create and read; feature 11 keeps edit, deactivate, stores, return address, contract |
| `pnpm run gate phase-0` is named but does not exist | The checklist is the Phase 0 exit check; `/sync` corrects `docs/phases.md` and `docs/workflow.md` |
| The screens need the shell of spec 0008 slice 3 | Slice 3 of this spec waits for it |
| Render not reachable, so the behaviour of a new generated secret is unknown | The runbook has the person check and add it by hand |
| On Postgres 16 a migrator that is not a superuser cannot hand a function to a new role without two grants | Migration 0006 makes both grants itself |
| A test fixture uses the client code `Q`, which the new rule refuses | The build changes it; the staging checklist looks for stored codes that break the rule |

### Added while writing (for the owner to confirm)

These were needed to leave nothing for the build to invent. None changes an answer above.

| # | Addition | Why |
| --- | --- | --- |
| W1 | The acceptance criteria text (AC-1 to AC-19) | The rounds carried decisions, not criteria wording; the criteria restate them one checkable line at a time |
| W2 | AC-18: the CI images job runs the pre deploy step as an owner that is not a superuser | The round 2 return named the first staging deploy as the proof. A migration that fails on Render after merge cannot be edited (forward only check), so the proof is moved before merge |
| W3 | Code suggestion rule: letters and digits of the name, in capitals, first 6 characters | "Suggested from the name" needs one rule |
| W4 | "Your clients" shows to every role with `clients.read` and without `clients.manage`, so finance, supervisor and operator see it too | The web may test permissions, never role names (`AGENTS.md`). Limiting it to client users would need a new permission |
| W5 | Invite create retries once when two invites for one new email collide | The email lookup now sits outside the transaction |
| W6 | Migration 0007 puts stored codes in capitals before adding the CHECK | Otherwise a stored small letter code would stop the deploy |
| W7 | The column lists for `pns_auth_fn` (`users`: id, org_id, email, name, status; `invites`: id, org_id, user_id, accepted_at, revoked_at, expires_at) | The round 2 return gave counts (five and six); these are the columns the four functions read |
| W8 | Refusals raise SQLSTATE `PA001`; accept maps it to `410 INVITE_INVALID` | A plain `42501` would hide a missing grant behind "invite invalid" |
| W9 | The auth pool size is a constant; `auth.cleanup` uses one short lived connection | Keeps one API instance at 25 connections without a new variable |
| W10 | `CREATE` on schema `app` is taken back from `pns_auth_fn` after the hand over | Least privilege; it is only needed for the `ALTER ... OWNER` |
| W11 | `client_id` also on `invite.resent` and `invite.revoked` rows, not only `invite.created` | "Invite rows" read as every audit row whose target is an invite |
| W12 | Response shapes, the stores cap of 100, archived left out of the list, drawer param `client`, invite link params `clientId` and `role`, status labels and tones | Display details no earlier answer fixed |

One point is a real conflict and is listed in index.md under Follow-up: migration 0006 does not work with the API version before it, while spec 0007 notes that migrations should stay compatible with the previous version. ADR 0005 decision 3 puts the revoke in the same migration, so the spec follows the ADR and records the cost.

## Evidence: what exists and what is missing

| Exists today | Missing, built here |
| --- | --- |
| Client user invites, API and screen (`apps/api/src/invites`, spec 0004) | Create client |
| Six roles; `clients.manage` (admin) and `clients.read` (all six) in the policy table (spec 0005) | Read clients (list, one) |
| RLS on every tenant table, `withScope`, `resolveScope` (spec 0003) | A client user's view of their client |
| `recordAudit`, `emitEvent`, registries, `GET /api/v1/audit` (spec 0006) | The audit action `client.created` |
| Staging Blueprint, pre deploy step, launcher (spec 0007) | The isolation tests across all layers |
| Tokens, components, drawer, table (spec 0008 slices 1 and 2) | ADR 0005 in code |
| | The staging check |

Code read for this spec: `packages/db/migrations/0000` to `0005`, `packages/db/src/database.ts`, `roles.ts`, `scope.ts`, `testing.ts`, `apps/api/src/invites/`, `apps/api/src/users/users.controller.ts`, `apps/api/src/auth/auth.ts`, `apps/api/src/scripts/auth-cli.ts`, `apps/api/src/deploy/runtime-env.ts`, `apps/worker/src/auth-cleanup.ts`, `packages/domain/src/policy/table.ts`, `packages/shared/src/audit.ts` and `events.ts`, `render.yaml`, `.github/workflows/ci.yml`.

## References

**Project sources** (verifiable, in this repo):
- `docs/scope/foundation.md`, row 10 (intent and "Done when"); `docs/scope/oms-core.md`, row 11 (what feature 11 keeps)
- `docs/phases.md`, Phase 0 exit check and the rule that phases run in order
- `CLAUDE.md`, rules 9, 10, 12 and 13; `AGENTS.md`, the authorization, audit and web conventions
- `ARCHITECTURE.md` section 6 (nav) and section 16 (onboarding); `docs/blueprint.md` slides 05 and 25
- ADR 0005 (`docs/adr/0005-better-auth-own-db-login.md`) and the review that led to it (`docs/reviews/2026-12-21-feature-6-auth.md`, `docs/reviews/2026-12-21-two-key-review-4-8.md`)
- Spec 0002 (clients, stores, the manual store), spec 0003 (RLS, logins, scope), spec 0004 (invites, auth tables), spec 0005 (policy table, AC-4), spec 0006 (audit and events), spec 0007 (deploy, launcher, the compatibility note), spec 0008 (nav row, drawer, AC-16 to AC-19)
- Migrations `0001_row_level_security`, `0002_authentication`, `0004_policy_hardening` (the patterns reused)

**Practices & standards**:
- Least privilege for database logins
- No existence leak: an out of scope record answers the same as a missing one
- `SECURITY DEFINER` functions with a pinned search path and schema qualified names
- Tracer bullet (walking skeleton): one thin path through every layer before any layer is thickened
- Keyset pagination for lists
