# Review, claude/brave-tesla-kkynf2, 2026-12-22

**Reviewed by**: claude-fable-5-2 (author on Claude Opus 5.5, per the commit trailer and the verify ledger)
**Scope**: 23 files, branch vs `origin/main` (1 commit, `fdf0c95`; merge base `14375bf`), feature 10 slice 2 only (spec 0009 part A, AC-1 to AC-7, AC-11 client parts, AC-12; build plan steps 8 to 13)
**Verdict**: Changes requested

## Summary

The slice adds migration `0007_client_rules` (code CHECK, column grant, split policies on `clients` and `stores`), three client endpoints, the code rule in `@pns/domain`, the audit action and event, `client_id` on invite audit rows, and a 23 test isolation file. The code is correct where I could probe it: I found no way for any role to read or write another client's or another org's rows, the create is one transaction, the code race resolves to one winner, and the three "not found" cases are byte identical. There is no blocker. One major: the test that is meant to prove a client scope cannot update its own store asserts on a client that has no store, so it cannot fail, and no test touches the org half of the four new write policies. The database is right (probed by hand); the proof is missing. Five minors: a name with a NUL byte answers 500 and invisible names are accepted, the migration's `upper()` is not ASCII only as its comment claims, row locks on `clients` and `stores` now return nothing under a list scope, the stores cap has no test, and the new module is not a two key path.

What I ran, beyond reading: `apps/api` whole suite (162 of 162, the clients file 23 of 23), `packages/db` (81 of 81), `packages/domain` (55 of 55), `packages/shared` (10 of 10), typecheck on the four changed packages, eslint and prettier on the changed files, `scripts/check-migrations.mjs origin/main` (ok), `db:check` (no schema change; snapshot 0007 differs from 0006 only by the CHECK and key order). In throwaway databases I probed the policies and grants as `pns_app` under client, all clients, empty and missing scopes, and ran 0007 by hand over a database stopped at 0006 with awkward codes. I drove the real API with a scratch test (not committed) for edges the committed file leaves out. Everything I created is dropped and stopped. I did not run `pnpm e2e` (the ledger reports 56 of 56) or the full `pnpm run ci`.

On the four spots the verify ledger asked about: the policy split and column grant are correct (details under Strengths); the ASCII only upper-casing and the 200 character cap are right in the Zod schema, but the migration does not follow the same rule (minor 2); the copied status and channel lists are pinned by a test that runs even when the database tests skip, which is fine; the relay check is sound (it waits for `sent_at` first, so it cannot pass because the relay never ran).

## Major

### The store update wall is asserted on a client with no store, and no test reaches the org half of the new write policies, `apps/api/src/clients/clients.e2e.test.ts:656`

**Problem**: "a client scope updates zero rows, even of its own client" updates `stores` where `client_id` is C1 and expects `[]`. C1 has no store: `makeOrg` creates none and the test at line 175 says so ("no stores in the fixture"). The update returns zero rows under any policy, including the old `stores_app FOR ALL`, so the assertion proves nothing about `stores_app_update`. Separately, the only cross org write attempt in the file (`set({ orgId: b.org.id })`, line 680) stops at the column grant before any policy runs, so the `org_id = app.org_id()` half of `clients_app_insert`, `clients_app_update`, `stores_app_insert` and `stores_app_update` is never exercised from an all clients scope. `rls.test.ts:200` only checks that each table has at least one `pns_app` policy; it does not pin names, commands or expressions.
**Why it matters**: AC-7 names this behaviour and AC-12 says the isolation test checks AC-7 directly; the ledger records it as proven. Run by hand, the database holds: with a store on C1, a client scope update changed 0 rows while the read still returned it; an all clients scope of org A updating org B's client or store changed 0 rows; inserting a client or a store with org B's `org_id` failed with `42501`. So nothing is broken today, but a later migration that loosens `stores` (the spec expects feature 11 or 23 to do exactly that) could drop the wall and this file would stay green.
**Suggested fix**: give C1 a store as the owner before the update (or use the store of a client the API created), and check as the owner afterwards that its name is unchanged. Add, from an all clients scope of org A: an insert into `clients` and into `stores` with org B's `org_id` (`42501`), and an update of org B's client and store (0 rows). Consider pinning the six policy names and commands in the catalog test.

## Minor

### A name with a NUL byte answers 500; invisible and multi line names are accepted, `packages/domain/src/clients/code.ts:48`

**Problem**: the name rule is trim, 1 to 120. Run against the real API as an admin: `{"name":"A\u0000B","code":"NUL1"}` answered `500 {"statusCode":500,"message":"Internal server error"}` (Postgres `22021`, text cannot hold `0x00`); `{"name":"\u200b"}` answered `201`, as did a name with a line break.
**Why it matters**: AC-2 promises `422 VALIDATION_FAILED` naming the field for a bad name. The 500 is reported as an unexpected error (Sentry, error log) for what is plain bad input, and a zero width name shows as a blank row in the Store management table. Admin only, so the reach is small.
**Suggested fix**: refuse control characters in the name (and require at least one visible character) in `clientCreateInputSchema`, with unit cases beside the existing ones.

