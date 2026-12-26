# 0018. Order detail drawer and order notes: rationale

The decision record for [index.md](index.md). `/develop` does not need this file.

## Context

Staff track each client's orders in a Google Sheet today. Cancellations, holds and customer problems live in comment cells and row colours, anyone can change them, and nobody can say who wrote what or when. The owner decided on 15 Dec 2026 that notes move onto the order: typed, never edited or deleted, shown to the client only when the writer chooses (ADR 0001 item 6). Rule 4 of `CLAUDE.md` adds that every hold and every cancel writes a note with its reason.

Spec 0013 built the order's status and its history table and left three things open for this feature. First, what a client may see of that history: the database lets a client read the events of its own orders, and the spec says the read shape decides the rest. Second, where the note of a hold or a cancel is written: two reviews of spec 0013 found that a hold placed by the system (a cancel that arrives from a store, feature 24) passes through no screen and no route, so a line in each caller would be forgotten by one of them. Third, the order has no detail view at all yet: the Orders page is still a placeholder, and spec 0016 (written at the same time) gives it a thin list.

Four forces shape the design. Notes are free text, so a customer's name, phone number or address will end up in them; rules 8 and 12 of `CLAUDE.md` ask that such details are encrypted at rest, never logged and masked for roles without a need. Notes can never be changed, so every mistake is permanent: a note shared with the client by accident, a note saved twice by a double click. Client users already sign in to the same app and already hold `orders.read`, and a client admin holds `orders.notes` (spec 0005), so what they see has to be right from the first day, not when the portal arrives in Phase 4. And three builders work at once in this wave, with one migration allowed at a time (ADR 0006 item 9), so the feature has to say which files of other specs it touches.

No formal standard (GDPR, SOC 2 and the like) is named for this project. The rules of `CLAUDE.md` are the bar.

Workspace: the whole monorepo is one product. The feature lives in `packages/domain`, `packages/shared`, `packages/db`, `apps/api` and `apps/web`.

## Options considered

### Option 1: A plain notes table, each caller writes its own note

One table with the text in a plain column. The API filters hidden notes for client roles. Features 20 and 24 each insert the note next to their hold or cancel.

**Pros**:
- The least code, and notes are searchable with plain SQL.
- No change to the order writer of spec 0013.

**Cons**:
- Customer details sit in plain text in the database and in every backup, against rule 12 and against what was done for the ship to address (spec 0002).
- One forgotten filter in one query shows a client an internal note, and it can never be taken back.
- A system hold passes no route, so its note depends on each caller remembering it. Rule 4 is then a habit, not a rule.

### Option 2: An append only table with encrypted text, hidden notes kept back by the database, the command's note written by the order writer (chosen)

`order_notes` holds ciphertext bound to its own row. Row level security hides notes that are not visible from client users. `applyOrderCommand` writes the note of every hold and cancel in its own transaction, and a deferred trigger refuses a commit where it is missing.

**Pros**:
- Rule 4 holds for every caller, also the ones not written yet, and the database proves it.
- A client cannot read a hidden note even through a query that forgets the filter.
- The text is protected the same way as the address, with code that already exists.

**Cons**:
- No search inside note text.
- The order writer gains a parameter and an insert, and this feature edits tests of spec 0013.
- One more function and one more trigger to understand.

### Option 3: Notes as rows of `order_events`

A note becomes one more command in the history table, with a text column. One timeline, one table.

**Pros**:
- One read gives notes and history in their true order.
- No link between two tables to keep.

**Cons**:
- `order_events` holds ids and codes only and is readable by every client user of the order (spec 0013); free text and a visibility flag would change what that table is.
- Every note would raise `order_version`, so a note would make a release or a later claim fail with a version conflict.
- The status guard of spec 0013 (`PO001`) and the gap free version rule would need exceptions for rows that change no status.

## Rationale

