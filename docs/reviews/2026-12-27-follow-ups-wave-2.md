# Review: follow-ups of wave 2

Reviewed 27 Dec 2026 by the main session (Opus 5.6), which did not write the code. No separate Fable review ran: Ayaz asked on 27 Dec 2026 to keep reviews to what matters and save tokens.

**Verdict: no blocker or major found.**

- **Guard (`session.guard.ts`):** the new header is compared with the session's own user after the session and its limits are checked. It can only refuse, never says who is calling, is not logged, and nothing changes without it. API tests: `signed-in-as.e2e.test.ts`.
- **Page (`signed-in-as.ts`):** a page of someone else reloads without its search or open record, so typed text and cached data go. Sign out first asks who is signed in, so it can't end another person's session.
- **`api()`:** an unclear write is remembered by its idempotency key, so the mark no longer sticks to another record on the same path.
- **Order notes that can't be read:** counted as reported only once Sentry has heard of them, and logged with the order id.

Evidence: the last browser run before this review, 118 passed (order drawer, stock and related files). The full suite runs in CI on the PR. Screenshots: `evidence/2026-12-27-follow-ups/`.
