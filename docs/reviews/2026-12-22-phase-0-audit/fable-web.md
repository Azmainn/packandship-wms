# Audit, apps/web and web docs (Phase 0), claude/amazing-johnson-9i79af, 2026-12-22

**Reviewed by**: Fable 5.2, fresh context, no build conversation. Read only: no repo file was changed.
**Scope**: whole-code audit (not a diff) of `apps/web` (app, components, lib, e2e, checks, config, Dockerfile), `design.md`, `design-refs/`, the web parts of `AGENTS.md`, `ARCHITECTURE.md` section 15, at HEAD c46f6c4. Checked against CLAUDE.md rules and specs 0008 and 0009 (0004 and 0005 only where the web touches them).
**Verdict**: Approve with nits. No blocker and no major. 15 minors worth fixing before Phase 1 builds on this code, 10 nits.

## Summary

The web code is in good shape: decisions live in small pure functions with real unit tests, every API answer is parsed with a strict Zod schema, the route guard is one table, and the per user query cache is tested for leaks. Nothing here breaks a "never broken" rule today.

What I would fix before Phase 1, most severe first: the HTTP helper cannot send an idempotency key although `ConfirmDialog` documents that callers must (FW-1); production `/design-system` answers 200 where the project's own rule says 404 (FW-2, proven on the running build); the web image ships no `public/` folder and the browser tests run a different server than the image (FW-3); the whole `@pns/domain` package is in the browser bundle (FW-4, proven in the built chunks); three accessibility and look rule slips (FW-5 to FW-7). The rest is duplication, a small amount of dead code, test fragility and stale comments.

Sizes: S = under an hour, M = a few hours, L = a day or more.

## How I checked (and what I ran)

- Read every source file under `apps/web/{app,components,lib,e2e,checks}` plus config, and `design.md`, `design-refs/README.md`, AGENTS.md, ARCHITECTURE sections 3, 4, 6, 15, spec 0008 in full, spec 0009 ACs, Screens and amendments.
- "Dead" claims: `grep` for each name across `app`, `components`, `lib`, `checks`, `e2e` (tests and CSS included). Each knip line was checked by hand (table at the end).
- Bundle claim (FW-4): searched the existing `.next/static/chunks` (build id `6ipKN0OZl6w54X3_YorgZ`) for strings that exist only in `@pns/domain`.
- Status code claim (FW-2): I started the **existing** build (no rebuild) with `next start` on port 39418 as `DEPLOY_ENV=production`, against a throwaway mock of `GET /api/v1/me` on port 39417, and read the status codes with curl. Both processes were stopped by pid afterwards; `git status` is clean. The probe script and its outputs are in `(session scratchpad)` (my own folder; safe to delete). `next start` may have written under the git-ignored `.next/cache`.
- Not run: the unit suite, the Playwright suite, a build. Anything I could not prove is marked "by reading".

## Blockers

None.

## Major

None.

## Minor

### FW-1. The HTTP helper cannot send an idempotency key, and both ConfirmDialog callers drop it

- **Where**: `apps/web/lib/api.ts:28-36` (`api()`), `apps/web/components/app/confirm-dialog.tsx:16-19,39`, callers `apps/web/app/(app)/users/users-list.tsx:75` and `apps/web/app/(app)/users/invites/invites-manager.tsx:202`.
- **Problem**: `ConfirmDialog` documents a retry contract: `onConfirm(idempotencyKey)` "must send it with the command". `api()` accepts only `{ method?: "GET" | "POST"; body; schema }`: no headers, no `PATCH`/`PUT`/`DELETE`. Both real callers ignore the key (`onConfirm={() => ...}`), so the only examples a Phase 1 developer can copy show the key being thrown away.
- **Evidence**: `grep -n "method\|headers" lib/api.ts` shows line 30 and line 34 (headers are fixed to content-type only). No file passes the key anywhere: `grep -rn idempotencyKey app components lib` hits only `confirm-dialog.tsx:39`, the declaration itself; not even the showcase demo reads it.
- **Why it matters**: CLAUDE.md: "Commands that change money or stock take a request/idempotency key" and rule 5 (never buy twice). The first void, adjustment or label button will be built on this helper. Today nothing is broken (reset 2FA and revoke are safe to repeat), which is why this is minor and not major.
- **Fix**: add `idempotencyKey?: string` (sent as `Idempotency-Key`) and the methods the API uses to `api()`; pass the key in the two callers once `POST /invites` and friends accept it (handoff open item "Idempotency-Key on POST /invites" is the server half); add a unit test for `api()` (see FW-14).
- **Size / risk**: S, low.

