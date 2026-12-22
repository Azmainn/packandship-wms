# Verify: clean up round one, patterns written once (22 Dec 2026)

Covers "PR 4" of `docs/reviews/2026-12-22-phase-0-audit.md`. Everything here ran on this branch, on a real Postgres 16.

| What | Proof | State |
|---|---|---|
| Whole test suite | `pnpm run ci`: exit 0, 816 tests | Passed |
| Browser flows | `pnpm e2e`: exit 0, 68 passed | Passed |
| One error shape | curl against the running app: unknown route 404, unreadable path 400, broken JSON 400, 1.2 MB body 413, signed out 401, all `{ code, message }`; the health check keeps its own answer | Passed |
| An outside service's 401 is our 500 and is reported | `sentry.test.ts` | Passed |
| Answers don't show which emails exist | The timing test in the suite fails on the old code. Running app, known against unknown email: wrong password 21 to 24 ms against 18 to 21 ms, reset request 7 to 8 ms against 7 ms. A few requests only, so this is a look, not a measurement | Passed |
| The reset mail still goes out | 3 mails in the log: one from the suite's own flow, two from the requests above | Passed |
| An address can't be read as another order's | `protection.test.ts`, `orders` tests | Passed |
| No schema change | `db:check` in `pnpm run ci` | Passed |
| A new filter starts at page one, and so does going back to the first one | `components.spec.ts`; it failed on the first version of the fix | Passed |
| A retry sends the same idempotency key, a new opening a new one | `components.spec.ts` | Passed |

Not run here: the Docker images (their registry's file host is closed to this session); CI builds them.
