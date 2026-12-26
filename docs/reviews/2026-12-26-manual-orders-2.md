# Review, phase-1/0016-manual-orders-2 (manual orders, spec 0016 slices 2 and 3), 2026-12-26

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6: the commits carry `Co-Authored-By: Claude Opus 5.6`)
**Scope**: 46 files (18 code, test and doc files, 28 evidence pictures), 6 commits, `phase-1/0016-manual-orders-2` at `9dc86c9` vs `origin/main` at `6030656` (`git diff 6030656 9dc86c9`). The verify file `docs/reviews/2026-12-26-manual-orders-2-verify.md` was read as claims, not as proof.
**Verdict**: Approve with nits

## Summary

The branch finishes spec 0016: `POST /api/v1/orders` saves an order that cannot ship when `allowIncomplete` is sent, `GET /api/v1/orders?tab=all` lists every status, the Orders page gets the All orders tab with a Status cell and its reasons, and the form gets described lines, the warning and "Save anyway". The invite form now keeps its page while text is typed, and three of the four nits from the slice 1 review are closed (the fourth, the region codes written twice, stays recorded as before).

The quality is high. The server change is three lines on top of `importOrder` and breaks none of the rules in `CLAUDE.md`: no write of its own, the flag lifts no "never savable" rule, one key still gives one order, the new tab runs under the same scope and the same masking, and no two key path is touched. I found no blocker and no major. Three minors: an error at a line no longer takes focus, the phone layout of All orders differs from the spec without a record, and the "one unreadable address fails the whole list" question from the verify file has no home outside that file.

What I ran (quick and targeted): `apps/api` `orders/orders.e2e.test.ts` on its own throwaway PostgreSQL 16 database (65 of 65 pass, the number the verify file gives); `apps/web` `lib/orders.test.ts` and `lib/nav.test.ts` (54 pass), `checks/tokens.test.ts` (295 pass); `tsc --noEmit` for `apps/web` and `apps/api` (no error printed); `pnpm knip` (clean); ESLint with zero warnings on the nine changed source files (clean). I looked at five of the evidence pictures.

What I did not run: the browser suite (the 198 of 198 stays a claim), the full `pnpm run ci`, and gitleaks (not installed here). For the removed `.gitleaksignore` I checked what can be checked without it: the commit it named, `9863888`, is not an ancestor of this branch or of `origin/main`, so a scan of this history cannot meet it.

## Minor

### An error at a line no longer takes focus or comes into view, `apps/web/components/app/order-form-dialog.tsx:228` (with `:404`)
**Problem**: After a refused save, `show()` moves focus to the first element matching `[aria-invalid=true], [data-invalid=true]`. In slice 1 a line's quantity field carried `aria-invalid` for any error at that line. Now it carries it only for a quantity error (line 228), and nothing else on the line carries either mark. So an error at `lines.N.skuId` or `lines.N.description` is drawn but never focused and never scrolled to. Three results: (1) with an address problem as well, focus goes to the address field although the line comes first; (2) with only a line problem, focus stays on the button and the line's message can be out of view (the evidence picture `warning-1280-light.webp` shows the Products group scrolled away once the person is at the address); (3) for the "never savable" refusal `422 VALIDATION_FAILED` at `lines.N.skuId` there is no summary either, so "Create order" would seem to do nothing.
**Why it matters**: AC-20 says focus moves to the first field with an error. For cases 1 and 2 the summary still says "Product not matched", so the person is told, but not which line, which matters on an order with many lines. Case 3 cannot be reached from the form today (a product is never deleted and never changes its client), which is why this is a minor and not more. It is a step back from slice 1 all the same.
**Suggested fix**: Give a line with a `skuId` or `description` error something `show()` can find, in the line's own place in the document (for example `data-invalid` on the line's Remove button, or on the quantity field without calling the quantity itself invalid), and let the existing `closest("li")` bring the whole line into view. Add one browser step: a described line and a complete address, "Create order", and the line is focused and in the viewport.