### FW-2. Production `/design-system` answers 200, not 404

- **Where**: `apps/web/app/(app)/design-system/loading.tsx`, `apps/web/app/(app)/design-system/page.tsx:15`.
- **Problem**: the showcase page has its own guard (`notFound()` when `DEPLOY_ENV` is production) and is the one page that sits under a `loading.tsx`. Next starts the response at the loading boundary, so the not found page arrives with status 200. This is exactly the case AGENTS.md forbids ("no `loading.tsx` above a guarded page (it turns the 404 into a 200)") and that spec 0008 amendment A1 and `design.md:152` describe as avoided ("A loading screen sits only on pages with no route guard"). The page also does not call `requireNav`, although AGENTS.md says every page under `app/(app)/` does.
- **Evidence (run)**: existing build started as production with a mock `/me` (operator): `/design-system` -> **200** (body holds the loading skeleton, then the streamed not found UI and `<meta name="robots" content="noindex">`); `/billing` (no permission) -> 404; `/no-such-page` -> 404; `/orders` -> 200 as expected.
- **Why it matters**: no content leaks (the showcase is not rendered), so AC-20's wording "shows the not found page" is met, but the status is wrong for monitors and crawlers, and the only `loading.tsx` in the app is a counter example to the rule written next to it.
- **Fix**: delete `design-system/loading.tsx` (simplest; the page is static made up data and needs no loading screen). Or move the production check into a `layout.tsx` above the loading file. Then correct `design.md:152` and note the `requireNav` exception for `/design-system` and `[...missing]` in AGENTS.md. Add one assertion to the unit test of the guard or a small production-mode check if a cheap one exists.
- **Size / risk**: S, low.

### FW-3. The web image has no `public/` folder, and the browser tests run a different server than the image

- **Where**: `apps/web/Dockerfile:24-25`, `apps/web/e2e/global-setup.ts:95`, `apps/web/package.json:8`.
- **Problem**: Next's standalone output never contains `public/`; it must be copied. The Dockerfile copies `.next/standalone` and `.next/static` only. So `/design-system/sample-product.webp` (the one public file, used by `showcase-components.tsx:365,367` and `showcase-orders.tsx:249`) is a 404 in every deployed image, and so will be any public file Phase 1 adds. The browser suite does not catch it because it starts the app with `next start`, which serves `public/` and which Next itself reports as unsupported with this config ("next start does not work with output: standalone", printed in my probe).
- **Evidence**: `ls apps/web/.next/standalone/apps/web/` shows `node_modules package.json server.js` and no `public`; Dockerfile lines 24-25; `global-setup.ts:95` spawns `next ... start`.
- **Why it matters**: on staging the showcase's "has a photo" examples fall back to the empty tile, so the owner approves the look on a page that differs from the tested one; later a real asset goes missing only after deploy.
- **Fix**: add `COPY --from=build --chown=node:node /repo/apps/web/public ./apps/web/public`. Better: make the e2e stack start `node .next/standalone/apps/web/server.js` (after copying `static` and `public` beside it) so tests and image run the same server, and change or drop the `start` script.
- **Size / risk**: S for the copy line, M for moving e2e to the standalone server; low.

### FW-4. All of `@pns/domain` ships to the browser (handoff item still holds)

