# Review, local/audit-4 (commit 352998d), 2026-12-22

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6, per the commit trailers)
**Scope**: 51 files, `local/audit-4` against `origin/main` (merge base `8937a36`), three commits, server side only. The web half of "PR 4: patterns Phase 1 will copy" is on another branch and is not reviewed here.
**Verdict**: Changes requested

## Summary

The branch closes the ten backend findings it names with small, mostly mechanical changes, and nothing that should have stayed the same has moved: no rule in `CLAUDE.md` is broken, no migration changed, the database schema is identical, and CI and the browser tests pass. One thing must be fixed before Phase 1 copies it: the new error filter treats any thrown error that carries a numeric `status` of 400 to 499 as the caller's mistake, so a carrier or channel client's "401 from the provider" will be answered as our 401, with no log line and no Sentry event. The rest is five minors (the shape is not yet on every answer, two new hand typed lists, the audit list left out, untracked work after the answer, documents not updated) and a few nits.

## What I ran

All in my own worktrees of `352998d` under the scratchpad, removed afterwards. Nothing in `audit4` was changed except this file.

- `pnpm run ci`: exit 0. domain 3 files, shared 3, email 1, db 10, worker 4, api 24, web 17; script tests, knip, lint and format pass.
- `pnpm e2e` under the shared lock: 67 passed.
- `pnpm --filter @pns/db run db:check`: "No schema changes, nothing to migrate". The CHECK constraints built from `ROLES`, `CLIENT_STATUSES`, `STORE_STATUSES` and `STORE_CHANNELS` did not move.
- The new timing test against the old `auth.ts` (file taken from `origin/main`): it fails by timeout. So the test can fail, and it fails for the right reason.
- `audit.e2e.test.ts` and `auth-rules.e2e.test.ts` four times in a row: 45 of 45 each time. The audit rows now written after the answer did not make them flaky.
- A probe test of `ApiErrorFilter` with a recording Sentry transport (results in J1 and M1).
- Read the installed Better Auth 1.7.31 (`create-context.mjs`, `password.mjs`, `rate-limiter/index.mjs`), `@sentry/nestjs` 11.28 (`SentryGlobalFilter`) and Nest's `BaseExceptionFilter` for the behaviour the changes rely on.
- Not run: the Docker images job, anything on Render. There is no verify file for this branch, so nothing the author proved in the running app is on record.

## Is each finding closed?

| Finding | Closed? | Note |
|---|---|---|
| OB-6, FB-3 timing | Yes | Better Auth calls `sendResetPassword` and, with `backgroundTasks.handler` set, no longer waits for it; the failed sign in audit is no longer awaited. The test holds `users` and `audit_log` locked and both calls still answer. See M4 for how the work is run |
| OB-8, FB-7 error shape | Mostly | Unknown route, bad id, bad JSON, too large and unexpected 500 are in our shape and tested. Not closed: J1, M1 |
| FB-8 ship-to bound to its order | Yes | Order id is in the associated data; unit test covers another org and another order, the database test decrypts with the row's id. No data exists (no endpoint or seed writes orders), so no migration is needed |
| FB-16 shapes once | Four of five | `/me`, `/users`, `/invites`, `/invites/options` are in `@pns/shared` and parsed on the way out. `/audit` is not (M3) |
| FB-17 lists once | Yes for the lists named | Roles from `@pns/domain`, client and store lists from `@pns/shared`, the two "kept equal by a test" tests are gone because there is nothing left to compare. But the new shapes add two fresh copies (M2). The web's client role list is the web branch's |
| OB-16 small repeats | Yes | `toPage` in all four lists, one `pgUrlSchema` (no other copy left), one queue options object (same values as before), `ShipToView` rename, `makeAdmin` / `invitePerson` / `makeRoles` used by six test files |
| FB-18 smaller repeats | Part | Done: URL schema, `SEED_DEFAULTS.orgSlug`, `PASSWORD_MIN` / `PASSWORD_MAX`, `#mail` and `#markSent`. Not done and not recorded: the password length is still counted two ways, and `/invites/options` still repeats `/me/context` (nits) |
| FB-20 thin controllers, modules | Yes | One service per controller; `InvitesModule`, `UsersModule`, `AuditModule`; `AuthModule` keeps sign in and the guards. The route policy check still sees every route (the API boots and its tests pass) |

