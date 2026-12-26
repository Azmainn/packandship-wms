# Review, phase-1/0018-order-drawer-2 (order drawer, spec 0018 slices 2 and 3), 2026-12-26

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6, per the verify file)
**Scope**: 107 files (39 of code, tests and docs, 68 pictures), 8 commits, `phase-1/0018-order-drawer-2` at `160a1e0` vs `origin/main` at `d61d365` (`git diff d61d365 160a1e0`, merge base `d61d365`). Working tree clean. The verify file `docs/reviews/2026-12-26-order-drawer-2-verify.md` was read as claims, not as proof.
**Verdict**: Approve with nits

## Summary

The branch adds `GET /orders/:id` and `GET /orders/:id/history`, the latest note on each list row and in the `POST /orders` answer, the order drawer with its notes, note form and history, and three leftovers of spec 0016 (an unreadable address in the drawer, a `code` on `DataProtectionError`, two Sentry messages). I found no blocker and no major. The reads are in the caller's scope, the client's shapes hold no staff name or id, finance gets the masked address, and the note form holds to "never sent again by itself".

**Merge condition: this is a two key PR.** It changes `packages/db/src/protection.ts`, `protection.test.ts` and a comment in `packages/db/src/orders/notes.ts`, and `/packages/db/` is named in `.github/CODEOWNERS`. The spec says "Slices 2 and 3 touch no two key path" and the verify file says nothing, so the branch's own records are wrong on this (minor 1). It waits for Ayaz's approval and goes on Alif's list in ADR 0006 "Owed".

The other five minors: a `409` on "Check again" hands out a new key with the same words still in the field; a typed note is dropped without a word when the drawer closes; a wrong data key is not told apart from damaged rows for notes, and only half for the drawer's address; and the builder's decisions are not yet in the spec's "Changed while building".

What I ran: `packages/domain` `history.test.ts` (4 passed), `apps/web` `order-detail.test.ts`, `order-drawer.test.tsx`, `orders.test.ts` (68 passed), `apps/api` `order-detail.e2e.test.ts` on its own throwaway database (34 passed), `tsc --noEmit` for `apps/api` and `apps/web` (clean). I did not run `pnpm e2e` or the whole `pnpm run ci`: another builder is using this computer. Their results in the verify file stay claims.

What I checked for each point of the brief:

- **What a client user can learn.** Order: `hold.by` is the organization for a staff holder, the client user's own name for a client, nothing for a job; no user id anywhere in the shape. Notes: the side comes from the stored `author_kind`; hidden notes are left out by the query and again by row level security; the client shape has no `visibleToClient`. History: the filter (`from_status IS DISTINCT FROM to_status OR command = 'hold'`) is in the SQL, the sentences come from the client table, the recheck cause is not in the shape at all. Row: `latestNote` has no author and is the newest visible one. The API test reads all three answers as both client roles and finds no staff name and no staff id. What a client does read, by the spec and the owner's answers: the real hold reason, the failing checks ("Client not active", "Waiting for stock check", "Not enough stock") in the status line and in Order details, and `version` numbers with gaps (nit).
- **Finance.** `readShipTo` masks through `maskShipTo` for the drawer and the list alike; the test proves name, street, company, phone and email are not in the raw answer. Notes in full, as the owner decided.
- **Another tenant's order.** Both new routes read the order first under `withScope`; another client's, another org's and an unknown id give the same `404` for all six roles, a warehouse user included, and nothing in the query widens it (test).
- **A note written twice or lost.** One key per draft, sent with every try; the server answers a repeat with the first note. A save sent twice at once carries one key, so it is one note. The kept note is per order (`["order-note-unsure", orderId]`) and the form is remounted per order, so a key never moves to another order. The cache is one per signed in user (`UserQueryScope key={me.id}`) and sign out reloads the page, so another person who signs in the usual way gets nothing of it. Two ways are left open: minor 2 (a `409` on "Check again"), and a reload, which loses the key (the builder says so; nit).
- **A note shown to the client by mistake.** The box starts off, goes off and locks with Internal, stays off after it, and is off again for the next note; the line under it always says who will read the note; what is sent is `show && canShow(type)`; the server's default is hidden. Sound.
- **Note text or addresses in logs and Sentry.** Log lines and Sentry tags hold ids, a count and a code. `DataProtectionError.code` replaces the matching of its text, which could name a key id. The browser test searches the API's log of the whole run for the marker words.
- **The row's note at list speed.** One query for the page (`latestNotesFor`, a lateral read of one note per order on `order_notes_order_idx`), inside the list's transaction, at most 100 orders, with a plan test from slice 1. See minor 4 for what it does under key trouble.
- **Typed text lost.** Kept through a refusal, an ended session, and an unclear save with the drawer closed and opened again. Lost on a plain close: minor 3.
- **A wrong key told apart from one damaged row.** The list: yes, as before (the page fails when none of two or more addresses can be read; a separate Sentry message when a key id is gone or more than one row fails). The drawer's address and all notes: not fully, minors 4 and 5.

