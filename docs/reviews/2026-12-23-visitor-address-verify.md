# Verify: visitor address for the sign in limits (spec 0012)

23 Dec 2026, local built web and API started as staging (`NODE_ENV=production`, `DEPLOY_ENV=staging`, `TRUST_PROXY=1`), real Postgres. **PASS for AC-1 to AC-7. AC-8 runs in CI. AC-9 is open: a person repeats step 17 on staging after the deploy.**

## Old code against new code

The same requests went through the web app to the API, with the address list Render is reported to send: a faked address, the visitor's, a Cloudflare one, then one of three internal `10.x` ones. Render itself was not involved.

| | Old code (main) | New code |
| --- | --- | --- |
| One visitor, 110 wrong sign ins, a new faked address each time | 70 times `401`, then `401` and `429` mixed | 30 times `401`, then 80 times `429` |
| Another visitor straight after (the phone), 3 tries | `429 429 429` | `401 401 401`, so not limited |
| What was counted | `10.226.252.1`, `.2` and `.3`, 30 each | each visitor's own address |

The old result is what the staging check saw, so the cause fits. It stays unproven on Render until step 17 passes there.

## Evidence per criterion

| AC | Evidence | Result |
| --- | --- | --- |
| 1 | The live run above; `client-address.e2e.test.ts`: own budget per visitor, and faked `X-Forwarded-For`, `True-Client-IP` and `x-pns-client-ip` change nothing | PASS |
| 2 | Live: header gone and header with junk are served and counted under `10.226.252.x`. Test: missing, sent twice, a list and junk share one budget | PASS |
| 3 | Live: two log lines, `reason` `missing` and `invalid`, no address anywhere in the API log. Tests: once a minute per reason, one Sentry report per reason | PASS |
| 4 | `env.test.ts`: defaults per environment, `forwarded` refused on staging and production | PASS |
| 5 | `rate-limits.e2e.test.ts`: old cases unchanged, one new case where Cloudflare's header is ignored | PASS |
| 6 | `client-address.test.ts` scans `apps/api/src` for any other read of a request's address | PASS |
| 7 | Tests: one IPv6 /64 is one visitor in the reset and invite limits, another /64 is not; IPv4 written as IPv6 is the same visitor | PASS |
| 8 | `deploy/free/ci-check.sh` changed; it needs Docker, so it runs in the pull request's CI | in CI |
| 9 | Step 17 rewritten, `deploy.md` updated | open: staging run |

`pnpm run ci`: exit 0. `pnpm e2e`: 107 passed.
