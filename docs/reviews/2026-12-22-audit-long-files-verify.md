# Verify: clean up last round, long files, tests and CI (22 Dec 2026)

Covers "PR 5" of `docs/reviews/2026-12-22-phase-0-audit.md`. "Ran" means seen working on this branch, on a real Postgres 16; "CI" means only the pull request's own run can prove it.

| What | Proof | State |
|---|---|---|
| Whole test suite | `pnpm run ci`: exit 0, 833 tests | Ran |
| Browser flows, with saved sign ins | `pnpm e2e`: exit 0, 72 passed; 13 password sign ins in the API's log, 26 before (counted on the web branch before the join) | Ran |
| The splits of the sign in and invite code change no answer | The existing sign in, two factor, invite and audit tests pass; the reviewer compared old and new line by line; 12 of 13 deliberate mistakes in the new files were caught by the reviewer, and the last one now has a test | Ran |
| A backup upload that R2 accepts | `object-store.test.ts` against a small server: the body arrives unchanged; fails with the SDK's default | Ran; the real R2: first backup there |
| A cut database connection | `database.test.ts` and the relay test; the relay test fails without the listener | Ran |
| Shut down always closes the database | `infra.module.test.ts` | Ran |
| Faster free image check | `deploy/free/ci-check.sh` | CI (Docker images can't be fetched here) |
