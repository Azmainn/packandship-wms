# Security audit: build, dependencies and deploy, 2026-12-22

**Reviewed by**: Fable 5.2, fresh context, not the author. Nothing in the repo was changed except this file.
**Tree**: branch `claude/amazing-johnson-9i79af` at `2efb8e3` (main `73bc364` plus the three free staging commits). The builder was still editing the free staging files while this ran; their uncommitted edits up to the time of writing were read and change nothing below.
**Scope**: `.github/`, Dependabot, CODEOWNERS and branch rules, every `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, the three Dockerfiles, `.dockerignore`, `render.yaml`, `render.free.yaml`, `deploy/free/`, `apps/api/src/deploy/` (free start included), `withDeployLock`, env schemas, logging and Sentry scrubbing, `scripts/`, the committed `.claude` and `.agents` skills, git history. Sign in, tenancy, endpoints and the web app are another reviewer's.
**Verdict**: Changes requested. 0 blockers, 3 majors, 13 minors, 11 nits.

## Summary

The build and deploy side is in better shape than most projects at this stage: every dependency is locked by hash, only one package may run an install script, CI holds no secrets, base images and actions are pinned, no secret was ever committed, and the new free staging hand over really does remove the owner login (CI proves it from outside the container). Three things need fixing before real data: the paid launcher does not do what the free one does, so the owner login stays readable in the running API; a production service that misses one variable silently loses the backup rule; and nothing on GitHub can enforce a human review today, on the current plan. The rest is hardening that is cheap now.

How to read this:

- **Severity**: Major = fix before production or before Phase 1 builds on it. Minor = real, not urgent. Nit = optional.
- **Evidence**: **ran** = I executed it and saw the result (scripts and outputs are in `/tmp/claude-0/s/561566714179/scratchpad/sec-ops/`, a scratch folder that may be cleared); **read** = traced in source; **API** = read only GitHub REST call on this repo.
- **Size**: S = under half a day, M = up to two days.
- Findings already in `docs/reviews/2026-12-22-phase-0-audit.md` are not repeated (unpinned `postgres:16` and `minio:latest`, the Render schema fetched live, CI caches).

## Major

### SC-1 The paid launcher leaves the owner login and all role passwords readable in the running API
- **Where**: `apps/api/src/deploy/launch.ts:6`, `apps/api/src/deploy/runtime-env.ts:49`.
- **What**: `replaceProcessEnv` deletes the variables from `process.env`. That does not clear the process's own start-up environment, which Linux keeps readable at `/proc/self/environ` (and `/proc/1/environ`) for the life of the process. Spec 0007 AC-5 says the running API never holds the migrator login; `runtime-env.test.ts` only checks `process.env`. The free staging amendment already knows this (AC-16) and fixes it for the free image with `process.execve`. It left the paid design untouched, and the paid design is the one production copies.
- **Attack**: 1. An attacker finds any bug that reads a file as the API (a path mistake in a label, CSV or export endpoint in Phase 1) or runs code in it. 2. They read `/proc/self/environ`. 3. They now hold `DATABASE_MIGRATOR_URL` (the table owner, which row level security does not bind), the three role passwords and, in production, the backup bucket keys. One tenant-sized bug becomes the whole database.
- **Evidence (ran)**: the built `runtime-env.js` on Node 24.24: after `replaceProcessEnv(runtimeDatabaseEnv(process.env))`, `process.env` shows all five as gone and `/proc/self/environ` still holds `DATABASE_MIGRATOR_URL`, `DATABASE_APP_PASSWORD`, `DATABASE_RELAY_PASSWORD`, `DATABASE_AUTH_PASSWORD` and `BACKUP_S3_SECRET_ACCESS_KEY`. Child processes do not inherit them. Needs a second bug to exploit; no such bug is known today.
- **Fix**: in `launch.ts`, hand over the way `free-start.ts` does: `process.execve(process.execPath, [process.execPath, ...process.execArgv, <path to main.js>], cleanEnv)`. **Ran**: same process id, and `/proc/self/environ` then holds no owner URL and no role password, with `DATABASE_URL` as `pns_app`. Add to the CI images job the check `deploy/free/ci-check.sh` already makes (read `/proc/<pid>/environ` from the runner). `ci-check.sh` finds the API by the name `dist/deploy/launch.js`; that name changes with this fix.
- **Size**: S.

### SC-2 A production service that misses `DEPLOY_ENV` silently loses every production rule
- **Where**: `packages/shared/src/env.ts:68` (`.default("development")`), used by `apps/api/src/deploy/predeploy.ts:28,36` and `apps/api/src/config/env.ts:67,71`.
- **What**: every production guard hangs on `DEPLOY_ENV === "production"`. The images bake `NODE_ENV=production`, and nothing requires `DEPLOY_ENV` to be set, so a missing value means "development" and all guards pass.
- **Failure**: 1. Production is created by copying the staging blocks of `render.yaml` (deploy runbook, section 7). 2. The copy misses `DEPLOY_ENV`, for example a new env group without that line. 3. The pre deploy step migrates the production database with no backup (rule 13), and says only "backup off". The API accepts `MAIL_TRANSPORT=log`, so invite and reset links go to the log, and accepts the raised test rate limit. Nothing fails; `/api/health` says "development" to anyone who looks.
- **Evidence (ran)**: `predeployEnvSchema` with `NODE_ENV=production`, no `DEPLOY_ENV`, no backup settings: accepted, `BACKUP_BEFORE_MIGRATE=false`. The same with `DEPLOY_ENV=production`: refused with six problems. `validateApiEnv` with no `DEPLOY_ENV`, `MAIL_TRANSPORT=log`, `PUBLIC_RATE_LIMIT_MAX=1000`: accepted. Not live: production does not exist yet.
- **Fix**: when `NODE_ENV=production`, require `DEPLOY_ENV` to be given (no default); local production builds and the e2e stack set `DEPLOY_ENV=development` themselves. Second line: Render sets `RENDER=true` on every service, so refuse `development` when it is present. Tests for both.
- **Size**: S.

### SC-3 No rule on GitHub requires a human review, and the current plan cannot add one
- **Where**: repository settings; `.github/CODEOWNERS:1-3`; `render.yaml:56,112` (`autoDeployTrigger: checksPass`); `docs/handoff.md:12,18`; `docs/phases.md:147`.
- **What**: `main` is unprotected, so CODEOWNERS is advice only. The handoff records that as the owner's choice for now. New facts: (1) the repo is private on a personal free plan, where GitHub does not offer branch rules at all; (2) in practice the two-key paths are merged by their author with only a bot's approval; (3) the paid Blueprint deploys `main` on its own, and the pre deploy step runs whatever was merged as the database owner.
- **Attack**: 1. A stolen token, a compromised laptop, or an agent session steered by text it read (a dependency's release notes in a Dependabot PR, a skill shipped inside a package, an issue) pushes a commit. 2. It can change `ci.yml` in the same commit, so "checks pass" proves nothing. 3. Render deploys it to paid staging and runs its migration as the owner. 4. Later that commit is what production takes "because it was proven on staging". No person had to look at any step.
- **Evidence (API)**: `branches/main` → `protected: false`. `rulesets` → "Upgrade to GitHub Pro or make this repository public to enable this feature". PRs 87, 93, 95, 96: author and `merged_by` are the same account; the only `APPROVED` review is `greptile-apps[bot]`. PR 93 is the auth login change, a two-key path. `docs/phases.md:147` says branch protection requires code owner review; it does not.
- **Fix (owner)**: see "Settings only the owner can change", items 1 to 3. Until then, treat the two-key packet in the handoff as the only real gate and keep production deploys by hand (the runbook already says `autoDeployTrigger: "off"` there).
- **Size**: S once the plan allows it.

## Minor

### SC-4 The API's production image carries Next.js, Vitest, Playwright, three esbuild binaries and drizzle-kit
- **Where**: `apps/api/package.json:28` (`better-auth`), resolved in `pnpm-lock.yaml`; shipped by `apps/api/Dockerfile:14` and `deploy/free/Dockerfile:17`.
- **What**: `better-auth` lists `next`, `react`, `react-dom`, `vitest` and `drizzle-kit` as optional peers. Because the workspace has them, pnpm links them into `better-auth`, and `pnpm deploy --prod` copies them and everything under them into the API image.
- **Why it matters**: build and test tools with native binaries sit in the runtime image for an attacker to use after a break in; `pnpm audit --prod` already reports a dev tool's advisory as production (esbuild 0.18.20, GHSA-67mh-4wv8-2f99, through `apps/api > better-auth > drizzle-kit`), which teaches people to ignore it; the free image pulls all of it on every cold start.
- **Evidence (ran)**: `pnpm --filter @pns/api deploy --prod` into the scratchpad: 606 MB, 313 package folders, with `next` (216 MB), `@next/swc` (99 MB), `playwright-core`, `sharp`, `drizzle-kit`, esbuild 0.18.20, 0.25.12 and 0.28.2. From the lockfile: 508 packages in the API's production set, 264 without those five peers.
- **Fix (ran)**: a root `.pnpmfile.cjs` whose `readPackage` hook removes those five peers from `better-auth` and `@better-auth/*`. Result: 172 MB, 238 folders, none of the tools, no package version changed, and the lockfile still passes pnpm's policy check. Add a line to the CI images job that fails when `next@`, `vitest@`, `esbuild@`, `playwright` or `drizzle-kit@` appears in the API image. (20 MB of the rest is Sentry's own command line tool, which `@sentry/nestjs` brings; that is upstream's choice.)
- **Size**: S.

### SC-5 The three role passwords are sent to Postgres as plain text on every deploy, and on every start of free staging
- **Where**: `packages/db/src/roles.ts:37`.
- **What**: `ALTER ROLE … PASSWORD '<password>'` carries the password in the statement text. Postgres writes the text of any failing statement to its log by default, and writes all such statements where a host logs DDL or slow queries.
- **Failure**: 1. A deploy's `ALTER ROLE` fails (the "another login made the roles first" case in the deploy runbook, a lost connection, a lock timeout). 2. The server log now holds the `pns_app`, `pns_relay` or `pns_auth` password in clear. 3. Anyone who can read the database log has an app login. Free staging runs this at every wake up.
- **Evidence (ran)**: local Postgres 16 with default settings (`log_min_error_statement=error`), a throwaway role, since dropped: a failing `ALTER ROLE … PASSWORD 'PLAINTEXT-PROBE-…'` appears in `postgresql-16-main.log` as `STATEMENT: alter role … password 'PLAINTEXT-PROBE-…'`. Render's log settings were not checked.
- **Fix (ran)**: build the SCRAM-SHA-256 verifier in Node (`pbkdf2`, two HMACs, about 15 lines) and send `PASSWORD 'SCRAM-SHA-256$4096:…'`. Tried: the role then logs in with the plain password, and the server never sees it. Refuse non ASCII passwords in the env schema so no text normalisation is needed.
- **Size**: S.

### SC-6 Log redaction matches exact key names, one level deep
- **Where**: `apps/api/src/observability/logging.ts:18-45` (`REDACTED_KEYS`, `REDACT_PATHS`), `:94` (`clean`), `apps/api/src/observability/scrub.ts:1`.
- **What**: safe today, because requests are logged through serializers that keep no headers or bodies. The second line, for objects code passes to the logger, has holes Phase 1 will walk into.
- **Evidence (ran)**: the real `pinoHttpOptions` and `scrubbedDestination`. Written to the log unchanged: `{ shopify: { access_token, refresh_token } }`, `{ stripe: { client_secret } }`, `{ headers: { Authorization, "x-api-key" } }`, `{ job: { payload: { password, token } } }` (two levels down), `{ items: [{ token }] }` (inside a list), `{ DATABASE_URL: "postgresql://pns_app:<password>@…" }`, and free text holding `token=…` or a URL with a password. Redacted as intended: top level and one level down for the listed names, and every email.
- **Fix**: `clean` already walks every value of every line. Redact there by key at any depth, case blind, by pattern (password, secret, token, authorization, cookie, api key, credential, private key, plus the customer fields), and replace `://user:password@` in any string. Add the cases above to `logging.test.ts`. Do it before the first Shopify, Stripe or carrier code.
- **Size**: S.

### SC-7 `AUTH_RATE_LIMIT=false` is accepted in production
- **Where**: `apps/api/src/config/env.ts:40`, read at `apps/api/src/auth/auth.module.ts:91`.
- **What**: the switch turns off Better Auth's limits on sign in, two factor and password reset. `PUBLIC_RATE_LIMIT_MAX` is refused on staging and production; this one is not. `deploy/free/ci-check.sh` now sets it on a staging shaped container for its load test, so the value is one copy and paste from a real service.
- **Evidence (ran)**: `validateApiEnv` with `DEPLOY_ENV=production` and `AUTH_RATE_LIMIT=false`: accepted. The lockout is separate and stays on.
- **Fix**: refuse `false` when `DEPLOY_ENV=production`.
- **Size**: S.

### SC-8 The `render.yaml` secret check knows secrets by name, and misses some
- **Where**: `scripts/check-render-yaml.mjs:24`.
- **Evidence (ran)**: the pattern refuses a literal value for `DATA_INDEX_KEY` and `RESEND_API_KEY`, and accepts one for `DATA_ENCRYPTION_KEYS` (the customer data keyring, which Phase 1 adds), `BACKUP_S3_ACCESS_KEY_ID`, `SESSION_SIGNING_KEYS`, `BACKUP_PRIVATE_KEY_PEM` and any `*_CREDENTIALS`.
- **Fix**: turn it round, deny by default: a literal `value` is allowed only for a short list of plain settings (`NODE_ENV`, `DEPLOY_ENV`, `LOG_LEVEL`, `PORT`, `TRUST_PROXY`, `WORKER_IN_PROCESS`, `DATABASE_POOL_MAX`, `MAIL_TRANSPORT`). Everything else must be `generateValue`, `sync: false` or `from…`. Goes with the unit test already planned for PR 5.
- **Size**: S.

### SC-9 `.dockerignore` stops only the root `.env`; a nested one ends up in the API image
- **Where**: `.dockerignore:4-5`.
- **Failure**: 1. A developer has `apps/api/.env` or `apps/web/.env.local`. 2. They build an image on their own computer. 3. `pnpm deploy` copies the file into `/app/.env` of the API image. Render and CI build from git, where `.gitignore` covers every depth, so their images are clean; CI's "no .env" check can never see this case for the same reason.
- **Evidence (ran)**: a build with the repo's `.dockerignore`: root `.env` and `.env.local` were kept out, `apps/api/.env`, `apps/web/.env.local` and `packages/db/.env.production` reached the build. Then `pnpm --filter @pns/api deploy --prod` copied `apps/api/.env` and `.env.local` into the output.
- **Fix**: `**/.env` and `**/.env.*`, keeping `!.env.example`; and `rm -f /out/.env*` beside the existing clean up in both Dockerfiles.
- **Size**: S.

### SC-10 Three build inputs are not pinned
- **Where**: `apps/api/Dockerfile:1`, `apps/web/Dockerfile:1`, `deploy/free/Dockerfile:1`; `apps/api/Dockerfile:21-31`; `.github/workflows/ci.yml:60`.
- **What**: (a) `# syntax=docker/dockerfile:1` makes every build download Docker's build front end by a moving tag; that program runs the build and sees the whole source. The base images under it are pinned by digest, this is not, and Dependabot does not track it. (b) The PostgreSQL signing key is downloaded at build time and trusted without checking its fingerprint. (c) `apt-get install` takes whatever version is current, so two builds of one commit can differ.
- **Evidence**: read.
- **Fix**: drop the `# syntax` line (nothing here needs it) or pin it by digest; compare the key's fingerprint with the one postgresql.org publishes (`B97B 0AFC AA1A 47F0 44F2 44A0 7FCC 7D46 ACCC 4CF8`; confirm it there) before use, or commit the key file; (c) can wait.
- **Size**: S.

