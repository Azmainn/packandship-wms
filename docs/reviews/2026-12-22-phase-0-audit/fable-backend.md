# Phase 0 backend audit (whole code, not a diff)

- Reviewer model: Fable 5.2, fresh context, no build conversation.
- Repo: `/home/user/packandship-wms`, branch `claude/amazing-johnson-9i79af`, HEAD `c46f6c4`. All paths below are relative to that root.
- Area: `apps/api`, `apps/worker`, `packages/*`, `spikes/`, `scripts/`, `.github/workflows`, Dockerfiles, `render.yaml`, root config, backend parts of `AGENTS.md`. The web app is audited separately.
- Nothing in the repo was changed. No install, build, branch switch or full test run. Experiments ran in throwaway databases (created and dropped) and in standalone Node scripts under the scratchpad's `fable-exp/` folder.
- Severity scale and evidence standard: `.claude/skills/check/review-guide.md`.

## Verdict: Changes requested

0 blockers, 2 majors, 22 minors, 9 nits. Both majors are small fixes. The foundation is solid: no broken ledger, tenancy or migration rule was found. Most of the rest is cleanup that is cheap now and expensive after Phase 1 builds on it.

How to read "Evidence": **ran** = I executed it and saw the result; **read** = traced in source; **grep** = searched `apps`, `packages`, `spikes`, `scripts`, `docs/runbooks`, `.github`, `render.yaml`, Dockerfiles, including tests.

---

## Major

### FB-1 (Major) A malformed `X-Forwarded-Proto` header kills the API process
- Where: `apps/api/src/bootstrap.ts:37` (`void authHandler(req, res);`).
- What: Better Auth's node handler builds its URL from the raw `x-forwarded-proto` and `host` headers with no try/catch (`apps/api/node_modules/better-call/dist/node.mjs:5-6`). If that throws, the promise rejects, `void` drops it, and Node 24 exits on the unhandled rejection. The API also hosts the worker and the outbox relay (`WORKER_IN_PROCESS=true`), so they die with it. No sign in is needed; any allowed `/api/auth/*` path works.
- Evidence (ran): a real `betterAuth()` instance mounted the same way, request `GET /api/auth/get-session` with `X-Forwarded-Proto: a b` → `TypeError: Failed to parse URL from a b://localhost/...` → process exit code 1. A client dropping the connection mid-body does not crash it (Better Auth catches that one). No `unhandledRejection` handler exists in `apps/api/src` or `apps/worker/src` (grep).
- Reach (read): Next's rewrite passes a client-sent `x-forwarded-proto` through unchanged (`apps/web/node_modules/next/dist/server/base-server.js:619`, `??=`; `proxy-request.js` sets no `xfwd`). So only Render's edge stands between the internet and this. Whether Render's edge overwrites the header was **not verified**. Treat it as a blocker until someone checks; locally and in e2e it is reachable through the web proxy.
- Fix: `authHandler(req, res).catch(next);` so Express answers 500 and the Nest/Sentry path sees it. Add an e2e test sending the bad header and asserting the next request still answers. This also closes the handoff item "Better Auth 5xx logged but not sent to Sentry" for thrown errors.
- Size and risk: one line plus one test; low risk.

### FB-2 (Major) Inviting an email that has an open invite at another client answers 500
- Where: `apps/api/src/invites/invite.service.ts:356-375` (`#reusableInvited`) and `:79-84`, `:198` (`isNewEmailRace`).
- What: the check "its open invite is one the inviter can see" selects from `invites` inside the inviter's scope. Row level security hides the other client's invite, so the query returns no rows and `.every()` is true on an empty list. The code then updates the user's role and name, revokes nothing, and the insert hits the partial unique index `invites_one_open_per_user` (SQLSTATE 23505). That error is not the one `isNewEmailRace` handles, so the API answers 500.
- Why it matters: (1) the uniform "sent" answer for an existing email (spec 0004, no account discovery) breaks: 500 tells a client admin the email has a pending invite elsewhere; (2) Sentry noise; (3) only the unique index stops a client admin from rewriting another client's invited user row. That is a database backstop doing the work the service comment claims to do.
- Evidence (ran): throwaway database, as `pns_app` scoped to client C1, replaying the service's statements for an invited client user with an open invite into C2: locking read → 1 row `invited`; visible-invite query → 0 rows; `update users` → 1 row; revoke → 0 rows; insert → `23505 invites_one_open_per_user`; transaction rolled back. An expired but unrevoked invite behaves the same. The staff case is safe (the locking read returns 0 rows) and is the only one tested.
- Fix: treat 23505 on `invites_one_open_per_user` as the "existing account" path (same answer, notice mail), or ask the database through a narrow SECURITY DEFINER function whether any open invite exists. Add an e2e test: client admin of C1 invites an email pending at C2, expect the uniform answer and no change to the user row.
- Size and risk: small (about 15 lines plus a test); low risk.

