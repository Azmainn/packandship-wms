# Verify: order notes, slice 1 (feature 19, spec 0018)

**Date**: 26 Dec 2026 · **Branch**: `phase-1/0018-order-notes-1`, on `main` at `c0ac43d` · **By**: builder agent (Opus 5.6)
**Contract**: [spec 0018](../specs/0018-order-drawer-notes/index.md), slice 1: domain, migration 0013, `packages/db`, the order writer and the two notes routes. No screen: the drawer and the form are slice 2.
**Verdict**: PASS for slice 1. `pnpm e2e` 214 of 214; `pnpm run ci` green (see Commands).

"Domain test" is `packages/domain/src/orders/notes.test.ts` (18 tests). "Notes test" is `packages/db/src/orders/notes.test.ts` (53 tests on PostgreSQL 16, written and read as `pns_app` in the scopes real users get). "Orders test" is `packages/db/src/orders/orders.test.ts` (spec 0013's 72 tests). "API test" is `apps/api/src/orders/order-detail.e2e.test.ts` (22 tests on the real API). "Live" is a script against the kept browser stack (`E2E_KEEP=1`, offset 30): real sessions, HTTP, then SQL.

This is the state after the fix round for both reviews and the check of it ([review and outcomes](2026-12-26-order-notes-1.md)).

## Evidence ledger

| AC | Check | Where | Result |
| --- | --- | --- | --- |
| 1 | One list of types, a label for each, what each role may pick | domain test | the six types and labels; four staff roles get three types, the two client roles two; exported to the browser (`browser.test.ts`). `ORDER_SOURCE_LABELS` and `STOCK_STATE_LABELS` are task 9, slice 2 |
| 2 | The table | notes test `AC-2`; `schema.test.ts`, `rls.test.ts` | every check, key and foreign key refuses by its own name (20 cases); `UPDATE`, `DELETE`, `TRUNCATE` give `42501`; the relay holds nothing; forged author, side, client and org `42501` |
| 2 | Existing rows | `migrations.test.ts` | a database stopped at 0012 with a hold and a cancel: every order and event is the same after 0013, with no note |
| 2 | Fresh database, and an upgrade from `main` | live SQL | the same schema (`pg_dump -s`, no difference) |
| 2 | The migration against a write in flight | `migrations.test.ts`, four tests | it waits for the write, then both go through; a stuck session makes it give up after 10 seconds with nothing applied, and the next run goes through; later migrations of the batch keep no limit. Without the lock, and with the next weaker lock, one of the cases ends in a deadlock (`40P01`) |
| 3 | The database hides a note from client users | notes test `AC-3` | a plain `SELECT *` gives a client admin and a client viewer the visible notes of their own client only; staff and warehouse all notes of their clients; a system job all; `app.viewer_is_client()` agrees with `roleKind` for all six roles, calls a user it cannot find a client. Nobody writes while `app.author_side()` does not know their side: unknown user, other org, unlisted role, a function that finds nobody. Both functions are pinned in `auth-schema.test.ts` (owner, definer, search path, `pns_app` only) |
| 4 | Encryption | notes test `AC-4` | no plain text in the row; the text moved to another note or org does not decrypt; an old note is read after a new key is made active |
| 5 | Add a note | API test and notes test `AC-5`; live | `201`; one note, one audit row, no event; the order row is identical before and after; Windows line breaks stored as plain ones; works on Processing, Shipped, Delivered and Cancelled orders, with an archived client and a paused store; thirteen broken or forged bodies `422` with the field only; a text with no visible character is refused, real text is never changed (domain test) |
| 6 | Who may write which type | API test: all six roles against all six types | as the table in the spec; the rest `422 NOTE_TYPE_NOT_ALLOWED`; a client viewer `403` with `authz.denied`; nothing written |
| 7 | Hidden by default, and the locks | domain, notes and API tests `AC-7` | staff off unless ticked; Internal with true and a client's note with false `422` at `visibleToClient`; the same three rules are checks in the table |
| 8 | Repeats | API and notes tests `AC-8`; live | 5 times in a row and 5 at once: one `201`, four `200` with the same body, one note, one audit row; other words, type, visibility or person, and a key of a note the caller cannot see, `409`; missing or malformed header `422` at `idempotency-key` |
| 9 | Read the notes | API and notes tests `AC-9`; live | newest first, paged with no gap, also for notes of one moment; the client's shape has no `visibleToClient`; the hold reason on its note |
| 10 | A note that can't be decrypted | API test `AC-10` | `200` with `text` null and `unreadable` true, the other note is read; one error line per read and one report per process, each with the two ids only. The drawer's text is slice 2 |
| 11 | Every hold and cancel writes its note | notes test `AC-11`; orders test | each of the seven reasons, hold over hold, release with and without words, cancel: one linked note with the right type and author and exactly the event's time |
| 11 | A repeated command | notes test, three tests | the same words pass (after trimming); other words, none, words where there were none, or another visibility `ORDER_REQUEST_KEY_CONFLICT` and nothing written; no visibility sent passes; a damaged note counts as different |
| 12 | What a command's note may be | notes test `AC-12` | 14 broken inputs refused by field, the same for an order that does not exist; a client's `visibleToClient: false` refused before the stock request is written; words without the keys a plain error |
| 13 | The guard | notes test `AC-13`; live | a hold and a cancel without a note fail at commit with `PO002`, and nothing is kept; a note that names no event, or of a type that does not fit the command (five pairs), or without words on a hold with reason `other`, does not count; the migrator is exempt |
| 14 | Spec 0013 unchanged | orders test; `orders-recheck.test.ts` | all pass with the same counts of events, audit rows and outbox rows. The races (20 holds, hold against cancel, hold over hold, a cancel sent 5 times) now also count one note per hold or cancel. The snapshot of `transition` is untouched |
| 18 | Names, for notes | API test `AC-18` | the client reads "Org note-a" for four staff members and no staff name or id; staff read the client's note as the client's. The hold and the history are slice 2 |
| 23 | Nothing leaks, for these two routes | API test `AC-23`; live | a marker word in ten requests: in no log line, error answer, `audit_log`, `outbox` or `order_events` row, nor in plain in `order_notes` |
| 24 | Roles and isolation, for these two routes | API test `AC-24` | another client's, another org's and an unknown order the same `404` for every role; signed out `401`; an admin without two factor `403` |
| 26 | Ready for features 20, 23 and 24 | notes test `AC-26` | under a system scope both kinds of note have author kind `system` and no user; both client roles read the cancellation request; the three command types are refused whoever calls |

AC-15 to AC-17, AC-19 to AC-22 and AC-25 are slices 2 and 3. `latestNotesFor` (AC-22) is built and tested here, because all of `packages/db` is in this slice.

## Each rule taken out

46 rules were taken out one at a time after the check of the fix round (policies, function, guard, migration lock, encryption context, comparisons of a repeat, input rules, the route's role rule, name shaping, audit row and client shape), and the test that covers them run again. Every one made a test fail: [output](evidence/2026-12-26-order-notes-1/rules-taken-out.txt).

## Live

[Output](evidence/2026-12-26-order-notes-1/live.txt), after the check of the fix round. On the kept browser stack, with the sessions of the operator, the client admin and the admin:

- The operator's Internal note `201`, the same key again `200`, the same key with other words `409`. The client admin read "Pack and Ship" as the author of the shared note and saw nothing of the Internal one.
- The order's version, status and `updated_at` were the same before and after. Three audit rows with type and visibility only. The marker word was in no row of `audit_log`, `outbox`, `order_events` or `order_notes`, and not in the API's log file.
- As `pns_app`: a hold without its note failed at commit with `PO002` and the order stayed New; with its note it committed. `UPDATE` and `DELETE` on `order_notes` gave `permission denied`.

## Commands

| Command | Result |
| --- | --- |
| `pnpm run ci` | exit 0: domain 225, shared 17, email 5, db 290, worker 39, web 594, api 504 passed and 2 skipped (`launch.test.ts`, Linux only); script tests, knip, lint and format clean |
| `pnpm e2e` (offset 30) | 214 passed |
| `node scripts/check-migrations.mjs origin/main` | ok |
| `pnpm --filter @pns/db run db:check` | no schema change left to generate, so the snapshot stayed as it was |
| Fresh database against an upgrade from `main` | [the same schema](evidence/2026-12-26-order-notes-1/fresh-against-upgrade.txt) |

Runs that were not green:

- **First round, three `ci` runs.** One stopped at knip, on two exported types nothing used (fixed). Two stopped on a timeout in a database test this branch does not change, a different one each time, while the Mac was busy.
- **Fix round, three `ci` runs and one `e2e` run.** The Mac's lid was closed and it slept 15 of every 16 minutes (power log), so in each run a few tests, different ones every time, took about 900 seconds and timed out. The runs in the table are the next ones, on the same code, with sleep held off.

## Evidence that was not saved

- The first round's output: its live walk, its 31 removed rules and its schema comparison. The fix round's own files were replaced by those of the round after it, which are the ones linked here.
- The logs of `ci` and `e2e`, and the failing runs of the new tests before their fixes. CI on the PR is the proof of the first two.
- The two schema dumps themselves; only the result of comparing them is kept.

## Decided while building

- **A repeat of a client user against a note hidden from them is a conflict.** The database hides that note, so the writer cannot compare it; answering "repeated" would claim a match nobody checked. The spec says this for notes by hand (AC-8) and is silent for commands.
- **Blank words are no words.** A cancel with only spaces, or only characters that show nothing, is refused, and a hold with only those has no text.
- **Half of a character pair is stored as the replacement character**, because encryption would turn it into that and an honest repeat would then look different.
- **`addOrderNote` also returns `clientId`** (for the audit row), and `latestNotesFor` also `id` and `unreadable` (AC-10 needs both to log). It writes the `order.note_added` row itself, where the spec's write steps put that in the route, so no later caller can forget it (fix round).
- **One test list outside the spec's paths**: `packages/db/src/auth-schema.test.ts` lists the name of every `SECURITY DEFINER` function, and pins the owner, search path and grants of four of them. `app.author_side` and `app.viewer_is_client` are in both.
- **Migration 0013 locks `orders` in `EXCLUSIVE` mode**, one step stronger than the review asked for, because the weaker one still deadlocks with a writer that has locked its order and read its history.
- **An unknown author side is a plain error, a `500`**, because it is a mistake of ours (a role nobody listed) and not of the caller.
