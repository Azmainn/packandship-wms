# Handoff notes

Read this first in every new session, on any device. Then `CLAUDE.md` and `AGENTS.md`; the rest when the task needs it. This file is the memory between sessions and devices: chat history and an agent's local memory don't travel. Update it in place before a session ends and commit it with the work. Keep it short.

Last updated: 28 Dec 2026.

## Start on a new device

1. `git clone` (or `git pull`), Node 24, `pnpm install --frozen-lockfile`, `gh auth login`.
2. `cp .env.example .env` and fill the local values. `.env` never travels through git: make a new one or carry it over yourself.
3. Postgres 16 with the user, password and database of `docker-compose.yml` (Docker, or Homebrew: see the gotchas).
4. `pnpm --filter @pns/web exec playwright install chromium`, once, and again after a Playwright update.
5. Type "continue phase 1". The session reads "Where things stand" below, checks it against git and GitHub, and goes on from "Next".

## How we work

ADR 0006 ("How agents work", "Finishing Phase 1 faster") has the rules and wins over the older, heavier loop in `docs/workflow.md`. In short:

- **Roles.** The main session (Opus 5.6) plans, briefs, checks, opens PRs, merges and talks to Ayaz. `builder` agents (Opus 5.6) build, at most three at once. `spec-writer`, `reviewer` and `moderator` run on Fable 5.2 and pin it themselves: pass no `model`. No agent waits on standby.
- **Specs.** Short, two or three pages. Every owner question is asked in one sitting, with a recommendation first. Specs 0019 to 0028 are approved: build them, don't ask again.
- **Brief for a builder.** Spec and slices, branch name, the paths it may edit, what the other builders hold, whether it holds the migration, its `E2E_PORT_OFFSET` (20 apart), the commit trailer. One builder at a time holds a migration number; if two are open, the one that merges second makes its number, journal entry and snapshot again.
- **Tests.** On the machine: typecheck, lint, format check, knip and the tests the builder wrote or changed. The full suites run on GitHub (about 6 minutes, 8 checks), which needs a PR: the builder pushes its branch, the main session opens a **draft** PR. No test is dropped, weakened or skipped.
- **A failing test** goes to Ayaz at once: its name, what went wrong, the likely cause, the plan.
- **Check the work.** The main session reads the builder's diff and its verify note (`docs/reviews/<date>-<feature>-verify.md`). One `reviewer` run for risky PRs only: stock, money, sign in, permissions, tenant isolation, worker, migrations.
- **Merge.** Squash, with `gh pr merge <n> --squash --match-head-commit <sha>`, on green CI. A two key PR (paths in `.github/CODEOWNERS` below its first rule, or `CLAUDE.md`, `AGENTS.md`, `.claude/`) merges without asking only when its review has no blocker or major and nothing differs from the approved spec. Any difference: ask Ayaz first. Tell Ayaz after each merge and add the PR to Alif's list in ADR 0006, "Owed".
- **Parallel work without waste.** Commit after every step, because laptops sleep and connections drop. Keep the machine awake and plugged in while builders work (`caffeinate -i -m -s` on a Mac). Heavy commands go through `python3 scripts/heavy.py <command>`, one at a time.
- **Talking to Ayaz.** Plain words, short, the outcome first, questions with a recommendation. Nothing merged or decided on Ayaz's behalf that these rules don't cover.
- **The repo is public.** Made up people and shops only. No secret, no `.env`, no real customer data in code, tests, docs or PRs.

Loading the environment for tests:

```sh
set -a; . ./.env; set +a; unset NODE_ENV
export PG_BIN=/opt/homebrew/opt/postgresql@16/bin   # Mac with Homebrew only
export E2E_PORT_OFFSET=20                            # a different one per builder
```

## Where things stand

