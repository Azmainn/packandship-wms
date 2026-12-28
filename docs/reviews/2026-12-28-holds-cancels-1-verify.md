# Verify: holds and cancellations, PR 1 (spec 0023, build plan tasks 1 and 2)

**Date**: 2026-12-28 · **Branch**: `phase-1/0023-holds-cancels-1` · **Verdict**: PASS for what PR 1 owns; the full suites run on GitHub

Checked by the builder on a real PostgreSQL 16 (Windows 11), through the real API: the Nest app with its own guards, sessions and the `pns_app` login. PR 1 has no screen, so there was no browser run. All people are made up. Not part of this PR: AC-8, AC-9, AC-12 and the bar on screen of AC-10 (PR 2).

Test files, named by their short names below: **P** `packages/domain/src/policy/policy.test.ts`, **D** `packages/db/src/orders/cancellation.test.ts`, **E** `apps/api/src/orders/order-actions.e2e.test.ts`.

| AC | Evidence |
| --- | --- |
| AC-1 | P: the snapshot has the four rows; client admin left `orders.hold`. The admin holds every action but `orders.request_cancel`, which only a client admin holds. E: the table of who may call each route, all six roles |
| AC-2 | E: each of the six reasons, with and without "Show to client", as an operator: On hold, one event, one `hold_reason` note, one audit row, and the client reads the note only when it is shown. `cancellation_requested` is refused as a reason. `other` without words, or with words nobody can see, is `422 NOTE_REQUIRED`. From New, Ready and Awaiting stock; on a held order `409 ILLEGAL_TRANSITION`. That a held order keeps its stock: D (the reservation row is the same after a request and its decline) and the tests of spec 0021 |
| AC-3 | E: back to Ready to ship or New, with the "OK to dispatch" note when there are words. An old version is `409 ORDER_VERSION_CONFLICT` with the version of now and writes nothing, also when a request arrived after the person looked, on the single and the bulk route. An open cancellation request is never released, alone or in bulk: `409 ORDER_CANCELLATION_PENDING`, nothing written; D: a repeat and an old version answer first |
| AC-4 | E: from New, Awaiting stock, Ready and On hold; no words is `422 REASON_REQUIRED`; one `cancellation` note, one audit row, one `order.cancelled` event. No route changes a cancelled order. D: the stock of a Ready order, and of one On hold, is released once, also when it is settled five times |
| AC-5 | E: from New, Awaiting stock, Ready and On hold (over another reason); staff and client read the client's words; the second request is `409 ALREADY_REQUESTED` and writes nothing. An empty or too long message is a `422` |
| AC-6 | D and E: without a typed reason the client's words are the cancel's reason; a typed one wins; the newest request counts, also behind 101 later notes |
| AC-7 | D: for each of the six earlier reasons the hold comes back with that reason; an order that was not held is released; a hold released before the request does not come back; a 30 hours old hold keeps its time to the microsecond and the person who placed it (or the system), also after two declined requests in a row. One transaction: when the client's note can't be written, nothing is. E: the client reads "Cancellation declined: (reason)" as a customer issue; an old version and an order without a request are refused. Before the answer all four staff roles see in the detail which hold a decline puts back (`hold.replaced`); for both client roles the field is not there |
| AC-10, API part | E: a bulk hold of 100 where 3 can't be held reports 97 and 3 with their codes, in the order sent. An order the database refuses is `INTERNAL_ERROR` and takes no other with it; the same request sent again finishes the job. Its log line has the org, the order and the SQLSTATE, and no value of the query. After three such failures in a row the rest are `NOT_TRIED`. When the database is gone the request fails, and sending it again finishes the job. The path `/bulk/hold` reaches the bulk route and not `/:id/hold` |
| AC-11 | E: every route without a key, or with a bad one, is a `422`. Each route three times at once and once more with one key: the same answer, one change; a repeat answers the order as it is now. The stored keys start with the action's name. The same key with another body is `409 ORDER_REQUEST_KEY_CONFLICT`. D: five at once for cancel and decline |
| AC-13 | E, for each of the seven routes: `403` with an `authz.denied` row for every role without the action (finance and client viewer can do none), before anything about the order or the body is said; `404` for an order of another client, another warehouse's client, another org and one that does not exist (in bulk: `NOT_FOUND` for that order); `401` signed out; an admin without two factor is stopped. Nothing about the order is written in any of them. D: the two writers under another org's scope |

