# 0001. Stack and architecture for the OMS first WMS

**Date**: 2026-12-16
**Status**: Proposed

## Summary

This spec confirms the stack in `ARCHITECTURE.md` section 3 and closes the open choices it left: BullMQ on Redis behind the Postgres outbox, Render (US East, Virginia) for hosting, Cloudflare R2 for label files, and Better Auth for sign in and MFA. It also settles the smaller setup calls so nobody has to guess later: Node 24, Turborepo, node-postgres, nestjs-zod with a generated typed client, shadcn/ui, Postmark, and a same origin proxy from Next.js to the API. For building, it means feature 1 scaffolds one bootable monorepo (API, web, worker) on these exact tools, and every later feature builds on it without reopening the stack.

## Decision

**Chosen option**: Option 1: The blueprint stack on Render, with BullMQ, R2 and Better Auth (see [rationale.md](rationale.md) for the four full stacks compared).

You build one modular NestJS application, one Next.js web app and one Node worker in a pnpm monorepo, backed by Render managed Postgres 16 and Render Key Value (Redis), with label files in Cloudflare R2, all in Render's Virginia region.

**Implementation skills** (installed 16 Dec 2026 in `.agents/skills/`, linked into `.claude/skills/`): `nestjs` · `nestjs-data` · `nestjs-feature` · `nestjs-production` · `nestjs-testing` · `nestjs-auth` (`nestjs/agent-skills`) · `better-auth-best-practices` · `better-auth-security-best-practices` · `two-factor-authentication-best-practices` · `email-and-password-best-practices` · `create-auth` (`better-auth/skills`) · `turborepo` (`vercel/turborepo`) · `shadcn` (`shadcn-ui/ui`) · `vercel-react-best-practices` (`vercel-labs/agent-skills`) · `tanstack-query` · `tanstack-table` (`tanstack-skills/tanstack-skills`) · `redis-core` · `redis-security` (`redis/agent-skills`) · `supabase-postgres-best-practices` (`supabase/agent-skills`) · `sentry-sdk-setup` · `sentry-nestjs-sdk` · `sentry-node-sdk` (`getsentry/sentry-for-ai`) · `playwright-cli` (`microsoft/playwright-cli`) · `stripe-best-practices` (`stripe/ai`, from feature 29) · `shopify` (`shopify/shopify-ai-toolkit`, from feature 23)

Where a skill and this spec differ, this spec wins on the stack choice (for example `nestjs-auth` describes the first party `@nestjs/authentication` packages, but sign in here is Better Auth) and the skill wins on how to use the chosen tool.

## Proposed stack

Layers already fixed by `ARCHITECTURE.md` section 3 are marked *(fixed)*; they are confirmed here, not reopened. Everything else was decided in this spec on 16 Dec 2026.

