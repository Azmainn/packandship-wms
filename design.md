# design.md: Pack&Ship design system

The look and the rules every screen follows. Source: `ARCHITECTURE.md` section 15, ADR 0001, and spec 0008 (`docs/specs/0008-design-system-app-shell/`). The values themselves live in **one file, `apps/web/app/globals.css`**; this document names them and says how to use them. If the two disagree, `globals.css` and spec 0008 win; fix this file.

See every token and component live on `/design-system` (signed in, not in production), in both themes.

## Amendments to `ARCHITECTURE.md` section 15

Recorded by spec 0008 (21 Dec 2026). Section 15 itself is updated at the next `/sync`.

1. **Label grey.** Small label text uses `#6b6b6b`. `#8a8a8a` stays only for icons, placeholders and large text (24 px and up, or 18.66 px and up in bold). `#8a8a8a` is 3.45 to 1 on white and 3.14 to 1 on `#f4f4f4`, under the 4.5 to 1 bar for small text.
2. **Sheet shadow.** A sheet is white with 4 px corners, no border and one soft neutral shadow, as the invoice reference shows. In dark mode a sheet has a thin line and no shadow. Coloured shadows stay banned.
3. **Control border.** Inputs, checkboxes and outline buttons have a 1 px `#8a8a8a` edge (`#858585` in dark), so a control's edge reaches 3 to 1 against the sheet and the ground. The thin `#ececec` lines stay for rows and dividers.

## The rules (do and don't)

Do:

- Use a token for every colour, font size, radius, shadow and duration. Use whole 4 px spacing steps (`p-4`, `gap-2`); the only fraction is the 2 px half step (`*-0.5`).
- Light by default. Every screen works in dark too; check both.
- Keep blue for the places section 15 lists: the one main button, the active nav item, selected rows and options, focus rings, progress bars, a chart's highlighted bar. Status dots are the only other colours, plus red for danger.
- One main action per screen. Bulk actions only after a selection, in the bar fixed at the bottom.
- Show the essentials first and the rest one click away. Never more than two levels (the page, then one click: More filters, a drawer, Show more).
- Labels grey and sentence case; values near black at weight 500. Text left aligned, money right aligned with tabular digits.
- Every field has a visible label. A placeholder is a hint, never the only label.
- Confirm a change to money or a destructive change in a dialog that names the action on its button ("Void label") with first focus on Cancel.
- Give every list its loading, empty and error states (with Retry).

Don't:

- No raw colours (`#333`, `rgb(...)`, a named colour passed as `color="red"`), arbitrary class values (`w-[13px]`, `hover:[color:red]`, `bg-primary/[0.37]`, `min-[900px]:`), bare durations (`duration-200`), 1 px or fractional spacing (`p-px`, `p-1.5`), the missing breakpoints `sm:` and `2xl:`, or inline styles (`style={...}`, a `style` object, `el.style`) outside `globals.css`. Other CSS files may hold no raw length or time. A test fails on all of them. Selector and state brackets are fine (`data-[state=open]:`, `group-data-[state=open]/collapsible:`, `[&_svg]:`). The only way out is a `token-exempt: <reason>` comment on the line, for a real reason; it silences every rule on that line, so keep such a line short.
- No gradients, glows or coloured shadows, anywhere.
- No Lucide icons (a test fails on any import). No blue links: links are near black and underlined.
- No toast to confirm money or a destructive change.
- No uppercase except the small eyebrow over a sheet title.
- Never check a role string to show or hide UI: use `meCan(me, action)`. The server decides again on every call.

## Colour roles

Variable names follow shadcn's role names so generated components work unchanged. Naming trap: `--primary` is our one accent blue; shadcn's `--accent` is only the grey hover fill. Tailwind classes are the variable name with a prefix: `bg-card`, `text-muted-foreground`, `border-input`.

