# Handoff notes

Read this first in every new session, then `CLAUDE.md` (Autopilot loop), `AGENTS.md`, `docs/workflow.md`, `docs/scope/foundation.md`. Keep this file short and current: update it in place before a session ends and commit it with the work.

Last updated: 22 Dec 2026, end of Max account session 2 (Opus 5.5): feature 10 slices 1 and 2 merged, slice 3 built and committed. The owner moves building to Opus 5.6 in a fresh session from here.

## Models and memory
- Main session: Opus 5.6 builds, tests and fixes (owner, 22 Dec 2026; was Opus 5.5). Specs: `spec-writer` agent. Reviews: `reviewer` agent. Both pin Fable 5.2 in `.claude/agents/`; pass no `model` override. Never Sonnet or smaller. If Fable can't run, say so in the file and the report and fall back to a fresh Opus subagent given the same agent file.
- No project memory on this account. This file is the memory. One fresh session per feature.

## Owner standing rules
- Don't wait for the owner (21 Dec 2026). Run the whole Autopilot loop without stopping for a go-ahead: open the PR, answer Greptile, and merge as soon as Greptile scores 5/5 and CI is green. Only spec decisions that are the owner's alone, and outside actions only they can do (Render, two key sign off), wait for them.

## Where things stand (main after PR 88)
| # | Feature | State |
|---|---|---|
| 1 | Monorepo scaffold | Done |
| 2 | Lint, CI, Dependabot, CODEOWNERS | Done. Branch protection is off on purpose; don't add it. |
| 3 | Environments and deploy (PR 85, spec 0007) | Merged. Staging not created on Render yet (owner task, `docs/runbooks/deploy.md` section 1). `render.yaml` already sets `TRUST_PROXY=1`. |
| 4 | Data model (PR 76, spec 0002) | Merged. Two key review pending. |
| 5 | RLS (PR 77/78, spec 0003) | Merged. Two key review pending. |
| 6 | Sign in + 2FA (PR 80, 81, spec 0004) | Merged. Two key review pending. |
| 7 | Roles and permissions (PR 82, 83, spec 0005) | Merged. Two key review pending. |
| 8 | Audit, outbox relay, job queue (PR 84, spec 0006) | Merged. Two key review pending (not in Alif's brief yet). |
| 9 | Design system and app shell | Done. Spec 0008 Accepted (three build amendments, owner can overrule). Slices 1 (PR 90), 2 (PR 91) and 3 (`/me/context`, shell, pages moved; Fable review: 1 blocker, 2 majors, 9 minors resolved) merged. Two key review of `me.controller.ts` owed. |
| 10 | Walking skeleton on staging | Spec 0009 Accepted (owner, 22 Dec 2026). Slice 1 (auth login split, migration 0006) merged as PR 93. Slice 2 (clients API, migration 0007, isolation test) merged as PR 94. Slice 3 (screens, browser thread) built and committed on `claude/brave-tesla-kkynf2` (b608025): `pnpm run ci` green (web 348, api 164, db 83, domain 63) and `pnpm e2e` 62 of 62; not yet verified, reviewed or opened as a PR. Slice 4 needs staging. |

Two key review packet: `docs/reviews/2026-12-21-two-key-review-4-8.md` (open findings per feature and the three owner calls).

## Owner decisions pending
- Two key sign off of features 4 to 8 by Azman and Alif (table in the packet).

## Owner decisions made this session (21 Dec 2026)
- AAD: yes, bind encrypted customer details to their order row, built with orders core (#4) before real data.
- Better Auth tables on their own DB login: yes. ADR to write, built with feature 10.
- `pns_app` access to pg-boss tables: accepted for now (ids only); revisit if payloads carry more.
- Design references: invoice and sidebar images committed in `design-refs/` (sidebar is layout only; look stays section 15). No HTML prototypes for now: go with the spec-writer's picks and approve the look on the showcase page.
- Feature 9 round 1: ARCHITECTURE v3 nav list (Reports and Settings separate); nav per role as derived from spec 0005, no new permission; every allowed item shown from day one, unbuilt pages are placeholders naming their phase; tablet (768 px) and up fully designed, phones get a working shell; small labels `#6b6b6b` (amends section 15), `#8a8a8a` for icons, placeholders, large text; brand mark is the text "Pack&Ship" in Inter.

## Missing inputs
- None for feature 9: `design-refs/invoice-reference.webp` and `design-refs/sidebar-inspiration.png` are committed. The owner waived the HTML prototypes; approve the look on the showcase page.

## Decisions already made (don't reopen)
- Hosting: Render paid (web service, private API pserv, Render Postgres), about $20.30/month. Worker in process in the API. Not Neon, not Cloudflare Containers.
- Backups: encrypted pg_dump to R2 before every production migration, plus Render PITR.
- Carrier: Calatonship, no Shippo. Shipped = label bought. Delivered from tracking webhooks plus a daily poll.
- All clients prepaid with wallets. One client, many stores, one SKU list and stock pool. Portal users can hold several clients.
- Order number: the store's own (#1001); manual and CSV get `PS-000001` per org.
- All customer PII encrypted; search by HMAC blind index, whole words only.
- RLS: admin and finance see all clients in the org; warehouse staff only their warehouse's clients. App login can't DELETE business rows (archive instead).
- Six fixed roles, one per user, deny by default, out of scope returns 404, finance sees PII masked, operators and supervisors see no money.
- Audit: business changes and security events, field names but no PII values, admin read via API, kept forever, append only. Failed jobs to a dead letter queue and Sentry.
- No domain yet: email is log only; later sends from `mail.<domain>`.
- Credit PRs to Alif. Merge on Greptile 5/5 plus green CI.

## Version pins and gotchas
- Cloud container: use Node 24 (`export PATH=/opt/node24/bin:$PATH`). If turbo says `Exec format error`, the pnpm 12 shim at `~/.local/share/pnpm/.tools/pnpm/12.30.1/bin/pnpm` is a placeholder: replace it with a script that runs `node .../node_modules/pnpm/bin/pnpm.mjs "$@"`. Unset `NODE_ENV` before `pnpm e2e` or `next build`. Chromium for e2e: `PW_CHROMIUM_PATH=/opt/pw-browsers/chromium-1243/chrome-linux64/chrome`.
- ui.shadcn.com is not reachable from cloud sessions; take shadcn sources from `raw.githubusercontent.com/shadcn-ui/ui/main/apps/v4/registry/new-york-v4/ui/`.
- Node 24, pnpm 12, Turborepo 2, TypeScript 6.0.3, NestJS 11, Next 16, pg-boss 12, Drizzle 0.45, Zod 4, Vitest 5, Better Auth 1.7.x.
- pnpm 12 blocks packages under a day old; pick the previous version.
- Nest uses explicit `@Inject` everywhere.
- Cloud sessions have no Docker: `service postgresql start`, set `DATABASE_URL`, or integration tests skip.
- Kill leftover `next-server` and `node dist/main.js` before `pnpm e2e`.
- Next bakes `API_INTERNAL_URL` at build time. Empty env values count as unset. pg_dump major must match the server.
- `packages/db/migrations` is prettier-ignored; CI runs `db:check`.
- `pnpm run ci` is our check; `pnpm ci` is pnpm's install.

## Open items (close or move to a Phase 1 issue)
- Idempotency-Key on `POST /invites`.
- `/change-password` allowed before 2FA is set up.
- `project()` trusts the caller's schema (feature 11, first money endpoint).
- No test forces an audit write to fail.
- API image about 600 MB.
- Better Auth 5xx logged but not sent to Sentry.
- Unknown routes return the framework's default error shape.

## Next step
- **Resume here (new session):** fetch `claude/brave-tesla-kkynf2` (it holds slice 3, commit b608025, on top of main) and work on top of it. Then run the rest of the Autopilot loop for slice 3 of spec 0009 (build plan steps 14 to 17, AC-8, AC-9, AC-10, AC-11 web part, AC-13):
  1. `/check verify`: write `docs/reviews/<date>-feature-10-slice-3-verify.md` with an evidence ledger per AC (drive the app with `E2E_KEEP=1 pnpm e2e`, screenshots, live SQL), following the slice 2 ledger's form.
  2. `/check review` by the `reviewer` agent (Fable): findings in `docs/reviews/<date>-feature-10-slice-3.md`; fix every blocker and major, fix or record each minor, add a Resolution table.
  3. Document and sync: tick slice 3 in `docs/scope/foundation.md` row 10 with the ledger and review links; AGENTS.md if a new rule appeared; this file.
  4. Open the PR, subscribe, answer Greptile; merge when Greptile scores 5/5 and CI is green; reset the branch to main.
  - Builder's judgement calls to check in review: the manual store's channel label is hidden when it equals the name; the code field stays the person's own once typed; the invite prefill applies only when the client is in the caller's invite options and the role is a client role; the web has no jsdom, so component tests use `renderToStaticMarkup` and the hooks and invite form are covered by Playwright.
- Then feature 10 slice 4 (runbook `docs/runbooks/isolation-check.md`, AC-19) needs staging on Render.
- Owner: sign off features 4 to 8 in the two key packet, and the two key review of feature 10 (auth, db, migrations); create staging on Render (`docs/runbooks/deploy.md` section 1). Before slice 1 deploys: `DATABASE_AUTH_PASSWORD` must exist in `pns-staging-api-secrets`; before slice 2 deploys: run the check in "Before migration 0007" (deploy runbook).
- Owner: approve the look on `/design-system`; overrule or keep spec 0008's build amendments A1 to A3; the two factor issuer still reads "Pack and Ship" (renaming it changes what authenticator apps show).
- e2e: the API's public rate limit is raised by the test-only `PUBLIC_RATE_LIMIT_MAX` in `global-setup.ts`; shell tests wait for `[data-shell-ready]` before clicking.
- e2e: app specs share one signed in session (`apps/web/e2e/session.ts`); signing in per test passes the real limit of 30 sign ins in 15 minutes. Only root `pnpm e2e` rebuilds the web app; `npx playwright test` reuses the last build. Load the env with `set -a; . ./.env; set +a; unset NODE_ENV` (copy `.env.example` to `.env` in a fresh container and fill the local values; `.env` is never committed).