| Layer | Choice | Reason |
|---|---|---|
| Architecture pattern | Modular monolith: one API app, one web app, one worker app, one database *(fixed)* | Two developers; module boundaries (OMS, WMS, Shipping, Billing) live in code and the outbox, not in network calls. |
| Language | TypeScript, `strict` everywhere *(fixed)* | One language across API, web, worker and shared packages. |
| Runtime | Node.js 24 LTS, pinned in `.nvmrc`, `engines` and the Docker base image | Mature LTS supported until about April 2028, with broad native module support (argon2, pg). |
| Package manager | pnpm workspaces *(fixed)*, version pinned through the `packageManager` field and Corepack | Same pnpm on every laptop and in CI. |
| Monorepo task runner | Turborepo | Runs `build`, `typecheck`, `test` in dependency order with a local and CI cache, so CI only redoes what changed. |
| API framework | NestJS (current major, 11 as of writing) on the **Express** adapter *(NestJS fixed)* | Express has the widest support for Better Auth, raw body webhook verification and Sentry. |
| API contract | REST under `/v1` *(fixed)*; Zod schemas in `packages/shared` turned into Nest DTOs and the OpenAPI document by **nestjs-zod** | Matches section 13 (OpenAPI from Zod) and keeps Nest decorators and modules. |
| Typed web client | `openapi-typescript` generates types from the OpenAPI file; `openapi-fetch` calls the API | The web app gets compile time types without a hand written client. The generated file is diffed in CI so contract drift shows up in review. |
| Validation | Zod (current major, 4 as of writing) on every boundary *(fixed)* | One schema per payload, shared by API, worker and web. |
| Primary database | PostgreSQL 16 *(fixed)*, Render managed Postgres with continuous point in time recovery (restore to any moment in the retention window) | Ledgers and RLS need a relational database. Point in time recovery protects the money and stock ledgers. |
| ORM and migrations | Drizzle (latest **stable** release) with SQL migration files in git *(fixed)*; `drizzle-kit generate` drafts SQL that a human reviews. Drizzle is registered in Nest through a small provider of our own in `packages/db`, not `@nestjs/drizzle` | Forward only, reviewed SQL (CLAUDE.md rule 13). `@nestjs/drizzle` (runner up) currently needs the Drizzle v1 release candidate, which is too early for the money and stock ledgers; switch once Drizzle v1 is stable. |
| Postgres driver | node-postgres (`pg`) with a `Pool`; every request runs in one transaction on one pooled client that sets RLS scope with `SET LOCAL` | Explicit pooled clients keep `SET LOCAL` and the queries on the same connection. |
| Web framework | Next.js (current major, 16 as of writing), App Router, React, Tailwind CSS (v4) *(fixed)* | One web app serves the staff app and the client portal, scoped by role (section 4). |
| Web data loading | Thin server layouts; grids, drawers, scan screens and batch progress load and change data through the API with **TanStack Query** | Polling, caching and optimistic updates fit live warehouse screens. |
| Server actions | **Not used for business commands.** Every change goes through the authorized NestJS API | Keeps one authorization path (CLAUDE.md rule 10). |
| UI components | **shadcn/ui** (Radix primitives you own as source) + **TanStack Table** for server paginated grids; Sonner toasts and Phosphor Light icons *(fixed by section 15)* | Copy in components restyle cleanly into the invoice monochrome look. |
| Browser to API path | **Same origin proxy**: Next.js rewrites `/api/:path*` to the API's private URL; the API uses the global prefix `api` (so `/api/v1/...` and `/api/auth/...`) | One domain for the browser: first party cookies, no CORS, simpler CSRF. |
| Server to API path | Server components call the API over Render's private network (`API_INTERNAL_URL`), forwarding the incoming `cookie` header | No public hop, and the same session rules apply. |
| Webhooks | Stripe, Shopify and Calatonship webhooks hit the API directly on its own public hostname (`API_PUBLIC_URL`), never through the web proxy | Keeps the raw body exact for signature checks and avoids proxy timeouts (CLAUDE.md rule 11). |
| Auth | **Better Auth**, pinned to an exact version at or above **1.7.16** (the fix release for the Nov 2026 advisories): database sessions in our Postgres through its Drizzle adapter, the two factor plugin (TOTP plus backup codes), built in rate limiting, mounted in NestJS under `/api/auth` | Sessions live in our own database next to RLS and role scopes; no hand written password code. |
| Password hashing | Argon2id through Better Auth's custom hash and verify hooks, using `@node-rs/argon2` | Section 14 requires Argon2id and Better Auth defaults to scrypt. `@node-rs/argon2` ships prebuilt binaries, so it installs cleanly on Windows and in slim images. |
| Background jobs | **BullMQ on Redis** behind the Postgres **outbox** *(outbox fixed)*; `ioredis` client | Retries, failed job sets as the dead letter queue, per job progress for 100 order batches, rate limits for the carrier and Shopify. |
| Outbox relay | Worker polls unsent `outbox` rows about every second with `FOR UPDATE SKIP LOCKED`, adds each to BullMQ with the **event id as the job id**, then marks it sent | At least once delivery that stays safe with several worker copies. The job id dedupes the queue side; consumers still dedupe by event id. |
| Worker topology | **One** `apps/worker` service that runs the relay and one BullMQ queue per concern (imports, channel sync, quotes, label saga, reconciliation, email), each with its own concurrency | One service to deploy now. The label saga queue can move to its own service later with no code change. |
| Scheduled jobs | BullMQ job schedulers defined in code in the worker (Shopify polling and reconciliation, daily reconciliation report, hold expiry) | Same retries, dead letter handling and logs as every other job; no extra service. |
| Redis hosting | Render Key Value, set to `maxmemory-policy noeviction` | BullMQ loses jobs if Redis evicts keys. Redis holds queues only, never business state (Postgres is the source of truth). |
| File storage | **Cloudflare R2**, one private bucket per environment, accessed with `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`; signed expiring GET URLs on the R2 S3 endpoint *(object storage fixed)* | Free egress makes label reprints and downloads cost nothing; S3 compatible code also runs against MinIO locally. |
| Email | **Postmark** for transactional mail (invites, password reset, MFA notices), sent from the worker's email queue | Built only for transactional mail, so it has the strongest inbox delivery for security emails. |
| Hosting | **Render**, region **Virginia (US East)**, for every environment: API (web service), web (web service), worker (background worker), Postgres, Key Value | Managed application platform with a private network and managed Postgres point in time recovery; no orchestration to run with two developers. Close to the US East endpoints of Calatonship, Stripe and Shopify. |
| Secrets and config | Render environment groups, one per environment; every app parses its env with a Zod schema at boot (in the API through `@nestjs/config` with a Zod `validate` function) and refuses to start on a bad value; local `.env` never committed | Nothing extra to run; failing fast at boot beats a wrong value found during a label purchase. |
| Feature switches | A per org settings table in Postgres with defaults from env, changed only by `admin`, every change audit logged (for example `live_bulk_labels_enabled`, CLAUDE.md rule 15) | A handful of safety switches does not need a flag vendor. The table itself is added by feature 4 (Data model v0). |
| Observability | pino structured logs through `nestjs-pino` (with redaction of secrets and PII) and Sentry (`@sentry/nestjs`, `@sentry/nextjs`, `@sentry/node` in the worker) *(fixed)*; health and readiness through `@nestjs/terminus` | Logs and errors from day one. Metrics and alerts come in feature 60. |
| Testing | Vitest, Testcontainers (real Postgres 16 and Redis), Playwright *(fixed)* | RLS, locking and idempotency need a real database in tests. |
| Local development | `docker compose` runs Postgres 16, Redis and MinIO (stands in for R2); API, worker and web run natively with `pnpm dev` through Turborepo | Fast reloads and easy debugging on Windows and Mac; the services match production. |
| Delivery | Docker images, GitHub Actions, dev, staging and production *(fixed)* | Details belong to features 2 and 3. |

