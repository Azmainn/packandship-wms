# 0008. Design system and app shell

**Date**: 2026-12-21
**Status**: Accepted (owner answers recorded 21 Dec 2026; built in three slices; three build amendments of 21 Dec 2026 below)

## Summary

This spec sets the look and the frame every later screen is built in. One set of design tokens (named values for colour, type, spacing and shape) in the invoice style, one set of reusable components (table, drawer, filters, status pills, dialogs), and one left sidebar that shows each of the six roles only the items it may use. It is built before any page so that pages reuse parts instead of inventing them. For building, it means three slices: tokens and `design.md`, then the components with a showcase page, then the shell with the existing pages moved onto it.

## Requirements

**User stories**:
- As a warehouse operator, I want a sidebar with only my floor work and large scan targets, so that I can work fast without hunting.
- As a client user, I want to see only my own client's name and my own items, so that the portal feels like mine and shows nothing else.
- As an admin, I want to pick one client at the top and have every list follow it, so that I do not filter each screen again.
- As Alif (who builds the later pages), I want one table, drawer and filter bar that already handle loading, empty and error, so that each page is only its own content.
- As the owner, I want one page that shows every component in every state, so that I can approve the look in one sitting.
- As a keyboard or low vision user, I want visible focus and readable contrast everywhere.

**Acceptance criteria** (the contract; each is checked on its own):