- **Where**: `apps/web/lib/clients.ts:1` (value import from `@pns/domain`), `packages/domain/src/index.ts` (one entry).
- **Evidence**: in the built chunks, `"audit.read"` (policy table) and `maskShipTo` each appear in one browser chunk, though the web uses only the client code helpers. `@pns/shared` strings (`auth.sign_in`, `DEPLOY_ENVS`) appear in none.
- **Why it matters**: harmless today (the permission table is not secret), but pricing and markup code lands in the same entry in Phase 2, and rule 8 says warehouse and client users never see markup logic or numbers.
- **Fix**: give `@pns/domain` a browser-safe sub entry (for example `@pns/domain/client-code`) or mark the package `"sideEffects": false` and confirm the chunk shrinks; add a build check that greps the chunks for a sentinel from the policy or pricing code.
- **Size / risk**: S to M, low.

### FW-5. Clickable table rows are not announced as actionable, and the link helper built for them is unused

- **Where**: `apps/web/components/app/data-table.tsx:236-259`, `apps/web/lib/drawer-param.ts:60`.
- **Problem**: a row with `onRowClick` is a `<tr tabIndex={0} onClick onKeyDown>`: focusable, but with no role, no link and no name that says it opens something. Screen reader users hear a plain row; nobody can open a client in a new tab. `useDrawerParam()` returns `href` for exactly this purpose, and no caller reads it.
- **Evidence**: `grep -rn "\.href\|href }" app components` finds no use of the hook's `href`; callers take `open`, `close`, `value` only. Axe passes because axe does not flag a focusable `tr`.
- **Why it matters**: WCAG 4.1.2 (name, role, value); this table is the base of the Orders grid in Phase 1.
- **Fix**: render the first cell's text as a real `<a href={href(id)}>` (click handled by `open`), keep the row click as a pointer shortcut, and drop `tabIndex` from the row. If not adopted, remove `href` from the hook's return (FW-15).
- **Size / risk**: M, medium (touches `components.spec.ts` row tests).

### FW-6. `TabsContent` removes the focus outline, and no test enforces the "never outline-none" rule

- **Where**: `apps/web/components/ui/tabs.tsx:45`; `apps/web/checks/token-rules.ts` (no rule).
- **Problem**: Radix makes the tab panel focusable (`tabindex=0`); the class `outline-none` hides its focus ring. AGENTS.md says "Never `outline-none` on a control", but the token checker has no such rule, so the next one slips in too.
- **Evidence**: grep for `outline-none` finds this line and `app-shell.tsx:101` (`<main tabIndex={-1}>`, a programmatic focus target, acceptable). `outline-hidden` on menu, select and command items is replaced by the highlighted outline, fine.
- **Fix**: replace with `focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring`; add an `outline-none` rule to `token-rules.ts` with an allow comment for `<main>`.
- **Size / risk**: S, low.

### FW-7. Empty and error state icons render in Regular weight, not Light

- **Where**: `apps/web/components/app/states.tsx:1,27,56`.
- **Problem**: the icons come from `@phosphor-icons/react/ssr`, which ignores `IconContext` and defaults to `weight="regular"` (`SSRBase.es.js`). Neither `<InfoIcon />` nor `<WarningCircleIcon />` passes `weight`. `design.md:104` says server imports "pass `weight="light"`"; `ui/button.tsx:84` does.
- **Why it matters**: CLAUDE.md look rule (Phosphor Light; Regular only for the active nav item). These icons are on every placeholder page, the not found page and every empty or error list.
- **Fix**: `weight="light"` on both. Consider a token-rules check: an import from `/ssr` whose JSX has no `weight`.
- **Size / risk**: S, none.

### FW-8. Two query caches; the root one is not per user and its comment is stale

- **Where**: `apps/web/app/providers.tsx:12-23`, `apps/web/components/shell/user-query-scope.tsx`.
- **Problem**: the root `Providers` creates a `QueryClient` ("one TanStack Query client") and `UserQueryScope` creates a second, keyed by user id, for everything under the shell. The root one exists only so `useSignOut()` (`useQueryClient`) works on `/account/security`. It is not keyed by user, and it repeats the `defaultOptions`. A future `useQuery` on a page outside the shell would land in the shared cache, the exact leak `UserQueryScope` was written to stop.
- **Fix**: drop the root provider; wrap `/account/security` in `UserQueryScope` (it already has `me`); move the default options into one constant; fix the comment and the spec 0008 note that says one provider in the root layout.
- **Size / risk**: S, low (the leak watcher e2e covers it).