### How the pieces fit

```mermaid
flowchart LR
  B[Browser: staff app and client portal] -->|same origin /api/*| W[apps/web Next.js]
  W -->|private network, cookie forwarded| A[apps/api NestJS]
  X[Stripe, Shopify, Calatonship webhooks] -->|API public hostname| A
  A --> PG[(Render Postgres 16, RLS)]
  A -->|state + outbox row in one transaction| PG
  WK[apps/worker] -->|relay: SKIP LOCKED poll| PG
  WK <-->|BullMQ queues| R[(Render Key Value)]
  WK --> PG
  WK --> EXT[Calatonship, Shopify, Stripe, Postmark]
  A --> R2[(Cloudflare R2, private)]
  WK --> R2
```

- The API never calls an external provider inside a request when the call can be slow or fail. It writes state plus an outbox row; the worker does the external work. The label saga follows CLAUDE.md rule 5 (the attempt row is persisted before the provider call).
- Modules talk only through exported services and outbox events (section 4); no module writes another module's tables.
- `packages/domain` imports nothing from apps or the database.

### Wiring rules

These close the gaps the cross check found (16 Dec 2026). They are binding for features 1 to 10.

**Tenant scope everywhere**
- `packages/db` exports only a `withScope(ctx, fn)` helper that opens a transaction on one pooled client, sets scope with `set_config(..., true)` (the transaction local form of `SET LOCAL`), runs `fn`, and commits. The raw `Pool` is never exported, and scope is never set with a plain `SET`. A test proves a query outside `withScope` returns zero tenant rows.
- Every worker job runs its database work inside `withScope`, with `org_id` (and `client_id` where client owned) taken from the job payload, which the outbox row recorded at commit time. The outbox relay is the one cross tenant reader and connects through its own narrow role (role design in feature 5).

**Auth boundary**
- Better Auth owns identity, credentials, sessions and MFA only. Roles and warehouse and client scopes live in our own `users` and `user_scopes` tables (ARCHITECTURE.md section 7); Better Auth's admin or organization plugins are not used for them. A global Nest guard resolves the session to the user id, loads role and scopes from our tables, and builds the `withScope` context. Better Auth tables sit outside tenant RLS and are reached only through the auth path.
- Better Auth rate limiting uses database storage (`rateLimit.storage: "database"`), so limits hold across API instances. Argon2 parameters come from env.

