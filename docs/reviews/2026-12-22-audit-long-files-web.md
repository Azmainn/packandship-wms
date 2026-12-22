# Review, local/audit-5-web, 2026-12-22

**Reviewed by**: claude-fable-5-2, fresh context (author: the build session, Opus 5.6 per `CLAUDE.md`)
**Scope**: 31 files, `eea075f..9836309` (the web part of PR 5 in `docs/reviews/2026-12-22-phase-0-audit.md`)
**Verdict**: Approve with nits

## Summary

The change does what it says. Every finding it names is closed in the code, the two splits kept behaviour, and the new tests fail when the fix they guard is taken out. No blocker and no major. Five minors: the browser tests can serve pages from an earlier build after a cached build is restored (older than this diff, but it gave me three false failures), two rows of the work list say more than was done, the link token can still return to the address bar, and a saved session that an earlier test ended fails later tests with no hint. None of the "rules that must never be broken" is touched: no endpoint, ledger, scope or role code changed.

## What I ran

- `pnpm run ci` on the branch: green (web 386 unit tests, typecheck, knip, lint, format).
- `flock … pnpm e2e --trace off` on the branch: 72 of 72 passed in 2.1 minutes.
- The API log of that run: 13 calls to `/sign-in/email` (limit 30), 14 to `/two-factor/verify-totp` (limit 30, counted per path), no 429. The work list's "13 after" is right. I did not measure the "26 before".
- Four changes taken out one at a time in a worktree of my own (removed since), then the specs run again:

| Taken out | Result |
|---|---|
| `window.history.state` in `fragment-token.ts:18` (back to `null`) | `auth.spec.ts:153` fails, as it should |
| `forgetFragmentToken()` in `reset-password/page.tsx:34` | `auth.spec.ts:153` fails, as it should |
| both `setCodes(null)` in `security-forms.tsx` (OW-6) | `account-security.spec.ts:114` fails, as it should |
| `forgetFragmentToken()` in `invite/page.tsx:68` | nothing fails (see Test coverage) |

- A probe of the address bar on `/reset-password#t=…` and during an invite acceptance (minor 4).
- The port check of `global-setup.ts` copied into a script: it refuses a port held on `0.0.0.0` and on `127.0.0.1`.

Not run: each spec file alone after the sign in story. My three tries (shell, invites, isolation-thread) were spoiled by minor 1, and the machine restarted before I could repeat them: Postgres on 5432 is down since, and I did not start it. "No spec leans on another file" below is therefore by reading only.

## Is each finding closed?

| Finding | Closed? | Note |
|---|---|---|
| OW-4, FW-13 | yes | One `e2e/session.ts`; 13 password sign ins a run; `accept`, the secret reader and the admin sign in are no longer copied; the "two clients" comment is gone and no count depends on another file |
| OW-14 | yes | `invite-form.tsx`, `invites-list.tsx`, `lib/invites.ts`; behaviour kept (see below) |
| OW-18 | yes | Security page, resend and revoke, `/me` failing, `api()`, failed sign out all have tests |
| OW-19 | yes | Port check before anything is created; `waitFor` stops when the server exits. No test of its own, as the work list says |
| OW-20 | yes | `shell.spec.ts:215` calls `seriousAxe` |
| OW-26 | yes, with minor 4 | The token is forgotten after use; Back loads the page again |
| FW-24 | yes | Each form has its own error and busy state; the test checks the other form shows none |
| FW-14 | half | `api()` is tested; the paging half is not, and the work list doesn't say so (minor 3) |
| OW-6 test | yes | In `account-security.spec.ts:100-114`; its work list row is stale (minor 2) |

## Did the splits keep behaviour?

- **Invites**: the same markup and the same calls. Two differences, both fine: the form refreshes the list with `invalidateQueries(["invites"])` where it called `refetch()` (other loaded pages are now marked stale too), and only the form sits inside `Suspense`. `auth.spec.ts:87` proves the form still refreshes the list.
- **Security page**: the same calls and messages. Three differences, all fine: every form clears its fields after a success (only Change password did), the error of the "On" state moved from above the backup codes into the form it belongs to, and "New backup codes" and "Turn off" can now run at the same time. I traced that last case: old codes never come back, because `start` clears them too.

