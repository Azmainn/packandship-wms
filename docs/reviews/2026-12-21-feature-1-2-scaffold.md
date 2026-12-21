# Review, features 1 and 2 (PRs 64, 65) as they stand on main, 2026-12-21

**Reviewed by**: Claude Sonnet 5.5 (author on a different model)
**Scope**: about 90 files in range, judged on current main (CI workflow, env parsing, health, worker lifecycle read in full)
**Verdict**: Approve with nits

## Summary
Scaffold and tooling are in good shape. CI uses read-only permissions, SHA-pinned actions and no secrets or untrusted-input interpolation. Env parsing never prints values, and health returns only fixed strings. Remaining items are minor: a few worker lifecycle gaps, an unpinned scanner image, and CODEOWNERS coverage of supply-chain files.

## Minor
### 🟡 Standalone worker skips the restricted-login check, `apps/worker/src/main.ts:12`
**Problem**: The API calls `assertRestrictedLogin` before use, but the standalone worker entry connects with whatever `DATABASE_URL` is and runs auth cleanup and (later) job handlers without that check.
**Why it matters**: If the worker service is given the migrator or owner URL, RLS is silently bypassed for every job (CLAUDE.md rule 9).
**Suggested fix**: Run the same login check in `main.ts` (or inside `startWorker`) before `boss.start`.

### 🟡 Worker start and shutdown leak on partial failure, `apps/worker/src/worker.ts:64`, `apps/worker/src/main.ts:22`, `apps/api/src/infra.module.ts:62`
**Problem**: (a) Only the queue-existence loop is inside the try; if `boss.start()` or a later `boss.work()` throws, the pg-boss pool is never stopped. (b) `shutdown()` in `main.ts` has no catch: a failing `stop()` is an unhandled rejection and the process exits via the rejection path, not cleanly. (c) `InfraModule.onApplicationShutdown` closes the DB only if `worker.stop()` succeeds. (d) A second SIGTERM is ignored because of `once`.
**Why it matters**: Leaked connections and noisy or non-zero shutdowns on deploy; the graceful stop is capped at 10 s, which is fine, but failures are unhandled.
**Suggested fix**: Wrap start-to-registered in one try with a non-graceful stop on failure; use try/finally in shutdown paths and log stop errors.

### 🟡 Gitleaks image not pinned by digest, `.github/workflows/ci.yml:79`
**Problem**: Actions are SHA-pinned (good, and AGENTS.md says so) but the scanner runs from a mutable tag `ghcr.io/gitleaks/gitleaks:v8.30.1` via `docker run`. Dependabot's github-actions ecosystem will not update it.
**Why it matters**: Inconsistent with the pinning claim; tag can be repointed. The job has no secrets, so impact is low.
**Suggested fix**: Pin by digest, or use a SHA-pinned action. Also set `persist-credentials: false` on both checkouts, since neither job pushes.

### 🟡 CODEOWNERS leaves supply-chain and gate files single-key, `.github/CODEOWNERS`
**Problem**: `pnpm-workspace.yaml` (`allowBuilds`, install-script allowlist), `scripts/check-migrations.mjs` (the forward-only gate), `.husky/`, and `eslint.config.ts` (domain-purity rule) are not listed.
**Why it matters**: One reviewer can weaken the forward-only check or allow a new install script, which are controls the two-key rule exists to protect.
**Suggested fix**: Add those paths to the two-key list.

### 🟡 Web proxy target silently defaults in production, `apps/web/env.ts:9`
**Problem**: `API_INTERNAL_URL` defaults to `http://localhost:4000` and is baked in at build time, so a missing variable in a production build yields a working build that proxies to nothing.
**Why it matters**: Fails at request time, not at boot or build.
**Suggested fix**: Require it when `NODE_ENV=production`.

### 🟡 Health coverage and cost, `apps/api/src/health/health.controller.ts`, `health.e2e.test.ts`
**Problem**: Only the "up" case is tested; the down paths (DB unreachable, queue stopped, no leakage of the error message) are not. The endpoint is public and runs a DB query and a pg-boss query per call with no throttle.
**Why it matters**: The no-leak behaviour is the key property and is untested; a cheap unauthenticated DB hit is a mild amplification vector.
**Suggested fix**: Add a down-state test asserting the 503 body holds only fixed strings; rate limit at the edge or cache the result for a few seconds.

## Nits
- ⚪ `.github/workflows/ci.yml:10`, `cancel-in-progress` also cancels in-flight runs on `main` pushes; scope it to non-main refs so every main commit gets a full result.
- ⚪ `.github/workflows/ci.yml:68`, `check-migrations` on a force-push `before` SHA that is missing from the clone will fail with a git error rather than the script's own message.
- ⚪ `docker-compose.yml:21`, `minio/minio:latest` is unpinned (dev only).
- ⚪ `apps/api/src/config/env.ts:13`, `DATABASE_URL` and the app password values are not checked for being the well-known local ones when `NODE_ENV=production`.

## Strengths
- CI: `permissions: contents: read`, SHA-pinned actions, no secrets, no `pull_request_target`, `github.event` values used in `run` are SHAs only, timeouts set, Postgres service on CI-only credentials, tests fail rather than skip under `CI`.
- `parseEnv` reports variable names and rules only, never values; the API start path prints only the error message; `x-powered-by` is off, body size capped, CORS off.
- Health returns fixed strings (`unreachable`, `not started`) and swallows the underlying error; no tenant data.
- Worker: `migrate: false` with a missing-queue check, `error` listener attached, graceful stop with timeout, API vs worker consume split.
- Forward-only migration script also guards the journal prefix.

## Test coverage
Configured (Vitest). Env defaults and one failing case, worker send/handle/payload rejection, and health up are covered. Not covered: health down states, worker shutdown and partial-start failure, standalone `main.ts`, most of the env `superRefine` rules (some may sit in later feature tests).

## Resolution (21 Dec 2026)
- Fixed: the standalone worker refuses an owner or BYPASSRLS login (same check as the API).
- Fixed: gitleaks pinned by digest; `persist-credentials: false` on both checkouts.
- Fixed: production web builds refuse a missing `API_INTERNAL_URL`.
- Open: partial start or stop cleanup in worker and API, health down state test and throttle, more two key paths in CODEOWNERS (feature 8 / owner). Found in verify: unknown routes answer Nest's default 404 body, not `{ code, message }` (feature 8, error handling).
