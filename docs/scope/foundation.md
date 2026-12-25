# Phase 0: Foundation

Decisions made, sandbox accounts open, and a deployed hello world that already has auth, tenant isolation and an audit log. The stack itself is already chosen in `ARCHITECTURE.md` section 3; the stack spec confirms it and fills the open choices.

**Exit check:** sandbox accounts and decisions approved; Ayaz runs the isolation test on staging. Owner decisions that block this exit are listed in `docs/phases.md`. After it passes, the [close out](#phase-0-close-out--planned-owner-22-dec-2026) below comes before Phase 1. · not yet passed

Back to [index](index.md).

### 1. Stack & architecture · done · Ayaz
Confirm the stack from `ARCHITECTURE.md` section 3 in a spec, settle the open items it leaves (queue choice, hosting and object storage, auth library ADR), then scaffold the monorepo (`apps/api`, `apps/web`, `apps/worker`, `packages/*`) so every later slice builds on real structure.
**Done when:** the stack decision is recorded, the empty monorepo boots locally (API, web, worker), builds in strict TypeScript, and `pnpm run ci` exists even if it only typechecks.
spec [0001](../specs/0001-stack-architecture/index.md) · ADR 0003 · code in `apps/`, `packages/`
- [x] Decide the stack (spec): `/architect stack & architecture`
- [x] Scaffold from the decision: `/develop stack & architecture` (Argon2id spike passed; its checks now live in `apps/api/src/auth/auth-rules.e2e.test.ts`)
- [x] Verify it: `/check verify stack & architecture` (21 Dec 2026, [ledger](../reviews/2026-12-21-verify-features-1-4-5-6.md))
- [x] Test it: `/test stack & architecture` (worker login check, env guards added 21 Dec 2026)
- [x] Review it (fresh model): `/check review stack & architecture` (Approve with nits, [findings](../reviews/2026-12-21-feature-1-2-scaffold.md))
- [x] Document it: `/document stack & architecture` (README, AGENTS.md, PRs 64 and 65)

### 2. Coding standards & tooling · planned · Ayaz
Capture conventions from the real scaffold into root `AGENTS.md`, then install lint, format, pre commit hooks, CI (typecheck, lint, unit, integration, audit, secret scan, migration check), Dependabot and CODEOWNERS for the two key paths.
**Done when:** root `AGENTS.md` reflects the real stack and rules, CI runs on every PR and blocks merge on failure, and branch protection requires code owner review on auth, tenancy, billing, pricing, stock ledger and migration paths.
- [x] Capture conventions + tooling choices: `/audit` (root `AGENTS.md`, lint, format, hooks, CI, Dependabot, CODEOWNERS)
- [ ] Turn on branch protection for `main` (owner: required checks, code-owner review, 2 approvals)

### 3. Environments & deploy pipeline · in-progress · Ayaz
Dev, staging and production, each with its own database, secrets and private label bucket; automated forward only migrations that run before the new version starts; structured logs, error tracking, encrypted backups.
**Done when:** a merge to `main` deploys a hello world to staging, migrations run through a privileged role separate from the app role, and production cannot migrate without a fresh backup.
spec [0007](../specs/0007-environments-deploy-pipeline/index.md) · `render.yaml`, `apps/*/Dockerfile`, `apps/api/src/deploy`, `apps/api/src/observability`, runbooks in `docs/runbooks/`
- [x] Design it (spec): `/architect environments & deploy pipeline` (owner answers recorded 21 Dec 2026)
- [x] Build it: `/develop environments & deploy pipeline`
- [x] Verify it: `/check verify environments & deploy pipeline` ([ledger](../reviews/2026-12-21-feature-3-verify.md); image builds proven in CI)
- [x] Test it: `/test environments & deploy pipeline`
- [x] Review it (fresh model): `/check review environments & deploy pipeline` ([findings](../reviews/2026-12-21-feature-3-deploy.md), 2 blockers and 1 major fixed)
- [x] Document it: `/document pr` (PR 85, runbooks)
- [x] Free staging first (owner, 22 Dec 2026), built in PR 98: [amendment](../specs/0007-environments-deploy-pipeline/0007-free-staging.md), AC-13 to AC-24
- [x] Owner: create free staging on Render (`docs/runbooks/staging-free.md` section 1)
- [ ] Owner, after two weeks of beta: move to the $20 setup (same runbook, section 6); only then does a merge deploy by itself

### 4. Data model v0 · in-progress · two key
Core entities and conventions every module builds on: organizations, warehouses (default "Pack and Ship"), clients, users and scopes, stores, SKUs, orders and lines, plus the money, stock and time conventions (integer cents, ounces and inches, basis points, UUIDs, `timestamptz`).
**Done when:** the v0 schema and its first migration exist, every tenant table carries `org_id` (and `client_id` where client owned), and later slices (reservations, labels, wallet) can be added without a breaking migration.
spec [0002](../specs/0002-data-model-v0/index.md) · code in `packages/db` (schema, `migrations/0000_data_model_v0.sql`, seed, data protection), settings in `packages/shared`
- [x] Design it (spec): `/architect data model v0` (owner answers recorded 20 Dec 2026)
- [x] Build it: `/develop data model v0` (AC-1 to AC-12 covered by `packages/db` tests)
- [x] Verify it: `/check verify data model v0` (21 Dec 2026, [ledger](../reviews/2026-12-21-verify-features-1-4-5-6.md))
- [x] Review it (fresh model): `/check review data model v0` (Approve with nits, [findings](../reviews/2026-12-21-feature-4-data-model.md))
- [ ] Two key review: Ayaz

### 5. Tenancy & row level security · in-progress · Ayaz · two key
Postgres RLS on every tenant table; the app connects as a non owner role and sets org, client and warehouse scope with `SET LOCAL` per transaction; tenant IDs are never trusted from the UI.
**Done when:** an integration test proves client A cannot read or write client B's rows through the app role, even with a forged ID, and a missing scope denies by default.
spec [0003](../specs/0003-tenancy-row-level-security/index.md) · code in `packages/db` (`migrations/0001_row_level_security.sql`, `withScope`, `resolveScope`, `db:roles`), queue setup in `apps/worker`, boot check in `apps/api`
- [x] Design it (spec): `/architect tenancy & row level security` (owner answers recorded 20 Dec 2026)
- [x] Build it: `/develop tenancy & row level security` (AC-1 to AC-11 covered by `packages/db`, worker and API tests)
- [x] Verify it: `/check verify tenancy & row level security` (21 Dec 2026, [ledger](../reviews/2026-12-21-verify-features-1-4-5-6.md))
- [x] Review it (fresh model): `/check review tenancy & row level security` (Approve with nits, [findings](../reviews/2026-12-21-feature-5-rls.md))
- [ ] Two key review: Ayaz

### 6. Authentication & MFA · in-progress · two key
Server side sessions, Argon2id hashing, TOTP MFA required for privileged roles, login rate limiting, secure cookies and CSRF protection, with no hand rolled password code.
**Done when:** a user can sign in and out, privileged roles cannot reach the app without MFA, and repeated failed logins are throttled.
spec [0004](../specs/0004-authentication-mfa/index.md) · code in `apps/api/src/auth` and `apps/api/src/invites` (Better Auth, session and CSRF guards, invites, lockout), `packages/db` (`migrations/0002_authentication.sql`), `packages/integrations/email`, `apps/worker` (`auth.cleanup`), `apps/web` (sign in pages, `e2e/`)
- [x] Design it (spec): `/architect authentication & MFA` (owner answers recorded 20 Dec 2026; PR 79)
- [x] Build it: `/develop authentication & MFA` (AC-1 to AC-15 covered by API, db and worker tests, plus Playwright `pnpm e2e`)
- [x] Verify it: `/check verify authentication & MFA` (21 Dec 2026, [ledger](../reviews/2026-12-21-verify-features-1-4-5-6.md))
- [x] Test it: `/test authentication & MFA` (lockout clear, rate limits, paging, breach check order, reset mail cap added 21 Dec 2026)
- [x] Review it (fresh model): `/check review authentication & MFA` (2 majors fixed, [findings](../reviews/2026-12-21-feature-6-auth.md))
- [ ] Two key review: Ayaz
- [x] Document it: `/document pr` (PR 80 body, README)
- [x] Admin notice for a blocked invite (owner, 22 Dec 2026: "Build with speed fix"): spec [0010](../specs/0010-blocked-invite-admin-notice/index.md), AC-1 to AC-9; code in `apps/api/src/invites/`, `packages/shared/src/audit.ts`, `packages/shared/src/users.ts`, `apps/web/app/(app)/users/invites/`; [verify note](../reviews/2026-12-22-blocked-invite-notice-verify.md), [review](../reviews/2026-12-22-blocked-invite-notice.md); its two key review goes with this feature's

### 7. Roles & authorization policy · in-progress · two key
The six roles (`admin`, `finance`, `supervisor`, `operator`, `client_admin`, `client_viewer`), warehouse and client scopes, and one central deny by default policy checked on the server, including the visibility rules for carrier cost, markup and margin.
**Done when:** every endpoint goes through the policy, an unlisted action is denied, and a test shows warehouse roles never receive cost, markup or margin fields.
spec [0005](../specs/0005-roles-authorization-policy/index.md) · code in `packages/domain/src/policy`, `apps/api/src/auth` (policy guard), `packages/db` (`0004_policy_hardening`), `apps/web`
- [x] Design it (spec): `/architect roles & authorization policy` (owner answers recorded 21 Dec 2026)
- [x] Build it: `/develop roles & authorization policy`
  - [x] Policy module and table snapshot (AC-1, AC-5, AC-6, AC-12)
  - [x] Guard, `@Can`, boot check, `/me` permissions (AC-2, AC-3, AC-8, AC-11)
  - [x] Users and invites on the policy (AC-4, AC-7)
  - [x] RLS and grant hardening migration (AC-9, AC-10)
  - [x] Web hides what the role can't use (AC-8)
- [x] Verify it: `/check verify roles & authorization policy` ([ledger](../reviews/2026-12-21-feature-7-verify.md))
- [x] Test it: `/test roles & authorization policy`
- [x] Review it (fresh model): `/check review roles & authorization policy` ([review](../reviews/2026-12-21-feature-7-roles.md))
- [ ] Two key review: Ayaz

### 8. Audit log, outbox & job queue · in-progress · Ayaz · two key
An append only audit log (no update or delete grant for the app role), a Postgres outbox committed in the same transaction as state, and a background queue with retries, a dead letter queue and progress, with a relay from outbox to queue.
**Done when:** a business change writes its audit row and outbox event in one transaction, the relay delivers it at least once, consumers deduplicate, and a failing job lands in the dead letter queue.
spec [0006](../specs/0006-audit-log-outbox-queue/index.md) · code in `packages/db` (`0005_audit_log`, audit and outbox helpers), `packages/shared` (registries), `apps/worker` (relay, dead letters), `apps/api` (audit endpoint, audited changes)
- [x] Design it (spec): `/architect audit log, outbox & job queue` (owner answers recorded 21 Dec 2026)
- [x] Build it: `/develop audit log, outbox & job queue`
  - [x] Audit table, registries, audit and event helpers (AC-1, AC-2, AC-3, AC-7, AC-9)
  - [x] Relay, dead letters, end to end (AC-8, AC-10, AC-11)
  - [x] Existing changes and security events audited (AC-4, AC-5)
  - [x] Audit read endpoint (AC-6)
- [x] Verify it: `/check verify audit log, outbox & job queue`
- [x] Test it: `/test audit log, outbox & job queue`
- [x] Review it (fresh Opus): `/check review audit log, outbox & job queue`
- [ ] Two key review: Ayaz

### 9. Design system & app shell · done · Alif
`design.md` and the base components from `ARCHITECTURE.md` section 15 ("New light" theme since spec 0011, one accent `#1F5EFF`, Inter, pill buttons and tags, Phosphor Light icons, Sonner toasts, dark mode option), plus the reusable table, detail drawer, filters, status chips, bottom bulk bar and the stable left nav that hides what a role cannot use.
**Done when:** `design.md` covers type, colour, spacing and components; the shell renders the nav per role; components handle focus, keyboard and 44 px scan targets; empty and error states exist for table and drawer.
spec [0008](../specs/0008-design-system-app-shell/index.md) · references in `design-refs/`
- [x] Design it (spec): `/architect design system & app shell` (owner answers and approval 21 Dec 2026; Fable 5.2 spec writer, fresh Opus cross check)
- [x] Build it: `/develop design system & app shell`
  - [x] Slice 1: tokens, theme, `design.md`, sign in page restyled (AC-1 to AC-6, AC-20, AC-21); code in `apps/web/app/globals.css`, `apps/web/components/`, `design.md`
  - [x] Slice 2: component set and full `/design-system` showcase (AC-6 to AC-12, AC-20, AC-24, AC-25); code in `apps/web/components/ui/`, `apps/web/components/app/`, `apps/web/lib/`; [verify ledger](../reviews/2026-12-21-feature-9-slice-2-verify.md) PASS, [Fable review](../reviews/2026-12-21-feature-9-slice-2.md) 2 majors and 11 minors resolved
  - [x] Slice 3: `/me/context`, role aware shell, placeholders, existing pages moved (AC-12 to AC-19, AC-21 to AC-23); code in `apps/api/src/auth/me.controller.ts`, `packages/shared/src/me-context.ts`, `apps/web/components/shell/`, `apps/web/lib/nav.ts`, `apps/web/app/(app)/`; [verify ledger](../reviews/2026-12-21-feature-9-slice-3-verify.md) PASS, [Fable review](../reviews/2026-12-21-feature-9-slice-3.md) 1 blocker, 2 majors and 9 minors resolved
- [x] Verify it: `/check verify design system & app shell` (one ledger per slice; together they cover AC-1 to AC-25)
- [x] Test it: `/test design system & app shell` (web 317 unit tests, 55 browser tests)
- [x] Review it (Fable reviewer): `/check review design system & app shell` (one Fable review per slice)
- [x] Document it: `/document design system & app shell` (`design.md`, PR bodies; the section 15 amendments folded into `ARCHITECTURE.md`)

### 10. Tenant isolation thread (walking skeleton) · in-progress
The first real thread through every layer, on staging: an admin signs in with MFA, creates a client, invites a client user; that user signs in and sees only their own client. Every step writes an audit row.
**Done when:** the flow works on staging end to end (DB, API, UI), the cross client read is denied in both the API and the UI, and the isolation test runs in CI.
spec [0009](../specs/0009-tenant-isolation-thread/index.md) (Accepted by the owner, 22 Dec 2026) · [ADR 0005](../adr/0005-better-auth-own-db-login.md)
- [x] Design it (spec): `/architect tenant isolation thread` (owner approved spec 0009, 22 Dec 2026)
- [x] Build it: `/develop tenant isolation thread`
  - [x] Slice 1: auth login split, ADR 0005 (AC-14 to AC-18); code in `packages/db/migrations/0006_auth_login.sql`, `packages/db/src/database.ts`, `apps/api/src/invites/invite.service.ts`; [verify ledger](../reviews/2026-12-22-feature-10-slice-1-verify.md) PASS, [Fable review](../reviews/2026-12-22-feature-10-slice-1.md) approve with nits, 7 minors resolved
  - [x] Slice 2: clients API and API isolation test (AC-1 to AC-7, AC-11, AC-12); [verify ledger](../reviews/2026-12-22-feature-10-slice-2-verify.md) PASS, [Fable review](../reviews/2026-12-22-feature-10-slice-2.md) changes requested, the major and 5 minors resolved
  - [x] Slice 3: client screens and the browser thread (AC-8 to AC-11, AC-13); code in `apps/web/app/(app)/stores/`, `apps/web/components/app/client-drawer.tsx`, `apps/web/lib/clients.ts`, `apps/web/e2e/isolation-thread.spec.ts`; [verify ledger](../reviews/2026-12-22-feature-10-slice-3-verify.md) PASS, [Fable review](../reviews/2026-12-22-feature-10-slice-3.md) approve with nits, 4 minors resolved
  - [x] Slice 4: isolation check on staging (AC-19)
    - [x] Runbook written: [isolation-check.md](../runbooks/isolation-check.md) (steps 1 to 16 tried on the local built app, 22 Dec 2026)
    - [x] A person walks it on staging and records the result: steps 1 to 16 pass, step 17 failed ([run 1](../reviews/2026-12-23-feature-10-verify.md), 23 Dec 2026)
    - [x] Fix step 17: count each visitor's own address, [spec 0012](../specs/0012-visitor-address-rate-limits.md); [verify ledger](../reviews/2026-12-23-visitor-address-verify.md), [Fable review](../reviews/2026-12-23-visitor-address.md) approve with nits, all resolved
    - [x] Repeat step 17 on staging after the deploy (spec 0012, AC-9): all four parts pass ([run 2](../reviews/2026-12-23-feature-10-verify.md), Ayaz, 25 Dec 2026)

### New light look · done (owner, 23 Dec 2026)
The app moves to the "New light" look the owner picked: one white framed panel on a light ground, a quiet grey sidebar, smaller controls, thin lines, blue only, and a main button with a slightly physical feel. No change in behaviour.
**Done when:** the three slices are merged, the written look rules match the build, and the owner has approved the screenshots of the real screens.
spec [0011](../specs/0011-new-light-look/index.md) · pictures in `design-refs/new-light/`
- [x] Design it (spec): `/architect new light look` (owner approved spec 0011 with its rule changes, 23 Dec 2026)
- [x] Build it: `/develop new light look`
  - [x] Slice 1: tokens, the frame and sidebar, sign in and Overview (AC-1 to AC-4, AC-6, AC-13); [verify ledger](../reviews/2026-12-23-new-light-slice-1-verify.md) PASS, [Fable review](../reviews/2026-12-23-new-light-slice-1.md): the major and the minors resolved, one left to the owner (dark menu row)
  - [x] Slice 2: the shared parts, the main button and the showcase (AC-5, AC-7 to AC-12, AC-17, AC-21); [verify ledger](../reviews/2026-12-23-new-light-slice-2-verify.md) PASS, [Fable review](../reviews/2026-12-23-new-light-slice-2.md): all resolved
  - [x] Slice 3: the documents and the screenshots (AC-16, AC-18 to AC-20; the pages went in with slice 2); [verify ledger](../reviews/2026-12-23-new-light-slice-3-verify.md) PASS, [Fable review](../reviews/2026-12-23-new-light-slice-3.md): all resolved or recorded
- [x] Verify it: `/check verify new light look`
- [x] Test it: `/test new light look`
- [x] Review it (Fable reviewer): `/check review new light look` (one Fable review per slice)
- [x] Document it: `/document new light look` (`design.md` and the rule lines R1 to R8)
- [x] The owner approves the look from the pictures (AC-20; 23 Dec 2026)

### Phase 0 close out · in-progress (owner, 22 Dec 2026)
Runs once the exit check above has passed, and finishes before Phase 1 starts. The parts go in this order, so the guide describes the cleaned up code.
**Done when:** every audit finding is fixed or recorded with a reason, no unused code is left without a reason, and the guide and exam are ready for the developers.
- [x] **Audit all Phase 0 code**, not only a diff: dead code, unused exports, dependencies and settings, duplicates, needless complexity, weak tests, stale docs, and the rules in `CLAUDE.md`. The `reviewer` agent (Fable 5.2) finds; a fresh Opus 5.6 agent repeats the pass without seeing its findings. Merged list in `docs/reviews/<date>-phase-0-audit.md`
- [x] **Fix the findings** in small PRs (main session, Opus 5.6) with no change in behaviour unless a finding is a bug; the full Autopilot loop applies, and two key areas keep their two key review. Merged 22 Dec 2026 (pull requests 97 to 103); each finding and its status is in the [work list](../reviews/2026-12-22-phase-0-audit.md)
- [x] **Study guide** in `docs/learn/`: one visual page, an overview and not a walk through the code (owner, 22 Dec 2026). What each part is, what happens, why it is there, why not something else, which API calls exist, what linting and CI are for
- [x] **Exam**: a short quiz on the same page with the reason after each answer. The developers test themselves with it before Phase 1 starts (owner, 22 Dec 2026)