| Role                                                    | Variable                                                                                                          | Light                                                 | Dark                                                  |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------- |
| Ground                                                  | `--background`                                                                                                    | `#f4f4f4`                                             | `#0f0f0f`                                             |
| Text                                                    | `--foreground` (and `--card-foreground`, `--popover-foreground`, `--secondary-foreground`, `--accent-foreground`) | `#111111`                                             | `#f2f2f2`                                             |
| Sheet and overlays                                      | `--card`, `--popover`                                                                                             | `#ffffff`                                             | `#191919`                                             |
| Sheet line (dark only)                                  | `--sheet-line`                                                                                                    | `transparent`                                         | `#2a2a2a`                                             |
| Sheet and overlay shadow                                | `--shadow-sheet` (class `shadow-raised`)                                                                          | two soft neutral layers                               | `none`                                                |
| Main action fill                                        | `--primary`                                                                                                       | `#1f5eff`                                             | `#1f5eff`                                             |
| Main action text                                        | `--primary-foreground`                                                                                            | `#ffffff`                                             | `#ffffff`                                             |
| Quiet fill (pill tags, hover on a sheet)                | `--secondary`, `--muted`, `--accent`                                                                              | `#f2f2f2`                                             | `#232323`                                             |
| Hover fill on the ground (sidebar)                      | `--sidebar-accent`                                                                                                | `#e8e8e8`                                             | `#232323`                                             |
| Label text (small)                                      | `--muted-foreground`                                                                                              | `#6b6b6b`                                             | `#a3a3a3`                                             |
| Subtle (icons, placeholders, large text)                | `--subtle`                                                                                                        | `#8a8a8a`                                             | `#858585`                                             |
| Selected fill (active nav item, selected row or option) | `--selected`                                                                                                      | `#eef3ff`                                             | `#18233d`                                             |
| Blue icon on the selected fill                          | `--selected-foreground`                                                                                           | `#1f5eff`                                             | `#7ea2ff`                                             |
| Line (rows and dividers)                                | `--border`                                                                                                        | `#ececec`                                             | `#2a2a2a`                                             |
| Control border                                          | `--input`                                                                                                         | `#8a8a8a`                                             | `#858585`                                             |
| Focus ring                                              | `--ring`                                                                                                          | `#1f5eff`                                             | `#7ea2ff`                                             |
| Danger fill, with white text                            | `--destructive`                                                                                                   | `#b42318`                                             | `#b42318`                                             |
| Danger text                                             | `--destructive-text`                                                                                              | `#b42318`                                             | `#ff8a7a`                                             |
| Status dots                                             | `--tone-grey`, `--tone-blue`, `--tone-green`, `--tone-amber`, `--tone-red`                                        | `#8a8a8a`, `#1f5eff`, `#178a48`, `#b86e00`, `#d92d20` | `#858585`, `#7ea2ff`, `#3ecf7a`, `#f0a83a`, `#ff6b5c` |
| Sidebar surface and text                                | `--sidebar`, `--sidebar-foreground`                                                                               | same as ground and text                               | same as ground and text                               |

**Contrast.** A test (`apps/web/checks/tokens.test.ts`) reads `globals.css` and checks, in both themes: text pairs at 4.5 to 1 (`--foreground` on ground, sheet, quiet fill and selected fill; `--muted-foreground` on ground, sheet and quiet fill; white on `--primary` and on `--destructive`; `--destructive-text` on ground and sheet) and non text pairs at 3 to 1 (`--selected-foreground` on `--selected`; `--subtle`, each status tone on the sheet and quiet fill; `--input` and `--ring` on the ground and sheet). Placeholder text is the one accepted exception. The showcase measures the same pairs live.

## Type

Inter variable, served from our own origin (`next/font/local` from `@fontsource-variable/inter`); no page asks another origin for a font, icon or style. Weights 400, 500, 600. Money and counts use tabular digits (`tabular-nums`).

| Class       | Size / line height | Use                          |
| ----------- | ------------------ | ---------------------------- |
| `text-xs`   | 12 / 16            | Labels, grid meta, eyebrow   |
| `text-grid` | 13 / 20            | Grid text                    |
| `text-sm`   | 14 / 20            | Body (the default)           |
| `text-base` | 16 / 24            | Scan screens, section titles |
| `text-xl`   | 20 / 28            | Page title                   |
| `text-2xl`  | 28 / 36            | Large numbers                |