**Cookies, CSRF and CORS**
- Session cookies are `Secure`, `HttpOnly`, `SameSite=Lax`, with the `__Host-` prefix (host only, path `/`). `trustedOrigins` is `[WEB_ORIGIN]`.
- A global Nest guard checks every `POST`, `PUT`, `PATCH` and `DELETE` under `/api/v1` in this order, and rejects with `403 { code: "CSRF_ORIGIN_REJECTED" }`:
  1. `Origin` present: allow only if it equals `WEB_ORIGIN` exactly (scheme, host and port); any other value, including `null`, is rejected.
  2. `Origin` absent, `Sec-Fetch-Site` present: allow only if it is the token `same-origin`; `same-site`, `cross-site` and `none` are rejected. (It is a token, never compared with `WEB_ORIGIN`.)
  3. Both absent: reject. Browsers send at least one of them on these methods, and server to server callers use the webhook routes, which this guard skips.

  Better Auth's own check covers `/api/auth`.
- CORS is disabled on the API (same origin), which satisfies section 14's "CORS limited to our web origin".

**Webhooks**
- The Nest app starts with `rawBody: true` and a body size cap. Webhook routes (`/api/webhooks/*`) are excluded from the session and CSRF guards; they are authorized only by verifying the provider signature on the raw body. Non webhook paths on `API_PUBLIC_URL` get the same guards and rate limits as everything else.