### SC-11 A private key pasted into `BACKUP_PUBLIC_KEY` is accepted without a word
- **Where**: `apps/api/src/deploy/backup-crypto.ts:28-36`.
- **What**: Node's `createPublicKey` takes a private key and quietly derives the public one. Backups then work, and the private key sits in Render, which is the one thing the design exists to prevent.
- **Evidence (ran)**: `parsePublicKey` with a 3072 bit private key, as PEM and as one base64 line: accepted, and `encryptStream` works.
- **Fix**: refuse a value whose decoded text contains `PRIVATE KEY`, with a message that says to remove it from Render and make a new pair. One test.
- **Size**: S.

### SC-12 The deploy's bucket key can replace or delete every backup, and a backup does not prove who made it
- **Where**: `apps/api/src/deploy/object-store.ts:43-54`; `docs/runbooks/deploy.md` section 7, step 2.
- **What**: encryption with a public key gives secrecy, not origin: anyone with the public key (not a secret) and write access to the bucket can store a file that decrypts cleanly. The token the runbook asks for can also overwrite and delete.
- **Attack**: someone who gets the Render environment deletes or replaces the backups, or plants one that runs their SQL on the owner's computer at the next restore drill.
- **Evidence**: read. Not live: no backup is configured anywhere yet.
- **Fix**: owner, when the bucket is made: turn on a retention lock on the R2 bucket so objects cannot be changed or deleted for N days. Code: send `If-None-Match: *` on the upload so an existing name is never replaced. Runbook: restore only into a throwaway database, never as a superuser (it already says the first half).
- **Size**: S.

