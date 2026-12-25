# Review, phase-1/0013-order-lifecycle-2, 2026-12-25

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6, per the commit trailer and the verify file)
**Scope**: 9 files, 2 commits (`00c764d`, `8527607`), `phase-1/0013-order-lifecycle-2` against `0181758` (slice 1); spec 0013 slice 2 only (build plan tasks 8 to 10)
**Verdict**: Approve with nits

## Summary

Slice 2 adds `hold` (with the one legal hold over a hold), `release` and `cancel` to `transition`, the actor rule and the order of refusals, the full status table with its declared rows, and in `applyOrderCommand` the hold fields, `expectedVersion`, `requestKey`, three audit actions and the `order.cancelled` event. It matches the spec closely and the tests are strong. I found no blocker and no major. Three minors: a release sent without the version the user saw clears a cancellation request that user never saw (the spec allows it, and nothing yet tells feature 20 to send the version); the times on the history can run against the versions; and two behaviours have no test.

No migration, no schema change, no route, no change to the permission table (`git diff 0181758 -- packages/db/migrations packages/db/src/schema packages/domain/src/policy apps` is empty). The change touches `packages/db`, a two key path in `AGENTS.md`.

## What I checked

Ran, in this worktree (dependencies installed offline with scripts off; `git status` stays clean):

- `packages/domain`: 121 passed, `tsc --noEmit` clean. `packages/shared`: 14 passed. `packages/db`: 146 passed on real Postgres 16 as `pns_app`, not skipped (`orders.test.ts` alone: 51), `tsc --noEmit` clean. The counts equal the verify file's.
- A probe of my own against the built `@pns/db`, on a throwaway database made by `createTestDatabase` and dropped at the end (`packandship` was not written to):
  - **Many commands at once**: 40 rounds, each firing 18 to 21 commands at one Ready order at the same moment: holds with and without keys, cancellation requests from the system, releases, a system release and a system cancel, rechecks, the same cancel three times with one key, and keys reused for another command. After every round: versions 1 to n with no gap, each event starts where the one before ended, nothing after Cancelled, the order row equals what the history replays to (status, hold reason, `held_by`, `held_at`), every hold over a hold is a cancellation request over another reason, one audit row per hold, release and cancel event, one `order.cancelled` per cancel, no key on two events, exactly one first answer per key, no release or cancel by the system, and no raw database error (no deadlock, no unique violation). No problem found.
  - The release of minor 1 and the times of minor 2, both reproduced (figures below).

Read only, not run: the full `pnpm run ci`, `pnpm e2e`, knip, lint and format (the verify file reports them green).

On the points I was asked to look at hardest:

- **Row lock**: one `SELECT ... FOR UPDATE` on the order before anything else; `withScope` runs at read committed, so after a wait the row and the key lookup both see what the other command committed. The version is raised in SQL under that lock, and the unique `(order_id, order_version)` backs it.
- **Request key**: looked up under the lock, before the version, as the spec orders it. A repeat needs the same command and, for a hold, the same reason. The partial unique index backs it; the lookup can use it. A repeat writes no event, audit row or outbox row.
- **Version**: compared under the lock; the conflict carries the current version and is thrown only for an order the scope can see.
- **History and audit**: the event carries the status before and after, the stored blockers, the reason, the key, and the actor from the column defaults. Audit rows carry the reason, `toStatus` or `fromStatus`, the order and its client. A hold over a hold writes a second `order.held`.
- **Hold reason**: a recheck on a held order keeps reason, time and person; only a release or a cancel clears them; only a cancellation request replaces a reason, and nothing replaces a request. The one way a request is lost is minor 1.
- **Actor rule**: the actor is read from the transaction (`app.user_id()`), in the same statement that locks the row, never from the input (Zod strips an `actor` key and the code overwrites it). The table refuses first, then a declared row, then the actor.
- **Slice 3**: nothing here blocks it. The stock answers are already in `transition`, the writer's command list is a union to extend, and what `order.stock_needed` needs (status, blockers and `shippingOnly` before and after) is at hand in `applyOrderCommand`.

## Minor

### A release without the version clears a cancellation request the user never saw, `packages/db/src/orders/command.ts:55`
**Problem**: `expectedVersion` is optional for every command (line 55, compared at line 109). A user who read an order held for an address problem and then sends `release` with no version releases whatever hold is there by then. Reproduced: hold `address_problem` (version 3), cancellation request by the system (4), `release` with no version: the order is `READY_TO_SHIP` at version 5 with no hold reason. The same release with `expectedVersion: 3` answers `ORDER_VERSION_CONFLICT`.
**Why it matters**: The spec keeps a cancellation request safe from every later hold, but a release that arrives a moment later drops it, and the order ships. The code does what AC-11 says; the gap is that nothing binds the caller. The follow-up for feature 20 does not mention the version, and a recheck by the resume job also raises the version, which will tempt a route to leave it out.
**Suggested fix**: Decide it now, while the writer is open. Either add to the spec's follow-up for feature 20 that the release and cancel routes always send the version the user saw, or make the writer refuse a `release` that carries no `expectedVersion` (a release is always a person's). Add a test of this sequence with the version, so the conflict is pinned.

