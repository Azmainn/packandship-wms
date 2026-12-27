# Review, phase-1/worker-error-cleaning, 2026-12-27

**Reviewed by**: claude-fable-5-2 (author on Opus 5.6, per CLAUDE.md)
**Scope**: 15 files, phase-1/worker-error-cleaning vs origin/main (merge base 73ad850, head b286d10)
**Verdict**: Approve with nits

## Summary

The change moves the cleaner of failed queries to `packages/db/src/query-error.ts` unchanged (git shows a 100% rename), points the API's five files at `@pns/db`, and runs all six `boss.work` handlers through `cleanHandler`. It meets spec 0021 AC-1 and the "PR 0" plan. I read how pg-boss 12.43.0 stores a failure (`manager.js`: the handler's throw goes to `fail()`, then `mapCompletionDataArg`, then `serialize-error` 13.1.0) and found no path by which a value of a failed query reaches `pgboss.job.output` or a log line from `apps/worker/src` today. Two minors are about what the guard does not cover yet: errors that hold a query error anywhere but in `cause`, and `work` calls made through an alias. No rule of CLAUDE.md is broken.

Scope of this review, as asked: narrow. I did not run the test suite (the main session was running it). I ran one small probe without a database to settle two doubts; its results are quoted below.

## Minor

### 🟡 The cleaner follows `cause` only; pg-boss stores every property, `packages/db/src/query-error.ts:17`, `apps/worker/src/clean-handler.ts:15`

**Problem**: `chainOf` walks `error.cause` and stops at anything that is not an `Error`. pg-boss turns the thrown value into JSON with `serialize-error`, which walks every own enumerable property at any depth, plus `cause` and `errors`. Probe result, each passed through `withoutQueryValues` and then `serializeError`:

| What the handler throws | Stored value |
|---|---|
| a query error, or one behind `cause` | clean |
| a Postgres error behind a plain error's `cause` | clean |
| `new AggregateError([queryError])` | leaks |
| an error holding a query error in another property (`original`, `inner`) | leaks |
| an error whose `cause` is a plain object `{ query, params }` | leaks |
| a thrown plain object shaped like a query error | leaks |

**Why it matters**: no handler throws any of these today (I checked `worker.ts`, `orders-recheck.ts`, `stock-check.ts`, `auth-cleanup.ts`, `relay.ts`, and the error classes of `packages/db`), so nothing leaks now. But this PR exists to protect the handlers that come next, and a handler that collects several failures into one `AggregateError` is an ordinary thing to write. The API has a second layer for this (`redact.ts` finds a query error or a Postgres error by its shape at any depth); the worker has only this one.

