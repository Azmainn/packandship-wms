# Pack and Ship OMS/WMS

Multi-client 3PL platform: OMS first, then WMS. Read `CLAUDE.md` and `ARCHITECTURE.md` before working; the stack is in `docs/specs/0001-stack-architecture/`.

## Layout

```
apps/api        NestJS API (global prefix /api), GET /api/health
apps/web        Next.js app; /api/* is proxied to the API (same origin)
apps/worker     pg-boss queue handlers; run inside the API today, can split out later
packages/db     Postgres pool (Drizzle schema arrives with feature 4)
packages/shared Zod env parsing, job names and the JobQueue port
packages/domain Pure business logic, no I/O (boundary test enforces it)
packages/integrations/{channels,shipping,payments}  Adapter interfaces (later features)
spikes/better-auth-argon2  Proof that Better Auth's hash/verify hooks give Argon2id everywhere
```

## Run it locally

Needs Node 24 (`.nvmrc`) and Corepack (`corepack enable`, which picks up the pinned pnpm).

```sh
docker compose up -d          # Postgres 16 and MinIO
cp .env.example .env
pnpm install
pnpm db:migrate               # tables, row level security, job queues (as the migrator)
pnpm db:roles                 # lets pns_app and pns_relay log in
pnpm db:seed                  # the operator org and its warehouse
pnpm dev                      # builds the packages, then API :4000 (worker inside) and web :3000
```

Open http://localhost:3000: the page shows the API, database and queue status through the proxy.

The app connects as `pns_app`, which row level security filters (spec 0003). Outside `withScope` it sees empty tables; that's on purpose. To look around in `psql`, use the migrator login from `DATABASE_MIGRATOR_URL`.

`API_INTERNAL_URL` is read when Next.js builds, so set it before `pnpm build` too.

## Checks

```sh
pnpm run ci                   # typecheck, tests, lint, format (note: `pnpm ci` is pnpm's own command)
```

Integration tests (database, worker, API health) run when `DATABASE_MIGRATOR_URL` (or `DATABASE_URL`) points at a Postgres 16 and are skipped otherwise. Each test file makes its own throwaway database; the login needs CREATEDB and CREATEROLE. Also export `DATABASE_APP_PASSWORD` and `DATABASE_RELAY_PASSWORD` (the values in your `.env`): the logins are shared by the whole Postgres server, so tests set the same passwords `db:roles` does and refuse to run without them. Conventions for contributors and coding agents are in `AGENTS.md`. To keep tool telemetry off, set `TURBO_TELEMETRY_DISABLED=1` and `NEXT_TELEMETRY_DISABLED=1` in your shell.
