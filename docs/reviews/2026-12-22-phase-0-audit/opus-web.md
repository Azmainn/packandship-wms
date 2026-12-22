# Phase 0 audit: web (apps/web, design.md, design-refs, web docs)

HEAD c46f6c4. Read only audit: everything below was traced by reading source and grepping. Nothing was run, built or tested, so runtime effects are deduced from code unless said otherwise.
Paths are relative to `apps/web/` unless they start at the repo root. Size: S under 1 h, M half a day, L a day or more.

Summary: no blockers. 4 major, 18 minor, 5 nit. The base is sound; the majors are things Phase 1 would copy or build on.

## Major

### OW-1 🟠 Table cells are remounted whenever the parent renders with new columns
- **Where:** `components/app/data-table.tsx:101-112`; `app/(app)/users/users-list.tsx:50`; `app/(app)/users/invites/invites-manager.tsx:168`.
- **Wrong:** the `useMemo` depends on `columns`, and both callers build `columns` inline, so each render makes new `cell` functions. TanStack's `FlexRender` treats a function `cell` as a component type (`node_modules/@tanstack/react-table/dist/FlexRender.js`: `isReactComponent(Comp) ? React.createElement(Comp, props)`). A new type makes React unmount the old cell and mount a new one.
- **Effect:** all cell state goes: an open ConfirmDialog, keyboard focus, and later any input or menu in a row. Today, picking a role or ticking a client in the invite form remounts every invite row. Current harm is small; an Orders grid with menus and row progress would lose state and focus.
- **Fix:** in DataTable render `columns.map((c) => c.cell(row.original))` directly, not through FlexRender. That fixes every caller, and leaves TanStack Table doing only row ids. If it is kept (specs 0001/0008 name it), keep it for the row model. Add a browser test: open a row's dialog, cause a parent render, dialog stays open.
- **Size / risk:** S, low.

### OW-2 🟠 A session that ends while a page is open is never handled in the browser
- **Where:** `lib/api.ts:40-48`; the only `401` check in the web app is `lib/server-api.ts:30`.
- **Wrong:** API answers `401 UNAUTHENTICATED` or `SESSION_EXPIRED` (`apps/api/src/auth/session.guard.ts:21-23`). Browser calls just throw, so a list, drawer or form shows an error with a Retry that can't succeed until the user navigates or reloads. Staff sessions last 12 hours, so this happens every shift.
- **Fix:** one handler: a QueryCache and MutationCache `onError`, or `api()` itself for `/api/v1/*`, that sends those codes to `/sign-in`. Exclude `/api/auth/*`, where 401 means a wrong password or code. Add an e2e case that clears cookies then pages a list.
- **Size / risk:** S to M; medium (must not catch the auth forms).

### OW-3 🟠 Paged list wiring is copied in four places
- **Where:** `users-list.tsx:29-41,82-88`; `invites-manager.tsx:96-108,210-216`; `lib/clients-query.ts:24-36` with the state ternary again in `app/(app)/stores/stores-clients.tsx:15-21` and `app/(app)/your-clients.tsx:19-25`; `app/(app)/design-system/showcase-orders.tsx:110-129`.
- **Wrong:** each repeats cursor state, query, an effect calling `loaded`/`failed`, a loading/error/empty/ready ternary, and passing rows, state, error, retry and pager. Every Phase 1 list would copy it, including the easily forgotten effect.
- **Fix:** `usePagedList({ key, url, schema })` returning `{ rows, state, error, onRetry, pager, refetch }`, spreadable onto DataTable. Then `StoresClients` and `YourClients` differ only by wrapper, heading and empty text: merge into one `ClientsPanel`.
- **Size / risk:** M, low (components and isolation e2e cover paging and lists).