---

## Minor: bugs, security, correctness

### FB-3 (Minor) Password reset timing differs for known accounts; the comment says otherwise
- Where: `apps/api/src/auth/auth.ts:274-302`.
- What: the comment "Not awaited by Better Auth's answer, so timing doesn't reveal accounts (AC-10)" is false. Better Auth 1.7.31 awaits the callback (`dist/api/routes/password.mjs:88` → `runInBackgroundOrAwait`, which awaits unless `advanced.backgroundTasks.handler` is set; the API sets none). For a known active user the response waits for `loadUser` (a tenant transaction), a credential read and `takeRateLimit`; for an unknown email it does not. Only `mailer.send` is detached.
- Evidence: read (library source and our options).
- Fix: detach the whole body (`void work().catch(log)`) or set `advanced.backgroundTasks.handler`; correct the comment; add a test that the handler returns before the callback resolves.
- Size and risk: small; low.

### FB-4 (Minor) A deadline or abort during `pg_dump` leaves an unhandled rejection
- Where: `apps/api/src/deploy/backup.ts:157-175`.
- What: `exited` rejects on the child's `error` event (an `AbortError` when the signal fires) while the code is awaiting `pipeline`. The catch rethrows the pipeline error and nobody handles `exited`. Node then dies on the unhandled rejection with a raw `AbortError` instead of the intended deadline message, and may skip later cleanup.
- Evidence (ran): same shape with `sleep 30` and an abort → `caught: AbortError` then `UNHANDLED REJECTION: AbortError`. The existing deadline test (`backup.test.ts:180`) only covers the stage before the dump.
- Effect: the deploy still fails (safe direction); the message is wrong and noisy.
- Fix: `exited.catch(() => undefined)` right after creating it (the later `await exited` still sees the result), plus a test with a slow fake `pg_dump`.
- Size and risk: two lines plus a test; low.

### FB-5 (Minor) The running API keeps the backup bucket credentials
- Where: `apps/api/src/deploy/runtime-env.ts:6` (`DEPLOY_ONLY_VARS`).
- What: the launcher drops the migrator URL and role passwords but not `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION`, `BACKUP_PUBLIC_KEY`, `BACKUP_BEFORE_MIGRATE`. Only `predeploy.js` needs them. Not live yet (staging has no backup vars in `render.yaml`), so fix before production.
- Evidence: read; `runtime-env.test.ts:14` asserts only the current list.
- Fix: add the `BACKUP_*` names; extend the test.
- Size and risk: tiny; low.

### FB-6 (Minor) `@pns/worker` imports `pg` at run time but lists it as a dev dependency
- Where: `apps/worker/package.json:24`; imports at `apps/worker/src/worker.ts:1`, `apps/worker/src/relay.ts:2`.
- What: the production image is built with `pnpm deploy --prod`, which leaves dev dependencies out. It works today only because `pg-boss` depends on `pg` and pnpm hoists it.
- Evidence: ran a script comparing run time imports with `dependencies` for each backend package; this was the only miss. CI's image job proves it currently boots.
- Fix: move `pg` to `dependencies`.
- Size and risk: one line plus lockfile; none.

### FB-7 (Minor) Framework-shaped errors escape the `{ code, message, details? }` convention
- Where: no catch-all filter in `apps/api/src` (grep for `@Catch(` finds none); `ParseUUIDPipe` in `invites.controller.ts:82,89`, `users.controller.ts:85`, clients controller; unknown routes.
- What: a bad UUID answers Nest's `{ statusCode, message, error }` with 400, and an unknown route the same with 404. `clients.e2e.test.ts:232` pins the 400. The web copes by falling back to `HTTP_<status>` (`apps/web/lib/api.ts`). Handoff lists this as open; it still holds.
- Fix: one global exception filter mapping `HttpException` to the house shape (and choose 400 or 422 once for bad ids), with a test for an unknown route and a bad id.
- Size and risk: about 30 lines; low, touches every error path so run the e2e suite.

