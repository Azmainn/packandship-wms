# Handoff notes

Read this first in every new session, then `CLAUDE.md` (Autopilot loop), `AGENTS.md`, `docs/workflow.md`, `docs/scope/foundation.md`. Keep this file short and current: update it in place before a session ends and commit it with the work.

Last updated: 22 Dec 2026 (Opus 5.6): free staging merged (PR 98), ready for the owner to create on Render with `docs/runbooks/staging-free.md`. Phase 0 close out running: web fixes and clean up, then the security fixes (app, migration 0008, deploys). The overview page and quiz are `docs/learn/phase-0.html`.

## Models and memory
- Main session: Opus 5.6 builds, tests and fixes (owner, 22 Dec 2026; was Opus 5.5). Specs: `spec-writer` agent. Reviews: `reviewer` agent. Both pin Fable 5.2 in `.claude/agents/`; pass no `model` override. Never Sonnet or smaller. If Fable can't run, say so in the file and the report and fall back to a fresh Opus subagent given the same agent file.
- No project memory on this account. This file is the memory. One fresh session per feature.

## Owner standing rules
- **Phase 1 is not ours to start** (owner, 22 Dec 2026): a teammate builds it, and only after the developers have studied Phase 0 with the guide in `docs/learn/` and tested themselves. In this session: no Phase 1 code and no Phase 1 specs. The guide and exam come first, with the last Phase 0 fixes.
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
| 10 | Walking skeleton on staging | Spec 0009 Accepted (owner, 22 Dec 2026). Slice 1 (auth login split, migration 0006) merged as PR 93. Slice 2 (clients API, migration 0007, isolation test) merged as PR 94. Slice 3 (screens, browser thread) merged as PR 95. Slice 4: runbook written, the walk needs staging. |

Two key review packet: `docs/reviews/2026-12-21-two-key-review-4-8.md` (open findings per feature and the three owner calls).

## Owner decisions pending
- Two key sign off of features 4 to 8 by Azman and Alif (table in the packet).