### OW-4 🟠 Browser sign ins are close to the real rate limit, and sign in steps are copied
- **Where:** `e2e/shell.spec.ts:32-46` and callers at `:90,132,241,335,388,404,435,471`; `e2e/isolation-thread.spec.ts:71-83,271`; `e2e/auth.spec.ts:99,130,136,166,174`; `e2e/design-system.spec.ts:97`; `e2e/session.ts:16`; limit at `apps/api/src/auth/auth.ts:316`.
- **Wrong:** static count is about 23 password sign ins per full run from one address, against 30 per 15 minutes. Only the operator session is reused; the admin signs in fully 8 times in `shell.spec.ts` alone. A few more specs will cause 429s in unrelated tests. The sign in, accept invite and two factor steps are written out in several files.
- **Fix:** one `e2e/session.ts` helper `signInAs(user)` that saves and reuses a session per user, plus `acceptInvite` and `setUpTwoFactor` helpers. Keep real sign ins only where sign in is the subject. Tests that sign out must use a fresh session, or they end the saved one.
- **Size / risk:** M, low. Also shortens the suite.

## Minor: bugs, accessibility, security

### OW-5 🟡 The Docker image leaves out `public/`
- **Where:** `Dockerfile`, runtime stage `COPY` lines.
- **Evidence:** it copies only `.next/standalone` and `.next/static`. Next's standalone output does not include `public`. `public/design-system/sample-product.webp` (used at `showcase-components.tsx:365,367`, `showcase-orders.tsx:249`) will be a 404 on staging. ProductPhoto then shows its fallback tile, so the fault is quiet. E2E uses `next start` and the CI image job only checks `/healthz`, so neither sees it.
- **Fix:** `COPY --from=build --chown=node:node /repo/apps/web/public ./apps/web/public`, and fetch that file in the CI image job.
- **Size / risk:** S, low. Any later public asset would break the same way.

### OW-6 🟡 Old backup codes can be shown as current
- **Where:** `app/account/security/security-forms.tsx:69,123,128-136,145`.
- **Wrong:** `codes` is never cleared. Make new codes, turn two factor off, set it up again without leaving the page: the earlier, now invalid codes show under "On". Only roles allowed to turn it off can reach this.
- **Fix:** `setCodes(null)` in `turnOff` and `start`. **Size / risk:** S, low.

### OW-7 🟡 Any failure on the invite page says the link is dead
- **Where:** `app/invite/page.tsx:32-35`.
- **Wrong:** the catch maps everything to `invalid`. A 429, 500 or lost connection tells the user the link expired and to ask for another. The API gives a dead link its own answer: `410 INVITE_INVALID` (`apps/api/src/invites/invite.service.ts:56`).
- **Fix:** 410 (and 422 for a malformed token) means invalid; anything else shows ErrorState with Retry. **Size / risk:** S, low.

### OW-8 🟡 Tab panels hide their focus ring
- **Where:** `components/ui/tabs.tsx:45`, `outline-none`.
- **Wrong:** Radix makes the panel focusable with Tab, so keyboard focus lands somewhere invisible. Breaks spec 0008 AC-12. Showcase only today. (`outline-none` on `<main tabIndex={-1}>` is fine: only the skip link focuses it.)
- **Fix:** use the standard `focus-visible:outline-*` classes; have `checks/token-rules.ts` flag `outline-none`. **Size / risk:** S, low.

### OW-9 🟡 Calls have no timeout
- **Where:** `lib/server-api.ts:17`, `lib/api.ts:32`.
- **Wrong:** if the API hangs, every page under the shell waits on `/me`, and forms stay busy with no message.
- **Fix:** `AbortSignal.timeout(...)`, about 10 s on the server read and 30 s in the browser, with its own message. For money commands a timeout means "unknown", never "failed" (CLAUDE.md rule 5), so make that a distinct error type now. **Size / risk:** S, medium.

### OW-10 🟡 Resend invite can be pressed twice
- **Where:** `invites-manager.tsx:151-159,194-196`.
- **Wrong:** unlike other buttons it shows no loading and is not disabled. Resend revokes the invite and creates a new one (`invite.service.ts:480`), so a double click can send a second request for an id already being replaced: an error toast after a success, or two emails.
- **Fix:** track the pending id and pass `loading`. **Size / risk:** S, low.

### OW-11 🟡 A failed background refetch replaces good data with an error
- **Where:** state ternaries in OW-3; `components/shell/client-switcher.tsx:49-53,78`.
- **Wrong:** `isError` is checked before cached data. After "Invite sent", a failed list refresh hides the rows already loaded; the switcher loses its menu.
- **Fix:** in `usePagedList` treat `data` as ready, and show the error only when there is no data (or alongside it). **Size / risk:** S with OW-3, low.

