# Verify: holds and cancellations, PR 1 (spec 0023, build plan tasks 1 and 2)

**Date**: 2026-12-28 · **Branch**: `phase-1/0023-holds-cancels-1` · **Verdict**: PASS for what PR 1 owns; the full suites run on GitHub

Checked by the builder on a real PostgreSQL 16 (Windows 11), through the real API: the Nest app with its own guards, sessions and the `pns_app` login. PR 1 has no screen, so there was no browser run. All people are made up. Not part of this PR: AC-8, AC-9, AC-12 and the bar on screen of AC-10 (PR 2).

Test files, named by their short names below: **P** `packages/domain/src/policy/policy.test.ts`, **D** `packages/db/src/orders/cancellation.test.ts`, **E** `apps/api/src/orders/order-actions.e2e.test.ts`.

| AC | Evidence |
| --- | --- |
| AC-1 | P: the snapshot has the four rows; client admin left `orders.hold`. The admin holds every action but `orders.request_cancel`, which only a client admin holds. E: the table of who may call each route, all six roles |
| AC-2 | E: each of the six reasons, with and without "Show to client", as an operator: On hold, one event, one `hold_reason` note, one audit row, and the client reads the note only when it is shown. `cancellation_requested` is refused as a reason. `other` without words, or with words nobody can see, is `422 NOTE_REQUIRED`. From New, Ready and Awaiting stock; on a held order `409 ILLEGAL_TRANSITION`. That a held order keeps its stock: D (the reservation row is the same after a request and its decline) and the tests of spec 0021 |
| AC-3 | E: back to Ready to ship or New, with the "OK to dispatch" note when there are words. An old version is `409 ORDER_VERSION_CONFLICT` with the version of now and writes nothing, also when a request arrived after the person looked, on the single and the bulk route |
| AC-4 | E: from New, Awaiting stock, Ready and On hold; no words is `422 REASON_REQUIRED`; one `cancellation` note, one audit row, one `order.cancelled` event. No route changes a cancelled order. D: a Ready order's stock is released once, also when the event is handled five times |
| AC-5 | E: from New, Awaiting stock, Ready and On hold (over another reason); staff and client read the client's words; the second request is `409 ALREADY_REQUESTED` and writes nothing. An empty or too long message is a `422` |
| AC-6 | D and E: without a typed reason the client's words are the cancel's reason; a typed one wins; the newest request counts, also behind 101 later notes |
| AC-7 | D: for each of the six earlier reasons the hold comes back with that reason; an order that was not held is released; a hold released before the request does not come back; two declined requests in a row. One transaction: when the client's note can't be written, nothing is. E: the client reads "Cancellation declined: (reason)" as a customer issue; an old version and an order without a request are refused |
| AC-10, API part | E: a bulk hold of 100 where 3 can't be held reports 97 and 3 with their codes, in the order sent. An order the database refuses is `INTERNAL_ERROR` and takes no other with it; the same request sent again finishes the job. The path `/bulk/hold` reaches the bulk route and not `/:id/hold` |
| AC-11 | E: every route without a key, or with a bad one, is a `422`. Each route three times at once and once more with one key: the same answer, one change. The stored keys start with the action's name. The same key with another body is `409 ORDER_REQUEST_KEY_CONFLICT`. D: five at once for cancel and decline |
| AC-13 | E, for each of the seven routes: `403` with an `authz.denied` row for every role without the action (finance and client viewer can do none), before anything about the order or the body is said; `404` for an order of another client, another warehouse's client, another org and one that does not exist (in bulk: `NOT_FOUND` for that order); `401` signed out; an admin without two factor is stopped. Nothing about the order is written in any of them. D: the two writers under another org's scope |

Also checked: what a person types is in no log line, audit row or event (E).

## Results on this branch

On `main` at 35a116f, unless said otherwise. No test I wrote or changed was skipped.

| What | Result |
| --- | --- |
| Typecheck, lint, format check, knip | clean |
| P, whole file | 18 passed |
| D, whole file | 15 passed |
| E, whole file | 21 passed |
| `apps/api`: all of `src/orders` without the speed test, `policy.e2e` and `signed-in-as.e2e`, 3 workers | 176 passed |
| `packages/db`: all of `src/orders` (before the rebase) | 163 passed |
| `packages/domain`, `packages/shared`, `apps/web` unit tests, all (before the rebase) | 264, 19 and 741 passed |

Failures seen on this laptop:

- `orders-queue.perf.test.ts` (AC-21 of spec 0020), run alone: 3 passed, 1 failed. "search word of 1 in 7" for a supervisor of 20 clients took about 3.1 s against the target of 2 s, with no table scan. It fails on `main` on this Windows laptop too (2.7 s, run by builder A). CI decides.
- The same API selection with the default number of workers uses up PostgreSQL's connections ("remaining connection slots are reserved", "too many clients"), and the setup of a file fails: `signed-in-as.e2e.test.ts` and `order-edit.e2e.test.ts` here, `signed-in-as.e2e.test.ts` on `main` at 35a116f. With `--maxWorkers=3` it does not happen.
- `signed-in-as.e2e.test.ts`, "a value that is no person at all is refused the same", failed once in two runs with 3 workers: `processed_events` was 1 and not 0. Likely cause, from reading: the worker inside the API handled the event of the test's own order while the test compared row counts. The test does not touch this PR's code. It passed 6 times out of 6 alone on `main`, so it was not reproduced there.

Not run here: the whole of `pnpm run ci` and `pnpm e2e`. GitHub runs them on the pull request.

## Worth knowing

- `POST /:id/release` and the bulk release also end a hold that is a cancellation request, when the person sends the version that has it. The client is then told nothing. That is spec 0013's rule and the spec's table; PR 2 should offer only "Confirm" and "Decline" on such an order, and leave it out of the bulk release.
- The earlier hold's reason (AC-7, "the dialog shows it") is not in the order's detail. Staff can read it in `GET /orders/:id/history`.
- A hold that comes back after a decline counts from the decline: `held_at` and `held_by` are new, so "Overdue" (AC-9) starts again.
- The reason of a decline holds 1,977 characters, because the client's note holds 2,000 with its first words.
- When the client's words can't be decrypted, a confirm without a typed reason is `422 REASON_REQUIRED`.