- **AC-1**: Every colour, font size, radius, shadow and duration used in `apps/web` comes from a token defined in `apps/web/app/globals.css`, and every spacing value is a whole step of the one 4 px spacing token, plus the single 2 px half step (`*-0.5`); the test rejects any other fractional spacing class (`p-1.5`, `gap-2.5`). Tailwind's stock colour, text size, radius and shadow scales are removed, so only our tokens exist as classes. A Vitest test fails on a raw colour (`#hex`, `rgb(`, `hsl(`, `oklch(`), a raw arbitrary value in a class (`w-[13px]`, `text-[#333]`), or an inline `style` outside the token file. A line may opt out only with a `token-exempt: <reason>` comment on it.
- **AC-2**: The token values match the token table in Feature design, in light and in dark. Inter is served from our own origin with tabular digits on money, and no page asks another origin for a font, icon or style (a Playwright test fails on any such request while loading the showcase page).
- **AC-3**: A Vitest test reads the token values from `globals.css` and checks the contrast pairs listed in Feature design in both themes: text pairs at 4.5 to 1 or better, non text pairs (icons, control borders, focus ring, status dots) at 3 to 1 or better. Placeholder text is the one accepted exception (owner, 21 Dec 2026), and no field uses a placeholder as its only label.
- **AC-4**: Settings has an Appearance choice of Light, Dark and Match device. A browser with no stored choice gets Light, whatever the device prefers. The choice survives a reload with no flash of the other theme. "Works in both" is checked two ways: the dark runs of the axe scan in AC-12, and a full page Playwright screenshot of the showcase page in each theme, saved with the verify ledger for the owner's approval (kept as evidence, not compared pixel by pixel).
- **AC-5**: `design.md` exists at the repo root and covers colour roles, type, spacing, shape, shadow, icons, each component with its states, and the do and don't rules. It names `globals.css` as the home of the values and repeats the three amendments to `ARCHITECTURE.md` section 15 recorded below.
- **AC-6**: The component set in Feature design exists under `apps/web/components/`, built from shadcn/ui source on the Radix base. Icons come only from `@phosphor-icons/react` (Light weight; Regular only on the active sidebar item), and a test fails on any `lucide` import. Toasts come only from Sonner, through one `<Toaster />` at the bottom right, styled with our tokens.
- **AC-7**: The table shows Previous and Next over the existing cursor, with no page numbers and no totals. It has four states: loading (skeleton rows), ready, empty (a message and an optional action) and error (a message and Retry). Rows can be selected up to a cap the page gives; at the cap the other checkboxes are disabled and say why. The selection is kept by row id and survives Previous and Next, and the count in the bulk bar covers every page. The header checkbox acts on the current page only: it selects that page's unselected rows from the top until the cap is reached (then shows the cap notice), shows a mixed state when only some of the page is selected, and when the whole page is selected it clears that page's rows and leaves other pages' picks alone. The bulk bar appears only when at least one row is selected, is fixed to the bottom of the window, shows the count and a Clear button, and never hides the focused row. Money columns are right aligned with tabular digits.
- **AC-8**: The detail drawer opens from the right and keeps its open state in the URL, so a link opens it and Back closes it. Esc and the close button close it, focus stays inside while it is open and returns to the row that opened it. It has loading, error with Retry, and not available states.
- **AC-9**: The filter bar shows the filters a page marks as primary, and puts the rest behind one More filters button, never deeper than that one level. More filters shows how many of its filters are active, and Clear all resets everything. A time range control offers Today, Week, Month, Quarter and Lifetime.
- **AC-10**: A change to money or a destructive change is confirmed in a dialog, never a toast. The dialog says what will happen in one sentence, names the action on its button (for example "Void label"), and puts first focus on Cancel.
- **AC-11**: Controls are 36 px tall by default. They are 44 px tall when the pointer is coarse, when the window is narrower than 768 px, or inside a container marked `data-density="touch"` (scan screens set it). The scan input is 48 px tall. No interactive target on the showcase page is smaller than 24 by 24 px. A Playwright test measures all of this on the showcase page.
- **AC-12**: Every interactive element can be reached and used with the keyboard alone and shows a 2 px focus ring. The shell has a skip link to the page content. An axe scan (`@axe-core/playwright`, WCAG 2.2 level A and AA rules) of the showcase page, the Overview page and the sign in page finds no serious or critical issue, in light and in dark, at 1280 px and at 390 px wide.
- **AC-13**: The sidebar follows the layout of `design-refs/sidebar-inspiration.png` in the section 15 look: the text mark "Pack&Ship" with a collapse button beside it, the client switcher under it, one flat list of icon and label items with no dividers, headings or nested items, and the user menu at the bottom. The active item is a rounded rectangle with a flat faint blue fill and a blue icon, with no glow and no edge bar. The sidebar sits on the grey ground with no panel or border of its own. There is no global top bar and no global search.
- **AC-14**: The collapse button turns the sidebar into an icon rail (each icon keeps its name for screen readers and shows it in a tooltip) and back, at any width from 768 px up, and the state is remembered on that device with no flash on reload. In the rail the client switcher shrinks to its tile: a tooltip gives the current label, and a click opens the same client menu as a popover beside the rail (no menu when the caller sees one client). Below 768 px the sidebar is a slide over menu opened from a menu button in the page title strip.
- **AC-15**: The sidebar lists the twelve items in this fixed order: Overview, Orders, Dispatch, Inventory, Warehouse, Shipments, Returns, Store management, User management, Billing, Reports, Settings. Each role sees exactly the items in the role matrix in Feature design, in that order, and nothing else. A unit test pins the whole matrix from `permissionsFor(role)`, and a Playwright test signs in as each of the six roles and reads the sidebar.
- **AC-16**: Opening the URL of an item the role may not use shows the not found page, the same one an unknown URL shows, with the shell around it. Hiding is only for comfort: the API still refuses the action (spec 0005).
- **AC-17**: Each item whose screen is not built yet (Orders, Dispatch, Inventory, Warehouse, Shipments, Returns, Store management, Billing, Reports) opens a placeholder sheet with the item's name and the sentence "This screen is not built yet. It arrives in Phase N: <phase name>.", using the phases in Feature design. Overview keeps today's simple page. User management is at `/users` with pill tabs Users and Invites, and `/settings/users` and `/settings/invites` redirect to them. Settings is at `/settings` with Appearance and a link to `/account/security`.
- **AC-18**: `GET /api/v1/me/context` returns the clients and warehouses the caller may see (shape in Feature design). The switcher shows "All clients" plus each client when the caller sees two or more, the one client's name with no menu when the caller sees exactly one, and "No clients yet" when none. A warehouse name shows under it when there is exactly one. The pick is remembered on that device, applies on every screen until changed, falls back to no selection when the stored client is no longer in the list (the label rules then apply, so a user left with one client sees that client's name, not "All clients"), and is cleared at sign out.
- **AC-19**: The selected client is only a filter: the server never reads `pns_client`. A test sends that cookie holding another org's client id and the answers of `/me` and `/me/context` do not change, and a unit test shows `lib/context.ts` gives a selected id only when it is in the caller's list. An integration test with two orgs (org A and org B, each with its own clients and warehouse) calls `GET /api/v1/me/context` as each of the six roles in org A and shows only in scope rows come back: the org A admin and the org A finance user get every org A client and warehouse and nothing of org B; a supervisor and an operator get only their warehouses and those warehouses' clients; a client admin and a client viewer get only their own clients; archived rows are left out; a signed out caller gets `401`; a role that must have two factor but has not set it up gets `403 MFA_ENROLLMENT_REQUIRED`; and no response field carries money or customer details.
- **AC-20**: `/design-system` shows every token and every component in every state (including hover, focus, disabled, loading, empty, error, long text) in both themes, using made up data only. It needs a signed in user, is not in the sidebar, and shows the not found page when `DEPLOY_ENV` is `production`.
- **AC-21**: The existing pages (sign in, sign in code, forgot password, reset password, invite, account security, invites, users) use the new components, the old classes in `globals.css` are gone, and the product name reads "Pack&Ship" in the sidebar, the browser title, sign in and invite. The existing auth e2e suite passes, with its names, headings, navigation steps and selectors updated for the new components and routes while preserving the same auth checks.
- **AC-22**: From 768 px up, no page scrolls sideways. Below 768 px the shell works through the slide over menu and a wide table scrolls sideways inside its own sheet, while the page itself does not.
- **AC-23**: When `/me` cannot be loaded (not a `401`), the app shows an error page with Retry. When `/me/context` cannot be loaded, the shell still renders and the switcher shows "Clients unavailable" with Retry. `error` and `not-found` screens exist for the app area and use the tokens; a `loading` screen exists only on pages with no route guard (amendment A1).
- **AC-24**: Pure formatters exist and are unit tested: money from integer cents (`123456` shows `$1,234.56`), weight from ounces (`20` shows `1 lb 4 oz`, `12` shows `12 oz`, `16` shows `1 lb`), and dates and date times that take the time zone as an explicit input.
- **AC-25**: A status pill is a neutral pill with one coloured dot and a label. There are five dot tones (grey, blue, green, amber, red). All ten order statuses have a label and a tone in one table, and a test fails if a status in the database list has none.

## Decision

**Chosen option**: Option 1: shadcn/ui source components on Tailwind 4 tokens, with an in app showcase page (see [rationale.md](rationale.md)).

Tokens are CSS variables in one file, mapped into Tailwind. Components are shadcn/ui source files we own and restyle (Radix base, as spec 0001 fixed), plus a small set of our own composites. One nav table drives both the sidebar and the route guard. Preferences live in the browser, so no table is added. (basis: spec 0001, UI components row; `ARCHITECTURE.md` section 15; spec 0005 AC-8)

**Owner decisions (21 Dec 2026)**: the `ARCHITECTURE.md` v3 nav list with Reports and Settings as two items; the role matrix derived from spec 0005 with no new permission; every allowed item shown from day one with placeholder sheets; tablet and up fully designed, phones get a working shell; small label text `#6b6b6b`; the text mark "Pack&Ship"; the sidebar image used for layout only; no prototypes, the look is approved on the showcase page after the build.