## Behaviour that changed

Intended, and I found nothing beyond this list:

- Framework 4xx and unexpected 500 bodies have a new shape. Nothing in `apps/web` reads `statusCode`.
- The reset mail goes out after the answer; a failed mail is logged, as before.
- The `auth.sign_in_failed` audit row is written after the answer (M4).
- Better Auth's pruning of old rate limit rows also runs after the answer now, because the same handler serves it. Harmless.
- The ship-to associated data has a new format, and `createOrderOnce` makes the order id itself (`randomUUID()`, version 4, like the column default).

Unchanged, checked: queue options, the invite role list, every moved query (line for line), paging results, `SEED_ORG_SLUG` default.

## Major

### J1. Any thrown error with a `status` of 400 to 499 is answered as the caller's mistake and never reported, `apps/api/src/common/error.filter.ts:20`
**Problem**: `toApiError` reads `status` from anything that is not an `HttpException`, to catch the body parser's errors. It does not check that the error came from the body parser. Probe, a controller throwing a plain `Error` with a `status` field:

```
status: 401 -> 401 {"code":"HTTP_401","message":"The request is not valid"}  sentry events: 0
status: 404 -> 404 {"code":"NOT_FOUND","message":"Not found"}                sentry events: 0
status: 429 -> 429 {"code":"HTTP_429","message":"The request is not valid"}  sentry events: 0
```

The error is turned into an `ApiError` before `SentryGlobalFilter` sees it, so it is treated as expected: no Sentry event and no log line. On `origin/main` the same error answered 500 and was reported.
**Why it matters**: nothing throws such an error today, which is why the tests pass. Phase 1 adds the code that does: HTTP clients for Shopify and Calatonship. Errors from undici, axios and most hand written `ProviderError` classes carry the provider's `status`. An uncaught "401, our API key was refused" or "404, no such shipment" from a carrier would reach the user as their own 401 or as "Not found" (which this API also uses for records outside the caller's scope), and nobody would be told. That is a server fault hidden in the one place every Phase 1 endpoint will rely on.
**Suggested fix**: recognise the body parser's errors by what only they have (its `type` field, such as `entity.too.large` and `entity.parse.failed`, or the `expose` flag of `http-errors`), and let every other non `HttpException` go to `handleUnknownError`. Add a test that an `Error` with `status: 401` answers 500 `INTERNAL_ERROR` and is reported.

## Minor

