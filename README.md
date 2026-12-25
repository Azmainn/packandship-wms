# Pack and Ship OMS/WMS

Multi-client 3PL platform: OMS first, then WMS. Read `CLAUDE.md` and `ARCHITECTURE.md` before working; the stack is in `docs/specs/0001-stack-architecture/`.

New here? Open `docs/learn/phase-0.html` in a browser: Phase 0 on one page, with pictures, the reasons behind each choice, and a short quiz.

## Layout

```
apps/api        NestJS API (global prefix /api), GET /api/health
apps/web        Next.js app; /api/* is proxied to the API (same origin)
apps/worker     pg-boss queue handlers; run inside the API today, can split out later
packages/db     Postgres pools, Drizzle schema, migrations, tenant scopes
packages/shared Zod env parsing, job names and the JobQueue port
packages/domain Pure business logic, no I/O (boundary test enforces it)
packages/integrations/email  Mailer port and its transports; each other adapter gets a package with its first feature
```

## Run it locally

Needs Node 24 (`.nvmrc`) and Corepack (`corepack enable`, which picks up the pinned pnpm).

```sh
docker compose up -d          # Postgres 16
cp .env.example .env
pnpm install
pnpm db:migrate               # tables, row level security, job queues (as the migrator)
pnpm db:roles                 # lets pns_app, pns_relay and pns_auth log in
pnpm db:seed                  # the operator org and its warehouse
pnpm dev                      # builds the packages, then API :4000 (worker inside) and web :3000
```

Set `BETTER_AUTH_SECRET` in `.env` (`openssl rand -base64 32`). There is no sign up: make the first admin with

```sh
pnpm auth:invite-admin --email you@example.com --name "Your Name"
```

It prints an invite link (valid 7 days; run it again for a fresh one, until an admin is active). Open it, choose a password, and set up two factor. Later invites are sent from Settings > Invites; with `MAIL_TRANSPORT=log` (the default until we have a domain) every email, link included, is printed to the API log instead of sent. If the only admin loses their phone, `pnpm auth:recover --email you@example.com` prints a recovery link (spec 0004).

Then http://localhost:3000 shows the API, database and queue status through the proxy.

The app connects as `pns_app`, which row level security filters (spec 0003). Outside `withScope` it sees empty tables; that's on purpose. To look around in `psql`, use the migrator login from `DATABASE_MIGRATOR_URL`.

`API_INTERNAL_URL` and `DEPLOY_ENV` are read when Next.js builds, so set them before `pnpm build` too.

## Checks

```sh
pnpm run ci                   # typecheck, tests, lint, format (note: `pnpm ci` is pnpm's own command)
pnpm e2e                      # browser tests of every screen (Playwright, needs DATABASE_MIGRATOR_URL)
```

`pnpm e2e` builds everything, then starts its own API (:4100) and web apps (:3100 and :3101) on a throwaway database, so your dev stack can keep running. Set `E2E_KEEP=1` to leave that stack up afterwards (stop it before the next run), `E2E_PORT_OFFSET=10` (any multiple of 10) to run beside another checkout's tests, and `PW_CHROMIUM_PATH` to use a Chromium you already have.

Integration tests (database, worker, API health) run when `DATABASE_MIGRATOR_URL` points at a Postgres 16 and are skipped otherwise. Each test file makes its own throwaway database; the login needs CREATEDB and CREATEROLE. Also export `DATABASE_APP_PASSWORD`, `DATABASE_RELAY_PASSWORD` and `DATABASE_AUTH_PASSWORD` (the values in your `.env`): the logins are shared by the whole Postgres server, so tests set the same passwords `db:roles` does and refuse to run without them. Conventions for contributors and coding agents are in `AGENTS.md`. To keep tool telemetry off, set `TURBO_TELEMETRY_DISABLED=1` and `NEXT_TELEMETRY_DISABLED=1` in your shell.