### On a phone, All orders leaves out Ship to, and nothing records it, `apps/web/components/app/orders-table.tsx:162`
**Problem**: On All orders both Ship to and Store are `wideOnly`, so below 768 px the table is Order, Status, Item. Slice 1's owner decision, in the spec's "Changed while building", is that a phone leaves out the photo and the Store column "so Order, Item and Ship to fit". AC-14's "No address" mark and AC-13's Ship to column are therefore not there on a phone on this tab. The browser test asserts the new behaviour (`manual-order.spec.ts`, "On a phone the address and the store make room for the status and its reason"), so it is on purpose, but the spec's "Changed while building" has no entry for slices 2 and 3 at all, and its Follow-up line "Slice 2: the Orders phase mark in `apps/web/lib/nav.ts`" (`docs/specs/0016-manual-order-ready-to-ship/index.md:401`) is done and still unticked.
**Why it matters**: The brief for this review says that section wins over the criteria. As the repository stands, the criteria win and the page does not do what they say: on a phone nobody can see who an order on All orders is for. The choice itself is defensible (the status and its reason matter more there, and the reason already says "Address incomplete"), but slice 1's phone rule was the owner's call, and this one changes it without his name on it. `CLAUDE.md`: where the spec and the task differ, ask and record.
**Suggested fix**: Ask the owner once (drop Ship to on a phone on All orders, or put the name under the order number), then write the answer into "Changed while building" together with the other small differences of this round: the description choice shows only after the search has answered, the Store cell takes two lines on All orders, a described line does not fix the client. Tick the nav follow-up.

### One unreadable address fails the whole list, and only the verify file knows, `apps/api/src/orders/orders.service.ts:254`
**Problem**: `#toItem` decrypts each row, and a row that cannot be decrypted throws, so `GET /api/v1/orders` answers `500` for everyone whose scope holds that order. This is slice 1's code, not this diff's. The builder met it in this round (a test order written with other keys), fixed the test, and left the question under "To decide, not changed" in the verify file. It is in no spec Follow-up, ADR or issue.
**Why it matters**: With All orders the list now holds every order for good: nothing can be cancelled or edited before waves 3 and 4, so one damaged row would keep the page down for an admin, finance and that client's users until someone repairs it in the database. Failing loudly is a fair choice for customer data (it never shows a wrong address), and a damaged single row is unlikely outside tests, so this is not urgent. But a decision that lives only in a verify file gets lost.
**Suggested fix**: No code change in this PR. Put the question in the spec's Follow-up (next to "the pre deploy step tries to decrypt one stored order") and ask the owner with feature 17 or 19: keep the `500`, or show that row with no customer detail and a mark, and in either case log the order's id so the row can be found.

## Nits

- `apps/web/components/app/orders-table.tsx:104`, the reasons show under every status, also an end state: the picture `all-1280-light.webp` has "Cancelled" with "Address incomplete +2" under it, which reads as if it still waits. It follows AC-14 as written and only a test's SQL can cancel today; decide with feature 20 whether cancel clears the blockers or the cell hides them.
- `apps/web/components/app/order-form-dialog.tsx:605`, the summary is `role="alert"` and its text follows what is typed, so a screen reader hears it again each time a reason comes or goes. `role="status"` after the first showing would be calmer.
- `apps/web/components/app/order-form-dialog.tsx:223` and `:241`, two described lines with the same text get the same names ("Quantity of X", "Remove X"). The form allows this on purpose; adding the line's position would tell them apart.
- `apps/web/components/app/order-form-dialog.tsx:466`, the toasts with "View" close after Sonner's default 4 seconds. That is short for two lines of text and a button; the tab is one click away, so it only costs a moment.
- `apps/web/lib/orders.ts:415`, for an order that is not Ready and has no blocker the text would end "It waits in New: ." and it says "New" whatever the status. `importOrder` cannot answer so today.
- `apps/web/app/(app)/users/invites/invite-form.tsx:120`, `typed` follows input events only, so text the browser puts back by itself (Back, a restored tab) does not count until the next keystroke.
- `apps/api/src/orders/orders.e2e.test.ts:712`, the repeat test with the flag proves one order id, not "one `import` event and one outbox row" as AC-8 words it; `:607` checks the events of an incomplete save but not its `order.imported` audit and outbox rows. Both come from the same `importOrder` call the complete order's tests cover, so this is belt and braces.
- `apps/web/e2e/invites.spec.ts:62`, a fixed one second wait. It proves that nothing happens, where a fixed wait is the honest tool; fine as it is.