Option 2 answers each force named in Context with a mechanism, not with a habit. The permanence of a note is why the default is private and why the database, not only the API, hides private notes from clients: a leak cannot be repaired, so it has to be hard to cause (basis: defence in depth; spec 0003 already makes row level security the last line for every tenant table). The customer details in notes are why the text is encrypted with the same keys and the same binding as the ship to address (basis: `CLAUDE.md` rule 12; spec 0002, encrypted columns bound to their row). The system hold that passes no route is why the note is written by `applyOrderCommand` itself: it is the one function every hold and cancel already goes through, so it is the one place that cannot be skipped (basis: spec 0013, one writer; the reviews of its slices 2 and 3). The trigger `PO002` follows the pattern the owner approved for `PO001`: a rule that must never be broken is checked where it cannot be bypassed (basis: spec 0013 AC-12).

Option 1 is what most products start with, and it would ship a week sooner. It loses on the two forces that cannot be fixed later: text already stored in plain form is in every backup, and a note already shown cannot be hidden. Option 3 is attractive for the screen but breaks three rules of spec 0013 at once, and the screen does not need it: two short lists read well in a drawer.

The cost accepted on purpose is search. Encrypted text cannot be searched, and a word index like the one for customer names would leak which notes share words. The sheet's "find in comments" goes away; a filter by note type stays possible.

## Decision log

### Owner answers (Ayaz, 25 Dec 2026), all the recommended picks

| Question | Answer |
|---|---|
| What does a client see of an order's history? | Status changes only, in plain words |
| May a client see why its order is on hold? | Yes, the same reason staff see |
| Does a client see staff names on notes and history? | No. A staff entry reads as the organization's name, taken from the organization, not written into the code |
| Is "Show to client" on or off to start with? | Off. Staff tick it to share |
| May finance read note text? | Yes, in full |
| Data model | Confirmed as drafted, with client admins able to add notes |
| After the wave 2 plan check: must a cancel carry a written reason? | Yes. The writer refuses a cancel with no text, as it does a hold with "Other" |
| After the wave 2 plan check: the two additions to "status changes only" in a client's history | Both accepted: a cancellation request that replaced another hold is shown, and "back to New" names the failing checks |

### Calls made by the spec writer in the questions round (none overruled)

1. The drawer in Phase 1 shows the status with what the order waits for, items, ship to, order details, notes and history. Later phases add reservations per line (18), hold, release and cancel buttons (20), edits (21), the store's own note (23), sync state (24), packages, rates, label, tracking and price (Phase 2), dispatch stage and returns (Phase 3).
2. Notes and History are two sections, notes first. Runner up: one merged timeline. The owner's private prototype could not be opened; if its drawer shows one timeline, this changes.
3. No main button in the drawer in Phase 1; "Add note" is a secondary button. Runner up: "Add note" as the main button until Phase 2.
4. Staff history shows every event as one sentence written once in the domain. Runner up: raw codes.
5. Staff pick Internal, Customer issue and OK to dispatch by hand. Hold reason, Cancellation request and Cancellation are written only with their command, so such a note always matches a real hold or cancel. Runner up: any type typed freely, which would let a "cancellation request" exist that never stopped the order (against ADR 0006 item 2 and spec 0013 AC-6).
6. A sixth type, `cancellation`. Rule 4 makes a cancel write a note and none of the five fits. Runner up: file it under Cancellation request.
7. A client admin can add notes now (Customer issue or OK to dispatch, always visible): the permission exists since spec 0005 and the drawer is the same component. Runner up: with feature 54.
8. OK to dispatch is a plain note and releases nothing. Runner up: make it release, which is feature 20's command.
9. Internal is always staff only. Runner up: the switch works on every type.
10. Visibility never changes after saving. Runner up: a one way "hide from client" switch with its own record.
11. Text is encrypted, 1 to 2,000 characters, plain text only. Runner up: a plain column.
12. The audit row carries the type and the visible flag only; no outbox event until something consumes it. Runner up: emit `order.note_added` with no route.
13. No search inside notes. Runner up: a word index like the one for names.
14. Retention follows the rule the owner still has to set for customer details on orders (spec 0002). Runner up: a separate rule now.
15. Hidden notes are kept from client roles by row level security and again by the read function. Runner up: the service filter alone.
16. Append only by grants, the author from the transaction. Runner up: a trigger that refuses updates.
17. The shared home of the command's note is `applyOrderCommand`. Runner up: wrapper functions each caller must remember.
18. The guard `PO002`. Runner up: tests only.
19. A hand written note takes a request key. Runner up: none.
20. The latest note on the row is the newest note the viewer may read, found by a query, with no new column on `orders`. Runner up: pointer columns.
21. No colour on a row with a hold or cancellation note. Runner up: the yellow edge of issue 40, which the owner's "no colour for decoration" of 23 Dec 2026 rules out (spec 0011).
22. Notes can be added in any status and never change the order's version. Runner up: open orders only.

