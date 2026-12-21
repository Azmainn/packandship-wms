# Review, claude/brave-tesla-kkynf2, 2026-12-21

**Reviewed by**: claude-fable-5-2 (author on claude-opus-5-5, per the commit trailers and the verify ledger)
**Scope**: 58 files, branch vs `origin/main` (3 commits: `adf7133`, `05f0dbe`, `989296a`), feature 9 slice 2 only
**Verdict**: Changes requested (all majors and minors resolved, see Resolution)

Scope notes:

- The local `main` is 4 commits behind `origin/main`, so `git merge-base main HEAD` gives `6b6b292` and a 108 file diff that pulls in PRs 87 to 90. This review covers `git diff 72f96eb HEAD` (`origin/main`), which is the three slice 2 commits. Slice 3 is not expected here and its absence is not flagged.
- An untracked file, `docs/adr/0005-better-auth-own-db-login.md`, appeared in the working tree at 22:01 UTC while this review ran. It is not part of this branch's commits, is about another feature, and was not reviewed.

How this was checked: every changed file read in full; `vitest run` in `apps/web` (261 of 261), `tsc --noEmit` and `eslint .` (both clean). `pnpm e2e` could not be rerun here (no Docker daemon for the database), so the ledger's "31 of 31" is taken from the ledger. In its place the existing production build (no source file is newer than it) was started with `next start` against a stub that answers `GET /api/v1/me`, and the showcase was driven with Chromium and axe by throwaway scripts kept outside the repo. Every "measured" figure below comes from that run.

## Summary

Slice 2 adds the rest of the primitives (Select, Checkbox, Switch, Combobox, Tabs, Tag, menus, tooltip, popover, Progress, Skeleton), the DataTable with Pager and BulkBar, the DetailDrawer with `useDrawerParam`, FilterBar with TimeRange, ConfirmDialog, the small display parts, the formatters and status table, a full showcase with a made up Orders screen, and e2e, axe and `design.md` tests. The selection rules, the confirm dialog, the drawer's focus return and the bulk bar's scroll reserve are correct and were confirmed live. Two things need fixing before merge: the drawer never goes back over its own history entry in the only usage in the repo, so every open and close leaves a dead Back step, and the options inside menus, selects and the combobox have their focus ring removed and are marked only by a 1.12 to 1 fill, which misses AC-12. None of the "rules that must never be broken" is touched: the diff has no API, schema, money, stock, tenancy or secret change, and it adds no endpoint.

## Major

### 🟠 Closing the drawer never goes back over its history entry, so Back stops working after a few orders, `apps/web/lib/drawer-param.ts:15`

**Problem**: `useDrawerParam` remembers "I pushed this entry" in a `useRef` (line 15), which is private to each call of the hook. The showcase, the one usage in the repo and the pattern later pages will copy, calls the hook twice: `ShowcaseOrders` takes `open` (`showcase-orders.tsx:273`) and `OrderDrawer` takes `close` (`showcase-orders.tsx:180`). `open` sets the flag on the first instance; `close` reads the second instance's flag, which is always false, so it always runs `router.replace` (line 47) and never `router.back()`. Measured: three rounds of "click a row, press Esc" took `history.length` from 3 to 4, 5, 6, and it then took four presses of Back to leave the page; the first three did nothing the user can see. The hook's own comment, `design.md:127` and the ledger's "For /check review" note all say closing goes back over the entry. The flag is also never cleared when the browser's Back closes the drawer.
**Why it matters**: an operator who opens thirty orders in a queue gets thirty dead Back presses. The e2e does not see it: it checks that the URL loses the param and that Back closes an open drawer, never what Back does after a close.
**Suggested fix**: keep the "pushed by us" mark somewhere both callers share, not in a per instance ref: a marker in the history entry's state, or a small module level store keyed by the param name, cleared whenever the param goes away (Esc, the close button or the browser's Back). Or make the contract "one call per page, pass `open` and `close` down" and say so in the hook and in `design.md`. Add an e2e step: open from a row, press Esc, then one `page.goBack()` must leave `/design-system`.

### 🟠 Options in menus, selects and the combobox have no focus ring and a 1.12 to 1 highlight, `apps/web/components/ui/dropdown-menu.tsx:38`

