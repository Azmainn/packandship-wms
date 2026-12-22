# Review, local/audit-4-all (local/audit-4..5fbfdcb), 2026-12-22

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6, per the commit trailers)
**Scope**: 62 files, 10 commits, `local/audit-4..local/audit-4-all`: the web half of Phase 0 audit PR 4 ("patterns Phase 1 will copy") and the place where it meets the server half (the web parses the API's answers with the shapes in `@pns/shared`). The server half (`origin/main..local/audit-4`) is another reviewer's; I read it only where the two meet. Checked against the work list `docs/reviews/2026-12-22-phase-0-audit.md`, the audit reports beside it (OW-3, FW-10, OW-11, FW-1, OW-12, OW-13, FW-9, FW-4, FW-5, OW-22, FW-12, OW-15, OW-16, FB-16), `CLAUDE.md`, `AGENTS.md`, `design.md` and spec 0008.
**Verdict**: Changes requested (one major, no blocker)

## Summary

The change does what the work list says, in small commits that sit in the right place: one `usePagedList` in place of four copies, a failed refresh that keeps the rows, a real link in the first cell of a clickable row, role lists from the domain, one browser entry for `@pns/domain` with a lint rule and a bundle check, and the web reading `/me`, users and invites with the same shapes the API answers with. No rule in `CLAUDE.md` is broken: no ledger, status, saga, pricing or migration code is touched, there is no new endpoint, and nothing more reaches a role or a client than before. Accessibility is better than before, not worse.

One thing should be settled before Phase 1 copies it. The web now reads every shared shape strictly, `/me` included, so any field, role or status the API adds makes a web app (or an open tab) of the commit before it fail. The same file already says a web older than the API must not fail, and then applies that to one field only. Six minors follow; the ones that matter most for Phase 1 are that `usePagedList` keeps its page when the list's key changes, and that nothing in the repository yet shows the idempotency key going from `ConfirmDialog` into `api()`.

## What I ran

- `pnpm --filter @pns/web exec vitest run`: 19 files, 375 tests, all pass.
- `pnpm --filter @pns/web exec tsc -p tsconfig.json --noEmit`: exit 0.
- `pnpm exec eslint apps/web packages/shared packages/domain --max-warnings 0`: exit 0. `pnpm knip`: no finding.
- The lint rule, with samples piped in under a web file's name (nothing written): a value import or a re-export from `@pns/domain` or `@pns/shared` is refused; a type import passes; `import { meSchema } from "@pns/shared/index"` and `import("@pns/domain")` pass (M3).
- The built browser chunks in `apps/web/.next/static/chunks` (built 16:58, after the last commit at 16:54): `suggestClientCode`, `roleKind` and `inviteListSchema` are there; `permissionsFor`, `audit.read`, `maskShipTo`, `auth.sign_in`, `DEPLOY_ENVS`, `parseEnv` and `system.noop` are in none. So FW-4 holds on this build, for both packages.
- `meSchema` and `userListSchema` from the built `@pns/shared/users`, in Node: the answer as it is today parses; the same answer with one more field, a role the web does not know, or a user status it does not know, does not (A1).
- Read: Next 16.5.3's `Link` type (`onNavigate` exists), `render.yaml` (the API and the web are two services, each deployed by itself), the API's error filter and health controller (a `503` from the health check keeps its own body, which `loadHealth` relies on).
- Not run: `pnpm e2e` (the caller reports the full run passed on this commit, and the lock is shared), the API's tests, the Docker images. I did not try Safari (N1). There is no `-verify.md` file for this branch.

## Is each finding closed?

| Finding | Closed? | Note |
|---|---|---|
| OW-3, FW-10 | Yes | Users, invites, clients and the showcase all use `usePagedList`; `StoresClients` and `YourClients` are one `ClientsPanel`; `listState` and `pageUrl` are pure and tested. See M1 |
| OW-11 | Yes, for what it named | Lists and the switcher keep what they loaded; a note and Retry sit above the rows. The detail drawer still lets an error replace loaded data, and a list keeps its rows on any error (M5) |
| FW-1 | Half | `api()` can send the key and has a test. No caller sends it, and every `onConfirm` in the repository still drops it (M2) |
| OW-12, FW-9 | Yes | `ROLES`, `CLIENT_ROLES`, `roleKind` from `@pns/domain/browser`; `ROLE_LABELS` is `Record<Role, string>`. The role order, and so the form's default role, is unchanged |
| OW-13, FB-16 (web side) | Yes | The web parses `/me`, `/users`, `/invites` and `/invites/options` with `@pns/shared/users`, enums included. The cost of doing it strictly is A1 |
| FW-4 | Yes | `@pns/domain/browser`, the lint rule, the bundle check. Three small gaps (M3) |
| FW-5, OW-22 | Yes | The first cell is a link with a real address; the row takes no focus; a click on a control, or in a dialog opened from a cell, no longer opens the row; focus returns to the link. Unit, static markup and browser tests cover it |
| FW-12 | Yes for the code | `useQuery` and `api()`, the schema in `lib/`, `AGENTS.md` updated. The question for the owner was dropped (M4) |
| OW-15 | Yes | No query retries by itself; `signOut` is a plain function; `/account/security` holds no query, so it needs no cache (I checked every `useQuery` and `useQueryClient` caller) |
| OW-16 | Yes | One overlay class, one dialog panel, one `reloadPage`, one `LocalDate`, `ME_CONTEXT_KEY` in `lib/context.ts`, the password limits in `@pns/shared` for the form and the server |

Behaviour, accessibility and visibility: nothing changed that should not have. The invite form's roles and default are the same. Names in the first cell of the clients table are now underlined links, which is what `design.md` asks of a link. The stale note is a `status` region with its own Retry, before the table for the keyboard. Nothing new is sent to the browser: the layout still passes only name, email, role and permissions, and the browser entry of the domain holds roles and the client code rule, not the policy table.

## Major

### A1. The web fails on any field, role or status the API adds, `/me` included, `packages/shared/src/users.ts:16`, `apps/web/lib/server-api.ts:34`

**Problem**: Every shape in `@pns/shared/users` is a `z.strictObject` with enums for `role`, `status` and `kind`, and the web now parses with them (before this change its own schemas for `/me`, users and invites were loose). The file's own comment at line 24 says "a web app older than the API must not fail on a new one", and loosens `permissions` for that reason, but the strict objects and the enums around it fail in exactly that case. I checked: today's `/me` answer parses; with one more field, or a role or user status the web does not know, it does not. The last commit of the branch shows the same thing from the other side: a made up invite with one extra field (`createdAt`) had to be corrected before the list would load.

**Why it matters**: Strictness protects on the API's side, where an extra field fails before it leaves the server. On the web's side the data has already arrived, so it protects nothing and only makes the two apps break together:
- `render.yaml` deploys the API and the web as two services. For the minutes in which one is new and the other is not, a `/me` that gained a field makes `requireMe` throw for every signed in page ("The app could not be loaded", and Retry reloads into the same failure).
- A tab left open on a station keeps its old JavaScript. After a deploy that adds a field to a list, its next page or refresh fails with "Something went wrong. Try again.", and Retry can't work until someone reloads. This happens on the one container staging too.
- Phase 1 adds fields to answers all the time, and will copy this pattern for orders, stock and money.
It also weakened the API's own check a little: `permissions` went from the list of known actions to any string, in the one schema both sides share, to suit the web.

**Suggested fix**: Decide it once and write it down (an ADR or a line in `AGENTS.md`), then make the code agree. Either (a) keep the API strict and let the web be tolerant: build each shape so the API gets the strict object and the web gets one that drops unknown fields (nested objects too), and show a role or status it does not know as it is, which `roleLabel` already does; then `permissions` can go back to the known actions on the API's side. Or (b) keep both strict on purpose, say that the two apps ship together and an open tab must reload, and make a failed parse say so ("This page is out of date. Reload.") instead of offering a Retry that can't work. With (b) the comment on `permissions` should go, because it promises something the file does not do.

## Minor

### M1. `usePagedList` keeps its page when the list's key changes, `apps/web/lib/paged-list.ts:40`

**Problem**: The cursors are plain state and never reset. A list whose `queryKey` changes (a filter, a view, the picked client) keeps the cursor of the old list and sends it with the new one. The showcase avoids this by remounting the list with `key={view|filters|mode}` (`showcase-orders.tsx:387`), but nothing says that this is required: not the hook's comment, not `design.md`, not `AGENTS.md`. The four real lists have no filter, so nothing is wrong today.

**Why it matters**: The Orders list is the first with filters. A change of filter on page 2 or later, without the remount, shows the rows after the old cursor: the newest rows are skipped with no sign of it. OW-3 was rated major because every list would copy "the easily forgotten effect"; this is the same kind of thing left in the new hook.

**Suggested fix**: Reset inside the hook when `queryKey` changes (keep the cursors together with the key they belong to, and start again at the first page when it differs), with a unit test. Failing that, say in the hook's comment and in `design.md` that a list with filters must be remounted with a `key`.

### M2. FW-1 is half closed: nothing shows the key reaching `api()`, `apps/web/app/(app)/users/users-list.tsx:55`

**Problem**: `api()` can send `idempotencyKey` and a test proves the header. But all five `onConfirm` handlers in the repository (`users-list.tsx:55`, `invites-manager.tsx:181`, three in the showcase; `showcase-orders.tsx:140` only has a comment) still take no argument, which is what FW-1 was about: "the only examples a Phase 1 developer can copy show the key being thrown away". The API reads no such header yet, so the name `idempotency-key` is the web's choice alone. The work list is honest about it ("No caller yet").

**Why it matters**: Rules 2 and 5 hang on this for the first void, adjustment or label button. The wiring that will be copied is still the one that drops the key.

**Suggested fix**: Make one example show it: the showcase's "Cancel orders" (or "Void label") takes the key and passes it to a made up command, with a browser test that a retry sends the same key and the next opening a new one. Keep the row in the work list open, or name the open half, until the first server command reads the header (the handoff already lists `Idempotency-Key` on `POST /invites`).

### M3. Three ways past the browser boundary, `eslint.config.ts:91`, `packages/shared/package.json:12`, `apps/web/e2e/bundle.spec.ts:9`

**Problem**:
- The lint rule names the two package roots exactly. `@pns/shared/index` resolves to the whole package through the new `./*` export and passes lint (I tried it), as does a dynamic `import("@pns/domain")`.
- "A file of `@pns/shared` the web uses imports domain values from `@pns/domain/browser`" is a sentence in `AGENTS.md` and a comment in `users.ts`. No lint rule covers `packages/shared`, so a root import there is caught only by the browser suite, late.
- The bundle check looks for one name, `permissionsFor`, which stands for the root of the package. It would not see pricing that came in through `browser.ts` itself (a re-export of a helper whose file imports the markup code).

**Why it matters**: Rule 8 is one of the rules that must never be broken, and Phase 2 puts pricing in this package. Today's build is clean; the guard should not depend on one name and on people remembering.

**Suggested fix**: Refuse `@pns/shared/index` (a pattern in the rule, or list the files in `exports` in place of `./*`). Add the same restriction for value imports of the `@pns/domain` root in `packages/shared/src`, which costs the server nothing. Next to `boundary.test.ts`, add a unit test that follows the relative imports of `browser.ts` and compares the files reached with a short allow list; when pricing lands, add one of its names to `bundle.spec.ts`.

### M4. The owner question in FW-12 was dropped, `docs/reviews/2026-12-22-phase-0-audit.md:91`

**Problem**: FW-12 had three parts. Two are done. The third, also raised by the other web audit ("it shows service internals to client users too"), was to ask the owner whether client users should see the health status on Overview. The work list says "done" for the whole row, and neither it nor `docs/handoff.md` records the question.

**Why it matters**: It is a role visibility question (not cost or margin, so no rule is broken), and it will be lost when Phase 1 builds the real Overview.

**Suggested fix**: Add it to the open items in `docs/handoff.md` or to the work list as an owner question.

### M5. "Loaded data wins" is not one rule yet, `apps/web/lib/paged-list.ts:17`, `apps/web/lib/clients.ts:56`

**Problem**: Lists and the switcher now keep what they loaded on any error. The detail drawer does the opposite: `drawerStateOf` checks `isError` first, so a failed refresh of a client already in the cache (open the same drawer twice with the API down in between) replaces the detail with the error. And `listState` does not look at what the error was: a refresh answered `403` or `404` ("not yours any more") keeps the old rows on screen the same way a network failure does.

**Why it matters**: Phase 1's order drawer and order list copy these two functions. For a drawer that leads to an action, an error may well be the better choice than stale data, and a `404` must keep reading as "not available"; but then that is a decision, and it should be written where the next list and drawer will find it. Nothing leaks today: the rows were already sent to that browser, and a session that ended goes to sign in.

**Suggested fix**: State the rule in `design.md` (for example: a failure with no answer, a timeout or a `5xx` keeps what is loaded and says so; an answer that says "not yours" or "gone" replaces it) and make `listState` and `drawerStateOf` follow it, each with a test.

### M6. The work list marks PR 4 "done" where its own key says "fixed", `docs/reviews/2026-12-22-phase-0-audit.md:83`

**Problem**: The status key at the top defines `done` as "(PR 3)" and `fixed` as "in this branch, with a test where one is possible". The PR 4 rows all say `done` and do not say which have a test.

**Why it matters**: The file is the one work list; PR 5 picks up "missing and weak tests" from it. FW-1 (no caller) and FW-12 (question open) read as finished.

**Suggested fix**: Use `fixed, tested` as PR 1 and PR 2 do, and mark FW-1 and FW-12 as part done with what is left.

## Nits

- N1. `apps/web/components/app/data-table.tsx:300`: a click on a plain cell focuses the link before the drawer opens, so focus returns there. A click on the link itself relies on the browser to focus it; Safari does not focus a link on a mouse click, so there the focus would go nowhere when the drawer closes. I could not try it. Focusing the link in its own handler makes both paths the same.
- N2. `apps/web/lib/paged-list.ts:31`: no `enabled` and a fixed page size of 50. The showcase works round the first with a promise that never settles (`showcase-orders.tsx:52`), which TanStack Query can't garbage collect. A list that must wait for something (a picked client) will need the option.
- N3. `apps/web/app/(app)/users/invites/invites-manager.tsx:207`: `value as Role`. `roles.find((r) => r === value)` narrows without a cast, as `invitePrefill` now does.
- N4. `AGENTS.md:34` still points at `apps/web/lib/health.ts` as the example of parsing an answer. The pattern to copy is now a shared shape (`@pns/shared/users`, `@pns/shared/clients`); health is the one answer with a web only schema.
- N5. `apps/web/lib/nav.ts:112`: "An unknown role is shown as is" can't happen while `/me` and the lists parse `role` as an enum. It becomes true again under A1 (a).
- N6. `packages/shared/src/users.ts:12`: the password limits sit in the file of answer shapes, under a comment about `/me`, users and invites. Fine for two constants; give them their own file when a third rule joins them.

## Strengths

- `usePagedList` is smaller than any one of the four copies it replaces, has no effect to forget, and its two decisions (`listState`, `pageUrl`) are pure functions with tests. `{...list}` onto `DataTable` is an easy pattern to copy correctly.
- The row link is done properly: a real address that opens in a new tab, `onNavigate` so only the URL changes, no focus stop on the row, and `opensRow` as a pure, tested rule that also handles a dialog opened from a cell.
- The bundle check has a control (`suggestClientCode` must be found), so it can't pass because names were mangled.
- `switcherState` moved a ternary out of a component into a tested function, the same way the list did.
- `@pns/domain` now has an `exports` map, so a deep import of the policy table fails to resolve at all.
- The work list says "No caller yet" for the idempotency key instead of claiming more.

## Test coverage

Covered: `listState` and `pageUrl` (unit); the idempotency header (unit); `switcherState` (unit); `loadHealth` on a `503` and on a non JSON answer (unit); `opensRow` (unit); the link in the first cell and the stale note (static markup); the link, focus return, paging and the stale note with Retry (browser); the bundle (browser suite, on the real build). Role lists are now checked by the compiler.

Not covered: the cursor stack of `usePagedList` when the key changes (M1); a retry that sends the same key (M2, nothing to test yet); the lint rule's gaps (M3); a click on a control inside a row with a drawer, in the browser (the unit test covers the decision; no table has both yet); opening a row's address in a new tab (the test checks the `href`, and the drawer opened from a link is tested elsewhere). No new endpoint, so no new isolation or role test is owed by this half.

## What was done (author, 22 Dec 2026)

- **A1** fixed: answers are plain `z.object` shapes. The API still drops every field a shape does not name, and an older web ignores a new one. A new role or status must reach the web first; that is written in `packages/shared/src/users.ts` and `AGENTS.md`.
- **M1** fixed in the hook: a new `queryKey` starts at page one. The showcase no longer remounts its list, and its browser test proves it.
- **M2** fixed as far as it can be: the showcase passes the dialog's key on, and a browser test checks one key per opening. The work list says the API's half is left for the first money or stock command.
- **M3** fixed: `@pns/shared/index` is closed, a lint rule covers `packages/shared`, and a test in `packages/domain` lists every name that may reach the browser.
- **M4** fixed: the owner question is in the work list.
- **M5** fixed: one rule, `keepsLoaded`, for lists and the drawer. Loaded data stays unless the answer is 403 or 404.
- **M6** fixed: the key now says what `done` means; FW-1 and FW-12 say what is open.
- **Nits**: N1, N3, N4 and N5 fixed (N1 not tried in Safari). N2 and N6 left.
