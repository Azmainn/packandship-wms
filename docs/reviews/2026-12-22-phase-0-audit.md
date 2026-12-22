# Phase 0 code audit

The owner asked on 22 Dec 2026 for a full audit of the Phase 0 code before Phase 1
builds on it: make it better, leave no dead code. Tree audited: `c46f6c4` (main).

Four separate reviewers read the code in fresh contexts, none of them its author and none
seeing the others' findings: Fable 5.2 and Opus 5.6, each on the backend and on the web app.
Their full reports, with file, line, evidence and fix for every finding:

- [Fable, backend](2026-12-22-phase-0-audit/fable-backend.md) (FB)
- [Opus, backend](2026-12-22-phase-0-audit/opus-backend.md) (OB)
- [Fable, web](2026-12-22-phase-0-audit/fable-web.md) (FW)
- [Opus, web](2026-12-22-phase-0-audit/opus-web.md) (OW)

**Result:** no blockers. No reviewer found a broken tenancy, ledger or migration rule. Ten
majors, eight of them small fixes. Most of the rest is cleanup that is cheap now.

This file is the one work list. Each change to it goes in the pull request that does the work.

- **Status:** `fixed` (in this branch, with a test where one is possible), `done` (PR 3 and later), `next` (planned
  in the PR named by its section), `keep` (decided against, reason given),
  `left` (not done, reason and new place given).

## PR 1: crashes, wrong answers, checks that could not fail (backend)

| Finding | What was wrong | Status |
|---|---|---|
| FB-1 major | A malformed `X-Forwarded-Proto` header on `/api/auth/*` ended the API process, no sign in needed. Now answered 400 | fixed, tested |
| OB-1 major | A database connection lost while in use ended the process | fixed, tested |
| FB-2 major | Inviting an email pending at another client answered 500, which also told the inviter something | fixed, tested |
| OB-2 major | A migration merged out of time order is silently skipped on a live database | fixed, tested |
| OB-3 major | The CI check that passwords stay out of the API log could not fail | fixed |
| OB-4 major | The policy table, audit, deploy code, worker, scripts and `render.yaml` were not two-key paths | fixed |
| OB-5 | A two factor reset on a user who had not accepted yet lost their clients and warehouses | fixed, tested |
| OB-7, FB-4 | A backup stopped at its deadline crashed before its clean up, with an unclear message | fixed, tested |
| FB-5 | The running API kept the backup bucket credentials | fixed, tested |
| OB-9, FB-6 | The worker used `pg` in production but listed it as a dev dependency | fixed |
| OB-19 | A URL with a password in it passed the `render.yaml` secret check | fixed |

## PR 2: web bugs

| Finding | What is wrong | Status |
|---|---|---|
| OW-1 major | Table cells are rebuilt on every parent render, losing focus and open dialogs | fixed, tested |
| OW-2 major | A session that ends while a page is open shows a Retry that can't work | fixed, tested |
| OW-5, FW-3 | The web image has no `public/` folder | fixed, tested |
| OW-6 | Old backup codes can be shown as current | fixed, tested |
| OW-7 | Any failure on the invite page says the link is dead | fixed, tested |
| OW-8, FW-6 | Tab panels hide their focus ring, and no check catches `outline-none` | fixed, tested |
| OW-10, FW-11 part | Resend can be pressed twice | fixed, tested |
| FW-2 | `/design-system` in production shows "not found" but answers 200 | fixed, tested |
| FW-7 | Empty and error state icons are Regular weight, not Light | fixed, tested |
| OW-9 | Calls have no timeout | fixed, tested |

## PR 3: dead code and stale documents