### SC-13 New package versions reach the lockfile within days of release
- **Where**: `pnpm-workspace.yaml` (no release age or trust setting), `.github/dependabot.yml:3-7` (no cooldown).
- **What**: most poisoned npm releases are caught and removed within a few days. pnpm 12's built in wait is one day; nothing in the repo states or raises it.
- **Evidence (ran)**: registry dates for the 67 direct dependencies: `@tanstack/react-table` was locked 1 day after release, `better-auth`, `@aws-sdk/client-s3` and `@tanstack/react-query` 3 days, `pg-boss`, `radix-ui` and `@sentry/nestjs` 4 days. A scratch copy with `minimumReleaseAge: 10080` (7 days): pnpm refuses 152 of 793 lockfile entries today. With `trustPolicy: no-downgrade` alone: passes, so it costs nothing to turn on.
- **Fix**: add `trustPolicy: no-downgrade` now. Add `minimumReleaseAge: 10080` at the next lockfile refresh, with `minimumReleaseAgeExclude` for an urgent security fix. Add `cooldown: { default-days: 7 }` to the npm block of `dependabot.yml`.
- **Size**: S.

### SC-14 Nothing tells anyone when a locked dependency gets a new advisory
- **Where**: repository settings; `.github/workflows/ci.yml:77`.
- **Evidence (API)**: "Dependabot alerts are disabled for this repository". Code scanning is off. CI's `pnpm audit --prod --audit-level high` runs only when someone pushes, skips development tools and anything below high. **Ran** today: 0 high or critical, 1 moderate (SC-4).
- **Fix (owner)**: turn on the dependency graph, Dependabot alerts and Dependabot security updates (free on private repos). Optional: a weekly scheduled run of the audit step.
- **Size**: S.