### FB-8 (Minor) Carried from handoff, still true: ship-to encryption context does not bind the order row
- Where: `packages/db/src/ship-to.ts` (`shipToContext(orgId, field)`).
- What: the additional data binds org and column only, so a ciphertext copied to another order in the same org decrypts. The owner already decided this must bind the row before real data. No endpoint writes ship-to yet.
- Fix: include the order id in the context before the first order-writing feature; forward migration not needed while no data exists.
- Size and risk: small now, a re-encryption job later; do it before feature work on orders.

---

## Minor: dead code and unused things

### FB-9 (Minor) Four exports nothing uses, not even a test
- `assertNever` (`packages/domain/src/index.ts:8`), `isRole` (`packages/domain/src/policy/roles.ts:23`), `currentActor` (`packages/db/src/audit.ts:111`), `dataProtectionEnvSchema` (`packages/shared/src/env.ts:116`).
- Evidence (grep, word match across apps, packages, spikes, scripts, tests): zero references outside the defining file for each.
- Related: `.env.example` carries `DATA_ENCRYPTION_KEYS` and `DATA_INDEX_KEY`, which no application reads yet (only that unused schema names them).
- Fix: delete the first three. For `dataProtectionEnvSchema` either delete it and the two `.env.example` lines until the first feature that encrypts, or keep both with a comment naming that feature. Do not half keep it.
- Size and risk: tiny; none.

### FB-10 (Minor) Exports that are only used inside their own file
- Confirmed by grep (0 other production files, 0 tests): `auditQuerySchema` (audit.controller), `RESET_MAILS_PER_HOUR`, `loadUser`, `AuthSettings` (auth.ts), `LOCKOUT_FAILURES`, `LOCKOUT_WINDOW` (lockout.ts), `PASSWORD_MIN`, `PASSWORD_MAX` (password-policy.ts), `STAFF_SESSION_MS`, `MAX_SESSION_MS` (session-policy.ts), `apiEnvSchema` (config/env.ts), `backupStore` (predeploy.ts), `DEPLOY_ONLY_VARS` (runtime-env.ts), `auditClientId`, `InviteStatus` (invite.service.ts), `REDACTED_KEYS`, `REDACT_PATHS`, `pathOf` (logging.ts), `AUTH_CLEANUP_STATEMENTS` (worker auth-cleanup.ts), `RELAY_INTERVAL_MS`, `RELAY_PARK_MS` (relay.ts), `BREACHED`, `breachStub` (testing/harness.ts).
- Fix: drop the `export` keyword. Then add knip to CI with a small config (entry points: `main.ts`, `deploy/launch.ts`, `deploy/predeploy.ts`, `deploy/backup-cli.ts`, `scripts/*`, test files) so this stays clean.
- Size and risk: mechanical; none (typecheck proves it).

### FB-11 (Minor) `apps/worker/src/index.ts` exports far more than anyone imports
- Importers of `@pns/worker` (api predeploy, infra module, health, harness; web e2e global setup) use only `startWorker`, `RunningWorker`, `setupQueues`. Not imported through the index anywhere: `allQueueNames`, `jobIdFor`, `relayOnce`, `startRelay`, `RELAY_BATCH`, `RunningRelay`, `workerEnvSchema`, `WorkerEnv`, `MissingQueueError`, `StartWorkerOptions`, `WorkerLogger` (tests import from the source files).
- Same pattern: `apps/api/src/auth/session-policy.ts:1-4` re-exports `isStaff`, `mfaRequired`, `Role` from `@pns/domain`; four files import them from there instead of from the domain package.
- Fix: trim the index to what is used; import domain names from `@pns/domain` directly.
- Size and risk: small; none.

### FB-12 (Minor) The Argon2 spike is still a workspace member and runs in every CI run
- Where: `spikes/better-auth-argon2/` (one test file, own `better-auth`, `pg`, `@node-rs/argon2`), `pnpm-workspace.yaml:5`, `README.md:15`.
- What: its own description says "Throwaway spike (spec 0001)". The real auth module exists. But no real API test asserts the stored hash format (grep for `argon2id` or `$argon2` in `apps/api/src` tests: none), so the spike is today the only proof the hooks are used.
- Fix: add one assertion to `apps/api/src/auth/auth.e2e.test.ts` (the stored credential starts with `$argon2id$` after accept, change and reset), then delete the spike folder, the workspace line and the README line. Keep the scope note in `docs/scope/foundation.md` as history.
- Size and risk: small; low.