## Strengths

- The server change is as small as it can be and keeps every invariant: the flag is read after the repeat check and after the client and product checks, it is a strict boolean (a test moved `allowIncomplete` from the forged keys to "a flag that is no flag"), and the second check after `importOrder` still refuses a product that went inactive in between when the flag is off.
- "Create order" cannot save an incomplete order whatever the form does: the body carries `allowIncomplete: true` only when the form's own reading is "incomplete" and the person pressed "Save anyway", and the server refuses the rest. An unclear "Save anyway" sends the stored body again, flag and all, and a browser test compares the two requests.
- What only the server knows (a product that stopped being active) is fed back into the same reading (`inactive`), so the warning, the line's text and "Save anyway" come from one function and not from a second path.
- The picker offers the typed text only once the search has answered, so Enter right after typing, or a scan, can never describe a product that is in the catalog.
- Isolation and roles are tested for the new tab and the flag, not assumed: all six roles on `tab=all`, a client outside the scope gives an empty list, finance reads masked names on both tabs, the flag gets nobody past `403` or `404`, and nothing is written on a refusal.
- The layout is measured, not eyeballed: a test checks every cell for text that sticks out, at both widths and with very long names.
- The invite form fix is the small right one: it counts as open only while it holds text, and forgets that after a send; both directions have a browser test.

## Test coverage

Covered well. API (65 tests, run here): the refusal without the flag and the save with it for each kind of gap, an empty address with one described line, the stored lines as sent, the other gates adding their reasons, the flag lifting no rule, one key one order across a refusal and five saves at once, the three roles that may save, `tab=all` with every status and paging, and the role and isolation table for both tabs. Web unit tests (run here): the three readings, the reasons, the tabs, the toasts with their "View" target, the errors at lines. Browser tests (read, not run): the walk of AC-22, the warning following what is typed, "Save anyway" going and coming back, the unclear "Save anyway", the toast's "View", the phone layout and axe in both themes at both widths.

Not covered: focus and view for an error at a line (the first minor), and the audit and outbox rows of an incomplete save by a test of their own (a nit, same code path). The `warned` state lives in the component and is tested only in the browser, which is the project's rule for hooks and interaction.

Claims of the verify file I could not check: 198 of 198 browser tests, the full `pnpm run ci`, and the gitleaks run over `origin/main`.

## Outcome (builder, Opus 5.6, 26 Dec 2026)

"Browser test" is `apps/web/e2e/manual-order.spec.ts`, "unit test" `apps/web/lib/orders.test.ts`, "API test" `apps/api/src/orders/orders.e2e.test.ts`.

| Finding above | Outcome |
| --- | --- |
| Minor: an error at a line takes no focus | **Fixed.** Focus goes to that line's quantity, which reads the message, and the whole line comes into view. Not to its Remove button: a second Enter would take the line off. Browser tests: a described line, and a product that is no longer active |
| Minor: a phone leaves out Ship to on All orders, unrecorded | **Main session**: recorded in the spec |
| Minor: one unreadable address fails the whole list | **Fixed**, as Ayaz decided on 26 Dec 2026: the row says "Address can't be read" and the list loads. API test with one damaged row among good ones, both tabs, three roles, three kinds of damage; browser test on a row damaged in the database |
| Nit: reasons under an end state | **Fixed** (Ayaz). Only New, Ready to ship, On hold and Awaiting stock can give a reason. Unit test over every status; browser test on a cancelled order |
| Nit: the summary is read out again on every change | **Fixed.** Read out as it appears; typing changes it silently; pressing Create order again reads it again. Browser test |
| Nit: two described lines with the same names | **Fixed.** "Sample, line 2" when two lines read the same. Unit and browser test |
| Nit: toasts with "View" close after 4 seconds | **Fixed.** 10 seconds. No test of its own |
| Nit: the text for a waiting order without blockers | **Fixed.** "Order PS-000123 saved. Its status is New." and the real status name everywhere. Unit test |
| Nit: text the browser puts back in the invite form | **Fixed** with item 8 below: the form is read once when the page is ready |
| Nit: audit and outbox rows of an incomplete save | **Added** to the API tests, for one save and for five at once |
| Nit: the fixed one second wait | **Left**: it proves that nothing happens, as the review says |

