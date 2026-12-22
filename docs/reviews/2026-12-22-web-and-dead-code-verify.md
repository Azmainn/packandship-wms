# Verify: web fixes and dead code (Phase 0 audit, PR 2 and 3)

22 Dec 2026. The real app, driven by `pnpm e2e` (standalone web server, API with its worker, a throwaway Postgres 16 database), plus unit and API tests. The findings are in [the audit work list](2026-12-22-phase-0-audit.md).

| Fix | Evidence | Result |
|---|---|---|
| OW-1 table cells keep focus | `components.spec.ts`: a mark on a cell's DOM node survives a parent render | pass |
| OW-2 ended session | `shell.spec.ts`: a write keeps what was typed and says why, the next page is sign in; `api.test.ts`: all three "signed out" codes, and a wrong password stays | pass |
| OW-5, FW-3 `public/` in the web image | the browser tests run the standalone server; the CI image job fetches a public file | CI only |
| OW-7 invite page | `auth.spec.ts`: a passing failure offers Retry, a dead link says so | pass |
| OW-8, FW-6 focus ring | `token-rules.test.ts`: a hidden ring needs another with a width | pass |
| OW-9 timeouts | `api.test.ts`: the limit is set, covers a body that stops halfway, and a write reads as unknown | pass |
| OW-10 resend twice | browser test holds the first request and counts the calls | pass |
| FW-2 no early 200 | `checks/loading.test.ts` keeps `loading.tsx` out of `app/(app)/` | pass; the production 404 of `/design-system` itself has no test |
| OW-6, FW-7 | read in the code only; tests come in PR 5 | not tested |
| Dead code | `knip` is part of `pnpm run ci` and finds nothing | pass |

Checks: `pnpm run ci` green (731 tests, lint, format, unused code). Browser tests: 67 of 67 passed.

Not run here: the Docker image job (CI runs it), and the new browser tests against the old code.
