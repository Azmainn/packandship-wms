# Review, claude/brave-tesla-kkynf2, 2026-12-21

**Reviewed by**: claude-fable-5-2 (author on claude-opus-5-5, per the verify ledger)
**Scope**: 72 files, branch vs `origin/main` (2 commits: `43f6758`, `898e9c6`; merge base `371625a`), feature 9 slice 3 only
**Verdict**: Blocked; resolved by the author (see Resolution)

Scope notes:

- The working tree holds two uncommitted edits (`ARCHITECTURE.md`, `design.md`: the section 15 amendments folded in). They are not in the two commits and were not reviewed.
- Spec: `docs/specs/0008-design-system-app-shell/index.md`, build plan steps 10 to 15, AC-12 to AC-19 and AC-21 to AC-23. Verify ledger: `docs/reviews/2026-12-21-feature-9-slice-3-verify.md`.

How this was checked: every changed file read in full against the spec, `CLAUDE.md` and `AGENTS.md`. The existing production build was current (no source file newer than it), so I started the e2e stack from it (`playwright test --project=auth` with `E2E_KEEP=1`: fresh database, API on 4100, web on 3100, 6 of 6 passed) and drove it with my own Playwright scripts. Every finding marked "measured" or "run" below was seen in that running app. I also ran `me-context.e2e.test.ts` with `env.test.ts` (18 of 18) and `lib/nav.test.ts` with `lib/context.test.ts` (18 of 18). I did not rerun the full `pnpm run ci` or the full `pnpm e2e`; the ledger's "52 of 52" is taken from the ledger. The stack and its database were removed afterwards.

One suspicion I tested and dropped: that the scan input's new "focus went nowhere" rule would fight an open Select for focus. It does not; the Select keeps focus and the keyboard still picks an option.

## Summary

