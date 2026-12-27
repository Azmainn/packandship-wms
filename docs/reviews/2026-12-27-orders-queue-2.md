# Review, phase-1/0020-queue-database, 2026-12-27

**Reviewed by**: claude-fable-5-2, fresh context (author on Opus 5.6, per the commit's co-author line)
**Scope**: 18 files, commits `53b1a49` and `ab58039` against `origin/main` (merge base `b3a906d`); spec 0020 slice 2: AC-11 (`customerSearchKeys` only), AC-14, AC-16, the index part of AC-21
**Verdict**: Approve with nits

## Summary

The branch adds `saved_views` with its policy, the five queue indexes, the company's words in the name keys, `customerSearchKeys`, and a definer function for the search by name. I found no blocker and no major. Both points that go beyond the approved spec are sound (see "The two judgement calls"). Four minors are left: one lock case the migration's header rules out but that returns when 0013 and 0014 run in one batch, one usage rule for the function that is written nowhere, the approval of the spec change, and a test title that claims more than the test proves.

## The two judgement calls

- **`app.orders_by_name_words` (SECURITY DEFINER): accept.** The reason given is correct: with a policy on the table the planner uses a query's condition as an index condition only when its operator is leakproof, and array `@>` is not, so the GIN index of spec 0002 is dead for `pns_app`. The function is narrow: fixed SQL, no dynamic text, `search_path = pg_catalog, pg_temp`, every name schema qualified, ids only, nothing for a null or empty list or with no scope, execute revoked from PUBLIC and given to `pns_app` alone. Its rule is word for word the `USING` of `orders_app`, which is the only policy on `orders` (`0001_row_level_security.sql:113`). It gives `pns_app` no row a plain `@>` would not give. The remaining risk is drift between the two copies of the rule; see the second minor.
- **`ACCESS EXCLUSIVE` in place of `EXCLUSIVE`: accept.** `DROP INDEX` takes that lock on `orders` anyway, and raising `EXCLUSIVE` to it deadlocks with a session that read an order and then locks it; `migrations.test.ts:458` proves the as built form goes through. The price: every read of `orders` waits while the migration waits for its lock (up to 10 seconds) and while the indexes build. Fine at today's size. Later tables of the file add no cycle: `order_lines` writers lock their order first, and the only writers of `users` (the invite code) never touch `orders` in the same transaction.

## Minor

### The deadlock returns when 0013 and 0014 run in one batch, `packages/db/migrations/0014_orders_queue.sql:5`
**Problem**: a batch is one transaction. On a database still at 0012, migration 0013 takes `EXCLUSIVE` on `orders` first and 0014 then raises it to `ACCESS EXCLUSIVE`. That is exactly the "weaker lock first, raised later" case the header says it avoids. The header of 0013 carries this caveat ("when 0013 runs alone, or when no earlier migration of the same batch holds locks"); 0014's does not. The new test stops just before 0014, so it proves 0014 alone.
**Why it matters**: with live sessions, either one user request dies with `40P01` or the deploy fails and must run again. No data is harmed, and it concerns only a database that has not yet had 0013.
**Suggested fix**: add the caveat to the header, and say in the PR body which live databases already have 0013. One that does not gets 0013 alone first, or both with the app stopped.

### The function is safe against drift only as a filter on a read of `orders`, and no text says so, `AGENTS.md:49`, `packages/db/migrations/0014_orders_queue.sql:45`
**Problem**: the function repeats the policy's rule by hand. The parity check in `rls.test.ts:892` compares the two only for the fixtures' scopes, so a later condition on `orders_app` (or a second policy) that the fixtures do not exercise would not be caught. The spec's planned use, `id = ANY (ARRAY(SELECT app.orders_by_name_words(...)))` inside a read of `orders` as `pns_app`, keeps row level security as the last word. A caller that returned or counted the ids directly would not.
**Why it matters**: tenant isolation (rule 9) would then rest on a copied rule.
**Suggested fix**: one clause in the `AGENTS.md` line and in the migration comment: use the ids only to filter a read of `orders` under row level security, never as the answer.

### A new way around row level security entered through an "as built" edit of an approved spec, `docs/specs/0020-orders-queue/index.md:131`
**Problem**: the function and the stronger lock are recorded by amending the approved spec. Nothing in the repository shows the owner agreed, and there is no ADR. `CLAUDE.md` asks that a decision the spec is silent on be asked and recorded.
**Why it matters**: I judge both sound, but a definer function over `orders` is the kind of decision the two key review exists for, and it is easy to miss inside an 18 file diff.
**Suggested fix**: name both points at the top of the PR body for the human reviewer, and get the owner's yes before merge. An ADR is optional if the spec text stays as the record.

### "By the index" is in the test's title but not in the test, `packages/db/src/rls.test.ts:892`
**Problem**: the test proves which rows come back, not how. The function exists only for speed, and nothing in this slice shows that the GIN index is used. `EXPLAIN` of an outer query does not show the plan inside a function, so the "no sequential scan on `orders`" check of AC-21 (step 13) will not see it either; only the timing will.
**Why it matters**: a later change that makes the function slow again (for example a rule the index can't serve) stays green here.
**Suggested fix**: drop "by the index" from the title, and have the speed test of step 13 time the name search through the function at 200,000 orders, with a word many orders share as well as a rare one (the function has no limit and returns every matching id).

## Nits

- `packages/db/migrations/0014_orders_queue.sql:8`: the comment says reads wait while the indexes build; they also wait while the migration waits for its lock, up to the 10 seconds.
- `packages/db/src/rls.test.ts:833`: no case pins the foreign key itself (a user of org A saving a view under org B's scope with `org_id` B expects `23503`). The app never sets such a scope, so it fails safe today.
- `packages/db/src/migrations.test.ts:458`: the "gives up after 10 seconds and applies nothing" test exists for 0013 only. Same mechanism, so optional.

## Strengths

- `customerSearchKeys` follows the spec's table row for row, is built on the same clean up functions as `encryptShipTo`, and the test table repeats every row of the spec for a second org.
- `saved_views`: one policy for every command with the same `USING` and `WITH CHECK`, no grant for the relay, and the test covers a colleague, no user, another org, the right person under another org, a forged insert and giving a row away.
- The definer function is tested for owner, pinned search path and grants (`auth-schema.test.ts`), for no scope, an empty list, another org's keys, a narrowed client scope, and against the policy's own answer.
- The migration test reproduces the real lock order (read, then lock) instead of asserting a lock mode.
- `NULLS FIRST` on the indexes is right: the old `DESC NULLS LAST` index could not serve `ORDER BY placed_at DESC`.

## Test coverage

Covered: AC-11 (search table and the "tried as" table), AC-14 (one set, no repeats, empty input), AC-16 (grants, class, policy, checks, unique name), the lock behaviour of the migration, the function's scope. Not covered in this slice and not owed by it: any proof of index use or speed (step 13). No verify file exists for this slice (`docs/reviews/2026-12-27-orders-queue-2-verify.md`); it is a database only slice with nothing to drive in the running app, but step 2 of the loop has no record.

## What I checked

The whole diff except the generated snapshot (spot checked for `saved_views` and the index order); `0001`, `0009` and `0013` for the policies on `orders`, the scope functions and the lock header; `protection.ts` and `ship-to.ts` in full; the two writers that call `encryptShipTo`; the writers of `users`; the spec sections for AC-11, AC-14, AC-16, AC-21, the data model and the search tables. I ran no test suite, as asked.

## Settled by the main session

- All four minors: the batch with 0013 is in the migration's header, the rule for using the function's ids is in the header and in `AGENTS.md`, the test's title no longer claims the index, and step 13 of the spec times a common and a rare name word. Both differences from the spec are named in the PR body, and the merge waits for Ayaz's yes.
- Nits: the header says that reads wait too, and a test pins the foreign key. Not added: a "gives up" test for 0014, because it uses the same timeout statement that the test of 0013 proves.
- Evidence in place of a verify file (database only, no screen): 200,000 made up orders with 500,000 lines, as `pns_app` in an admin, a supervisor and a small client scope. Slowest list 203 ms (14 ms or less once the client ids are added as a predicate), counts up to 122 ms, name search 669 to 806 ms for a supervisor without the function and 8 ms or less with it.