**Suggested fix**: in `cleanHandler` (so the API's behaviour stays as it is), walk what the serializer walks: own enumerable properties, `cause` and `errors`, with a set of seen objects and a depth limit, and clean each error or query shaped object found. Add the four leaking cases to `clean-handler.test.ts`. If that is left for later, write the limit into the comment of `clean-handler.ts` and into spec 0021's follow-up, so the next handler's author knows to throw a plain message (as `recheckClientOrders` already does).

### 🟡 The source scan sees only a direct `.work(` call, `apps/worker/src/clean-handler.test.ts:141`

**Problem**: the test splits each file on `.work(` (with optional type arguments) and checks that `, cleanHandler(` comes before the first bracket. A plain unwrapped call fails it, as it should; I confirmed that `boss.work(name, async (b) => {})`, `boss.work(name, handler)` and `boss.work(name, cleanHandler)` all fail, and that the six real calls pass. These forms are not seen at all, so they pass unwrapped:

- `const work = boss.work.bind(boss); work(name, raw)`
- `boss.work.call(boss, name, raw)`
- `boss["work"](name, raw)`
- `const { work } = boss; work(name, raw)`
- `boss.fail(name, id, error)` called directly, which stores its third argument the same way (`manager.js:2485`)

**Why it matters**: the answer to "can an unwrapped call pass" is no for the mistake someone is likely to make, and yes through indirection. A reviewer would probably notice such code, so this is not urgent.

**Suggested fix**: also fail on any mention of `.work` that is not followed by `(` or `<`, on `["work"]`, and on `.fail(` in `apps/worker/src` (test files aside). Two more lines in the same test.

## Nits

- ⚪ `apps/worker/src/clean-handler.ts:11`, the wrapper returns the handler's result, and pg-boss stores the result of a one job batch in `pgboss.job.output` as well (`manager.js:797`). All six handlers return nothing. Typing the handler as `Promise<void>` would keep a later one from putting data there by accident.
- ⚪ `apps/worker/src/clean-handler.ts:11`, the wrapper passes only `batch`. pg-boss gives a transactional worker a second argument (`db`). The types would catch it; a line in the comment would save the next reader the search.
- ⚪ `packages/db/src/index.ts:14`, `export *` puts `dropQueryValues` on the package's surface, the variant that throws on an error that refuses to change. Only the cleaner's own test needs it; a named export list without it keeps callers on `withoutQueryValues`.
- ⚪ `packages/db/src/query-error.test.ts:7` and `apps/api/src/observability/query-error.test.ts:21`, the fixtures (`VALUES`, `postgresError`, `queryError`, `frozenError`) now exist twice, word for word. `@pns/db/testing` could hold them once.
- ⚪ `apps/worker/src/orders-recheck.ts:21`, outside the diff: its local `sqlState` does the job of `sqlStateOf`, which the worker can now import, and is looser (it takes any string `code`, such as `ECONNREFUSED`).
- ⚪ Rows already in `pgboss.job.output` keep what they hold until pg-boss deletes them (7 days, per spec 0017's follow-up). Fine on staging with no real orders; worth one line in the PR body.

## What I checked and found sound

- **pg-boss 12.43.0 storage path**: a handler's throw is caught in `#processJobs` and goes to `fail(name, jobs, err)`, whose `mapCompletionDataArg` serializes it. Timeouts and shutdown store pg-boss's own text. The `error` event (`worker.ts:78`) carries pg-boss's own failures (fetch, settle), never the handler's error, and only `err.message` is logged.
- **Log lines from `apps/worker/src`**: every catch that logs a job's failure logs the error's name and SQLSTATE only (`orders-recheck.ts:74`, `relay.ts:116`, `relay.ts:162`, `stock-check.ts:92`). The dead letter handler reports ids only.
- **Messages Postgres keeps**: the three trigger messages with custom codes (`PO001`, `PS001`, `PO002`) and the `PA001` ones hold no values. Zod is 4.x, whose issues do not carry the input.
- **Synchronous throws**: `handler(batch)` is called inside the `try`, so a throw before the first `await` (the noop and dead letter handlers) is cleaned too. Tested at `clean-handler.test.ts:124`.
- **Import order and cycles**: `apps/api/src/main.ts` imports `./app.module` (which loads `@pns/db` and `pg`) before `initSentry` runs, and did so before this change, so Sentry sees the same load order. Every importer of `logging.ts`, `redact.ts`, `scrub.ts`, `sentry.ts` and `error.filter.ts` already sits in a process that loads `@pns/db`. `query-error.ts` imports nothing, `@pns/db` depends only on `@pns/shared`, so no cycle. The cleaner tells errors by shape, not by `instanceof`, so two copies of `drizzle-orm` cannot confuse it. No test mocks `@pns/db`.
- **No stale references** to `observability/query-error` in source, `AGENTS.md`, `ARCHITECTURE.md` or the runbooks.

## Strengths

- The integration test proves the claim on a real queue and carries its own control: the third case removes the wrapper and shows pg-boss storing both the value and `Failing row`, so the first two cases cannot pass for the wrong reason.
- The cleaner moved byte for byte, and the API's change is imports only, which keeps the risk to the API's log, error filter and Sentry as small as it can be.
- `cleanHandler` is twelve lines, changes the error in place (so pg-boss's telemetry sees the cleaned one too) and never throws itself.

## Test coverage

Nothing was lost in the split. Every assertion of the old `apps/api/src/observability/query-error.test.ts` is in one of the two files: the cleaning in place, the SQLSTATE shape rule, the kept message, the cause that points back and the non error inputs moved to `packages/db/src/query-error.test.ts`; the log, request log, error filter, Sentry and `redact` cases stayed. The moved file gained two cases: the stand-in for an error that refuses to be cleaned, and a `code` without `severity` being left alone (the rule of PR 132 that AC-1 names).

Not covered: the shapes in the first minor, and the indirect call forms in the second. The integration cases are skipped on a machine with no test database and not in CI, the same convention as the other worker tests.

No verify file (`docs/reviews/2026-12-27-worker-error-cleaning-verify.md`) existed when I reviewed, so I could not read what was proven in the running app.

Process note: the diff touches `AGENTS.md`, `packages/db/` and `apps/worker/`, all two key paths, as the spec's plan says.

## What was done with the findings

| Finding | Outcome |
| --- | --- |
| Minor 1, values outside `cause` | Fixed in `cleanHandler`: it follows `cause` and `errors`, drops every other object an error carries, and replaces a thrown value that is no error. Seven cases in the test. |
| Minor 2, the source scan | Fixed: it also fails on `.work` used without a call, `["work"]`, a destructured `work`, and `.fail(`. |
| Nit, the stored result | Fixed: a handler returns nothing, by type and in the wrapper. |
| Nit, `dropQueryValues` exported | Fixed: `@pns/db` names what it exports of the cleaner. |
| Nit, the `db` argument of a transactional worker | Left: no queue is transactional, and the types refuse it. |
| Nit, fixtures twice; `sqlState` in `orders-recheck.ts` | Left as they are. |
| Nit, rows already stored | In the PR body: pg-boss deletes them within 7 days. |