## Minor: duplication and complexity

### OW-12 🟡 Role lists are written again in the web app
- **Where:** `lib/clients.ts:142-144`; `invites-manager.tsx:50-51`.
- **Wrong:** `packages/domain/src/policy/roles.ts` already exports `ROLES`, `CLIENT_ROLES`, `roleKind`. AGENTS.md:37 forbids role string checks in the web app. A new or changed role would need edits in three places.
- **Fix:** import from `@pns/domain`; use `roleKind(role) === "client" | "warehouse"`. Better still, have `/invites/options` return the roles the caller may invite. **Size / risk:** S, low.

### OW-13 🟡 Users, invites and `/me` use loose hand written schemas
- **Where:** `lib/api.ts:67-79`; `users-list.tsx:15-23`; `invites-manager.tsx:35-46`.
- **Wrong:** clients and `/me/context` share strict schemas in `packages/shared`; these three don't. `role` and `status` are plain strings, so typos aren't caught. `me.orgId`, `me.visibility` and invite `expiresAt` are parsed and never read.
- **Fix:** move the schemas to `@pns/shared` with real enums, and type the API's return with them. Showing `expiresAt` in the invites table would be useful; otherwise don't parse it here. **Size / risk:** M, low.

### OW-14 🟡 `InvitesManager` is 319 lines doing two jobs
- **Where:** `invites-manager.tsx:60-319`; `lib/clients.ts` also holds invite logic (`invitePrefill`, `inviteSelection`, `picksAfterRole`).
- **Fix:** split into `InviteForm` and `InvitesList` (form invalidates `["invites"]`), and move the invite helpers to `lib/invites.ts`. Also stops the form re-rendering the table (OW-1). **Size / risk:** M, low.

### OW-15 🟡 Two query clients with the same options, and a default every query overrides
- **Where:** `app/providers.tsx:18-23`; `components/shell/user-query-scope.tsx:13-18`; `lib/sign-out.ts:26`.
- **Evidence:** all 8 `useQuery` calls set `retry: false`, so the default `retry: 1` is never used. The outer client never holds a query; it only lets `useSignOut` find a client on `/account/security`. `queryClient.clear()` runs just before a full page load that drops memory anyway.
- **Fix:** keep only UserQueryScope, default `retry: false`, and drop the per call option, the outer provider and `clear()`. Spec 0008 step 1 names the provider and design.md:148 describes the clear, so update design.md. Keep the `key={user id}` leak protection. **Size / risk:** S, low; the "next person on the same tab" e2e guards it.

### OW-16 🟡 Small copies that should be one thing
- `lib/clients.ts:134-138` repeats `messageOf` from `lib/api.ts:53-58`: use `{ form: messageOf(error) }`.
- Overlay class written 4 times (`dialog.tsx:30`, `detail-drawer.tsx:52`, `confirm-dialog.tsx:86`, `app-shell.tsx:85`); dialog panel class twice (`dialog.tsx:65`, `confirm-dialog.tsx:90`): share the class strings.
- `retry()` in `app/error.tsx:14` and `app/(app)/error.tsx:11`, each with two stacked doc comments.
- `CreatedDate` (`client-drawer.tsx:15`) = `PlacedDate` (`showcase-orders.tsx:69`): one `LocalDate`; Phase 1 needs it everywhere.
- `Section` (`showcase.tsx:112`) = `ShowcaseSection` (`showcase-components.tsx:54`).
- `ME_CONTEXT_KEY` is exported from a component (`client-switcher.tsx:21`) and imported by `new-client-dialog.tsx:7`: move to `lib/context.ts`.
- Password 12/128 in `app/new-password.tsx` repeats `apps/api/src/auth/password-policy.ts:3-4`: share the constants.
- **Size / risk:** S each, low.

## Minor: dead code