### The migration upper-cases with `upper()`, which is not ASCII only, `packages/db/migrations/0007_client_rules.sql:4-9`

**Problem**: the Zod rule deliberately upper-cases ASCII letters only, so `ıd` fails. The migration uses Postgres `upper()`, and on this cluster (`C.UTF-8`) `upper('ı')` is `I`. Run on a database stopped at 0006: a stored code `ıd` was rewritten to `ID` and passed the CHECK; with both `ıd` and `ID` present (distinct under `citext`) the migration failed with a unique violation on `clients_org_id_code_key`. So the comment "upper-casing cannot collide" is not true, and the spec's "only length and characters can fail" is not either.
**Why it matters**: a code is the client's fixed identifier; a migration should refuse a code it does not understand, not turn it into a different valid one. The failure mode is safe (the deploy stops) and no deployed database holds such a code today, so this is about the file being forward only: after merge it can never be corrected. The data step also has no committed test (the ledger checked `acme-1` live only).
**Suggested fix**: limit the `UPDATE` to codes that are already ASCII (for example `WHERE code::text ~ '^[A-Za-z0-9-]+$'`), so anything else reaches the CHECK and fails as documented, and correct the comment. Add a test that applies migrations up to 0006, inserts a lower case and a bad code, then applies 0007.

### Row locks on `clients` and `stores` return no row under a list scope, `packages/db/migrations/0007_client_rules.sql:28-39`

**Problem**: Postgres applies the UPDATE policy to `SELECT ... FOR UPDATE`, `FOR SHARE` and `FOR KEY SHARE`. Run as `pns_app` with a client scope: a plain select returned the caller's client; the same select with any of the three locks returned zero rows for `clients` and `stores`. Supervisors and operators also run under a list scope, not all clients.
**Why it matters**: nothing locks these tables today (the only `.for("update")` calls lock `users`), so nothing is broken. But the natural way to guard an order create or a label purchase against a store or client being archived mid transaction is a share lock, and under an operator's scope that will read as "store not found" with no error. The spec's Consequences list only the write restriction.
**Suggested fix**: record it where the next author will look: the RLS bullet in `AGENTS.md` and a line in the spec's Consequences. No code change needed.

### The 100 store cap and `storesTruncated` have no test, `apps/api/src/clients/clients.service.ts:191`

**Problem**: `get` reads 101 stores, returns 100 and sets the flag. No committed test has a client with more than one store, so the cap, the flag and "oldest first" are unproven.
**Why it matters**: branching logic named in AC-6. Run: with 101 stores inserted as the owner, a client admin got 100 stores, `storesTruncated: true`, oldest first, and the response passed its schema. It works; only the test is missing.
**Suggested fix**: one test that inserts 101 stores for a fixture client and checks the three points.

### The new module is not a two key path, `.github/CODEOWNERS:8`

**Problem**: the file lists `/apps/api/src/tenancy/` and `/apps/api/src/policy/`. Neither directory exists. The tenancy API now lives in `apps/api/src/clients/` (and the rest in `invites/`, `users/`, `packages/domain/src/policy/`), none of which is listed.
**Why it matters**: this PR needs both approvals only because it touches `/packages/db/`. A later PR that changes just `clients.service.ts` (say, the 404 rule or the scope passed to `withScope`) needs one. The gap is older than this slice, but this is the first tenancy module it applies to.
**Suggested fix**: add the real paths in the `/sync` step (a change under `.github/` is itself two key).

## Nits