**The verify file's "Decided while building".**
1. An unclear note comes back with its order: sound, and the right call. It closes the hole "Esc, then the same words under a new key".
2. The line about who will see a note is always there: sound. It differs from the texts AC-21 quotes (minor 6).
3. A refused note gets a new key: sound for a first try. Wrong for a `409` on "Check again" (minor 2), and it contradicts AC-21's "one key per draft, sent with every try" (minor 6).
4. The row's note is one line at every width: sound.
5. A new `textarea.tsx`: sound.
6. `latestNote` may be missing in an answer: harmless, but AC-22 says "always present" (nit).

## Minor

### This is a two key PR and its own records say it is not, `packages/db/src/protection.ts:12`
**Problem**: The branch changes `packages/db/src/protection.ts` (the constructor of `DataProtectionError` and four throw sites), `packages/db/src/protection.test.ts` and `packages/db/src/orders/notes.ts`. `/packages/db/` is a two key path in `.github/CODEOWNERS`. `docs/specs/0018-order-drawer-notes/index.md:10` says "Slices 2 and 3 touch no two key path", and the verify file does not mention it.
**Why it matters**: Branch protection is off, so the rule holds only if the PR says what it is. Merged as an ordinary PR it breaks ADR 0006 item 8 on the file that holds the field encryption. The change itself is small and correct.
**Suggested fix**: Say so in the PR body, in the verify file and in the spec's "Changed while building"; wait for Ayaz's approval; add the PR to ADR 0006 "Owed" for Alif. Or move the three `packages/db` files to a PR of their own and let this one read the error's text a little longer.

### A `409` on "Check again" unlocks the form with a new key and the same words, `apps/web/components/app/note-form.tsx:150`
**Problem**: The form reuses the orders rule `saveUnclear` (`apps/web/lib/orders.ts:430`): after an unclear try, a `409` or `422` counts as a clear "not saved". For orders that is right, the server looks for the order before it says `409`. For notes a `409` on a repeat means the opposite: a note is stored under this key, and the server will not show it to this caller. Lines 153 to 162 then clear the kept note, make a new key, and unlock the fields with the words still in them. "Add note" writes them again. Two ways to get there with an honest body: the stored note can't be decrypted at that moment (`addOrderNote` compares `note.text`, null then, with the body), or the person changed: the first user's session ended while the form was locked, the form's own text says "sign in again in a new tab", a colleague signs in there, comes back to this tab and presses "Check again" (the stored note is the first user's, so the read by author finds none).
**Why it matters**: The same note twice, the second under another name, and with "Show to client" ticked the client reads both. Nobody can delete either. Rare, but it is exactly what the key is there to prevent, and it comes from the one place where the build left AC-21 ("one key per draft, sent with every try").
**Suggested fix**: Give notes their own rule. After an unclear try a `409` means "already stored under this request": keep the key, do not offer the words again (clear the draft, read the notes again, say that the note is saved or that the page should be reloaded). Simplest is to keep the key through every refusal, as the order form does, so a repeat can never be turned into a new note. Add a browser test: unclear, then `409` on "Check again", then no second POST with other key and the same body.

