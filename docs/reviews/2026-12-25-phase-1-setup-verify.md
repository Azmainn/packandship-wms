# Verify: Phase 1 setup

**Pass**, 25 Dec 2026, on a Mac (8 cores, 8 GB) with Homebrew PostgreSQL 16.16 and Node 24.24.0. Code at `ca8e4f4`.

| What | Result |
| --- | --- |
| `pnpm run ci` | Exit 0. Tests: api 280 passed, 2 skipped (`launch.test.ts` runs on Linux only); db 94; worker 27; web 460; domain 64; shared 14; email 5 |
| `pnpm e2e` and `E2E_PORT_OFFSET=10 pnpm e2e` at the same time, in two checkouts | 107 passed in each, 2.8 minutes |
| The two runs stay apart | Ports 3100 and 4100, 3110 and 4110; `pns-e2e-state.json` and `pns-e2e-10-state.json`; `pns-e2e-sessions` and `pns-e2e-10-sessions` (seen during an earlier run) |
| A wrong offset is refused | `15` and `abc` stop with the message; `010` is refused by the same rule, read and not run |
| Both Render files | Match Render's schema and our rules |

Not checked: how Render writes a generated `DATA_INDEX_KEY` (see "Owed" in ADR 0006), and three browser suites at once.

## Found on the way

- `runBackup` said "The operation was aborted" when its deadline passed during `pg_dump --version`; it failed one run in three on this Mac. Fixed in `backup.ts`.
- The showcase page can be in the document twice for a moment while it streams in, which failed one of 107 browser tests in two runs. The tests now wait for one copy.
- Database and worker tests went over Vitest's 5 and 10 second limits when every package tested at once. They now have the API's limits.
- Homebrew's PostgreSQL accepts any password on localhost by default. `docs/handoff.md` says how to change that.
