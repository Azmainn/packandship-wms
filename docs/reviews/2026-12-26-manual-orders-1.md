# Review, phase-1/0016-manual-orders-1 (manual orders, spec 0016 slice 1), 2026-12-26

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6: all 8 commits carry `Co-Authored-By: Claude Opus 5.6`)
**Scope**: 53 files, 8 commits, `phase-1/0016-manual-orders-1` at `c461e03` vs `origin/main` (`git diff 9930089`, merge base `9930089`). Working tree clean. The verify file `docs/reviews/2026-12-26-manual-orders-1-verify.md` was read as evidence, not as proof.
**Verdict**: Changes requested

## Summary

The branch builds slice 1 of spec 0016: the two data keys are checked at every start and before any migration, `POST /api/v1/orders` enters an order through `importOrder` under an idempotency key, `GET /api/v1/orders` lists the Ready ones, and `/orders` becomes a real page with the New order form. AC-19, AC-20 and the isolation, role, repeat and race tests of slice 3 are in as well. The API side is careful and I found nothing wrong in it: the key check, the tenant scope of the client, the products and the lines, the masking for finance, and the one key, one order rule all hold, and the tests prove them against the real database.

One major, in the form: after a save with no clear answer, "Check again" on a session that has really ended sends the page to sign in and throws the form away, with the key and the body that were the only safe way to ask again. The code and the browser test both mean to keep the form there; the test passes only because it stubs the `POST` alone. Two minors sit next to it. Nothing here breaks a rule of `CLAUDE.md`, and nothing blocks slices 2 and 3 or spec 0018.

What I ran (quick and targeted, other agents share this Mac): `apps/api` `config/env.test.ts`, `common/idempotency-key.test.ts`, `deploy/predeploy.test.ts`, `deploy/free-start.test.ts` (82 pass, 7 database cases skipped); `apps/api` `orders/orders.e2e.test.ts` on its own throwaway PostgreSQL 16 database (53 of 53 pass); `apps/web` `lib/orders.test.ts` (29 pass). I looked at the list and form screenshots.

What I did not run: the browser test (it needs PR 125, as the brief says), the Docker image checks in `.github/workflows/ci.yml` and `deploy/free/ci-check.sh` (no Docker here; the verify file says the same, so they run for the first time in CI on the PR), typecheck, lint and knip. For those I rely on the verify file (`pnpm run ci` green, 172 of 172 on the merge with spec 0015) and on reading the code. The major below comes from reading three deterministic steps of code, not from a run.

## Major

### "Check again" on an ended session sends the page to sign in and loses the form, `apps/web/components/app/order-form-dialog.tsx:385`
**Problem**: When a save has no clear answer the form locks and offers only "Check again", which resends the same key and body. If the answer to that is `401`, `saveUnclear(error, true)` is true (`apps/web/lib/orders.ts:228`: being signed out says nothing about the first try), and the form is meant to stay, with the text "sign in again in a new tab first". But line 385 then runs `if (unclear) void refreshLists()`. That refetches the Orders list behind the dialog, which is a read. With the session really gone that read also answers `401`, and `api()` does `window.location.replace("/sign-in")` for every signed out read (`apps/web/lib/api.ts:111`). The page leaves, and the form, its key and its kept body go with it. The browser test for this path (`apps/web/e2e/manual-order.spec.ts:398`, the `refuse(401, "UNAUTHENTICATED")` step) passes only because it stubs the `POST`; the list refresh reaches the real API with a session that is still good.
**Why it matters**: This is the one state where the key matters most: the order may or may not exist, and the person is told that "Check again" never makes a second order. After the redirect they can no longer ask. They sign in, find an empty form, and either type the order again (a second order, and so a second shipment, if the first was saved) or leave it (no order, if it was not). In slice 1 they cannot even look for it when it waits in New, because that list comes with slice 2. It needs two things at once, an unclear save and an ended session, but staff sessions end 12 hours after sign in whatever the activity (`apps/api/src/auth/session-policy.ts:5`), and a lost connection followed by a break is how both happen together. AC-19 ("the fields stay locked") and AC-20 ("a session that ended keeps the form and what was typed") both promise the opposite.
**Suggested fix**: Do not start a read from the form while the outcome is unknown and the answer said "signed out": skip the list refresh when the error is a `401` (the list is refreshed anyway once an answer settles it), or give `api()` a way for a read started by an open form to fail without leaving the page. Then make the browser test real: end the session (or stub the `GET` with `401` too) before "Check again", and assert that the form, its text and its button are still there and that a later "Check again", signed in again, finds the order.