## Owner decisions made this session (21 Dec 2026)
- AAD: yes, bind encrypted customer details to their order row, built with orders core (#4) before real data.
- Better Auth tables on their own DB login: yes. ADR to write, built with feature 10.
- `pns_app` access to pg-boss tables: accepted for now (ids only); revisit if payloads carry more.
- Design references: invoice and sidebar images committed in `design-refs/` (sidebar is layout only; look stays section 15). No HTML prototypes for now: go with the spec-writer's picks and approve the look on the showcase page. Changed 22 Dec 2026: the owner wants a clickable prototype of the whole product, made to Emil Kowalski's design engineering skills (github.com/emilkowalski/skills); its approved screens guide the Phase 1 UI specs. Prototype: https://claude.ai/artifact/1t9sj49AJHur1DoEeGvEJ3 (private to the owner). **Orders layout: Calm** (owner, 22 Dec 2026): five columns, details one click away in the drawer. Not chosen: Side by side, Sheet.
- Feature 9 round 1: ARCHITECTURE v3 nav list (Reports and Settings separate); nav per role as derived from spec 0005, no new permission; every allowed item shown from day one, unbuilt pages are placeholders naming their phase; tablet (768 px) and up fully designed, phones get a working shell; small labels `#6b6b6b` (amends section 15), `#8a8a8a` for icons, placeholders, large text; brand mark is the text "Pack&Ship" in Inter.

## Missing inputs
- None for feature 9: `design-refs/invoice-reference.webp` and `design-refs/sidebar-inspiration.png` are committed. The owner waived the HTML prototypes; approve the look on the showcase page.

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
- Credit PRs to Alif. Merge on Greptile 5/5 plus green CI.

## Version pins and gotchas
- Cloud container: use Node 24 (`export PATH=/opt/node24/bin:$PATH`). If turbo says `Exec format error`, the pnpm 12 shim at `~/.local/share/pnpm/.tools/pnpm/12.30.1/bin/pnpm` is a placeholder: delete that link and put a script there that runs `node .../node_modules/pnpm/bin/pnpm.mjs "$@"`. Unset `NODE_ENV` before `pnpm e2e` or `next build`. Chromium for e2e: `PW_CHROMIUM_PATH=/opt/pw-browsers/chromium-1243/chrome-linux64/chrome`.
- ui.shadcn.com is not reachable from cloud sessions; take shadcn sources from `raw.githubusercontent.com/shadcn-ui/ui/main/apps/v4/registry/new-york-v4/ui/`.
- Node 24, pnpm 12, Turborepo 2, TypeScript 6.0.3, NestJS 11, Next 16, pg-boss 12, Drizzle 0.45, Zod 4, Vitest 5, Better Auth 1.7.x.
- pnpm 12 blocks packages under a day old; pick the previous version.
- Nest uses explicit `@Inject` everywhere.
- Cloud sessions have no Docker: `service postgresql start`, set `DATABASE_MIGRATOR_URL` and the three role passwords, or integration tests skip.
- Kill leftover `next-server` and `node dist/main.js` before `pnpm e2e`.
- Next bakes `API_INTERNAL_URL` at build time. Empty env values count as unset. pg_dump major must match the server.
- `packages/db/migrations` is prettier-ignored; CI runs `db:check`.
- `pnpm run ci` is our check; `pnpm ci` is pnpm's install.

## Open items (close or move to a Phase 1 issue)
- Owner to decide (also audit S-8: a client admin can hold up to 50 addresses of another client this way): inviting someone who has an open invite at another client answers "sent" and sends nothing, so as not to reveal the other client; if that invite expired unused, only an admin can free the email.
- Idempotency-Key on `POST /invites`.
- `project()` trusts the caller's schema (feature 11, first money endpoint).
- No test forces an audit write to fail.
- API image about 600 MB.
- Better Auth 5xx logged but not sent to Sentry.
- Unknown routes return the framework's default error shape.
- `@pns/domain` now loads in the browser (the client code rule) and exports everything from one entry. Give it a browser entry before pricing code lands (Phase 2).
- The "Client created" toast covers the drawer's "Invite user" button for a few seconds.

## Next step
- **Resume here (new session):** feature 10 slice 4. The runbook `docs/runbooks/isolation-check.md` is written; a person walks it once staging exists on Render, then the result is recorded (AC-19).
- **After Phase 0 passes its exit check, before Phase 1 (owner, 22 Dec 2026):** the "Phase 0 close out" in `docs/scope/foundation.md`: audit all the code, fix the findings, then an easy study guide and an exam for the developers.
- Owner: sign off features 4 to 8 in the two key packet, and the two key review of feature 10 (auth, db, migrations); create staging on Render (`docs/runbooks/deploy.md` section 1). A staging created from today's `main` needs no extra check before its first deploy; the two checks in the deploy runbook are only for a staging that already ran before feature 10.
- Owner: overrule or keep spec 0009's build amendments A1 to A3 (22 Dec 2026).
- Owner: approve the look on `/design-system`; overrule or keep spec 0008's build amendments A1 to A3; the two factor issuer still reads "Pack and Ship" (renaming it changes what authenticator apps show).
- e2e: the API's public rate limit is raised by the test-only `PUBLIC_RATE_LIMIT_MAX` in `global-setup.ts`; shell tests wait for `[data-shell-ready]` before clicking.
- e2e: app specs share one signed in session (`apps/web/e2e/session.ts`); signing in per test passes the real limit of 30 sign ins in 15 minutes. Only root `pnpm e2e` rebuilds the web app; `npx playwright test` reuses the last build. Load the env with `set -a; . ./.env; set +a; unset NODE_ENV` (copy `.env.example` to `.env` in a fresh container and fill the local values; `.env` is never committed).
