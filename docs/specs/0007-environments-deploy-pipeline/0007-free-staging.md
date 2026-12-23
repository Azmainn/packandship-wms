# 0007 amendment. Free staging on Render

**Date**: 2026-12-22
Child of [spec 0007](index.md). Its status follows `index.md`. Criteria continue that spec's numbering (AC-13 onward).

## Summary

While we are still developing, staging runs on Render's free plan instead of the $20 setup. One free web service holds both apps in one image (the web app faces the internet, the API listens only inside the container), next to one free Postgres database. It updates when someone clicks Deploy in Render, not on every merge. Everything here is temporary: after two weeks of beta testing we move to the $20 setup in `render.yaml`, which this amendment leaves untouched, and the free files are deleted.

**Both the free and the $20 setup hold made up data only. Real orders need production** (`docs/runbooks/deploy.md` section 7). The owner has been told (22 Dec 2026).

## Context

The owner decided on 22 Dec 2026 to pay nothing while the product is still being developed. Spec 0007 as built needs paid services: a private API service, a pre deploy command (a step Render runs before a new version starts) and a shell for the first admin invite. Render's free plan has none of these.

What the free plan gives and takes (read on render.com/docs on 22 Dec 2026):

- Free exists only for web services and one Postgres per workspace. No free private service or worker. A free web service cannot receive private network traffic.
- 0.1 CPU and 512 MB. The service sleeps after 15 minutes without traffic and takes about a minute to wake; browsers see a Render loading page meanwhile. 750 free hours a month per workspace, enough for exactly one service that never sleeps.
- No shell, no one off jobs, no pre deploy command. Render may restart the service at any time.
- Free Postgres: 256 MB, 1 GB of storage, 100 connections, no backups. It expires 30 days after creation, then has 14 days of grace to upgrade in place before it is deleted.
- 500 build minutes a month. With no card on file Render stops all builds once they are used up.

Measured on the production builds (22 Dec 2026): the start step costs 0.5 CPU seconds on every run; the API boots in 1.6 CPU seconds and peaks at 353 MB; the web boots in 0.65 CPU seconds and peaks at 105 MB. So both together peak near 455 of 512 MB, and a cold start takes roughly 30 to 60 seconds at 0.1 CPU.

## Requirements

**User stories**:
- As the owner, I pay nothing for staging while we are still developing, and nothing can be billed by surprise.
- As a developer or tester, I click Deploy once and a few minutes later staging runs the newest green commit.
- As the owner, I can create staging and my own admin account without a terminal.