## Minor

### Adding a product on an ended session also sends the page to sign in and discards what was typed, `apps/web/components/app/order-form-dialog.tsx:95`
**Problem**: The product picker reads `GET /api/v1/skus` through `api()` each time it opens and on each pause in typing. It is the first form in the app with a read inside it. If the session has ended, that read hits the same redirect as above (`apps/web/lib/api.ts:111`), and the client, the lines and the address typed so far are gone. The save itself is handled well (a `401` on the `POST` keeps the form), so the form is safe only as long as the person does not touch "Add product" after the session ended.
**Why it matters**: AC-20 says a session that ended keeps the form and what was typed. With the fixed 12 hour limit for staff, a form open across that moment is not rare at the end of a shift, and the address is the long part to type again. No order is lost or doubled, which is why this is a minor and not part of the major.
**Suggested fix**: Fix it together with the major: let the picker's read fail in place (its note already shows `messageOf(found.error)`), with the same "sign in again in a new tab" advice the save gives. Add a browser step that opens the picker with the `GET` answered `401` and checks the typed fields are still there.

### The image checks for the keys have never run, `deploy/free/ci-check.sh:201` and `.github/workflows/ci.yml:113`
**Problem**: The changes to these two files are the proof of AC-2 for a deployed image: the keys reach the container by name, a missing or wrong key stops the free start before any `predeploy:` line, no key is in a log, and the web process holds none. Neither the builder nor I could run them (no Docker). They were only checked with `bash -n` and a YAML parse. I read them line by line and found no mistake: the expected last lines match what `parseEnv` and `free-start.ts` print, and Zod skips the key check when a variable is missing, so the message is `DATA_INDEX_KEY: missing` and not a crash.
**Why it matters**: Both files are two key paths, and a shell script that has never run is the most likely place for a first run surprise (quoting, the order of `"$@"` and the `-e` names, the exact last line). If the image job fails on the PR, it should be read as this, not as a flake.
**Suggested fix**: Nothing to change in the code. Watch the "Docker images and Render Blueprint" job on the PR's first run and record its result in the verify file, where the row for AC-2 now says "have not run".

## Nits

- `apps/api/src/orders/orders.service.ts:92`, the list joins `order_lines` with `line_no = 1` by an inner join, so an order without a line 1 would vanish from the list. No order can lack one today (`importOrder` wants at least one line and numbers from 1); a left join would keep such an order visible if a later edit feature ever removes the first line.
- `apps/web/components/app/order-form-dialog.tsx:545`, a click on the overlay or Escape closes the form and drops a typed address without asking. Closing is guarded only while saving or unclear. This matches the other dialogs, so it is a preference: for a form this long, consider asking once when something was typed.
- `apps/api/src/orders/orders.e2e.test.ts:462`, a forged key at the root of the body answers `422` with the path `""`, so the caller is not told which key. It is the shared `parseInput` behaviour and safe; AC-4's "naming the field path" is met only loosely for this case.
- `apps/api/src/config/env.ts:21`, a missing key says `DATA_ENCRYPTION_KEYS: missing`. The spec's Consequences promise "a message that says how to make one"; today only `.env.example` says how. Either add the `openssl rand -base64 32` hint to the rule's text or correct that sentence in the spec at `/sync`.
- `docs/reviews/evidence/2026-12-26-manual-orders-1/form-1280-light.webp` and `form-1280-dark.webp` are byte for byte the same as the two `form-error-1280` pictures (the dialog does not scroll at that size), so the verify file's "form" pictures at 1280 px show the ZIP error state. Keep one of each pair, or take the plain form before the refused save.
- `docs/specs/0016-manual-order-ready-to-ship/index.md:4`, the status line still says "Proposed" while the scope row says approved by Ayaz on 26 Dec 2026 and in progress. For `/sync`.