### FB-13 (Minor) Three empty integration packages
- Where: `packages/integrations/channels`, `shipping`, `payments` (each `export {}` plus package and tsconfig files).
- Evidence (grep): no package depends on them. They are built, typechecked and linted on every run.
- Fix: delete until features 22, 26 and 29 create them with real adapter interfaces, or keep them knowingly and say so in `AGENTS.md`. I recommend deleting: an empty package teaches a new developer nothing and CLAUDE.md's "keep adapter interfaces ready" is not met by an empty file anyway.
- Size and risk: small; none.

### FB-14 (Minor) The standalone worker entry has drifted from the in-process path
- Where: `apps/worker/src/main.ts` (whole file), `eslint.config.ts:51`.
- What: it is not deployed anywhere (no Dockerfile, no Render service; only `pnpm dev:worker` and `start`). It logs through `console.log`, has no Sentry reporter and no scrubbing (the API path has all three), repeats the login checks that `apps/api/src/infra.module.ts` (`assertRestrictedLogin`) already does, and has no test. Its comment "Structured logging (pino) arrives with feature 8" is stale: feature 8 shipped.
- Must stay: ADR 0003 and `docs/runbooks/connection-budget.md` plan the worker as its own service at the paid switch.
- Fix: move the login check into one shared function (in `@pns/db` or the worker), reuse the API's logger settings and dead letter reporter, add a smoke test that `main` refuses an owner login, fix the comment.
- Size and risk: medium (half a day); low.

### FB-15 (Minor) Test-only code on production classes and modules
- `settingsOutsideScope` on `Database` (`packages/db/src/database.ts:206`): only `rls.test.ts:337,341` calls it. Move it to `packages/db/src/testing.ts`.
- `defaultParked` in `apps/worker/src/relay.ts:51,72`: a module-level default shared by every caller of `relayOnce`; `startRelay` always passes its own. Make the parameter required.
- `scannedCount()` in `RoutePolicyCheck`: used only by `policy.e2e.test.ts:82`. Acceptable (it proves the scan is not empty); listed so nobody removes it by mistake.
- Size and risk: small; none.

---

## Minor: duplication and structure

### FB-16 (Minor) Response shapes are written twice and not checked on the server
- Where: `/me`, `/users`, `/invites`, `/invites/options`, `/audit` build plain objects in the API; the web re-declares each as Zod (`apps/web/lib/api.ts:66` onward, `invites-manager.tsx` `optionsSchema`). Clients and `/me/context` do it properly through `@pns/shared` (`meContextSchema`, client shapes).
- Why it matters: this is the "Zod at every boundary" rule applied unevenly, and Phase 1 adds money fields where `project()` needs a schema to strip cost and margin by role.
- Fix: move the five shapes to `@pns/shared`, parse on the way out in the API, import in the web.
- Size and risk: medium; low.

### FB-17 (Minor) The same lists are defined in two places and kept equal by tests
- Roles: `USER_ROLES` (`packages/db/src/schema/tenancy.ts:20`) and `ROLES` (`packages/domain/src/policy/roles.ts:2`); client roles again in `apps/web/lib/clients.ts:142` while domain's `CLIENT_ROLES` (`roles.ts:34`) is used only by a test.
- Statuses: `CLIENT_STATUSES`, `STORE_STATUSES`, `STORE_CHANNELS` (`packages/db/src/schema/tenancy.ts:19`, `catalog.ts:16-17`) and `*_VALUES` (`packages/shared/src/clients.ts:10-12`), pinned by `clients.e2e.test.ts:29`.
- Two different exported `ShipTo` interfaces: `packages/domain/src/policy/mask.ts:2` and `packages/db/src/ship-to.ts:5`.
- Fix: `@pns/db` already depends on `@pns/shared`; define each list once in `@pns/shared` (or domain for roles) and import it in the schema. Name the two ship-to types differently or share one.
- Size and risk: small; low (the Drizzle check in CI proves the schema did not move).