### OW-17 🟡 Code nothing uses
Confirmed by grep over `app components lib e2e checks`, tests included:
- `okSchema` (`lib/api.ts:85`): no use; callers write `z.unknown()`. Delete.
- `defaults()` (`lib/filters.ts:40`): only `lib/filters.test.ts:47`. Delete both.
- `SelectionChange.capped` (`lib/selection.ts:12`): only its test reads it; DataTable uses `r.next`. Return just the Set.
- `DropdownMenuGroup`, `PopoverAnchor`, `SelectGroup`, `SelectLabel`, `SelectSeparator`: no use, not even in the showcase. Delete; shadcn can re-add them.
- `href` in `useDrawerParam`'s return (`lib/drawer-param.ts:60`): used only inside the hook. Drop it from the return, unless OW-22 uses it.
- `orderStatusDisplay()` (`lib/status.ts:28`): wrapper over a table; the other two pills index theirs directly.
- `data-icon` (`showcase.tsx:329`): nothing reads it, and design.md:106 says so. Delete both.
- `--passWithNoTests` in `package.json`: there are tests, and it would hide a broken glob.
- Needless `export`: `CLIENT_COLUMNS`, `THEME_OPTIONS`, `BRAND`, `codeAsTyped`, `parseHex`, `sheetVariants`, `buttonVariants`, `DialogOverlay`.
- **Size / risk:** S, low; typecheck proves it.

## Minor: tests

### OW-18 🟡 Main flows and failure paths with no browser or unit test
- `/me` answering 500 shows the error page with Retry: spec 0008 line 288 lists it for AC-23; no e2e spec has it.
- No UI test for: resend and revoke invite, change password, new backup codes, turn two factor off, sign in with a backup code. (The API side is outside this audit.)
- `lib/api.ts` (`api`, `messageOf`) and a failed sign out have no test.
- **Fix:** unit tests for `api()` with a stubbed `fetch`; one account security e2e; one invites e2e; one `/me` failure e2e. `/me` is fetched by the server, so `page.route` can't fake it: stub `serverGet` or use a second web process. **Size / risk:** M, low.

### OW-19 🟡 The e2e setup accepts any server already on its ports
- **Where:** `e2e/global-setup.ts:16-28,82-113`; `e2e/global-teardown.ts:7`.
- **Wrong:** after `E2E_KEEP=1` (which the autopilot verify step uses) the old stack stays up. The next run's servers can't bind, `waitFor` is satisfied by the old ones, and tests hit the old database. The new admin link then fails with a confusing invite error.
- **Fix:** fail early with a clear message if 3100 or 4100 already answers, and reject `waitFor` if the child exits. **Size / risk:** S, low.

### OW-20 🟡 `shell.spec.ts:285-292` rewrites `seriousAxe`
AGENTS.md:45 says to use `e2e/axe.ts`. A change to the rule set would miss this check. Import the helper. **Size / risk:** S, low.

## Minor: accessibility and docs

### OW-21 🟡 Stale comments and docs
- `components/ui/dialog.tsx:8-12`: "for later forms" (New client uses it); says DetailDrawer uses its overlay (it has its own, `detail-drawer.tsx:52`).
- `components/app/bulk-bar.tsx:9`: says "bottom margin"; globals.css uses padding.
- `e2e/a11y.spec.ts:7`: "Slice 3 adds the shell and reruns this", already done.
- `e2e/shell.spec.ts:137`: "A fresh code: the admin's sign in used this window's code"; finance has its own secret, so the reason is wrong.
- `showcase-data.ts:60-65`: the "wide variant" comment splits the pair described by the line above.
- `design.md:110` "slices 1 and 2" and `:154-161`: the enforcement list omits `shell.spec.ts`, `auth.spec.ts` and `isolation-thread.spec.ts`.
- `design.md:112-139`: several table cells are paragraphs of up to about 1,500 characters. Hard for a new developer; move the DataTable, DetailDrawer and ConfirmDialog rules into short sections.
- `design-refs/README.md:8` says prototypes are "still to come"; no `prototypes/` exists. Ask the owner, or drop the line.
- **Size / risk:** S to M, none.