Also checked: what a person types is in no log line, audit row or event (E).

## Results on this branch

On `main` at 676cbab for the four checks, D and E; at 35a116f for the rest, unless said otherwise. No test I wrote or changed was skipped.

| What | Result |
| --- | --- |
| Typecheck, lint, format check, knip | clean |
| P, whole file | 18 passed |
| D, whole file | 18 passed, after the review's fixes |
| E, whole file | 25 passed, after the review's fixes |
| `apps/api`: all of `src/orders` without the speed test, `policy.e2e` and `signed-in-as.e2e`, 3 workers (before the review's fixes) | 176 passed |
| `packages/db`: all of `src/orders` (before the rebase) | 163 passed |
| `packages/domain`, `packages/shared`, `apps/web` unit tests, all (before the rebase) | 264, 19 and 741 passed |

Failures seen on this laptop:

- `orders-queue.perf.test.ts` (AC-21 of spec 0020), run alone: 3 passed, 1 failed. "search word of 1 in 7" for a supervisor of 20 clients took about 3.1 s against the target of 2 s, with no table scan. It fails on `main` on this Windows laptop too (2.7 s, run by builder A). CI decides.
- The same API selection with the default number of workers uses up PostgreSQL's connections ("remaining connection slots are reserved", "too many clients"), and the setup of a file fails: `signed-in-as.e2e.test.ts` and `order-edit.e2e.test.ts` here, `signed-in-as.e2e.test.ts` on `main` at 35a116f. With `--maxWorkers=3` it does not happen.
- `signed-in-as.e2e.test.ts`, "a value that is no person at all is refused the same", failed once in two runs with 3 workers: `processed_events` was 1 and not 0. Likely cause, from reading: the worker inside the API handled the event of the test's own order while the test compared row counts. The test does not touch this PR's code. It passed 6 times out of 6 alone on `main`, so it was not reproduced there.

Not run here: the whole of `pnpm run ci` and `pnpm e2e`. GitHub runs them on the pull request.

## Review

Findings: `docs/reviews/2026-12-28-holds-cancels-1.md`. Owner answers Q2 to Q4 are in ADR 0006, "Answers for wave 4".

| Finding | Answer |
| --- | --- |
| Major: a release ends an open request | Fixed: the server refuses it (Q2) |
| Minor: a hold that comes back starts its clock again | Fixed: it keeps its time and its person (Q3) |
| Minor: the earlier reason is not served | Fixed: `hold.replaced` on the order's detail, for staff only, from the function the decline uses |
| Minor: a repeat answers the order as it is now | Kept; spec 0023 AC-11 now says so (Q4) |
| Minor: bulk log lines | Fixed: ids and SQLSTATE in the line, stops after three failures in a row |
| Minor: missing tests | Added, all four |
| Nit: `NoteInputError` and `OrderCommandInputError` | Fixed: `422` |
| Nit: the test's function stays behind | Fixed |

Nits left as they are: the client's words are found by reading the notes page by page; which hold comes back is decided in `packages/db` and not in the domain; a repeated confirm whose stored words can't be decrypted answers `ORDER_REQUEST_KEY_CONFLICT`; after a decline the newest hold note says only "Hold put back...", so the words of an "Other" hold are in an older note; a release without a note ignores `showToClient`; the table of spec 0005 is for `/sync`.

## Worth knowing

- The history shows the declining person on the hold that came back; the order itself shows who placed it first.
- PR 2 should leave an open request out of the bulk release and offer only "Confirm" and "Decline" on it, as the server now refuses the release.
- The reason of a decline holds 1,977 characters, because the client's note holds 2,000 with its first words.
- When the client's words can't be decrypted, a confirm without a typed reason is `422 REASON_REQUIRED`.
