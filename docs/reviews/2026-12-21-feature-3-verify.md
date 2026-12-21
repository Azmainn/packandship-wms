# /check verify environments and deploy pipeline (spec 0007) · PASS with 2 items blocked until CI and Render

**10 of 12 criteria met with evidence from the running app; AC-1 (Render side) and AC-3 (image build) can only be proven by CI and the first Render deploy, so they are marked blocked here, not met.**

How it was run (21 Dec 2026): the API was built and packaged exactly as the Dockerfile does it (`pnpm turbo run build --filter=@pns/api...`, then `pnpm --filter @pns/api deploy --prod /tmp/apiout`), and run from that folder with only the env Render would give it (`DATABASE_MIGRATOR_URL`, the two role passwords, `DEPLOY_ENV=staging`, `NODE_ENV=production`, no `DATABASE_URL`). Postgres 16 local; an S3 server (moto) stood in for R2; a small local HTTP server stood in for Sentry. The web standalone build ran with `node .next/standalone/apps/web/server.js`. Docker is not available in this session.

## Evidence ledger

| AC | What was run | What was seen | Verdict |
|---|---|---|---|
| AC-1 | `node scripts/check-render-yaml.mjs render.yaml` against Render's live schema; then with a literal `SENTRY_DSN` value and a bad plan | `matches Render's Blueprint schema`; the broken copies fail with `SENTRY_DSN has a literal value` and `/databases/0/plan must be equal to one of the allowed values` | met for the file; creating it on Render is blocked (owner step) |
| AC-2 | read `render.yaml` | both services `autoDeployTrigger: checksPass`, `branch: main`, `buildFilter` paths per service | met (Render applies it; first real proof is the first merge) |
| AC-3 | Docker build | no Docker here; the CI job `Docker images and Render Blueprint` builds both images, checks `pg_dump` 16, non root user, no `.env` or `src`, and `/healthz` | blocked until CI runs on the PR |
| AC-4 | `node dist/deploy/predeploy.js` twice on a fresh database `pns_deploytest` | exit 0 both times; lines `migrations applied`, `queues up to date`, `pns_app and pns_relay can log in`, `seed done`; second run changed nothing | met |
| AC-5 | `node dist/deploy/launch.js` with no `DATABASE_URL`; then with the migrator as `DATABASE_URL` | `/api/health` 200 with database and queue up; app process env has no migrator URL. With the migrator: refuses, `DATABASE_URL must use the app login (pns_app); "packandship" is a superuser ...` | met |
| AC-6 | predeploy with `BACKUP_BEFORE_MIGRATE=true` and the S3 stand in; then `DEPLOY_ENV=production` without backup settings; then an unreachable bucket | `backup staging/2026-12-21T12-04-30-159Z-abcdef1.dump.enc 151160 bytes sha256=cfce26f9...` before `migrations applied`; downloaded object's SHA-256 matches. Production: `BACKUP_BEFORE_MIGRATE: must be true in production`, `BACKUP_PUBLIC_KEY: missing` and the other four, exit 1. Unreachable bucket: `predeploy failed: connect ECONNREFUSED`, exit 1, no migration line | met |
| AC-7 | `backup-cli.js keygen`, then `decrypt` of the downloaded object, then `pg_restore --list` | key file mode `-rw-------`; `decrypted to /tmp/ev/b.dump`; `pg_restore --list` shows 16 tables | met |
| AC-8 | requests with a cookie, `authorization`, a password body and `?token=` to the running API | log lines are JSON with `req.id`, `method`, `path`, `res.status`, `responseTime`, `env`, `commit`; `grep` for every secret value: 0 hits | met after a fix (below) |
| AC-9 | `SENTRY_DSN` pointed at the local stand in; a 400 (bad JSON), a 410 (invalid invite), then a 500 (database stopped) | 1 event only, for the 500, with `environment: staging`, `release: abcdef1`, request = method and path only; no cookie, token, IP or email in the envelope | met after a fix (below) |
| AC-10 | `curl /healthz` on the standalone web; `curl /api/health` on the API | `{"status":"ok","release":{"deployEnv":"staging","commit":"abcdef1"}}`; API health includes the same `release` | met |
| AC-11 | launch with `DEPLOY_ENV=production` and log mail; staging with `REAL_CUSTOMER_DATA=true`; staging with `NODE_ENV=development` | `MAIL_TRANSPORT: must be resend`; `REAL_CUSTOMER_DATA: not on staging`; `NODE_ENV: must be production when DEPLOY_ENV is staging or production` | met |
| AC-12 | read `docs/runbooks/deploy.md`, `docs/runbooks/connection-budget.md`; ran the invite admin step with only the migrator env | runbook covers create, admin invite, watch, rollback, logs, backup and restore, production; `auth-cli.js invite-admin` printed a link with no `DATABASE_URL` set | met |

## Found and fixed during verify

- **Failed queries leaked their parameter values.** With the database down, Drizzle's error message (`Failed query: ... params: pns-invites:127.0.0.1,...`) carried a client IP address into both Sentry (`exception.value`) and the log (`msg`, `err.message`, `err.stack`). Fixed with `scrubText` (drops `params:` values, masks emails) in the Sentry scrubber and in a log destination that scrubs every finished JSON line. Rerun: 0 hits in both. Tests: `scrub.test.ts`, `logging.test.ts`.
- **Env refusals said only "invalid value".** Our own rules now print their fixed message (`must be true in production`, `missing`), still never the value.

## Blocked (needs CI or the owner)

- AC-3 image builds: the CI job on the PR.
- Creating staging on Render and the first deploy (AC-1 on Render, AC-2 in practice): the owner, following `docs/runbooks/deploy.md` section 1.

## For /check review

- The API image is large (about 600 MB) because Better Auth's optional peers (Next.js and friends) are installed with it. Works, costs build time only.
- `next start` with `output: "standalone"` still works for the e2e run.