### M1. The shape is not yet on every answer, and the bad id decision is not written down, `apps/api/src/common/error.filter.ts:20-27`
**Problem**: three gaps against the comment "Every error answers `{ code, message, details? }`; only the health check keeps its own":
- A Nest 5xx exception that is not an `ApiError` keeps Nest's shape. Probe: `InternalServerErrorException` answers `{"message":"Internal Server Error","statusCode":500}`. The range check at line 20 lets every 5xx `HttpException` through to make room for the health check.
- Every framework 4xx other than 404 and 413 gets the message "The request is not valid", also a 401, 403 or 429 (probe: `ForbiddenException` answers `HTTP_403`, "The request is not valid").
- FB-7 asked to choose 400 or 422 once for a bad id. A bad path id is now 400 `BAD_REQUEST` with no details, a bad query or body is 422 `VALIDATION_FAILED` with the field. Nothing says this is the rule.
**Why it matters**: Phase 1 will copy `@Param("id", ParseUUIDPipe)` and will throw the odd Nest exception; the web's `HTTP_<status>` fallback can only go when the shape really is universal.
**Suggested fix**: map a non `ApiError` 5xx `HttpException` to `INTERNAL_ERROR` too, exempting the health check by name rather than by status range; take the message from the status (Node's `STATUS_CODES`) instead of one sentence for all; record the 400 or 422 choice in `AGENTS.md`.

### M2. The new shapes add two hand typed copies of database lists, `packages/shared/src/users.ts:31` and `:47`
**Problem**: `status: z.enum(["invited", "active", "disabled", "archived"])` repeats `USER_STATUSES` (`packages/db/src/schema/tenancy.ts:21`) and `kind: z.enum(["invite", "recovery"])` repeats `INVITE_KINDS` (`packages/db/src/schema/auth.ts:144`). No test compares them. `visibility` at line 21 is two bare strings where `@pns/domain` has exact types (`full`, `client_price`, `none`; `full`, `masked`).
**Why it matters**: this is FB-17 again, in the file that closes FB-17. The shapes are strict and parsed on the way out, so a status added to the database list and not here turns `GET /users` into a 500 for everyone. The visibility field is what the web will use to decide whether money is shown.
**Suggested fix**: do what this branch already did for client statuses: keep the two lists in `@pns/shared`, import them in the schema; type `visibility` with enums built from the domain's values.

### M3. The audit list still answers an unchecked object, `apps/api/src/audit/audit.service.ts:37`
**Problem**: FB-16 named five shapes. `GET /audit` has no schema in `@pns/shared` and is not parsed on the way out. The POST answers of the same controllers (invite create, resend, revoke, preview, accept, the two factor reset) are not parsed either.
**Why it matters**: the pattern is "parse on the way out", and Phase 1 will copy what it sees. The audit list is the one most likely to gain a field nobody meant to send, because `details` is free form JSON.
**Suggested fix**: add `auditListSchema` and parse with it; decide whether write answers follow the same rule and say so in `AGENTS.md`. If either is left on purpose, record it in the work list.

### M4. Work after the answer is not tracked, and its failures can't reach our log, `apps/api/src/auth/auth.ts:376` and `:522`
**Problem**: two mechanisms now run work after the response: Better Auth's `backgroundTasks.handler`, and `void auditSafely(...)`.
- The handler's `catch` (`auth.background_failed`) cannot fire for any call Better Auth makes today: `runInBackgroundOrAwait` attaches its own `catch` first and logs through Better Auth's console logger, outside pino and Sentry. The line also carries no error name.
- Nothing waits for this work at shutdown. A deploy that stops the process between the answer and the mail loses the reset mail after the user was told to check their inbox, and loses the audit row.
- The failed sign in row's `occurred_at` is now the time of the write, and two rows can land out of order (a quick success after a failure can be recorded first). The lockout test relies on that order.
**Why it matters**: acceptable for these two cases, since spec 0006 already says an auth audit failure never blocks the answer. But this branch is the pattern set, and `void promise` is the wrong thing for Phase 1 to copy for anything that changes money, stock or an order: those stay in the transaction or go through the outbox.
**Suggested fix**: one small helper for "after the answer" work that keeps the pending promises, logs a failure with its error name through the app's logger, and is awaited in a shutdown hook; pass the event time to the audit write; add a line to `AGENTS.md` saying when this is allowed (best effort security events and mail only).

### M5. The work list and the documents still describe the old state, `docs/reviews/2026-12-22-phase-0-audit.md:85-91`
**Problem**: the work list says each change to it goes in the pull request that does the work; its PR 4 rows still read `next`, and the parts left open (M3, the two FB-18 items in the nits) have no `left` or `keep` entry. `docs/handoff.md:76` still says unknown routes return the framework's shape. Spec 0002 (`index.md:91`) still shows `encryptShipTo(orgId, address)`, spec 0005 (`index.md:98`) still describes the roles test that was deleted, spec 0004 (`index.md:81`) the mail "without awaiting it". `AGENTS.md` names none of the new patterns: `toPage`, `ApiErrorFilter`, shapes in `@pns/shared` parsed on the way out, where a value list lives (domain for roles, shared for statuses), one service and module per controller, `makeAdmin` / `invitePerson` / `makeRoles`.
**Why it matters**: the point of this PR is that Phase 1 copies these patterns, and the agents that build Phase 1 read `AGENTS.md`, not this diff.
**Suggested fix**: update the list and the handoff here or in the combined PR 4, and add the patterns to `AGENTS.md` in the sync step.

## Nits

- `apps/api/src/common/cursor.ts:74`, `toPage` has no unit test in `cursor.test.ts` (the four list tests cover it), and each caller strips `at` by hand.
- `apps/api/src/auth/auth-rules.e2e.test.ts:85`, the error shape test sits in the sign in rules file; it belongs next to the filter.
- `apps/api/src/auth/auth.ts:317`, the FB-18 note stands: the policy counts code points, Better Auth counts UTF-16 units, so a password of 65 to 128 emoji passes one and fails the other.
- `apps/api/src/invites/invite.service.ts:565`, `/invites/options` still returns what `/me/context` returns (FB-18); record it as kept or left.
- `apps/api/src/invites/invites.controller.ts:34`, the controller still takes the database for its rate limit.
- `packages/shared/src/users.ts:57`, a third copy of the `{ id, code, name }` entry (`me-context.ts:10`, `clients.ts:20`); `z.iso.datetime()` here, `{ offset: true }` in `clients.ts`.
- `packages/db/src/orders.ts:1-2`, two imports from `node:crypto`.
- `packages/db/src/protection.test.ts:137`, the test now also covers another order; its title says only another org.

## Strengths

- The timing test is the right kind: it holds the two tables that only a known email touches and shows both calls still answer. It fails on the old code.
- Parsing strict shapes on the way out fails closed: a field that should not leave becomes a 500 in a test, not a leak. That is the right default before money fields arrive.
- The lists moved without moving the schema, and the tests that only existed to keep two copies equal were deleted rather than kept.
- The harness helpers remove about 150 lines of repeated setup and give Phase 1 a one line "one user per role".
- The moves are pure: every query in the new services is the old one, with the caller's scope passed through unchanged.

## Test coverage

Covered: the four framework error cases and the 500 body; the timing fix; the order binding (unit and database); every list's paging through `toPage`; the four parsed shapes through the existing role and isolation tests, which now run through the strict schemas. No endpoint was added, so no new isolation or role test is owed.

Not covered: an error with a `status` that is not the body parser's (J1); a 5xx Nest exception and a framework 401, 403 or 429 (M1); a failure of the work that runs after the answer (M4).

## What was done (author, 22 Dec 2026)

- **J1** fixed: only Nest's own errors, the body parser's and a path that can't be decoded count as the caller's mistake. A plain error with `status: 401` is a reported 500 (tested).
- **M1** fixed: an unplanned Nest 5xx has our shape and is reported; 401, 403 and 429 say what they mean; the 400 or 422 choice is written on the filter.
- **M2** fixed: `USER_STATUSES` and `INVITE_KINDS` live in `@pns/shared` and the schema imports them; `visibility` lists its values.
- **M3** fixed for `/audit` (`auditListSchema`). The small POST answers (`{ status: "sent" }`, `{ revoked: true }`) are typed literals with nothing read from the database, so they are not parsed.
- **M4** fixed: `BackgroundWork` runs it, shut down waits for it (10 seconds at most), its comment says what it is not for, and a failed reset mail is logged by us. Accepted: a failed sign in is recorded with the time it was written, milliseconds later.
- **M5** fixed: work list, handoff, three specs and `AGENTS.md`.
- **Nits**: the double import and the test title are fixed; `/invites/options` and the two ways to count a password are recorded as kept in the work list. The rest is left.