### A typed note is dropped without a word when the drawer closes, `apps/web/components/app/order-drawer.tsx:183`
**Problem**: `onClose` is held back only while a save runs. With up to 2,000 typed and unsent characters, Esc, a click on the dimmed list, the close button or Back closes the drawer and the draft is gone; nothing asks and nothing brings it back. The same happens to the words of a save that is refused after the form is gone (`note-form.tsx:153` clears the kept note, line 156 shows a toast), while an unclear one keeps them.
**Why it matters**: A note is often a customer's story typed from a call. One stray click outside the drawer loses it. The store that would keep it is already built for the unclear case.
**Suggested fix**: Keep the draft per order in the same tab memory as the unsure note (text, type and box; without a key) and start the form from it, or ask before closing while text is typed. Keep the words of a refusal that lands after leaving as well. Record whichever the owner picks.

### Under key trouble every note is reported one by one, and nothing says "keys", `apps/api/src/orders/orders.service.ts:268`
**Problem**: `readText` (`packages/db/src/orders/notes.ts:42`) swallows the `DataProtectionError`, so its new `code` never reaches `UnreadableReports.note` (`apps/api/src/orders/order-reader.ts:97`). A note under a key id that is gone and a note with one damaged byte send the same Sentry message, `order.note_unreadable`, once per note. With this slice the list reads a note for every row: one list request under a wrong or missing key writes up to 100 error lines and, the first time, up to 100 Sentry messages (10,000 before the set is cleared), and none of them names the keys. Addresses got this right in the same file (`addresses`, line 78).
**Why it matters**: The one alert that matters, "check `DATA_ENCRYPTION_KEYS`", is not sent for notes, and the ones that are sent drown the rest. Notes written meanwhile are encrypted with the wrong key and can never be rewritten.
**Suggested fix**: Let `readText` hand the code out (in `OrderNote` and in the latest note), and report unreadable notes once per request with a count and the codes, as `addresses` does: a gone key id or more than one note is the keys message, one damaged note the other. Test both.

### In the drawer a wrong key under a known id reads as one damaged row, every time it is opened, `apps/api/src/orders/order-detail.service.ts:243`
**Problem**: `#shipTo` reports one order, so `keys` in `order-reader.ts:85` is true only for `UNKNOWN_KEY_ID`. A key with the right id and the wrong bytes gives `DECRYPTION_FAILED`, the order opens with "Address can't be read", and Sentry gets `order.address_unreadable` with `count: 1` on every open, with no dedupe and no order id in the tags, so fifty orders and one order opened fifty times look the same. The list fails such a page on purpose ("every order saved meanwhile would be written with the wrong key too"); the drawer reached by a link does not, and still offers the note form. The test covers `NOT_ENCRYPTED` and `UNKNOWN_KEY_ID`, not `DECRYPTION_FAILED`.
**Why it matters**: The rule the list keeps is not kept one click further, and the message that is sent can't be read for what it means.
**Suggested fix**: Put the order id in the Sentry tags (notes already send ids) and report an order once per process, as notes do; when a second, different order fails in the same process, send `order.address_keys`. Decide whether the note form should stay away while the address of its order can't be read. Add the `DECRYPTION_FAILED` case to the test.

### The decisions of this build are not in the spec, `docs/specs/0018-order-drawer-notes/index.md:361`
**Problem**: "Changed while building" has no entry for slice 2, and it is the section that wins over the older text. Missing: the kept unsure note (tab memory, not over a reload); a new key after a refusal, against AC-21's "one key per draft" (see minor 2 before writing it down); the audience line that is always shown and its two texts, which differ from the ones AC-21 quotes ("The warehouse team will see this note."); `latestNote` optional in the schema, against AC-22's "always present"; the two key path (minor 1). For spec 0016: `DataProtectionError.code`, and the Sentry messages renamed from `orders.address_unreadable` to `order.address_unreadable` and `order.address_keys`. No runbook says what to do when `order.address_keys` arrives.
**Why it matters**: The next builder (features 20 and 17 both build on this form and this row) reads the spec, not the verify file.
**Suggested fix**: Add the slice 2 entry to both specs in the `/document` and `/sync` step, and one line to `docs/runbooks/` for the keys message.

