# Review, phase-1/0018-order-notes-1 (order notes, spec 0018 slice 1), 2026-12-26

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6, per the verify file)
**Scope**: 28 files, 7 commits, `phase-1/0018-order-notes-1` at `c9478d9` vs `origin/main` at `c0ac43d` (`git diff c0ac43d c9478d9`, merge base `c0ac43d`). Working tree clean. The verify file `docs/reviews/2026-12-26-order-notes-1-verify.md` was read as claims, not as proof.
**Verdict**: Approve with nits

## Summary

The branch builds slice 1 of spec 0018 as rulings 1 to 3 of the wave 2 plan cut it: the note types and the visibility rule in the domain, migration 0013 (`order_notes`, `app.viewer_is_client()`, the unique key on `order_events`, the `PO002` guard), the note writer inside `applyOrderCommand`, `addOrderNote`, `readOrderNotes`, `latestNotesFor`, and the two notes routes. No web file. I found no blocker and no major. The code follows the spec closely, and the points the brief asked me to look hard at hold up, both by reading and by a probe of my own.

The two minors are about what protects the rules later, not about a hole today: the definer properties of `app.viewer_is_client()` are not pinned by the test that the verify file says pins them, and the `PO002` guard asks only that some note names the event, not that it is the note of a hold or a cancel.

This is a two key PR (a migration, `packages/db`, a worker test). It waits for Ayaz's approval and goes on Alif's list in ADR 0006 "Owed".

What I checked for each point of the brief:

- **A client user seeing a hidden note, or learning that one exists.** The select policy hides it in the database, and the API filters again and uses a shape without `visibleToClient`. No count is returned; the cursor is the time and id of the last visible note; note ids are random. A hidden note touches nothing on the order (`order_version`, `updated_at`) and writes no event. The audit row is readable from an all clients scope only (migration 0005). The only signal is the one the spec accepts: a client who sends a key that a hidden note already holds on that order gets `409` where a fresh key gets `201`. Keys are random UUIDs that no route shows, so this cannot be used. For commands, a client's repeat of a staff hold answers `ORDER_REQUEST_KEY_CONFLICT` whether the client sends no words, the right words or wrong words (probe), so the answer says nothing about the hidden text.
- **Note text in logs, errors, audit rows or events.** The plain text never reaches SQL: only ciphertext is a query parameter, so a database error that names the failing row or the parameters shows ciphertext. Input errors name field paths. The audit row holds `type` and `visibleToClient`. No outbox event. A broken JSON body is answered with a fixed text by the error filter. The marker word test passes.
- **The definer function.** Catalog read on a migrated database: owned by the migrator, `SECURITY DEFINER`, `search_path=pg_catalog, pg_temp`, every name inside schema qualified, `EXECUTE` for `pns_app` only (not `pns_relay`, `pns_auth` or `PUBLIC`), `STABLE`, wrapped in a `SELECT` in both policies. See minor 1.
- **`PO002`.** Deferred constraint trigger, `AFTER INSERT`, only for `hold` and `cancel`, runs with the caller's rights and fires for `pns_app`. Existing rows are not touched (insert only; the migration test on a database stopped at 0012 with a hold and a cancel passes). The worker sends only `recheck`; its three test holds moved from `other` to `customer_request` with the assertion, nothing loosened. No seed, fixture or other test writes a hold or cancel event as `pns_app`. See minor 2.
- **Encryption and rotation.** AES-256-GCM through `encryptField`, bound to `<org>:order_notes:<note id>:body`; every failure of `decryptField` is a `DataProtectionError`, so one bad note never fails a page. A note written under the old key is read after a new key is active (test). The runbook still says "never change either value", so a rotation procedure is not written yet; that is spec 0016's open item, not this diff's.
- **Repeats and races.** `INSERT ... ON CONFLICT DO NOTHING` on `(order_id, request_key)`, then a read limited to the caller's own notes. Probe: four requests at once with one key and two different texts gave one note, one `created`, one repeat with the stored text and two `409`. The note's foreign key takes a key share lock on the order, `lockOrder` takes `FOR UPDATE`, and neither side waits while holding what the other needs, so no deadlock. A hold and a cancel always change the order, so an accepted one always has its event and its note.
- **The migration on a database with orders.** New table, one unique key on `order_events` (`id` is already unique, so no row can refuse it), one trigger. The snapshot chain is right (`0013.prevId` is `0012.id`) and `scripts/check-migrations.mjs` answers ok. The unique key is built under a full lock on `order_events`, which is fine at today's size.

