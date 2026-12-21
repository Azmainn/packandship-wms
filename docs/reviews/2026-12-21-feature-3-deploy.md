# Review, claude/project-thread-jfcdea (PR 85), 2026-12-21

**Reviewed by**: claude-opus-5-5, independent reviewer with no build context (author on Claude, build session)
**Scope**: 49 files, branch vs origin/main (merge base 3d98d7c), `pnpm-lock.yaml` excluded
**Verdict**: Blocked

## Summary
This branch turns the monorepo into a Render deployment. It adds a Blueprint (private API service, web service, private Postgres 16), two Dockerfiles, a pre deploy step (backup, migrate, queues, role logins, seed), a launcher that swaps the migrator login for `pns_app` and `pns_relay`, an encrypted `pg_dump` backup with read back verification, pino JSON logs with redaction, Sentry with scrubbing, and runbooks. The design is careful and most of it is well tested: the launcher, the predeploy order, the crypto format and the scrubbers all have meaningful tests, and `render.yaml` validates against Render's live schema (I checked this with a locally fetched copy of the schema). But both CI jobs on the PR head (`d982e71`) are red. The web Docker image cannot build, because the Dockerfile turns an unset build argument into an empty `API_INTERNAL_URL`, which the env schema rejects. That would break the first Render build in the same way. The backup round trip test also fails in CI because of a `pg_dump` and server version mismatch. The verify ledger's "`pnpm run ci` green" claim does not hold in CI.

## Blockers

### 🔴 Web image build fails: unset `API_INTERNAL_URL` build arg becomes an empty string, `apps/web/Dockerfile:8,11-12`
**Problem**: `ARG API_INTERNAL_URL` has no default, and `ENV ... API_INTERNAL_URL=$API_INTERNAL_URL` then sets the variable to `""` (set but empty) whenever the arg isn't passed. `apps/web/env.ts:13` validates `API_INTERNAL_URL: z.url().optional()`. An empty string is not `undefined`, so `parseEnv` throws `API_INTERNAL_URL: must be a valid url` while `next.config.ts` loads. This is confirmed by the PR's CI run: job "Docker images and Render Blueprint" (156765447441) fails at `[build 6/6] RUN pnpm turbo run build --filter=@pns/web...` with exactly that EnvError. I reproduced it locally: `API_INTERNAL_URL= API_INTERNAL_HOSTPORT=pns-staging-api:10000 NODE_ENV=production DEPLOY_ENV=staging` fails, and the same command without `API_INTERNAL_URL` passes.
**Why it matters**: CI is red, so the PR can't merge under the owner's rule. On Render the web service sets only `API_INTERNAL_HOSTPORT`, never `API_INTERNAL_URL`, so the Render build would fail the same way and staging would never come up. AC-3 and AC-10 for the web are unmet.
**Suggested fix**: Don't promote optional build args to `ENV` unconditionally. Either export them only in the `RUN` that builds (`RUN API_INTERNAL_URL=${API_INTERNAL_URL:-} ...` does not help; use a shell guard, or drop `API_INTERNAL_URL` from the Dockerfile entirely since Render only provides the hostport), or make the shared env parsing treat `""` as unset (a `z.preprocess` that maps empty strings to `undefined`, ideally in `parseEnv` for every app, because Render and Docker both produce empty values). Add a unit test for `apps/web/env.ts` covering: hostport only, explicit URL wins, empty strings, and production with neither (which must refuse).

