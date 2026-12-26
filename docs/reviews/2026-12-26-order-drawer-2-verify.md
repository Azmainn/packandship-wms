# Verify: order drawer, slices 2 and 3 (feature 19, spec 0018)

**Date**: 26 Dec 2026 · **Branch**: `phase-1/0018-order-drawer-2`, on `main` at `d61d365` · **By**: builder agent (Opus 5.6)
**Contract**: [spec 0018](../specs/0018-order-drawer-notes/index.md), slices 2 and 3 (tasks 6 to 12), the five points added when it started, and the three changes Ayaz made after the first pictures. No migration.
**Two key**: yes, it changes `packages/db/src/protection.ts` and `packages/db/src/orders/notes.ts`.
**Verdict**: PASS. With this PR every criterion of spec 0018 is built and checked. This is the state after the fix round for both reviews ([outcomes](2026-12-26-order-drawer-2.md)).

"API test" is `apps/api/src/orders/order-detail.e2e.test.ts`, "list test" is `orders.e2e.test.ts` beside it, both on the real API and PostgreSQL 16. "Browser test" is `apps/web/e2e/order-drawer.spec.ts` (34 tests, with the sign in setup), on a client the test makes itself. "Unit test" is `apps/web/lib/order-detail.test.ts` and `apps/web/components/app/order-drawer.test.tsx`. Every person, address and note is made up.

## Evidence ledger

| AC | Check | Where | Result |
| --- | --- | --- | --- |
| 1 | Labels for sources and stock states | `packages/domain/src/orders/history.test.ts` | one label each; exported to the browser |
| 10 | A note that can't be read, in the drawer and on the row | browser test `AC-10`; API test `AC-22` | "This note can't be shown right now." in its place, the others stay; on the row the heading only; one log line and at most one report per request |
| 15 | One order | API tests `AC-15` | every field of a complete store order and of an incomplete manual one; finance gets the masked address; no money field in any role's answer; a hold with its reason, time and author |
| 15 | An address that can't be read | API test; browser test `AC-10` | the order opens, "Address can't be read", no half address, the rest is there |
| 16 | History for staff | domain test; API test `AC-16, AC-17` | every line of the table in the spec; no code in any sentence, over every command, status, cause and reason; every event, newest first |
| 17 | History for a client | the same | moves and holds only, in the client's words, paged two at a time with no gap |
| 18 | Names | API and browser tests | no staff name or id in the order, its notes or its history for a client; staff read "(client)" behind a client's name |
| 19 | The drawer | browser tests `AC-19` | opens from the number and from the row on both tabs, and by a link; Esc, Back and Close close it and focus goes back; not an id and a missing order read "Not available"; the number, client, store and customer each show once, for staff and for a client; no main button; a failed read of the notes leaves the order, with Retry; Show more |
| 19 | "View" in the toast | `manual-order.spec.ts` | opens the order itself, and still switches the sidebar when another client is picked |
| 20 | An order that is not complete | browser test `AC-20`; unit test | New, "Can't ship yet:" with both reasons, the four missing parts by name, "Not in catalog" |
| 21 | The note form | browser and unit tests `AC-21` | "Add note" opens it with the focus in it, and it is gone after a saved note; types per role; "Show to client" off, and locked for Internal; who will see it, always on screen; counter from 1,800; nothing sent when empty |
| 21 | A save under trouble | browser tests `a note under trouble` | locked while it runs, also Esc; after a lost answer only "Check again", with the same key and body, one note; nothing sent by itself; a refusal under its field, the text kept; an ended session keeps what was typed, and with nothing typed the page goes to sign in |
| 21 | Closed with an unclear note | browser test `an unclear note comes back…` | a toast says so, and the order opens again with the form, the note and its key |
| 21 | Closed with typed words | browser test `a typed note is kept…` | nothing is asked; the order opens again with words, type and box; other orders don't have it; gone once emptied; not in the browser's storage |
| 21 | Never written twice | browser tests `a colleague…`, `nor is a stored note…`, `a no to someone else…` | a taken key: "This note was already saved…", no form, one note; any other refusal of a repeat leaves it unclear, with the same key and body four times |
| 21 | Two orders, and an answer that lands after Back | browser tests `Back during a save…`, `a refusal that lands after Back…` | a save holds only its own drawer; opened again the form shows the save and follows its answer; a refusal keeps the words |
| 22 | The latest note on the row | API tests `AC-22`; list test; browser test | the newest one each side may read, one line, no mark or colour; on `POST` null for a new order and the real note on a repeat; no column is cut off at 1280 or 390 px |
| 23 | Nothing leaks | API test `AC-23` over all four routes and the list; browser test, over the whole run | a marker word is in no log line, refusal, audit row or event; the API's log holds no word of a note or an address |
| 24 | Roles and isolation | API tests `AC-24` | the role table of the spec, all six roles on all four routes, in one test; another client's, another org's and an unknown order the same `404` for all six roles; nothing in a query widens it; signed out `401`; not a UUID `400` |
| 25 | The thread between an operator and a client admin | browser tests `AC-25` | as the spec tells it; axe finds nothing serious in any state below |
| Added 1 | The full address on a phone | browser test `on a phone…` | in the drawer; the row still leaves it out |
| Added 3 | Sentry messages and codes | list test; API test; `packages/db/src/protection.test.ts` | `order.address_unreadable` and `order.note_unreadable` for one damaged record; `order.address_keys` and `order.note_keys` when a key id is gone, more than one fails, or no field of an address decrypts; one spelling; `DataProtectionError.code` instead of its text |

