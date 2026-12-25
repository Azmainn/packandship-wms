# Review, phase-1/wave-0-setup, 2026-12-25

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6: the commit carries `Co-Authored-By: Claude Opus 5.6`)
**Scope**: 16 files, 1 commit (`d7d5c73`), `phase-1/wave-0-setup` against `main` (merge base `7190688`); 133 lines added, 19 removed. The untracked `.vscode/` folder was left out, as asked.
**Verdict**: Changes requested

## Summary

The branch records the Phase 1 owner answers (ADR 0006), adds a `builder` and a `moderator` agent, lets two checkouts run the browser tests at once through `E2E_PORT_OFFSET`, and declares the two data protection keys in both Render Blueprints. No product code, endpoint, table or migration changes, so none of the 16 rules in `CLAUDE.md` is broken in code. The test harness change reads correctly and is small. Two things hold the merge: the new merge rule describes "two key" with a shorter list than `CODEOWNERS` and `AGENTS.md`, and it is the only gate because branch protection is off; and nothing here has been run yet (no verify file, no browser tests at any offset, no database tests).

## What I checked

| Check | Result | How |
| --- | --- | --- |
| Every e2e port and temp file follows the offset | True | Read `stack.ts`, `session.ts`, `global-setup.ts`, `global-teardown.ts`, `playwright.config.ts`, `api-down.spec.ts`; searched the repo for `3100`, `3101`, `4100`, `tmpdir`, `pns-e2e`. No fixed port or shared temp name is left. `api-down.spec.ts` takes a free port from the system for its fake API |
| Offsets can't make two runs collide | True | Cap of 890 keeps the web ports (3100 to 3991) below the dev API (4000) and below every API port (4100 up) |
| The web build is not reused across offsets | True | `turbo.json` lists `API_INTERNAL_URL` under the build task's `env`, so a new offset is a new cache key |
| Throwaway databases of two checkouts don't collide | True by reading | `createTestDatabase` uses a random name and takes the shared advisory lock before it sets the logins (`packages/db/src/testing.ts:38`, `:69`). Both checkouts must use the same three `DATABASE_*_PASSWORD` values |
| The data keys don't reach the web process | True | Paid: both keys sit on the API service only. Free: `deploy/free/start.sh:66` starts the web app with `env -i` and a fixed list |
| Blueprint rules | Pass | `node --test scripts/*.test.mjs` 6 of 6; `check-render-yaml.mjs` passes on both files |
| Typecheck, lint, format of the changed code | Pass | `tsc --noEmit -p apps/web` (covers `e2e/`), `eslint` on the two e2e files, `prettier --check` on the seven changed non doc files |
| ADR 0006 against the code | Consistent | `orders.hold` is one permission (hold, release, cancel) and `client_admin` holds it today (`packages/domain/src/policy/table.ts:19`); the paid gate matches `ARCHITECTURE.md` lines 117 and 172; every registry file the moderator names exists; features 11 to 25 are all in the wave table |

Not run, as asked: `pnpm run ci`, `pnpm e2e`, any server. Not checked: ADR 0006's statement about Shopify custom apps (no docs read), Greptile, and how Render formats a generated value (see the minor on `DATA_INDEX_KEY`).

## Major

### The merge rule lists fewer two key areas than CODEOWNERS, `docs/adr/0006-phase-1-owner-answers.md:14`

**Problem**: ADR 0006 item 8, `CLAUDE.md:26` and `.claude/agents/moderator.md:19` all define a two key PR as "stock, auth, tenancy, worker, any migration". `.github/CODEOWNERS` and `AGENTS.md:62` name more: the policy table, audit, all of `packages/db` (the RLS scope and `protection.ts`, not only migrations), billing, pricing, wallet, deploys (`render.yaml`, `render.free.yaml`, `/deploy/`, `/scripts/`) and CI. `docs/phases.md:147` gives a third list, and still says branch protection requires code owner review while the ADR says it is off.

