# AGENTS.md

Tool-neutral guide for coding agents. The rules that must never be broken live in `CLAUDE.md`; the stack decision is `docs/specs/0001-stack-architecture/` and ADR 0003. This file records how the code is actually set up. If they disagree, stop and ask.

## Commands

| Command                                        | What it does                                                                                                   |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `pnpm install`                                 | Install; also sets up the pre-commit hook (husky + lint-staged)                                                |
| `pnpm dev`                                     | Builds packages, then runs API (:4000, worker inside) and web (:3000)                                          |
| `pnpm run ci`                                  | Typecheck + tests (turbo), then lint and format check. `pnpm ci` is pnpm's own clean-install command, not this |
| `pnpm lint` / `pnpm format`                    | ESLint (type-aware, zero warnings) / Prettier write                                                            |
| `node scripts/check-migrations.mjs <base-sha>` | Fails if an existing migration file changed (forward only)                                                     |

Local services: `docker compose up -d` (Postgres 16, MinIO; bound to 127.0.0.1). Copy `.env.example` to `.env`.

## Stack as built

- Node 24, pnpm 12 (pinned by `packageManager`), Turborepo 2, TypeScript 6.0 `strict` (+ `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`). TypeScript 7 is not used yet: typescript-eslint supports up to 6.0.
- `apps/api`: NestJS 11 on Express (nestjs-zod does not support Nest 12 yet). Global prefix `/api`. Env parsed with Zod through `@nestjs/config` `validate`.
- `apps/worker`: pg-boss 12 in schema `pgboss`. Runs inside the API (`WORKER_IN_PROCESS=true`) until the first real order; `src/main.ts` is the standalone entry for later. `pnpm db:migrate` installs pg-boss and creates every queue in `src/queues.ts` as the migrator; the worker starts with `migrate: false` and fails if a queue is missing.
- `apps/web`: Next.js 16 App Router. `/api/*` is rewritten to `API_INTERNAL_URL` (read at build time). No `app/api` route handlers.
- `packages/shared`: Zod env helpers (`parseEnv` never prints values), job names and payload schemas, the `JobQueue` port.
- `packages/db`: owns the pg pool; the raw `Pool` is never exported. Tenant queries run in `Database.withScope(scope, fn)` as `pns_app`, filtered by row level security (spec 0003); `MigratorDatabase` is for seed, roles and test setup only. A new table enables RLS, adds its `pns_app` policy and lists its grants in the same migration; the catalog test in `src/rls.test.ts` fails otherwise.
- `packages/domain`: pure. Only relative imports and `zod` (ESLint rule plus `boundary.test.ts`).
- Internal packages compile to `dist` (CommonJS). Turbo builds dependencies before `typecheck`, `test` and `dev`.

## Conventions

- Nest: inject with explicit `@Inject(Token)` on every constructor parameter. Vitest and tsx do not emit decorator metadata, so implicit type-based injection would break in tests and dev.
- Zod at every boundary, including API responses the web app reads (see `apps/web/app/health-schema.ts`).
- Errors: `{ code, message, details? }`. Money as integer cents, weights in ounces, percentages in basis points.
- Tests sit next to the code as `*.test.ts` (Vitest). Integration tests start from `DATABASE_MIGRATOR_URL` (else `DATABASE_URL`) and make their own database with `createTestDatabase` from `@pns/db/testing`, which also returns `pns_app` and `pns_relay` URLs (it needs `DATABASE_APP_PASSWORD` and `DATABASE_RELAY_PASSWORD`, and never invents passwords for these cluster wide roles); they skip locally without it and fail in CI (`CI` set) rather than skip.
- An e2e test imports `AppModule` inside `beforeAll`, because importing it validates env. Better Auth's rate limits are off under `NODE_ENV=test`; a file that tests them sets `AUTH_RATE_LIMIT=true` before `startHarness` (see `rate-limits.e2e.test.ts`).
- List endpoints page newest first with the opaque keyset cursor in `apps/api/src/common/cursor.ts` (`created_at` at full precision plus `id`), never a timestamp alone.
- Authorization (spec 0005): every Nest route carries exactly one `@Can("<action>")` or `@Public()` (the API refuses to boot otherwise). Actions and who holds them live only in the table in `packages/domain/src/policy/table.ts`; add a new action there (its snapshot test changes on purpose) and never check role strings in controllers, services or the web app. The web hides UI with `meCan(me, action)` from `/me` permissions; the server still decides. Out of scope records answer 404, not 403. Money fields go through `project()` with one output schema per audience; finance gets `maskShipTo` customer details.
- Audit and events (spec 0006): a business change calls `recordAudit(tx, ...)` and, when other modules care, `emitEvent(tx, ...)` from `@pns/db` inside the same `withScope` transaction. New audit actions and their allowed detail keys go in `packages/shared/src/audit.ts` (ids, enums, counts, booleans only; field names, never values); new event types and their queue routes go in `packages/shared/src/events.ts`, and each routed queue must exist in `apps/worker/src/queues.ts`. Consumers wrap their writes in `handleEventOnce`. The relay runs in the worker as `pns_relay` and needs `DATABASE_RELAY_URL` wherever the worker consumes. `GET /api/v1/audit` is admin only.
- RLS: `app.user_in_scope` (SECURITY DEFINER) needs `users` and `user_scopes` without `FORCE ROW LEVEL SECURITY`.
- Production refuses `TRUST_PROXY=0` (API) and a missing `API_INTERNAL_URL` (web build).
- Tool telemetry off: set `TURBO_TELEMETRY_DISABLED=1`, `NEXT_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1` (CI does).
- New install scripts must be added to `allowBuilds` in `pnpm-workspace.yaml`. pnpm refuses packages published in the last day, so don't add exclusions to get around that; pick the previous version.

## Review and merge

- CI (`.github/workflows/ci.yml`): typecheck, tests against Postgres 16, lint, format, forward-only migration check, `pnpm audit --prod --audit-level high`, gitleaks secret scan. Actions are pinned by commit SHA.
- `.github/CODEOWNERS` lists the two-key paths (auth, tenancy, policy, db, billing, pricing, wallet, stock, CI). Branch protection on `main` must require code-owner review and 2 approvals for two-key to hold.

## Agent skills

Installed in `.agents/skills/` (linked into `.claude/skills/`). Where a skill and spec 0001 differ, the spec wins on the choice of tool and the skill wins on how to use it.

- Whole repo: `nestjs`, `nestjs-data`, `nestjs-feature`, `nestjs-production`, `nestjs-testing`, `turborepo`, `supabase-postgres-best-practices`, `vercel-react-best-practices`, `shadcn`, `tanstack-query`, `tanstack-table`, `playwright-cli`, `sentry-*`.
- Auth (feature 6): `better-auth-best-practices`, `better-auth-security-best-practices`, `two-factor-authentication-best-practices`, `email-and-password-best-practices`, `create-auth`. `nestjs-auth` describes Nest's own auth packages; sign in here is Better Auth.
- Billing (feature 29): `stripe-best-practices`. Channels (feature 23): `shopify` (keep `DO_NOT_TRACK=1`).