### 🔴 Backup round trip test fails in CI: `pg_restore` of a dump made by a newer `pg_dump` into Postgres 16, `apps/api/src/deploy/backup.test.ts:100`
**Problem**: CI job "Typecheck, lint, tests" (156765447141) fails with `pg_restore: error: could not execute query: ERROR: unrecognized configuration parameter "transaction_timeout"`. The runner's `pg_dump` (from `PATH`, version 17 or later) dumps the `postgres:16` service and writes `SET transaction_timeout = 0`, which Postgres 16 rejects on restore. `runBackup` takes whichever `pg_dump` is first on `PATH`.
**Why it matters**: CI is red. The test also isn't proving what the production image does (the image pins `postgresql-client-16`, so its dumps restore into 16). The runbook's restore step (section 6) will hit the same error if the owner's laptop has a newer `pg_restore` and they restore into a 16 server with a dump from a newer `pg_dump`.
**Suggested fix**: In the CI `checks` job, install `postgresql-client-16` (PGDG, as the Dockerfile does) and run the test with that client's `pg_dump` and `pg_restore` (put `/usr/lib/postgresql/16/bin` first on `PATH`, or pass `pgDump` in the test from an env var). Optionally, make `runBackup` compare `pg_dump --version` with `server_version_num` and refuse a mismatched major version, so production can never write a dump it can't restore into the same server.

## Major

### 🟠 The Docker image claims (AC-3) are not proven for the web image, and the API image was never run as Render runs it, `.github/workflows/ci.yml:69-102`
**Problem**: Because of the blocker above, the web image has never been built anywhere, so none of these has been seen to work: the standalone path (`apps/web/server.js` under `outputFileTracingRoot` = repo root), the `.next/static` copy, `HOSTNAME=0.0.0.0` with `PORT`, and the `/healthz` answer. The API image did build in CI: `pg_dump --version` reports 16, the user is not root, and there is no `.env` or `src`. But the CI job never starts it (`node dist/deploy/launch.js`) or runs `dist/deploy/predeploy.js` against a database. So a missing runtime module in the `pnpm deploy --prod` output would only show up on Render.
**Why it matters**: Merging with only the build proven means the first real proof happens on Render, where a failure means a red deploy and no staging.
**Suggested fix**: After fixing the blocker, let the images job run green. Extend it to start the API image against a `postgres:16` service: run `predeploy.js` with a `DATABASE_MIGRATOR_URL` and the two passwords, then `launch.js`, and curl `/api/health`. That proves AC-4 and AC-5 inside the real image.

## Minor

### 🟡 API image ships test files and dev tooling (AC-3 says no test files or dev dependencies), `apps/api/Dockerfile:14-15`
**Problem**: I reproduced `pnpm --filter @pns/api deploy --prod`. The output carries `src/**/*.test.ts` from the workspace packages that have no `files` field (`@pns/domain`, `@pns/shared`, `@pns/worker`, `@pns/integrations-email`). It also carries about 600 MB of `node_modules`, including `next` (about 320 MB with SWC), `playwright-core`, `drizzle-kit`, `tsx` and `esbuild`, which come from Better Auth's optional peers. The CI check only tests `/app/src`.
**Why it matters**: Not a runtime bug, but AC-3 is not literally met. It also means slower Render builds and deploys, and a larger attack surface (CLIs inside the runtime image).
**Suggested fix**: Add `"files": ["dist"]` to those packages (as `@pns/db` already does). Look at pnpm's `peerDependencyRules` / `auto-install-peers=false` for Better Auth's optional peers, or prune them after `deploy`. Make the CI check look for `*.test.*` anywhere under `/app`.

### 🟡 The boot check does not confirm the login is `pns_app` (AC-5 wording), `apps/api/src/infra.module.ts:119-128`
**Problem**: `assertRestrictedLogin` refuses superuser, BYPASSRLS and owner logins, but accepts any other role, for example `pns_relay` if the URLs got crossed. The error message says "must use the app login (pns_app)", but the check never compares `login` with `APP_ROLE`.
**Suggested fix**: When `DEPLOY_ENV !== "development"`, also require `login === APP_ROLE`, and add a test.

### 🟡 `pg_dump` and the upload have no timeout, and a failed pipeline leaves `pg_dump` running, `apps/api/src/deploy/backup.ts:76-96,105`
**Problem**: If the encrypt, hash or write pipeline rejects, the `pg_dump` child is never killed. A stalled R2 PUT or GET waits until Render's 30 minute pre deploy limit.
**Suggested fix**: `dump.kill()` in a catch or finally block. Give the S3 client `requestHandler` timeouts, or use an `AbortSignal.timeout`.