## Strengths

- The key check is done the right way round: `checkDataKeys` builds the real key set with `createDataProtection`, so the rule that stops a start is the same code that later encrypts. It runs in the API's schema, in the pre deploy schema and, through it, in the free start, always inside `parseEnv` and so before the backup, the lock and any migration. `DataKeyError` names the variable, the rule and the entry's position, never a key or a key id, and the tests check that no first 8 characters of a key appear in any message.
- No key is committed anywhere: Vitest, the browser stack, CI and the free staging check each make their own for the run, CI masks them, and both image checks grep the logs for them. The web process is checked to hold no `DATA_` variable.
- The service writes nothing itself. Store, repeat lookup, archived check, products, completeness and then `importOrder`, in the order the spec gives, all in one `withScope` transaction. The check after the import (a product archived between the read and the save) rolls back the order and its number, and the test proves it with a lock held in a second transaction.
- Tenant scope is held twice where it matters: row level security on every read, plus `client_id = body.clientId` on the products, and the composite foreign key on `order_lines`. Unknown, other org and out of scope clients answer the same `404`, and another client's product is refused at its line like a missing one.
- The repeat rule is thought through to the form: the lookup comes before every body dependent check, so the form can treat a `409` or `422` after an unclear save as "never saved" and everything else as still unknown. `saveUnclear` and its unit tests state that rule in one place.
- The list sends three customer details and decrypts only those columns (`NOT_READ`). Masking is decided by `visibilityFor(role)` on the server, for the create answer too. The tests look at the raw body for every role, at the logger, at `audit_log`, `outbox` and `order_events`, and at the running API's log file.
- The product picker cannot show an earlier answer: the query key holds the client and the text, results show only when the debounced text equals the typed text and the query for that key has answered, and the Client field locks from the first product on.
- The API test is strong: 53 cases on the real database as `pns_app`, the full role table over two orgs and two warehouses, 27 "never savable" cases that each compare every table and the order counter before and after, five equal requests in a row and at once.

## Test coverage

Covered well: the key rules in all three places that check them (API start, pre deploy, free start) in development, staging and production shapes; the idempotency header helper; the create route's body rules, client rules, repeats, races and role table; the list's scope, paging over equal placed times, shape and masking; the pure parts of the form (`lib/orders.test.ts`); and in the browser the list, the form, the picker's Enter rule, the inert state while saving, the unclear save with the same key and body, a refusal after leaving the page, and axe in both themes at two widths.

Gaps, all tied to the findings above: no browser case ends the session for real after an unclear save (the major), none opens the picker on an ended session (the first minor), and the Docker image cases for the keys wait for their first CI run (the second minor). Nothing else new is untested as far as I could find.

Not findings, as agreed: the browser test fails on this branch alone at its setup step, because it needs the client routes of PR 125; slices 2 and 3 (the `all` tab, `allowIncomplete`, description lines in the form, "Save anyway", the "View" action and the remaining exports for spec 0018) are not built yet and nothing here stands in their way.

## Outcome (builder, Opus 5.6, 26 Dec 2026)

| Finding | Outcome |
| --- | --- |
| Major: "Check again" on an ended session loses the form | **Fixed.** Seen first: with the session really ended, the page went to sign in. `api()` takes `keepsPage` per call; the list behind the form uses it while the form is open (`lib/open-form.ts`), so it fails in place. Browser test "a lost answer leaves only Check again" ends the session for real, sees the list read answer `401`, and finds the order after signing in again. With no form open the page still goes to sign in (own test) |
| Minor: the product picker on an ended session | **Fixed.** The picker's read and the form's read of the clients fail in place, with "Sign in again in a new tab". Browser test "adding a product on an ended session" |
| Minor: the image checks have never run | **Closed.** No code change. The job "Docker images and Render Blueprint" passed on its first run on PR 126, at `2dc8060`, the missing and the wrong data key cases included |
| Nit: inner join on line 1 | **Fixed.** Left join; API test "an order that lost its first line, or every line" |
| Nit: overlay or Escape drops a typed address | **Left as it is** (main session): the same as every other dialog |
| Nit: a forged root key answers with the path `""` | **Left as it is** (main session): the shared `parseInput` behaviour |
| Nit: the missing key message does not say how to make one | **Fixed.** `missing (for a first setup: ... openssl rand -base64 32)`, for these two names only |
| Nit: two pairs of equal pictures at 1280 px | **Fixed.** The plain form is taken before the refused save; no two pictures are equal |
| Nit: the spec's status line | **Left** to the main session |

