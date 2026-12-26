# Verify: stock corrections, history and the nightly check, slice 2 (feature 14, spec 0017)

**Date**: 26 Dec 2026 · **Branch**: `phase-1/0017-stock-2`, from `main` at `c0ac43d` · **By**: builder agent (Opus 5.6)
**Contract**: [spec 0017](../specs/0017-stock-ledger-opening-stock/index.md), slice 2 (tasks 8 to 12) and "Changed while building".
**Verdict**: PASS. No migration. Both reviews are in and their points are fixed.

"API test" is `apps/api/src/stock/stock.e2e.test.ts` (35 tests on the real API and PostgreSQL 16). "Job test" is `apps/worker/src/stock-check.test.ts` (9 tests). "Browser test" is `apps/web/e2e/stock.spec.ts` (49 tests). "Live" is a script and SQL run by hand against the kept browser stack (`E2E_KEEP=1`, offset 20). Slice 1's evidence is in [its own file](2026-12-26-stock-1-verify.md).

## Evidence ledger

| AC | Check | Where | Result |
| --- | --- | --- | --- |
| 10 | A correction | API test `removes units…` | `201 { repeated: false, item }` with the new number; one movement at the default location, one audit row with reason, direction and quantity, one event |
| 10 | Reasons and directions | API test `each reason goes exactly the ways it allows` | all 16 pairs; the wrong way is `422` at `direction` |
| 10 | Body rules | API test `a body that breaks a rule…` | ten broken bodies and two bad headers `422` naming the field, nothing written; `other` needs a note |
| 10 | Stock before a count | API test `stock that arrives before a count…` | accepted, counts as counted, a later opening is `409 OPENING_ALREADY_POSTED` |
| 11 | Never below zero | API tests | `409 INSUFFICIENT_STOCK` with `{ skuId, onHand }`, also for a product nobody counted; two removals for the last units at once give one `201` and one `409` with what is left |
| 5 | Repeats of a correction | API test `20 with one key at once…` | one `201`, nineteen `200`, one movement; a later repeat answers today's number; six other contents `409` |
| 7 | Refusals of a correction | API test | archived product, archived client, shipping only client: `409` with no line, for the body has none |
| 12, 24 | Roles, all five endpoints | API tests `AC-12 and AC-24` | the whole role table: history for admin, supervisor and operator in scope, corrections for admin and supervisor in scope; the others `403` with one `authz.denied` row; hidden, other org's and missing the same `404`; forged keys `422`; signed out `401` |
| 2, 24 | The database by itself | `packages/db/src/stock/stock.test.ts`, slice 1 | unchanged and green |
| 15 | The history | API tests `AC-15` | newest first, reason, note, person, system without a name; rows that share a time page with none skipped; an archived product keeps it; no location, key or org leaves |
| 16 | The log line, and a failed query | API test on the whole line; `apps/api/src/observability/query-error.test.ts` | ids, list values and counts only. No value of a failed query reaches the log or Sentry while it is an error object, whatever its text looks like: behind Drizzle's error, or PostgreSQL's own error by itself or as a cause. The line names the SQLSTATE. An error that refuses to be cleaned is replaced by a stand-in, and the caller's answer stays the same. **Limit**: code that logs only the text of a bare PostgreSQL error gives no way to tell a value in it, and pg-boss keeps a failed job's error in its own table (the spec's Follow-up) |
| 16 | Registries, no values | API test; live SQL and API log | `stock.adjusted` holds a reason, a direction and a quantity; 0 audit rows, events or log lines hold a code, a name or a note |
| 17 | A check that hangs, or whose job is over | job tests | ends after its limit (5 minutes in use) with `57014`; an abort ends the query on the server as well; nothing is left running while the lock is still held |
| 17 | The nightly job | job tests | runs on its own connection as `pns_relay` and closes it; clean: "stock ledger checked"; a balance changed by hand: one report with `rows` and `orgs`, the ids in the log, nothing repaired, the job completed; 26 differences in two orgs are counted and 20 named by id; scheduled at 08:37 UTC |
| 17 | The runbook | [stock-ledger-check.md](../runbooks/stock-ledger-check.md) | written |
| 21 | A row opens the drawer | browser test; live | the name is the link now ([light](evidence/2026-12-26-stock-2/stock-tab-1280-light.webp), [390 px](evidence/2026-12-26-stock-2/stock-tab-390-light.webp)) |
| 23 | The drawer and the history | browser tests; static markup | name once, as the title; a row shows only the reason ("Damaged"); "Not counted"; [light](evidence/2026-12-26-stock-2/drawer-1280-light.webp), [390 px](evidence/2026-12-26-stock-2/drawer-390-light.webp); Load more, and a page that fails says so |
| 23 | Other roles | browser tests | the operator has no "Correct stock"; the client admin has no history and no request for it is sent ([dark](evidence/2026-12-26-stock-2/drawer-client-admin-390-dark.webp)); another client's product is "Not available" |
| 23 | The form | browser tests; unit tests | [what is missing](evidence/2026-12-26-stock-2/form-errors-390-light.webp) named at once; a one way reason shows the way as text ([form](evidence/2026-12-26-stock-2/form-1280-dark.webp)); "On hand goes from 40 to 37"; [too many](evidence/2026-12-26-stock-2/form-too-many-390-dark.webp) is an error of the quantity at once, tied to it, and the line lower down is empty |
| 23 | The question | browser tests | [one sentence](evidence/2026-12-26-stock-2/confirm-390-light.webp); Cancel keeps the form; toast, drawer, history and list show the new number; a colleague was faster: ["Only 10 on hand"](evidence/2026-12-26-stock-2/confirm-refused-390-dark.webp) and the form knows it |
| 23 | No clear answer | browser tests | [the question stays](evidence/2026-12-26-stock-2/confirm-no-answer-390-light.webp), nothing goes by itself, the second try sends the same key and body and saves once; closed instead, the form closes too, the drawer reads again and [warns](evidence/2026-12-26-stock-2/drawer-check-history-390-light.webp) |
| 23 | Back after no clear answer | browser test | the product warns when it is opened again, also after another page, and so does a second product; a new form whose session ended promises nothing ([light](evidence/2026-12-26-stock-2/confirm-session-ended-1280-light.webp), [390 px](evidence/2026-12-26-stock-2/confirm-session-ended-390-light.webp)) |
| 23 | Back while the save still runs | browser tests | the product warns as soon as it is opened again; the clear no to a second save, and to a third, leaves the first one's warning; a saved one ends it; one clear no with nothing open leaves no warning. Without the mark at the start of the save the test fails |
| 23 | The product is archived or gone while the form is open | browser test | the form and what is typed stay; the server refuses |
| 23 | The person left, the session ended | browser tests | a toast that says where to look and no page change; the typed form stays, closing it goes to sign in |
| 22 | "Correct it instead." | browser tests | beside the refused product, with "Correct it" ([light](evidence/2026-12-26-stock-2/opening-correct-it-1280-light.webp), [390 px](evidence/2026-12-26-stock-2/opening-correct-it-390-light.webp)): the drawer opens over the page and the typed counts stay; an operator, who can't correct, gets "See its stock" |
| 22 | The two wording nits | unit and browser tests | who left reads "Look at the Stock tab to see what was saved."; with any unanswered save of that client, an ended session never says that nothing was saved |
| 13, 14 | One product search | product and stock API and browser tests | one function on the server and one hook with its field on the page; both lists' tests pass unchanged |
| 25 | The browser walk and axe | browser test | the whole thread; no serious or critical axe issue on both pages, the drawer, the form and the question, light and dark, 1280 and 390 px |

The browser console showed the refusals these checks caused on purpose, and one `429` of the shell's session refresh, asked too often by the fast script; it ignores that answer.

## Full runs (first round, `9173cbc`)

- `pnpm run ci`: exit 0. Tests passed: db 230, api 495, web 608, domain 207, worker 44, shared 17, email 5; the same 2 skip.
- `pnpm e2e` (offset 20): 232 passed, exit 0.
- Secret scan (`gitleaks`, `origin/main..HEAD`): no leaks.

Three earlier runs failed, and each cause is known:

- **CI, the race test "many movements of one product at once lose none".** 8 of 40 additions were rejected. No rule broke: PostgreSQL's log shows no deadlock and no refused addition, and the ledger matched. The test queued 100 inserts on a pool of 20 connections, and our pool gives up after 5 seconds of waiting; the machine was at load 14. Holding the balance row for 6 seconds on a quiet database gives the same picture: 80 inserts end with "timeout exceeded when trying to connect", and the ledger still matches. The two tests that queued more than 20 now keep 20 running at any moment, which is as many as ran together before, and every rejection must be the refusal the test expects. With four rules taken out one at a time, they fail as they did before.
- **e2e.** The lid was closed during the run. The four tests that failed are the four that were running while the Mac slept, 15 to 17 minutes each.
- **CI again.** All five database files of the worker ran out of their 30 seconds while making a database: disk writes took up to 66 seconds, with load 31. No time limit was changed.

## Runs after the fix round

- `pnpm run ci`: exit 0. Tests passed: db 230, api 518, web 610, domain 207, worker 48, shared 17, email 5; the same 2 skip.
- `pnpm e2e` (offset 20): 235 passed, exit 0. After it only an unused `export` in `apps/worker/src/stock-check.ts` went away.
- Secret scan (`gitleaks`, `origin/main..HEAD`): no leaks.

Two CI runs before that failed. In the first all tests passed and `knip` named that unused `export`. In the second one test of `apps/worker/src/relay.test.ts`, a file this branch does not touch, did not see its first job within its one second. The power log shows no sleep in that minute; PostgreSQL's log shows a disk write of 15 seconds that ended in it. The next run, on the same code, passed.

The screenshots of the first round still hold: a second set differed only in the times shown.

## Runs after the last round

- `pnpm run ci`: exit 0. Tests passed: db 230, api 532, web 611, domain 207, worker 48, shared 17, email 5; the same 2 skip.
- `pnpm e2e` (offset 20): 237 passed, exit 0.
- Secret scan (`gitleaks`, `origin/main..HEAD`): no leaks.

Both passed at the first try, on the code of `fc8001a`; only documents and screenshots came after it.

The drawer, the form and the question were photographed again after the three approved wordings, at 1280 and 390 px, light and dark. The Stock tab, the client admin's drawer and the opening page show none of them and stay as they were.

## Found while building

- Fixed, on both stock pages: after a lost connection the question said "Something went wrong. Try again.", though the save may have landed. It says the same as a timeout now.
- The spec shows the person through `PersonCell`, which needs an email. The history's answer has a name only, as the spec's shape says, so the name shows as text.
- The form stops a removal larger than the number on screen by itself, and asks for a fresh number at the same moment. The server still decides.

## What is left

- `/sync`: the conventions in `AGENTS.md`, the scope rows and the spec's follow up.
- Nothing of spec 0017 is unbuilt.
