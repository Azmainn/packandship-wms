# 0008. Design system and app shell: rationale

The decision record for [index.md](index.md). A build does not need this file.

## Context

> ⚠️ Premise note: the clickable HTML prototype that `ARCHITECTURE.md` section 3, ADR 0001 and issue 33 point to is not in the repo and is not coming for now (owner, 21 Dec 2026). A design system built with no reference flows can drift from what the owner pictured. The framing used here: section 15 and the two images in `design-refs/` are the only look sources, the spec fixes every value it can, and the showcase page is the single approval point after the build. The topic also covers three build slices (tokens, components, shell). They stay in one spec because they share one token set, one test bar and one approval, and the owner accepted that on 21 Dec 2026.

The web app today is a handful of sign in and admin pages on about 180 lines of hand written CSS, with a five link sidebar. Phase 1 adds the Orders queue, a detail drawer, filters and imports, and every phase after adds more screens for six roles with different rights. `ARCHITECTURE.md` section 15 says to build the design system before pages, and specs 0004 and 0005 both left work for this feature: restyle the auth pages, and give the role based nav its real home.

The forces:

- **The look is decided, the values were not.** Section 15 and ADR 0001 decision 9 fix the direction (invoice style, light by default, one accent `#1F5EFF`, pills, thin lines, Inter, Phosphor Light, Sonner, no gradients or glows). They name five colours and no scale for type, spacing, shape or dark mode.
- **Two sources disagreed on the nav.** `ARCHITECTURE.md` section 6 lists Dispatch, Store management and User management; the blueprint section 05 lists Clients and folds users into Settings. Only Dispatch was settled by an ADR.
- **Section 15 disagreed with itself.** It names `#8a8a8a` for labels and also asks for readable contrast. Measured, `#8a8a8a` is 3.45 to 1 on white.
- **Six roles, one shell.** Staff and client users share one web app. What each sees must come from the permission table of spec 0005, with no role strings in the web code.
- **Warehouse floor use.** Scan stations need 44 px targets and a 48 px scan input; office grids need density. The smallest designed screen is a tablet (owner).
- **Small team, GA rigor.** Two developers plus agents build every later page. Rules that live only in a document decay, so the rules that matter need tests.
- **Privacy first.** Customer details are encrypted and nothing personal may sit in the browser or go to a third party.
- **No doc sites reachable** in the writing session, so tool behaviour was taken from the installed skills and package registry, and standards are cited by name.

Not deciding means each Phase 1 page invents its own table, colours and states, and the restyle later costs more than the system now.

## Options considered

### Option 1: shadcn/ui source on Tailwind 4 tokens, in app showcase (chosen)

Copy shadcn/ui components into `apps/web/components/`, restyle them to tokens held as CSS variables, add our own composites on top, and show everything on one in app page. (basis: spec 0001, UI components row; the `shadcn` skill)

**Pros**:
- Already the stack decision; accessible behaviour (focus traps, keyboard, roles) comes from Radix.
- We own the source, so pill shapes and the monochrome look are direct edits.
- The showcase runs in the real app, so the axe, size and contrast tests check what ships.

**Cons**:
- Generated code carries stock colours, arbitrary values and Lucide icons that must be cleaned to pass the token test.
- Upstream updates to a component are manual merges.

### Option 2: keep growing the hand written CSS

Extend today's `globals.css` classes and write each component by hand. The simplest path: no new packages.

**Pros**:
- Nothing to install, nothing to restyle, smallest bundle.
- Full control of every line.

**Cons**:
- We would write and test our own dialog, drawer, combobox and menu behaviour, the parts where accessibility bugs live.
- Contradicts spec 0001 and the installed skills.

### Option 3: a packaged, themed component library

Adopt a full library (Mantine or MUI class) and theme it.

**Pros**:
- The widest set of finished components, including a data grid and date pickers.
- Less code in our repo.

**Cons**:
- The invoice look fights the library's own look; deep overrides are fragile across upgrades.
- Reopens spec 0001 and drops Tailwind from the plan.

### Option 4: a separate `packages/ui` with Storybook

Same components as option 1, in their own workspace package with a Storybook site.

**Pros**:
- Clean boundary; ready if a second web app ever appears.
- Storybook gives per component docs and visual tests.

**Cons**:
- One web app today, so the package is an extra build step with one consumer.
- Storybook is a second toolchain to host and keep current; the owner wants one page to approve.

## Rationale