Slice 3 adds `GET /api/v1/me/context`, the nav table with its route guard, the shell (sidebar, rail, slide over, client switcher, user menu), the placeholder pages, and moves the remaining pages onto the components. The server side is sound: the endpoint runs in the caller's scope, the two org test covers all six roles, and the cookie is never read as authority. The problems are in the browser. Data fetched for one signed in user is kept in a cache that outlives sign out, so the next person to sign in on the same tab is shown the previous user's clients and users (run and seen: a client admin saw another client's name and the staff list). The Retry button on the error page does nothing, and the User management page scrolls sideways at 390 px and at 768 px, which AC-22 forbids.

## Blockers

### 🔴 The next user on the same tab is shown the previous user's clients and users, `apps/web/components/shell/user-menu.tsx:31`

**Problem**: the TanStack Query client is made once in the root `Providers` (`apps/web/app/providers.tsx:18`) and lives as long as the tab. This slice is the first to put real user data in it, under keys that do not name the user: `["me-context"]` (`components/shell/client-switcher.tsx:41`), `["users", cursor]` (`app/(app)/users/users-list.tsx:30`), `["invites", cursor]` and `["invite-options"]` (`app/(app)/users/invites/invites-manager.tsx:62,68`). Sign out (`user-menu.tsx:31-36`, `app/sign-out-button.tsx:11-16`) and sign in (`app/sign-in/page.tsx:32`, `app/sign-in/code/page.tsx:34`, `app/invite/page.tsx:50`) are all soft navigations (`router.replace` plus `router.refresh`), so the client and its cache survive both. Nothing clears it. A cached answer is painted at once for whoever mounts the same key, and stays until that user's own answer arrives. Before this slice these pages kept their rows in component state, so this is new.

Run against the built app: the admin opened User management and signed out from the user menu; the client admin (scoped to Acme Tees only) then signed in on the same tab. With the client admin's own answers held back, the switcher read "All clients" with a menu listing "Acme Tees" and "Bolt Goods", and the users table listed the operator and the owner with their email addresses. Once the answers were let through, the switcher read "Acme Tees" with no menu and the table showed one row.

**Why it matters**: this breaks rules 8 and 9 in `CLAUDE.md` (a client user sees only their own data) in the browser, even though the API is correct. The limits, stated plainly: it needs the same tab with no reload, within five minutes of the earlier user leaving the page (the default cache time), and it lasts as long as the new user's request takes, so usually a fraction of a second, longer on a slow link, and for as long as a request hangs. That is exactly the shared warehouse station the spec plans for: an operator who signs in after a supervisor is shown the supervisor's wider client list. The earlier user's answers also stay readable in the page's memory for those five minutes. A session that ends by expiry takes the same path, with no sign out handler involved.

**Suggested fix**: make the cache belong to one signed in user, so no path can cross it. The simplest sure way is to create the query client inside the app area (in `AppShell` or the `(app)` layout, per mount or keyed by `me.id`), since every route to a new user passes through pages outside it. Clearing the cache in the two sign out handlers alone is not enough, because expiry skips them; if you prefer clearing, clear on every successful sign in too (the three pages above), or make sign in and sign out full page loads. Add an e2e that signs one user out and another in without `page.goto`, holds `/api/v1/me/context` and `/api/v1/users` back with `page.route`, and asserts the first user's rows are not on screen.

## Major

### 🟠 Retry on the error page does nothing, `apps/web/app/error.tsx:14`

**Problem**: both error screens (`app/error.tsx:10,14` and `app/(app)/error.tsx:7,10`) wire the button to `reset`. In the installed Next (16.5.3) `reset` clears the error and renders the same children again "without re-fetching the contents"; the docs in `node_modules/next/dist/docs/app/api-reference/file-conventions/error.md` say to use the `retry` prop for a new fetch (stable since 16.3). The failure here is a server fetch of `/me`, so rendering the same failed result again shows the same error.

Run against the built app: signed in, API stopped, `/orders` answered 500 with "The app could not be loaded". API started again and healthy. Retry clicked three times: zero network requests, the error page stayed. A browser reload then loaded Orders.

**Why it matters**: AC-23 asks for "an error page with Retry". The button is there but cannot succeed, and the ledger's evidence for AC-23 only shows that the page and the button appear. Every API restart or deploy that a user hits leaves them on a page whose one action is dead, and the same will be true for every later page that throws on the server.

**Suggested fix**: take `retry` from the error props in both files and pass it to `ErrorState`. Add a browser test that proves recovery (stop the API, load a page, start the API, click Retry, expect the page), since `page.route` cannot fake a server side failure.

### 🟠 User management scrolls the whole page sideways at 390 px and at 768 px, `apps/web/app/(app)/users/users-list.tsx:68`

**Problem**: the Actions column's header is `<span className="sr-only">Actions</span>` (`users-list.tsx:68`, `invites/invites-manager.tsx:148`). `sr-only` is absolutely positioned, and the table's scroll box (`components/app/data-table.tsx:158`, `overflow-x-auto`) is not a positioned element, so the span is not clipped by the box. When the table is wider than its box, the span sits past the window's edge and widens the document.

Measured as the admin: at 390 px `/users` has a document width of 615 and `/users/invites` 430; at 768 px `/users` has 871. The only element past the window at 768 px is `SPAN.sr-only "Actions"` with its right edge at 871. At 1024 px both pages fit.

**Why it matters**: AC-22 says no page scrolls sideways from 768 px up, and below it a wide table scrolls inside its own sheet while the page does not. The two pages with a real table fail it, at the tablet width the owner asked to be fully designed. The ledger marks AC-22 as passing because it measured `/`, `/orders`, `/inventory`, `/settings` and `/design-system`, none of which has this header. Every later table with a hidden header label, and the selection checkbox's hidden input, will do the same.

**Suggested fix**: make the scroll box in `DataTable` a positioned element (`relative`) so it contains and clips absolutely positioned children; that fixes every table at once. Extend the width check in `e2e/shell.spec.ts` to `/users` and `/users/invites` as the admin at 390 and 768 px.

## Minor

### 🟡 A failed sign out looks like a successful one, `apps/web/components/shell/user-menu.tsx:32`

**Problem**: the sign out call's failure is swallowed (`.catch(() => undefined)`), then the pick is cleared and the browser goes to `/sign-in`. Run: with `/api/auth/sign-out` blocked, the page showed the sign in form, and opening `/` afterwards showed Overview, still signed in as the same user. The pattern was already in `app/sign-out-button.tsx:12`; this slice copies it into the user menu, which is now the main way out.
**Why it matters**: on a shared station with patchy wifi, a user who believes they signed out leaves a live session for the next person.
**Suggested fix**: on failure stay where you are and show an error toast ("Could not sign out. Try again."); navigate only when the call succeeded. Put the logic in one helper used by both buttons.

### 🟡 A malformed `pns_client` cookie takes the whole app down, `apps/web/lib/context.ts:61`

**Problem**: `readCookie` calls `decodeURIComponent` with no guard. Run: with `pns_client=%E0%A4%A` set, `/` rendered "The app could not be loaded" with no sidebar, on every load, and Retry cannot help.
**Why it matters**: the spec says the stored value "falls back to no selection" when it is not usable. A bad value should be ignored, not fatal; the user cannot reach the menu to sign out and clear it.
**Suggested fix**: catch the decode error and return null (and unit test `readCookie` and `writeClientCookie`, which have no test today).

### 🟡 The slide over stays open and unseen when the window grows past 768 px, `apps/web/components/shell/app-shell.tsx:71`

**Problem**: the dialog's content and overlay are hidden with `md:hidden`, but its open state is not tied to the width. Run: menu opened at 744 px, window resized to 1133 px (a tablet turned on its side): the dialog was still open with `display: none`, the body had `pointer-events: none`, the shell was `aria-hidden` (a screen reader found no nav links), and the first click on a sidebar link was swallowed; the second worked.
**Why it matters**: a dead first tap, and a page that is empty to assistive technology until something is pressed.
**Suggested fix**: close the menu when the `(min-width: 768px)` media query starts to match.

### 🟡 Grey text drops to 4.35 to 1 while the pointer is over the user menu or the switcher, `apps/web/components/shell/user-menu.tsx:42`

**Problem**: both triggers take `hover:bg-sidebar-accent` (`#e8e8e8`) and hold 12 px `text-muted-foreground` text (`#6b6b6b`): the role label (`user-menu.tsx:62`) and the warehouse line (`client-switcher.tsx:64`). Measured on hover in light mode: `rgb(107, 107, 107)` on `rgb(232, 232, 232)`, 4.35 to 1. Dark mode is fine.
**Why it matters**: under the 4.5 to 1 bar of AC-3 for small text. The contrast test does not list this pair and axe does not hover, so nothing catches it.
**Suggested fix**: use the foreground colour for those lines on hover, or a slightly lighter hover fill; add `--muted-foreground` on `--sidebar-accent` to the contrast pairs.

### 🟡 `pns_client` is written without `Secure`, `apps/web/lib/context.ts:68`

**Problem**: the spec's data model gives the cookie as `Path=/`, `SameSite=Lax`, one year, "`Secure` on https". `writeClientCookie` never adds `Secure`. The rail cookie (`app-shell.tsx:34`) is written the same way.
**Why it matters**: small, since it is not a credential, but it is a stated attribute and a client id would travel on a plain http request to the same host.
**Suggested fix**: add `; secure` when `location.protocol` is `https:`, in one shared cookie writer.

### 🟡 Three build decisions differ from the spec and are written down only in `design.md` and the ledger, `apps/web/app/(app)/design-system/loading.tsx:9`

**Problem**: (1) AC-23 says a `loading` screen exists for the app area; the only one is under `/design-system`, which does not exist in production, so production has no loading screen at all. The reason given (a loading screen makes a guarded page's not found answer 200) is sound. (2) The spec says "no new environment variable"; `PUBLIC_RATE_LIMIT_MAX` is new (`apps/api/src/config/env.ts:43`), in a two key path. (3) The spec says to keep the shadcn sidebar cookie's name; the shell writes `pns_sidebar` (`apps/web/lib/shell.ts:7`).
**Why it matters**: each is defensible, but the spec is the contract and the owner decides its changes (`CLAUDE.md`: "If the spec is silent or conflicts with the task, ask"). A reader of AC-23 will believe a loading screen ships.
**Suggested fix**: get the owner's yes and amend the spec (AC-23, Configuration required, the data model row), or record them in an ADR.

### 🟡 Every unknown path, the favicon included, now runs the app layout, `apps/web/app/(app)/[...missing]/page.tsx:4`

**Problem**: the catch all sits under the app layout, and there is no `favicon.ico`, `icon` or `robots.txt`. Run: signed out, `/favicon.ico` and `/robots.txt` answer 307 to `/sign-in`; signed in, `/favicon.ico` answers a 12 KB HTML 404. Each one costs a `/api/v1/me` call from the web server.
**Why it matters**: every page view asks for the favicon, so each costs a second `/me` round trip and a session lookup; scanners probing paths do the same, and a signed out visitor never sees a 404.
**Suggested fix**: add `app/icon.svg` (or a favicon) and a `robots.txt`; consider a plain root `not-found` for signed out visitors.

### 🟡 Reset two factor and Revoke act on one click with only a toast, `apps/web/app/(app)/users/users-list.tsx:72`

**Problem**: AC-10 says a destructive change is confirmed in a dialog, never a toast. "Reset two factor" (`users-list.tsx:72`), "Revoke" and "Resend" (which kills the old link; `invites/invites-manager.tsx:155-160`) fire at once. The behaviour is older than this slice, but AC-21 moved these pages onto the new components and `ConfirmDialog` now exists.
**Why it matters**: one slip removes a colleague's second factor or their invite.
**Suggested fix**: wrap Reset two factor and Revoke in `ConfirmDialog` (danger variant, action named on the button), or have the owner rule them out of AC-10 in the spec.

### 🟡 Test gaps left by this slice, `apps/web/e2e/shell.spec.ts:247`

**Problem**: beyond the tests asked for under the blocker and the two majors: the spec's own critical scenario for the rail ("the tile's tooltip names the client and a click opens the client menu") has no test (I ran it by hand; it works and axe is clean in the rail for both switcher shapes); the skip link test checks the URL ends in `#content`, not that focus is on `main` (`shell.spec.ts:253`; focus does land there); the `/me` failure page is checked by hand only; `requireNav`'s tab action branch (`lib/server-api.ts:50`) and `readCookie` and `writeClientCookie` have no test; axe never scans the rail.
**Why it matters**: these are the paths where the three larger findings hid.
**Suggested fix**: add the rail tile test and an axe pass in the rail, assert `main#content` is focused, and unit test the cookie helpers.

## Nits

- ⚪ `apps/web/components/shell/client-switcher.tsx:135`, "500" is typed into the sentence; use `ME_CONTEXT_MAX_CLIENTS`.
- ⚪ `apps/web/app/(app)/page.tsx:4`, Overview does not call `requireNav("overview")`, though the spec says each page under the shell calls the helper; harmless today because every role holds `me.read`.
- ⚪ `apps/web/app/sign-out-button.tsx:11`, the same sign out steps live here and in `user-menu.tsx:31`; one helper.
- ⚪ `apps/api/src/config/env.ts:61`, the "tests only" guard keys on `DEPLOY_ENV`, which defaults to `development`; a host that forgets `DEPLOY_ENV` accepts the raised limit.
- ⚪ `apps/api/src/auth/me-context.e2e.test.ts:199`, the last test adds 498 clients to the shared org, so any test added after it sees a different fixture; give it its own org or say so in a comment.
- ⚪ `apps/web/components/shell/client-switcher.tsx:98`, the one client tile in the rail is a focusable `div` with no role; fine for the tooltip, but a screen reader hears text with no hint of what it is.
- ⚪ `packages/db/src/seed.ts:15` (not in this diff), the seeded warehouse is named "Pack and Ship", so the old spelling shows right under the "Pack&Ship" mark in the sidebar (see `shell-light.png`); the two factor issuer in `apps/api/src/auth/auth.ts:330` has the old spelling too.

## Strengths

- `GET /api/v1/me/context` is tight: `@Can("clients.read")`, no two factor exemption, runs in `withScope` with an explicit org filter on top of row level security, never reads request input, checks no role string, returns a strict Zod shape of id, code and name only, and parses its own output.
- The integration test is the real thing: two orgs, all six roles, both archive marks on clients and warehouses, the empty warehouse, the forged cookie against `/me` and `/me/context`, the 401 and the two factor 403, the 500 cap on both sides of the edge, and a count of audit and outbox rows to prove a read writes nothing.
- One nav table drives the sidebar, the guard and the placeholders, and the matrix test pins it from `permissionsFor`, so the three cannot drift. It matches the spec's table row for row.
- The 404 status for hidden pages was noticed, explained and tested, and the reason for the `lib/shell.ts` constant is written where the next person will trip on it.
- The layout sends only name, email, role and permissions to the browser, and the legacy CSS block and `app/ui.tsx` are fully gone with no stray class left behind.
- The verify ledger is honest about what was found and fixed during the build.

## Test coverage

Configured (Vitest, Testcontainers, Playwright). Well covered: the endpoint (9 integration tests), the nav matrix and active item rule, the switcher's label rules, the six role sidebar read on real accounts, the hidden URL 404s, the rail with reload, the slide over, the context failure with Retry, and the env rule for the new setting. Not covered, and each hid a defect: two users on one tab (blocker), recovery from the error page (major), page width on the pages that have a table (major), the failed sign out, a bad cookie value, and a window that grows with the menu open. The remaining gaps are listed in the last minor finding.

## Resolution

Fixed by the author on the same branch, 21 Dec 2026. `pnpm run ci` (web 317, api 134, db 67, worker 23) and `pnpm e2e` (55 of 55) green after the fixes.

| Finding | Outcome | Where, and the test that holds it |
| --- | --- | --- |
| Blocker: query cache outlives sign out | Fixed, two layers | `lib/sign-out.ts` (the only sign out) drops the cache, clears the pick and loads `/sign-in` with a full page load; the `(app)` layout wraps the shell in `UserQueryScope` keyed on `me.id`, so a different user gets a fresh cache even without a sign out. e2e "the next person on the same tab never sees the last one's data": admin loads both clients and the team, signs out, the Acme client admin signs in on the same tab; a MutationObserver records that "Bolt Goods", "All clients" and the operator's email never appear |
| Major: Retry does not fetch again | Fixed | both error pages reload the page on Retry (`window.location.reload()`). Live: API stopped, `/orders` showed the error page, API restarted, one Retry showed Orders |
| Major: tables widen the page | Fixed | the table's scroll box is `relative`, so the `sr-only` header stays inside it (`components/app/data-table.tsx`). e2e "tables on real pages scroll inside their box": `/users` and `/users/invites` at 390 and 768 px, `scrollWidth` within the width |
| Minor: failed sign out | Fixed | `useSignOut` stays put with "Could not sign out. Try again." unless the server confirms; both buttons use it |
| Minor: malformed `pns_client` | Fixed | `readCookie` returns null on a decode error; `lib/context.test.ts` "a malformed value is no selection" |
| Minor: slide over stays open past 768 px | Fixed | `app-shell.tsx` closes it when `(min-width: 768px)` starts to match. e2e slide over test: open at 390, resize to 1133, the dialog is gone and the sidebar links are visible |
| Minor: hover contrast | Fixed | the role and warehouse lines turn `text-sidebar-foreground` on the trigger's hover (`group-hover`), so the pair is no longer shown |
| Minor: no `Secure` | Fixed | one `writeCookie` adds `secure` on https, used for `pns_client` and `pns_sidebar`; unit tested |
| Minor: three spec deviations | Recorded | spec 0008 "Build amendments" A1 (loading screen only on unguarded pages), A2 (`PUBLIC_RATE_LIMIT_MAX`, test only), A3 (`pns_sidebar`); AC-23, the data model row and Configuration updated. Taken on the owner's standing "go with the recommended answer"; the owner can overrule |
| Minor: unknown paths run the app layout | Fixed in part | `app/icon.svg` (Next adds the icon link, so browsers stop asking for `/favicon.ico`) and `app/robots.ts` (disallow all) are routes of their own. Other unknown paths still go through the guard, by design: a signed out visitor is sent to sign in rather than told what exists |
| Minor: Reset two factor and Revoke on one click | Fixed | both in `ConfirmDialog` (danger, action named, failure stays in the dialog). Resend stays one click: it sends a fresh link, the person loses nothing. e2e "resetting someone's two factor is confirmed in a dialog first" |
| Minor: test gaps | Fixed | rail tile tooltip and menu plus an axe scan in the rail (rail test); skip link asserts `main#content` is focused; cookie helpers unit tested; the `/me` failure page checked live (a browser test cannot stop the shared API mid run) |
| Nit: 500 typed in | Fixed | `ME_CONTEXT_MAX_CLIENTS` |
| Nit: Overview without `requireNav` | Fixed | `requireNav("overview")` |
| Nit: two sign out copies | Fixed | one `useSignOut` |
| Nit: guard keys on `DEPLOY_ENV` | Kept | the e2e stack runs with `NODE_ENV=production` and no `DEPLOY_ENV`, so the guard cannot key on `NODE_ENV`; staging and production always set `DEPLOY_ENV` (`deployEnvIssues`) |
| Nit: 498 clients added to the shared org | Fixed | comment: keep the test last |
| Nit: rail tile with no role | Fixed | the one client tile in the rail is `role="group"` named "Client: …" |
| Nit: "Pack and Ship" in seed and issuer | Left | outside this diff; the seeded warehouse name is made up data, and the two factor issuer name changes what authenticator apps show for existing enrolments, so it waits for the owner |