### FB-18 (Minor) Smaller repeats
- `packages/shared/src/jobs.ts:19-26` re-declares the event job payload that `packages/shared/src/events.ts:29-37` (`eventJobSchema`) already defines.
- The migrator URL schema `z.url({ protocol: /^postgres(ql)?$/ })` is repeated in `packages/db/src/scripts/env.ts:9`, `apps/worker/src/scripts/setup-queues.ts:6`, `apps/api/src/scripts/auth-cli.ts:29` and again in predeploy's env. Export one from `@pns/shared`.
- `apps/api/src/scripts/auth-cli.ts:30` hardcodes `"pack-and-ship"` instead of `SEED_DEFAULTS.orgSlug` (`packages/db/src/seed.ts:13`).
- `apps/api/src/auth/auth.ts:266-267` hardcodes `12` and `128` next to `PASSWORD_MIN`/`PASSWORD_MAX` in `password-policy.ts`. Also Better Auth counts UTF-16 units while the policy counts differently for non-ASCII passwords; pick one rule.
- `#send` and `#sendRecovery` in `invite.service.ts` repeat the mail send, `sentAt` update and error mapping.
- `GET /invites/options` (`invites.controller.ts:51-70`) returns the same client and warehouse lists `GET /me/context` returns; the web calls both.
- Size and risk: each tiny; none.

### FB-19 (Minor) Two files are too long to learn from
- `apps/api/src/auth/auth.ts` (552 lines): `authOptions` is one function of about 440 lines holding the allow list, lockout hooks, audit hooks, session rules and mail callbacks. Split into `auth-hooks/lockout.ts`, `auth-hooks/audit.ts`, `auth-hooks/session-rules.ts`, each returning the hook pieces, with `auth.ts` only assembling.
- `apps/api/src/invites/invite.service.ts` (728 lines): create, list, revoke, resend, preview, accept and recovery in one class. Split accept and recovery (public, token based) from manage (signed in).
- Size and risk: medium; low if done as pure moves with the e2e suite as the net. Do it before Phase 1 adds to either.

### FB-20 (Minor) Controllers hold queries; the auth module holds everything
- Queries inside controllers against "Controllers stay thin": `apps/api/src/auth/me.controller.ts:48` (`context`, about 70 lines), `invites.controller.ts:53`, `users.controller.ts:42`, `audit.controller.ts:41`. `ClientsService` shows the intended shape.
- `AuthModule` also hosts the Invites, Users and Audit controllers and `InviteService`, while Clients has its own module.
- Fix: one service per controller; `InvitesModule`, `UsersModule`, `AuditModule` importing `AuthModule` for the guards.
- Size and risk: medium, moves only; low.

---

## Minor: tests, CI, config, docs

### FB-21 (Minor) Weak and missing tests
- `apps/api/src/auth/policy.e2e.test.ts:209`: the client admin's `POST /invites` has no status assertion, so a 500 would pass. Add `.expect(201)` (or the uniform answer) once FB-2 is fixed.
- No test makes an audit write fail (`audit.write_failed` appears only in source: `policy.guard.ts:79`, `auth.ts:155,186`). Handoff item, still open.
- `backupCli` (`apps/api/src/deploy/backup-cli.ts`) has no test; the crypto under it does.
- No test shows a cron-created job arriving when the only pg-boss instance is `pns_app`. I checked it by hand (ran: throwaway database, a once-a-minute schedule fired under `pns_app` with `migrate: false`), so it works; `auth-cleanup.test.ts:36` only asserts the schedule row.
- `packages/db/src/database.test.ts` is one ping test that the health e2e already covers.
- Size and risk: small each; none.

### FB-22 (Minor) CI does repeated work and depends on an outside URL
- `.github/workflows/ci.yml:52,116`: `setup-node` without a pnpm cache; `:66,120` two cold installs; no Turborepo cache; `:79` Playwright's browser downloaded every run; `:124,160` Docker builds with no layer cache (each also runs a full install and build inside the image).
- `scripts/check-render-yaml.mjs:8-11` downloads Render's schema on every PR. A Render outage or schema change fails unrelated PRs.
- Fix: enable the pnpm store cache and the Playwright cache, cache `.turbo`, use buildx with the GitHub cache; commit a pinned copy of the Render schema and refresh it on a schedule.
- Size and risk: small; low.