### 🟡 `pg_dump` 16 is pinned while the database major version can change, `apps/api/Dockerfile:17-27`
**Problem**: If the Render database is upgraded to 17, `pg_dump` 16 refuses to dump it ("server version mismatch"). With backups on, every deploy then stops. That fails safe, but nothing documents it.
**Suggested fix**: Add a line to `docs/runbooks/deploy.md` (database upgrade: bump `postgresql-client-NN` first), and say so in the Dockerfile comment.

### 🟡 `S3ObjectStore` is untested against an S3 API, `apps/api/src/deploy/object-store.ts`
**Problem**: The tests use an in memory store. The real `PutObjectCommand` with a stream body and `ContentLength`, `forcePathStyle` against R2, and `GetObject` body streaming were only exercised by hand (moto, per the verify ledger). Single PUT also caps objects at 5 GB.
**Suggested fix**: Add an integration test against the docker compose MinIO (skipped when it isn't up, never in CI), and note the 5 GB cap, or use `@aws-sdk/lib-storage` multipart at the switch.

### 🟡 `/api/health` loses `release` on a 503, `apps/api/src/health/health.controller.ts:206-230`
**Problem**: `HealthCheckService.check` throws `ServiceUnavailableException` when a check is down, so the commit and env are missing exactly when they are most useful during a bad deploy.
**Suggested fix**: Catch the exception and rethrow with `release` merged into the response body, or document it.

### 🟡 The web runtime can't write `.next/cache`, `apps/web/Dockerfile:22-26`
**Problem**: The files are copied as root and the server runs as `node`. Next writes `.next/cache` (image optimiser, fetch cache) at runtime, and gets EACCES errors once any such feature is used.
**Suggested fix**: `COPY --chown=node:node` for the `.next` folder, or `RUN mkdir -p apps/web/.next/cache && chown node apps/web/.next/cache`.

### 🟡 Better Auth errors bypass Sentry, `apps/api/src/bootstrap.ts:53-66`
**Problem**: `/api/auth/*` is handled by Express middleware outside Nest, so `SentryGlobalFilter` never sees a 5xx from Better Auth (for example a database outage during sign in). AC-9 says "unhandled API errors (5xx)".
**Suggested fix**: Wrap `authHandler` in a `.catch` that calls `Sentry.captureException`, and/or report 5xx from the request logger's finish hook. Add a test.

### 🟡 The first Blueprint apply may build the web before the API's hostport exists, `render.yaml:124-129`
**Problem**: The web's `/api` rewrite is baked at build time from `API_INTERNAL_HOSTPORT`. On the very first apply, the private service's port comes from Render's port detection after its first deploy. If the value is empty or wrong when the web builds, the web either fails to build or proxies to a dead address until it is rebuilt.
**Suggested fix**: Add a step to runbook section 1: after the API is live, check `/api/health` through the web, and redeploy the web if it fails. Or set `API_INTERNAL_URL` from `fromService ... property: host` plus the known port 10000.

## Nits
- ⚪ `apps/api/src/main.ts:13`: `initSentry` runs after `@nestjs/core` and `AppModule` are imported. Sentry recommends initialising before importing anything else. Error capture through the filter still works, and tracing is off, so this is a nit. An `instrument.ts` imported first in `launch.ts` would be the clean form.
- ⚪ `apps/api/src/observability/logging.ts:93-118`: the scrubbing `Writable` is asynchronous, so lines written just before `process.exit(1)` (boot failures) can be lost. Consider `pino.destination({ sync: true })` behind the scrubber for fatal paths.
- ⚪ `render.yaml:93-95`: `TRUST_PROXY=1` is correct only because Next's proxy (httpxy, `x-forwarded-for ??=`) passes Render's `X-Forwarded-For` through without appending. Write that assumption next to the value. It breaks if Cloudflare or another proxy hop is added later.
- ⚪ `apps/api/Dockerfile:11`: `COPY . .` before `pnpm install` defeats layer caching. Copying the manifests and lockfile first, then `pnpm fetch`, would speed up CI and Render builds.
- ⚪ `scripts/check-render-yaml.mjs:11`: `fetch` of the live schema makes CI depend on render.com being up. Consider a cached fallback copy.
- ⚪ `apps/api/package.json`: `pg` and `express` were added as devDependencies. They are fine for tests, and the runtime gets `pg` through `@pns/db`, but a comment would stop someone from "fixing" it.

## Strengths
- The split between migrator and runtime logins is done right. `runtimeDatabaseEnv` is pure and tested, including a base64 generated password parsed by `pg` itself. The launcher swaps the env before `main` loads, and the spec is honest about what `/proc` still exposes.
- The backup design is solid: a per backup AES-256-GCM key wrapped with RSA-OAEP-SHA256, streamed. The plaintext never touches disk. The upload is read back and its SHA-256 compared before migrating. Production refuses to run predeploy without backup settings (enforced in the schema, and tested). Tests cover changed bytes, the wrong key and foreign files.
- The predeploy order and its failure behaviour are unit tested with injected steps, plus a real twice-in-a-row run on a fresh database.
- The log and Sentry scrubbing is defence in depth: serializers that keep no headers or bodies, redact paths, and a scrub over every finished line. The verify pass caught Drizzle `params:` leaking IPs and fixed it with tests.
- `render.yaml` validates against Render's current JSON schema. I validated it locally against a freshly fetched copy: plans `0.1c-256mb` and `0.5c-512mb`, `pserv` with `preDeployCommand`, `autoDeployTrigger: checksPass`, `ipAllowList: []` and `fromService ... hostport` all match the docs. No secret values appear in the file.

## Test coverage
Good for the deploy and observability logic: `runtime-env`, `predeploy` (unit and integration), `backup-crypto`, `backup` (integration, currently red in CI), `logging`, `scrub`, `sentry` (in a Nest app, including 4xx not sent and dead letter tags), and the env rules. The gaps:
- `apps/web/env.ts` has no test, and its empty string handling is the blocker.
- Nothing starts the built images (launch or predeploy inside the container).
- `S3ObjectStore` is never tested against an S3 API.
- No test covers Better Auth 5xx reaching Sentry.
- The boot check never asserts `login === pns_app`.

## Resolution (author, 21 Dec 2026)

- Blocker, web image build: `parseEnv` now treats an empty value as unset (Render keeps a blank `sync: false` value as "", Docker turns an unset build argument into ""). New `apps/web/env.test.ts`; shared test for the empty case. Fixed.
- Blocker, backup round trip in CI: CI installs `postgresql-client-16` and tests use `PG_BIN`; `runBackup` now refuses a `pg_dump` whose major version differs from the server's (test with a fake 17). Fixed.
- Major, images unproven: the images job now runs the pre deploy step twice and the launcher inside the API image against a `postgres:16` service, checks `/api/health` (status and commit), and checks the owner password never appears in the logs; the web image is built and `/healthz` is checked. Fixed (proof is the CI run).
- Minor, test files in the image: removed with `find ... -name '*.test.js' -delete`. The Better Auth optional peers (Next, about 600 MB) stay: recorded, costs build time only.
- Minor, boot check: now refuses any login but `pns_app` (test with the relay login). Fixed.
- Minor, no timeout and `pg_dump` left running: one 20 minute deadline (`AbortSignal`) covers the version check, `pg_dump`, the pipeline and both S3 calls; a failed pipeline kills `pg_dump`. Fixed.
- Minor, `pg_dump` 16 pinned: runbook note to bump it with any database major upgrade; the version guard fails loudly if forgotten. Fixed.
- Minor, `S3ObjectStore` untested against S3: exercised against a real S3 API (moto) in verify; 5 GB single PUT limit noted in the code. Recorded.
- Minor, `/api/health` loses `release` on 503: recorded (Render checks only the web's `/healthz`).
- Minor, `.next/cache` not writable: runtime files now owned by `node`. Fixed.
- Minor, Better Auth 5xx bypass Sentry: recorded for feature 60 (they are still logged, scrubbed).
- Minor, first Blueprint apply order: runbook step to redeploy the web once. Fixed (docs).
- Nits: recorded.