### Second review (independent Opus, in place of Greptile): sound to merge, one major in CI

| Finding | Outcome |
| --- | --- |
| 1. Major: `.gitleaksignore` was removed too early | **Restored**, the same as on `main`. CI scans every remote branch, and `origin/phase-1/0016-manual-orders-1` still holds that commit. Remove it once that branch is gone |
| 2. A product already on the order reads "No product matches." and Enter describes it | **Fixed.** "Already on this order.", and no description for text that is the code, the name or a barcode of a product on the order. After a failed search no description is offered. Unit and browser tests |
| 3. "View" opens a list narrowed to another client | **Fixed.** "View" switches the sidebar to the order's client when another one is picked, and only then a Ready toast has "View" too. An empty list that is narrowed names the client. Unit and browser tests |
| 4. A role or ticks alone don't hold the invite form open | **Fixed.** They count until the invite is sent. Browser test |
| 5. The warning comes back while "Check again" runs | **Fixed.** Only "Check again" shows until there is an answer. Browser test |
| 6. A product that is active again stays refused | **Fixed.** Taking it off the order forgets it. Browser test |
| 7. A phone leaves out Ship to on All orders | **Main session**: recorded in the spec |
| 8. Text typed in the invite form before the page is ready | **Fixed.** Browser test that holds the scripts back |

### Also approved by Ayaz

On a phone the quantity follows the last word of the full product name. The name is not cut there any more, so a very long one makes a tall row. Browser test that measures the places.

## Check of the fix round, 2026-12-26 (`ff047ed`, rebased on `c0ac43d`)

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), the same reviewer, reading only
**Scope**: `git range-diff 6030656..9dc86c9 c0ac43d..ff047ed` (the first six commits are unchanged by the rebase) and the six new commits, `9466944` to `ff047ed`
**Verdict**: Approve with nits

No blocker and no major. The fixes do what the outcome tables say, with two exceptions: both rows that read "Main session: recorded in the spec" are not true at this commit, and the unreadable address path is right for one damaged row but also swallows a key ring problem quietly. Both are minors.

One correction to my own first pass: I wrote that removing `.gitleaksignore` was safe because commit `9863888` is not an ancestor of this branch. That was the wrong test. CI runs `gitleaks git /repo` on a full fetch (`.github/workflows/ci.yml:235`), which scans every ref, and `origin/phase-1/0016-manual-orders-1` still holds that commit (checked with `git branch -r --contains`). The second review was right, and putting the file back is right.

What I ran: `apps/api` `orders/orders.e2e.test.ts` on its own throwaway database (66 of 66 pass); `apps/web` `lib/orders.test.ts`, `lib/nav.test.ts`, `checks/tokens.test.ts` (362 pass); `tsc --noEmit` for `apps/web` and `apps/api` (both exit 0); `pnpm knip` (clean); ESLint with zero warnings on the seven changed source files (clean). I looked at two of the new pictures. Not run: the browser suite (232 stays a claim), the full `pnpm run ci`, gitleaks.

### Are the outcomes true

| Outcome | Checked how | True |
| --- | --- | --- |
| An error at a line takes focus, with the line in view | read `order-form-dialog.tsx:240` and `show()`; browser tests read | yes |
| One unreadable address marks its own row | read; API test run | yes, see the first minor for what it also does |
| No reason under an end state | read `lib/orders.ts` `reasonsOf`; unit test run over every status | yes |
| The summary is read out once | read (`role` set only while `aloud`, a new `key` per warning) | yes |
| Lines that read the same are told apart | unit test run | yes |
| Toasts with "View" stay 10 seconds | read | yes |
| The text for an order with no reason | unit test run | yes |
| Text the browser puts back in the invite form | read (one read of the form on the first frame) | yes |
| Audit and outbox rows of an incomplete save | API test run | yes |
| `.gitleaksignore` restored | identical to `main`; see above | yes |
| A product already on the order is not described | unit test run; browser test read | yes for the code, the name and a barcode; see the nits for a part of a name |
| "View" switches the sidebar | read; unit test run | yes; see the nits |
| A role or ticks hold the invite form open | read | yes |
| Only "Check again" shows while it asks | read (`asking`); browser test read | yes |
| A product taken off is forgotten | read | yes |
| Text typed before the page was ready | read | yes |
| A phone leaves out Ship to: "recorded in the spec" (two rows) | `git diff 6030656 ff047ed -- docs/specs` shows only spec 0017; the working tree is clean | **no, not yet** |