**Problem**: `DropdownMenuItem` and `DropdownMenuCheckboxItem` (`dropdown-menu.tsx:38`), `SelectItem` (`select.tsx:93`) and `CommandItem` (`command.tsx:79`) all set `outline-hidden` and mark the focused option only with `bg-accent`. Measured on the focused "Reprint label" item and the focused "UPS" option: `outline-style: none`, background `rgb(242, 242, 242)` on a white popover, which is 1.12 to 1 (the same ratio in dark, `#232323` on `#191919`). The combobox search field (`command.tsx:32`) also drops its ring.
**Why it matters**: AC-12 says every interactive element "shows a 2 px focus ring", the spec's own bar for non text marks is 3 to 1 (AC-3), and the user story asks for "visible focus and readable contrast everywhere". A keyboard user cannot tell which menu item Enter will run, and that menu is where "Void label" lives. Slice 3 builds the client switcher and the user menu on these same parts. The ledger's AC-12 keyboard row measured the ring on the triggers only, and axe cannot see this.
**Suggested fix**: give the focused option a mark that reaches 3 to 1: the 2 px `outline-ring` inset on `data-highlighted` (and `data-[selected=true]` for cmdk), or a stronger fill token checked by the contrast test. Keep the ring on the combobox search field. Add the pair to the contrast test or an e2e check that reads the outline of a focused menu item. If the owner prefers the quiet fill, record that as a change to AC-12 in the spec rather than leaving the criterion unmet.

## Minor

### 🟡 A decorative ProductPhoto falls back to `role="img"` with an empty name, `apps/web/components/app/product-photo.tsx:31`

**Problem**: with no `src` (or a failed one) the fallback tile always gets `role="img"` and `aria-label={alt}`. When the caller passes `alt=""`, as the showcase drawer does (`showcase-orders.tsx:245`), the result is an image role with no name. Measured: axe reports `role-img-alt` (serious) with the drawer open on order #1022.
**Why it matters**: the real `<img alt="">` path is fine, so the two branches disagree, and item lists next to a product name are exactly where an empty alt is right.
**Suggested fix**: when `alt` is empty, render the tile with `aria-hidden` and no role.

### 🟡 The axe scan only sees the page at rest, `apps/web/e2e/a11y.spec.ts:48`

**Problem**: the scan runs with nothing open and nothing selected. Scanning the open states found two serious results the ledger's "8 of 8" cannot show: `role-img-alt` in the open drawer (above), and `aria-hidden-focus` on `.shell` while a dropdown menu or a Select is open (Radix hides the rest of the page from screen readers but does not make it inert; axe lets dialogs off this rule, not menus). The open combobox, More filters, confirm dialog, bulk bar with the cap notice, and the table's error state were clean.
**Why it matters**: most of this slice is overlays, so the states that matter most are the ones not scanned.
**Suggested fix**: add one axe pass per open state on the showcase (drawer ready, menu, Select, combobox, More filters, confirm dialog, bulk bar at the cap). For `aria-hidden-focus`, decide once: `modal={false}` on the dropdown menu, or a written exclusion of that rule for open menus and selects with the reason.

### 🟡 Several controls drop keyboard focus to the page when they act, `apps/web/components/app/pager.tsx:32`

**Problem**: measured, `document.activeElement` is `BODY` after each of these: Enter on Next (the button goes `disabled` while the page loads, so a second Enter does nothing and the user must find the button again for every page), Clear in the bulk bar (`bulk-bar.tsx:45`, the bar unmounts), Clear all in the filter bar (`filter-bar.tsx:88`, the button unmounts), and confirming a bulk action whose dialog trigger sits in the bulk bar.
**Why it matters**: AC-12 asks that everything can be used with the keyboard alone. It can, but paging a list means Tab hunting after every page. Button already has the right tool: `loading` keeps focus with `aria-disabled`.
**Suggested fix**: in Pager, keep the pressed button focusable while a page loads (a `loading` flag from `useCursorPages`, `disabled` only at the real ends). On Clear and Clear all, move focus to a stable place (the table region or the first filter) before the button goes.

### 🟡 The cap notice stays up after the selection is cleared from outside the table, `apps/web/components/app/data-table.tsx:100`

**Problem**: `capHit` is local state that only the table's own handlers reset. Measured: fill to the cap with the header checkbox, run the bulk action (the page calls `setSelected(new Set())`), and "You can select up to 5 orders at a time." is still shown with nothing selected. `capHit` can only become true when the set is already at the cap, so it adds nothing to `atCap` except this stale case.
**Why it matters**: every real bulk action ends by clearing the selection from the page, so the notice will linger after each one.
**Suggested fix**: remove `capHit` and show the notice from `atCap` alone (or reset it whenever the set is below the cap).

### 🟡 Touch density stops at the trigger, `apps/web/app/globals.css:197`