## Pictures

In [evidence/2026-12-26-order-drawer-2](evidence/2026-12-26-order-drawer-2), each at 1280 and 390 px, light and dark (`<state>-<width>-<theme>.webp`):

| State | Staff | Client |
| --- | --- | --- |
| The row with its note | `staff-row` | `client-row` |
| The order | `staff-order` | `client-order` |
| Notes | `staff-notes` | `client-notes` |
| The form, just opened | `staff-form` | `client-form` |
| This note was already saved | `staff-note-exists` | |
| History | `staff-history` | `client-history` |
| On hold | `staff-on-hold` | `client-on-hold` |
| Not complete | `staff-incomplete` | |
| Form: shown to the client, empty, too long, no clear answer | `staff-form-shown`, `staff-form-error`, `staff-form-long`, `staff-form-unclear` | |
| Notes not loaded | `staff-notes-failed` | |
| Address and note not readable | `unreadable` | |
| Not available | `not-available` | |
| The stock drawer, "Show more" and "Automatic" | `stock-history` | |

Looking at them found two faults the tests had not: the note made the table wider than the page, and the drawer's title could scroll away. Both are fixed and have a check now.

## Commands

| Command | Result |
| --- | --- |
| `pnpm run ci` | exit 0: domain 229, shared 17, email 5, db 291, worker 48, web 651, api 584 passed and 2 skipped (`launch.test.ts`, Linux only); script tests, knip, lint and format clean |
| `pnpm e2e` (offset 30) | 284 passed |
| `node scripts/check-migrations.mjs origin/main` | ok, no migration |

Two repairs to the repository came along, in a commit of their own:

- `pnpm lint` gives ESLint 3 GB. `main` alone needs 1,975 MB, and Node allows 2 GB on a computer with 8, so it ended with "out of memory" there.
- `raises ASCII letters…` in `migrations.test.ts` may take 60 seconds in place of 20. It is the first test of its file and waits for every other database file to start: 18 to 26 seconds here. What it checks is the same.

## Decided while building

- **The form lives with its order, not with the drawer.** One state per order in the page's memory holds the words, the key and where the save stands, so an unclear note, a typed one and a refused one all come back, and two screens never disagree.
- **A repeat is settled only by the note or by its taken key.** The reviews asked for the `409`; the same person change can also bring a `403`, `404` or `422`, so those leave it unclear.
- **The form has no Cancel.** Nobody asked for one, and closing the drawer keeps the words; an empty form is gone the next time.
- **The line about who will see a note is always there**, and for a client it names their colleagues too: every user of a client reads its notes.
- **"Can't ship yet" is in the history lines too**, because they stand in the same drawer.
- **The row's note is one line at every width.** On a phone that is a few words; the drawer has the rest.
- **A text field of several lines** did not exist; `components/ui/textarea.tsx` is new, in the look of the other fields.
- **`latestNote` may be missing in an answer**: a web app newer than its API reads that as none, like `shipTo.unreadable`.