## Did shared sessions weaken a test or add a harmful order?

No, by reading. Every person's saved session is taken after the last step that replaces it (two factor setup, the operator's password reset, the password change in `account-security.spec.ts:55`). Every test that signs out uses `signInFresh`. Real sign ins with a code remain for the admin (4), a client admin (2) and a backup code (1). The saved file is a snapshot, so a cookie one test sets (the rail, the picked client) does not reach the next. Order inside a file is by design (`serial`); across files each spec needs only the three people the `auth` project makes.

## Minor

### 🟡 After a cached build is restored, the browser tests can serve pages from an earlier build, `apps/web/e2e/global-setup.ts:99`, `apps/web/e2e/stack.ts:45`
**Problem**: the web server runs from `.next/standalone/apps/web`, and while it runs Next writes the prerendered pages (`/sign-in`, `/sign-in/code`, `/forgot-password`, `/reset-password`, `/invite`) into `.next/server/route-cache/` there. A real `next build` replaces that folder. A Turbo cache hit only unpacks files over it, so the pages cached by the last run stay, and they name the old script files, which `cpSync` never deletes either. Older than this diff, in lines it moved.
**Evidence**: in my worktree I built and ran a version with `forgetFragmentToken()` removed, then checked out the clean commit. Turbo said "FULL TURBO", and `auth.spec.ts:153` failed three times running. The cached `reset-password.html` (written 17:42:10 by the earlier run) named chunk `35i3n8l-ssl3t`; the build's own named `1_4tx8-da142j`. With `route-cache` moved away the same build passed.
**Why it matters**: going back to a state that was built before (undo a change to see the test go red, switch branch) tests the previous code for exactly the sign in pages. That can be a false pass as well as a false failure. CI is not affected: it starts from an empty folder.
**Suggested fix**: in global setup, before `startWeb`, delete `WEB_DIR/.next/server/route-cache` and replace `WEB_DIR/.next/static` instead of copying over it. Or copy the standalone folder to a fresh temp folder for each run.

### 🟡 The work list says "done" for PR 5's web part, but FW-7's test is missing and OW-6's row is stale, `docs/reviews/2026-12-22-phase-0-audit.md:47,52`
**Problem**: line 52 still says the icon weight test (FW-7) "comes with the static markup tests in PR 5". No such test is in this diff or anywhere in `apps/web`, and the PR 5 table has no row for it. Line 47 still says OW-6's browser test "comes in PR 5", though commit `1343c80` added it.
**Why it matters**: this file is the one work list. A promised test that no row tracks is forgotten.
**Suggested fix**: add the test (render `EmptyState` and `ErrorState` with `renderToStaticMarkup` and check the Light icon), or give it a row and an owner. Set line 47 to "fixed, tested".