### FW-9. Role lists and labels are declared again in the web instead of coming from `@pns/domain`

- **Where**: `apps/web/lib/clients.ts:142-144` (`CLIENT_ROLES`, `isClientRole`), `apps/web/app/(app)/users/invites/invites-manager.tsx:50-51` (`STAFF_ROLES`, `WAREHOUSE_ROLES`), `apps/web/lib/nav.ts:113` (`ROLE_LABELS: Record<string, string>`).
- **Problem**: `@pns/domain` already exports `ROLES`, `Role`, `CLIENT_ROLES`, `roleKind`, `isStaff`. The web copies drift silently if a role changes; `ROLE_LABELS` is not typed by `Role` and has no key coverage test (the status maps do).
- **Fix**: derive the three lists from the domain exports; type the labels `Record<Role, string>` so a missing role is a compile error. Do it together with FW-4 so the import stays small.
- **Size / risk**: S, low.

### FW-10. The same list plumbing is written four to five times

- **Where**: table state ternary in `app/(app)/your-clients.tsx:19-25`, `stores/stores-clients.tsx:15-21`, `users/users-list.tsx:82-88`, `users/invites/invites-manager.tsx:210-216` and the showcase; cursor URL plus the loaded/failed `useEffect` in `users-list.tsx:30-41`, `invites-manager.tsx:96-108`, `lib/clients-query.ts:24-36` and the showcase. `YourClients` and `StoresClients` differ only by title and action.
- **Why it matters**: Orders, Inventory, Shipments and Billing lists in Phase 1 to 3 will copy it again; a fix to paging then needs six edits.
- **Fix**: `tableStateOf(query)` in `lib/` (pure, unit tested) and one `useCursorList(key, path, schema)` hook that wraps `useCursorPages` + `useQuery`; one `ClientsSheet` used by both client lists.
- **Size / risk**: M, low to medium (covered by shell and thread e2e).

### FW-11. `invites-manager.tsx` does too much; resend can fire twice

- **Where**: `apps/web/app/(app)/users/invites/invites-manager.tsx` (319 lines; `resend` at 151-159).
- **Problem**: one component holds the invite form, its prefill rules, the list, paging and three mutations. `resend` has no busy guard, so a double click sends two mails and kills the first link. `inviteSchema.expiresAt` is parsed and never shown.
- **Fix**: split into `InviteForm` and `InvitesTable`; use `useMutation` (pending state disables the button); show the expiry or drop the field from the schema.
- **Size / risk**: M, low.

### FW-12. Health status on Overview bypasses the project's data conventions and shows to every role

- **Where**: `apps/web/app/(app)/health-status.tsx`, `apps/web/app/health-schema.ts`.
- **Problem**: it uses raw `fetch` in a `useEffect` with its own loading and error state, where AGENTS.md says browser data goes through TanStack Query inside `UserQueryScope` (and `api()`). It renders API internals (database and friends) for client portal users too. The schema sits in `app/` while every other schema is in `lib/`.
- **Must stay**: spec 0008 says Overview keeps its health status, and AGENTS.md cites `health-schema.ts` as the example of parsing a response, so do not delete it.
- **Fix**: move to `useQuery` + `api()`; move the schema to `lib/` and update the AGENTS.md path; ask the owner whether client users should see it once the real Overview is built (Phase 1).
- **Size / risk**: S, low.

### FW-13. Browser tests: the admin signs in through the UI again and again, close to the real sign in limit; helpers are copied between files

