# Verify: deploy, build and log security fixes (22 Dec 2026)

Covers SC-1 to SC-16 of `docs/reviews/2026-12-22-security-supply-chain.md`. "Ran" means seen working here; "CI" means only the pull request's own run can prove it.

| Finding | Proof | State |
|---|---|---|
| SC-1 the API holds no owner login | `launch.test.ts` runs the real launcher and reads `/proc/self/environ` from the program it becomes; a deployed API that still holds one refuses to start (test) | Ran; the paid image: CI |
| SC-2, SC-7 production rules can't be skipped | env tests for the API, web and pre deploy step | Ran |
| SC-4, SC-9, SC-10 clean, pinned images | `scripts/check-docker-context.sh`, red on the old `.dockerignore`; tool and file right checks | First part ran; the images: CI |
| SC-5 Postgres never sees a password | `roles.test.ts` reads every statement, logs in as all three roles, a wrong password is refused | Ran on Postgres 16; Render's own Postgres: first deploy |
| SC-6 logs and Sentry | `redact.test.ts`, `logging.test.ts`, `sentry.test.ts` | Ran |
| SC-8 no secret in a Blueprint | `pnpm test:scripts` | Ran; Render's own schema (render.com is closed to this session): CI |
| SC-11 no private key as the backup key | pre deploy env test | Ran |
| SC-13, SC-15, SC-16 dependencies and owners | frozen install passes the 3 day rule | Ran; Dependabot: after the merge |

Only the owner can do: SC-3 (branch rule, needs GitHub Pro), SC-12 (lock on the backup bucket), SC-14 (Dependabot alerts).

Not proven before the first Render deploy: which address Render passes on (step 17 of `docs/runbooks/isolation-check.md`), and that its Postgres takes a ready made verifier.