**Why it matters**: with branch protection off, this sentence is the only thing that stops an agent from merging on its own. An agent that reads the short list as the definition will merge a change to the permission table, the encryption helper, a Blueprint or CI at Greptile 5/5. This PR is the first case: it edits `render.yaml` and `render.free.yaml` (named two key paths), plus `CLAUDE.md` and `.claude/agents/` (the rules agents obey), yet by its own wording it is an ordinary PR. It also changes rules that bind both developers (who approves specs in Alif's lane, session limits, the merge rule) on Ayaz's acceptance alone.

**Suggested fix**: in all three places define a two key PR as one that touches any path named in `.github/CODEOWNERS` below the catch all line, and drop the short list or mark it as examples. Bring `docs/phases.md:147` and `AGENTS.md:62` in line with "branch protection is off, held by instruction". Treat this PR as two key: it waits for Alif as well.

### Nothing in this change has been run, `apps/web/e2e/stack.ts:11`

**Problem**: there is no `docs/reviews/2026-12-25-phase-1-setup-verify.md`, and by the delegation prompt the browser tests and the database tests were not run because Docker was down. The review therefore comes before steps 2 and 3 of the Autopilot loop. CI will only ever exercise offset 0; the path this change exists for (a second run beside the first, with its own ports, state file, sessions folder and baked API address in `package.json:27`) has never executed anywhere.

**Why it matters**: `CLAUDE.md` asks for typecheck, lint and tests with results before a task is called done. Three builders will depend on this from wave 1; if two stacks do interfere, it shows up as flaky browser tests in every builder at once, which is slow to trace back to the harness.

**Suggested fix**: with Postgres up, run `pnpm run ci` and `pnpm e2e`, then one run with `E2E_PORT_OFFSET=10` in a second checkout while the first is still going. Record the results, and that the two state files and session folders stayed apart, in the verify file. My reading says it will pass; that is not evidence.

## Minor

### A builder's worktree has no `.env` and no installed packages, `.claude/agents/builder.md:13`

**Problem**: `isolation: worktree` gives each builder a fresh checkout. `.env` is ignored by git and there is no `.worktreeinclude`, so the step "load the environment as `docs/handoff.md` describes" (`set -a; . ./.env`) finds no file, and `node_modules` is missing too. The same handoff page (`docs/handoff.md:64`) tells a session to kill leftover `next-server` and `node dist/main.js` before `pnpm e2e`; a builder that does this by name stops the other builders' stacks.

**Why it matters**: without the database settings the integration tests skip quietly. The agent file does say "check they ran", which limits the harm, but the likely outcomes are a wasted run or a builder reaching into the main checkout for `.env`.

**Suggested fix**: decide how the settings reach a worktree (a `.worktreeinclude` that lists `.env`, or the main session passes the four database values in the prompt) and write it in `builder.md`, with `pnpm install` as the first step. Tell the builder to stop only the process ids in its own state file. Two things I could not check offline and that are worth one look before wave 1: that Claude Code puts these worktrees under `.claude/worktrees/` (if so, add it to `.gitignore`, and confirm `knip` does not scan it), and which commit a worktree starts from, since a builder needs the merged spec.

### The phase gate still says Phase 1 may not start, `CLAUDE.md:10`

**Problem**: ADR 0006 item 1 starts Phase 1 with one condition. `CLAUDE.md:10`, `docs/phases.md:145` and `docs/scope/index.md:10` still say no phase starts before the previous exit check passes, and the index shows Phase 0 "in progress". The ADR names only step 17 as open; the repository also shows four unticked owner decisions under "Before Phase 0 exits" (`docs/phases.md:161` to `164`) and five unticked two key reviews in `docs/scope/foundation.md`. The 22 Dec condition in the old handoff text, that the developers take the exam first, was removed without a word on whether it was met. Neither agent file checks the condition "step 17 is repeated before the first Phase 1 feature merges".

**Why it matters**: `CLAUDE.md` tells agents to stop and ask when sources disagree, so a careful moderator can answer NO GO to every plan, and a less careful one can let the first feature merge with step 17 still open.

**Suggested fix**: put the exception next to the rule in `CLAUDE.md` and `docs/phases.md`, list in the ADR everything that is knowingly still open, and add to the moderator's `phase: check` that a feature PR is NO GO until `docs/scope/foundation.md:131` is ticked.

### `DATA_INDEX_KEY` from `generateValue` is not checked against what the code accepts, `render.yaml:87`

**Problem**: `decodeKey` (`packages/db/src/protection.ts:41`) accepts only exactly 32 bytes in standard padded base64. The env schema only asks for a non empty string, and nothing reads either key yet. So a generated value in another shape, or a typing slip in the hand typed `DATA_ENCRYPTION_KEYS`, stays unseen until the first feature that stores an address boots on staging (wave 2). Same at `render.free.yaml:62`.

**Why it matters**: it fails closed (the deploy stops, no data is at risk), but it fails in the middle of a feature's staging check instead of now.

**Suggested fix**: after the keys are set on staging, check both once with `createDataProtection` (a one line script on the service), and note the result in the runbook. When the first feature adds `dataProtectionEnvSchema` to the API's schema, have it check the shape there so the pre deploy step refuses a bad key.

### The moderator's file rule can't hold as written, `.claude/agents/moderator.md:17`

**Problem**: "Two builders never share a path" with five registries as the only exception. Nearly every feature also edits `apps/api/src/app.module.ts`, `packages/db/src/schema/index.ts`, `packages/shared/src/index.ts`, `apps/web/lib/nav.ts`, `docs/scope/oms-core.md`, `AGENTS.md` and `pnpm-lock.yaml`. Separately, `phase: check` must compare a diff with "the builder's paths", but the moderator is read only and starts fresh, and nothing says where the file table from `phase: plan` is kept.

**Why it matters**: the moderator either refuses every wave or quietly ignores the rule, and the path check in `phase: check` has nothing to check against.

**Suggested fix**: let the moderator name the shared files per wave with the rule "the later PR rebases", and have the main session save each plan (for example `docs/reviews/<date>-wave-N-plan.md`) and pass it to later calls, as `CLAUDE.md` already spells out for the spec writer.

## Nits

- `package.json:27` and `apps/web/e2e/stack.ts:11`: the shell and Node read the offset differently. `010` gives port 4108 in the build and 4110 in the tests, and passes the check; `1e1` passes the check in Node and stops the shell. Accept only plain digits without a leading zero.
- `docs/handoff.md:77`: "Next step" still says to resume feature 10 slice 4 and speaks of Phase 1 as later; the Models section does not name the two new agents. Builders are told to read this page.
- `docs/runbooks/deploy.md:18`: "Everything secret ... is generated by Render ... Nobody needs to type or see it" is no longer true five lines below the new `DATA_ENCRYPTION_KEYS` step.
- `docs/runbooks/staging-free.md:13`: says to keep a copy of `DATA_ENCRYPTION_KEYS` only; the Blueprint comment and the paid runbook say both keys.
- `docs/workflow.md:79`: "2 to 4" uses the flowchart's numbers. In `CLAUDE.md`'s loop step 4 is the review, which a builder must not do. Name the steps.
- `.claude/agents/moderator.md:6` and `builder.md`: "read only" and "never push" are held by instruction, since both have Bash and the builder has no `tools` line. Fine for now; say so in the ADR next to the branch protection sentence.
- `docs/adr/0006-phase-1-owner-answers.md:22`: manual orders reach Ready to ship in wave 2, reservations arrive in wave 3, and stock control is the default (item 4). The spec of feature 16 should say what the stock gate does in between. Feature 24 appears in two waves without saying it is split.

## Strengths

- The offset is one constant with a range check, a clear error and a reason for the step of 10; `tempPath` moved every shared temp name at once, and offset 0 keeps the old names, so CI and existing habits are unchanged.
- The ADR is honest about what it is: which answers still wait for Azman, that branch protection is off, and that the reviewer stays apart from the moderator.
- The data keys are declared without a value, on the API only, with the "keep a copy" warning in the Blueprint and both runbooks, and the free runbook covers a staging that already exists.
- `docs/workflow.md` now says Opus 5.6, matching `CLAUDE.md`.

## Test coverage

Test signal: configured. The diff adds no product logic, so no isolation, role or visibility tests are owed. The only new logic is the offset check and `tempPath` in the test harness: the default path is covered by every `pnpm e2e` run in CI, the non zero path by nothing (see the second major). A unit test for the offset check is not worth its weight; one recorded run of two stacks side by side is.

Model: `claude-fable-5-2`.

## Resolution (main session, 25 Dec 2026)

- **Both majors fixed.** Two key now means every path `CODEOWNERS` names below its catch all line, plus the rules agents follow, in all the places that define it. The runs are in the [verify file](2026-12-25-phase-1-setup-verify.md).
- **Minors:** worktree setup, the Phase 1 exception and the moderator's shared files and saved plan are fixed. The shape check of the data keys is recorded under "Owed" in ADR 0006 for the first feature that reads them.
- **Nits:** all fixed.
