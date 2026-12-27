# Review: follow-ups of wave 2

Reviewed 27 Dec 2026 by the main session (Opus 5.6), which did not write the code. No separate Fable review ran: Ayaz asked on 27 Dec 2026 to keep reviews to what matters and save tokens.

**Verdict: no blocker or major found.**

- **Guard (`session.guard.ts`):** the new header is compared with the session's own user after the session and its limits are checked. It can only refuse, never says who is calling, is not logged, and nothing changes without it. API tests: `signed-in-as.e2e.test.ts`.
- **Page (`signed-in-as.ts`):** a page of someone else reloads without its search or open record, so typed text and cached data go. Sign out first asks who is signed in, so it can't end another person's session.
- **`api()`:** an unclear write is remembered by its idempotency key, so the mark no longer sticks to another record on the same path.
- **Order notes that can't be read:** counted as reported only once Sentry has heard of them, and logged with the order id.

Evidence: the last browser run before this review, 118 passed (order drawer, stock and related files). The full suite runs in CI on the PR. Screenshots: `evidence/2026-12-27-follow-ups/`.

**First CI run: 2 failures, both in the tests.** (1) `order-drawer.spec.ts` expected the "can't tell" text before any refusal. (2) `signInAs` changed the person in a tab whose page was still open, so that page reloaded itself, as built, and cut off the next one (23 of 40 repeats). It now leaves the page first: 40 of 40 pass, and 72 of 72 in `new-light`, `order-drawer` and `another-person`.

**Second CI run: 1 failure, in an older test.** `manual-order.spec.ts` cleared the ZIP while focus was still on its way back to State (about 30 ms after the pick, measured), so on a slow machine the Delete key can land in the wrong field. It passed 80 of 80 repeats here, so the cause comes from the recorded order of events, not from a repeat. `fillAddress` now waits for that focus.
