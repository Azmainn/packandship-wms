# Review, local/web-fixes (7b3887d..f4d5547), 2026-12-22

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6)
**Scope**: 132 files, 6 commits, branch `local/web-fixes` against `7b3887d`. Phase 0 audit PR 2 (web fixes, commit `2090dd9`) and PR 3 (dead code and stale documents, the other five). Checked against the work list `docs/reviews/2026-12-22-phase-0-audit.md`, the four audit reports beside it, specs 0004, 0008, 0009 and ADR 0005.
**Verdict**: Approve with nits

## Summary

The branch fixes the ten web findings of PR 2 and removes the dead code of PR 3 with small changes that sit in the right place: one `api()` helper, one `DataTable`, one login check in `packages/db`. I found no blocker and no major. No rule in `CLAUDE.md` is touched in a harmful way: no ledger, status, saga, pricing or migration code changes, no new endpoint, and the tenancy checks that were moved still prove what they proved before. Seven minors remain. The ones to settle before Phase 1 copies the pattern are all in `api()`: an ended session throws away what the user typed, the timeout message tells people on the invite and reset pages to reload (which loses their link), and the one form with its own error mapper still says "try again" after a timed out write.

## What I ran

- `pnpm run ci`: exit 0. Turbo replayed cached results, so I ran again without the cache: `turbo run test --force` (12 tasks, 0 cached, all pass) and each package's `vitest run` directly: db 88, worker 26, web 355, api 179, none skipped. `pnpm knip`, ESLint and Prettier ran for real and pass.
- `pnpm e2e`: 67 passed (1.9 min). Ports 3100 and 4100 were free when I started (another copy's run had just ended) and are free again.
- Skip and fail: with `DATABASE_MIGRATOR_URL` unset, `rls.test.ts` and `database.test.ts` skip locally (25 skipped) and fail with `CI=1` (2 files failed). `DATABASE_URL` was set both times, so the old fallback is gone.
- A scratch probe outside the repo for the moved AC-3 check (`rls.test.ts:330`): the same technique (first `Pool.prototype.connect` context, queried outside a transaction, pool of 1) returns `""` after a normal `withScope` and `"LEAKED"` after a session level `set_config`. So the new probe can see a real leak.
- `pnpm install --frozen-lockfile --offline`: the lockfile matches after knip was added and four workspaces were removed.
- Read Better Auth 1.7.31's session middleware (`dist/api/routes/session.mjs:295-313`) for the answer it gives when there is no session.
- Not run: the Docker images job, the workflow on GitHub, and the new browser tests against the old code (I reasoned that from the code instead, see Test coverage).
- There is no `-verify.md` file for this branch, so I could not compare with what the author proved in the running app.

## The questions asked of this review

1. **Request timeout.** Correct. `AbortSignal.timeout` covers the call and the body read; a `TimeoutError` at either point becomes `ApiTimeout`, with "unknown, look before repeating" for anything that is not a GET. A body that is not JSON still reads as `null`. The server read stops after 10 s and lands on the error page with Retry. Gaps: M2, M3, M5.
2. **Redirect on an ended session.** No loop is possible. I traced every call a public page makes: `/sign-in` and `/forgot-password` and `/reset-password` call Better Auth routes in `NO_SESSION_PATHS` (`auth.ts:194`), `/sign-in/code` reaches `checkExistingSession` with no session (it returns early), and `/invite` calls two `@Public()` routes the guard never checks. A wrong password answers `INVALID_EMAIL_OR_PASSWORD`, a disabled user "Invalid email or password", neither of the two codes. Nothing calls `api()` during a server render. Lost input is real: M1. One page is only half covered: M4.
3. **Invite page's failed state.** Correct: 400, 410 and 422 mean a dead link, everything else (429, 500, no network, a timeout) shows the error with Retry, and Retry asks again with the token still held. The browser test drives both. One side effect of the timeout message: M2.
4. **Data table.** Cells are stable. They are now plain calls inside the table's own render, under `<tr key={row.id}>` and `<td key={cell.id}>`, so React keeps every element a cell returns. No current cell uses a hook (nit N1 for the contract).
5. **One query cache per user.** Holds. Every `useQuery` and `useQueryClient` caller sits under `app/(app)/layout.tsx` or `/account/security`, both wrapped in `UserQueryScope key={me.id}`. A query hook added outside them now fails loudly instead of landing in a shared cache, which is the safer failure. The "next person on the same tab" browser test passes.
6. **Was anything deleted in use, or a safety check?** Nothing in use: typecheck, knip and all tests agree, and I checked each removed symbol at `7b3887d`. Three removals touched a check, and each is still covered: `settingsOutsideScope` (now in the test, probe proven above), the Argon2 spike (the stored hash is now checked on the real accept, change and reset paths; the verify hook is proven by every real sign in, since Better Auth's default hasher could not read an Argon2id hash), and the "silent in tests" log level (now `LOG_LEVEL: "error"` in `apps/api/vitest.config.mts`).
7. **Shared login check.** Correct, and the worker is stricter for it: it must now be exactly `pns_app` (before, any login without the RLS problems passed) and a missing `DATABASE_AUTH_URL` is refused at the check. The API's behaviour is unchanged. Tests import it from `@pns/db` (nit N5).
8. **Skip locally, fail in CI.** Verified by running both. CI sets `DATABASE_MIGRATOR_URL` and `CI`, and both are in turbo's `env` list for `test`, so they reach the tests and the cache key.
9. **Knip's exceptions.** All three are justified and narrow (`.agents/**`, two run-by-path API files, the font package). One accuracy point: N3.
10. **Do the tests prove the fixes?** Mostly yes. The table, resend, invite and ended session tests each attack the real failure. Not proven: M5 and M6.

## Minor

### M1. An ended session throws away what the user typed, with no word why, `apps/web/lib/api.ts:73`
**Problem**: every 401 with `UNAUTHENTICATED` or `SESSION_EXPIRED` calls `window.location.replace("/sign-in")`, for writes as well as reads. Before this change a form kept its fields and showed "Your session has ended. Sign in again."; the user could sign in on another tab and submit again. Now the page is gone at once, the sign in page says nothing about why, and after signing in the user lands on `/`, not where they were. The new browser test shows exactly this: it fills the invite form, submits, and ends on `/sign-in`.
**Why it matters**: staff sessions end after 12 hours whatever the activity, so this happens in the middle of work. Today it costs two fields of an invite. Phase 1 forms (manual orders, receiving, CSV mapping) will go through the same helper. Nothing is done twice or lost on the server (the write was refused), so this is lost work, not wrong data.
**Suggested fix**: redirect at once only for reads, where no Retry can work (the audit's case, OW-2). For a write, keep the page and show the API's message with a link to sign in. If one behaviour for both is preferred, at least carry a reason and a return path to `/sign-in` so the page can say "Your session ended" and come back.

### M2. The timeout message tells people on the invite and reset pages to reload, and reloading loses their link, `apps/web/lib/api.ts:34`
**Problem**: any call that is not a GET gets "No answer came back, so this may or may not have gone through. Reload the page to check before you try again." Three public pages post: the invite preview (`app/invite/page.tsx:42`, a read sent as POST to keep the token out of the URL), invite accept (`:61`) and reset password (`app/reset-password/page.tsx:28`). `useFragmentToken` removes the token from the address bar, so a reload shows "This link doesn't work ... ask the person who invited you to send it again". For the preview the message is also simply wrong: nothing could have "gone through".
**Why it matters**: it brings back, by another road, what OW-7 fixed: a passing failure ends with the user told their link is dead. Rare (it needs 30 s with no answer), but the user it hits is a new one with no other way in.
**Suggested fix**: let the caller say a POST is a read, so the preview gets the plain "took too long" line. On the two token pages do not send people to reload: say to open the link from the email again, or to try signing in (accept and reset both end in a state sign in can show).

### M3. The New client form still says "try again" after a timed out write, `apps/web/lib/clients.ts:138`
**Problem**: `createErrors` handles `ApiFailure` and maps everything else to "Something went wrong. Try again." `ApiTimeout` is not an `ApiFailure`, so the one write form with its own mapper tells the user a create that may have happened failed. `ApiTimeout`'s own comment says a write must read as unknown, never failed.
**Why it matters**: for a client the retry is refused by the unique code (the user then sees "code taken" for the client they just made), so no harm is done. The pattern is what matters: the next form that copies this mapper may be one where a blind retry does harm.
**Suggested fix**: end `createErrors` with `{ form: messageOf(error) }` (the work list already has this as OW-16 in PR 4; it became a wrong message, not only a repeat, with this change). Add the case to `clients.test.ts`.

### M4. Better Auth's own "no session" answer does not reach the sign in page, `apps/web/lib/api.ts:41`
**Problem**: the set holds only our two codes. Better Auth's session routes answer `401` with code `UNAUTHORIZED` when the session is gone (`sessionMiddleware` and `sensitiveSessionMiddleware`), and `checkExistingSession` returns early in that case (`auth.ts:216`), so it never turns it into ours. On `/account/security` (two factor setup, new backup codes, turn off, change password) a session that lapsed or was ended by an admin shows "Unauthorized" under the form and stays.
**Why it matters**: the same dead end OW-2 describes, on the page where a blocked user must finish two factor setup. Our own 12 hour limit is covered (the session row still exists, so `SESSION_EXPIRED` is sent); a client's lapsed 7 day session and any deleted session are not.
**Suggested fix**: either have `checkExistingSession` answer `UNAUTHENTICATED` when a route that needs a session has none, or add Better Auth's code to the set after checking no sign in step can answer it (a wrong password, a wrong code and a missing two factor cookie all have other codes today). Add an API test for the answer and a line in `api.test.ts`.

### M5. The timeout test passes without any timeout being set, `apps/web/lib/api.test.ts:35`
**Problem**: the test makes `fetch` reject with a `TimeoutError` and checks the mapping. It never checks that `api()` passes a signal, so deleting `signal: AbortSignal.timeout(TIMEOUT_MS)` (`api.ts:65`) leaves every test green, and the fix for OW-9 would be gone. Also untested: a timeout during the body read (`api.ts:68-70`), a body that is not JSON, and the server side 10 s limit (`server-api.ts:20`).
**Why it matters**: the mapping is the small half of the fix; the limit itself is the half that stops a form hanging for ever.
**Suggested fix**: assert the stubbed `fetch` received an `AbortSignal`, or stub a `fetch` that never answers but honours its signal and use fake timers. One case each for the body read and the non JSON answer.

### M6. Three fixes ship with no test, though the work list's `fixed` means "with a test where one is possible"
**Problem**: (a) FW-2: nothing checks that `/design-system` answers 404 in production, or that no `loading.tsx` sits above a guarded page; the fix is the deleted file and a sentence in `AGENTS.md`. (b) OW-6: nothing checks that old backup codes are cleared (`security-forms.tsx:100,134`). (c) FW-7: the Light weight on the two state icons.
**Why it matters**: low risk each, but (a) is a rule that has already been broken once without anyone noticing.
**Suggested fix**: (a) a unit test that globs `app/(app)/**/loading.tsx` and fails on any hit is cheap and guards the rule itself. (b) and (c) can go with the security page browser test and the static markup tests already planned for PR 5; say so in the work list rather than `fixed`.

### M7. The work list still calls all of PR 2 `next`, and there is no verify file, `docs/reviews/2026-12-22-phase-0-audit.md:44`
**Problem**: lines 44 to 53 list the ten PR 2 findings as `next`, while this branch fixes them; the file says each change to it goes in the pull request that does the work. The PR 3 table was updated, PR 2 was not. Separately, `docs/reviews/2026-12-22-web-and-dead-code-verify.md` does not exist, and step 2 of the autopilot loop in `CLAUDE.md` asks for it before review.
**Why it matters**: this file is the one work list; the next session will read ten open web bugs that are closed.
**Suggested fix**: mark each PR 2 row (`fixed, tested` or `fixed` with where its test is planned, per M6), and add the verify file or note in the report why it was skipped.

## Nits

- N1 `apps/web/components/app/data-table.tsx:16`: `cell` is now called as a plain function during the table's render, so a hook inside a cell function would break the rules of hooks as the row count changes (before, FlexRender made each cell a component, so hooks were legal). No cell does this today. Say so on the type: a cell that needs state returns a component.
- N2 `apps/web/checks/token-rules.ts:58`: the escape accepts any `:outline-ring` class. That class sets only the colour, so `outline-none focus-visible:outline-ring` passes the check and draws nothing. The real uses also carry `outline-2` and `outline-solid`; require a width class too, and fix the example in `token-rules.test.ts:124`, which would not draw a ring either.
- N3 `knip.jsonc:12`: `predeploy.ts` and `free-start.ts` are also run by path (`render.yaml`, `deploy/free/Dockerfile`) but are not listed; they count as used only because their tests import them. List them with `launch` and `backup-cli` so a test change can't make a deploy entry look dead. Related, for the record: knip counts a test's import as use, so "nothing uses it" means tests included (`DEPLOY_ONLY_VARS` is such a case).
- N4 `packages/db/src/rls.test.ts:337`: `contexts[0]` is the right pool only while nothing else in the test connects first. I proved the probe sees a leak today; one `expect` that the pool's connection reports application name `t`, or a deliberate leak as a positive control, would keep it honest.
- N5 `packages/db/src/login-checks.ts`: its tests live in `apps/api/src/health/health.e2e.test.ts`, so `turbo run test --filter=@pns/db` does not exercise a two-key file of that package. Move the two cases next to the code when the file is next touched.
- N6 `docs/specs/0008-design-system-app-shell/index.md:74`: the table row was edited in place (one provider per signed in user). The spec keeps a "Build amendments" section for exactly this; add a dated line there.
- N7 `AGENTS.md` and `design.md` say nothing of the two new behaviours of `api()` (ended session opens sign in; `ApiTimeout` means unknown for a write). Phase 1 money and stock commands must handle the second one on purpose; one line under "Web UI" would do.
- N8 `apps/web/package.json:8`: `start` still runs `next start`, which Next refuses with `output: "standalone"` (FW-3 asked to change or drop it). The browser tests now use the standalone server, so nothing uses the script.
- N9 `docs/scope/foundation.md:14`: still points at `spikes/better-auth-argon2`, which is deleted.
- N10 `apps/web/app/invite/page.tsx:74`: the failed state has no heading (the other two states use `SheetTitle`; `ErrorState`'s title is a paragraph).

## Strengths

- The redirect is keyed on the API's own two codes, not on the path. That is better than the audit's suggestion (exclude `/api/auth/*`): `/account/security` uses those routes with a live session and is covered, while a wrong password or code can never trigger it. No loop exists on any public page.
- The table fix is at the root, so every caller is fixed at once, and its browser test checks the thing itself: it marks a cell's DOM node, re-renders the parent, and looks for the mark. On the old code every render made a new cell function, FlexRender treated it as a new component type, and the node (and the mark) was replaced, so the test would fail there.
- The browser tests now start the same standalone server the image runs, with `public/` copied the same way, and the image job fetches a public file. The class of fault behind FW-3 can no longer hide.
- The shared login check removed a second, weaker copy in the worker rather than adding a third.
- The Argon2 spike was replaced by assertions on the real paths (accept, change, reset) with the exact cost parameters, which is a stronger check than the spike was.
- Knip runs in `pnpm run ci` with config hints as errors, three narrow exceptions, each explained in place.

## Test coverage

Covered and attacking the real failure: stable table cells (browser, DOM identity), resend pressed twice (browser, a held request and a call count), the invite page's failed and dead states (browser), an ended session during a write (browser) and both codes plus the wrong password case (unit), the focus ring rule (unit), the stored password hash on three paths (API), the login checks (API), no scope left on a pooled connection (db, probe proven), skip locally and fail in CI (run both ways).

Not covered: that a timeout is actually set, the body read and non JSON branches, the server side limit (M5); the production 404 of `/design-system`, cleared backup codes, the icon weight (M6); `createErrors` with a timeout (M3); Better Auth's `UNAUTHORIZED` answer (M4). The new browser tests were not run against the old code; the table one is argued from the code above, the others fail on the old code by construction (no `failed` step, no `resending` state, no redirect).

## What was done with the findings (22 Dec 2026)

- **Fixed:** M1 to M5, M7, N1, N2, N3, N6 to N10. M1: a read opens sign in, a write keeps the form and says nothing was saved.
- **M6:** the `loading.tsx` rule has a test. The backup codes (OW-6) and the icon weight (FW-7) get theirs with the page tests in PR 5; the work list says so.
- **Recorded for PR 5:** N4 (positive control in the scope leak probe) and N5 (move the login check tests next to the code).
