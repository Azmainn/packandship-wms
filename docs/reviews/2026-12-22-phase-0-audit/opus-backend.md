# Phase 0 backend audit (independent, whole code)

- Reviewer model: Opus 5.6. Tree: commit `c46f6c4`, clean. Not the author; no other auditor's findings seen.
- Scope: apps/api, apps/worker, packages/*, spikes, scripts, CI, Dockerfiles, render.yaml, root config, backend docs.
- **Verdict: 🟠 Changes requested.** No blocker. 4 major, 18 minor, 5 nit.
- Method: read all non-test source in scope, traced callers with `git grep`, read the installed Drizzle, pg and Better Auth source, and ran three small inline experiments (marked "reproduced"). I ran **no** test suite, build, lint, Docker or real database.
- Size: S = under half a day, M = up to two days.

## 🟠 Major

### OB-1 A database connection lost mid-query crashes the API or worker
- Where: `packages/db/src/database.ts:59-70` (`createPool`), `apps/worker/src/relay.ts:74` (`pool.connect()`).
- Wrong: `pool.on("error")` covers only **idle** clients; pg-pool removes its listener at checkout. Every `withScope` checks out a client through Drizzle's `transaction()`, which adds no listener. The comment "must not crash the process" is true only for idle ones.
- Evidence: reproduced with a fake Postgres server and pg 8.23.1: pool error listener attached, client checked out, socket destroyed. The process exited 1 with "Unhandled 'error' event" (`pg/lib/client.js:422`). No `uncaughtException` handler exists. `apps/worker/src/worker.ts:157-161` already guards this for the auth cleanup client, so the gap is known in one place only. A Postgres restart or failover during a request takes the API down, with the in-process worker.
- Fix: in `createPool` and the relay pool: `pool.on("connect", (c) => c.on("error", (e) => log(...)))`. The query still rejects normally. Add a test that calls `pg_terminate_backend` mid-transaction and then runs another query.
- Size S, risk low.

### OB-2 A migration with an older timestamp is silently never applied
- Where: `scripts/check-migrations.mjs:34-44`.
- Wrong: Drizzle's migrator compares only the **latest** applied row and skips any migration whose `when` is not newer. The script checks that old journal entries are an unchanged prefix, not that new entries are later. Two developers with parallel branches can merge an entry whose `when` is older than one already deployed.
- Evidence: Drizzle migrator source (`lastDbMigration.created_at < migration.folderMillis`). CI starts from an empty database, so it applies everything and passes; staging and production would skip the file and report success. Today's journal is in order, so nothing is broken yet.
- Fix: also fail unless `idx` and `when` strictly increase over the whole journal. Test with a bad journal.
- Size S, risk none.

### OB-3 The CI check that secrets stay out of the logs can't fail
- Where: `.github/workflows/ci.yml:157-158`.
- Wrong: `! docker logs … | grep -q …` mid-script. `bash -e` ignores the status of a `!` pipeline, and `docker rm -f api` then sets the exit code.
- Evidence: reproduced with `bash -e -c '! echo secret | grep -q secret; echo next'`: it continues and exits 0. I found no actual leak; the guard is just not working.
- Fix: `if docker logs api 2>&1 | grep -qE "<owner|app|relay|auth passwords>"; then echo "secret in logs"; exit 1; fi`. The app and relay passwords are not checked today.
- Size S, risk none.

### OB-4 Policy table, deploy code and render.yaml are not two-key paths
- Where: `.github/CODEOWNERS`; `AGENTS.md:54` says policy is covered.
- Wrong: `packages/domain/src/policy/` (who may do what; `table.ts` says a change is "a two key change") has no entry. Also missing: `apps/api/src/audit/`, `apps/api/src/deploy/`, `apps/api/src/infra.module.ts` (login boot checks), `apps/worker/` (runs with database logins), `render.yaml`, `scripts/`.
- Evidence: read the full file. Per `docs/handoff.md` branch protection is off on purpose, so nothing is enforced today; this matters when it is switched on.
- Fix: add the paths. Keep the entries for billing, pricing, wallet, wms and stock although those folders don't exist yet.
- Size S, risk none.

## 🟡 Minor

### OB-5 Two factor reset on an `invited` user leaves an account with no scopes
- Where: `apps/api/src/invites/invite.service.ts:653-706` and `accept` (about 589-611).
- Wrong: `#sendRecovery` reads `status` but never checks it. For an invited user it revokes the open invite (which holds the client and warehouse ids) and creates a `recovery` invite with none. `accept` sets the user `active` but grants scopes only for kind `invite`. A client or warehouse user ends up active with no access; re-inviting answers `existing_account`, and no endpoint edits scopes. A disabled or archived user also gets a link that can't work.
- Evidence: traced; `app.auth_reset_credentials` (migration 0006:144-164) has no status check either. Not run. Minor because the web button shows only when `mfaEnabled` (`users-list.tsx`), so it takes a direct API call or `auth:recover`. It fails closed, but needs SQL to repair.
- Fix: refuse unless `status = 'active'` (409, "resend the invite instead"). Add a test for invited and disabled.
- Size S, risk low.

### OB-6 Response time can reveal which emails have accounts
- Where: `apps/api/src/auth/auth.ts:274-300` (reset), `:443-460` (failed sign in).
- Wrong: the comment says the work is "Not awaited by Better Auth's answer". It is: `runInBackgroundOrAwait` awaits unless `advanced.backgroundTasks.handler` is set, and it is not. A known active account costs a user load, a credential query and a rate limit write; an unknown one doesn't. Only the mail send is un-awaited. A failed sign in likewise writes an audit row only for known emails. This contradicts the intent behind spec 0004 AC-10.
- Evidence: Better Auth 1.7.31 source (`password.mjs:88`). Timing **not measured**; per IP rate limits reduce the value to an attacker.
- Fix: set `backgroundTasks.handler` (catch and log errors) and move the failed sign in audit off the response path. Tests that read mail or audit rows straight after the call will need to wait.
- Size S/M, risk medium (auth).

### OB-7 Backup deadline during the dump causes an unhandled rejection
- Where: `apps/api/src/deploy/backup.ts:157-175`.
- Wrong: on abort both `exited` and the pipeline reject. The catch rethrows without ever awaiting `exited`, so Node ends the process on the unhandled rejection. The deploy still stops, but the partial encrypted file may stay and the clear error is lost.
- Evidence: reproduced the same structure with `sleep` and a 300 ms signal: the unhandled rejection fired. No test covers a deadline during the dump.
- Fix: `exited.catch(() => undefined)` right after creating it; add the test.
- Size S, risk low.

### OB-8 Errors don't all have the promised shape
- Where: `apps/api/src/common/errors.ts:4`; only `SentryGlobalFilter` is registered.
- Wrong: CLAUDE.md promises `{ code, message, details? }`. Bad UUIDs (`ParseUUIDPipe`), unknown routes, body parser 400/413 and unexpected 500s return Nest's `{ statusCode, message, error }`. The web app hides it with `HTTP_<status>` (`apps/web/lib/api.ts`).
- Fix: one global filter extending `SentryGlobalFilter`, plus a test for each of the four cases.
- Size S/M, risk low.

### OB-9 `pg` is a dev dependency of the worker but production code imports it
- Where: `apps/worker/package.json`; imports in `relay.ts:2`, `worker.ts:1`.
- Evidence: the lockfile lists `pg` under the worker's devDependencies. The `--prod` image works only because other packages bring `pg` in and it resolves by hoisting.
- Fix: move `pg` to `dependencies`; leave `@types/pg`. Size S, risk none.

### OB-10 The Argon2 spike is dead code, but holds the only hash format check
- Where: `spikes/better-auth-argon2`, `spikes/*` in `pnpm-workspace.yaml`, `README.md:15`.
- Wrong: it calls itself throwaway and its question is answered by the real auth code. It is still installed, typechecked and tested in CI and copied into Docker builds.
- Evidence: nothing imports it. `argon2id` is asserted only in the spike's test (lines 81, 122), nowhere in apps or packages.
- Fix: first add one assertion to `auth.e2e.test.ts` that the stored hash starts `$argon2id$v=19$m=19456,t=2,p=1$`; then delete the spike, the workspace glob, the README line and the lockfile entry. Leave mentions in specs and ADRs as history.
- Size S, risk low.

### OB-11 Dead exports
Each name was searched with `git grep -w` over ts, tsx, mjs, json, yaml and Dockerfiles.
- Delete, no user at all: `assertNever` (domain/index.ts), `isRole` (policy/roles.ts), `currentActor` (db/audit.ts; its comment says "for tests", none use it), `JobName` (shared/jobs.ts), `ClientStore` (shared/clients.ts), `MeContextClient` and `MeContextWarehouse` (shared/me-context.ts).
- Remove from `apps/worker/src/index.ts`, used only inside the worker: `jobIdFor`, `relayOnce`, `startRelay`, `RELAY_BATCH`, `workerEnvSchema`, `allQueueNames`, `MissingQueueError`.
- Drop only the `export` keyword, used in their own file: `auditQuerySchema`, `RESET_MAILS_PER_HOUR`, `loadUser`, `AuthSettings`, `LOCKOUT_FAILURES`, `LOCKOUT_WINDOW`, `STAFF_SESSION_MS`, `MAX_SESSION_MS`, `apiEnvSchema`, `backupStore`, `DEPLOY_ONLY_VARS`, `auditClientId`, `InviteStatus`, `REDACTED_KEYS`, `REDACT_PATHS`, `pathOf`, `BREACHED`, `breachStub`, `PasswordProblem`, `AUTH_CLEANUP_STATEMENTS`, `RELAY_INTERVAL_MS`, `RELAY_PARK_MS`, `tenantScopeSchema`, `ORDER_NUMBER_PREFIX`, `CLIENT_CODE_MIN`, `CLIENT_CODE_MAX`, `SUGGESTED_CODE_LENGTH`. `SEED_DEFAULTS`: also drop its re-export in db/index.ts. Typecheck will flag any type that must stay exported for declaration output.
- `Database.settingsOutsideScope` is a production method called only by `rls.test.ts`; move it into the test.
- Size S, risk low.

### OB-12 Three empty integration packages
- Where: `packages/integrations/{channels,payments,shipping}`: `export {}` only, no dependants, yet each has build, typecheck and test tasks.
- Fix: delete them and create each with its first adapter. CLAUDE.md says to keep adapter interfaces ready, but no interface exists here yet. If the owner prefers the placeholders, record that in AGENTS.md. Size S, risk none.

### OB-13 `auth.ts` is too long and repeats rules
- Where: `apps/api/src/auth/auth.ts` (552 lines; `authOptions` is about 440).
- Wrong: hooks branch on path strings inside one function; `checkExistingSession` (212-242) repeats session guard rules; the reset token is parsed and looked up twice (131-134, 388-392); password limits 12 and 128 are typed in (266-267) rather than using `PASSWORD_MIN`/`PASSWORD_MAX`.
- Fix: split into options, before hooks, after hooks and audit helpers; share the session check and token lookup. No behaviour change; the auth e2e tests cover it.
- Size M, risk medium. Do OB-6 first.

### OB-14 `invite.service.ts` is too long and repeats itself
- Where: `apps/api/src/invites/invite.service.ts` (728 lines).
- Wrong: `#send` and `#sendRecovery` both insert an invite, build the link, mail it and set `sentAt`; `resetTwoFactor` (649) only forwards; its comment about a null `actor` names a parameter that doesn't exist; the `/invites/options` query sits in the controller, though controllers should stay thin.
- Fix: one private "issue and mail" helper; move accept and recovery to their own file; move the query to the service. Size M, risk medium. Do OB-5 first.

### OB-15 Login boot checks exist twice and differ
- Where: `apps/api/src/infra.module.ts:17-45` and `apps/worker/src/main.ts:14-34`.
- Wrong: security checks copied by hand. The worker reports login problems but doesn't require the name to be exactly `pns_app`.
- Fix: one `assertLogins` in `@pns/db`, used by both. Size S, risk low.

### OB-16 Repeated small logic
- Keyset paging (limit + 1, slice, `nextCursor`) four times: `users.controller.ts:78`, `audit.controller.ts:80`, `clients.service.ts:169`, `invite.service.ts:426`. Add `toPage()` to `common/cursor.ts` before Phase 1 adds more lists.
- The Postgres URL Zod rule eight times: shared/env.ts (3), api config/env.ts, predeploy.ts, auth-cli.ts, setup-queues.ts, db scripts/env.ts. Export one `pgUrlSchema`.
- Queue options three times in worker `queues.ts`; `jobs.eventProbe.payload` repeats `eventJobSchema`; two different types are both called `ShipTo` (domain `policy/mask.ts`, db `ship-to.ts`), so rename one.
- Test setup: "invite, accept, enroll" is rewritten in five API e2e files (auth, auth-rules, me-context, policy, clients) plus audit, and "one user per role" in at least policy and clients. Add `invitePerson` and `makeRoleCookies` to `testing/harness.ts`; every Phase 1 endpoint needs them for role tests.
- Size S each, risk low.

### OB-17 `system.noop` queue is scaffold leftover
- Where: `packages/shared/src/jobs.ts:10`, `apps/worker/src/queues.ts`, `worker.ts`.
- Wrong: two probe queues exist. `system.event-probe` proves the relay end to end; the `system.noop` **queue** only feeds its own handler, `isHealthy()` and tests.
- Fix: point `isHealthy()` and the worker tests at a real queue, then remove the noop queue. Queues removed from code stay in the database, so delete it in setup. Keep the `system.noop` **event**: relay and audit tests use it. Size S/M, risk low.

### OB-18 CI is slower and more fragile than needed
- Where: `.github/workflows/ci.yml`, API and web Dockerfiles, `scripts/check-render-yaml.mjs:11`.
- Wrong: one serial job does apt, migrations, all tests, a Playwright install and e2e; no cache for the pnpm store, turbo or Playwright browsers; Docker copies the whole repo before installing, so every change reinstalls everything; `postgres:16` (27, 92) isn't pinned by digest; the Render check fetches a live schema with no timeout or retry, so an outage or change there blocks merges.
- Fix: cache the pnpm store and browsers, run e2e as its own job, copy manifests before source, save the schema in the repo. Durations not measured. Size M, risk low.

### OB-19 Render secret check misses URLs with passwords
- Where: `scripts/check-render-yaml.mjs:23`.
- Wrong: the pattern matches SECRET, PASSWORD, TOKEN, `_KEY`, DSN. A literal `DATABASE_URL: postgres://user:pw@…` passes. None is present today.
- Fix: also reject any value matching `://[^/]*:[^/]*@`. Size S, risk none.

### OB-20 Unused `minio` service, and the S3 store has no test
- Where: `docker-compose.yml:18-32`; `S3ObjectStore` in apps/api/src/deploy.
- Evidence: no code, test, runbook or `.env.example` entry refers to minio; backup tests use an in-memory store. The image is `latest`. So the code that uploads the production backup is never exercised.
- Fix: remove minio, or better, pin it and use it for one `S3ObjectStore` test in CI. Size S, risk none.

### OB-21 Stale comments and docs
A new developer would be misled by:
- "arrives with feature N" for shipped work: `worker/src/main.ts:6`, `worker/src/queues.ts:8`, `worker/src/worker.ts:96`, `eslint.config.ts:51`, `shared/src/jobs.ts:47`, `shared/src/errors.ts:2`, `db/drizzle.config.ts:4`, `db/src/database.test.ts:6`, `integrations/email/src/index.ts:5`.
- `shared/src/events.ts:10`: says the noop queue; it goes to `event-probe`.
- `README.md:11` (schema "arrives with feature 4"), `:27` (omits `pns_auth`), and the layout omits `integrations/email`.
- `completed-tasks.md`: stopped on 16 Dec, says hosting isn't started, and no other file refers to it. Delete.
- `backup-cli.ts:5-6`: usage names `backup:keygen` and `backup:decrypt`, which are not scripts in any package.json. Add them or print the real command.
- CLAUDE.md and ARCHITECTURE name Testcontainers; tests use a provided Postgres. The owner should confirm that wording change.
- Size S, risk none.

### OB-22 Unused or misleading configuration
- `packages/domain/package.json:10`: `--passWithNoTests` though it has tests, so losing them all would pass. Remove.
- `turbo.json` `dev.passThroughEnv`: `.env` is loaded by the app itself, and the list has names `dev` doesn't use and lacks others it does. Trim or remove after checking `pnpm dev`.
- `drizzle.config.ts` `dbCredentials`: only `generate` is run, which doesn't connect. Remove.
- `nestjs-zod`: the stated reason for staying on Nest 11 (`AGENTS.md:21`, `dependabot.yml:11,34`), yet it isn't installed or imported. Correct the reason.
- Size S, risk low.

## ⚪ Nit
- **OB-23** `infra.module.ts:99-100`: if `worker.stop()` rejects, `db.close()` is skipped. Use `try/finally`.
- **OB-24** `relay.ts:51`: module level `defaultParked` is shared state used when the argument is missing. Make the argument required.
- **OB-25** `database.ts:67` and worker `setup.ts:25` swallow errors with no log line. Log the message.
- **OB-26** `observability/logging.ts:126-161`: `explicitLevel` reads `process.env` directly only to silence tests. Set the level in the test setup instead.
- **OB-27** `sentry.ts:27-30` says "No tracing" twice.

## Looks unused but must stay
| Item | Why |
|---|---|
| `deploy/launch.ts`, `deploy/predeploy.ts` | Dockerfile CMD; Render `preDeployCommand` and CI |
| `deploy/backup-cli.ts` | Run by hand to restore (deploy runbook, spec 0007) |
| `scripts/auth-cli.ts`, `tool-env.ts` | First admin and recovery; e2e runs the built file |
| worker `main.ts` and `start` script | Planned worker split (ADR 0003) |
| `BACKUP_*` settings, S3 store | Production backup before migration (rule 13) |
| `reflect-metadata`, `rxjs` | Needed by Nest |
| `project()`, `maskShipTo`, visibility code | Rule 8, spec 0005; first used by Phase 1 endpoints |
| `orders.ts`, `ship-to.ts`, `protection.ts`, `DATA_*` keys, `dataProtectionEnvSchema` | Spec 0002, tested; wire the env schema when orders arrive |
| orders, skus and `idempotency_keys` tables | Spec 0002; removing needs a migration and gains nothing |
| `readOrgSetting`, `live_bulk_labels_enabled` | The rule 15 safety switch |
| `system.noop` event, `event-probe` queue, `handleEventOnce` | Prove relay and once-only handling end to end |
| Policy actions for later features | Spec 0005 role table |
| `MIGRATIONS_FOLDER`, `AUTH_FN_ROLE` | Used by tests |
| Migration snapshots | Drizzle needs them to generate the next migration |

## Strengths
Tenant isolation is tested against real roles and forged ids; auth, relay and app logins are properly split; migrations and backups fail closed; the outbox relay handles poison rows and concurrency, with tests.

## Suggested order
1. OB-1, 2, 3, 4, 5, 7, 9, 19: small fixes that remove real risk.
2. OB-10, 11, 12, 17, 20, 21, 22 and nits: dead code and docs.
3. OB-6, 8, 15, 16: before Phase 1 copies the patterns.
4. OB-13, 14, then 18: refactors, each in its own PR.

## Limits
- Test bodies in packages/db, the relay test and the larger API e2e files were skimmed or read by title, so redundant tests there may be missed.
- OB-5, 8, 9 and 17 come from reading code, not running it. OB-6 timing and OB-18 durations are unmeasured.
- Accepted, not a finding: under a client scope RLS still shows org-wide `users` and `user_scopes` rows; the app filters them (spec 0005).