Phase 1 is running again since 28 Dec 2026 (Ayaz's second device, a Windows laptop). Steps 1 and 2 are done, apart from 0022 PR 2 (#157), which is green and waits only for Ayaz's check against the real test store. Step 3 ran overnight on 29 Dec 2026: 0027 merged; 0025 PR 2 (#162) and 0028 (#164) are built, reviewed and fixed, and wait for Ayaz (see "Ayaz decides").

**Built and on main** (PRs up to 171): clients and stores (0015), manual orders (0016), catalog (0014), stock count and corrections (0017), order drawer and notes (0018), completing an order (0019), the orders queue with tabs, filters, search and saved views (0020), stock reservation (0021, slices 1 to 3), user management (0024), holds and cancels on the server (0023 PR 1), Shopify connect, products and matching, and orders outside our area (0022 PR 1), the hold and cancel screens (0023 PR 2), CSV import on the server (0025 PR 1), the By SKU view (0027). The last migration on main is 0018; 0019 is open in #164.

**Next, in this order.** Specs are in `docs/specs/`, all approved. At most one open migration at a time.

| Step | Builds (side by side) | Migration |
| --- | --- | --- |
| 1 | Done: 0021 slice 3 (#150), 0023 PR 1 (#151), 0022 PR 1 (#152) | 0017, merged |
| 2 | Done: 0023 PR 2 (#158), 0025 PR 1 (#156). 0022 PR 2 (#157) waits for the real store check | 0018, merged |
| 3 | Done: 0027 (#161). Waiting for Ayaz: 0028 (#164, Q1) and 0025 PR 2 (#162, defaults) | 0019 for 0028, open in #164 |
| 4 | 0026 PR 1 (the whole server side, AC-8 included), after the real store check, #164 and Q1 of the wave 7 plan | 0020 |
| 5 | 0026 PR 2 (the screens), then the end of Phase 1: document it, and show Alif the list in ADR 0006, "Owed" | none |

**Ayaz owes:**

- The Shopify app in the Dev Dashboard, with test products and orders: the steps are in ADR 0006, "What Ayaz sets up for Shopify". The test store exists. The build can start without the app; the check against the real store can't.
- A redeploy of staging (Render, `pns-staging-free`, Manual Deploy) and a walk through the new screens: the script is `docs/runbooks/phase-1-demo.md`. The worker now needs the data keys in its environment or it won't start.
- The first real Shopify connection on staging (no real shop has been called yet). Before the first production deploy, count orders whose `ship_to_country` is a US territory (`PR`, `GU`, `VI`, `AS`, `MP`); migration 0017 marks them outside our area.
- Later: a limit on how many notes one user may write per minute.

**Ayaz decides** (wave 6, `docs/reviews/2026-12-29-wave-6-plan.md`; each PR is green and ready):

- **#164 (0028), Q1:** may migration 0019 give `app.stock_reservation_differences` (needed) and `app.reservation_guard` (a guard, can be dropped) new bodies that skip removed lines? Its last commit, which makes the nightly check also report a reservation left on a removed line, is a separate choice: keep it or drop that commit. Also the defaults in spec 0028 AC-8 and the builder's choice that the stock warning shows only for clients whose stock we keep.
- **#162 (0025 PR 2):** the defaults H1, H2, H4, H5 and H6 in spec 0025, and the builder's choices in the PR body (a purge of a running import ends it `failed`, or `done` if every row was tried).
- **#169, wave 6 Q3:** a view saved from a By SKU card keeps "only this product" (built, green; changes spec 0027 AC-4 and spec 0020 AC-18 once you say yes).
- **0026 (wave 7, `docs/reviews/2026-12-29-wave-7-plan.md`):** Q1, three new SECURITY DEFINER functions for PR 1; Q2 to Q5 and the marked defaults in spec 0026. PR 1 starts when #164 and #157 are merged and Q1 is answered.
- After #164 merges, #157 must rebase and teach its new readers of `order_lines` the live line filter (`live-lines.test.ts` will say where).

**Azman owes:** a yes on ADR 0006 items 2 and 3 (issue 19).

## Decisions already made (don't reopen)
- Hosting while still developing: free staging on Render (spec 0007 amendment, approved 22 Dec 2026, merged as PR 98), updated by one click. After two weeks of beta: Render paid (web service, private API pserv, Render Postgres), about $20.30/month. Made up data on both. Worker in process in the API. Not Neon, not Cloudflare Containers.
- Backups: encrypted pg_dump to R2 before every production migration, plus Render PITR.
- Carrier: Calatonship, no Shippo. Shipped = label bought. Delivered from tracking webhooks plus a daily poll.
- All clients prepaid with wallets. One client, many stores, one SKU list and stock pool. Portal users can hold several clients.
- Order number: the store's own (#1001); manual and CSV get `PS-000001` per org.
- All customer PII encrypted; search by HMAC blind index, whole words only.
- RLS: admin and finance see all clients in the org; warehouse staff only their warehouse's clients. App login can't DELETE business rows (archive instead).
- Six fixed roles, one per user, deny by default, out of scope returns 404, finance sees PII masked, operators and supervisors see no money.
- Audit: business changes and security events, field names but no PII values, admin read via API, kept forever, append only. Failed jobs to a dead letter queue and Sentry.
- No domain yet: email is log only; later sends from `mail.<domain>`.
- Orders layout: Calm, five columns, details one click away in the drawer (owner, 22 Dec 2026).
- The answers for Phase 1 are in [ADR 0006](adr/0006-phase-1-owner-answers.md). Don't ask them again.

## Version pins and gotchas
- Cloud container: use Node 24 (`export PATH=/opt/node24/bin:$PATH`). If turbo says `Exec format error`, the pnpm 12 shim at `~/.local/share/pnpm/.tools/pnpm/12.30.1/bin/pnpm` is a placeholder: delete that link and put a script there that runs `node .../node_modules/pnpm/bin/pnpm.mjs "$@"`. Unset `NODE_ENV` before `pnpm e2e` or `next build`. Chromium for e2e: `PW_CHROMIUM_PATH=/opt/pw-browsers/chromium-1243/chrome-linux64/chrome`.
- ui.shadcn.com is not reachable from cloud sessions; take shadcn sources from `raw.githubusercontent.com/shadcn-ui/ui/main/apps/v4/registry/new-york-v4/ui/`.
- Node 24, pnpm 12, Turborepo 2, TypeScript 6.0.3, NestJS 11, Next 16, pg-boss 12, Drizzle 0.45, Zod 4, Vitest 5, Better Auth 1.7.x.
- pnpm 12 blocks packages under a day old; pick the previous version.
- Nest uses explicit `@Inject` everywhere.
- Cloud sessions have no Docker: `service postgresql start`, set `DATABASE_MIGRATOR_URL` and the three role passwords, or integration tests skip.
- Leftover e2e servers block `pnpm e2e`: stop the process ids in its state file. Never kill every `next-server` by name while builders run. `E2E_PORT_OFFSET` runs two at once.
- Without Docker on a Mac: Homebrew `postgresql@16` with the same user, password and database as `docker-compose.yml`. Its default `pg_hba.conf` accepts any password: set the `host` lines to `scram-sha-256`, or `roles.test.ts` fails. `PG_BIN=/opt/homebrew/opt/postgresql@16/bin` runs the backup tests.
- Next bakes `API_INTERNAL_URL` at build time. Empty env values count as unset. pg_dump major must match the server.
- `packages/db/migrations` is prettier-ignored; CI runs `db:check`.
- `pnpm run ci` is our check; `pnpm ci` is pnpm's install.
- Browser specs: only root `pnpm e2e` rebuilds the web app. `playwright test <file>` in `apps/web` reuses the last build, so build first with turbo and the same `API_INTERNAL_URL` port. Run whole files, because `-g` skips the sign in setup. Specs share one signed in session (`apps/web/e2e/session.ts`) because of the limit of 30 sign ins in 15 minutes.
- The stash is shared by all worktrees: never a bare `git stash`. Commit instead.
- Windows (Ayaz's laptop): run `python scripts/heavy.py`, not `python3`. Postgres 16 is the winget service `postgresql-x64-16`. Use `pnpm exec`, not `npx` (the space in the path breaks it). With `core.autocrlf=true` checkouts get CRLF and Prettier flags every file: builders check out with `core.autocrlf=input` for their shell. `git worktree remove` can fail with `Filename too long`.
- Red only on the Windows laptop, green in CI (don't change them): `orders-queue.perf.test.ts` AC-21 word search (about 2.6 s against 2 s); `order-drawer.spec.ts:855` axe staff (93 px sideways overflow after other specs); the two "nothing outside packages/db/src/stock" tests (`EISDIR`: their path filter knows only `/`); API e2e at default workers runs out of Postgres connections (use `--maxWorkers=3`).

## Open items (close or move to a Phase 1 issue)
- An import whose job is lost for good stays `importing`, and an order that keeps failing keeps an import "Importing" for about 85 minutes before `failed` (wave 6 Q2 and #162 review MIN-1). Follow-up: accept a new start when `started_at` is over 2 hours old.
- A view saved from a By SKU card's list drops "only this product" (wave 6 Q3). Follow-up: `onlySku` joins the saved view parameters.
- Words typed into Orders search in the first moments of a page load can be lost on a slow device (the panel becomes live after the shell). Follow-up: keep the field disabled until the page is live, as the sign in forms do.
- A supervisor's "Refresh products" can deadlock with a disconnect of the same store; Postgres ends one of them and the user retries. It predates #152.
- No cap on how many different CSV files one client may upload (the same file returns the same import; two uploads at a time).
- Deploy the API before the web app: the orders list of #158 reads new fields (`orderVersion`, `hold.by`).
- Blocked invites: decided and built (spec 0010; audit S-8). Still open there: an expired invite keeps its email until an admin revokes it; an admin who replaces another client's open invite is not told, and that writes no audit row.
- Idempotency-Key on `POST /invites`.
- `project()` trusts the caller's schema (feature 11, first money endpoint).
- API image about 600 MB.
- Better Auth 5xx logged but not sent to Sentry.