**The verify file's "Decided while building".** All five are sound:
1. A client's repeat against a note hidden from them is a conflict: right, and the probe shows it gives no signal about the text.
2. Blank words are no words: consistent with the trimming in AC-11.
3. Half of a character pair is stored as the replacement character: right, otherwise an honest repeat would differ from what was stored.
4. `addOrderNote` also returns `clientId`, `latestNotesFor` also `id` and `unreadable`: additive. See the nit on where the audit row is written.
5. "`auth-schema.test.ts` pins every `SECURITY DEFINER` function": half true. The list of names is pinned; the properties are not (minor 1).

The first three change what callers see and belong in the spec's decision log at `/sync`, so features 20 and 24 read them there.

What I ran (quick and targeted, PostgreSQL 16, throwaway databases only): `packages/db/src/orders/notes.test.ts` (41 pass), `orders.test.ts` and `auth-schema.test.ts` (81 pass), the notes test of `migrations.test.ts` (1 pass), `apps/worker/src/orders-recheck.test.ts` (12 pass), `packages/domain/src/orders/notes.test.ts` (8 pass), `apps/api/src/orders/order-detail.e2e.test.ts` (22 pass), `tsc --noEmit` for `packages/db` and `apps/api` (clean), ESLint on the six changed source files (clean), `scripts/check-migrations.mjs` (ok), and a probe script kept outside the repository.

What I did not run: `pnpm run ci` as a whole, `pnpm e2e`, knip, `db:check`, the `pg_dump` comparison, the 31 removed rules and the live walk. For those the verify file is the only source, and its Live section links no saved evidence. CI on the PR is the proof.

## Minor

### The definer properties of `app.viewer_is_client()` are not pinned by a test, and the function answers "not a client" when it cannot see the user, `packages/db/src/auth-schema.test.ts:179`
**Problem**: The test that checks owner, `SECURITY DEFINER`, the pinned `search_path` and "`pns_app` only" runs for `open_invite` and `user_in_scope` (`it.each` at line 179). The branch added `app.viewer_is_client` only to the list of names at line 224. So nothing fails if a later migration recreates the function without the `search_path`, grants it to `PUBLIC` or `pns_relay`, or changes its owner. The properties are right today: I read them from the catalog of a migrated database.
**Why it matters**: This function is the whole wall between a client user and a hidden note, and it fails open. When it finds no `users` row (`0013_order_notes.sql:50`), the caller counts as staff and reads every hidden note of the clients in scope. `app.user_in_scope` fails closed in the same situation. `rls.test.ts` pins that `users` does not force row level security, and the AC-3 test would catch a wrong answer in CI, so this is a missing guard against a later change, not a hole.
**Suggested fix**: Add `"viewer_is_client"` to the `it.each` list at line 179; the expected row is the same. At `/sync`, extend the RLS line in `AGENTS.md` to name this function next to `app.user_in_scope` and to say which way it fails. Correct the last line of the verify file.

### The `PO002` guard accepts any note that names the event, `packages/db/migrations/0013_order_notes.sql:83`
**Problem**: The guard asks only `EXISTS (... WHERE n.order_event_id = NEW.id)`. The table lets an `ok_to_dispatch` note carry an event and have no text. Probe, as `pns_app`: an order update to `ON_HOLD`, its `hold` event and one `ok_to_dispatch` note with no text linked to that event committed. A `cancel` event passes the same way, which also steps around `order_notes_cancellation_has_text`, because that check looks at the type `cancellation` only.
**Why it matters**: Not reachable through today's code: `applyOrderCommand` always writes the right type. But the guard exists for the writer that goes around that function, and rule 4 of `CLAUDE.md` asks for the note "with the reason". A later writer that attaches the wrong kind of note would commit a cancel with no written reason and no test would fail.
**Suggested fix**: 0013 is not merged, so edit it in place. In the guard, ask for the type that fits the command: `hold_reason` or `cancellation_request` for a `hold`, `cancellation` for a `cancel`. Add one case to the AC-13 test: a hold event with an `ok_to_dispatch` note fails with `PO002`.

