# Verify, feature 10 slice 4 (the isolation check runbook), 2026-12-22

**Run by**: Claude Opus 5.6, against the real built app: `E2E_KEEP=1 pnpm e2e` (production builds, fresh database), then a Playwright script that followed `docs/runbooks/isolation-check.md` step by step.
**Spec**: [0009](../specs/0009-tenant-isolation-thread/index.md), build plan step 18, AC-19.
**Verdict**: the runbook PASSES locally. **AC-19 stays open**: a person still has to walk it on staging, and that result goes in its own file.

| Step | Result on the local app |
| --- | --- |
| 1 | Both addresses answer `ok` with `release.deployEnv` and `release.commit` (`development` and `null` locally) |
| 2 to 4 | Admin signed in; `CHKA` and `CHKB` created; the id is in the address bar |
| 5 to 7 | Only A ticked, role Client admin; the link read from the log line; password and two factor set; signed in again |
| 8, 9 | One row, `Alpha Check`, with "Manual and CSV"; for B: "Not available", the not found page (404), `NOT_FOUND` (404); the list holds only A |
| 10 | The snippet, taken from the runbook file itself, answers `[403, "FORBIDDEN"]` |
| 11 to 13 | B's viewer sees only `Beta Check`; the same refusals for A |
| 14 | Counts as in the runbook's table: 2, 2, 2, 2, 1, 2, 1; ids match A and B |
| 15 | No `@`, `Alpha`, `Beta` or `CHK` in the run's rows |

**Found and fixed**: the raw log line is JSON, so `"}` follows the invite link. The runbook now says to leave it out.

**Not checked here**: anything on Render (the dashboard, how its log viewer shows the line, the real commit values), steps 0a and 0b, and the browser console's paste warning.

`pnpm e2e`: 63 of 63.
