# Review, phase-1/0019-complete-order-1, 2026-12-27

**Reviewed by**: claude-fable-5-2, fresh context (author on Opus 5.6, per the commit's co-author line)
**Scope**: 22 files, commit `7399860` against `origin/main` (spec 0019, slice 1: AC-1 to AC-11 and the slice 1 part of AC-19)
**Verdict**: Approve with nits

## Summary

The commit adds the two PUT routes that complete an incomplete order, the optional guard of `writeOrderFact`, the two writers, the permission `orders.edit`, two audit actions and one history sentence. I found no blocker and no major: the answer order of AC-4, AC-6, AC-7 and AC-8 is right in the code, nothing gets around row level security or the permission, no customer detail reaches an error, an audit row, an event or a log line, and a call without the guard behaves as before. Three minors are left: two answer orders and one half of AC-9 that no test pins, and a limit of the guard that later features must know about.

## Minor

### Two answer orders are right in the code but no test would catch a swap, `packages/db/src/orders/edits.ts:57` and `:101`
**Problem**: AC-4 says "already complete" (409) comes before "still incomplete" (422). Every test that expects `ADDRESS_ALREADY_COMPLETE` sends a complete address (`edits.test.ts:257`, `order-edit.e2e.test.ts:356`), so swapping lines 57 to 59 with 60 to 62 keeps every test green. AC-6 says a store order (`LINE_MATCH_NOT_ALLOWED`) comes before a matched line (`LINE_ALREADY_MATCHED`). Every store order in the tests has an unmatched line (`edits.test.ts:350`, `order-edit.e2e.test.ts:360`), so swapping lines 101 to 103 with 104 is not caught either.
**Why it matters**: slice 2 treats a 409 and a 422 differently (the form closes, or the error shows at a field), and feature 23 will give store lines products, which makes the second case real.
**Suggested fix**: two cases. An incomplete address sent to an order whose address is complete expects `ADDRESS_ALREADY_COMPLETE`. A store order whose line already has a product expects `LINE_MATCH_NOT_ALLOWED`.

### AC-9 for a stock control client is proven for the match route only, `packages/db/src/orders/edits.test.ts:295`
**Problem**: the test that expects `NEW`, exactly `[stock_pending]` and one `order.stock_needed` goes through `matchOrderLine`, where the changed line resets the stock answer. No test saves an address for a stock control client, where nothing is reset and the result depends on the stored stock answer and on `stockWanted` before and after.
**Why it matters**: by reading `command.ts:218` to `233` the address save does ask once, but it is a different path, and feature 18 builds on that event in this same wave.
**Suggested fix**: one case with an order of the stock control client that lacks only its ZIP: after the save it is `NEW` with `[stock_pending]` and one `order.stock_needed`.

### The guard remembers nothing when a write ends without an event, `packages/db/src/orders/write-fact.ts:60` and `:69`
**Problem**: the key lives on the event and the version rises only with an event. A guarded write that ends with `event: null` (a settled order, lines 60 to 64, or an early order whose recheck with a cause other than `edited` changes nothing, `command.ts:234`) stores no key and raises no version. A retry with the same key and the same `expectedVersion` runs `write` again. The comment at lines 30 to 32 says so and a test pins it (`edits.test.ts:541`).
**Why it matters**: not for this slice. Both writers use cause `edited`, which always writes an event (`transition.ts:146`), and refuse every status that is not `NEW` or `ON_HOLD`. But the spec's Consequences say the guard covers "every later writer (features 21, 23, 24)", and a payment or mapping writer that relies on it for "runs once" would be wrong in exactly those cases.
**Suggested fix**: no code change now. Record the limit where the next builders read it (the `AGENTS.md` orders line, or the specs of features 23 and 24): a guarded `write` with another cause must be safe to run twice, or must make its own event.

## Nits

- `packages/db/src/orders/edits.ts:99` and `:122`: the path's `lineId` is put in small letters for the lookup and the stored key, with no test. A capital letter id is accepted by `ParseUUIDPipe`, so one case would pin it. Without the lowering the answer would be a 404, so it fails safe.

## Strengths

- The guard is small and sits in the right place: lock, stored key, version, then `write`. A repeat is answered before the version is compared and `write` never runs, and the tests prove both with a spy (`edits.test.ts:497` to `543`).
- Refusals are thrown inside `write`, before any update, so "a refusal writes nothing and stores no key" holds by construction; the tests compare the whole order, its lines, events, audit rows and outbox before and after.
- Tenant scope is taken from the locked row, never from the body: the product is read by `id` and the order's `client_id` under row level security, and another client's product, an unknown one and one out of scope give the same `sku_not_found`.
- Errors carry codes and field paths only. `OrderEditRefusedError` holds the codes of `checkAddress`, the audit action for the address has no details, and the strict audit schema refuses a title or a city.
- The role table of AC-11 is tested for all six roles, two orgs and two warehouses, with a last test that fails when a seventh role is added.

## Test coverage

Covered: the permission snapshot; the guard with and without a key and a version; every refusal code; one event and one audit row per save; the repeat 5 times in a row and at once; 5 keys at once with one version; a held order staying held with its hold fields; every stored address column including fields that are emptied; the history sentences for staff and for a client; 401, 403 with `authz.denied`, 400, 422 and 404 across clients and orgs.
Not covered: the three points under Minor and the nit.

## What I checked and what I did not

- Read the full diff and, in full, `write-fact.ts`, `edits.ts`, `command.ts`, `facts.ts`, `ship-to.ts`, `transition.ts`, `readiness.ts`, `history.ts`, the controller, the service and both new test files; the policies and grants of `orders`, `order_lines`, `order_events` and `skus`; the CSRF guard (PUT is covered); the audit route pattern (PUT and two path parameters pass); the request log serializer (method and path only, no body); the client filter of the history query.
- Answer order, traced in code: 401 and 403 (guards), 400 (id pipes), 422 (key header, then body), 404 (lock under scope), repeat, version, status, then the part's own checks in the order of AC-4 and AC-6.
- Callers without the guard: no key lookup, no version compare, `requestKey` undefined passed on, and the result gains `repeated: false`. No code outside `edits.ts` calls `writeOrderFact` yet.
- Not run, as asked: the test suite, lint, typecheck and knip. The claims "every test of spec 0013 passes unchanged" (AC-2) and "knip is clean" (AC-19) rest on the run that is already in progress.
- No verify file exists for this slice (`docs/reviews/2026-12-27-complete-order-1-verify.md`), and the scope row's "Verify it" is unticked, so nothing here was proven in the running app as far as the repository shows.
- Archiving a product is not built yet, so a match racing an archive could not be judged. The product is read without a lock, as `importOrder` does; the feature that adds archiving should look at both.

## Outcome (main session, 27 Dec 2026)

- Minor 1, minor 2 and the nit: fixed with tests in `edits.test.ts` (both answer orders, the address save of a client whose stock we hold, a line id in capitals).
- Minor 3: recorded in the orders line of `AGENTS.md`, where features 21, 23 and 24 read it.
- The open points: the full local run passed (typecheck, tests, scripts, knip, lint, format), with the tests of spec 0013 unchanged. `order-edit.e2e.test.ts` drives the running API over HTTP for AC-1 to AC-11 and stands in for a verify file; the walk in the browser comes with slice 2. The edits to `ARCHITECTURE.md` and ADR 0006 were the main session's.