### 🟡 FW-14 is marked done, but its paging half has no test, `docs/reviews/2026-12-22-phase-0-audit.md:102`, `apps/web/lib/paged-list.ts:42-71`
**Problem**: FW-14 asked for two things: tests for `api()`, and the cursor steps (next, previous, start again when the list's key changes) as a pure function with a test. The first is done. The steps now live inside `usePagedList`; `paged-list.test.ts` covers only `listState` and `pageUrl`. The showcase test presses Next and Previous, but nothing checks the reset on a key change, which was a bug two commits ago (`eea075f`).
**Suggested fix**: move the three steps into a small pure function and test it, or record this half as left.

### 🟡 The link token can still return to the address bar, `apps/web/lib/fragment-token.ts:8-18`
**Problem**: the token is removed with `history.replaceState`, but Next's router keeps the first URL, fragment included, as its own. The next time the router writes history on that page, the token is back. Older than this diff: the old line behaved the same. The Back fix keeps the router's state object and leaves its URL as it was.
**Evidence**: on `/reset-password#t=…` the address bar is clean after load; after `router.refresh()` it reads `/reset-password#t=<token>` again and stays so. Nothing does this today: I logged every URL during an invite acceptance (`/invite#t=…`, `/invite`, then `/`), and the reset page never refreshes.
**Why it matters**: the comment at lines 8-10 promises the token "never reaches … the history". One later `router.refresh()` on these two pages breaks that with no test to notice. OW-26 also named the URL change inside `getSnapshot`; that part is as it was.
**Suggested fix**: tell the router as well (for example `router.replace(pathname + search, { scroll: false })` in an effect after the token is taken), or add a browser check that the fragment does not come back after a refresh. At the least, correct the comment and note it in the handoff.

### 🟡 A saved session that an earlier test ended fails later tests with no hint, `apps/web/e2e/session.ts:40-51`
**Problem**: `signInAs` adds the saved cookies, opens `/`, and waits for the Overview heading. If the session is gone the test fails with "heading Overview not visible", in a test that did nothing wrong. The old helper signed in again; dropping that is right, but the failure should name the cause. The comment warns only about sign out. A password change or reset, two factor on or off, and an admin's two factor reset end a session as well.
**Why it matters**: this is the one way shared sessions can make tests depend on order, and today only a comment guards it.
**Suggested fix**: when `/` lands on `/sign-in`, fail with a message that names the person and the likely causes. List all the ways in the comment.

## Nits

- ⚪ `AGENTS.md:47`: the new rule says sign in "only through `e2e/session.ts`", but `account-security.spec.ts:87-98` and `auth.spec.ts:111-126` type the form themselves (wrong password, wrong code, backup code). Allow those in the wording, or give `submitSignIn` the options.
- ⚪ `apps/web/lib/sign-out.test.ts:30-35`: the success case never checks what was sent. A sign out posted to the wrong path would pass.
- ⚪ `apps/web/e2e/account-security.spec.ts:64`: the title says a code signs in "once", but no code is tried twice. Try `codes[0]` again or rename.
- ⚪ `README.md:54`: names ports 3100 and 4100 only. The tests now also need 3101, and a stack kept with `E2E_KEEP=1` must be stopped before the next run. The second web app of `api-down.spec.ts` is not in the state file's process ids, so if a run is killed during that test the message at `global-setup.ts:32` points at the wrong processes.

## Strengths

- `e2e/session.ts` is small and clear, and the measured drop from the sign in limit is real: 13 of 30.
- `api-down.spec.ts` is an honest test of a server side failure: a second web app against a made up API, first 500, then 401, so Retry is proven to ask again.
- The FW-24 test checks both sides: the error is on its own form, and the other form has none.
- The port check fails before the database is made, and its message says what to do.
- The split of the invites screen kept the pure helpers and their tests word for word.

## Test coverage

Covered: every changed behaviour above, with the removals in "What I ran" as proof that the tests notice. `api()` and sign out failure paths are unit tested without jsdom, as the project asks.

Not covered:
- The invite page's `forgetFragmentToken()` (`invite/page.tsx:68`). No test can see it, because a used invite token is refused at preview either way; it only keeps a used token out of memory. Acceptable.
- Back to the invite page. It shares the code path the reset page test covers.
- The port check and `waitFor`'s early stop (OW-19): checked by hand by the author and by my script, no test.
- The paging steps of `usePagedList` (minor 3) and the icon weight (minor 2).

## What was done (author, 22 Dec 2026)

1. Fixed: global setup removes the pages an earlier build kept and replaces the static files.
2. Fixed where the parts were joined: `states.test.tsx` checks the icon weight, and both rows say so.
3. Recorded in the work list: the paging steps are tested in the browser only.
4. The comment now says what brings the fragment back. No page with a link token stays open after a `router.refresh()`.
5. Fixed: the message names the person and the cause, and the comment lists what ends a session.

Nits: all fixed, except that `api-down.spec.ts` stops its own server and stays out of the state file.