- **Where**: `apps/web/e2e/shell.spec.ts` (13 sign in calls), `auth.spec.ts:99,130,136,166,174`, `isolation-thread.spec.ts:76,271`, `e2e/session.ts`; `apps/api/src/auth/auth.ts:316-317`.
- **Problem**:
  1. The e2e API runs as `NODE_ENV=production`, so the limit `/sign-in/email` 30 per 15 minutes per address is on. By counting call sites the suite makes about 22 to 25 password sign ins (plus as many `/two-factor/*` calls) from one address in one run. Only the operator's session is cached. A few more tests, or one rerun inside 15 minutes with `E2E_KEEP=1`, hits 429. (Counted by reading, not measured in a run.)
  2. Copies: `accept()` in `shell.spec.ts:67` and `isolation-thread.spec.ts:40`; the TOTP secret reader twice; the admin sign in typed inline in `auth.spec.ts` and `isolation-thread.spec.ts`.
  3. `shell.spec.ts:285-292` builds its own `AxeBuilder` although AGENTS.md says axe goes through `seriousAxe`.
  4. Specs depend on file order: `shell.spec.ts:274` says an operator sees "two" clients, true only while `isolation-thread.spec.ts` (which creates two more) sorts before it and the assertion stays loose. The comment at `shell.spec.ts:137` ("A fresh code...") no longer matches what the helper does.
  5. `e2e/session.ts:18` uses a dynamic `import("node:fs/promises")` for no reason.
- **Fix**: save an admin storage state the same way as the operator's and reuse it (cuts roughly ten sign ins and their TOTP waits); move `accept`, the secret reader and `signInAdmin` into `e2e/session.ts`; call `seriousAxe`; make counts independent of other files.
- **Size / risk**: M, low.

### FW-14. No unit test for `lib/api.ts` or `lib/cursor-pages.ts`

- **Where**: `apps/web/lib/api.ts`, `apps/web/lib/cursor-pages.ts`.
- **Problem**: every screen depends on `api()` (error body parsing, the `HTTP_<status>` fallback, a non JSON body, schema failure) and `messageOf` (429 text); neither has a direct test. The cursor page state machine (next, previous, reset on filter change) is covered only through the showcase in Playwright.
- **Fix**: `api.test.ts` with a stubbed `fetch`; move the cursor stack transitions into a pure reducer and test it. Both fit the project's "no jsdom, pure functions" rule.
- **Size / risk**: S to M, none.

### FW-15. Dead code and needless exports (each confirmed by grep over app, components, lib, checks, e2e)

Delete:
- `okSchema`, `apps/web/lib/api.ts:85`: no user; `z.unknown()` is written inline about eight times instead. Either delete it or use it everywhere.
- `capped` in `SelectionChange`, `apps/web/lib/selection.ts:12,24,26,28,54-65`: read only by `selection.test.ts`; `data-table.tsx` uses `.next` and derives the cap from `atCap`.
- `defaults()`, `apps/web/lib/filters.ts:40`: used only by `filters.test.ts`; the showcase has its own `DEFAULTS`.
- `href` in the return of `useDrawerParam`, `apps/web/lib/drawer-param.ts:60`: unused unless FW-5 adopts it.
- shadcn parts nobody imports: `PopoverAnchor` (`ui/popover.tsx:42`), `SelectGroup`, `SelectLabel`, `SelectSeparator` (`ui/select.tsx:124-127` and their bodies), `DropdownMenuGroup` (`ui/dropdown-menu.tsx:110`).
- `orderStatusDisplay()`, `apps/web/lib/status.ts:28`: a one line wrapper used once, while the client and store pills index their maps directly. Pick one style.

Keep the code, remove `export` (used only in their own file): `CLIENT_COLUMNS` (`clients-table.tsx:9`), `sheetVariants` (`sheet.tsx:47`), `THEME_OPTIONS` (`theme-choice.tsx:8`), `BRAND` (`sidebar.tsx:43`), `buttonVariants` (`button.tsx:94`), `DialogOverlay` (`dialog.tsx:121`), `codeAsTyped` (`lib/clients.ts:63`), `parseHex` (`lib/contrast.ts:42`), and the types `ComboboxOption`, `DataTableSelection`, `FieldControlProps` if no page needs them yet.

- **Size / risk**: S, none (typecheck proves it). Then add knip to `pnpm run ci` with the false positives below ignored, so this does not grow back.

## Nits