### Calls made while writing (new at the time; calls 9 and 12 were settled by the plan check and the owner, see below)

1. History is ordered and paged by `order_version`, not by time. The version is the exact order of an order's events; two events can share a clock reading. `AGENTS.md` asks for the time and id cursor on lists across records, where no such number exists.
2. The header `idempotency-key` is required on the note route and must be a UUID, as on spec 0016's create route, because a copy of a note can never be removed.
3. A type the caller may not pick answers `422 NOTE_TYPE_NOT_ALLOWED`, not `403`: the caller may write notes, only not this type, and a `403` would write an `authz.denied` audit row for a form mistake.
4. A command's note writes no `order.note_added` audit row; the command's own audit row is the record. This keeps the audit row counts of spec 0013's tests true.
5. A release writes a note only when it carries text; the type is `ok_to_dispatch`.
6. A note written with no text is allowed only with a command, and a hold with reason `other` always needs text (ADR 0006 item 3). Spec 0013's Follow-up gave that rule to feature 20; it moves here because the writer now owns the note, and a system hold must obey it too.
7. `createTestOrder` holds with `customer_request` by default, since `other` now needs text.
8. An event's actor is called staff or client by the user's role today; notes store their side. Storing the side on events would need a column on `order_events` and a backfill for a case that cannot occur until roles can be changed (feature 12).
9. For clients, "back to New" names the failing checks with the same labels staff see, which follows the owner's "same names for everyone" and the visible hold reason. Accepted by the owner on 25 Dec 2026.
10. The latest note's text is cut to 140 characters on the server, so a list never carries full notes.
11. A note that cannot be decrypted does not fail the page.
12. The label maps for address problems, order sources and stock states go in the domain. Replaced by the plan check: spec 0016 owns the address map, this spec the other two.
13. An order the caller cannot see answers `404 { code: "NOT_FOUND", message: "Order not found" }`. Spec 0013 suggested the code `ORDER_NOT_FOUND`, but every route built since (specs 0009, 0014, 0015, 0016) answers `NOT_FOUND` with a message, and one convention is worth more than the suggestion. Feature 20 should do the same.
14. The function in the select policy is wrapped in a `SELECT`, so it runs once per statement.
15. A system note written through `addOrderNote` is not visible to the client unless the caller says so.
16. The reading of "a name is shown once in a drawer": it applies to the fixed parts (order number, client, store, customer). Notes and history are records, and each line keeps its own author.
17. The note form follows the form rules of 25 Dec 2026 as spec 0016 AC-19 states them (locked while unclear, one "Check again" with the same key), and uses spec 0016's words where both show the same thing ("Not in catalog", "No address").
18. The "View" action of spec 0016's save toast opens the new order's drawer; spec 0016 leaves that open to this spec.

### Changes after the wave 2 plan check (25 Dec 2026)

The moderator's plan is `docs/reviews/2026-12-25-wave-2-plan.md`, with the owner's answers at its end. Every point that names this spec was applied; none was found wrong.