### The times in the history can run against the versions, `packages/db/src/orders/command.ts:130`
**Problem**: `held_at` is `now()`, and `order_events.occurred_at` defaults to `now()`: both are the start of the transaction, not the moment of the write. A transaction that began first and then waited for the row lock writes the higher version with the earlier time. Reproduced: version 2 (hold, address problem) at `20:48:30.643950`, version 3 (the cancellation request that replaced it) at `20:48:30.606479`, and the order's `held_at` is that earlier time.
**Why it matters**: A history sorted by time shows the request before the hold it replaced, and "held since" can be earlier than the hold it took over. The gap grows with the length of the transaction, so a bulk hold in feature 20 is where it shows. Versions are right; only the times mislead.
**Suggested fix**: Say in the JSDoc of `applyOrderCommand`, and at `/sync` in the order line of `AGENTS.md`, that the order of a history is `order_version` and never `occurred_at`, so feature 19's read shape sorts by it. `occurred_at` is a column default of migration 0009, so it stays as it is.

### Two behaviours have no test, `packages/db/src/orders/orders.test.ts:1056`
**Problem**: (a) The verify file states that a command that changes nothing stores no key, so the key stays free for a later command. No test pins it (my probe saw it hold: a recheck with a key that changed nothing, then a hold with the same key, succeeded). (b) The actor on the audit rows of a system hold is never asserted: the test at line 1020 only counts the rows.
**Why it matters**: (a) is a rule a later change to the key lookup could break without a red test, and a retried recheck depends on it. (b) is the actor rule's trace in the audit log.
**Suggested fix**: One test for a no-op recheck with a key followed by another command with that key; one assertion that the `order.held` row of the system hold has actor kind `system` and no user.

## Nits

- `packages/db/src/orders/command.ts:119`, `readOrderFacts` runs its two reads for a hold and a cancel, which use no fact. Read them only when the move runs the gates; a bulk hold pays for it per order.
- `packages/db/src/orders/command.ts:106`, on a repeat `order` is the order as it is now, not as the first call left it (the test at `orders.test.ts:1056` shows event version 2 beside order version 3). Say so in the JSDoc, because feature 20 will answer from it.
- `packages/db/src/orders/errors.ts:22`, `OrderCommandInputError` reuses the code `ORDER_INPUT_INVALID` and is not in the spec's API surface table. Add it to the spec at `/sync` (the verify file already flags it).
- `packages/domain/src/orders/transition.test.ts:265`, the snapshot never shows the `hold` on `ON_HOLD` cell, because `send` uses `customer_request`. One more line for a cancellation request would pin the by reason cell in the snapshot too; the pair test already covers the behaviour.

## Notes for later features (not findings)

- **The note row of CLAUDE.md rule 4.** The writer stores the reason on the order, the event and the audit row, and writes no `order_notes` row; that table does not exist yet and the spec gives the note to feature 20. A hold by the system (feature 24) does not pass through feature 20's routes, so the note needs one shared home in `packages/db/src/orders/`, not a line in each caller.
- **Keys of users and of the system share one space per order.** In the probe, a user command that used a key first made the system's cancellation request with that key fail with `ORDER_REQUEST_KEY_CONFLICT`. Features 20 and 24 should prefix their keys by caller.
- **A second cancellation request** on an order that already holds one is `ILLEGAL_TRANSITION`. Feature 24 must read that as "already asked", not as a failed job.
- **Several orders in one transaction**: take them in one fixed order (by id). The spec's lock rule covers the order row before other rows, not two batches that meet on the same orders in opposite order.

## Strengths

- The status table in the test is written by hand from the spec, so the code's table is not its own judge; all 110 cells, every pair of hold reasons and both actors are checked.
- The writer is short and reads in the order of the spec's write steps. The actor comes from the same statement that takes the lock.
- Hold fields are set only by a hold and cleared only when the reason is gone, so a recheck cannot touch them.
- The concurrency tests are real (`pns_app`, a pool, a client list scope) and the verify file shows each one failing when the lock, the key match or the clearing is removed.
- Bad input names field paths and never values, and is refused before any order is read.

## Test coverage

Covered: the full table and snapshot (AC-2, AC-8), hold, hold over hold, release and cancel with their events, audit rows and the one outbox event (AC-6, AC-18, AC-20), the actor rule and the order of refusals (AC-7), the version conflict, the key in a row, at once and reused for another command or reason (AC-11), 20 holds at once and hold against cancel (AC-21), another client's and another org's order (AC-22, commands), and bad input. Not covered: the two items of the third minor, and the release that follows an unseen cancellation request (first minor). Awaiting stock at the database level (hold from it, release into it) waits for slice 3, which can first reach that status.

## Resolution

By the builder (Opus 5.6), 25 Dec 2026, on `phase-1/0013-order-lifecycle-3`, because slices 2 and 3 go out as one PR.

- **Minor, a release loses a request nobody saw**: fixed. `expectedVersion` is required for `release`, in the type and in the schema (`ORDER_INPUT_INVALID`, field `expectedVersion`), and stays optional for the rest. The sequence of the finding is a test: the release for the older version is a conflict and the request stays. The main session updates AC-11 in the spec.
- **Minor, times against versions**: fixed in the code and not only in a comment. The time is read with `clock_timestamp()` after the row lock and written to both `held_at` and the event's `occurred_at`; no migration is needed. The test begins one transaction first and lets it write last, and fails with `now()`. The `import` event keeps the column default: it is always the first. Audit and outbox rows keep `now()`, because their writers are shared by every module.
- **Minor, two behaviours with no test**: both added.
- **Nit, facts read for a hold and a cancel**: left. The spec's `transition` takes the facts with every order, so skipping the two reads would need a second shape of its input to save two indexed lookups.
- **Nit, which order a repeat returns**: fixed in the JSDoc.
- **Nit, `OrderCommandInputError` in the spec's table**: for the main session.
- **Nit, the by reason cell in the snapshot**: fixed, one more line.
- **Notes for later features**: for the main session to carry into features 20 and 24.