### Second review (independent Opus, in place of Greptile)

| Finding | Outcome |
| --- | --- |
| The client pick goes out of step between tabs | **Fixed.** `use-client-pick.ts` also looks on `focus` and `visibilitychange`; browser test. The New product form now keeps the pick it opened with, or its client could change under the person |
| The fixed client label can differ from the order's client | **Fixed.** `clientOf` (`lib/orders.ts`): the name shows as text only when it is the order's client. When the last line goes, the lock on the client goes; a client the person chose by hand stays chosen. Unit and browser test |
| `clean()` keeps marks nobody can see | **Fixed** in `address.ts`. The two joiners (U+200C, U+200D) go at the ends only: inside a name they change how it is written. A ZIP+4 with a space or an en dash is stored with its hyphen |
| The toast after closing an unclear save | **Fixed.** It adds "It may also already exist, so entering it again can make a duplicate.", also when the answer comes after the person left |
| Decrypt a stored order before a deploy | **Not built** (main session): goes in the spec's Follow-up |

### Approved by Ayaz

- The phone list has no photo and no Store column, so Order, Item and Ship to fit at 390 px. A long name takes a second line.
- The form says "Enter a 5 digit ZIP, or ZIP+4"; `ADDRESS_PROBLEM_LABELS` is unchanged.
- The Item cell's weight is the whole order's: confirmed.

## Re-review, 2026-12-26 (fix round `c461e03..29fd834`)

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), the same reviewer, reading only (fixes by Opus 5.6)
**Scope**: 34 files, 4 commits, `git diff c461e03..29fd834`. No two key path changed in this round (`apps/api/src/deploy`, `infra.module.ts`, `packages/db`, `deploy/`, `.github/` are as reviewed).
**Verdict**: Approve with nits

The major is closed and so is the first minor. The fixes bring one new minor, on the Products page, and four nits. Nothing blocks the PR from this review; the image checks still wait for their first run in CI.