**Proxy**
- The API sets Express `trust proxy` to `TRUST_PROXY` (1 on Render behind the web service) so rate limits key on the real client IP the proxy forwards; the proxy passes `Set-Cookie` through untouched.
- `apps/web` has no `app/api` route handlers; `/api/*` belongs to the API. The OpenAPI server base path is `/api`, and REST lives under `/api/v1` (section 13's `/v1`, behind the global prefix).
- CSV uploads pass through the proxy with a 10 MB cap. Label and SCAN form downloads never pass through it: the API returns a presigned R2 URL.

**Outbox, queues and consumers**
- The relay selects a small batch (for example 100 rows) with `FOR UPDATE SKIP LOCKED`, adds them to BullMQ with a short Redis timeout, marks them sent, and commits at once; it never holds the transaction while Redis is slow.
- Consumers are idempotent through a `processed_events` table in Postgres, unique on **`(consumer, event_id)`** (the consumer is a stable handler name), written in that consumer's own transaction together with its effects, not through BullMQ job ids. Each consumer of an event records its own row, so one consumer finishing never makes another skip its work. Completed jobs are kept 7 days and failed jobs 30 days. Sent outbox rows are kept at least 7 days so they can be replayed after a Redis loss.
- Job names and Zod payload schemas live in `packages/shared`; the queue table (attempts, backoff, concurrency) is feature 8's.
- Saga state (`label_attempts` and friends) lives in Postgres rows; a BullMQ job is only a trigger. A scheduled sweeper rescans attempts in `unknown` or stale `started` state and reconciles them with the provider (CLAUDE.md rule 5).

**Encryption at rest**
- App level AES-256-GCM with a versioned keyring in `DATA_ENCRYPTION_KEYS` (Render env group). Every encrypted column stores the key id with the ciphertext so keys can rotate. It covers store and provider credentials, PII columns that need it, and Better Auth 2FA secrets.

**Database connections**
- No PgBouncer for now. Each app sets a pool maximum from env (`DATABASE_POOL_MAX`); feature 3 documents the connection budget against the Render plan's cap.

**Contract and schemas**
- The OpenAPI file and the generated client types are checked in at `packages/shared/api`; a script regenerates them from the API and CI fails on a diff.
- `drizzle-zod` is not used; Zod schemas are written by hand in `packages/shared`, especially on money and stock paths.

**Files**
- Presigned R2 URLs last `SIGNED_URL_TTL_SECONDS` (default 300), are created per request after an authorization check, carry a `Content-Disposition` header, are never stored, and each issue writes an audit row.

**Environments**
- Dev is local only (compose). Render runs **staging** and **production**, each with its own Postgres, Key Value, R2 bucket, Postmark server and env group. Staging email goes only to `EMAIL_RECIPIENT_ALLOWLIST`.
- Hard rules: production Postgres runs on a plan with point in time recovery of at least 7 days; Key Value on staging and production runs on a paid plan with persistence; the production web service runs at least 2 instances, because it fronts the API.
- Local compose images match production: Postgres 16 and the Valkey version Render Key Value runs.

### Version pinning rules

- Pin exact versions (no `^`) for Better Auth, Drizzle, `drizzle-kit`, `pg`, BullMQ and nestjs-zod; these touch money, sessions or the schema. The rest may use `^` within the current major.
- Pick the newest stable major of each fixed library on scaffold day and record the exact versions in the lockfile; the "as of writing" majors above are a floor, not a target.
- Better Auth must stay at or above the latest security release; feature 2 adds Dependabot alerts for it.

### Environment variables introduced by this stack

Each app validates only the ones it uses.

- `DATABASE_URL`: app role connection (non owner). `DATABASE_MIGRATOR_URL`: privileged role for migrations only (feature 3 and 5).
- `REDIS_URL`: Render Key Value or local Redis.
- `API_INTERNAL_URL`: private URL the web app proxies to. `API_PUBLIC_URL`: webhook hostname. `WEB_ORIGIN`: the one allowed browser origin.
- `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`.
- `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `S3_ENDPOINT` (set to MinIO locally).
- `POSTMARK_SERVER_TOKEN`, `EMAIL_FROM`.
- `SENTRY_DSN`, `LOG_LEVEL`.
- `NODE_ENV`, `PORT`, `TRUST_PROXY`, `DATABASE_POOL_MAX`.
- `DATA_ENCRYPTION_KEYS`: versioned AES-256-GCM keyring.
- `ARGON2_MEMORY_KIB`, `ARGON2_ITERATIONS`, `ARGON2_PARALLELISM`.
- `SIGNED_URL_TTL_SECONDS` (default 300).
- `EMAIL_RECIPIENT_ALLOWLIST` (staging only).
- Provider keys (Stripe, Shopify, Calatonship) arrive with their own features, not in the scaffold.

### Scaffold boundary for feature 1

Feature 1's scaffold sub task builds a **bootable skeleton with health checks**, derived by `/develop` from the table above. The decision on its edges:

- **In:** pnpm workspaces and Turborepo; the section 4 layout (`apps/api`, `apps/web`, `apps/worker`, `packages/db`, `packages/shared`, `packages/domain`, `packages/integrations/*`); a strict shared `tsconfig` base; the Node 24 pin; `docker compose` for Postgres, Redis and MinIO; Zod env validation in each app; `GET /api/health` on the API (`@nestjs/terminus`) that checks Postgres and Redis; a worker that connects to Redis and runs one no op queue; one web page that calls the health endpoint through the same origin proxy; `pnpm run ci` that runs at least typecheck; a short **Argon2id spike** proving Better Auth's custom hash and verify hooks cover sign in, the 2FA password prompt and password change (if it fails, stop and reopen the auth choice through `/architect`).
- **Out (owned elsewhere):** lint, format, hooks and the CI workflow (feature 2); Dockerfiles, `render.yaml` and staging deploy (feature 3); schema and the first migration (feature 4); RLS roles (feature 5); Better Auth wiring (feature 6); the outbox table and relay (feature 8); the design system (feature 9).

## Consequences

**Positive**:
- Every open stack question in `ARCHITECTURE.md` section 18 that blocks Phase 0 (items 4 and 5) has an answer, so features 2 to 10 can start.
- One host, one region, one private network: fewer moving parts and no orchestration to run.
- Same origin cookies plus server only business commands keep one authorization path, which supports CLAUDE.md rules 8 to 10.
- Free R2 egress means label reprints never add cost.

**Negative / tradeoffs**:
- Redis is a second stateful service to pay for and watch, and a misconfigured eviction policy silently drops jobs. The outbox keeps Postgres as the truth, so a lost Redis can be refilled by replaying unsent or recent outbox rows.
- Render is a single vendor for compute, Postgres and Redis. Moving later means moving the database. Docker images and plain Postgres keep that move possible.
- Better Auth shipped 12 security advisories in Nov 2026. Pinning plus fast patching is now an ongoing duty, not a one time choice. Argon2id through its custom hash hook must be verified before feature 6 builds on it.
- The same origin proxy adds one hop through the web service for every API call, and makes the web service part of the API's uptime.
- Two providers outside Render (R2, Postmark) mean two more accounts, keys and bills.
- **Accepted risk:** everything runs in one Render region. Losing the region means restoring from point in time recovery into another region, with recovery measured in hours. Acceptable for the pilot.
- An app level keyring in an env group is weaker than a managed KMS (anyone with production env access can read it); access to the production env group is limited to the Render owner role.

**Neutral**:
- `ARCHITECTURE.md` section 3 should gain the newly decided rows (runtime, task runner, driver, contract tooling, UI kit, email, hosting, storage, region), and section 18 items 4 and 5 should be marked decided, pointing at this spec and ADR 0003.
- Data model v0 (feature 4) must include the org settings table, and the outbox table must carry a unique event id usable as the BullMQ job id.
- Turborepo, TanStack Query and nestjs-zod are new to the codebase; their conventions get captured in `AGENTS.md` by `/audit` in feature 2.

## Follow-up

- [ ] Before feature 6: confirm the latest patched Better Auth version (the Argon2id check moved into the feature 1 scaffold spike).
- [ ] Constraint for feature 3: Render `preDeployCommand` runs migrations with `DATABASE_MIGRATOR_URL`; `render.yaml` is the source of truth; base images pinned by digest; a secret rotation runbook (including `BETTER_AUTH_SECRET` and `DATA_ENCRYPTION_KEYS`) names its owners; the connection budget is documented.
- [ ] Constraint for feature 4: include an `idempotency_keys` table (key, request hash, stored response) for money and stock commands, a `processed_events` table unique on `(consumer, event_id)`, the org settings table, and an `outbox` with a unique event id plus `org_id` and `client_id`.
- [ ] Constraint for feature 5: define three database roles (app non owner, migrator, relay with cross tenant read of `outbox` only) and how Better Auth tables are reached outside tenant RLS.
- [ ] Constraint for features 6 and 8: audit Better Auth events (sign in, failures, MFA changes) through Better Auth database hooks writing to `audit_log`.
- [ ] Constraint for feature 8: a queue table (name, attempts, backoff, concurrency), failed job alerts, an outbox lag warning (age of the oldest unsent row), and one active label job per package.
- [ ] Before feature 3: confirm Render Postgres point in time recovery retention for the chosen plan, whether Render preview environments fit staging, and that Render Key Value exposes the `noeviction` policy.
- [ ] Before feature 33 (print and reprint): confirm that R2 presigned URLs work on the S3 endpoint for private label downloads (not on a custom domain), and set the bucket CORS only if browsers ever upload directly.
- [ ] On scaffold day: confirm the latest BullMQ major and changelog (the landscape check saw conflicting v6 minor versions), that nestjs-zod supports Zod 4, and that BullMQ supports the Valkey version Render Key Value runs.
- [ ] Open the Render, Cloudflare R2 and Postmark accounts (Ayaz's lane in `docs/phases.md`), and verify the Postmark sending domain (SPF, DKIM).
- [ ] Update `ARCHITECTURE.md` section 3 and section 18 items 4 and 5 to match this spec (owner of that document to approve).
- [ ] No `AGENTS.md` exists yet; `/audit` in feature 2 should capture these stack conventions in root `AGENTS.md`, including an `## Agent skills` section: project wide skills at root (`nestjs*`, `turborepo`, `supabase-postgres-best-practices`, `vercel-react-best-practices`, `shadcn`, `tanstack-*`, `playwright-cli`, `sentry-*`, `redis-*`), area skills in nested files (Better Auth skills in the auth area, `stripe-best-practices` in billing, `shopify` in channel integrations).
- [ ] Review the three skills the installer's security scan flagged before relying on them: `shadcn` (Socket, critical; a pattern scan found no remote code execution), `shopify` (Socket, critical; ships minified validator scripts and compressed schema assets), `playwright-cli` (Snyk, high).
- [ ] Feature 7 (Roles & authorization policy) should weigh the first party `@nestjs/authorization` package (0.1.x, described by the `nestjs-auth` skill) against a policy module of our own; this spec does not decide it.
- [ ] Connect the MCP servers you asked for, in your own MCP settings (I cannot do this for you; URLs come from search results, so confirm them on the vendor's page): Render (hosted, `https://mcp.render.com/mcp`), Cloudflare (official `cloudflare/mcp-server-cloudflare`, covers R2; the Cloudflare plugin in your client only needs authorizing), Sentry (hosted, `https://mcp.sentry.dev/mcp`), Stripe (hosted, `https://mcp.stripe.com`), and AWS (the official AWS Labs MCP servers; AWS is not in this stack, so it only helps if you later use AWS services).

## Rationale

Reasoning, the four full stacks compared, and the landscape check: see [rationale.md](rationale.md).