### OW-22 🟡 A clickable row does not tell a screen reader it can be opened
- **Where:** `data-table.tsx:236-259`. A `<tr tabIndex=0 onClick>` has no control role or name.
- This is a **recorded** trade off (design.md:125), and axe does not flag it. I raise it because every Phase 1 grid inherits it. Also, a click on a button in a cell, or in a dialog opened from one (React bubbles through portals), triggers `onRowClick`; no current table has both.
- **Fix:** put a real link in the first cell using `useDrawerParam().href`, keep row click as a mouse shortcut, and ignore clicks that start on a control or outside the row. **Size / risk:** M, medium (focus return and existing e2e).

## Nit

- **OW-23 ⚪** `app-shell.tsx:32-38` writes a cookie inside a `setState` updater, which should be pure. Compute the next value outside. S.
- **OW-24 ⚪** Users and invites show raw lowercase statuses in a Tag (`users-list.tsx:62`, `invites-manager.tsx:184`); clients use StatusPill with labels. Add two display tables. S.
- **OW-25 ⚪** `placeholder-page.tsx:14` has an unreachable fallback `?? "a later phase"`; "Pack&Ship" is typed out though `BRAND` exists; about 6 auth links repeat `underline underline-offset-4`, which the base `a` rule sets. S.
- **OW-26 ⚪** `lib/fragment-token.ts:5` keeps the invite or reset token in a module variable after use, and changes the URL inside a `getSnapshot`. Clear it after success. S.
- **OW-27 ⚪** The showcase is 1,387 lines in three files, plus data, more than any real screen. Fine as a reference; split by component when next touched. No action needed now.

## Checked and not a problem
- **CSP and HSTS** missing from `next.config.ts`: planned in `docs/scope/hardening.md:30`. Not a Phase 0 gap, but must land before go live.
- **Two "New client" buttons** on an empty Store management: spec 0009 line 173 asks for it.
- **TOTP codes at a 30 s boundary**: Better Auth accepts one step either side, so tests don't flake there.
- **CI does run the browser suite** (`.github/workflows/ci.yml:81`).

## Looks unused, must stay
- `@fontsource-variable/inter`: loaded by path through `next/font/local` in `app/layout.tsx` (knip can't see it).
- `pg`, `@types/pg`, `@pns/db`, `@pns/worker`, `typescript`: used by e2e, checks, types or tooling.
- `formatDateTime` (0008 AC-24), `showcaseVisible` (AC-20), `/settings/users` and `/settings/invites` redirects and the placeholder pages (AC-17).
- `lib/contrast.ts`: contrast test and showcase.
- `--muted`, `--accent-foreground`: no class uses them, but they are in the spec token table, `tokens.test.ts` pins them, and generated shadcn code expects them. `--breakpoint-xl` is used by `max-w-screen-xl`; `text-2xl` is in the type scale.
- `components.json` (shadcn config); `apps/web/AGENTS.md` (Next rewrites it); `data-slot` attributes (shadcn convention, some read by e2e).
- TanStack Table: named by specs 0001 and 0008, though it does little today (see OW-1).
- `HealthStatus` on Overview: AC-17 keeps it. Replace it in Phase 1; it shows service internals to client users too.

### Showcase only components: keep or not
- **Keep, Phase 1 Orders needs them:** Money, Weight, ProductPhoto, OrderStatusPill, FilterBar, TimeRange, Combobox, BulkBar and selection, wide drawer, Tabs.
- **Keep, later but specific and tested:** ScanInput (scan screens), Progress (batches).
- **Weakest:** Switch and `DropdownMenuCheckboxItem` have no named consumer. They are small, in the spec set, and Switch is pinned by `design-doc.test.ts`. Keep; removing needs a spec and test edit for little gain.

## Strengths
Strict shared client schemas; one nav table for sidebar and guard; a per user query cache with a leak test; careful focus handling in the table and drawer; decisions in pure, tested functions; a real two client isolation test in the browser.

## Suggested order
1. Quick fixes: OW-5, 6, 7, 8, 10, 17, 20, 21.
2. Before the first Phase 1 list: OW-1, 2, 3 with 11, 9, 12 to 16.
3. Tests: OW-4 first, then 19, 18.
4. Decide OW-22 with the Orders grid.