### FB-23 (Minor) Env documentation is behind the code
- `.env.example` has no `DEPLOY_ENV`, `SENTRY_DSN`, `AUTH_RATE_LIMIT`, `PUBLIC_RATE_LIMIT_MAX`, or any `BACKUP_*` name, all of which the env schemas read.
- `turbo.json` dev `passThroughEnv` lacks `SENTRY_DSN`, `DEPLOY_ENV`, `AUTH_RATE_LIMIT`, `PUBLIC_RATE_LIMIT_MAX`, `SEED_ORG_NAME`. Dev normally reads `.env` through `--env-file-if-exists`, so this only bites when a variable is exported in the shell.
- `packages/db/src/testing.ts:27-29`, `packages/db/drizzle.config.ts:9` and the backend part of `AGENTS.md` fall back to `DATABASE_URL`, which is now the restricted `pns_app` login. With only that set, tests fail with permission errors instead of skipping. Drop the fallback.
- `CLAUDE.md` and `ARCHITECTURE.md` name Testcontainers in the stack; it is not installed and tests use a real Postgres through the migrator URL. Record the decision (an ADR line) or add it.
- Size and risk: small; none.

### FB-24 (Minor) Handoff items re-checked
- Still open: Idempotency-Key on `POST /invites` (`idempotency_keys` exists in the schema and its tests; no application code uses it); `project()` trusts the caller's schema (`packages/domain/src/policy/`); `@pns/domain` has one entry, so `apps/web/lib/clients.ts:1` pulls the whole package, policy table included, into the browser bundle; Better Auth 5xx not reported to Sentry (see FB-1); framework error shape (FB-7); no forced audit failure test (FB-21); API image size (not measured here; the image carries `@aws-sdk/client-s3` and the Postgres client only for the pre deploy step).
- Stale, remove from handoff: "`/change-password` allowed before two factor is set up". `BEFORE_MFA_PATHS` (`apps/api/src/auth/auth.ts:201`) excludes it and `auth-rules.e2e.test.ts:515` asserts 403 `MFA_ENROLLMENT_REQUIRED`.

---

## Nits

- **FB-25** `apps/api/src/deploy/backup-cli.ts:5-6`: the usage text names `backup:keygen` and `backup:decrypt` scripts that exist in no `package.json`; the runbook uses `node apps/api/dist/deploy/backup-cli.js keygen|decrypt`. Fix the text or add the scripts.
- **FB-26** Stale "arrives with feature N" comments for features that shipped: `packages/shared/src/errors.ts:2-3`, `packages/shared/src/jobs.ts:46-48`, `packages/db/drizzle.config.ts:4`, `packages/db/src/schema/platform.ts:38`, `packages/db/src/database.test.ts:5-6`, `apps/worker/src/queues.ts:8-9`, `apps/worker/src/main.ts:6`, `eslint.config.ts:51`, `apps/api/src/config/env.ts:20` ("Better Auth later"), `README.md:11`.
- **FB-27** `apps/api/src/config/env.ts:18-20` says `TRUST_PROXY` is 0 locally while `.env.example` sets 1; `README.md` says `db:roles` enables `pns_app` and `pns_relay` and omits `pns_auth`, and describes e2e as sign in flows only.
- **FB-28** `apps/api/src/invites/invite.service.ts:454` `#assertManager` repeats the route's `@Can("invites.manage")`; it is private and reached only through guarded routes. `authorize` (`:139`) is different and must stay: the CLI calls it without a guard.
- **FB-29** `rawBody: true` (`apps/api/src/main.ts:15`, harness) keeps a second copy of every request body with no reader yet. Keep it (rule 11), but consider turning it on per webhook route when the first webhook lands.
- **FB-30** `packages/db/src/schema/columns.ts:18` `updatedAt` helper is exported but only `timestamps()` at line 23 of the same file calls it (grep: no other file imports it). Un-export with FB-10.
- **FB-31** `apps/api/package.json`: `rxjs` and `pino` have no import in `apps/api/src`. They are peer dependencies of Nest and `nestjs-pino`, so they must stay; a one-line comment in `AGENTS.md` saves the next person the search. Root `ajv`, `ajv-formats`, `yaml` serve only `scripts/check-render-yaml.mjs`; `jiti` loads `eslint.config.ts`. All stay.
- **FB-32** `turbo.json` test `env` omits `LOG_LEVEL`, which `logging.test.ts` reads, so a cached result can ignore a changed value. Harmless today.
- **FB-33** `packages/db/src/scripts/*` and `apps/worker/src/scripts/setup-queues.ts` each print their own failure line; one shared `runScript(main)` helper would do.

---

## Looks unused but must stay

