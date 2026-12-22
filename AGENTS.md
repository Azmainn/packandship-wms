# AGENTS.md

Tool-neutral guide for coding agents. The rules that must never be broken live in `CLAUDE.md`; the stack decision is `docs/specs/0001-stack-architecture/` and ADR 0003. This file records how the code is actually set up. If they disagree, stop and ask.

## Commands

| Command                                          | What it does                                                                                                              |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install`                                   | Install; also sets up the pre-commit hook (husky + lint-staged)                                                           |
| `pnpm dev`                                       | Builds packages, then runs API (:4000, worker inside) and web (:3000)                                                     |
| `pnpm run ci`                                    | Typecheck + tests (turbo), then knip, lint and format check. `pnpm ci` is pnpm's own clean-install command, not this      |
| `pnpm knip`                                      | Fails on files, exports and dependencies nothing uses (`knip.jsonc`; tag an export kept on purpose `@public` and say why) |
| `pnpm lint` / `pnpm format`                      | ESLint (type-aware, zero warnings) / Prettier write                                                                       |
| `node scripts/check-migrations.mjs <base-sha>`   | Fails if an existing migration file changed (forward only)                                                                |
| `node scripts/check-render-yaml.mjs render.yaml` | Validates the Render Blueprint against Render's schema; refuses literal secret values                                     |

Local services: `docker compose up -d` (Postgres 16, bound to 127.0.0.1). Copy `.env.example` to `.env`.

## Stack as built

- Node 24, pnpm 12 (pinned by `packageManager`), Turborepo 2, TypeScript 6.0 `strict` (+ `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`). TypeScript 7 is not used yet: typescript-eslint supports up to 6.0.
- `apps/api`: NestJS 11 on Express (nestjs-zod, which spec 0001 picks for the OpenAPI document and is not installed yet, does not support Nest 12). Global prefix `/api`. Env parsed with Zod through `@nestjs/config` `validate`.
- `apps/worker`: pg-boss 12 in schema `pgboss`. Runs inside the API (`WORKER_IN_PROCESS=true`) until the first real order; `src/main.ts` is the standalone entry for later. `pnpm db:migrate` installs pg-boss and creates every queue in `src/queues.ts` as the migrator; the worker starts with `migrate: false` and fails if a queue is missing.
- `apps/web`: Next.js 16 App Router. `/api/*` is rewritten to `API_INTERNAL_URL` (read at build time). No `app/api` route handlers.
- `packages/shared`: Zod env helpers (`parseEnv` never prints values), job names and payload schemas, the `JobQueue` port.
- `packages/db`: owns the pg pool; the raw `Pool` is never exported. Tenant queries run in `Database.withScope(scope, fn)` as `pns_app`, filtered by row level security (spec 0003); `MigratorDatabase` is for seed, roles and test setup only. A new table enables RLS, adds its `pns_app` policy and lists its grants in the same migration; the catalog test in `src/rls.test.ts` fails otherwise.
- `packages/domain`: pure. Only relative imports and `zod` (ESLint rule plus `boundary.test.ts`).
- `packages/integrations/email`: the mailer port and its transports. There is no package yet for channels, payments or shipping: create `packages/integrations/<name>` with its first adapter.
- Internal packages compile to `dist` (CommonJS). Turbo builds dependencies before `typecheck`, `test` and `dev`.

## Conventions

- Nest: inject with explicit `@Inject(Token)` on every constructor parameter. Vitest and tsx do not emit decorator metadata, so implicit type-based injection would break in tests and dev.
- Zod at every boundary, including API responses the web app reads (see `apps/web/app/health-schema.ts`).
- Errors: `{ code, message, details? }`. Money as integer cents, weights in ounces, percentages in basis points.
- Tests sit next to the code as `*.test.ts` (Vitest). Integration tests start from `DATABASE_MIGRATOR_URL` and make their own database with `createTestDatabase` from `@pns/db/testing`, which also returns `pns_app` and `pns_relay` URLs (it needs `DATABASE_APP_PASSWORD` and `DATABASE_RELAY_PASSWORD`, and never invents passwords for these cluster wide roles); they skip locally without it and fail in CI (`CI` set) rather than skip.
- An e2e test imports `AppModule` inside `beforeAll`, because importing it validates env. Better Auth's rate limits are off under `NODE_ENV=test`; a file that tests them sets `AUTH_RATE_LIMIT=true` before `startHarness` (see `rate-limits.e2e.test.ts`).
- List endpoints page newest first with the opaque keyset cursor in `apps/api/src/common/cursor.ts` (`created_at` at full precision plus `id`), never a timestamp alone.
- Authorization (spec 0005): every Nest route carries exactly one `@Can("<action>")` or `@Public()` (the API refuses to boot otherwise). Actions and who holds them live only in the table in `packages/domain/src/policy/table.ts`; add a new action there (its snapshot test changes on purpose) and never check role strings in controllers, services or the web app. The web hides UI with `meCan(me, action)` from `/me` permissions; the server still decides. Out of scope records answer 404, not 403. Money fields go through `project()` with one output schema per audience; finance gets `maskShipTo` customer details.
- Audit and events (spec 0006): a business change calls `recordAudit(tx, ...)` and, when other modules care, `emitEvent(tx, ...)` from `@pns/db` inside the same `withScope` transaction. New audit actions and their allowed detail keys go in `packages/shared/src/audit.ts` (ids, enums, counts, booleans only; field names, never values); new event types and their queue routes go in `packages/shared/src/events.ts`, and each routed queue must exist in `apps/worker/src/queues.ts`. Consumers wrap their writes in `handleEventOnce`. The relay runs in the worker as `pns_relay` and needs `DATABASE_RELAY_URL` wherever the worker consumes. `GET /api/v1/audit` is admin only.
- RLS: `app.user_in_scope` (SECURITY DEFINER) needs `users` and `user_scopes` without `FORCE ROW LEVEL SECURITY`.
- Production refuses `TRUST_PROXY=0` (API) and a missing `API_INTERNAL_URL` (web build).
- Deploys (spec 0007, `docs/runbooks/deploy.md`): `render.yaml` defines staging (private API service, web, Postgres 16); Render builds `apps/api/Dockerfile` and `apps/web/Dockerfile` from the repo root after GitHub checks pass. The API's pre deploy step (`dist/deploy/predeploy.js`) migrates as the owner; its start command (`dist/deploy/launch.js`) derives `DATABASE_URL`/`DATABASE_RELAY_URL` from `DATABASE_MIGRATOR_URL` plus the role passwords and drops the owner login before the app loads. New API env vars go in `render.yaml` too. Every app knows `DEPLOY_ENV`; `parseEnv` treats an empty value as unset. Until two weeks of beta are done staging is the free one (`render.free.yaml`, `deploy/free/`, `apps/api/src/deploy/free-start.ts`, `docs/runbooks/staging-free.md`): both apps in one container, the same start steps, updated by hand; a new API env var goes in that file too, and a new web one in `deploy/free/start.sh`. The web reads `API_INTERNAL_HOSTPORT` on Render and builds as Next `standalone`.
- Logs and errors: pino JSON via `nestjs-pino`; requests log id, method, path, status and time only, and every line passes `scrubText` (query params, emails). Sentry only when `SENTRY_DSN` is set, scrubbed, unexpected errors and dead letters only. Never log a request body or header.
- Web UI (spec 0008, `design.md`): Tailwind 4 with every value a token in `apps/web/app/globals.css` (stock colour, text, radius, shadow scales removed; breakpoints `md`/`lg`/`xl` only). shadcn/ui primitives in `apps/web/components/ui/` (Radix base, restyled), our composites in `components/app/`; merge classes with `cn` from `lib/utils.ts`; imports use the `@/` alias. `checks/tokens.test.ts` fails on raw colours, arbitrary values, inline styles, fractional or 1 px spacing and bare durations (escape: `token-exempt: <reason>` on the line). Icons only from `@phosphor-icons/react` (Light), toasts only via Sonner (`toast` from `sonner`). Never `outline-none` on a control. Playwright: the `auth` project runs first and creates the users (`e2e/users.ts`); every other `*.spec.ts` runs in `app` after it.
- App shell (spec 0008): every page under `app/(app)/` calls `requireNav(key)` (`lib/server-api.ts`, from the one nav table in `lib/nav.ts`) and renders inside `AppPage`, except `/design-system` (its own production check) and `[...missing]` (the not found page); no `loading.tsx` above a guarded page (it turns the 404 into a 200). Browser data goes through TanStack Query inside `UserQueryScope` (one cache per user; a signed in page outside the shell, such as `/account/security`, wraps itself in it); sign out only through `useSignOut` (`lib/sign-out.ts`). `pns_client` is a browser-only filter; the server never reads it.
- Browser calls go through `api()` (`lib/api.ts`). A write that gets no answer in 30 seconds throws `ApiTimeout`: the outcome is unknown, never "failed", so never repeat a money or stock command by itself. A session that ended opens sign in on a read and keeps the form on a write.
- Web tests: no jsdom. Put a component's decisions in pure functions in `lib/` and unit test those, render static markup with `renderToStaticMarkup`, and cover hooks and interaction in Playwright (axe through `seriousAxe` in `e2e/axe.ts`).
- Auth login split (ADR 0005, spec 0009): Better Auth, the session guard, lockouts and rate limits use `db.authDb` (`pns_auth`, `DATABASE_AUTH_URL`, pool of 5), which reaches only schema `auth`. `pns_app` reaches no auth table; a tenant transaction changes one only through the four `app.auth_*` SECURITY DEFINER functions (owned by `pns_auth_fn`, refuse with `PA001`). A new auth table grants `pns_auth` in its own migration. `db:roles` repairs the functions' owner after a restore.
- Clients and stores (spec 0009, migration 0007): readable in scope, written only from an all clients scope, never deleted; `clients.code` is fixed by a column grant and a CHECK (2 to 12 of `A-Z0-9`, inner hyphens). Under a client list scope a locking read (`FOR UPDATE/SHARE`) of these tables returns no rows. Clients made before slice 2 have no "Manual and CSV" store.
- Tool telemetry off: set `TURBO_TELEMETRY_DISABLED=1`, `NEXT_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1` (CI does).
- Dependencies with no import of ours, on purpose: `rxjs` and `pino` (peers of Nest and nestjs-pino), root `jiti` (loads `eslint.config.ts`), root `ajv`, `ajv-formats` and `yaml` (`scripts/check-render-yaml.mjs` only).
- New install scripts must be added to `allowBuilds` in `pnpm-workspace.yaml`. pnpm refuses packages published in the last day, so don't add exclusions to get around that; pick the previous version.

## Review and merge

- CI (`.github/workflows/ci.yml`): typecheck, knip, tests against Postgres 16 (with PostgreSQL 16 client tools in `PG_BIN`), lint, format, forward-only migration check, `pnpm audit --prod --audit-level high`, gitleaks secret scan, and the images job (Render schema check, both Docker images built, the API image's pre deploy step and launcher run against Postgres 16). Actions are pinned by commit SHA; base images by digest.
- `.github/CODEOWNERS` lists the two-key paths (auth, tenancy, policy, db, billing, pricing, wallet, stock, audit, deploys, the worker, `render.yaml`, `scripts/`, CI). Branch protection on `main` must require code-owner review and 2 approvals for two-key to hold.

## Agent skills

Installed in `.agents/skills/` (linked into `.claude/skills/`). Where a skill and spec 0001 differ, the spec wins on the choice of tool and the skill wins on how to use it.

- Whole repo: `nestjs`, `nestjs-data`, `nestjs-feature`, `nestjs-production`, `nestjs-testing`, `turborepo`, `supabase-postgres-best-practices`, `vercel-react-best-practices`, `shadcn`, `tanstack-query`, `tanstack-table` (it teaches v8; we use v9, so copy `apps/web/components/app/data-table.tsx` instead), `playwright-cli`, `sentry-*`.
- Auth (feature 6): `better-auth-best-practices`, `better-auth-security-best-practices`, `two-factor-authentication-best-practices`, `email-and-password-best-practices`, `create-auth`. `nestjs-auth` describes Nest's own auth packages; sign in here is Better Auth.
- Billing (feature 29): `stripe-best-practices`. Channels (feature 23): `shopify` (keep `DO_NOT_TRACK=1`).