| Finding | What | Status |
|---|---|---|
| OB-10, FB-12 | Argon2 spike | done: `auth-rules.e2e.test.ts` checks the stored hash (format and cost) after accept, change and reset; spike, workspace glob and README line deleted |
| OB-11, FB-9, FB-10, FB-11, FB-30 | Exports nothing uses | done, except the three below |
| OB-11 | `SEED_DEFAULTS` re-export | keep: the free staging start (`free-start.ts`) uses it |
| OB-11 | `DEPLOY_ONLY_VARS` export | keep: `free-start.test.ts` uses it |
| FB-9 | `dataProtectionEnvSchema` and the two `DATA_*` lines in `.env.example` | keep: spec 0002 (feature 4, shipped) lists both variables and asks for them in `.env.example`. Both now say that nothing reads them until a feature stores customer details |
| OB-12, FB-13 | Empty `channels`, `payments` and `shipping` packages | done: deleted; `AGENTS.md` says each comes with its first adapter |
| OB-17 | `system.noop` queue | keep: the health check and the worker tests use it, and spec 0003 names it |
| OB-20 | Unused `minio` service | done: deleted. The missing S3 backup store test is in PR 5 |
| FB-14, OB-15 | Standalone worker entry has drifted | part done: the API and the worker share one login check (`packages/db/src/login-checks.ts`) and the comments are right. Left for the paid switch, when the worker is first deployed: the API's scrubbed logger, the Sentry reporter and a smoke test |
| FB-15, OB-24 | Test-only code on production classes | done: `settingsOutsideScope` moved into its test; `relayOnce` needs its `parked` argument. `scannedCount()` stays, as FB-15 says |
| OW-17, FW-15, FW-18 | Web components, helpers and exports nothing uses | done |
| FW-8, OW-15 part | Two query caches | done: only `UserQueryScope`, now also around `/account/security`. The `retry` default is in PR 4 |
| OB-21, OB-22, FB-23, FB-24, FB-25, FB-26, FB-27, FB-31, OW-21, FW-17 | Stale comments, documents and settings | done, except Testcontainers (owner question below) and the vendored `tanstack-table` skill, which `AGENTS.md` now warns about |
| OB-26, OB-27 | Log level read only for tests; "No tracing" twice | done |
| OB-23, OB-25, OW-26, FW-24 | Close the database even when the worker fails to stop; log swallowed errors; clear a used link token; one error per two factor form | left: each changes behaviour, and this PR changes none. Moved to PR 5 |
| FB-29 | `rawBody: true` has no reader yet | keep: rule 11 needs it for the first webhook |
| FB-32 | `LOG_LEVEL` missing from the turbo test inputs | keep: turbo passes no unlisted variable to a task, so a cached result can't depend on it |
| FB-33 | Four scripts each print their own failure line | keep: a shared helper would save no lines |
| FB-10 | Knip | done: `pnpm knip` runs in `pnpm run ci`, three exceptions, each explained in `knip.jsonc` |

## PR 4: patterns Phase 1 will copy

| Finding | What | Status |
|---|---|---|
| OW-3 major, FW-10, OW-11 | One `usePagedList` in place of four copies; keep loaded rows when a refresh fails | done. A failed refresh keeps the rows and says they may be out of date |
| FW-1 | The browser's API helper can't send the idempotency key that money and stock commands need | part done: the helper sends the key and `/design-system` shows the wiring (same key on a retry, tested). Left for the first money or stock command: the API reading the `Idempotency-Key` header |
| OB-8, FB-7 | One error shape for every answer | done: `common/error.filter.ts`. The health check keeps its own answer |
| OB-6, FB-3 | Response time must not reveal which emails have accounts | done: the reset mail and the failed sign in record are made after the answer |
| FB-8 | Bind the encrypted ship-to address to its order row | done. An address saved before this can't be read any more; no real one exists yet |
| FB-16, FB-17, OW-12, OW-13, FW-9 | Shapes, role lists and labels defined once | done: `@pns/shared/users` holds the shapes, the API and the web both parse with them |
| FW-4 | Only the part of `@pns/domain` a browser needs goes to the browser (pricing must never) | done: `@pns/domain/browser`; ESLint and `e2e/bundle.spec.ts` check it |
| FW-5, OW-22 | Clickable rows say so to a screen reader | done: the first cell is a link |
| OB-16, FB-18, FB-20, FW-12, OW-15, OW-16 | Small repeats, and code in the wrong layer | done; whether client users should see the health status on Overview is an owner question, below. Kept: `/invites/options` beside `/me/context` (another permission may read each), and the password length, which our check counts in characters and Better Auth in UTF-16 units (only a password of 65 or more emoji can tell) |

