# Pack and Ship OMS/WMS

Multi-client 3PL platform: OMS first, then WMS. Read `CLAUDE.md` and `ARCHITECTURE.md` before working; the stack is in `docs/specs/0001-stack-architecture/`.

## Layout

```
apps/api        NestJS API (global prefix /api), GET /api/health
apps/web        Next.js app; /api/* is proxied to the API (same origin)
apps/worker     pg-boss queue handlers; runs as its own process
packages/db     Postgres pool (Drizzle schema arrives with feature 4)
packages/shared Zod env parsing, job names and the JobQueue port
packages/domain Pure business logic, no I/O (boundary test enforces it)
packages/integrations/{channels,shipping,payments}  Adapter interfaces (later features)
```

## Run it locally

Needs Node 24 (`.nvmrc`) and Corepack (`corepack enable`, which picks up the pinned pnpm).

```sh
docker compose up -d          # Postgres 16 and MinIO
cp .env.example .env
pnpm install
pnpm dev                      # API :4000, web :3000, worker
```

Open http://localhost:3000: the page shows the API, database and queue status through the proxy.

`API_INTERNAL_URL` is read when Next.js builds, so set it before `pnpm build` too.

## Checks

```sh
pnpm run ci                   # typecheck + tests in every package (note: `pnpm ci` is pnpm's own command)
```

Integration tests (database, worker, API health) run when `DATABASE_URL` points at a Postgres 16 and are skipped otherwise. To keep tool telemetry off, set `TURBO_TELEMETRY_DISABLED=1` and `NEXT_TELEMETRY_DISABLED=1` in your shell.