What I ran: `packages/domain` `orders/address.test.ts` (33 pass) and a probe of the built `normalizeShipTo` with odd inputs; `apps/web` `lib/api.test.ts`, `lib/orders.test.ts`, `checks/tokens.test.ts` (334 pass); `apps/api` `orders/orders.e2e.test.ts`, `config/env.test.ts`, `deploy/predeploy.test.ts`, `deploy/free-start.test.ts` with the database (136 pass, the orders file 54 of 54). What I did not run: the browser tests, the full `pnpm run ci`, typecheck (it waited behind another builder's run and I stopped it), lint and knip. The builder's "ci green" and "177 of 177" stay claims; the closures below rest on reading the code and on the tests I ran.

### My findings

| Finding | Now |
| --- | --- |
| Major: "Check again" on an ended session loses the form | **Closed.** `api()` asks `keepsPage` only when a read turns out signed out; the Orders list answers "a form was open when I started, or is open now" (`orders-panel.tsx:32`). The list read after the `401` now fails in place. The browser test ends the session for real and asserts the list's own `401`. Without a form the list still goes to sign in, with its own test |
| Minor: the product picker on an ended session | **Closed.** The picker's read and the form's read of the clients stay on the page, and the picker shows the "sign in again in a new tab" text also over cached results |
| Minor: the image checks have never run | **Still open, by nature.** The new "missing (for a first setup: ...)" text still matches `ci-check.sh:223`, which compares the start of the line |
| Nit: inner join on line 1 | **Closed**, see the nit on its placeholder below |
| Nit: missing key message | **Closed.** The words "for a first setup" are a good guard against making a new key over stored data |
| Nit: equal pictures | **Closed.** No two pictures are equal now |
| Nits left as they are (overlay close, root path `""`, spec status line) | Accepted as recorded |

### New minor

#### Coming back to the tab can now send an open product form to sign in, `apps/web/components/shell/use-client-pick.ts:11` with `apps/web/components/app/products-panel.tsx:93`
**Problem**: The client pick now updates on `focus` and `visibilitychange`. On the Orders page that is safe: the form keeps the pick it opened with, and the list behind it has `keepsPage`. The Products page got only the first half. `ProductForm` keeps its pick (`product-form-dialog.tsx:196`), but it does not call `useOpenForm`, and the Products list reads without `keepsPage`. So when the pick changed elsewhere (a sign out in another tab clears it, `lib/sign-out.ts:22`; so does picking a client in another tab) and the person comes back, the list behind the open product form reads again under its new key. If the session has ended, that read answers `401` and the page goes to sign in, with the typed product gone. Before this round nothing was read on coming back, and the product form's own save kept the form.
**Why it matters**: It is the same loss the major was about, in the form of spec 0014, and this round's focus listener is what opens it. It needs an ended session and a changed pick together, so it is narrow; no order or product is doubled or half saved.
**Suggested fix**: Give the product form the same two lines (`useOpenForm()` in `ProductForm`, `keepsPage` on the Products list), or better, make it the rule in one place so the next form cannot miss it: let `usePagedList` (or `api()` itself for reads) ask `formIsOpen()` by default. Add the browser case: product form open with text typed, session ended and the pick cleared, come back, the form is still there.

### New nits

- `apps/web/components/app/order-form-dialog.tsx:100` and `:305`, both reads pass `keepsPage: () => true` under query keys other screens share (`ME_CONTEXT_KEY`, the Products page's first page). TanStack Query keeps the options of whoever set them last on the query, so a refetch by key after the form closed (today only `stores/new-client-dialog.tsx:85`, after a save that worked) could run the form's function and stay on a dead session. Not reachable in a way that matters today; pass `formIsOpen` instead of `() => true` and it cannot outlive the form.
- `apps/web/components/app/orders-panel.tsx:32`, a list read that failed behind the form is not asked again when the form closes without a save. With rows already loaded the page then shows them as if nothing happened, on a session that has ended, until the next read sends it to sign in. Refreshing the list when the form unmounts would settle it at once.
- `packages/domain/src/orders/address.ts:125` and `:144`, the clean up does what its tests say and is stable on a second pass (probed). What it does not catch: a ZIP+4 joined by a no-break space (U+00A0) or a non-breaking hyphen (U+2011) is still "not valid", and a field holding only U+3164, U+2800, U+180E, U+FE0F or U+034F still counts as filled. Both fail safe (the form says what to type; the address waits). Note for feature 17: stored values are now cleaned by `clean`, a search term only by `normalizeText`, so a pasted search term with a hidden mark will not match until search uses the same clean up.
- `apps/api/src/orders/orders.service.ts:261`, an order without a line 1 now stays in the list with `firstLine` as `{ title: "", quantity: 0, sku: null }`. That is a placeholder inside a shape that says "the line with `line_no` 1": with lines 2 and 3 left, the page shows an empty name and "+1 more" for two lines. No feature can make such an order yet, and the counts and the null weight are right (tested). When line edits arrive, decide between the lowest `line_no` and a nullable `firstLine`, and say so in spec 0018's contract.

### On the points the coordinator asked about

- **`keepsPage` and `open-form.ts`**: an ordinary page still goes to sign in. The option is off unless a call passes it, the counter goes up in a layout effect and down on unmount (also under strict mode's double run), and a write is untouched. The two loose ends are the nits above.
- **`use-client-pick.ts` on focus**: it cannot change the client under an open order or product form, because both now keep the pick from their opening, and `clientOf` puts the products' client first. The list and the sidebar label change together, which is right. The one wrong reload is the new minor.
- **`product-form-dialog.tsx`**: the change is needed and correct (the form mounts per opening, so the kept pick is the one at opening), but it is half of what that page needs.
- **`address.ts`**: correct for what it names; see the nit for what it leaves.
- **The left join**: correct and tested; see the nit on the placeholder.

### Outcome of the re-review (builder, Opus 5.6, 26 Dec 2026)

| Finding | Outcome |
| --- | --- |
| Minor: coming back to the tab can send an open product form to sign in | **Fixed**, at `ac2b1af`. `ProductForm` calls `useOpenForm`, and the Products list and the form's read of the clients stay on the page while it is open. Two browser tests in `product-catalog.spec.ts`, seen failing first (the page went to sign in) |
| Nit: `() => true` under shared query keys | **Fixed.** Both pass `formIsOpen` |
| Nit: a list refused behind the form is not read again | **Fixed**, for Orders and Products (`useFormClosed`). One exception: closing an order form whose save is unclear does not read again, because a trip to sign in would wipe the warning about a duplicate. The list then says it could not be refreshed, with Retry. Browser tests for both |
| Nit: ZIP+4 and marks that show nothing | **Fixed.** U+00A0 and U+2011 are accepted in a ZIP+4. A field of nothing but U+3164, U+2800, U+180E, U+FE0F or U+034F is empty; beside real text they stay, because some belong to how a name is written |
| Nit: the placeholder first line | **Recorded, not changed.** Decide between the lowest `line_no` and a nullable `firstLine` with the feature that edits lines, in spec 0018's contract |
| Note for feature 17 | **Recorded.** Its search must clean a term the way `normalizeShipTo` cleans what is stored, or a pasted term with a hidden mark finds nothing |

Seen while fixing, not changed: the product drawer's own read (`product-drawer.tsx`) still goes to sign in. It runs behind an open Edit form only after a save with no clear answer, so it needs the session to end in that same moment. It was so before this branch. Same one line fix.

## Independent review, 2026-12-26

**Reviewed by**: an independent Opus agent in a fresh context, in place of Greptile (ADR 0006 item 8)
**Verdict**: Sound to merge

| Finding | Outcome |
| --- | --- |
| Minor: on a reconnect with an ended session, an open order or product form is still lost | **Fixed**, with the major of the final check below, which is the same gap |
| Nit: when the whole first page of products is on the order already, the picker says there are none | **Fixed.** `pickerNote` (`lib/orders.ts`) looks at `nextCursor` first: "There are more products. Search for the one you need." Unit test |
| For slice 2: 500 description lines of 200 characters are about 117 kB, maybe over the request limit | **Checked now, nothing to change.** `bootstrap.ts` sets the limit to 1 MB, not the default. API test: 500 lines of 200 characters at 4 bytes each, with every address field full, are read and answered by the rules |

## Final check, 2026-12-26 (`e7ce2af` and the rebase on `151d112`, branch at `f3b8af0`)

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), the same reviewer, reading only
**Scope**: commit `e7ce2af`; `git range-diff 9930089..39a89f0 151d112..f3b8af0`; how spec 0015 on `main` fits this branch
**Verdict**: Changes requested

One major is still open, and I missed it in both earlier passes: I checked the refetch on window focus and not the one on reconnect. The rest of this round is right.

What I ran: `packages/domain` `orders/address.test.ts`, `browser.test.ts`, `clients/edit.test.ts` (48 pass); `apps/web` `lib/api.test.ts`, `lib/orders.test.ts`, `checks/tokens.test.ts` (339 pass); `apps/api` `orders/orders.e2e.test.ts` on the rebased branch with migration 0011 (54 of 54). Not run: the browser tests, the full `pnpm run ci`, typecheck, lint, knip. The verify file's "both commands green" stays a claim.

### Major, still open

#### A reconnect on an ended session still sends an open form to sign in, `apps/web/components/shell/client-switcher.tsx:41` with `apps/web/components/shell/user-query-scope.tsx:17`
**Problem**: The query client turns off the refetch on window focus but not the one on reconnect, which TanStack Query has on by default. When the network comes back, every query on screen is read again, each by its first observer with that observer's own function (`query-core` `onOnline`). For the clients query that first observer is the sidebar's switcher, whose read has no `keepsPage`. With the session ended it answers `401` and `apps/web/lib/api.ts:120` opens sign in. The Orders and Products lists are guarded; the switcher's read is not, and neither is the drawer's product read behind an Edit product form (`apps/web/components/app/product-drawer.tsx:98`).
**Why it matters**: This is the case the first major named: a connection lost in the middle of a save, back after the session's 12 hours. The page leaves by itself, before "Check again" is even pressed, and the key and the body go with it. A second order or no order can follow. Any typed form is lost the same way, also those of specs 0014 and 0015. Found by reading the library's code and ours, not by a run.
**Suggested fix**: Decide it in one place and not per caller: let `api()` ask `formIsOpen()` for every read (open when it started or when the answer comes), so no read can leave while a form is open, whoever started it. Then the close step needs one check that covers reads without a list (the switcher's, the drawer's). Turning off `refetchOnReconnect` would close today's trigger only. Add the browser cases for the order form, the unclear order, and both product forms.

### `e7ce2af`

The open product form, `formIsOpen` on shared keys, the list read again on close, and ZIP+4 with blank marks are closed. The exception (an unclear order closes without that read) is right.

### The rebase

The range-diff shows two differences and both are right. Spec 0015 fits. For an archived client's own users a create answers `404` and not `409`, so "Check again" after an unclear save stays unclear; staff still get `409` and the stored order. No change needed.

### Nits

- `packages/domain/src/clients/edit.ts:10` and `packages/domain/src/orders/address.ts:115`: the 62 region codes are written twice (`US_REGIONS`, `SHIP_TO_REGIONS`). A test holds them together; tidy later.

### Outcome of the final check (builder, Opus 5.6, 26 Dec 2026)

| Finding | Outcome |
| --- | --- |
| Major: a reconnect on an ended session sends an open form to sign in | **Fixed**, at `d13689a`, in one place as suggested. `api()` asks `formIsOpen()` for every read, when it starts and when the answer comes; `keepsPage` is gone. Every form in a dialog counts as open (`lib/use-open-form.ts`): New order, New and Edit product, New and Edit client. Once a form closes, every read on screen that found the session ended is asked again, the switcher's and the drawers' too; not after an unclear order, whose warning must stay. Seven browser tests: the five forms and an unclear order, whose "Check again" then finds the order, each seen to fail first; with no form open the page goes to sign in, as before |
| Nit: the 62 region codes are written twice | **Left for later**, as the reviewer suggests |

**Still open: the invite form** (`users/invites/invite-form.tsx`). It is part of its page and not a dialog, so the hook alone would keep that page from ever going to sign in. It needs to know that something was typed, and to forget it after a send. Until then a reconnect on an ended session still loses what was typed there, as before this branch.

## Check of the fix, 2026-12-26 (`2dc8060..3709d15`)

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), the same reviewer, reading only
**Verdict**: Approve with nits. The final check's major is closed: the rule sits in one place (`apps/web/lib/api.ts:97`, `:121`), the counter cannot leak, the reads asked again on close cannot loop, and the browser cases test the real path.

Ran: `apps/web` `lib/api.test.ts`, `lib/orders.test.ts`, `checks/tokens.test.ts` (346 pass); `apps/api` `orders/orders.e2e.test.ts`, `common/idempotency-key.test.ts` (62 pass). Not run: the browser tests, the full ci, typecheck, lint, knip.

Nits, for slice 2:
- `.gitleaksignore:3` names a branch commit; after the squash merge the line can be removed.
- `apps/api/src/orders/orders.e2e.test.ts:497` says "the largest order the rules allow"; 3 byte characters make a larger body (about 345 KB, still under the 1 MB limit).
- `apps/web/lib/orders.ts:98`: with a search typed and a full page already on the order, "Type more to narrow it" fits better.
- The 62 region codes are written twice (`US_REGIONS`, `SHIP_TO_REGIONS`), held together by a test.