## PR 5: long files, tests and CI

| Finding | What | Status |
|---|---|---|
| OB-13, OB-14, FB-19 | Split `auth.ts` and `invite.service.ts` | done: `auth/hooks/` and four files in `invites/`; same answers, limits and audit rows. Left: one shared "issue and mail" helper for an invite and a recovery, which differ in their checks |
| OW-14 | Split `invites-manager.tsx` | done: `invite-form.tsx`, `invites-list.tsx` and `lib/invites.ts` |
| OW-4 major, FW-13 | Browser tests sign in about 23 times against a limit of 30; share the steps and sessions | done: `e2e/session.ts`, with a saved session per person. Counted in the API's log: 26 password sign ins a run before, 13 after |
| OB-18, FB-22 | CI: caches, less repeated work, no outside URL | done where it pays: the free image check, the slowest step (249 of about 580 seconds), waits less; Render's schema is fetched with a time limit and three tries. Left: caches (an install takes 19 seconds), and a copy of Render's schema in the repo, which would go out of date unseen, the browser tests as a job of their own, the Dockerfile layer order, and `postgres:16` pinned by digest |
| FB-21 | Missing and weak tests (API) | done: a failed audit write, the backup tool, a reset link that ran out. Left: a job made by the schedule arriving, which takes a minute of waiting; checked by hand |
| FW-14, OW-18 | Missing tests (web) | done: `api()` and sign out failures, the security page, resend and revoke, and the error page when `/me` fails. The paging steps are tested in the browser (`components.spec.ts`), not on their own: they live in the hook, and this project renders no hooks in unit tests |
| OW-19 | The browser test setup accepts any server on its ports | done: it stops at once when a port is taken or a server exits. Checked by hand, no test of its own |
| OW-20 | `shell.spec.ts` rewrites `seriousAxe` | done |
| OB-20 | The S3 backup store has no test | done against a small server in the test. It found a real problem: the SDK's default adds a checksum to the body, which R2 has refused; turned off. The real R2 is proved by the first backup there |
| OB-23, OB-25 | Small behaviour fixes left out of PR 3 (API) | done: lost connections are logged, and shut down always closes the database |
| OW-26, FW-24 | Clear a used link token; one error per two factor form | done; Back to an invite or reset page also shows that page again, not only its URL |

Nits: each is picked up by the PR that touches the same file; the ones in files no PR names go
in PR 3 (OB-23, OB-25, OB-26, OB-27, FB-29, FB-32, FB-33, OW-26, FW-24). FB-24 re-checked the
open items in `docs/handoff.md`; those stay open there until their feature.

The reviewers disagreed on `dataProtectionEnvSchema` and the `SEED_DEFAULTS` re-export; PR 3
kept both.

## From the review of PR 1

- The relay's own handling of a lost connection has no test of its own (the shared helper has):
  PR 5.
- Our rules in `check-render-yaml.mjs` have no unit test: PR 5.
- Owner to decide: a client admin who invites someone already invited by another client sees
  "sent", but nothing is sent. Telling them would reveal the other client. Recorded in the
  handoff's open items.

## Owner questions

From PR 4 (FW-12): Overview shows every role, client users too, whether the system is healthy.
Should client users see that?

From PR 3: `CLAUDE.md` and `ARCHITECTURE.md` name Testcontainers in the stack. It is not installed: the
integration tests use the Postgres at `DATABASE_MIGRATOR_URL`, because cloud sessions can't run
Docker. Correct the wording, or add Testcontainers for local use?

## Looks unused, must stay

Each report ends with its list and the reason: files a framework or command loads by name,
tables and policy actions the specs laid down for Phase 1, and the design system's showcase
parts. Check those lists before deleting anything.