**Amendments to `ARCHITECTURE.md` section 15 recorded here** (the file itself is not edited by this spec):
1. **Label grey** (owner, 21 Dec 2026): small label text uses `#6b6b6b`. `#8a8a8a` stays only for icons, placeholders and large text (24 px and up, or 18.66 px and up in bold). Reason: `#8a8a8a` measures 3.45 to 1 on white and 3.14 to 1 on `#f4f4f4`, under the 4.5 to 1 bar for small text.
2. **Sheet shadow** (spec writer's call from the references, 21 Dec 2026; owner confirms with this spec): a sheet is white with 4 px corners, no border and one soft neutral shadow, as the invoice reference shows. Section 15 bans only coloured shadows, so this adds to it. In dark mode the sheet has a thin line and no shadow.
3. **Control border** (owner, 21 Dec 2026): inputs, checkboxes and outline buttons have a 1 px `#8a8a8a` edge (`#858585` in dark), so the edge of a control reaches 3 to 1 against the sheet and the ground. Section 15's thin `#ececec` lines stay for rows and dividers.

**Implementation skills**: `shadcn` (`shadcn-ui/ui`, `.agents/skills/shadcn/`; read `design-system.md`, `design-system-page.md`, `customization.md`, `rules/icons.md`, `rules/base-vs-radix.md`) · `tanstack-table` and `tanstack-query` (`tanstack-skills/tanstack-skills`, `.agents/skills/`) · `vercel-react-best-practices` (`vercel-labs/agent-skills`, `.agents/skills/`) · `playwright-cli` (`microsoft/playwright-cli`, `.agents/skills/`) · `nestjs-feature` and `nestjs-testing` (`nestjs/agent-skills`, `.agents/skills/`) for the one endpoint. Also read `apps/web/AGENTS.md` (Next 16 differs from older versions; its docs are in `node_modules/next/dist/docs/`).

## Feature design

### Tools and where things live

| Concern | Choice |
| --- | --- |
| Styling | Tailwind CSS 4 through `@tailwindcss/postcss`; tokens in `apps/web/app/globals.css` |
| Components | shadcn/ui source, Radix base (`--base radix`), in `apps/web/components/ui/`; `apps/web/components.json` holds the config |
| Our composites | `apps/web/components/app/` (table, bulk bar, filter bar, drawer, confirm dialog, status pill, states, page header, money, weight, product photo, scan input, placeholder page) |
| Shell | `apps/web/components/shell/` (app shell, sidebar, client switcher, user menu) |
| Icons | `@phosphor-icons/react`. Set shadcn's `iconLibrary` to Phosphor if the CLI offers it; otherwise swap the generated icon imports by hand |
| Table and data | `@tanstack/react-table` (server paged mode) and `@tanstack/react-query`, one `QueryClientProvider` |
| Theme | `next-themes` (class on `<html>`, default `light`, system allowed), as the `shadcn` skill prescribes for Next.js |
| Toasts | `sonner` (already installed) |
| Font | Inter variable from `@fontsource-variable/inter`, loaded with `next/font/local`. If the file cannot be resolved inside the package under pnpm, copy the Latin variable `woff2` and its licence into `apps/web/app/fonts/` |
| Checks | `@axe-core/playwright` (dev only) |
| Helpers | `apps/web/lib/nav.ts`, `lib/context.ts`, `lib/format.ts`, `lib/status.ts` |

Versions found on npm on 21 Dec 2026: `tailwindcss` 4.3.5, `shadcn` 4.24.1, `@phosphor-icons/react` 2.1.10, `@tanstack/react-table` 9.3.4, `@tanstack/react-query` 5.108.9, `next-themes` 0.4.6, `@axe-core/playwright` 4.14.1, `@fontsource-variable/inter` 5.3.2. Pin exact versions; pnpm refuses a package published in the last day, so take the one before if that happens.

**Token test scope (AC-1)**: every `.ts`, `.tsx` and `.css` file under `apps/web/app`, `apps/web/components` and `apps/web/lib`, leaving out test files, `apps/web/e2e` and `globals.css` itself. A bracket that holds a selector or a state (`data-[state=open]:`, `[&_svg]:`) is fine, and so is a class that points at a token variable (`w-(--sidebar-width)`). A bracket that holds a raw length, number or colour is not.

**Data model sketch**: no table, column or migration. Three values live in the browser:

| Value | Where | Content | Default |
| --- | --- | --- | --- |
| Theme | browser storage written by `next-themes` | `light`, `dark` or `system` | `light` |
| Sidebar open or rail | the `pns_sidebar` cookie (`rail` or `open`; amendment A3) | open or closed | open |
| Selected client | cookie `pns_client` (`Path=/`, `SameSite=Lax`, one year, `Secure` on https, readable by script) | one client id, or absent for all | absent |

**State transitions**: none.

### Token table

Variable names follow shadcn's role names where one exists, so generated components work unchanged. Note the naming trap: in code `--primary` is our one accent blue, and shadcn's `--accent` is only the grey hover fill.

| Role | Variable | Light | Dark |
| --- | --- | --- | --- |
| Ground | `--background` | `#f4f4f4` | `#0f0f0f` |
| Text | `--foreground`, `--card-foreground`, `--popover-foreground`, `--secondary-foreground`, `--accent-foreground` | `#111111` | `#f2f2f2` |
| Sheet and overlays | `--card`, `--popover` | `#ffffff` | `#191919` |
| Sheet line (dark only) | `--sheet-line` | `transparent` | `#2a2a2a` |
| Sheet and overlay shadow | `--shadow-sheet` | `0 1px 2px rgb(0 0 0 / 0.04), 0 8px 24px rgb(0 0 0 / 0.06)` | `none` |
| Main action fill | `--primary` | `#1f5eff` | `#1f5eff` |
| Main action text | `--primary-foreground` | `#ffffff` | `#ffffff` |
| Quiet fill (pill tags, hover on a sheet) | `--secondary`, `--muted`, `--accent` | `#f2f2f2` | `#232323` |
| Hover fill on the ground (sidebar) | `--sidebar-accent` | `#e8e8e8` | `#232323` |
| Label text (small) | `--muted-foreground` | `#6b6b6b` | `#a3a3a3` |
| Subtle (icons, placeholders, large text) | `--subtle` | `#8a8a8a` | `#858585` |
| Selected fill (active nav item, selected row or option) | `--selected` | `#eef3ff` | `#18233d` |
| Blue icon on the selected fill (active nav icon, selected option mark) | `--selected-foreground` | `#1f5eff` | `#7ea2ff` |
| Line (row and divider) | `--border` | `#ececec` | `#2a2a2a` |
| Control border (inputs, checkboxes, outline buttons) | `--input` | `#8a8a8a` | `#858585` |
| Focus ring | `--ring` | `#1f5eff` | `#7ea2ff` |
| Danger fill, with white text | `--destructive` | `#b42318` | `#b42318` |
| Danger text | `--destructive-text` | `#b42318` | `#ff8a7a` |
| Status dots | `--tone-grey`, `--tone-blue`, `--tone-green`, `--tone-amber`, `--tone-red` | `#8a8a8a`, `#1f5eff`, `#178a48`, `#b86e00`, `#d92d20` | `#858585`, `#7ea2ff`, `#3ecf7a`, `#f0a83a`, `#ff6b5c` |
| Sidebar surface and text | `--sidebar`, `--sidebar-foreground` | same as ground and text | same as ground and text |

Other tokens:

| Kind | Tokens |
| --- | --- |
| Type | Inter. Sizes with line height: 12/16 (labels, grid meta), 13/20 (grid text), 14/20 (body, default), 16/24 (scan screens, section titles), 20/28 (page title), 28/36 (large numbers). Weights 400, 500, 600. Money and counts use tabular digits |
| Spacing | one base of 4 px; every gap and padding is a whole step of it. The only fraction allowed is `0.5` (2 px) |
| Shape | sheet 4 px; control and nav item 8 px (shadcn `--radius` is 8 px); buttons, tabs and tags fully round (pill) |
| Control height | `--control-h`: 36 px, or 44 px under touch density (AC-11); `--scan-h`: 48 px; small button 28 px |
| Sidebar | 240 px open, 56 px rail; icons 20 px |
| Drawer | 480 px, a wide variant of 640 px, full width below 768 px |
| Table row | at least 40 px, 44 px under touch density; header with no fill, grey sentence case labels |
| Motion | 150 ms ease out; none when the device asks for reduced motion |
| Breakpoints | 768, 1024, 1280 px |

Text rules: labels are grey and sentence case; uppercase only for the small eyebrow over a sheet title. Values are near black at weight 500. Text is left aligned, money right aligned. Links are near black (`--foreground`) and underlined, never blue: section 15's list of where the accent may appear has no links.

**Contrast pairs the test checks (AC-3)**, in both themes. Text, 4.5 to 1: `--foreground` on `--background`, `--card`, `--secondary` and `--selected`; `--muted-foreground` on `--background`, `--card` and `--secondary`; `--primary-foreground` on `--primary`; `--destructive-text` on `--background` and `--card`; white on `--destructive`. Non text, 3 to 1: `--selected-foreground` on `--selected`; `--subtle` on `--card` and `--secondary`; `--input` on `--background` and `--card`; `--ring` on `--background` and `--card`; each `--tone-*` on `--card` and `--secondary`. The values above were measured and pass (for example `#6b6b6b` is 5.33 on white and 4.85 on the ground; white on `#1f5eff` is 5.12; `#7ea2ff` is 7.12 on the dark sheet).

### Component set (AC-6 to AC-10, AC-25)

| Component | What it must do |
| --- | --- |
| Button | Pill. Variants: primary (blue fill), secondary (outline), ghost, danger. Sizes: default, small, icon. Loading keeps its width and disables it |
| Input, Select, Checkbox, Switch, Combobox | Token heights; visible label always |
| Field | Label, control, hint, and an inline error tied to the control for screen readers |
| Tabs | Pill tabs. Page level tabs are links with their own URL |
| Tag | Faint grey fill, no border, dark text, optional small icon |
| StatusPill | Tag plus one tone dot; label and tone from `lib/status.ts` |
| DataTable, Pager, BulkBar | AC-7. Built on TanStack Table in server paged mode; paged by `usePagedList` (`lib/paged-list.ts`). Props: columns, rows, row id, state (`loading`, `ready`, `empty`, `error`), `onRetry`, empty content, optional selection (`selectedIds`, `onChange`, `max`), pager, `drawer` (rows open a record), bulk actions. No sorting control in this feature (lists are newest first) |
| FilterBar, TimeRange | AC-9. The page passes each filter marked primary or secondary, with its current value and its default; a filter counts as active when the two differ. TimeRange only reports one of `today`, `week`, `month`, `quarter`, `lifetime`; it does no date maths, and what "Today" means in time zone terms is left to the Orders spec |
| DetailDrawer | AC-8. A `useDrawerParam(name)` helper reads and writes the search param with a history push |
| ConfirmDialog | AC-10. Normal and danger variants |
| Dropdown menu, Tooltip, Popover | From shadcn, restyled |
| Toaster | One, bottom right, token styled, Phosphor icon by type (success, error, info), follows the theme |
| Progress, Skeleton | Progress fill is the accent |
| EmptyState, ErrorState | Icon, title, one sentence, optional action; ErrorState takes the message from `messageOf` and a Retry |
| PageHeader | Title, optional pill tabs, and one slot for the single main action (one slot only, so a page cannot have two). Holds the menu button below 768 px |
| Sheet | The white surface. Variants: page and narrow (the centred sign in size) |
| Money, Weight | Render through `lib/format.ts`; Money is right aligned with tabular digits |
| ProductPhoto | Takes `src` or null; sizes 40 and 64 px; a neutral tile with an image icon when there is no photo or it fails to load |
| ScanInput | 48 px, takes focus on mount and keeps it, calls `onScan(value)` on Enter with the trimmed value, ignores empty input, clears itself, and announces the last result politely. It does not dedupe; the server's `scan_id` does |
| PlaceholderPage | AC-17 |

Later features add their own parts (KPI card, charts, rate list) in their own specs.

### Nav table, routes and role matrix (AC-15 to AC-17)

`apps/web/lib/nav.ts` holds the one table. An item shows when the role holds any of its actions (`meCan`). `A` admin, `F` finance, `S` supervisor, `O` operator, `CA` client admin, `CV` client viewer.

| # | Label | Route | Icon (Phosphor) | Shown when the role holds any of | A | F | S | O | CA | CV | Until built |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Overview | `/` | `House` | `me.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | today's simple page |
| 2 | Orders | `/orders` | `Receipt` | `orders.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | Phase 1: OMS core |
| 3 | Dispatch | `/dispatch` | `Truck` | `dispatch.work` | ✓ |  | ✓ | ✓ |  |  | Phase 3: Warehouse |
| 4 | Inventory | `/inventory` | `Stack` | `stock.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | Phase 1: OMS core |
| 5 | Warehouse | `/warehouse` | `Warehouse` | `stock.work` | ✓ |  | ✓ | ✓ |  |  | Phase 3: Warehouse |
| 6 | Shipments | `/shipments` | `Package` | `labels.buy` | ✓ |  | ✓ | ✓ |  |  | Phase 2: Shipping MVP |
| 7 | Returns | `/returns` | `ArrowUUpLeft` | `returns.work`, `returns.request` | ✓ |  | ✓ | ✓ | ✓ |  | Phase 3: Warehouse |
| 8 | Store management | `/stores` | `Storefront` | `clients.manage` | ✓ |  |  |  |  |  | Phase 1: OMS core |
| 9 | User management | `/users` | `Users` | `users.read` | ✓ |  |  |  | ✓ |  | built (tabs: Users at `/users`, Invites at `/users/invites`, shown with `invites.read`) |
| 10 | Billing | `/billing` | `Wallet` | `billing.read` | ✓ | ✓ |  |  | ✓ | ✓ | Phase 2: Shipping MVP |
| 11 | Reports | `/reports` | `ChartBar` | `reports.read` | ✓ | ✓ | ✓ |  | ✓ | ✓ | Phase 4: SKU batches and billing |
| 12 | Settings | `/settings` | `GearSix` | `me.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | built (Appearance, account link) |

Counts: admin 12, finance 6, supervisor 9, operator 8, client admin 8, client viewer 6. If an icon name is missing in the installed Phosphor version, take the nearest and note it in `design.md`.

- An item's phase is the phase in which its first screen ships. Inventory names Phase 1 because the product catalog (feature 13, Phase 1) is the first screen under Inventory; stock by location, adjustments and counts follow in Phase 3.
- The active item is the one whose route is the longest prefix of the current path; Overview is active only on `/`.
- A later feature that adds a read action for Shipments, Returns or Store management may widen that row in its own spec; this spec adds no permission.
- Route guard: each page under the shell calls one server helper with its nav key; a role holding none of the item's actions gets `notFound()`. A tab's page also checks the tab's own action (`/users/invites` needs `invites.read`). `requireReadyMe` is wrapped in React `cache`, so the layout and the page share one `/me` call per render.
- The skip link reads "Skip to content" and is the first focusable element of the shell.
- The Overview page keeps its health status and takes the title "Overview" (today its heading is the product name).
- `/account/security` stays outside the shell (the two factor redirect targets it) and keeps its "Back to the app" link. `/design-system` is under the shell with no active item.
- User menu: shows `me.name`, or `me.email` when the name is empty, and a role label from a display only map (Admin, Finance, Supervisor, Operator, Client admin, Client viewer; an unknown role string is shown as is). It links to Account security and holds Sign out. The map is never used to decide access.

### API surface

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/me/context` | GET | none | `{ clients: [{ id, code, name }], clientsTruncated: boolean, warehouses: [{ id, code, name }] }` | session; `@Can("clients.read")` (all six roles); two factor rules as any normal route | `401` no session; `403 MFA_ENROLLMENT_REQUIRED` |

- Lives in the existing `v1/me` controller (`apps/api/src/auth/me.controller.ts`, a two key path). Runs inside `withScope`, so row level security filters clients.
- `clients`: rows the scope can see that are not archived, ordered by `name` then `code`, at most 500. "Archived" means either mark: a row is left out when `archived_at` is set or `status` is `archived` (spec 0002 sets both together; filtering on both covers a row where they disagree). The same rule applies to warehouses. Query 501 and set `clientsTruncated` when more exist; the switcher then says it shows the first 500.
- `warehouses`, ordered by `code`, by the first rule that fits: when the scope is `"all"`, every warehouse of the org that is not archived; when the caller's own `user_scopes` rows name warehouses (supervisor, operator), exactly those, so a warehouse with no clients yet still shows; otherwise (client roles) the distinct warehouses of the clients returned. No role string is checked. Warehouses and `user_scopes` are org readable under row level security already, and only id, code and name leave.
- A read: no audit row, no event. The response has a Zod schema on both sides.

**Value sourcing**:

| Action | Value produced or displayed | Source |
| --- | --- | --- |
| Render sidebar | which items show | `me.permissions` from `GET /api/v1/me` (spec 0005) against the nav table |
| Render sidebar | active item | current path (client side) and the nav table routes |
| Render sidebar | brand text | the constant "Pack&Ship" |
| Render sidebar | open or rail on first paint | the sidebar cookie, read in the server layout; open when absent |
| Client switcher | list of clients, truncation flag | `GET /api/v1/me/context` |
| Client switcher | selected client | cookie `pns_client`, accepted only if its id is in the list; else none |
| Client switcher | label | selected client's `name`; "All clients" when none and the list has two or more; the lone client's `name` when the list has one; "No clients yet" when empty; "Clients unavailable" when the call failed |
| Client switcher | warehouse line | `warehouses[0].name` when there is exactly one; hidden otherwise |
| Client switcher | tile beside the name | the first letter of the client's `name`, upper case; a stack icon for "All clients". In the rail only the tile shows, with the label in a tooltip and the menu in a popover |
| Pages (later) | client filter | `selectedClientId` from `lib/context.ts` (server helper and client hook), sent as an explicit query param |
| Sign out | clearing the pick | the sign out button deletes `pns_client` |
| User menu | name, role label | `me.name`, else `me.email`; `me.role` through the display map |
| Placeholder page | title, phase text | the nav table row (label, "Until built" column) |
| Appearance | current theme | `next-themes`; `light` when nothing is stored |
| Showcase page | whether it exists | `DEPLOY_ENV` (already validated in `apps/web/env.ts`), exposed as `webEnv.deployEnv`; hidden only for `production` |
| DataTable | rows, next cursor | the page's query; paging state from `lib/paged-list.ts` |
| DataTable | selection cap | the `max` the page passes |
| Money | text | integer cents plus currency `USD`, through `Intl.NumberFormat("en-US")`; a negative amount shows a leading minus sign. Formatters take numbers only; a page decides what a missing value shows |
| Weight | text | ounces (decimal): round to 0.1 oz first, then split into pounds (16 oz) and ounces; drop a zero part, and show `0 oz` for zero |
| Dates | text | an ISO timestamp plus an explicit IANA time zone, through `Intl.DateTimeFormat("en-US")`, as `Dec 21, 2026` or `Dec 21, 2026, 3:04 PM`; the pages in this feature pass the browser's zone and format after hydration (`lib/hydrated.ts`) |
| StatusPill | label, tone | `lib/status.ts` (table below) |
| Role matrix test | expected items | `permissionsFor(role)` from `@pns/domain` |

Status table (`lib/status.ts`); later features add package dispatch stages here:

| Status | Label | Tone |
| --- | --- | --- |
| `NEW` | New | grey |
| `READY_TO_SHIP` | Ready to ship | blue |
| `PROCESSING` | Processing | blue |
| `SHIPPED` | Shipped | green |
| `DELIVERED` | Delivered | green |
| `ON_HOLD` | On hold | amber |
| `AWAITING_STOCK` | Awaiting stock | amber |
| `PARTIALLY_SHIPPED` | Partially shipped | amber |
| `RETURN_IN_PROGRESS` | Return in progress | amber |
| `CANCELLED` | Cancelled | grey |

Red is kept for failures (a failed label attempt, an invalid address, a failed sync), which later features map. The test for AC-25 compares the table's keys with `ORDER_STATUSES` from `@pns/db` (already a dev dependency of the web app).

**Key invariants**:
- The sidebar order never changes; hiding an item never moves the others relative to each other.
- The web never checks a role string to decide access; only `meCan` on `/me` permissions. The server decides again on every call.
- The selected client never widens what a user can see and is never read by the server as authority. Rule for later specs: a call that filters by it takes the id from `lib/context.ts` and sends it as an explicit parameter, and every write names its client itself.
- One accent. Blue appears only where section 15 lists it: the one main button, the active nav item, selected rows and options, focus rings, progress bars and a chart's highlighted bar. Links are near black and underlined. Status dots are the only other colours, plus red for danger.
- One main action per page (PageHeader has one slot). Bulk actions only after a selection.
- No gradient, glow or coloured shadow anywhere. No Lucide. No toast for a money or destructive confirmation.
- Never more than two levels: the page, then one click (More filters, a drawer, Show more).
- The fixed bulk bar reserves its own height at the bottom of the page, so it never covers the focused element.
- The showcase page and all tests use made up data only.

**Security model**:
- Hiding nav items and pages is for comfort. Authorization stays in the API policy (spec 0005) and row level security (spec 0003).
- `GET /api/v1/me/context` runs under the caller's scope; a client user can receive only their own clients. Out of scope ids are simply absent. It returns names and codes only, no money and no customer details.
- `pns_client` holds one id and is readable by script on purpose (the switcher writes it). It is validated against the list on every render and is not a credential.
- Nothing personal is kept in browser storage: only a theme name, the sidebar state and one client id.
- No request goes to another origin for fonts, icons or styles (AC-2). The existing security headers stay as they are.
- The showcase page needs a session and is absent in production.
- No compliance scope is triggered: the feature stores and moves no customer data or money.

**Configuration required**: no new credential, and no new environment variable for staging or production. One test-only API setting, `PUBLIC_RATE_LIMIT_MAX` (amendment A2). `apps/web/env.ts` exposes the existing `DEPLOY_ENV` as `webEnv.deployEnv`. New packages are listed above; add any install script they need to `allowBuilds` in `pnpm-workspace.yaml`.

**Critical test scenarios**:
- Happy path: each of the six roles signs in and sees exactly its items in order; verifies **AC-15**.
- Auth and permission: an operator opens `/billing` and `/stores` by URL and gets the not found page; an unknown URL gives the same page; verifies **AC-16**.
- Auth and permission: with two orgs seeded, each of the six org A roles calls `/me/context`: the admin and the finance user get all of org A and nothing of org B; a supervisor and an operator get only their warehouses and those warehouses' clients (an empty warehouse still shows); a client admin and a client viewer get only their clients; an archived client and a client with `status` `archived` are absent; signed out gets `401`; an admin without two factor gets `403 MFA_ENROLLMENT_REQUIRED`; a `pns_client` cookie naming an org B client changes nothing; verifies **AC-19**.
- Token rule: adding `text-[#333]` or `style={{ color: "red" }}` to a component makes the token test fail; a `token-exempt` line passes; verifies **AC-1**.
- Contrast: changing `--muted-foreground` back to `#8a8a8a` makes the contrast test fail; verifies **AC-3**.
- Theme: pick Dark, reload, the first paint is dark; a fresh browser on a dark device still starts Light; a screenshot of the showcase page is saved in each theme; verifies **AC-4**.
- Accessibility: axe on the showcase, Overview and sign in pages in both themes and both widths; tab through the shell from the skip link; verifies **AC-12**.
- Sizes: measured heights on the showcase page at default and touch density; verifies **AC-11**.
- Table: loading, empty, error then Retry; select rows, go to Next and back, the picks are still there; the header checkbox near the cap fills only up to the cap; bulk bar appears and clears; verifies **AC-7**.
- Drawer: open from a row, URL changes, Back closes, Esc closes, focus returns to the row; a failed load shows Retry; verifies **AC-8**.
- Filters and dialog: More filters count and Clear all; the confirm dialog opens with focus on Cancel; verifies **AC-9**, **AC-10**.
- Shell: collapse to the rail, reload, still a rail with no flash; in the rail the tile's tooltip names the client and a click opens the client menu; at 390 px the menu button opens the slide over; verifies **AC-13**, **AC-14**, **AC-22**.
- Context: admin with three clients picks one, moves to another page, it stays; that client is archived, the next load shows "All clients"; a user whose stored client is gone and who has one client left sees that client's name; sign out clears the pick; a user with one client sees its name and no menu; verifies **AC-18**.
- Failure case: the context call fails and the shell still renders with "Clients unavailable" and Retry; `/me` fails with a `500` and the error page offers Retry; verifies **AC-23**.
- Placeholders and routes: `/orders` shows the Phase 1 sentence; `/settings/users` lands on `/users`; verifies **AC-17**.
- Showcase: present for a signed in user outside production; the guard function returns hidden for `production` (unit test); a signed out visit goes to sign in; verifies **AC-20**.
- No third party requests while loading the showcase page; verifies **AC-2**.
- Existing auth e2e suite passes after the restyle; verifies **AC-21**.
- Formatters and status table unit tests; verify **AC-24**, **AC-25**.
- `design.md` is present and a test checks that it names every component in the component set; verifies **AC-5**, **AC-6**.

## Build plan

Tracer Bullet (the project default): slice 1 proves the whole path once, from a token to a restyled real page with its tests, and the next two slices thicken it. Each slice is one build PR, matching the three boxes of issue 33.

**Slice 1: tokens, theme and `design.md`, proven on one real page**
1. Add Tailwind 4, the shadcn config (Radix base, Phosphor icons), Inter, `next-themes` and the `QueryClientProvider`; write the token table into `globals.css` for both themes and remove Tailwind's stock scales, satisfies **AC-1**, **AC-2**, **AC-4**.
2. Add the token test, the contrast test and the Lucide import test, satisfies **AC-1**, **AC-3**, **AC-6**.
3. Add Button, Input, Field, Sheet and the styled Toaster; move the sign in page onto them; start `/design-system` with the foundations (colour roles with measured contrast, type, spacing, shape, shadow, icons) and a theme switch; update the auth e2e name checks, satisfies **AC-2**, **AC-20**, **AC-21**.
4. Write `design.md` at the repo root, with the three section 15 amendments, satisfies **AC-5**.

**Slice 2: the component set and the full showcase**
5. Add the remaining primitives (Select, Checkbox, Switch, Combobox, Tabs, Tag, dropdown, tooltip, popover, Progress, Skeleton) with the density rule, satisfies **AC-6**, **AC-11**.
6. Add DataTable, Pager and BulkBar, satisfies **AC-7**.
7. Add DetailDrawer with `useDrawerParam`, FilterBar with TimeRange, and ConfirmDialog, satisfies **AC-8**, **AC-9**, **AC-10**.
8. Add EmptyState, ErrorState, PageHeader, Money, Weight, ProductPhoto, ScanInput, StatusPill, with `lib/format.ts` and `lib/status.ts` and their unit tests, satisfies **AC-6**, **AC-24**, **AC-25**.
9. Complete `/design-system` with every component in every state plus one made up orders screen built only from the parts; add the axe, size and no third party request Playwright tests; list every component in `design.md`, satisfies **AC-5**, **AC-11**, **AC-12**, **AC-20**.

**Slice 3: the shell, the context and the existing pages**
10. Add `GET /api/v1/me/context` with its Zod schema and its isolation and role tests (two org fixture, all six roles, the two factor refusal, the ignored cookie), satisfies **AC-18**, **AC-19**.
11. Add `lib/nav.ts`, the route guard helper and the matrix unit test, satisfies **AC-15**, **AC-16**.
12. Build the shell (sidebar, collapse and rail, slide over, skip link, client switcher with `lib/context.ts`, user menu) and the app area's `error`, `not-found` and `loading` screens, satisfies **AC-13**, **AC-14**, **AC-18**, **AC-22**, **AC-23**.
13. Add the nine placeholder pages, `/settings`, and `/users` with its tabs and the two redirects, satisfies **AC-17**.
14. Move the remaining existing pages onto the components, delete the old classes, rename to "Pack&Ship", satisfies **AC-21**.
15. Add finance, supervisor and client viewer users to the e2e setup and write the six role sidebar test, the URL guard test and the shell tests; rerun axe on Overview, satisfies **AC-12**, **AC-15**, **AC-16**.

## Consequences

**Positive**:
- Every later page starts from finished parts with loading, empty and error already handled.
- One nav table means the sidebar and the route guard cannot drift apart, and the role matrix is a reviewed snapshot.
- Contrast and token rules are tests, so the look cannot decay quietly.
- No schema change and no new environment variable.

**Negative / tradeoffs**:
- shadcn output needs real restyling work (pill shapes, token heights, no stock colours, Phosphor icons), and the token test will reject generated code until it is cleaned.
- Staging shows nine placeholder items until their phases land.
- Theme, sidebar state and client pick are per device, so they do not follow a user to another browser, and a shared station keeps the last theme.
- The table has no totals and no page numbers, because the cursor cannot give them.
- Dark mode doubles the visual checking of every later page, with no reference image for it.
- `next-themes` adds a small inline script; a strict content security policy later needs its nonce option.
- The endpoint sits in `apps/api/src/auth`, a two key path, so slice 3 needs both approvals.
- A client user can see the name of the warehouse that holds their stock. That is accepted; they ship inbound goods to it.
- Control borders at `#8a8a8a` are stronger than the invoice reference's faint lines; that is the price of findable inputs (amendment 3).
- Below 768 px the client and warehouse context sits inside the slide over menu, so on a phone it is not on screen until the menu is opened.

**Neutral**:
- The sidebar reflects permissions as of the last full page load; a role change shows after a reload, and the server refuses anything stale in the meantime.
- `apps/web` gains its first component folders; `/sync` should record the UI conventions in `AGENTS.md` after the build.
- The showcase page is the approval point for the look, in place of the HTML prototype.

## Follow-up

- [x] Fold the three section 15 amendments (label grey, sheet shadow, control border) into `ARCHITECTURE.md` at the next `/sync`, and drop or reword the prototype pointer in section 3 while `prototypes/oms-app/` is absent.
- [x] Correct issue 33: it still says "soft blue glow" (ADR 0001 says a flat faint fill) and names `invoice-reference.png` (the file is `.webp`).
- [ ] The owner approves the look on `/design-system` on staging after slice 2; changes come back as an update to this spec.
- [ ] The Orders spec (feature 17) decides which time zone "Today" uses and adds saved filters.
- [ ] The Shipments, Returns and Store management specs decide whether finance or client users get a read action, and widen their nav rows if so.
- [ ] Global search is not part of this feature; decide it with the Orders queue.
- [ ] Security hardening (feature 62): if a content security policy is added, pass a nonce to `next-themes`.
- [ ] Consider installing the `web-design-guidelines` and `frontend-design` skills that `docs/workflow.md` lists as kept; they are not in `.agents/skills/` today.
- [ ] If the doc sites become reachable (`www.w3.org`, `ui.shadcn.com`, `tailwindcss.com`, `www.nngroup.com`), add verified links to the References in `rationale.md`.

## Build amendments (21 Dec 2026)

Made during slice 3 and its Fable review, on the owner's standing instruction to take the recommended answer; listed here so the owner can overrule them.

- **A1. Loading screen only where no guard runs.** A `loading.tsx` above a page makes Next start the response before the page runs, so a guarded page's `notFound()` would answer `200` instead of `404` (AC-16). The loading screen sits on `/design-system` only; guarded pages render with no loading screen until a later feature needs one, placed below the guard.
- **A2. `PUBLIC_RATE_LIMIT_MAX`, test only.** One browser run accepts six invites and a reset from one address, past the public endpoints' 10 per 15 minutes. The API takes an optional `PUBLIC_RATE_LIMIT_MAX` (1 to 1000, default 10) that only the e2e stack sets; the env check refuses it when `DEPLOY_ENV` is `staging` or `production`.
- **Later (spec 0009, 22 Dec 2026):** the Store management row is built, so its placeholder and phase note are gone.
- **A1 changed (22 Dec 2026, Phase 0 audit FW-2):** `/design-system` has its own production check, so its loading screen made that page answer `200` too. No `loading.tsx` is left under `app/(app)/`; `apps/web/checks/loading.test.ts` keeps it so.
- **One query cache per signed in user (22 Dec 2026, audit FW-8):** the provider is `UserQueryScope`, keyed on the user, not one for the whole app.
- **A3. Our own sidebar cookie name.** The shell is our own component, not the shadcn sidebar, so there is no generated name to keep; it writes `pns_sidebar`, next to `pns_client`, with the same attributes.
- **Look changed by spec 0011 (23 Dec 2026, "New light").** Spec [0011](../0011-new-light-look/index.md) replaces this spec's token values, the contrast pair list of AC-3, the sizes of AC-11 (36 px becomes 32 px; rows are 44 px), the active item of AC-13 (a neutral grey fill, not blue), amendment 2 (the sheet and its shadow) and the part of amendment 3 about outline buttons. The invariant "No gradient, glow or coloured shadow anywhere" gains one exception, the primary button (spec 0011 AC-21). Everything else here stands: the nav table and role matrix, the routes and guards, the API, the context rules, how every component behaves, and the tests of all of it.

## Rationale

Reasoning, options and references: see [rationale.md](rationale.md).