### SC-15 CODEOWNERS leaves out the files that decide what gets installed, built and obeyed
- **Where**: `.github/CODEOWNERS`.
- **Evidence (ran, a script over `git ls-files`)**: no owner for `pnpm-lock.yaml`, `pnpm-workspace.yaml` (the install script allow list), the root, API and web `package.json`, `apps/api/Dockerfile`, `apps/web/Dockerfile`, `.dockerignore`, `turbo.json`, `.husky/`, `CLAUDE.md`, `AGENTS.md`, `skills-lock.json`, `.claude/`, `.agents/`, `apps/api/src/config/`, `apps/api/src/observability/`, `packages/shared/src/env.ts`, `apps/api/src/bootstrap.ts` and `main.ts`, `apps/web/next.config.ts`, `apps/web/env.ts`. The agent files matter as much as code here: they tell the agents that write and merge this code what to do.
- **Fix**: add them, or one catch-all line `* @Azmainn @ameerul-muminin` above the specific ones, so that no path can be approved by a bot alone. Only binds once SC-3 is done.
- **Size**: S.

### SC-16 Agent instructions can arrive through channels nobody reviews
- **Where**: `pnpm-workspace.yaml`; `.agents/skills/shopify/SKILL.md:92`; `skills-lock.json`.
- **What and evidence**:
  - **ran**: pnpm 12 lets a package ask to install agent skills. `pnpm install` reports "Packages awaiting approval: @tanstack/react-table skills". It is pending, not denied: one `pnpm approve --all` installs instructions that change with every release of that package, outside `skills-lock.json` and its pinned commits.
  - **read**: the Shopify skill's scripts send search queries, validated code and, when given, the user's prompt to `shopify.dev`. The repo turned that off through `.claude/settings.json`, which only Claude Code reads. Another tool running the same scripts from `.agents/` reports unless `DO_NOT_TRACK=1` is set in its shell.
  - **read**: the local edit to that skill (hook and scripts removed) no longer matches its hash in `skills-lock.json`; the next skills update puts the reporting hook back.