Tailwind's stock size scale is removed; only these exist.

## Spacing, size and breakpoints

- One base of 4 px (`--spacing`). `p-4` is 16 px. Whole steps only, plus `*-0.5` (2 px).
- Controls are `--control-h`: 36 px by default, 44 px when the pointer is coarse, the window is under 768 px, or inside `data-density="touch"` (scan screens set it). The scan input is `--scan-h`, 48 px. Small buttons are 28 px. No target under 24 by 24 px.
- Sidebar 240 px open (`--sidebar-width`), 56 px as a rail (`--sidebar-rail-width`), icons 20 px.
- Drawer 480 px (`--drawer-width`), wide 640 px (`--drawer-wide-width`), full width under 768 px.
- Table rows at least 40 px, 44 px under touch density; header with no fill, grey sentence case labels.
- Breakpoints `md` 768, `lg` 1024, `xl` 1280 px. Tablet (768 px) and up is fully designed; phones get a working shell. No page scrolls sideways from 768 px up.

## Shape, shadow and motion

- Sheet corners 4 px (`rounded-sheet`). Controls and nav items 8 px (`rounded-control`). Buttons, tabs and tags are pills (`rounded-full`).
- One shadow, `shadow-raised`, for sheets and overlays in light; none in dark (a thin `--sheet-line` instead).
- Trap: in dark `--shadow-sheet` is `none`, which makes Tailwind's composed `box-shadow` invalid, so the element ends up with no shadow at all. That is the intent, but it also drops any `ring-*` or `inset-shadow-*` on the same element in dark. Never pair `shadow-raised` with a ring; put the ring on a child, or use a border. Used alone (`box-shadow: var(--shadow-sheet)`, as the toast does) `none` is valid.
- Motion: 150 ms ease out (the Tailwind default transition). None when the device asks for reduced motion.

## Theme

`next-themes` puts `light` or `dark` on `<html>` before paint, so there is no flash. A browser with no stored choice gets Light, whatever the device prefers. Settings (and the showcase) offer Light, Dark and Match device (`ThemeChoice`). The choice is kept per browser.

## Icons