1. **A repeated request key with another note is a conflict** (must fix 1). The first version accepted that the second text was dropped without a word. That was wrong: the caller would believe a permanent record holds words it does not hold, and a repeat asking for "hidden" after a first "shown" would be told all is well. The hand written route already answered `409` for the same case, and PR 121 exists because a key must not swallow a different request on this very function. The text is compared after trimming, the visibility only when the repeat sent it, and a stored note that cannot be decrypted counts as different (AC-11).
2. **A cancel needs a written reason** (owner's answer 1). Rule 4 of `CLAUDE.md` asks for a note "with the reason". A hold has a reason code; a cancel had none, and its note could be empty. The writer now refuses a cancel with no text, and a check on the table holds it too (AC-12, the data model). This extends call 6 above. A list of cancel reasons stays with feature 20.
3. **Label maps have one owner each** (must fix 3). "Whichever is built first" was the pattern the wave 1 plan removed. Spec 0016 owns `ADDRESS_PROBLEM_LABELS`, because its form needs it first; this spec owns the source and stock state maps (AC-1).
4. **`latestNote` is always present, also in the answer of `POST /api/v1/orders`**, which uses the same shape; and this spec now names the three criteria of spec 0016 it changes (AC-11, AC-13, AC-18) and the tests it edits (must fix 4; AC-19, AC-22).
5. **The drawer shell and the note form move from slice 1 to slice 2** (must fix 5). They edit a page file that spec 0016's builder is still working in, and they copy form rules that spec 0016 builds in its last slice. Slice 1 has no web file and is checked with curl.
6. **Rulings 1 to 3.** The "View" target is `?tab=all&order=<id>`, edited in the one function spec 0016 keeps for it. Migration slots are 0011 (spec 0015), 0012 (spec 0017) and 0013 (this spec), with a swap rule. The actor rule in the writer sits before the first write, which can be the `order.stock_needed` event.
7. **Small points.** The browser test makes its own client and never touches the shared fixtures. "No order row is locked" became exact: the note's foreign key takes a share lock. "No name shows twice" got its test in the browser test. The history's version cursor stays in its own service, because `decodeCursor` accepts timestamps only.

One thing the plan's file table does not name and this spec needs: two export lines in `packages/domain/src/orders/index.ts`. It is listed under the shared paths.

## Evidence: what exists and what is missing

Read on `main` at `2ebb135`, with the order writer as of `4286ae4` on `origin/main` (the checkout was three commits behind; the only change to the writer is that a request key now also matches on the recheck cause). Read again for the update on `main` at `4fb2629`: the callers of `hold` and `cancel` are the same, plus a shared `cancel` command and an `apply` helper in `orders.test.ts`.

| Thing | State |
|---|---|
| `order_notes` | Does not exist. Spec 0002 left it to features 15, 19 and 20 |
| `order_events` | Exists (migration 0009), append only, readable by client scopes, ids and codes only |
| `applyOrderCommand` | Writes the reason on the order, the event and the audit row, and no note. Nothing in the app calls `hold` or `cancel` yet; only tests do: 8 places in `packages/db/src/orders/orders.test.ts`, 3 in `apps/worker/src/orders-recheck.test.ts` (all with reason `other`), and `createTestOrder` (reason `other`) |
| Permissions | `orders.read` for all six roles; `orders.notes` for admin, finance, supervisor, operator and client admin (spec 0005). No change needed |
| Encryption | `DataProtection.encryptField` and `decryptField` with a context string (spec 0002); used for ship to only. No provider in the API yet; spec 0016 adds it |
| Masking | `maskShipTo` and `visibilityFor` (spec 0005); finance is masked |
| Row level security | Knows the org, the visible clients and the user, not the role. `app.user_in_scope` shows the pattern for a function that reads `users` as the owner |
| `users` | Readable org wide by `pns_app`, so staff names must be kept from clients in the read shape |
| Labels | Status, hold reason and blocker labels exist in the domain. None for address problems, sources, stock states or note types |
| Drawer | `DetailDrawer` and `useDrawerParam` exist (spec 0008), used by the client drawer |
| Orders page | A placeholder on `main`; spec 0016 (written the same day) gives it two tabs, a table and the form, and names the points where this spec plugs in |
| Idempotency | The browser's `api()` can send the header `idempotency-key`; spec 0016's create route is the first to read it |
| "A name is shown once in a drawer" | Given with the task as settled; not written in `design.md` or any spec |

Sources that differ, and how this spec reads them:

| Sources | Reading |
|---|---|
| The blueprint has no typed notes; `ARCHITECTURE.md` section 8 has them | Not a conflict: ADR 0001 item 6 records the owner's decision |
| The blueprint's slide 13 lists reservations, packages and labels in the order detail, and notes under search | Later phases for the first; no search inside notes for the second |
| Scope row 19: "staff can add each note type" | Each type staff may pick; the other three come with a hold or a cancel |
| Issue 12 and `ARCHITECTURE.md` section 8: client users add notes. Scope row 54 (Phase 4): the same | Built here; 54 keeps the cancellation request and polish |
| Issue 40: a yellow edge on rows with a hold or cancellation note | Dropped: the owner turned decorative colour down on 23 Dec 2026 |
| `ARCHITECTURE.md` section 7: five note types | Six, with `cancellation`, because rule 4 makes a cancel write a note |
| `ARCHITECTURE.md` section 13: `POST /orders/{id}/notes` emits `order.note_added` | The route is built; the event waits for a consumer |
| Spec 0013 Follow-up: the note row and "Other needs a note" belong to feature 20 | Both move into the writer here; feature 20 passes the note with the command |

## References

**Project sources** (verifiable, in this repo):
- `CLAUDE.md`: rule 3 (status only through the writer), rule 4 (holds and cancels write a note), rule 8 (visibility, mask customer details), rule 9 (tenant isolation), rule 10 (validate, authorize on the server), rule 12 (encrypt customer details, never log them), the UI conventions (one main action per screen, essentials first)
- `ARCHITECTURE.md` sections 7 (Orders), 8 (order notes, hold and release), 13 (API conventions) and 15 (look)
- `docs/blueprint.md` slides 09 and 13
- ADR 0001 item 6 (order notes) and item 9 (look); ADR 0006 items 2 and 3 (cancellation requests, hold reasons), item 8 (two key), item 9 (one migration at a time) and its "Owed" line on the data keys
- Spec 0002 (encrypted columns bound to their row, no deletes, the open retention item), spec 0003 (row level security, grants), spec 0005 (the permission table, `maskShipTo`, 404 for out of scope), spec 0006 (`recordAudit`, no personal data in the audit log or events), spec 0008 (the detail drawer, states), spec 0011 (no colour for decoration), spec 0013 (the writer, `order_events`, `PO001`, its Follow-up lines for features 19, 20 and 24, AC-22 on what a client sees)
- `docs/reviews/2026-12-25-order-lifecycle-slice-2.md`, "Notes for later features" (the shared home of the note row)
- `docs/reviews/2026-12-25-wave-2-plan.md` (the contract with spec 0016, the migration slots, the repeat rule, the owner's two later answers)
- GitHub issue 12, and the closed issues 17 and 40 it was merged from
- `AGENTS.md`: endpoints (thin controller, one service, shapes in `packages/shared`), lists written once, a new table brings its policies and grants in the same migration, logs and redaction, the web conventions
- Installed skill `supabase-postgres-best-practices`, `references/security-rls-performance.md` (wrap a function in a `SELECT` inside a policy)

**Practices & standards**:
- Defence in depth for a boundary that cannot be repaired after a leak
- Idempotency keys for writes that cannot be undone
- Append only records for anything that serves as evidence
- Encryption at rest with associated data, so a ciphertext is bound to its row
- Least privilege by database grants, not by convention