## Nits

- `apps/web/components/app/order-drawer.tsx:176`, the `saving` flag is one for every order. After Back during a slow save, Esc and the close button do nothing on the next order until that save answers (up to 30 seconds); and the answer of one order's save lets the drawer close while another's still runs.
- `apps/web/components/app/note-form.tsx:66`, an order opened again while its first save is still on its way shows "The note may not be saved" and keeps saying so after the toast "Note added"; closing it then shows the "may not be saved" toast for a note that is saved. Harmless, "Check again" settles it.
- `apps/web/lib/order-detail-query.ts:88`, the unsure note does not outlive a reload, and nothing warns before one. A `beforeunload` while a note is unsettled would cost little.
- `apps/web/lib/order-detail-query.ts:92`, one cache entry with `gcTime: Infinity` stays for every order a note writer opens in the tab. Tiny.
- `packages/shared/src/orders.ts:206`, `.default(null)` means the server's own parse no longer notices a list item built without `latestNote`; only the shape test in `orders.e2e.test.ts` does.
- `packages/shared/src/orders.ts:337`, a client reads `version` with gaps and so learns how many events were left out. Harmless; `id` alone would do for the client.
- `apps/api/src/orders/order-detail.service.ts:106`, `order: s.orders` reads every column of the order. Name the ones the drawer needs, as the list does.
- `apps/api/src/orders/order-detail.service.ts:249`, `const field = null` and ten uses of it read oddly; a small `UNREADABLE_SHIP_TO` object would say it.
- `apps/api/src/orders/orders.service.ts:236`, an empty page still runs the latest note query with no ids.
- `apps/web/components/ui/textarea.tsx:13`, `field-sizing-content` is not in every browser yet; there the field stays three rows with a scrollbar, which is fine.
- `docs/specs/0018-order-drawer-notes/index.md:385`, the open follow-up "a limit on notes per minute, before client admins get the note form outside staging": this slice is the one that gives them the form.
- The finance drawer shows a short address with no word that it is masked. A line such as "Shown in part" would stop it from reading as incomplete.

## Strengths

- One place decides how an order reads for the person who asks (`order-reader.ts`): the audience, the names and the address. The list and the drawer can't drift apart.
- The history filter for clients is in the SQL and the cursor is the order's version, so pages are full and have no gap; the test walks it two at a time.
- `describeOrderEvent` is pure, follows the spec's table row by row, and its test walks every command for both audiences and refuses any code in a sentence.
- `DataProtectionError.code` ends the matching of error text that could name a key id.
- The note form: the kept note is written to the cache at the moment of sending, not at the failure, so Back during a save can't lose the key; a late answer settles only its own key; nothing is ever sent again by itself. The browser tests prove the same key and body on every "Check again".
- The address that can't be read shows none of its readable parts ("half an address misleads") and the rest of the order opens.
- The pictures found two real faults (a table wider than the page, a title that scrolled away) and both got a check.

## Test coverage

Covered well: every field of AC-15 for a store order and an incomplete manual one; the masked address per role and no money word in any role's answer; a hold as each side reads it; the history for staff and both client roles with paging; `404`, `401` and `400` for the two new routes over all six roles; the latest note per side, cut to one line, null without words and when unreadable, and in the `POST /orders` answer; one Sentry message per note whichever screen reads it; both codes of an unreadable address in the drawer and on the list. In the browser: the thread of AC-25, the names shown once, the form under a lost answer, a held answer, a refusal and an ended session, the kept note across close and open, Show more, a failed notes read, axe in every pictured state.

Not covered: a `409` or `422` on "Check again" (minor 2, branching in error handling); `DECRYPTION_FAILED` on the drawer's address (minor 5); many unreadable notes on one list page (minor 4); the `saving` flag across two orders; an order opened again while its first save is still on its way. Slice 3's one test of the role table and the marker word over all four routes is still owed, as the verify file says; most of both is spread over the tests above.

