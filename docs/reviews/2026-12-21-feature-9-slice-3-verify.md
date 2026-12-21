# Verify, feature 9 slice 3 (app shell, /me/context, pages on the components), 2026-12-21

**Run by**: Claude Opus 5.5, against the real built app: `E2E_KEEP=1 pnpm e2e` (production builds; API :4100, web :3100, fresh database), then Playwright scripts driving Chromium.
**Spec**: [0008](../specs/0008-design-system-app-shell/index.md), slice 3 (build plan steps 10 to 14), plus the parts of AC-12 and AC-22 owed by slice 2.
**Verdict**: PASS for slice 3. Each acceptance criterion this slice covers has evidence below.

## Found and fixed during build and verify
- **A guarded page's 404 answered 200.** A `loading.tsx` at the app root makes Next start streaming before the page runs, so `notFound()` came too late to set the status. The loading screen moved to `/design-system`, the only page with no guard; the reason is noted in the file and in `design.md`.
- **The rail cookie was ignored on reload.** The server layout imported `SIDEBAR_COOKIE` from a `"use client"` module and got a client reference, not the string, so it always read an unset cookie. The constant moved to `lib/shell.ts`.
- **The scan input stopped refocusing** once the shell's `<main tabIndex={-1}>` existed: a click on the page put focus on `main`, which is not "nowhere". The input now treats the page and passive containers as nowhere (`isPassive`).
- **The fixed bulk bar covered the user menu** at the sidebar's foot. It now starts at the sidebar's edge (`--shell-inset`, 240 px open, 56 px rail, 0 below 768 px); the e2e measures it.
- **The user menu's name did not match its visible text** (axe `label-content-name-mismatch`). An sr-only "Account menu:" prefix now comes before the visible name and role.
- **The browser run hit the public rate limit**: one run accepts five invites and a reset from one address, past 10 per 15 minutes. A test-only setting `PUBLIC_RATE_LIMIT_MAX` raises it for the e2e stack; the env check refuses it on staging and production (unit tested).
- **Clicks before hydration did nothing** in two shell tests. The shell now marks itself `data-shell-ready` once React runs, and the tests wait for it.

## Evidence ledger
| AC | Check | Command | Result |
| --- | --- | --- | --- |
| 1 | Every new file uses tokens only | `checks/tokens.test.ts` | all pass, no new exemption; the scan input's selector string was rewritten so no arbitrary value sits in a literal |
| 5 | `design.md` covers the shell | file review; `checks/design-doc.test.ts` | the "to come in slice 3" table is replaced by AppShell, SidebarContents, ClientSwitcher, UserMenu, AppPage, PlaceholderPage, route guard, and the not found, error and loading screens |
| 12 | Skip link first, moves focus to the content | e2e `the skip link comes first` | first Tab lands on "Skip to content"; Enter puts focus on `main#content` |
| 12 | Axe on the shell | e2e `a11y.spec.ts` (Overview inside the shell, the showcase, sign in; light and dark; 1280 and 390 px; menus and dialogs open) | 10 of 10 pass |
| 13 | Layout and look | live script, [light](evidence/2026-12-21-feature-9-slice-3/shell-light.png), [dark](evidence/2026-12-21-feature-9-slice-3/shell-dark.png) | text mark and collapse button, switcher, flat list, user menu at the foot. Active item measured: fill `rgb(238, 243, 255)`, icon `rgb(31, 94, 255)`, no shadow, no edge border |
| 14 | Rail, tooltips, kept across reload | e2e `collapses to a rail`; [rail](evidence/2026-12-21-feature-9-slice-3/shell-rail-light.png) | 240 → 56 px; "Orders" keeps its name and shows a tooltip; `pns_sidebar=rail` set; after reload the server paints the rail; Expand gives 240 px |
| 14, 22 | Slide over below 768 px, no sideways scroll | e2e `below 768 px the menu button`; [390 px](evidence/2026-12-21-feature-9-slice-3/slide-over-390.png) | "Open menu" opens the "Menu" dialog from the left; picking Inventory closes it and opens the page; at 390 px `scrollWidth` is at most 390 on `/`, `/inventory`, `/settings` |
| 22 | Nothing scrolls sideways from 768 up | live script, `/`, `/orders`, `/settings`, `/design-system` at 768, 1024, 1280 | `scrollWidth` equals the width on all twelve (closes the slice 2 owed item: the old 200 px column is gone) |
| 15 | Each role sees exactly its items, in order | e2e, six roles (admin, finance, supervisor, operator, client admin, client viewer) on real accounts; `lib/nav.test.ts` pins the matrix from `permissionsFor` | each role's sidebar matches the expected list in order |
| 16 | Hidden URLs answer the not found page with the shell | same six e2e tests: each hidden item's URL | 404 status, "Not found" heading, sidebar present; an unknown URL gives the same page |
| 17 | Placeholders name their phase | e2e `placeholders name their phase` | each of the nine items shows its name and "This screen is not built yet. It arrives in Phase N: …"; `/settings/users` and `/settings/invites` redirect to `/users` and `/users/invites` |
| 18 | `/me/context` shape, limits, switcher | `me-context.e2e.test.ts` (9); e2e `the client switcher`; `lib/context.test.ts` | 500 client cap with `clientsTruncated`; no audit row or event. In the app (admin): "All clients" with two made up clients; the pick shows on other pages and after reload; a bogus cookie id is ignored; sign out clears it |
| 19 | Isolation and the cookie never read by the server | `me-context.e2e.test.ts` | org A and B see only their own; supervisor and operator only their warehouses' clients; client roles only their clients; no money or customer fields; 401 signed out, 403 without two factor; a `pns_client` naming an org B client changes neither `/me` nor `/me/context` |
| 21 | Old pages on the new components | file review; e2e `auth.spec.ts` (6) through every page | sign in, code, forgot and reset password, invite, account security, invites, users all on Field, Input, Button, Select, Checkbox, DataTable, Tag; `app/ui.tsx` and the whole legacy CSS block deleted |
| 23 | `/me` fails (not 401): error page with Retry | live: signed in, then the API stopped, then `/orders` loaded; [screenshot](evidence/2026-12-21-feature-9-slice-3/me-failed.png) | status 500, "The app could not be loaded" with a Retry button |
| 23 | `/me/context` fails: shell still renders | e2e `when the context call fails` (route returns 500) | sidebar and page render; switcher reads "Clients unavailable" with Retry; Retry after the route is restored clears it |

## After the Fable review
The review found a blocker (the query cache outlived sign out) and two majors (Retry did not fetch again; the `sr-only` table header widened `/users`). Each is fixed and held by a test; see the Resolution table in [the review](2026-12-21-feature-9-slice-3.md). AC-23's Retry was rechecked live: API stopped, the error page shown, API restarted, one Retry loaded Orders. AC-22 now covers `/users` and `/users/invites` at 390 and 768 px.

## Checks run
- `pnpm run ci`: green (web 317 tests; api 134; db 67; worker 23; domain 20; shared 10; email 5).
- `pnpm e2e`: 55 of 55 after the review fixes (auth 6, axe 10, components 19, showcase 4, shell 16).

## For /check review
- `requireNav` is only for comfort; every API endpoint still authorises on its own.
- `pns_client` is read only in the browser (`lib/context.ts`, `use-client-pick.ts`), never sent as authority.
- `PUBLIC_RATE_LIMIT_MAX`: a test-only setting, refused on staging and production.
- The warehouse rule in `/me/context` (scope "all", then `user_scopes`, then the clients' warehouses).