**Problem**: three gaps in AC-11's "44 px under touch". (1) Menu, Select and combobox options are `min-h-8`: measured 32 px at 390 px wide. (2) Pager's Previous and Next and the bulk bar's Clear are `size="sm"`: measured 28 px at 390 px wide; they are the main way through every list on a floor tablet. (3) `data-density="touch"` sets `--control-h` on a container, but dialogs, popovers, menus and the drawer render in a portal on `<body>`: measured 44 px inside the container and 36 px on `body`, so anything opened from a scan screen on a mouse and scanner station falls back to 36 px. The e2e measures triggers and plain buttons only, and nothing tests the coarse pointer branch.
**Why it matters**: the spec lists "small button 28 px", so (2) is within its letter, but the result on the device the rule exists for is 28 and 32 px targets.
**Suggested fix**: let options take `min-h-(--control-h)` under touch, give Pager the default size under touch (or always), and set the density where portals can see it (an attribute on `<html>` or `<body>` set by the scan screen, or pass it to the portal container). Add a Playwright project or test with `hasTouch` for the coarse pointer rule.

### 🟡 An empty page hides the pager, so a user on a later page is stranded, `apps/web/components/app/data-table.tsx:281`

**Problem**: the pager is not rendered when `state` is `empty`. If page 2 comes back empty (its rows shipped or were cancelled before a refetch, or the API hands out a cursor that leads to zero rows), the user sees "No orders match" with no Previous.
**Why it matters**: the only ways out are a reload or changing a filter; the message is also wrong for that case.
**Suggested fix**: hide the pager only when there is nothing to go back to (`!pager.hasPrevious && !pager.hasNext`), and cover it in the e2e.

### 🟡 Two combobox options with the same label break arrow key movement, `apps/web/components/app/combobox.tsx:78`