| Thing | Why it stays |
|---|---|
| `apps/api/src/deploy/backup-cli.ts` | knip false positive. `docs/runbooks/deploy.md:75,84` and spec 0007 AC-7 run it as `node apps/api/dist/deploy/backup-cli.js`. |
| `apps/api/src/deploy/launch.ts` | The image's `CMD` (`apps/api/Dockerfile:37`). |
| `apps/api/src/deploy/predeploy.ts` | Render `preDeployCommand` (`render.yaml:55`) and CI's image job. |
| `apps/api/src/deploy/tool-env.ts`, `scripts/auth-cli.ts` | Owner tools run from the Render shell (`auth:invite-admin`, `auth:recover`). |
| `apps/worker/src/main.ts` | Entry for `pnpm dev:worker` and the future worker service (ADR 0003). See FB-14 for its drift. |
| `packages/db/src/protection.ts`, `ship-to.ts`, `orders.ts` (`createDataProtection`, `encryptShipTo`, `decryptShipTo`, `shipToSearch`, `createOrderOnce`, `csvSourceId`, `manualSourceId`, `nextOrderNumber`) | Used only by `schema.test.ts` and `protection.test.ts` today, but they are spec 0002's tested acceptance criteria (AC-6, AC-7, AC-11, AC-12) and the first order feature builds on them. See FB-8. |
| `readOrgSetting`, `orgSettingsSchema` (`packages/shared/src/settings.ts`) | Test-only today; the rule 15 gate (live bulk label buying) reads settings through them. |
| `project`, `maskShipTo` (`packages/domain/src/policy/`) | Test-only today; spec 0005 AC-5 and AC-6, needed by the first money or address endpoint. |
| `idempotency_keys` table | Spec 0002 AC-10; first money or stock command uses it. |
| `MigratorDatabase` | Auth CLI and tests. |
| `withRolesLock`, `testKey`, `testBaseUrl`, `createTestDatabase` (`packages/db/src/testing.ts`) | Shared test helpers imported by db, worker and api tests. |
| `citext` (`packages/db/src/schema/columns.ts`) | Used by five schema files. |
| `assertRestrictedLogin`, `AUTH_POOL_MAX`, `handleEventOnce`, `eventJobSchema`, `allQueueNames`, `MissingQueueError`, `workerEnvSchema` | Each has a production or test caller (grep); only their export through the worker index is surplus (FB-11). |
| `system.noop`, `system.event-probe`, `system.dead-letter` queues | Health check and relay tests send through them; the dead letter queue is the retry floor. |

## Checked and found sound (no finding)

- Connection budget: `DATABASE_POOL_MAX` feeds both the app pool and pg-boss (`apps/api/src/infra.module.ts:58,74`); `docs/runbooks/connection-budget.md` counts both (25 per instance). Consistent.
- Daily `auth.cleanup` cron under the `pns_app` login: fires (ran, see FB-21).
- Run time imports against declared dependencies for every backend package: one miss (FB-6).
- Row level security: policies in migrations 0001 to 0007 with catalog tests; `FOR UPDATE` reads respect the update policy (ran); SECURITY DEFINER functions are narrow and owned by `pns_auth_fn`.
- Deny by default: `RoutePolicyCheck` refuses to boot with an unmarked route; guard order CSRF → session → policy.
- Env parsing never prints values; logs and Sentry events are scrubbed with tests; Actions and base images are pinned by digest.
- Outbox relay: `SKIP LOCKED`, per-row savepoints, parking, deterministic job ids; tested.
- Backups: encrypted stream, read-back verification, version check; tested apart from FB-4.

## Not covered

- Test file bodies were read in part (names and selected sections), not line by line.
- No full suite, build or image build was run (shared working tree). Claims marked **ran** used throwaway databases and standalone scripts only.
- Whether Render's edge overwrites `X-Forwarded-Proto` (FB-1) and the real API image size (FB-24) were not measured.
- Specs 0002 to 0009 were consulted for the acceptance criteria cited, not re-audited clause by clause.

## Suggested order

1. FB-1, FB-2 (with the FB-21 assertion), FB-3, FB-4, FB-5, FB-6.
2. Dead code sweep: FB-9, FB-10, FB-11, FB-12, FB-13, FB-15, then knip in CI.
3. Shapes and lists: FB-16, FB-17, FB-18, FB-7.
4. Structure before Phase 1 adds to it: FB-19, FB-20, FB-14.
5. CI, env and comments: FB-22, FB-23, FB-25 to FB-33; update handoff per FB-24; decide FB-8 before the first order feature.

Reviewed by Fable 5.2.