- **FW-16. DataTable memo never hits; TanStack Table does no work yet.** `components/app/data-table.tsx:101-112` memoises on `columns`, but `users-list.tsx:50` and `invites-manager.tsx:168` build a new array each render. The table runs with `tableFeatures({})` (line 32): only the row model. Keep the library (spec 0008 says "Built on TanStack Table"; sorting and column visibility come with Orders) but hoist or `useMemo` the column arrays and say in a comment why the library is there. S.
- **FW-17. Stale words.** `design-refs/README.md` last line says the HTML prototypes "are still to come"; they were waived on 21 Dec 2026 (ARCHITECTURE section 3, handoff). `app/providers.tsx:14` "one TanStack Query client" (FW-8). `design.md:152` and `:104` (FW-2, FW-7). `components/ui/dialog.tsx:9` "for later forms in a dialog" (NewClientDialog uses it now). AGENTS.md line 44 "every page under `app/(app)/` calls `requireNav`" has two unstated exceptions. `.agents/skills/tanstack-table/SKILL.md` teaches the v8 API (`useReactTable`, `getCoreRowModel`) while the repo pins v9.3.3 and uses `useTable` + `tableFeatures`; a new developer following the skill writes code that does not match `data-table.tsx`. S.
- **FW-18.** `app/(app)/design-system/showcase.tsx:112-122` `Section` repeats `ShowcaseSection` (`showcase-components.tsx:54`), which the same file imports. S.
- **FW-19.** `lib/clients.ts:134-135` repeats the 429 sentence of `messageOf`; call `messageOf`. `app/error.tsx:6-13` and `app/(app)/error.tsx:6-10` each carry two stacked doc blocks and the same `retry()`; share one. S.
- **FW-20.** `components/shell/app-shell.tsx:33-37` writes the cookie inside a state updater (updaters must be pure; React may run them twice). `components/shell/client-switcher.tsx:89` uses the global `React.ReactElement` with no import. S.
- **FW-21.** Users and Invites tables print the raw `status` string in a `<Tag>`; clients and stores go through `lib/status.ts` maps with a key test. Add the two maps. S.
- **FW-22.** Tokens with no use in real pages: `--color-muted`, `--color-accent-foreground` (0 uses), `text-2xl` and `lg:` (showcase only), `xl:` (0 uses as a variant). They are in the spec 0008 token table and pinned by `checks/tokens.test.ts`, so they stay unless the spec is amended; no action now.
- **FW-23.** The literal "Pack&Ship" is typed in `app/layout.tsx`, the sign in and invite pages, the design-system metadata and `sidebar.tsx` (`BRAND`). One constant in `lib/`. S.
- **FW-24.** `account/security/security-forms.tsx`: `TwoFactor` shares one `error` and `busy` between its two forms, so an error from one shows under the other. `lib/fragment-token.ts`: the module level `taken` survives client navigations; fine today, document it. S.
- **FW-25.** `app/(app)/design-system/showcase-components.tsx` is 567 lines with ten demo components. It is only the showcase; split by section when it is next touched. S.

## Looks unused, must stay