**Problem**: `CommandItem` is given `value={o.label}`. cmdk tracks the highlighted item by that value, so two options with the same label are both highlighted and ArrowDown cannot move past the pair (read from cmdk 1.1.1's source; the showcase has no duplicate to drive).
**Why it matters**: labels are display text, not keys: two clients, users or carrier services with the same name are ordinary.
**Suggested fix**: make the cmdk value unique per option (the option's `value`, with the label in `keywords` and as the filter text), and add a duplicate label to the showcase data.

### 🟡 The token checker now misses a hex colour after an escaped newline, `apps/web/checks/token-rules.ts:86`

**Problem**: the new rule counts a hex only when a literal on the same line contains it. `literalsByLine` splits the literal's cooked text on newlines, so `"…\n.b{color:#fff}"` written on one source line puts the `#fff` piece on the next line's list, and the line with the hex has no matching literal. Measured: `const css = ".a{}\n.b{color:#fff}";` gives no violation; before this change the whole line check caught it. The rest of the change is sound: attributes, objects, template heads, multi line templates and arbitrary classes are still caught, and JSX text is let through as intended.
**Why it matters**: small, but the checker is the enforcement of AC-1 and this is a new hole in it.
**Suggested fix**: test the hex against the literal's source text for that line (or against every piece of a literal that starts on the line), and add this case to the fixtures.

### 🟡 The drawer is not full width below 768 px, `apps/web/components/app/detail-drawer.tsx:58`

**Problem**: the drawer is `w-full` with `max-w-(--drawer-width)`. Measured: 480 px wide in a 700 px window. The spec's token table says "480 px, a wide variant of 640 px, full width below 768 px".
**Why it matters**: a small tablet in portrait gets a 480 px drawer beside a 220 px strip of dimmed page.
**Suggested fix**: apply the max width from `md:` up only, and measure it in the e2e at 700 px.

### 🟡 `formatMoney` shows negative zero as `-$0.00`, `apps/web/lib/format.ts:10`

**Problem**: `Number.isInteger(-0)` is true and `Intl` prints the sign, so `formatMoney(-0)` gives `-$0.00` (checked in Node). A page that negates a zero amount to show a debit produces exactly that.
**Why it matters**: this is the one money formatter for every screen, and a signed zero on a wallet or invoice line reads as an error.
**Suggested fix**: normalise zero before formatting and add the case to `format.test.ts`.

### 🟡 ConfirmDialog's retry contract is not written down, `apps/web/components/app/confirm-dialog.tsx:47`

**Problem**: after `onConfirm` throws, the dialog stays open with the action button live, and pressing it runs `onConfirm` again. Neither the component comment nor `design.md:128` says what that means for the caller.
**Why it matters**: this is the dialog for money and destructive changes. Rule 5 says never blindly buy again and commands that change money take an idempotency key; a caller that makes a fresh key inside `onConfirm`, or leaves the button live after an unknown outcome, turns this retry into a second purchase. Nothing in this diff does that, but the part invites it.
**Suggested fix**: state in the component and in `design.md` that a retry runs `onConfirm` again, so the caller holds one idempotency key per opening of the dialog, and that an unknown outcome should close the dialog and hand over to reconciliation, not offer the button again.

## Nits

- ⚪ `apps/web/components/app/data-table.tsx:19`, the doc comment "Header text for screen readers…" sits on `className`, which nothing reads; drop the prop or use it.
- ⚪ `apps/web/components/app/data-table.tsx:226`, `onRowClick` fires for a click on any control in a cell except the checkbox cell, so a row action menu must stop the click itself; the focusable `<tr>` also gives a screen reader no hint that Enter opens it. Say both in `design.md`, or put a real link or button in the first cell.
- ⚪ `apps/web/components/app/bulk-bar.tsx:39`, the bar is `inset-x-0`, so in the slice 3 shell it will lie over the bottom of the sidebar, where the user menu sits; two bars on one page also fight over `data-bulk-bar`, and a third action at 390 px overflows the fixed 64 px height (two already wrap to fill it exactly).
- ⚪ `apps/web/components/app/filter-bar.tsx:86`, TimeRange is not a filter, so Clear all is not offered when only the range was changed (measured), although the showcase's `onClearAll` resets the range too.
- ⚪ `apps/web/components/app/filter-bar.tsx:79`, the More filters popover is a `role="dialog"` with no name (axe's best practice rule `aria-dialog-name`); give it `aria-label="More filters"`.
- ⚪ `apps/web/lib/filters.ts:17`, `same()` treats `["x", "x"]` and `["x", "y"]` as equal (same length, every member found).
- ⚪ `apps/web/components/ui/dialog.tsx:9`, the comment calls this the base of ConfirmDialog, which uses Radix AlertDialog directly and repeats `DialogContent`'s class string; `Dialog`, `DialogContent`, `DialogHeader`, `DialogFooter`, `DialogTitle`, `DialogDescription` and `DialogTrigger` have no user yet.
- ⚪ `apps/web/e2e/components.spec.ts:124`, the comment says a mixed header is clicked there, but the test never clicks it; at line 169 the `if (f && b)` guard lets the bulk bar check pass without measuring.
- ⚪ `apps/web/checks/token-rules.test.ts:29`, the `currentColor` assertion ended up inside the order number test.
- ⚪ `apps/web/app/(app)/design-system/showcase-orders.tsx:205`, the wide drawer is never shown, and nothing on the page says that order #1013 fails once and #1009 is not available, so the owner cannot find those states in one sitting (AC-20).
- ⚪ `apps/web/app/(app)/design-system/showcase-components.tsx:446`, the made up copy "This charges the saved card $50.00" describes a flow the product does not have (top ups go through Stripe's hosted page).
- ⚪ `docs/reviews/2026-12-21-feature-9-slice-2-verify.md:25`, "Tab through ten rows" is ten Tab stops, which is five rows; the behaviour does hold for all eight rows and the pager (measured).

## Strengths

- The selection rules live in `lib/selection.ts` as pure functions with tests for every branch of AC-7 (the cap, the mixed page, the full page clear, the empty page), and the e2e then drives the same rules through real checkboxes across pages. The two agree.
- The drawer's focus handling is right and was a real find by verify: it records the opener at `onOpenAutoFocus` and returns there at `onCloseAutoFocus`, guarded by `isConnected`. A double click on a row leaves one history entry and one Esc closes it (measured).
- ConfirmDialog refuses Esc and outside clicks while the action runs, keeps a failure inside the dialog as an alert, and does not use Radix's auto closing Action, so a failed change can never look confirmed.
- The bulk bar's reserve works for every tab stop down to the pager at a 600 px tall window (measured), and the sideways scroll box takes focus only while it overflows.
- The token checker change is narrow and honest: one rule moved, fixtures on both sides, and the surprising edge (the same text in a string is still flagged) is written into `design.md`.
- `lib/status.ts` is typed from the database enum and the test compares the keys both ways, so a new status cannot ship without a label.
- The verify ledger lists what it found and fixed and what it owes to slice 3, which made this review faster.

## Test coverage

Covered well: selection, filters, formatters and the status table by unit tests; the table's four states, paging, the cap, the bulk bar, the drawer's URL and focus, the filter bar, the confirm dialog, the scan input and resting sizes by e2e; resting pages by axe in both themes and widths.

Not covered, in order of weight:

- `useDrawerParam` has no test of what closing does to history, which is how the first major finding got through.
- No test reads the focus mark of an option inside a menu, Select or combobox (second major finding).
- Axe never runs with an overlay open (two serious results found that way).
- Focus after Next, Clear and Clear all; the cap notice after an outside clear; an empty later page; the drawer's width between 480 and 767 px; the coarse pointer rule; duplicate combobox labels; negative zero money; the escaped newline case in the token checker.
- No tenant isolation or role visibility tests are owed: the diff adds no endpoint and reads no tenant data.

## Resolution

Fixed by the author on the same branch, 21 Dec 2026. `pnpm run ci` and `pnpm e2e` (38 of 38) green after the fixes.

| Finding | Outcome | Where, and the test that holds it |
| --- | --- | --- |
| Major: drawer history | Fixed | `lib/drawer-param.ts` keeps the "pushed" mark in a module level set per param name, shared by every call, cleared when the param goes away. e2e "opening and closing again and again adds no history; one Back leaves the page" |
| Major: option focus ring | Fixed | Select, menu and combobox options show the 2 px inset `outline-ring` on `data-highlighted` / `data-[selected=true]` (needs `outline-solid`, since `outline-hidden` sets the style to none). e2e "the keyboard-highlighted option shows the 2 px accent ring". The combobox search field keeps the input ring |
| Minor 1: ProductPhoto empty alt | Fixed | Fallback is `aria-hidden` with no role when `alt` is empty; covered by the axe scan with the drawer open |
| Minor 2: axe only at rest | Fixed, one rule set aside | Axe now runs with the drawer open (all four theme and width pairs), and with a menu, a Select, the combobox, More filters and a confirm dialog open. `aria-hidden-focus` is set aside for menus and Selects only, with the reason in `e2e/a11y.spec.ts` (Radix hides the page without making it inert; focus cannot leave the open menu) |
| Minor 3: focus drops to the page | Fixed | Pager uses `aria-disabled` and a click guard while loading; Clear all moves focus to the checked time range or first button; clearing the selection focuses the header checkbox. e2e "Next keeps keyboard focus…", Clear all focus assertion |
| Minor 4: stale cap notice | Fixed | `capHit` removed; the notice follows `atCap` alone |
| Minor 5: touch density | Fixed in part, recorded | Options use `--option-h` and small buttons `--control-sm-h`, 44 px under the coarse or narrow rule (e2e at 390 px measures an option). Portals do not see `data-density`; written in `design.md`. A `hasTouch` project for the coarse pointer branch is left for slice 3, where the shell adds touch layouts |
| Minor 6: empty later page | Fixed | Pager shows when `state !== "empty"` or there is a previous page. The showcase cannot reach that state (its key resets paging), so no e2e; recorded |
| Minor 7: duplicate combobox labels | Fixed | `CommandItem value={o.value}` with the label in `keywords`. No duplicate added to the showcase data; recorded |
| Minor 8: token checker escaped newline | Fixed | The hex check also reads each literal's raw source text per line; fixtures in `checks/token-rules.test.ts` |
| Minor 9: drawer width below 768 | Fixed | Max width from `md:` up. e2e "is 480 px, 640 px when wide, and full width below 768 px" |
| Minor 10: negative zero money | Fixed | `formatMoney` normalises zero; `[-0, "$0.00"]` in `format.test.ts` |
| Minor 11: ConfirmDialog retry contract | Fixed | `onConfirm(idempotencyKey)`: one key per opening, reused on retry; unknown outcome closes and hands over. Written in the component and `design.md` |
| Nit: DataTable `className` | Fixed | Prop removed |
| Nit: row click and `<tr>` | Recorded | `design.md` DataTable row |
| Nit: bulk bar over the sidebar | Recorded | `design.md`; slice 3 insets it beside the sidebar |
| Nit: TimeRange and Clear all | Fixed | `timeRangeActive` prop. e2e "a changed time range alone offers Clear all" |
| Nit: More filters dialog name | Fixed | `aria-label="More filters"`; the overlay axe test finds it by name |
| Nit: `same()` | Fixed | Compares sorted copies; test added |
| Nit: dialog comment | Fixed | Comment corrected |
| Nit: e2e comment and `if (f && b)` | Fixed | Comment rewritten; the bulk bar test asserts both boxes exist |
| Nit: `currentColor` assertion | Fixed | Own test |
| Nit: showcase states | Fixed | A note above the Orders screen names order 1013 (fails once), 1009 (not available) and 1020 (the wide drawer) |
| Nit: "charges the saved card" | Fixed | Example is now "Release the $50.00 hold?" |
| Nit: ledger "ten rows" | Fixed | Ledger reworded |

Also changed: the app e2e specs share one signed in session (`e2e/session.ts`), because the added tests took the run past the real sign in limit of 30 in 15 minutes, which the e2e stack keeps on.