**Acceptance criteria**:
- **AC-13**: `render.free.yaml` at the repo root defines exactly one free web service `pns-staging-free` (Docker, `deploy/free/Dockerfile`, Virginia, `healthCheckPath: /healthz`, `autoDeployTrigger: "off"`) and one free Postgres 16 `pns-staging-free-db` (`ipAllowList: []`, so no public access). No secret value is in the file. It passes `scripts/check-render-yaml.mjs`. `render.yaml` and both existing Dockerfiles are unchanged.
- **AC-14**: The image holds both built apps and `start.sh`. The web part includes the standalone server, `.next/static` and the web app's `public/` folder. It runs as a non root user and contains no `.env` file, none of our own source or test files (also not under `node_modules/@pns/*/src`), and no PostgreSQL client tools.
- **AC-15**: On every container start, this runs in order: the start step (migrations, queue setup, logins, seed, as the owner login), then the API on `127.0.0.1:4000`, then, only once that port accepts connections, the web app on `0.0.0.0:$PORT`. A failing start step exits non zero before any port opens. A second start on the same database changes nothing.
- **AC-16**: Once the start step has finished, no process in the container holds any deploy only variable (the list `DEPLOY_ONLY_VARS` in `runtime-env.ts`: the owner URL, the three role passwords and whatever that list holds when this is built), neither in its live environment nor in `/proc/<pid>/environ`. The web process holds only its allow list (see the design). The API still passes the AC-5 boot check as `pns_app`.
- **AC-17**: `runPredeploy` holds one Postgres advisory lock (a named lock two sessions cannot hold at once) around all of its steps, in every environment. Two runs started together on a fresh database both succeed, one after the other. A run that cannot get the lock within 5 minutes, or loses the lock's connection, fails with a message that names the deploy lock.
- **AC-18**: Once `start.sh` runs: if the API or the web process exits, the script sends `SIGTERM` to the other, waits at most 15 seconds, kills it if it is still there, and exits 1, so Render starts a new instance. On `SIGTERM` to the script, both processes receive `SIGTERM` and the script exits 0 once both have ended. A `SIGTERM` during the start step has no effect until that step ends; the lock and Render's 30 second force stop make that safe.
- **AC-19**: The API is reachable only from inside the container. A new optional `LISTEN_HOST` sets the address the API binds to (unset keeps today's behaviour, all interfaces); the free image sets `127.0.0.1`. Browsers reach `/api/*` only through the web app's rewrite, built with `API_INTERNAL_URL=http://127.0.0.1:4000`. `TRUST_PROXY` stays `1`. (It does not give the visitor's address on Render: see [spec 0012](../0012-visitor-address-rate-limits.md), 23 Dec 2026.)
- **AC-20**: When `WEB_ORIGIN` is not set (or empty), the start step fills it from Render's `RENDER_EXTERNAL_URL`. A value set by hand wins. If neither is set, the start step fails and names `WEB_ORIGIN`. `BETTER_AUTH_URL` is left alone: the API already falls back to `WEB_ORIGIN`, so the two can never differ by accident.
- **AC-21**: When `FIRST_ADMIN_EMAIL` and `FIRST_ADMIN_NAME` are set, the start step issues the first admin invite only if the organisation has no active admin and no open, unexpired invite for that email, and the link appears in the service log. A later start with nothing changed prints no new link. If the address was changed before anyone accepted, the invite sent to the old address is revoked, so a mistyped address never keeps a working admin link. A failed invite, a value that is not an email, or only one of the two values is logged and does not stop the start. Two starts at once still issue one link. The start step refuses to run unless `DEPLOY_ENV=staging`.
- **AC-22**: Both app processes run with an explicit heap cap (`--max-old-space-size`), set by the measurement rule in the design. Run with 512 MB of memory, no swap and 0.1 CPU, the container answers `/healthz` within 180 seconds of a first start, has no memory kill in its cgroup's `memory.events`, and its memory that cannot be reclaimed (`anon` in `memory.stat`) stays at or below 400 MB under load. (Changed during the build, 22 Dec 2026: the approved text said 450 MB of `memory.peak`, which also counts file cache and so reaches the limit on a healthy container. Also since 22 Dec 2026: CI gives the container 2 processors once the start is timed, so the load comes faster.)
- **AC-23**: The CI images job proves all of the above on every PR: it checks `render.free.yaml` (the schema, and the exact AC-13 values, so a paid plan, automatic deploys or an open database fail), builds the image, and runs it the way Render does (list under Critical test scenarios).
- **AC-24**: `docs/runbooks/staging-free.md` lets a person who is not a developer create free staging, become the first admin, update it with one click, handle day 25 of the database, and switch to the $20 setup. It states the made up data rule. `deploy.md`, `isolation-check.md` and `connection-budget.md` point to it or carry the free values.

**Out of scope**: any change to `render.yaml` or the paid design; carrying data over at the switch; a keep awake pinger; automatic deploys on free; backups on free (the image has no `pg_dump`, so `BACKUP_BEFORE_MIGRATE` must stay off); signing off anything that needs a clock or inbound webhooks (Shopify, Stripe, tracking) on free staging.

## Decision

**Chosen option**: one free web service running one combined image (web public, API on localhost) plus one free Postgres, described by its own Blueprint file beside the untouched `render.yaml`, updated by a manual deploy.

Owner's answer (22 Dec 2026): updates happen by one click, because automatic builds on every merge would use up the free build minutes in about a week.

## Feature design

### Files

| File | What it is |
|---|---|
| `render.free.yaml` | The free Blueprint (AC-13). In Render it is chosen through the **Blueprint Path** field. |
| `deploy/free/Dockerfile` | The combined image (AC-14). |
| `deploy/free/start.sh` | Process 1 once the start step is done: starts and stops the two apps (AC-15, AC-18). Bash, short, commented for a developer new to the code. |
| `apps/api/src/deploy/free-start.ts` | The start step as code: address default, `runPredeploy`, first admin, then hands process 1 to `start.sh` (AC-15, AC-16, AC-20, AC-21). |
| `packages/db/src/migrate.ts` | Gains `withDeployLock(url, fn)` (AC-17); `runPredeploy` wraps its steps in it, through a new member of `PredeploySteps`, so its unit tests keep running without a database. |
| `apps/api/src/config/env.ts`, `apps/api/src/main.ts` | `LISTEN_HOST` (AC-19). |

### Blueprint (`render.free.yaml`)

- Database `pns-staging-free-db`: `plan: free`, `postgresMajorVersion: "16"`, `region: virginia`, `databaseName: pns`, `user: pns_owner`, `ipAllowList: []`.
- Web service `pns-staging-free`: `type: web`, `runtime: docker`, `plan: free`, `region: virginia`, `branch: main`, `dockerfilePath: ./deploy/free/Dockerfile`, `dockerContext: .`, `healthCheckPath: /healthz`, `autoDeployTrigger: "off"`. No `preDeployCommand` and no `buildFilter` (neither applies).
- Environment, set on the service itself (one service needs no group):

| Key | Value |
|---|---|
| `NODE_ENV` | `production` |
| `DEPLOY_ENV` | `staging` |
| `LOG_LEVEL` | `info` |
| `PORT` | `"10000"` (the web app's public port) |
| `TRUST_PROXY` | `"1"` (the fallback only; the visitor's address comes from `CF-Connecting-IP`, [spec 0012](../0012-visitor-address-rate-limits.md), which adds no variable here) |
| `WORKER_IN_PROCESS` | `"true"` |
| `DATABASE_POOL_MAX` | `"8"` |
| `MAIL_TRANSPORT` | `log` |
| `BETTER_AUTH_SECRET`, `DATABASE_APP_PASSWORD`, `DATABASE_RELAY_PASSWORD`, `DATABASE_AUTH_PASSWORD` | `generateValue: true` |
| `DATABASE_MIGRATOR_URL` | `fromDatabase`, `connectionString` of `pns-staging-free-db` |
| `FIRST_ADMIN_EMAIL`, `FIRST_ADMIN_NAME` | `sync: false` (typed once by the owner) |
| `SENTRY_DSN` | `sync: false` (optional, may stay empty) |

`WEB_ORIGIN` and `BETTER_AUTH_URL` are not in the file (AC-20). CI checks the AC-13 values with a short assertion; the day 25 path that pays for the database changes that assertion in the same PR. The names differ from the paid file on purpose: when a second Blueprint matches existing resource names, Render adds a suffix to the new ones.

### Image (`deploy/free/Dockerfile`)

Same pinned base image as the two existing Dockerfiles. Two stages:

- **Build**: one `pnpm install --frozen-lockfile`, (with `NODE_ENV=development` for that step only, as in `apps/web/Dockerfile`, or the build tools are skipped), then one `pnpm turbo run build` with both filters (`@pns/api...` and `@pns/web...`), with `NODE_ENV=production`, `DEPLOY_ENV=staging` and `API_INTERNAL_URL=http://127.0.0.1:4000` set for the web build, then the same `pnpm --filter @pns/api deploy --prod` step and prune as `apps/api/Dockerfile`, plus `node_modules/@pns/*/src`, which that prune misses. These are the repo's existing build commands; no build logic is new.
- **Runtime**: `/app/api` (the deploy output), `/app/web` (the standalone output, with `.next/static` and `apps/web/public` copied beside `server.js`, as Next's standalone mode expects), `/app/start.sh` (copied with `--chmod=755`). `USER node`. `CMD ["node", "/app/api/dist/deploy/free-start.js"]`.

The PostgreSQL client block of `apps/api/Dockerfile` is not repeated: free has no backup. The only lines repeated from another Dockerfile are the short prune of the API output, marked with a comment naming their source. A shared script would mean editing the paid image for a file that is deleted at the switch.

### Hand over

The container starts `node dist/deploy/free-start.js`, which holds everything Render gave the service. When its work is done it calls `process.execve("/app/start.sh", ["/app/start.sh"], runtimeEnv)`. That replaces the program inside process 1 and its environment, so nothing of the owner login is left, not even in `/proc/1/environ`, and no secret is written to disk. Tried on Node 24.24 (22 Dec 2026): same process id, only the new values visible, the script's `SIGTERM` trap works. Node marks the call experimental and the image pins the Node version; CI proves it on every PR. If it ever breaks, `env -i` with a temporary file is the way back.

### Start script (`deploy/free/start.sh`)

1. Trap `SIGTERM` and `SIGINT`: forward `SIGTERM` to both children, wait for them (`wait … || true`: both exit 143 on `SIGTERM`), exit 0. No timer of its own here: Render force stops after its 30 second default.
2. Start the API: `LISTEN_HOST=127.0.0.1 PORT=4000 node --max-old-space-size=<cap> dist/deploy/launch.js` in `/app/api` (the same launcher as paid; the role URLs are already set, so it derives nothing).
3. Wait until `127.0.0.1:4000` accepts a connection (bash `/dev/tcp`, once a second). If the API exits while waiting, or 150 seconds pass, stop what runs and exit 1.
4. Start the web with `env -i` and only its allow list: `PATH`, `NODE_ENV`, `DEPLOY_ENV`, `PORT`, `HOSTNAME=0.0.0.0`, `RENDER_GIT_COMMIT`, `API_INTERNAL_URL=http://127.0.0.1:4000`, `NEXT_TELEMETRY_DISABLED=1`, `NODE_OPTIONS=--max-old-space-size=<cap>`; command `node apps/web/server.js` in `/app/web`.
5. `wait -n`: when either child exits, send `SIGTERM` to the other, wait up to 15 seconds (the worker's own stop takes up to 10), `SIGKILL` it if needed, exit 1.

Because the web starts last, the public port opens only when the API is up. So `/healthz` (web only, no database) is a safe health check: Render never sees "healthy" before the API can answer, and a database blip never makes Render restart the service.

### Start step (`free-start.ts`)

In order:
1. Parse the environment with `predeployEnvSchema` plus `RENDER_EXTERNAL_URL` (URL, optional). Refuse unless `DEPLOY_ENV=staging`, and refuse `BACKUP_BEFORE_MIGRATE=true`.
2. Fill `WEB_ORIGIN` from `RENDER_EXTERNAL_URL` where unset or empty, in `process.env`, so the invite command and the apps both get it. If it is still unset, fail naming `WEB_ORIGIN` (AC-20).
3. `runPredeploy(env)`, unchanged apart from the lock.
4. First admin (AC-21). Trim `FIRST_ADMIN_EMAIL` and `FIRST_ADMIN_NAME` (1 to 120 characters). Both empty: do nothing. One missing or not valid: log `first-admin: skipped` with the reason, never the value, and carry on. Otherwise, inside a second `withDeployLock` taken after `runPredeploy` has returned (never around it: the inner lock would wait for the outer one forever), as the owner login, for the seed's organisation (`SEED_DEFAULTS.orgSlug`):
   - An active admin exists: log `first-admin: nothing to do`.
   - Otherwise revoke every open invite made from the terminal (`invited_by is null`, `kind = 'invite'`) for an admin with another email.
   - An open, unexpired invite for this email exists: log `first-admin: nothing to do`.
   - Otherwise log `first-admin: invite link follows` and run the existing command as a child process, `node dist/scripts/auth-cli.js invite-admin --email <email> --name <name>`, with its output going to the container's output. If it fails, log `first-admin: failed` with its exit code and carry on.
5. Hand over with the runtime environment: the result of the existing `runtimeDatabaseEnv(process.env)` (role URLs derived, every `DEPLOY_ONLY_VARS` entry dropped), without the two `FIRST_ADMIN_*` values.

### Advisory lock

`withDeployLock(url, fn)` in `@pns/db` opens one connection as the given login, sets `lock_timeout` to 5 minutes and short TCP keepalives on that session (so a vanished container frees the lock in about a minute), runs `select pg_advisory_lock(hashtextextended('pns:predeploy', 0))`, runs `fn`, and closes the connection (which releases the lock) whether `fn` succeeds or throws. A second caller waits. If the lock connection is lost while `fn` runs, the call fails once `fn` ends, even if `fn` succeeded: another run may have started. `runPredeploy` calls every step inside it, backup included.

### Heap caps (AC-22)

How much memory a process shows depends on when it last cleaned up, so the rule fixes both the load and the reading. In the built image, on the production builds:
- **Load**: 400 failed sign ins for unknown addresses, 20 at a time (password hashing is the heaviest thing the API does; the sign in limit is off for this run), and 300 loads of `/sign-in`.
- **Reading**: heap used after a forced clean up (`--expose-gc`), in a throwaway run. Nothing for it is added to the apps, and `SIGUSR2` is not used (the API shuts down on it).
- **Caps**: 1.5 times the reading, rounded up to the next 16 MB, and at least 128 MB for the API and 96 MB for the web.
- **Accept** on the whole container, with the caps on and the same load: `anon` in `memory.stat`, read every second, at or below 400 MB, and no memory kill. (`memory.peak` also counts file cache, which the system drops when it needs room, so it reaches the limit on a healthy container.) If it does not fit, stop and report: the image does not fit the free plan as designed, and that is a decision for `/architect`.

Write the measured numbers and the date beside the caps in `start.sh`. Measured on 22 Dec 2026 on the production builds with the full load: 55 MB for the API and 32 MB for the web, so both caps are the minimum, 128 and 96 MB.

### Value sourcing

| Action | Value | Source |
|---|---|---|
| Start step | `WEB_ORIGIN` | Set by hand, else `RENDER_EXTERNAL_URL` (Render sets it on every web service) |
| Start step | `DATABASE_URL`, `DATABASE_RELAY_URL`, `DATABASE_AUTH_URL` | `runtimeDatabaseEnv`: `DATABASE_MIGRATOR_URL` plus the three generated passwords |
| Start step | Organisation for the first admin | `SEED_DEFAULTS.orgSlug` (the only organisation `runPredeploy` creates) |
| Start step | First admin email and name | `FIRST_ADMIN_EMAIL`, `FIRST_ADMIN_NAME`, typed in Render |
| Start step | Invite link | Printed by `auth-cli invite-admin` (`WEB_ORIGIN` plus the new token) |
| Start step | Lock key | `hashtextextended('pns:predeploy', 0)` |
| `start.sh` | API address and port | Constants `127.0.0.1` and `4000` (the API's default `PORT`) |
| `start.sh` | Public port | Render's `PORT` (`10000` in the Blueprint) |
| Web build | Rewrite target | `API_INTERNAL_URL=http://127.0.0.1:4000`, fixed in the Dockerfile |
| Both health answers | Commit | `RENDER_GIT_COMMIT`, passed to both processes; the two values are always equal on free |
| `start.sh` | Heap caps | The measurement rule above |
| Runbook | Database expiry date | Render dashboard; the creation date is also noted in `docs/handoff.md` |

### Key invariants

- The start step is safe to run on every wake, restart and deploy, and two at once cannot race (AC-15, AC-17).
- A failed start never opens a port, so during a deploy Render keeps the old version serving.
- After the hand over, the owner login exists nowhere in the container (AC-16).
- The API has no public address and no address on Render's private network (AC-19). `LISTEN_HOST=127.0.0.1` also stops Render from picking the API's port as the public one.
- Free staging refuses `REAL_CUSTOMER_DATA=true` (existing rule) and holds made up data only.

### Security model

- Same logins as paid: the owner login only in the start step; `pns_app`, `pns_relay` and `pns_auth` at runtime.
- Weaker than paid in one way: the web process and the API share a container and a unix user, so a break in through the web app could read the API's logins and `BETTER_AUTH_SECRET` from the API's environment. It could not read the owner login (AC-16). Accepted for a short lived staging with made up data.
- The first admin link appears in the Render log, readable by people with dashboard access, who can already read every secret. Staging mail already goes to the same log. The start step refuses to run in production.

### Configuration required

- `FIRST_ADMIN_EMAIL`, `FIRST_ADMIN_NAME`: free staging only, typed in Render at creation; may be removed once the admin can sign in.
- `LISTEN_HOST`: optional API setting; only the free image sets it.
- Owner, once: a Render Hobby workspace with GitHub connected and no card on file (if a card is already there, set the build spend limit to $0). The runbook walks through it.

### Runbook content (AC-24)

`docs/runbooks/staging-free.md`, in plain words, numbered steps:
1. **Create**: New > Blueprint, this repo, branch `main`, **Blueprint Path** `render.free.yaml` (the default path would create the paid services). Type the two first admin values, leave `SENTRY_DSN` empty. Note the creation date in `docs/handoff.md` and set a calendar reminder for day 25.
2. **First admin**: service > Logs, find the line after `first-admin: invite link follows`, open the link, set a password and two factor. A lost link: change the address in Render (this also cancels the old link), or wait 7 days until it expires. The same goes for a mistyped address.
3. **Update staging**: check that the newest commit on `main` is green on GitHub, then Manual Deploy > Deploy latest commit. Done when `/healthz` and `/api/health` show the same new commit.
4. **What to expect**: sleep after 15 minutes and about a minute to wake; a page left open may show an error after a break, reload it; jobs pause while asleep and resume on wake; logs are kept 7 days; a locked out only admin means recreating the database (no shell, so no `auth-cli recover`).
5. **Data rule**: made up data only, on free and on the $20 setup alike; real orders need production.
6. **Day 25**: default, delete the database in the dashboard (only one free database may exist), run a manual sync of the Blueprint so Render creates it again, then deploy (about 15 minutes, data lost, a new 30 days, the admin invite is issued again by itself). Nobody can try this off Render, so the first person to walk it confirms the steps and corrects the runbook. Other path, about $6 a month: a one line PR changing the database `plan` in `render.free.yaml` to the value `render.yaml` uses, then check in the dashboard that the plan changed.
7. **Switch early if**: a phase check needs webhooks or timed jobs, or testers cannot live with the wake time.
8. **Switch to the $20 setup**: add a card and set a build spend limit; New > Blueprint with the default path (`render.yaml`); follow `deploy.md` sections 1 and 2; walk the isolation check again; delete the free Blueprint and its two resources; open the removal PR (list below).

Other runbooks: `deploy.md` gets one pointer at the top; `isolation-check.md` gets a short "which staging" table (free: address `pns-staging-free`, logs under that one service, the two commit values must be equal); `connection-budget.md` gets one line (free Postgres also allows 100 connections; same pools, plus one lock connection during a start).

### Removed at the switch

`render.free.yaml`, `deploy/free/`, `free-start.ts` and its tests, `LISTEN_HOST` (env field and `main.ts`), the free steps in CI, `docs/runbooks/staging-free.md` and the free lines in the other runbooks. The advisory lock stays. This file stays as history and `index.md` marks it retired.

### Critical test scenarios

Unit and integration (Vitest):
- Two `runPredeploy` calls started together on a fresh database both succeed, verifies **AC-17**.
- A run that cannot get the lock in time, or loses the lock's connection, fails with the named message, verifies **AC-17**.
- `free-start`: default from `RENDER_EXTERNAL_URL`, a hand set value wins, an empty one counts as unset, nothing set fails by name, verifies **AC-20**.
- `free-start`: refuses `DEPLOY_ENV=production`; one first admin value without the other, or a bad address, is skipped and logged without the value, verifies **AC-21**.
- First admin check on a real database: needed on a fresh organisation; not needed with an open invite; needed again once that invite has expired; not needed with an active admin; a changed address revokes the old invite and leaves invites made in the app alone; two at once give one link, verifies **AC-21**.
- The environment handed over has the three role URLs and no `DEPLOY_ONLY_VARS` entry or first admin value, verifies **AC-16**.
- With `LISTEN_HOST=127.0.0.1` the API answers on loopback only; unset, it listens as today, verifies **AC-19**.

CI images job, on a second, fresh database owned by the non superuser owner (the job's `pns` one is already migrated), with `--network host` (the job's Postgres is on the runner's localhost), giving the container only what Render gives it (no `DATABASE_URL`, no `WEB_ORIGIN`; `RENDER_EXTERNAL_URL`, `RENDER_GIT_COMMIT` and the first admin values set), with `--memory=512m --memory-swap=512m --cpus=0.1` (**AC-23**):
- `node scripts/check-render-yaml.mjs render.free.yaml` passes, and so does the assertion of its AC-13 values, verifies **AC-13**.
- The image runs as a non root user, has no `.env`, no `src` (top level or under `node_modules/@pns/*`), no `pg_dump`, and serves `/design-system/sample-product.webp` from `public/`, verifies **AC-14**.
- `/healthz` answers within 180 seconds; `/api/health` through the web port says ok; both commit values are equal; the sign in page (`/sign-in`) loads; the container still runs, its `memory.events` shows `oom_kill 0`, and `anon` stayed at or below 400 MB under 200 sign ins (each from its own `X-Forwarded-For` address, so the sign in limit can stay on) and 100 page loads, and a 31st sign in from one address is refused, verifies **AC-15**, **AC-22**.
- `127.0.0.1:4000` answers and the same port on the runner's other address refuses, verifies **AC-19**.
- The owner password and `DATABASE_MIGRATOR_URL` appear in no log line and in no `/proc/<pid>/environ`; the web process's environment has no `DATABASE_` or `BETTER_AUTH_SECRET` entry. Read from the runner (`docker top` for the process ids, `sudo` for the files), never through `docker exec`, whose own process gets every `-e` value. `DATABASE_URL` must be found in the API's environment first, so the check is known to look in the right place, verifies **AC-16**.
- The log has exactly one invite link after a first start and still one after `docker restart`, which keeps the same log and database, verifies **AC-15**, **AC-21**.
- After `/healthz` answers, stopping the API process ends the container with a non zero code; `SIGTERM` to a fresh container ends it with 0, verifies **AC-18**.

## Build plan

One slice, one PR (the pieces only prove themselves together). It touches two key paths (`.github/`, `packages/db/`, `apps/api/src/deploy/`), so the two key review applies. Add `/render.free.yaml` and `/deploy/` to `.github/CODEOWNERS` beside `/render.yaml`.

1. `withDeployLock` in `@pns/db` and its use in `runPredeploy`, with the concurrency test, satisfies **AC-17**
2. `LISTEN_HOST` in the API env schema and `main.ts`, with its test, satisfies **AC-19**
3. `free-start.ts` with its tests, satisfies **AC-15**, **AC-16**, **AC-20**, **AC-21**
4. `deploy/free/Dockerfile` and `deploy/free/start.sh`; measure and set the heap caps, satisfies **AC-14**, **AC-15**, **AC-16**, **AC-18**, **AC-22**
5. `render.free.yaml`, satisfies **AC-13**
6. The free steps in the CI images job, satisfies **AC-23**
7. `docs/runbooks/staging-free.md` and the three small runbook edits, satisfies **AC-24**

## Consequences

**Positive**:
- Staging costs nothing, and with no card on file nothing can be billed.
- The owner creates staging and the first admin without a terminal and types only two values.
- The paid setup is untouched and CI keeps proving it, so the switch is a known procedure.
- The advisory lock also protects the paid pre deploy step.

**Negative / tradeoffs**:
- Staging is only as new as the last click. Spec 0007 AC-2 (a merge deploys with no click) and the scope row's "Done when" are not met until the switch.
- About a minute to wake after 15 idle minutes; jobs pause while asleep; the daily auth cleanup may run late. Nothing that needs a clock or inbound webhooks can be signed off here.
- 512 MB for both apps is tight. Growth in either app can break the CI memory run, which then forces the switch early.
- The database is deleted after 30 days unless someone acts on day 25, and it has no backups.
- The web app and the API share one container (see the security model).
- A second Blueprint file in the repo: creating a Blueprint with the wrong path creates paid services. The runbook warns in the step itself.
- No shell: a locked out only admin means recreating the database.
- About 40 more lines in the CI images job and one more image build per PR, until the switch.

**Neutral**:
- Migrations run at container start on free only. Spec 0007 rejected that for the paid setup because two instances could race and a failure would take the service down. Here the lock removes the race, and a failed start never opens a port, so Render keeps the old version.
- At the switch staging starts empty at a new address, and every tester gets a new invite.

## Follow-up

- [ ] Main session: sync `docs/phases.md`, `docs/handoff.md`, `AGENTS.md` and scope row 3 (its "Done when" and the open owner checkbox point at the paid setup).
- [x] Audit fix, separate from this work: `apps/web/Dockerfile` does not copy `public/`. Done with the supply chain fixes, 22 Dec 2026.
- [ ] At the switch: the removal PR above, and mark this file retired in `index.md`.
- [ ] At the switch: set a build spend limit, because with a card on file Render buys extra build minutes by itself.

## Rationale

Three facts from the Context decide the shape. There is no free private service, so the API can stay private only by living inside the web service's container. The 750 free hours cover one service, not two. And 512 MB with a measured peak near 455 MB leaves room for a shell script but not for a third Node process. The rest follows from spec 0007's own rules: the owner login must never sit in a serving process (AC-5), and a failed migration must leave the old version serving. One click deploys follow from the 500 build minutes against 30 or more merges on a busy day.

No migration plan is needed: staging does not exist on Render yet, so nothing live changes. The move to the $20 setup later is a fresh start, described in the runbook content above.

## Options considered

1. **One free web service, combined image, one click deploys (chosen).** One thing to wake, no new public surface, fits the 750 free hours. Cons: tight memory, a third Dockerfile and a start script to maintain until the switch.
2. **Two free web services, API public.** Reuses both existing images. Cons: the API gets a public address (spec 0007 Q1 decided against it), `TRUST_PROXY` and the rewrite change, a sleeping API answers the web's calls with Render's loading page, and two services need 1,500 hours against 750.
3. **Stay on the $20 setup.** Nothing to build. Cons: the owner decided not to pay yet.

Smaller calls and their runner up:
- Bash start script, not a third Node process: a Node supervisor costs about 40 MB that the 512 MB do not have.
- Web starts after the API and `/healthz` stays the health check, not a parallel start with a new `/api/health/live` route: no new endpoint, and the health check never depends on the database.
- Hand over by replacing process 1 with a reduced environment, not the launcher alone: with the launcher alone the public facing web process could read the owner login from `/proc`.
- First admin through two typed values and the existing command, not a one time secret setup page: no new public surface.
- Fresh start at the switch, not an upgrade in place: the in place path depends on Render behaviour we cannot test here, and the data is made up.
- No keep awake pinger: it would work around the plan's intent, and nothing on free staging needs to stay awake.

## Cross check

Read by a second model (Opus 5.6) on 22 Dec 2026, after the owner approved the plan with this check. It found the design sound and asked for seven technical details to be settled; all seven are now in the text: the memory check without swap, reading `/proc` from outside, the CI network and database, the first admin step inside the lock, the lock's limits, shutdown after a crash, and a heap measurement that can be repeated. Its simpler hand over (`process.execve`) was adopted. One point was a security choice: an admin invite to a mistyped address would have stayed usable for 7 days. The safer answer was taken, so changing the address revokes it.

## References

**Project sources**:
- Spec 0007 `index.md` (AC-2, AC-4, AC-5, Q1) and `rationale.md` ("When migrations run")
- Spec 0001, Stage 0 rules (made up data only on staging)
- `apps/api/src/deploy/predeploy.ts`, `runtime-env.ts`, `launch.ts`; `apps/api/src/scripts/auth-cli.ts`; `apps/api/src/invites/invite.service.ts` (`issueFirstAdmin`)
- `render.yaml`, `apps/api/Dockerfile`, `apps/web/Dockerfile`, `.github/workflows/ci.yml`
- ADR 0003, revision of 22 Dec 2026

**Practices**:
- One advisory lock around schema migrations
- Least privilege: the migrating login is never held by a serving process

**Links** (read 22 Dec 2026):
- Free plan limits: https://render.com/docs/free.md
- Deploy sequence and shutdown: https://render.com/docs/deploys.md
- Health checks: https://render.com/docs/health-checks.md
- Port binding: https://render.com/docs/web-services.md
- Private network: https://render.com/docs/private-network.md
- Blueprints, Blueprint Path, name suffix: https://render.com/docs/infrastructure-as-code.md
- Blueprint fields: https://render.com/docs/blueprint-spec.md
- `RENDER_EXTERNAL_URL`, `RENDER_GIT_COMMIT`: https://render.com/docs/environment-variables.md
- Build minutes and spend limit: https://render.com/docs/build-pipeline.md
- Log retention: https://render.com/docs/logging.md
- Free Postgres size and connections: https://render.com/docs/compute-plans.md