### Minor

#### A key ring problem now looks like damaged rows, and nobody is told, `apps/api/src/orders/orders.service.ts:275`
**Problem**: `#listedShipTo` catches every `DataProtectionError`. That class covers a damaged value, but also "unknown key id" (a key taken out of `DATA_ENCRYPTION_KEYS`) and a wrong key under the same id (`packages/db/src/protection.ts:111`, `:123`). Those two are not about a row: they hit every order written with that key. The API test proves the unknown key id case is treated as a row. So with a wrong or missing key the list answers `200` with "Address can't be read" on every row, where it answered `500` before. A `500` reaches Sentry through the error filter; `this.#log.error` does not. The log line carries the fixed text `DECRYPTION_FAILED` for all causes, and there is one line per row for every read of the list, so a full page logs up to 100 lines per request, and a single damaged row logs one line on every read for as long as it exists.
**Why it matters**: The owner's decision is about one damaged address, and for that case this is right: the row is marked, the others stay whole, nothing of the address or the key is logged, and finance's masking is unchanged (checked in the code and in the test). But a changed key is the costly failure, because every order saved after it is encrypted with the wrong key too. The `500` was the only thing in the product that noticed it; the spec says nothing else does yet. People on the page will see it, the operator will not be paged. Staging holds made up data, so this is a minor today. It should not go to real customer data like this.
**Suggested fix**: Keep the row mark. Add one report per request, not per row, through `reportToSentry` (`apps/api/src/observability/sentry.ts:72`) with the count, and write one log line with the ids. Consider failing the list as before when every row of a page with two or more rows is unreadable, since that is a key and not a row. The spec's Follow-up line "Before real customer data: a way to notice a changed but well shaped key at deploy" now carries more weight; say so there.

#### The spec does not hold this round's decisions, though two outcome rows say so, `docs/specs/0016-manual-order-ready-to-ship/index.md:389`
**Problem**: The spec is unchanged on this branch and on `main`. Its criteria now differ from the code and the tests in these places: AC-11 and the item table (the item has "nothing else", and now has `shipTo.unreadable`, which spec 0018's drawer will read too); AC-13 and AC-14 (no Ship to on a phone on All orders, no reason under an end state, the quantity after the full name on a phone); AC-16 (when the typed text may become a description); AC-18 (a Ready toast can have "View", "View" changes the sidebar's client, the text "Its status is New."). The Follow-up line for the nav phase mark is still unticked.
**Why it matters**: Four of these are the owner's decisions of today and exist only in this review file and in commit messages. Spec 0018 builds its web slices on this spec's text.
**Suggested fix**: Write them into "Changed while building" before the PR merges, with the owner's name where he decided, and tick the nav line. If `/sync` is where the main session means to do it, change the two outcome rows to say "to be recorded" until it is done.

### Nits