## Nits

- `packages/db/src/orders/notes.ts:118`, the `order.note_added` audit row is the caller's job. Feature 23 will call `addOrderNote` from an import and can forget it. Writing it inside `addOrderNote` when `created` is true would make that impossible; the spec's write steps put it in the route, so this is a choice to record, not a defect.
- `apps/api/src/observability/redact.ts:8`, the redaction list knows no field that holds note text (`text`, `body`). Nothing logs one today and the marker word test covers the two routes. `AGENTS.md` asks that a field holding a customer detail has a name the list knows; decide and record whether note text gets one before slice 2 passes notes around the web.
- `apps/api/src/orders/order-detail.service.ts:169`, an unreadable note is logged and reported on every read of its page. After a lost key, every open drawer repeats one line and one Sentry event per note. Sentry groups them; the log does not.
- `packages/db/migrations/0013_order_notes.sql:46`, `app.viewer_is_client()` is parallel unsafe by default, so no query on `order_notes` can run in parallel. It reads only settings and one table and could be `PARALLEL SAFE`, like `app.org_id()`.
- `packages/db/src/orders/notes.ts:318`, `latestNotesFor` reads every note of the page's orders to keep one each, and does not hold the caller to the 100 ids the spec names. Fine for now; a lateral read with `LIMIT 1` when orders carry many notes.
- `docs/specs/0018-order-drawer-notes/index.md:374`, no limit on notes per user per minute, as the spec's follow-up says. The table is append only and the app can never delete from it, so this should land before client admins get the form outside staging.
- `docs/reviews/2026-12-26-order-notes-1-verify.md:41`, the Live section and the "31 rules taken out" line have no saved evidence under `docs/reviews/evidence/`. Add the script's output or say that none was kept.

## Strengths

- A hidden note is hidden by the database, for both client roles, with a test that compares the SQL function against `roleKind` for every role in `ROLES`, so a new client role cannot be missed.
- The author and the author's side come from the transaction and are checked by the insert policy; seven forged inserts are refused with `42501`.
- Repeat handling is careful: a repeat is compared against the stored note after the same trimming, an unreadable note counts as different, and a client's repeat against something it cannot see is a conflict whatever it sends.
- The plain text never becomes a query parameter, so no database error can carry it.
- The guard is tested from both sides: the commit fails with `PO002` and keeps nothing, a note that names no event does not count, the migrator is exempt.
- Spec 0013's tests were brought in line without loosening one: the races now also count one note per hold or cancel.

## Test coverage

Covered well: every check and key of the table by name, append only grants, forged rows, the hidden note rule for all six roles and for a system scope, encryption context and key rotation, the unreadable note, the repeat in a row and at once, the conflict cases, the wait behind a command in flight, each hold reason, hold over hold, release with and without words, cancel, the repeated command with and without words, the rules of AC-12, the system author, the role table over HTTP, the same `404` for another client, another org and an unknown order, `401`, the two factor `403`, paging for both sides, names for a client reader, and the marker word.

Not covered: the definer properties of `app.viewer_is_client()` (minor 1); a hold or cancel event with a note of the wrong type (minor 2); a command on an order that was held before the migration (a release or a cancel of an old hold works by reading, and no route can have made one on staging).

## Outcome (builder, 26 Dec 2026)

"Notes test" is `packages/db/src/orders/notes.test.ts`, "API test" is `apps/api/src/orders/order-detail.e2e.test.ts`.