| Thing | Why it stays |
| --- | --- |
| `@fontsource-variable/inter` (knip: unused dependency) | False positive: `app/layout.tsx:10` loads its `.woff2` by path through `next/font/local`. |
| Showcase only components: `Combobox` (+ `ui/command.tsx`, `cmdk`), `FilterBar`, `TimeRange` (+ `lib/filters.ts`), `Money`, `Weight`, `ProductPhoto`, `ScanInput`, `Progress`, `Switch`, `Tabs*`, `OrderStatusPill`, DataTable `selection` + `BulkBar` + `lib/selection.ts`, `DropdownMenuCheckboxItem`, DetailDrawer `wide` | Spec 0008 component set (AC-6 to AC-11, AC-24, AC-25), named in `design.md`, pinned by `checks/design-doc.test.ts` and exercised by `e2e/components.spec.ts`. Orders, Dispatch and Billing consume them. All are small and worth keeping; none is speculative beyond the spec. |
| `formatDateTime`, `formatWeight`, `formatMoney` (`lib/format.ts`) | AC-24; unit tested; first real use is Orders. |
| `lib/contrast.ts` | Used by `checks/tokens.test.ts` and the live contrast table. |
| Client switcher pick, `useClientPick`, `pns_client` cookie | AC-18 and AC-19; no list reads the pick yet by design ("later pages send `selectedClientId`"). |
| `/settings/users`, `/settings/invites` redirect pages | AC-17; tested in `auth.spec.ts` and `shell.spec.ts`. |
| `ORDER_STATUS_DISPLAY` | AC-25; its test compares keys with the database enum. |
| `--muted`, `--accent-foreground`, `text-2xl`, `lg`, `xl` | Spec token table; shadcn components generated later expect the names. |
| `apps/web/AGENTS.md` | Written by Next; regenerated by `next dev`. |
| `public/design-system/sample-product.webp` | The showcase photo example (see FW-3). |
| `data-shell-ready`, `data-testid`, `data-row-id` attributes | Hooks the Playwright specs wait on. |
| `lib/shell.ts` as its own file | Constants shared by a server layout and a client component. |
| `app/healthz/route.ts`, `app/robots.ts` | Render health check and the no index rule. |
| The eight placeholder pages | Spec 0008 AC-17: every nav item whose screen is not built opens a placeholder naming its phase. |

## knip report, line by line

| knip line | Verdict |
| --- | --- |
| dep `@fontsource-variable/inter` | False positive, keep |
| `okSchema` | Dead, delete (FW-15) |
| `PopoverAnchor`, `SelectGroup`, `SelectLabel`, `SelectSeparator`, `DropdownMenuGroup` | Unused, delete (FW-15) |
| `CLIENT_COLUMNS`, `sheetVariants`, `THEME_OPTIONS`, `BRAND`, `buttonVariants`, `DialogOverlay`, `codeAsTyped`, `parseHex` | Used in their own file: drop `export` only |
| types `ComboboxOption`, `DataTableSelection`, `FieldControlProps` | Used in their own file; drop `export` or keep as public prop types (taste) |
| Not in knip, found by hand | `capped`, `defaults()`, `useDrawerParam().href`, `orderStatusDisplay` |

## docs/handoff.md open items (web side)

- "`@pns/domain` now loads in the browser": **still holds**, proven in the chunks (FW-4).
- "The Client created toast covers the drawer's Invite user button": **still holds by reading** (Toaster `position="bottom-right"` in `ui/sonner.tsx:25`; drawer footer `justify-end` at the bottom, `detail-drawer.tsx:109`; `new-client-dialog.tsx` toasts and opens the drawer together). Not measured in a browser. Cheapest fix: skip the toast when the drawer opens (the drawer is the confirmation) or give that toast a short duration.
- "Idempotency-Key on `POST /invites`": server item; the web half is FW-1.
- The other items (`/change-password` before 2FA, `project()`, audit failure test, image size, Better Auth 5xx to Sentry, unknown route error shape) are backend and outside this audit.

## Strengths

- Pure decision functions in `lib/` (`clients`, `selection`, `nav`, `status`, `filters`, `format`) with thorough unit tests; the nav matrix is pinned against `permissionsFor`, status maps against the database enums.
- Strict Zod schemas on every response the web reads; unknown keys fail.
- One nav table drives the sidebar and the route guard; the web never checks a role string for access.
- `UserQueryScope` keyed by user id, with a browser test that watches for a leaked answer after a user switch.
- Token and contrast tests read `globals.css` itself; no raw colour or arbitrary value survives.
- Careful focus work: the pager's `aria-disabled`, the drawer returning focus to its opener, the bulk bar handing focus to the header checkbox.
- Invite and reset tokens travel in the URL fragment and are removed before any request.

## Test coverage

Unit tests cover the pure logic well. Gaps: `lib/api.ts`, `lib/cursor-pages.ts` (FW-14). Browser tests cover every spec 0008 and 0009 acceptance criterion I traced, but run a different server mode than the image (FW-3), sit near the sign in limit and depend on file order (FW-13). No test asserts the production status of `/design-system` (FW-2) or the icon weight rule (FW-7) or `outline-none` (FW-6).