Phosphor (`@phosphor-icons/react`), Light weight everywhere (set once through `IconContext` in `app/providers.tsx`; server components import from `@phosphor-icons/react/ssr` and pass `weight="light"`). Regular only on the active sidebar item. Inside a Button, put the icon before or after the label and give it no size class: the Button sizes it to 16 px. (`data-icon="inline-start"` is shadcn's marker and harmless, but nothing reads it yet.) Nav icons: House, Receipt, Truck, Stack, Warehouse, Package, ArrowUUpLeft, Storefront, Users, Wallet, ChartBar, GearSix.

## Components

Primitives are shadcn/ui source (Radix base) in `apps/web/components/ui/`, restyled; our composites are in `apps/web/components/app/`; the shell is in `apps/web/components/shell/`. `components.json` holds the shadcn config. Merge classes with `cn` from `lib/utils.ts` (it knows our scale names).

Built so far (slice 1):

| Component         | Where                  | States and rules                                                                                                                                                                                                                                                                                 |
| ----------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Button            | `ui/button.tsx`        | Pill. Variants `primary` (blue fill, one per screen), `secondary` (outline, the default), `ghost`, `danger`. Sizes `default` (control height), `sm` (28 px), `icon`. Hover, focus ring, disabled, `loading` (keeps its width, shows a spinner, disables it). `asChild` styles a link as a button |
| Input             | `ui/input.tsx`         | Control height, 1 px `--input` edge, 8 px corners. Placeholder in `--subtle`. Focus ring, disabled, invalid (red edge, from the Field)                                                                                                                                                           |
| Label             | `ui/label.tsx`         | 12 px grey, sentence case                                                                                                                                                                                                                                                                        |
| Field             | `ui/field.tsx`         | Label, control, hint and inline error, tied to the control with `aria-describedby` and `aria-invalid`. The control comes from a render function: `<Field label="Email">{(c) => <Input {...c} />}</Field>`. `FormError` is the message for a whole form, announced as an alert                    |
| Sheet, SheetTitle | `app/sheet.tsx`        | The white surface. `page` (full width) and `narrow` (the centred sign in size, 420 px). SheetTitle: optional uppercase eyebrow and the page title                                                                                                                                                |
| Toaster           | `ui/sonner.tsx`        | One, bottom right, mounted in `app/providers.tsx`. Token colours, Phosphor icon by type (success, error, info), follows the theme. Call `toast.success(...)` from `sonner`                                                                                                                       |
| ThemeChoice       | `app/theme-choice.tsx` | Light, Dark, Match device as pill radios                                                                                                                                                                                                                                                         |

To come in slice 2 (contracts from spec 0008):

| Component                          | States and rules                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Select, Checkbox, Switch, Combobox | Token heights; visible label always                                                                                                                                                                                                                                                                                                                               |
| Tabs                               | Pill tabs. Page level tabs are links with their own URL                                                                                                                                                                                                                                                                                                           |
| Tag                                | Faint grey fill, no border, dark text, optional small icon                                                                                                                                                                                                                                                                                                        |
| StatusPill                         | Tag plus one tone dot; label and tone from `lib/status.ts`. Red is for failures                                                                                                                                                                                                                                                                                   |
| DataTable, Pager, BulkBar          | Previous and Next over the cursor, no page numbers or totals. Loading (skeleton rows), ready, empty (message, optional action), error (message, Retry). Selection by row id up to a cap, kept across pages; header checkbox acts on the current page only. Bulk bar fixed at the bottom, only with a selection, never covers the focused row. Money right aligned |
| FilterBar, TimeRange               | Primary filters shown, the rest behind one More filters button with an active count; Clear all. TimeRange: Today, Week, Month, Quarter, Lifetime                                                                                                                                                                                                                  |
| DetailDrawer                       | From the right, open state in the URL (`useDrawerParam`), Esc and close button, focus trapped and returned to the row. Loading, error with Retry, not available                                                                                                                                                                                                   |
| ConfirmDialog                      | Normal and danger. One sentence, the action named on its button, first focus on Cancel                                                                                                                                                                                                                                                                            |
| Dropdown menu, Tooltip, Popover    | shadcn, restyled                                                                                                                                                                                                                                                                                                                                                  |
| Progress, Skeleton                 | Progress fill is the accent                                                                                                                                                                                                                                                                                                                                       |
| EmptyState, ErrorState             | Icon, title, one sentence, optional action; ErrorState takes `messageOf` and Retry                                                                                                                                                                                                                                                                                |
| PageHeader                         | Title, optional pill tabs, one slot for the single main action; holds the menu button under 768 px                                                                                                                                                                                                                                                                |
| Money, Weight                      | Through `lib/format.ts`: `$1,234.56` from cents; `1 lb 4 oz` from ounces. Money right aligned, tabular                                                                                                                                                                                                                                                            |
| ProductPhoto                       | 40 and 64 px; a neutral tile with an image icon when there is no photo                                                                                                                                                                                                                                                                                            |
| ScanInput                          | 48 px, keeps focus, `onScan` on Enter with the trimmed value, ignores empty input, clears itself, announces the last result politely. No dedupe (the server's `scan_id` does it)                                                                                                                                                                                  |
| PlaceholderPage                    | The item's name and "This screen is not built yet. It arrives in Phase N: <phase name>."                                                                                                                                                                                                                                                                          |

## Where the rules are enforced

- `apps/web/checks/tokens.test.ts`: token rule over `app`, `components` and `lib`; stock scales removed; token values match spec 0008; contrast pairs; no Lucide.
- `apps/web/checks/token-rules.ts`: the checker itself, with its own fixtures.
- `apps/web/e2e/design-system.spec.ts`: the showcase needs sign in, loads nothing from another origin, and the theme starts Light, survives a reload with no flash, and follows the device on request.