- `apps/api/src/clients/clients.controller.ts:40`, a non UUID id answers 400 with Nest's body (`{ message, error, statusCode }`), not `{ code, message }`. The spec allows the pipe; slice 3's drawer must show "not available" for `?client=<junk>` too.
- `apps/api/src/clients/clients.service.ts:141`, the response is parsed after the commit. A shape mismatch would answer 500 for a client that now exists, and the retry gets 409. Parsing inside the transaction keeps it all or nothing.
- `apps/api/src/clients/clients.service.ts:69`, the default warehouse is read without a lock, so a concurrent archive can leave a new client on an archived warehouse. A share lock works here (the caller's scope is all clients), or accept it.
- `packages/db/migrations/0007_client_rules.sql:7`, the comment points to `docs/runbooks/isolation-check.md`, which arrives in slice 4, and `docs/runbooks/deploy.md` has no pre check for 0007. Safe either way: a bad code stops the deploy.
- `apps/api/src/clients/clients.e2e.test.ts:563`, "The default limit is 50" asserts only a 200.
- `apps/api/src/clients/clients.e2e.test.ts:594`, invite audit `client_id` is tested with an admin inviter only. A client admin inviter is the case where the audit insert policy (`client_visible`) decides.
- Clients that exist before this slice (test fixtures, the e2e `ACME` and `BOLT`, anything the owner inserted) have no "Manual and CSV" store. Features 16 and 22 should not assume one, or should backfill.
- `stores` keeps its table wide UPDATE grant, so an all clients scope can still change a store's `client_id` or `channel`. Outside this spec; for feature 11 to decide.

## Strengths

- The policies and grants do what AC-7 says. Probed as `pns_app`: a client scope cannot insert into either table (`42501`) and updates zero rows; `UPDATE clients SET code` is `permission denied` in a client scope and an all clients scope alike, as are `org_id`, `created_at` and `updated_at`, while the trigger still bumps `updated_at`; cross org inserts and updates fail or change nothing; with no scope the login sees zero rows; composite foreign keys stop a client on another org's warehouse and a store on another org's client.
- The create is one transaction and the race is real: six simultaneous creates of one code in two letter cases gave one `201` and five `409`, with one client, one store, one audit row and one event. The rollback test (a trigger that fails the last write) is a good way to prove all or nothing.
- Tenant ids never come from the request. The strict body refused `orgId`, `warehouseId`, `status`, `clientId` and a raw `__proto__` key; forged query params on the list changed nothing.
- Out of scope, another org and missing ids give the same `404` body from one query path, with no audit row, for all six roles. A supervisor sees a client created on their warehouse with its store; a client admin of another client gets `404` for it.
- Upper-casing ASCII letters only in the Zod rule is a careful catch, and the CHECK casts to `text` for the right reason (`~` on `citext` ignores case).
- `db:check` is clean and the snapshot adds only the CHECK, so the next generated migration starts from the truth.

## Test coverage

Covered well: the role table call by call (list, get, create) across two orgs, 401 and the two factor gate, the four rows and their rollback, validation with the field named, the taken code in any case and in another org, the code race, the three default warehouse cases, paging and archived clients, invite audit rows on create, resend and revoke, the column grant (also pinned in the catalog test), the CHECK as the owner, and the code rule and suggestion as unit tests.

Not covered: `stores_app_update` under a client scope with a real row, and the org half of all four write policies (major); the stores cap, flag and order; the migration's data step; a name with control or invisible characters; the default page size; a client admin as inviter for the invite audit rows.

## Resolution

Fixed by the author on the same branch, 22 Dec 2026. Migration 0007 is not merged yet, so its file could still change. After the fixes, `pnpm run ci` is green (api 164, db 83, domain 61, web 317, worker 26) and `pnpm e2e` passes 56 of 56.

| Finding | Outcome | Where, and the test that holds it |
| --- | --- | --- |
| Major: the store update check ran on no rows; no test reached the org half of the write policies | Fixed | `clients.e2e.test.ts`:<br>• "a client scope updates zero rows" now gives C1 a real store first.<br>• New test "an all clients scope cannot write another org's clients or stores": an update of org B's client and store changes 0 rows, and an insert of either fails with `42501` |
| Minor: names with NUL, zero width only or several lines | Fixed | The name rule refuses control, format and private use characters (`\p{C}`). Tests:<br>• `code.test.ts`: five refused names, plus names in other scripts and with accents and emoji that pass.<br>• The API validation test: NUL, zero width, line break and tab each get `422` on `name` |
| Minor: the migration's `upper()` is not ASCII only | Fixed | Migration 0007 raises only `a` to `z` (`translate`), and its comment is corrected. New `packages/db/src/migration-0007.test.ts` migrates a database to 0006, stores codes, then applies 0007:<br>• lower case ASCII is raised.<br>• `ıd` stops the migration and nothing is applied.<br>The test fails when `upper()` is put back (checked). The deploy runbook gains "Before migration 0007" with the check query |
| Minor: a locking read under a list scope returns no rows | Recorded | Spec 0009 Consequences and AGENTS.md |
| Minor: the store cap, the truncated flag and the order had no test | Fixed | "a client's detail shows its first 100 stores, oldest first": 101 stores give 100 back, oldest first, with `storesTruncated` true |
| Minor: CODEOWNERS lists folders that do not exist | Fixed | Replaced `tenancy/` and `policy/` (the guard lives in `auth/`) with `clients/`, `invites/` and `users/` |
| Nit: a non UUID id answers with Nest's 400 body | Left | The spec allows the pipe. Slice 3's drawer shows "not available" for any failed load |
| Nit: the response was parsed after the commit | Fixed | It is now parsed inside the transaction, so a shape mismatch rolls the create back |
| Nit: the default warehouse was read without a lock | Fixed | The read takes `FOR SHARE`, so an archive waits until the client is committed |
| Nit: the 0007 comment pointed at a slice 4 runbook | Fixed | It now points at the deploy runbook section |
| Nit: the default limit test asserts only 200 | Left | Proving it needs 51 clients; the cursor tests cover the paging code |
| Nit: invite audit `client_id` is tested with an admin inviter only | Left | The audit row's client is computed the same way for any inviter. The insert policy is covered by the existing audit RLS tests |
| Nit: older clients have no manual store | Recorded | AGENTS.md. Features 16 and 22 must not assume one |
| Nit: `stores` keeps its table wide UPDATE grant | Left | Outside this spec; feature 11 decides it |

Also new: an emoji built with a zero width joiner (for example a family emoji) is refused in a name. That is accepted for client names.
