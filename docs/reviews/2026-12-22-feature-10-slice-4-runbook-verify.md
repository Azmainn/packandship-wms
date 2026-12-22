# Verify, feature 10 slice 4 (the isolation check runbook), 2026-12-22

**Run by**: Claude Opus 5.6, against the real built app: `E2E_KEEP=1 pnpm e2e` (production builds, fresh database), then a Playwright script that followed `docs/runbooks/isolation-check.md` step by step.
**Spec**: [0009](../specs/0009-tenant-isolation-thread/index.md), build plan step 18, AC-19.
**Verdict**: the runbook PASSES locally. **AC-19 stays open**: a person still has to walk it on staging, and that result goes in its own file.

Walked again after the [review](2026-12-22-feature-10-slice-4-runbook.md), twice in a row on one database (the second time with new codes and emails). Both walks gave the results below; the step numbers are the final ones.

| Step | Result on the local app |
| --- | --- |
| 1 | Both addresses answer `ok` with `release.deployEnv` and `release.commit` (`development` and `null` locally) |
| 2 | Admin signed in; `/api/v1/audit?limit=1` shows that sign in and its `occurredAt` |
| 3 to 5 | Both clients created; the id is in the address bar; each id opens its own client for the admin |
| 6 to 8 | Only A ticked, role Client admin; the link read from the log line; password and two factor set; signed out by the button and in again |
| 9, 10 | One row, `Alpha Check`, with "Manual and CSV"; for B: "Not available", the not found page (404), `NOT_FOUND` (404); the list holds only A |
| 11 | The snippet, taken from the runbook file itself, answers `[403, "FORBIDDEN"]` |
| 12 to 14 | B's viewer sees only `Beta Check`; the same refusals for A |
| 15 | With `from=<start time>` and no other filter, the page holds exactly the counts and ids of the runbook's table: 2, 2, 2, 2, 1, 2, 1 |
| 16 | No `@`, `Alpha`, `Beta` or `CHK` on that page |

**Found and fixed**: the raw log line is JSON, so `"}` follows the invite link. The first walk filtered the audit rows in its own script, which hid that the runbook's step gave no such filter; the review caught it.

**Not checked here**: anything on Render (the dashboard, how its log viewer shows the line, the real commit values), steps 0a and 0b, and the browser console's paste warning.

`pnpm e2e`: 63 of 63.