Option 1, because the forces point the same way. The look is fixed but needs owning at the source level, which copied components allow and a packaged library resists. The hard parts of a component set are focus and keyboard behaviour, which Radix already solves and option 2 would have us write again. One web app and a small team argue against a second package and toolchain (option 4); if a second app arrives, moving a folder into a package is cheap. Putting the showcase inside the app means the tests that guard contrast, sizes and tokens run against the shipped code, which is what makes the rules last with a small team.

The same reasoning shaped the smaller calls: values that the sources fix are copied exactly; values they leave open are chosen once, measured, and written into the token table so the build does not guess; and each rule the owner cares about (one accent, role matrix, contrast, target size) has a test.

### Decisions and who made them

Owner answers, 21 Dec 2026:

| # | Question | Answer |
| --- | --- | --- |
| Q1 | Which nav list | The `ARCHITECTURE.md` v3 list (basis: `ARCHITECTURE.md` section 6; ADR 0001 decision 1) |
| Q2 | Reports and Settings | Two items; operators need Settings but hold no reports permission |
| Q3 | Who sees each item | The matrix derived from spec 0005, no new permission (basis: spec 0005 permission table) |
| Q4 | Unbuilt pages | Show every allowed item now, with placeholder sheets naming the phase |
| Q5 | Smallest screen | 768 px and up fully designed; phones get a working shell and sideways scrolling tables |
| Q6 | Label grey | `#6b6b6b` for small labels; `#8a8a8a` only for icons, placeholders and large text (basis: WCAG 2.2 contrast minimum) |
| Q7 | Brand mark | The text "Pack&Ship" in Inter, no logo |
| Q8 | References | Sidebar image for layout only; no prototypes; approve the look on the showcase page |

Spec writer's calls (none overruled by the owner as of round 2; calls 22 to 27 and the write phase calls are confirmed with the spec), each with its runner up:

| # | Call | Runner up |
| --- | --- | --- |
| 1 | One spec, three build slices | An umbrella with three child specs, as issue 33 words it |
| 2 | Tailwind 4, shadcn/ui on Radix, TanStack Table and Query, Sonner, `@phosphor-icons/react` (basis: spec 0001; `AGENTS.md`, where a skill and spec 0001 differ the spec wins on the tool) | shadcn's newer default base |
| 3 | Components in `apps/web/components/` | A `packages/ui` package |
| 4 | Tokens as CSS variables in two layers, stock Tailwind scales removed, a test that fails on raw values (basis: issue 33 draft criterion 1) | Review by eye |
| 5 | `design.md` at the repo root (basis: `docs/workflow.md`, files table) | `apps/web/design.md` |
| 6 | Inter self hosted from npm through `next/font/local` (basis: privacy first, no third party requests) | `next/font/google` |
| 7 | Dark mode built now; Light, Dark, Match device; default Light; a lighter blue for icons and the focus ring on dark (basis: section 15, light by default with dark in Settings) | Tokens now, switch later |
| 8 | Preferences per device, no table | A `user_preferences` table |
| 9 | Client pick is a global filter, never an authority; one client shows as a fixed name (basis: `CLAUDE.md` rule 9, never trust client supplied tenant ids) | The pick carried in every URL |
| 10 | `GET /api/v1/me/context` for names (basis: `GET /invites/options` is limited to `invites.read`, so it cannot serve every role) | Names added to `/me` |
| 11 | One nav table for sidebar and route guard; not found for a page the role cannot use (basis: spec 0005 AC-4, out of scope answers 404) | A "no access" page |
| 12 | In app showcase at `/design-system`, absent in production (basis: issue 33 draft criterion 4; the `shadcn` skill's design system page guide) | Storybook |
| 13 | Sidebar layout from the inspiration image, look from section 15 (basis: `design-refs/README.md`; ADR 0001 decision 9) | A white sidebar panel with a thin line |
| 14 | 36 px controls, 44 px under touch density, 48 px scan input, rows about 40 px (basis: section 15 targets; `ARCHITECTURE.md` section 10 scan input; WCAG 2.2 target size) | 44 px everywhere |
| 15 | WCAG 2.2 level AA as the bar, checked with axe plus keyboard tests | Manual checks |
| 16 | Table on the keyset cursor with Previous and Next; drawer state in the URL (basis: `AGENTS.md`, list endpoints use the opaque keyset cursor) | Page numbers |
| 17 | Five dot tones mapped per status | One colour per status |
| 18 | A first component set sized to Phase 1 needs | Install every shadcn component |
| 19 | Restyle the existing pages here (basis: spec 0004, "feature 9 restyles them later") | Leave them for feature 10 |
| 20 | Pure formatters; time zone is an explicit input | Format inline per page |
| 21 | References as named sources, no links (doc sites unreachable) | Verified links |
| 22 | Sheets: 4 px corners, no border, one soft neutral shadow; a line in dark (basis: `design-refs/invoice-reference.webp`) | 12 px corners with a line |
| 23 | Tags: faint grey fill, no border; status pill adds a dot (basis: the invoice reference's "From", "To", "Payment" pills; section 15 status dot) | Outlined pills |
| 24 | Grey sentence case labels; uppercase only for the eyebrow | Uppercase labels |
| 25 | "Pack&Ship" everywhere in the web app | Sidebar only |
| 26 | `/users` with tabs, `/settings`, old paths redirect | Keep old paths |
| 27 | Placeholder phases taken from `docs/scope/index.md` | No phase named |

Calls made while writing, in the same spirit (flagged in the report to the owner):

- **Theme storage** uses `next-themes` (browser storage) instead of a cookie. It keeps the promise of call 8 (per device, no table) and is what the `shadcn` skill prescribes for Next.js. Runner up: a hand written cookie reader.
- **Control borders** use `#8a8a8a` (light) so an input's edge reaches 3 to 1. Section 15's `#ececec` stays for row lines and dividers. (basis: WCAG 2.2 non text contrast) Runner up: `#ececec` everywhere, which leaves inputs hard to find. The owner approved this on 21 Dec 2026 and it is recorded as amendment 3 in `index.md`.
- **Selected fill** `#eef3ff`; the blue icon on it reaches 4.61 to 1.
- **Links are near black and underlined**, not blue. Section 15 lists where the accent may appear and links are not on it; the owner was never asked to add them, so the spec does not. (cross check, 21 Dec 2026)
- **Sidebar default** is open at every width from 768 px, with the collapse button for the rail. A width based default cannot be known on the server and would flash.
- **Warehouses in the context call**: all of the org's for an all clients scope; for warehouse staff the warehouses their own `user_scopes` rows name; for client roles those of their visible clients. Warehouses and `user_scopes` are already org readable under row level security.
- **Cancelled is grey**, not red: it is final and needs no action. Red is kept for failures.
- **Dark palette**: neutral near black, chosen and measured here with no reference image; approved on the showcase page.

### UX grounding

The owner asked for a simple UI grounded in research. These are the named principles each rule rests on:

- **Readable contrast and findable controls**: WCAG 2.2 success criteria 1.4.3 (text at 4.5 to 1, large text at 3 to 1), 1.4.11 (non text at 3 to 1). Drives the label grey, control border and the contrast test.
- **Target size**: WCAG 2.2 criteria 2.5.8 (24 by 24 px minimum, level AA) and 2.5.5 (44 by 44 px, level AAA), and Fitts's law (bigger, closer targets are faster to hit). Drives 36, 44 and 48 px.
- **Keyboard and focus**: WCAG 2.2 criteria 2.1.1 (keyboard), 2.4.1 (bypass blocks, the skip link), 2.4.7 (focus visible), 2.4.11 (focus not obscured, the bulk bar rule).
- **Progressive disclosure** (Nielsen Norman Group): show what most people need first, the rest one step away, and avoid more than two levels. Drives More filters, the drawer and flat nav.
- **Visible, stable navigation** (recognition over recall, Nielsen's usability heuristics; left side vertical navigation with icon and label): a fixed order builds position memory, so hidden items never reorder the rest.
- **Fewer choices, faster decisions** (Hick's law): one main action per page; bulk actions only after a selection.
- **Familiar patterns** (Jakob's law): sidebar, table, right side drawer and confirm dialog behave as users know them from other tools.
- **Error prevention and recovery** (Nielsen's heuristics): confirm money and destructive changes in a dialog with focus on Cancel; every error state offers Retry.

## Evidence

**What the two references show** (viewed 21 Dec 2026):

- `design-refs/invoice-reference.webp`: a white sheet with almost square corners, no border and one soft neutral shadow on a light grey ground; grey sentence case column headers with no fill; near black values at medium weight; thin row lines and roomy rows; right aligned money; pill tags with a faint grey fill and no border; no colour apart from content. Two details were not followed because section 15 wins: its ground is a touch lighter than `#f4f4f4`, and its address block shows dark labels over grey values.
- `design-refs/sidebar-inspiration.png`: brand mark top left with a collapse button; a switcher with an initial tile, name and chevron under it; a flat list of icon and label items; the active item a filled rounded rectangle; no sidebar panel of its own; the page title in a strip at the top of the content. Its dark theme, pink glow and edge bar are not the look (owner: layout only). It does not show the bottom of the sidebar; the user menu there is the spec writer's call.

**Measured contrast** (computed locally with the WCAG relative luminance formula): `#8a8a8a` on white 3.45, on `#f4f4f4` 3.14; `#6b6b6b` on white 5.33, on `#f4f4f4` 4.85, on `#f2f2f2` 4.76; white on `#1f5eff` 5.12; `#1f5eff` on `#f4f4f4` 4.65, on `#eef3ff` 4.61, on near black `#111111` 3.69 (hence `#7ea2ff` for blue icons and the focus ring in dark, 7.12 on `#191919`); `#b42318` on white 6.57; dark label `#a3a3a3` on `#191919` 6.97; dark subtle `#858585` on `#191919` 4.76.

**Conflicts found between the sources, and how each was settled**:

1. Nav list, `ARCHITECTURE.md` section 6 against blueprint section 05: owner chose the v3 list (Q1, Q2).
2. Blueprint section 32 (navy sidebar, teal action) against section 15: ADR 0001 decision 9 already replaced it.
3. Issue 33 says "soft blue glow" on the active item: stale; ADR 0001 (amended 16 Dec 2026) says flat faint fill. Follow up to correct the issue.
4. Issue 33 says one spec PR per slice: the owner accepted one spec with three build slices.
5. Section 15 label grey against readable contrast: owner amendment (Q6).
6. The prototype and `invoice-reference.png` named by the sources are absent; the `.webp` and the sidebar image were added on 21 Dec 2026.
7. No read action exists for Shipments, Returns or Store management: the owner accepted gating on existing actions (Q3).
8. Spec 0001 names Radix while the shadcn CLI now defaults to another base: spec 0001 wins on the tool (`AGENTS.md`).

**Checks that could not run**: `www.w3.org`, `ui.shadcn.com`, `tailwindcss.com` and `www.nngroup.com` did not resolve in the writing session, so no link was verified and none is given. The npm registry was reachable; the versions in `index.md` come from it.

Written by the `spec-writer` agent on `claude-fable-5-2`. Approved as written by the owner on 21 Dec 2026. A cold cross check by a fresh Opus 5.5 the same day led to one update pass: amendment 3 recorded, links made near black, the two org and two factor cases added to AC-19, and eight smaller clarifications (warehouse source, archive rule, spacing fraction, AC-4 and AC-11 evidence, selection across pages, the rail tile, the stale client fallback, the Inventory phase).

## References

**Project sources** (in this repo):
- `ARCHITECTURE.md` sections 3, 6, 10 and 15 · `CLAUDE.md` (Look, UI, rules 8 to 10) · `AGENTS.md` (web conventions, keyset cursor, authorization, agent skills)
- `docs/adr/0001-dispatch-prepaid-sku-view-design.md` (decisions 1 and 9) · `docs/blueprint.md` sections 05, 06 and 32
- `docs/specs/0001-stack-architecture/` (web and UI rows) · `docs/specs/0004-authentication-mfa/` (pages this feature restyles) · `docs/specs/0005-roles-authorization-policy/` (permission table, AC-4, AC-8)
- `docs/scope/foundation.md` feature 9 · `docs/scope/index.md` (phases) · `docs/workflow.md` (`design.md` ownership) · GitHub issue 33
- `design-refs/README.md`, `design-refs/invoice-reference.webp`, `design-refs/sidebar-inspiration.png`
- `.agents/skills/shadcn/` (`design-system.md`, `design-system-page.md`, `customization.md`, `rules/icons.md`)
- `packages/domain/src/policy/table.ts` · `apps/web/app/globals.css` · `apps/web/lib/api.ts` · `apps/api/src/invites/invites.controller.ts` · `packages/db/migrations/0001_row_level_security.sql` and `0004_policy_hardening.sql`

**Practices & standards**:
- WCAG 2.2: 1.4.3 Contrast (Minimum), 1.4.11 Non text Contrast, 2.1.1 Keyboard, 2.4.1 Bypass Blocks, 2.4.7 Focus Visible, 2.4.11 Focus Not Obscured (Minimum), 2.5.5 Target Size (Enhanced), 2.5.8 Target Size (Minimum)
- Progressive disclosure, and the ten usability heuristics (Nielsen Norman Group)
- Fitts's law · Hick's law · Jakob's law
- Design tokens in two layers (raw values, then roles) · deny by default authorization with UI hiding as comfort only · never trust client supplied tenant ids