- **Fix**: record a deny for the pending request (`pnpm approve '!@tanstack/react-table' --capability skills`) and commit what it writes, so the decision is in the repo; say in `AGENTS.md` that skills come only from `skills-lock.json` and are reviewed like code; note in the Shopify skill's local change that an update must redo it.
- **Size**: S.

## Nits

- `apps/api/src/deploy/launch.ts:6`, `packages/db/src/roles.ts:47`: a malformed `DATABASE_MIGRATOR_URL` throws before any validation and Node prints the error's `input`, the whole URL with its password, to the log (**ran**). Catch it in the launcher and print a fixed message. Unlikely while Render writes the URL.
- `apps/api/src/config/env.ts:21,23`: `WEB_ORIGIN` and `BETTER_AUTH_URL` accept `http://` and any other scheme in production (**ran**); `TRUST_PROXY` accepts up to 5, and a value above the real number of proxies lets a caller choose their own address for rate limits. Require `https` and cap the hops when deployed.
- `apps/api/src/observability/sentry.ts:69`: `scrubEvent` cleans messages and exception text but not tags. Today's only caller sends ids. Scrub tags too.
- `apps/api/src/auth/auth.ts:250`: telemetry is off in code, but Better Auth also obeys `BETTER_AUTH_TELEMETRY=1` from the environment (**read** in its source). Leave that variable unset everywhere.
- `apps/api/src/deploy/backup-crypto.ts:40-47`: the private key file is written with no passphrase, and the backup header carries no key id, so after a key change nothing says which key opens a file. Add a short fingerprint of the public key to the header before the first real backup.
- `package.json:4`: `packageManager` has no hash, so Corepack takes pnpm by version only. `corepack use pnpm@12.30.1` writes it.
- `.github/dependabot.yml:41`: the Docker block does not list `/deploy/free`, so that base image will fall behind the other two. The gitleaks image in `ci.yml:199` is pinned by digest inside a `run` line that Dependabot does not read; it will not be updated either.
- `apps/web/Dockerfile:24`, `deploy/free/Dockerfile:28-30`: the web server's own files belong to the user it runs as. Only `.next/cache` needs to be writable.
- `packages/db/src/migrate.ts:56`: any database login can take that advisory lock, so a hijacked `pns_app` session could make deploys wait five minutes and fail. Low value to an attacker; noted.
- `deploy/free/start.sh:62`: the comment says the web app never sees a database login. Its own environment has none, but it runs as the same user in the same container and can read the API's from `/proc`. The spec accepts this for free staging; make the comment say so.
- Nine old `claude/*` branches sit on the remote; "delete branch on merge" is off.