| Finding | Outcome |
| --- | --- |
| Minor 1, the definer function is not pinned and fails open | Fixed. `viewer_is_client` is in the `it.each` of `auth-schema.test.ts`. The function now lists the four staff and warehouse roles: a user it cannot find, one of another org, or a role added later and not listed reads as a client. A transaction with no user (jobs, the migrator) stays "not a client". Notes test `a user it cannot find counts as a client…`. The verify file's last line is corrected; the `AGENTS.md` line comes with `/sync`. |
| Minor 2, `PO002` accepts any note | Fixed. The guard asks for the type `noteTypeForCommand` gives, so a cancellation request must also be stored as one. Five wrong pairs fail with `PO002` (notes test, `AC-13`). |
| Nit, the audit row is the caller's job | Fixed: written inside `addOrderNote`, and not on a repeat. This differs from the spec's write steps, which put it in the route. |
| Nit, the redaction list | Fixed: `body`, `body_enc` and `text` are censored at any depth. No log line of ours uses those names. `note` is not on the list, because the `noop` job logs one; an object under it is still searched. |
| Nit, an unreadable note reported on every read | Fixed: Sentry hears of a note once per process; the log line stays on every read (API test `AC-10`). |
| Nit, `PARALLEL SAFE` | Added, and run in a parallel worker by a test. It speeds up nothing by itself today: PostgreSQL 16 does not run a query whose policy holds a sub select in parallel at the top. |
| Nit, `latestNotesFor` | Fixed: more than 100 ids is an error, and a lateral read with `LIMIT 1` returns one note per order. |
| Nit, no limit on notes per user | Open, as a follow-up. It must land before client admins get the form outside staging; the main session records that in the spec. |
| Nit, evidence not saved | The output of the second round is saved, see the verify file. The first round's was not. |

## Second review (independent Opus, fresh context, 26 Dec 2026)

Verdict: sound to merge, one minor and two nits. Its report is not in the repository; the findings are repeated here.

| Finding | Outcome |
| --- | --- |
| Minor, migration 0013 locks `order_events` before `orders`, and a write in flight can deadlock with it (`40P01`) | Fixed: the first statement locks `orders`. The lock is `EXCLUSIVE`, one step stronger than the `SHARE ROW EXCLUSIVE` the review asked for. With that one the migration no longer deadlocks with a writer that changed its order, but does with one that locked its order (`FOR UPDATE`) and read its history, as a repeated request key does. Both cases are in `migrations.test.ts`; the first failed with `40P01` before the lock and the second with the weaker lock. Reads of orders go on meanwhile. |
| Nit, a text of invisible characters only | Fixed for notes by hand and with a command: one visible character is needed, else the text counts as empty. The list of `address.ts` was not reused, because it names single marks; this rule uses the Unicode classes. Real text is never changed: Persian, Hindi, joined emoji and marks beside text have tests. |
| Nit, the guard does not look at the type | Fixed, minor 2 above. |

## Check of the fix round, 2026-12-26

**Verdict**: approve with nits, one minor and three nits. The full text of this check is not in a file; its findings are repeated here.

| Finding | Outcome |
| --- | --- |
| Minor, `app.viewer_is_client()` fails closed for reads, but the author's side came from the same function, so there it failed open. With a function that finds nobody, an operator's note was stored as the client's and visible to the client, for good | Fixed. The new `app.author_side()` answers `staff`, `client`, `system` for a job, or nothing when it does not know. The insert policy compares with it, so an unknown side is refused (`42501`), and the app refuses before its first write. `viewer_is_client()` reads the same function, so there is one list of roles; reads still fail closed. Both are pinned in `auth-schema.test.ts`. Notes test `an author whose side is unknown writes no note`: a user it cannot find, one of another org, a role that is not listed, and a function that finds nobody, each by hand, with a hold and by raw insert, with nothing stored. |
| Nit, a stuck session would stall every order write behind the migration | Fixed: `lock_timeout` of 10 seconds for this migration, back to the default at its end. An order write takes well under a second, and the browser waits 30 before it calls a save unanswered. Tests in `migrations.test.ts`: it gives up with `55P03`, applies nothing and goes through the next time; a later migration of the same batch sees no limit. The message is in `docs/runbooks/deploy.md`. |
| Nit, "orders first" holds only for a batch without earlier order locks | Fixed in the comment. |
| Nit, a hold with reason `other` and no words passed the guard | Fixed: `PO002`, with a test in the AC-13 block. |

## Last look, 2026-12-26 (`999c4fd..615a570`)

**Checked by**: Fable 5.2 (`claude-fable-5-2`), the same reviewer, reading only. **Verdict**: Approve. The write side minor and the three nits are closed: an unknown author is refused on every write path, a job still writes as `system`, a user can't, both functions answer the same in a parallel worker, and the lock timeout covers only this migration. One nit, fixed: the runbook line now names the later statements of 0013 too.
