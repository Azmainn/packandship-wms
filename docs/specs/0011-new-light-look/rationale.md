# 0011. New light look: rationale

The decision record for [index.md](index.md). A build does not need this file.

Written by the `spec-writer` agent on Fable 5.2, 23 Dec 2026.

## Context

> ⚠️ Premise note: The pictures the owner picked from show Orders, an order drawer, Overview with KPI cards, and Dispatch. None of those screens exist yet, and this work may not build them (Phase 1 is a teammate's, and it has not started). So the owner approved a look on screens this spec cannot deliver. The right framing is: restyle the parts those screens are made of, prove it on the Phase 0 screens that do exist, and have the owner approve the real result again from screenshots (AC-20).

The owner, who is not a developer, said the app's feel was wrong. Three clickable looks of the same screens were made (Now, New light, New dark) and the owner answered "New light". The pictures and the sketch CSS are in `design-refs/new-light/`.

Later the same day the owner asked for "some colours". A version with tinted status pills and a colour per client was shown, and the owner answered: "Nope, the colour added looks slop. back to the new light. no need colours. maybe make the important CTA buttons little analogue. thats it. only the blue is fine." The owner also said the dark theme should give the main button the same treatment. Those are the only owner words this spec rests on.

The forces:

- **The look is already written down in four places.** `ARCHITECTURE.md` section 15, the "Look" bullet in `CLAUDE.md`, item 9 of ADR 0001 and spec 0008 (with `design.md`) all describe the invoice look: white sheets with a soft shadow on `#f4f4f4`, a faint blue fill on the active sidebar item, 36 px controls, 14 px text, a dark edge on outline buttons. `CLAUDE.md` says to stop when sources disagree, so the new look cannot simply be built; the old lines have to change by name, with the owner's go.
- **Spec 0008 is shipped and verified.** Its 25 acceptance criteria have ledgers and reviews. Most of it is not about the look at all (the nav table, the role matrix, the API, the context rules, component behaviour).
- **The look is enforced by tests.** Token values, contrast pairs, sizes and a design doc check are pinned. A restyle that skips them fails CI; one that loosens them lets the look decay.
- **Accessibility is a fixed bar.** WCAG 2.2 level AA must keep passing, including 3 to 1 for the edge of a form field (spec 0008 amendment 3, approved by the owner on 21 Dec 2026). The sketch's toolbar search box has no visible edge. An earlier review also refused a chosen option that differed from its neighbours by a faint fill alone (`docs/reviews/2026-12-21-feature-9-slice-1.md`).
- **The sketch borrows from Linear.** `prototype-looks.css` says so itself, and several values are Linear's exact ones (`#86848d`, the weights 510 and 590, most of the dark palette). The standing rule is to learn from Linear and never copy its brand.
- **"No gradients" is a written rule, and the owner now wants one.** `CLAUDE.md`, `ARCHITECTURE.md` section 15, ADR 0001 and `design.md` all ban gradients and coloured shadows. A main button that feels physical needs a shade and a shadow. The automated scan (axe) cannot judge text on a gradient, and the token rule refuses raw values and 1 px moves in component classes.
- **Warehouse work must not get harder.** 44 px touch controls and the 48 px scan input are rules in `CLAUDE.md` and `ARCHITECTURE.md`.
- **Phase 1 is next and is someone else's.** Whatever the shared parts look like when Phase 1 starts is what every later screen inherits.

Not deciding leaves an app the owner dislikes, and lets Phase 1 start on a look that will be thrown away.

## Options considered

### Option 1: change token values only

Change colours, sizes and shadows in `globals.css` and touch no component.

**Pros**:
- The smallest diff; almost nothing to review.
- No risk to behaviour.

**Cons**:
- It cannot deliver the look. The frame, the title bar inside it, hairline buttons, outlined tags, the floating drawer and the grey active row are structure, not values.
- The owner would see the same app in slightly different greys.

### Option 2: restyle the tokens and the shared parts in place, to our own measured values (chosen)

Change the tokens, the shell and each shared part where it stands, following the sketch for shape and feel, with every value set on our grid and measured.

**Pros**:
- Delivers what the pictures show, on the screens that exist.
- One set of parts stays one set; Phase 1 inherits the look for free.
- The existing tests keep guarding it once their pinned values are updated.

**Cons**:
- Touches almost every file under `apps/web/components` and changes many pinned test values at once.
- For two PRs the main branch shows a mix of looks.
- The result differs from the pictures in a few places (field outlines, grey inactive tabs).

### Option 3: a second look beside the old one, behind a setting

Keep the invoice look and add New light as a second theme the user (or a flag) switches to, then retire the old one later.

**Pros**:
- Instant way back; the two can be compared live.
- No moment where the main branch is half and half.

**Cons**:
- The differences are structural (frame, title bar, drawer), so it means two shells and two sets of component styles, each to test in light and dark, at two widths.
- Nothing is in production and staging holds made up data, so there is nobody to protect with a gradual switch.
- The owner already chose; keeping the look they disliked alive is cost with no user.

### Option 4: adopt the sketch's values as they are

Paste the prototype's light and dark values and sizes into the tokens.

**Pros**:
- The closest match to the pictures, including the dark look the owner was shown.
- Fast.

**Cons**:
- Copies Linear's palette and type weights nearly value for value.
- The borderless search box fails the field edge rule; sizes such as 22, 30 and 232 px fall off the 4 px grid, which the token test refuses.
- `design-refs/README.md` already says the CSS is a sketch, not code to paste.

### Tried and turned down by the owner (23 Dec 2026)

Recorded so nobody proposes them again without a new owner decision:

- **Tinted status pills** (a faint coloured fill per status). Turned down: "the colour added looks slop".
- **A colour per client** (a coloured tile or mark for each client). Turned down in the same answer.
- **Coloured groups in the menu.** Not wanted: "no need colours", "only the blue is fine".

The small status dots of spec 0008 stay. They were there before, and they carry meaning (the state of an order), not decoration.

## Rationale

Option 1 fails the owner: the complaint was about feel, and the feel in the pictures comes from structure. Option 3 answers a risk this project does not have yet (no production, made up data on staging) and doubles the visual surface that every later page must be checked on, which spec 0008 already called a cost for dark mode alone. Option 4 breaks two fixed forces at once: the Linear rule and the field edge rule.

Option 2 is the fix in place the enhancement mode asks to weigh first, and here it is the right size. The parts already read their values from one token file, so most of the change is values plus a handful of structural edits (the frame in the shell, the title bar, the drawer's inset). Because spec 0008 is shipped and mostly not about the look, this is a new spec that replaces only its look values, with one pointer line added to 0008, so the verified record stays readable. The owner's earlier decisions that the pick overrides are not changed quietly: each old line and its new line is listed in `index.md` ("Rule changes") and nothing is edited before the owner's go.

The main button is the one place the owner asked for more than flat. It is done as a narrow, named exception and not as a loosening of the rule: only the primary variant, its values held as tokens so the token test still governs them, its look written once in `globals.css` (the one file that may hold raw values, so no escape comment is needed), its white text measured on the lightest stop of every state because the scan cannot see it, and a browser test that fails if any other part grows a gradient. The sketch's text shadow is left out: the owner's list does not name it, and it adds a coloured shadow under text for no gain.

Where the pictures and a fixed rule collide, the rule wins and the difference is stated: fields keep their 3 to 1 edge, and a chosen item always differs by more than a faint fill. Where the sketch and our own system collide on things nobody can see (232 against 240 px, 22 against 24 px, cool greys against neutral greys), ours win, because they are measured, on the grid, and not Linear's.

## The calls

The owner's words cover the direction, blue as the only colour, and the main button (in light and dark). Each row below is the spec writer's call, with its runner up. The owner gave the go for the build on 23 Dec 2026 and overruled none. The last column says what changed between the questions round and the written spec.

| # | Call | Runner up | Changed while writing |
| --- | --- | --- | --- |
| 1 | In scope: tokens, shell, shared parts, `/design-system`, the auth pages, Overview, Stores, Users and Invites, Settings, placeholders, not found, error. Out: every Phase 1 or later part in the pictures | None; a constraint | No |
| 2 | No behaviour change; no component added or removed | None; a constraint | No |
| 3 | Dark stays in Settings, gets the new shape, keeps our own colours | The "New dark" colours from the prototype; third, remove Dark for now | The owner's answer about the main button in dark assumes Dark stays; its colours are still this call |
| 4 | Every field keeps a 1 px 3 to 1 edge, in toolbars too; a toolbar field may have the quiet fill inside it | No outline, as sketched | No |
| 5 | Buttons, tabs and tags get the hairline; checkboxes keep the 3 to 1 edge | Keep the dark edge on buttons | No |
| 6 | FilterBar keeps a visible label over each filter; the label free toolbar is for the Orders spec | Drop labels in toolbars now | No |
| 7 | Keep our own neutral greys | The sketch's cool greys | No |
| 8 | New and changed colour and shadow tokens (the table in `index.md`) | The sketch's values | The hairline variable is named `--control-shadow` (class `shadow-control`), so the theme name does not point at itself. The main button tokens were added after the owner's second answer |
| 9 | Contrast pairs extended and measured | Keep the 0008 list | More pairs than first listed: both text colours on `--sidebar-accent`, and each tone on `--selected` and `--background` |
| 10 | Controls 32 px, small 28 px, options 32 px, 44 px under touch, scan 48 px | 36 px as today | No |
| 11 | Rows 44 px at every density, one line; header 32 px | 36 px rows for tables with no photos | No |
| 12 | Sidebar stays 240 and 56 px; nav rows 32 px; icons 16 px; tag 24 px | The sketch's 232, 30 and 22 px | No |
| 13 | Corners: 12 px frame, drawer, dialog; 8 px sections, menus, fields; 6 px nav rows | 10 px sections and menus, as sketched | 4 px survives for the checkbox box only, as `--radius-box`; option rows in menus are 6 px |
| 14 | The frame: 8 px gap on three sides, flush to the sidebar, white, 1 px line, no shadow, title bar inside; the page scrolls | A fixed frame with its own scroll | Below 768 px the description sits under the title (the sketch hides it; not found needs it) |
| 15 | Floating drawer 8 px in; bulk bar white with a top line, 56 px, lined up with the frame | Drawer flush to the edge as today | No |
| 16 | Pages outside the shell are a narrow framed card on the ground | A full frame with no sidebar | Account security is the same card, wide (880 px) |
| 17 | Text 13/20 everywhere; `text-sm` becomes 13/20; `text-grid` goes; new `text-md` 14/20 | Keep the class names and change the body default to `text-grid` | Section titles inside the frame use `text-md` |
| 18 | Weights stay 400, 500, 600; no letter spacing | 510 and 590 | No |
| 19 | Secondary button white with the hairline; tabs 28 px with a hairline, active grey; tags outlined; section labels plain text; segmented choices on a grey track | Keep filled tags | **Yes.** ThemeChoice is not turned into a segmented control: it keeps its pill radios and the blue edge on the checked pill, which a review asked for and a test pins. Only TimeRange is segmented (as it already is). Inactive tabs are grey text, not dark as in the picture, so the active one differs by more than its fill |
| 20 | Active nav item: grey fill, near black text at 500, Regular icon, no blue | Keep a blue mark | No |
| 21 | Documents the spec writer writes | A new ADR 0006 | **Yes** (main session's instruction): only spec 0011 is written now. The ADR 0001 lines and the spec 0008 pointer are held as R4 and R8 for the build, after the owner's go |
| 22 | Who updates what | None | The build applies R4, R6, R7, R8; `/sync` applies R1, R2, R3, R5 |
| 23 | Proof by screenshots compared by eye | Pixel comparison | Fixed at 30 pictures: 24 screens (six screens, two themes, two widths) and 6 close pictures of the main button |
| 24 | EmptyState stays as it is: icon, title, one sentence, optional action. No illustrations in this spec | Add drawn illustrations to empty screens | Added by the main session after round 1 |

Calls made inside the owner's main button decision (how, not whether): the six stops and the two shadows are the sketch's values, written as tokens; the same blue stops serve both themes, and dark only strengthens the highlight and the neutral shadow; the sketch's text shadow is dropped; the look is one block in `globals.css`; disabled and loading are both flat; the focus ring sits 3 px out; the other button variants get no press movement (the app's Button has no press effect today, so nothing is taken away).

Details added while writing, all inside the calls above: `AppPage` gains one prop, `flush`; the shell draws the frame and `/design-system` moves onto `AppPage`; `Sheet` has the sizes `section`, `narrow` and `wide`; the link underline is `--subtle`; the switcher and user tiles are 24 px.

## Measured contrast

Computed locally with the WCAG relative luminance formula, with the values in `index.md`. Text needs 4.5, non text 3.

| Pair | Light | Dark |
| --- | --- | --- |
| `--foreground` on `--background` | 17.78 | 17.12 |
| `--foreground` on `--card` | 18.88 | 15.71 |
| `--foreground` on `--secondary` | 16.87 | 14.04 |
| `--foreground` on `--selected` | 16.99 | 13.93 |
| `--foreground` on `--nav-active` | 16.13 | 14.04 |
| `--foreground` on `--sidebar-accent` | 16.57 | 15.55 |
| `--muted-foreground` on `--background` | 5.02 | 7.60 |
| `--muted-foreground` on `--card` | 5.33 | 6.97 |
| `--muted-foreground` on `--secondary` | 4.76 | 6.23 |
| `--muted-foreground` on `--nav-active` | 4.55 | 6.23 |
| `--muted-foreground` on `--sidebar-accent` | 4.68 | 6.90 |
| `--primary-foreground` on `--primary` | 5.12 | 5.12 |
| `--destructive-text` on `--background` | 6.19 | 8.37 |
| `--destructive-text` on `--card` | 6.57 | 7.68 |
| white on `--destructive` | 6.57 | 6.57 |
| `--selected-foreground` on `--selected` | 4.61 | 6.31 |
| `--subtle` on `--background` | 3.25 | 5.19 |
| `--subtle` on `--card` | 3.45 | 4.76 |
| `--subtle` on `--secondary` | 3.08 | 4.26 |
| `--input` on `--background` | 3.25 | 5.19 |
| `--input` on `--card` | 3.45 | 4.76 |
| `--input` on `--secondary` | 3.08 | 4.26 |
| `--ring` on `--background` | 4.82 | 7.76 |
| `--ring` on `--card` | 5.12 | 7.12 |
| `--tone-grey` on `--card`, `--secondary`, `--selected`, `--background` | 3.45, 3.08, 3.11, 3.25 | 4.76, 4.26, 4.23, 5.19 |
| `--tone-blue` on the same four | 5.12, 4.57, 4.61, 4.82 | 7.12, 6.36, 6.31, 7.76 |
| `--tone-green` on the same four | 4.41, 3.94, 3.97, 4.15 | 8.72, 7.79, 7.73, 9.50 |
| `--tone-amber` on the same four | 3.99, 3.56, 3.59, 3.75 | 8.68, 7.76, 7.70, 9.46 |
| `--tone-red` on the same four | 4.83, 4.32, 4.35, 4.55 | 6.29, 5.62, 5.58, 6.85 |

**The main button** (the same stops in light and dark, so the text numbers are the same in both):

| Stop | White text on it | Against the light panel `#ffffff` | Against the dark panel `#191919` |
| --- | --- | --- | --- |
| `--primary-top` `#2b67ff` (rest, the lightest) | 4.68 | 4.68 | 3.76 |
| `--primary-bottom` `#1a55ee` (rest) | 5.87 | 5.87 | 3.00 |
| `--primary-hover-top` `#2560f6` | 5.14 | 5.14 | 3.42 |
| `--primary-hover-bottom` `#154ee2` | 6.52 | 6.52 | 2.70 |
| `--primary-pressed-top` `#184fe0` | 6.49 | 6.49 | 2.71 |
| `--primary-pressed-bottom` `#1d58ee` | 5.70 | 5.70 | 3.08 |

The text column is the bar that applies (4.5), and every stop passes. The two panel columns have no bar (a button with a text label is identified by its label) and are recorded for the reviewer. The failure case of AC-2: white on `#3d74ff` is 4.09. The 1 px light top edge comes out near `#608dff` in light; no text sits on it. Dark values that differ from light: the highlight is white at 0.2 (light 0.25), the lower inner edge 0.45 (light 0.35), the drop shadow black at 0.4 and 0.35 (light 0.16 and 0.18), the pressed inner shadow 0.65 (light 0.55).

Not pairs in the test, recorded for the reviewer:

- Surfaces against each other (decorative, no bar applies): `--nav-active` on the ground 1.10 light, 1.22 dark; on the panel 1.17 light, 1.12 dark. `--sheet-line` on the panel 1.27 light, 1.22 dark. The button hairline comes out near `#e8e8e8` on white and `#2e2e2e` on the dark panel.
- Active against inactive nav text: `#111111` against `#6b6b6b` is 3.54 in light; `#f2f2f2` against `#a3a3a3` is 2.25 in dark. Weight (500 against 400) and icon weight (Regular against Light) are the cues that do not depend on colour. (Changed by build amendment 9: inactive nav text in dark is `#8a8a8a`, 3.08, and the pair is in the test.)
- The failure case of AC-2: `#6b6b6b` on `#e8e8e8` is 4.35.
- The light values that set the choice of `--nav-active`: `#6b6b6b` on `#ebebeb` is 4.47 (too low), on `#ececec` 4.51, on `#ededed` 4.55. `#ededed` keeps a grey count on the active tab readable with a small margin.

**Reading of WCAG 1.4.11 used here** (from the spec writer's knowledge; `www.w3.org` could not be reached from this session, so it is not checked against the page): a control whose text label identifies it does not need a boundary at 3 to 1, so a labelled button may have a hairline; a text field with no other mark needs its boundary at 3 to 1; the mark that shows a control's state needs 3 to 1 against what is next to it. The third point is why ThemeChoice keeps its blue edge, and why the dark active nav row is listed as a tradeoff.

## References

**Project sources** (verifiable, in this repo):
- `design-refs/new-light/` (six pictures, among them `main-button.webp`, and `prototype-looks.css`, whose last rules sketch the main button) and `design-refs/README.md` ("the CSS is a sketch, not code to paste"; the owner turning down extra colours).
- `design-refs/linear/DESIGN.md` (a study; "Do not copy Linear's name, logo, artwork or text").
- Spec 0008 (`docs/specs/0008-design-system-app-shell/`): the token table, AC-3, AC-11, AC-13, the three section 15 amendments, the component set.
- `design.md`, `apps/web/app/globals.css`, `apps/web/lib/contrast.ts`, `apps/web/checks/`, `apps/web/e2e/components.spec.ts`, `apps/web/e2e/design-system.spec.ts`, `apps/web/checks/token-rules.ts` (what a component class may not hold).
- `docs/reviews/2026-12-21-feature-9-slice-1.md` (the checked theme pill needs a 3 to 1 mark).
- `ARCHITECTURE.md` section 15, `CLAUDE.md` ("Look", Scope guard, rule 14), ADR 0001 item 9, `AGENTS.md` (Web UI, App shell).
- `docs/handoff.md` (no Phase 1 code or specs in this session).
- `docs/scope/index.md` (build approach: Tracer Bullet).

**Practices & standards**:
- WCAG 2.2: 1.4.3 Contrast (Minimum), 1.4.11 Non text Contrast, 1.4.1 Use of Color, 2.4.7 Focus Visible, 2.5.8 Target Size (Minimum), 3.3.2 Labels or Instructions.
- Fix in place before replace, when nothing is in production (the enhancement mode's first option).
- Design tokens as the single source of values, pinned by tests.
- One surface level per page (frame the work once, then use lines inside it).