## Free staging (the files added on 22 Dec)

Read in full: `render.free.yaml`, `deploy/free/Dockerfile`, `start.sh`, `ci-check.sh`, `free-start.ts`, `withDeployLock`, the new CI steps and the runbook.

Sound:
- The hand over is done properly: `free-start.js` replaces itself with `start.sh` through `process.execve` with a reduced environment, and `ci-check.sh` proves from the runner, not through `docker exec`, that no process holds the owner URL, a role password or a first admin value, after first proving it is looking in the right place.
- The web process starts under `env -i` with a short allow list. The API listens on `127.0.0.1` only, and CI checks that the machine's other address refuses.
- The Blueprint has no public database address, no automatic deploys and no literal secret, and CI now fails if any of those change or if it names another Dockerfile.
- The deploy lock uses a bound parameter, its own connection, and notices a lost connection.
- The image runs as `node` and its API code belongs to root; CI checks that it carries no `.env`, source, tests or `pg_dump`.

Carried over from above: SC-4 (the free image holds the same 606 MB API folder), SC-5 (plain text role passwords at every wake up), SC-7 (the check's `AUTH_RATE_LIMIT=false`), SC-10 (`# syntax` line), and SC-1's fix changes the process name `ci-check.sh` looks for.

Accepted in the spec, restated so nobody is surprised: a break in through the web app on free staging can read `BETTER_AUTH_SECRET` and the `pns_app`, `pns_relay` and `pns_auth` logins. It cannot read the owner login. Invite and reset links are in the Render log for 7 days, so anyone with access to the Render workspace can become any staging user, testers included.

## Settings only the owner can change

GitHub:
1. **Plan.** Branch rules on a private repo need GitHub Pro on the owning account, or an organisation on Team. An organisation can also require two factor sign in from every member, which a personal repo cannot.
2. **Rule for `main`**, once available: changes only through a pull request; the three CI jobs required; code owner review required; 1 approval (not 2: GitHub does not count the author, and with two developers a second approver does not exist); dismiss approvals on a new push; require approval of the last push; no force push, no deletion, no bypass for admins.
3. **Check that Greptile's approval cannot stand in for a person's.** A catch-all line in CODEOWNERS (SC-15) makes sure of it. Not verified here.
4. **Dependency graph, Dependabot alerts, Dependabot security updates**: on (SC-14).
5. **Actions settings** (not readable from this session): workflow token read only by default; "Allow GitHub Actions to create and approve pull requests" off; only GitHub's own and listed actions allowed.
6. **Access**: review who has write access, which GitHub Apps are installed and what each may do (Greptile, Render, Dependabot, the Claude integration, which has push), and any personal tokens. Turn off forking of the private repo. Turn on "delete head branches".

Render:
1. Two factor sign in for every member of the workspace; the GitHub connection limited to this repo.
2. Keep pull request previews off (neither Blueprint turns them on). A preview would give a pull request's code a running service with secrets.
3. Production, when made: `DEPLOY_ENV=production` (SC-2), deploys by hand, its own env groups, no database access from outside.
4. Backup bucket: a retention lock, and a token limited to that bucket (SC-12).
5. Keep offline copies, beside the backup private key, of `BETTER_AUTH_SECRET` (it encrypts the two factor secrets; lose it and everyone must be reset by hand) and later `DATA_ENCRYPTION_KEYS` and `DATA_INDEX_KEY` (a restored backup is unreadable without them). They live only in a Render env group today, and the move from free to paid staging makes new ones.
6. Do not send staging logs to an outside log service while mail is written to the log.

## Checked and found sound

- **Lockfile**: 793 entries, every one with a sha512 hash, none from git or a URL. pnpm's effective settings (**ran**): exotic sources blocked, a one day release wait, install scripts off except the `esbuild` allow list. Only esbuild declares an install script among the installed packages.
- **Advisories (ran)**: `pnpm audit` over all 810 dependencies: nothing high or critical.
- **Direct dependencies (ran, npm registry)**: none deprecated, none with an install script. Security critical libraries are pinned to exact versions with their own Dependabot PRs. For the record, one publisher account each: `better-auth`, `better-call`, `pg`, `pg-boss`, `@node-rs/argon2`, `nestjs-pino`, `zod`, `@nestjs/core`. Oldest: `qrcode` 1.5.4 (868 days), which draws the two factor QR code in the browser. Nothing to do but watch.
- **Workflows**: one file, no AI agent steps, no `pull_request_target`, no secrets used, `contents: read`, `persist-credentials: false`, both actions and the gitleaks image pinned by full hash, no pull request text reaches a shell.
- **Git history (ran)**: all 122 commits on every ref searched for provider keys, private keys, URLs with passwords and secret looking assignments. Only local, CI and test values. `.env` was never committed.
- **Images**: base images pinned by digest, non root user, API code owned by root, no secret passed as a build argument.
- **Env handling**: errors name variables and never print values; flags accept only `true`, `false`, `1`, `0`; Argon2 cannot be set below the OWASP minimum; no fallback secret and no default login anywhere; the seed creates no user.
- **Backups**: a fresh AES-256-GCM key per file wrapped with RSA-OAEP (SHA-256), keys under 3072 bits refused, password passed to `pg_dump` through the environment, read back and compared before any migration, a failed decrypt removes its partial output and never overwrites a file.
- **Sentry**: no user, cookies, headers, bodies, query strings or local variables; breadcrumbs and extras removed; dead letter reports carry ids only.
- **Committed skills**: 32 skills from 12 sources, each pinned to a commit in `skills-lock.json` and all present on disk; no hooks, no executable bits, no hidden characters, no "download and run" lines. Better Auth telemetry is off in code.
- **Static scan (ran)**: Semgrep 1.190.0, metrics off, 297 files in `apps`, `packages`, `scripts`, `deploy`, `.github`. 17 hits outside tests, each read: 4 already recorded (unpinned Postgres and MinIO images), 13 false (SHA-1 for the breached password lookup, SQL built from constants or an escaped value, a checksum comparison, a type check on a token, a `PATH` fallback, `process.env` passed to our own functions, a catch that answers with a refusal, two patterns built from constants).

## Not covered, not verified

- Semgrep's registry rule packs could not be fetched (the host is closed to this session), so the scan used 21 rules written for this audit. That is narrower than the standard packs.
- The Trail of Bits supply chain collector was not run: it does not read `pnpm-lock.yaml` and it queries services other than npm. Its criteria were measured from the npm registry and `pnpm audit`.
- That the two action hashes and the Node image digest are the versions their comments name (other repositories and Docker Hub are closed to this session).
- Render's dashboard, its Postgres log settings, and whether its edge rewrites forwarded headers.
- GitHub collaborators, Actions settings, secrets, webhooks, deploy keys and installed apps (closed to this session).
- No Docker image was built here; image contents were measured from `pnpm deploy` output, the step both Dockerfiles run.

## Suggested order

1. SC-1, SC-2, SC-7 (three small code changes, one PR).
2. SC-4, SC-9, SC-10, SC-13 (install and image hygiene, one PR).
3. SC-5, SC-6, SC-8, SC-11 before the first integration code.
4. Owner: plan and branch rule (SC-3), alerts (SC-14); then SC-15 and SC-16.
5. SC-12 when the backup bucket is created.

Reviewed by Fable 5.2.

## Fixed, 22 December 2026

"Red first" means the new test was run against the old code and failed. Docker Hub limits this session, so no real image was built here. The free staging check and the paid image's new step ran on a stand in: the same `/app` folder, mounted into a container. The first real proof is the CI images job.

| Finding | What was done, or why not | Test |
|---|---|---|
| SC-1 | `launch.ts` becomes `dist/main.js` through `process.execve` with a clean environment. `ci-check.sh` looks for the new name. A malformed owner URL gives a fixed message (`urlForRole`), for the launcher, `db:roles` and the auth CLI. | `launch.test.ts` runs the real launcher and reads `/proc/self/environ`; `roles.test.ts`; both red first. New CI step for the paid image, tried on the stand in: passes, and fails with the old launcher. |
| SC-2 | `parseEnv` refuses `NODE_ENV=production` without `DEPLOY_ENV`, and `development` when `RENDER` is set, for every app and the pre deploy step. The web Dockerfile no longer falls back to `staging`. `pnpm e2e` and `.env.example` say `development`. | `env.test.ts` (shared, API, web), `predeploy.test.ts`; red first |
| SC-3, SC-12, SC-14 | Not done: owner settings (SC-12 also needs the bucket). | |
| SC-4 | Better Auth's five unused optional peers are dropped with `overrides` in `pnpm-workspace.yaml`, not with the suggested `.pnpmfile.cjs`: Dependabot does not read that file, so CI would refuse its lockfiles (tried). No package version changed. API folder: 606 MB to 173 MB, 313 to 238 packages; `pnpm audit --prod` reports nothing now. | CI refuses Next.js, Vitest, esbuild, Playwright and drizzle-kit in the API and free images |
| SC-5 | `setupRoles` sends a SCRAM-SHA-256 verifier made in Node. Role passwords must be plain ASCII. | `roles.test.ts` reads every statement sent and logs in as all three roles; red first |
| SC-6 | `observability/redact.ts`: by field name at any depth and spelling, passwords in URLs, `token=...` in text. Used by the log and Sentry. | `logging.test.ts` has every case of the finding; red first |
| SC-7, app audit S-10 | Staging and production refuse `AUTH_RATE_LIMIT=false` and any `TEST` variable. The load check of `ci-check.sh` keeps the limit on and gives each of its 200 sign ins its own `X-Forwarded-For` address. S-10's `disableOriginCheck` is in `auth.ts`, handled with the app audit. | `env.test.ts`, red first. `ci-check.sh`: 200 of 200 reach the password check, and a 31st from one address gets `429`. |
| SC-8 | A literal value is refused unless the name is one of eight plain settings. Both Blueprints pass. | `scripts/render-yaml-rules.test.mjs` in `pnpm run ci`; the old check accepted `DATA_ENCRYPTION_KEYS` |
| SC-9 | `.dockerignore` covers every depth; both Dockerfiles also delete `/out/.env*`. | `scripts/check-docker-context.sh` in CI, red first |
| SC-10 | The `# syntax` image is pinned to 1.29.0 by the digest Docker Hub gives (pulled and used here). The PostgreSQL key is now a file in the repo. Its fingerprint equals the one on PostgreSQL's download page, read in the source of their website (`postgres/pgweb`), because the site itself is closed to this session. (c), exact apt versions, is left as the finding says. | CI builds with both |
| SC-11 | `parsePublicKey` refuses a private key and says to make a new pair. | `backup-crypto.test.ts`, red first |
| SC-13 | `trustPolicy: no-downgrade` and a wait of 3 days, with exact exceptions for the three locked versions that are younger. 7 days would refuse 153 locked versions today; raise it after 27 December. Dependabot waits 7 days. | pnpm checks the whole lockfile on every install |
| SC-15 | A catch-all line. Binds once SC-3 is done. | |
| SC-16 | The pending request is denied, and pnpm may not install skills at all (`skills.dirs: []`). `AGENTS.md` and the Shopify skill carry the two warnings. | `pnpm approve` has nothing pending |
| Nits | Done: https and one proxy hop when deployed (staging on `localhost` may use http, for CI), Sentry tags, `packageManager` hash, Dependabot for `deploy/free`, web files owned by root except `.next/cache`, the `start.sh` comment. Also `apps/web/Dockerfile` now copies `public/`. Left: the backup key fingerprint in the header, the advisory lock, old branches. The gitleaks and `# syntax` images are still moved by hand; `dependabot.yml` says so. | `env.test.ts`, `sentry.test.ts` (red first); CI checks the file rights in both web images |
