# Verify: tenant isolation on free staging (feature 10, slice 4)

**All 17 steps pass.** Steps 1 to 16 passed on 23 Dec 2026. Step 17 failed that day, was fixed the same day (spec 0012), and passed on 25 Dec 2026 (run 2).

## Staging check, run 1

- Date: 23 Dec 2026, about 08:50 to 09:30 (Europe/Berlin)
- Checked by: Ayaz (confirmed by the owner, 24 Dec 2026)
- Site: `pns-staging-free` on Render, made up data only
- Web commit (`/healthz`): `7c7bb51`
- API commit (`/api/health`): `7c7bb51`

"Reported" means the tester said so and the page itself was not kept.

| Step | Pass or fail | Notes |
| --- | --- | --- |
| 1 | Pass | Both answers `ok`, `deployEnv` is `staging`, the same commit |
| 2 | Pass | The newest row was the admin's own `user.two_factor_enabled`, not `auth.sign_in` as the runbook says |
| 3 | Pass | Client A made |
| 4 | Pass | Client B made |
| 5 | Pass | Reported |
| 6 | Pass | |
| 7 | Pass | Reported |
| 8 | Pass | `/api/v1/me` shows two factor on |
| 9 | Pass | `clientIds` holds only A |
| 10 | Pass | Reported |
| 11 | Pass | `403`, reported |
| 12 | Pass, with a difference | B's user was invited as a client admin. The runbook asks for a client viewer |
| 13 | Pass | `clientIds` holds only B |
| 14 | Pass | Reported |
| 15 | Pass | Reported. See the second note |
| 16 | Pass | Reported |
| 17 | **Fail** | First run: 31 times `401`. Second run: `401` and `429` mixed, the last one `401`. The phone on mobile data was refused, then got in after a few tries |

Steps 0a and 0b don't apply to a new staging.

## Notes on run 1

1. **B was a client admin, not a viewer.** Isolation held for B. What a viewer may not do was not tried on staging. The automated tests do cover it (`apps/web/e2e/isolation-thread.spec.ts`, `apps/api/src/clients/clients.e2e.test.ts`).
2. **The count in step 15.** With B as a client admin, `"user.two_factor_enabled"` should show 2 rows (A and B), not the 1 in the runbook. The tester should say how many they saw.
3. **Step 17.** The cause and the fix are in [spec 0012](../specs/0012-visitor-address-rate-limits.md) and its [verify ledger](2026-12-23-visitor-address-verify.md). The same fault would have hit the $20 setup. The phone's refusal could also have been the account lockout; the script result fails the step either way.

## Staging check, run 2 (step 17 only)

**Pass.**

- Date: 25 Dec 2026, about 21:10 to 21:20 (Europe/Berlin)
- Checked by: Ayaz
- Web commit (`/healthz`): `d17b045`
- API commit (`/api/health`): `d17b045` (holds the fix, `e449def`)

| Part | Pass or fail | Notes |
| --- | --- | --- |
| 1. 31 wrong sign ins | Pass | 26 times `401`, then 5 times `429` to the end, none mixed. Earlier than 30 because recent sign ins from the same network count too. Output seen by Claude |
| 2. Faked Cloudflare header | Pass | `403`, reported |
| 3. Phone on mobile data | Pass | Signed in, reported |
| 4. No fallback line in the log | Pass | Nothing found for `client_address_fallback`, reported |