- `apps/web/components/app/order-form-dialog.tsx:487`, the sidebar's pick is read when the toast is made, not when "View" is pressed. In the 10 seconds between, the person can change the sidebar: then "View" either does not switch (the order is not on the list) or switches to the order's client although All clients was chosen. Read the cookie in the click. For a person with one client, and for a stored pick that is no longer in their list, `selectedClientId` gives null and nothing is switched, which is right. `setPick` writes the cookie and sends its event from module code, so it also works after the form is gone.
- `apps/web/lib/orders.ts:146`, a part of the name or code of a product on the order ("maple te" with Maple tee on it) still leaves the description as the only choice, already chosen, so Enter describes it. The unit test says this is meant, and the note now reads "Already on this order.", so it is no longer silent. Whole codes, names and barcodes are caught, which covers a scan.
- `apps/web/components/app/order-form-dialog.tsx:123`, `ready` asks `isPending`, which is false while a cached answer is being read again. The key is shared with the Products page, so for the length of one request the description can be offered on an old answer that lacks a product added since. `!found.isFetching` for the description alone would close it. After a failed search no description is offered (line 155), also on a second visit to the same text.
- `apps/api/src/orders/orders.service.ts:252`, a repeat for an order whose address is unreadable answers `500` on purpose. For a new order that is right. For a repeat the order exists, and the form's "Check again" would stay on "may not be saved" for good; answering `200` with the mark would tell the person what they asked.
- `docs/reviews/evidence/2026-12-26-manual-orders-2/unreadable-all-1280-light.webp`, the unreadable order stays under Ready to ship (PS-000020). A read should not change a status, so this is right today. Batches and labels (Phase 2) must stop at such an order; note it for feature 17 or the label saga.
- `apps/web/app/(app)/users/invites/invite-form.tsx:151` and `:197`, `chosen` is not taken back when the person unticks everything again, so the page keeps its reads in place until the invite is sent or the page is left. It matches "until the invite is sent" and loses nothing.
- `packages/shared/src/orders.ts:169`, `unreadable` is required, so a web build newer than the API would refuse every list while the two deploy apart. `latestNote` of spec 0018 has the same shape; `.default(false)` would cost nothing.

### On the points the coordinator asked about

- **Unreadable address**: no address and no key reaches the log (the error object is not logged; the test asserts the exact line). Nothing readable from a half damaged address is sent: one bad field blanks all three. Masking is applied before the mapping, as before. `unreadable` is a boolean with no customer detail, safe for all six roles. The open point is the first minor.
- **"View"**: correct for one client, for a pick outside the list and for an order outside the pick. The only gap is the pick read early (nit).
- **The picker**: no description for an exact code, name or barcode on the order, none after a failed search, none before the search answers. Two narrow ways remain, both nits.
- **Invite form, and "Check again" after "Save anyway"**: both hold. The stored body with its flag is what is sent again, and nothing of the first try shows while it asks.
- **Focus on a wrong line**: goes to that line's quantity, first in document order, with the whole line brought into view; the quantity is not marked invalid.

### Outcome of the check (builder, Opus 5.6, 26 Dec 2026)

| Finding | Outcome |
| --- | --- |
| Minor: a key problem looks like damaged rows, and nobody is told | **Fixed**, at `1ac58b6`. When no address of a page with two or more can be read, the list answers `500` again and the error reaches Sentry like every 500. Otherwise the rows are marked, with one report to Sentry (the count and the cause) and one log line per request (order ids, each with its cause: `DECRYPTION_FAILED`, `UNKNOWN_KEY_ID` or `NOT_ENCRYPTED`). No address, key or key id. API tests: one damaged among good rows, an unknown key id on one row, a wrong key and a missing key for all, a page of one. An order that has no address needs no key, so it does not count |
| Minor: the spec does not hold this round's decisions | **Main session**: recorded in the spec at `c6e97da` |
| Nit: "View" reads the sidebar's pick too early | **Fixed.** Read when it is pressed. Browser test, both ways |
| Nit: a part of a name on the order still offers a description | **Left**: another product may well be called something shorter, the note says "Already on this order.", and whole codes, names and barcodes are caught |
| Nit: a description on an old answer that is asked again | **Fixed.** None is offered until the new answer is there. Browser test |
| Nit: a repeat for an order with an unreadable address answers `500` | **Left**: the create answer fails loudly on purpose (main session). It needs a damaged row and a lost answer to the same order; decide with the feature that completes an order |
| Nit: an unreadable order stays under Ready to ship | **Left**: reading a list changes no status. Batches and labels must stop at such an order; for feature 17 or the label saga |
| Nit: `chosen` in the invite form is not taken back when all is unticked | **Left**: it counts until the invite is sent, as asked, and loses nothing |
| Nit: `unreadable` is required | **Fixed.** False when an older API does not send it. Unit test |
