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

- **Status:** `fixed` (in this branch, with a test where one is possible), `next` (planned
  in the PR named by its section), `keep` (decided against, reason given).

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
| OW-1 major | Table cells are rebuilt on every parent render, losing focus and open dialogs | next |
| OW-2 major | A session that ends while a page is open shows a Retry that can't work | next |
| OW-5, FW-3 | The web image has no `public/` folder | next |
| OW-6 | Old backup codes can be shown as current | next |
| OW-7 | Any failure on the invite page says the link is dead | next |
| OW-8, FW-6 | Tab panels hide their focus ring, and no check catches `outline-none` | next |
| OW-10, FW-11 part | Resend can be pressed twice | next |
| FW-2 | `/design-system` in production shows "not found" but answers 200 | next |
| FW-7 | Empty and error state icons are Regular weight, not Light | next |
| OW-9 | Calls have no timeout | next |

## PR 3: dead code and stale documents

| Finding | What | Status |
|---|---|---|
| OB-10, FB-12 | Argon2 spike: move its hash format check into the auth tests, then delete it | next |
| OB-11, FB-9, FB-10, FB-11 | Exports nothing uses | next |
| OB-12, FB-13 | Three empty integration packages (`channels`, `payments`, `shipping`): delete; the feature that needs one creates it | next |
| OB-17 | `system.noop` queue. The reviewers disagree: Opus calls it leftover, Fable says to keep the `system.*` queues | next, decide by reading its uses |
| OB-20 | Unused `minio` service; the S3 backup store has no test. Use the one to test the other, or delete it | next |
| FB-14, FB-15, OB-24 | Standalone worker entry has drifted; test-only code on production classes | next |
| OW-17, FW-15 | Web components, helpers and exports nothing uses | next |
| OB-21, OB-22, FB-23, FB-24, OW-21, FW-17 | Stale comments, documents and settings | next |

## PR 4: patterns Phase 1 will copy

| Finding | What | Status |
|---|---|---|
| OW-3 major, FW-10, OW-11 | One `usePagedList` in place of four copies; keep loaded rows when a refresh fails | next |
| FW-1 | The browser's API helper can't send the idempotency key that money and stock commands need | next |
| OB-8, FB-7 | One error shape for every answer | next |
| OB-6, FB-3 | Response time must not reveal which emails have accounts | next |
| FB-8 | Bind the encrypted ship-to address to its order row | next |
| FB-16, FB-17, OW-12, OW-13, FW-9 | Shapes, role lists and labels defined once | next |
| FW-4 | Only the part of `@pns/domain` a browser needs goes to the browser (pricing must never) | next |
| FW-5, OW-22 | Clickable rows say so to a screen reader | next |
| OB-15, OB-16, FB-18, FB-20, FW-8, FW-12, OW-15, OW-16 | Small repeats, and code in the wrong layer | next |

## PR 5: long files, tests and CI

| Finding | What | Status |
|---|---|---|
| OB-13, OB-14, FB-19, OW-14 | Split `auth.ts`, `invite.service.ts` and `invites-manager.tsx` | next |
| OW-4 major, FW-13 | Browser tests sign in about 23 times against a limit of 30; share the steps and sessions | next |
| OB-18, FB-22 | CI: caches, less repeated work, no outside URL | next |
| FB-21, FW-14, OW-18, OW-19, OW-20 | Missing and weak tests | next |

Nits: each is picked up by the PR that touches the same file; the ones in files no PR names go
in PR 3 (OB-23, OB-25, OB-26, OB-27, FB-29, FB-32, FB-33, OW-26, FW-24). FB-24 re-checked the
open items in `docs/handoff.md`; those stay open there until their feature.

Still disagreed between the reviewers, to settle in PR 3: `dataProtectionEnvSchema` and the
`SEED_DEFAULTS` re-export.

## From the review of PR 1

- The relay's own handling of a lost connection has no test of its own (the shared helper has):
  PR 5.
- Our rules in `check-render-yaml.mjs` have no unit test: PR 5.
- Owner to decide: a client admin who invites someone already invited by another client sees
  "sent", but nothing is sent. Telling them would reveal the other client. Recorded in the
  handoff's open items.

## Looks unused, must stay

Each report ends with its list and the reason: files a framework or command loads by name,
tables and policy actions the specs laid down for Phase 1, and the design system's showcase
parts. Check those lists before deleting anything.
