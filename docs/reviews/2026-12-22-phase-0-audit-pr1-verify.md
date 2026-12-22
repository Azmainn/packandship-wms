# Verify: Phase 0 audit, PR 1 (backend crashes and wrong answers)

22 Dec 2026, commit `50858bd`. **Verdict: pass.** Findings: [the merged list](2026-12-22-phase-0-audit.md).

## Seen failing first

The new tests ran against the old code before any fix. Each bug showed as reported: the
malformed header gave an unhandled rejection and no answer, a lost connection gave two
uncaught exceptions, the second client's invite gave 500, the reset gave 200, the hung dump
gave an unclear message, and the runtime settings still held the backup keys.
The migration order test guards a mistake nobody has made yet, so it passed from the start.

## On the running app (production builds, `E2E_KEEP=1`)

| Finding | What was done | Seen |
|---|---|---|
| FB-1 | `GET /api/auth/get-session` with `X-Forwarded-Proto: a b`, to the API and through the web app | 500 both times, health 200 straight after, same process still running |
| OB-1 | Ended all 11 database connections of the running app | Health 200 three seconds later, same process still running |
| OB-19 | A `render.yaml` with `postgres://u:p@h/db` under a harmless name | Refused; the real file passes |

FB-2, OB-5, OB-7 and FB-5 are proven by the new tests, on a real Postgres.

## Suites

`pnpm run ci` passes (domain 63, db 85, api 168, worker 26, web 353, shared 10, email 5,
spike 5; typecheck, lint, format). `pnpm e2e` 63 of 63.

After the review (same day) the malformed header is refused with 400 before it reaches Better
Auth, and the invite case sends no email. Both are in the tests above.

## Not proven here

- OB-3 runs only in the CI images job.
- OB-4 takes effect only while branch protection requires code owner review.
- Whether Render's own edge would have passed the malformed header on was not checked. It no
  longer matters.