## Outcome (builder, 27 Dec 2026)

"Browser test" is `apps/web/e2e/order-drawer.spec.ts`, "API test" is `apps/api/src/orders/order-detail.e2e.test.ts`.

| Finding | Outcome |
| --- | --- |
| Minor 1, a two key PR | Said in the spec (header and "Changed while building") and in the verify file. The PR body and Alif's list are the main session's. |
| Minor 2, a `409` on "Check again" | Fixed. A taken key means the note is stored: the form goes, with "This note was already saved. Check the notes below before adding it again.", and the notes are read again. The key now stays through a refusal too. Browser tests `a colleague who signs in…` and `nor is a stored note that can't be read…`. It went further than `409`: a `403`, `404` or `422` to a repeat says nothing about the first try either, because the server looks at the person and the type before the key, so the note stays unclear (`a no to someone else…`). The order form has no such gap: the server looks for the order by its key before any other refusal, and whoever asks. |
| Minor 3, a typed note is dropped | Fixed: kept with its order in the page's memory, and there again with the form open. Browser tests `a typed note is kept…` and `a refusal that lands after Back…`. |
| Minor 4, key trouble for notes | Fixed: the code reaches the report, and a request gives one log line and at most one Sentry message, `order.note_unreadable` or `order.note_keys`. Notes and addresses of one request are one report. API test `many that can't be read are one line…`. |
| Minor 5, a wrong key in the drawer | Fixed, in another way than suggested: when an address of two or more fields has none that decrypts, it is the key (`order.address_keys`), from that one order and without a memory of others. One field is damage. The order id is in the Sentry tags when there is one. The drawer still opens, and so does the note form. API test, four cases, `DECRYPTION_FAILED` both ways. |
| Minor 6, the spec | Written in specs 0018 and 0016, and `docs/runbooks/staging-free.md` says what to do about the keys message. |
| Nit, one `saving` flag for all orders | Fixed: it is asked per order. Browser test `Back during a save…`. |
| Nit, "may not be saved" after it was | Fixed: the form follows its order's state, whichever screen started the save. |
| Nit, a warning before a reload | Left. The New order form has the same gap, and one answer should cover both. |
| Nit, a cache entry per opened order | Left. It is an empty entry of a few bytes. |
| Nit, `.default(null)` on `latestNote` | Left. A web app newer than its API must not fail on it; the raw answer is checked in `orders.e2e.test.ts`. |
| Nit, gaps in `version` for a client | Left, harmless as the review says; one shape for both sides. |
| Nit, every column of the order | Fixed: named. The search hashes and the source id are not read. |
| Nit, `const field = null` | Fixed: `UNREADABLE`. |
| Nit, a query for an empty page | Left. The database answers it without reading a note, and a special case is more code than it saves. |
| Nit, `field-sizing-content` | Left, fine as it is. |
| Nit, a limit on notes per minute | Open, a follow-up in the spec: before client admins get this form outside staging. |
| Nit, finance and a masked address | Left for the owner: it needs a text of his choosing, such as "Shown in part". |

## Second review (independent Opus, fresh context, 26 Dec 2026)

Verdict: sound to merge, three minors and two nits. Its report is not in the repository; the findings are repeated here.

| Finding | Outcome |
| --- | --- |
| Minor 1, a taken key on "Check again" lets the note be written twice | Fixed, minor 2 above. |
| Minor 2, "Show more" answered `404` or `403` loads for ever | Fixed, with a browser test. The opening stock page had the same pair: it did not load for ever, but lost the server's words; fixed too. The stock drawer and the lists with Previous and Next are right as they were. |
| Minor 3, one `saving` for all orders | Fixed, see above. |
| Nit, a reopened form keeps saying "may not be saved" | Fixed, see above. |
| Nit, read the order and its history again after a note | Done. |

**Ayaz's three changes** (26 Dec 2026): "Add note" opens the form; "Can't ship yet: ..." in place of "Waiting for: ...", under the status and in the history lines of the same drawer; "Show more" and "Automatic" in the stock drawer. The opening stock page still says "Load more", as it was not named.
