# App build workflow

## How it works

You decide and merge. Claude builds each feature in its own cloud session. Loops and scheduled tasks do the chores. Files in the repo hold the memory, so any session can be thrown away and restarted.

| Who | Does | Where |
| --- | --- | --- |
| You | Pick what's next, answer questions, approve specs, merge PRs | Phone (Code tab) or laptop |
| Cloud sessions (Claude) | One per feature: run the skill pipeline from spec to PR | claude.ai/code; laptop can be closed |
| Your terminal (Claude) | `/ship`, `/code-review`, `/loop`, agy reviews, local-only work | Laptop |
| Auto-fix and scheduled tasks | Fix CI, answer review comments, merge `main` into PRs, check `main` nightly | Cloud |
| Repo files | AGENTS.md, docs/scope, docs/specs, design.md, gates | GitHub |

Three rules hold it together:

1. One feature = one thread = one branch = one PR.
2. Every feature has numbered acceptance criteria in a spec, plus a command that proves them.
3. Nothing reaches `main` without your merge.

## One-time setup

Do these once, in order. Steps 1–3 can happen before you connect the repo; the rest right after. Everything you paste comes from the copy-paste kit at the end.

1. **Laptop tools.** Claude Code v2.1.330+, GitHub CLI 2.63+ (signed in with `gh auth login`), git 2.38+. On Windows, run Claude Code inside WSL: on native Windows, `/ship` opens the PR but never starts its watch.
2. **GitHub.** Push the repo. Protect `main`: require a pull request and passing checks, block force-pushes, leave auto-merge off. This is the one guard every agent has to pass.
3. **Claude GitHub App.** Install it on the repo from github.com/apps/claude. Auto-fix and GitHub-triggered scheduled tasks need it.
4. **CI on GitHub.** If you don't have one yet, add the workflow from the kit. Auto-fix and branch protection only work when checks exist.
5. **Skills.** In the repo root run `npx skills@latest add JavaScript-Mastery-Pro/skills -a claude-code`. It installs into `.agents/skills`, which agy reads, and links each skill into `.claude/skills` for Claude Code, so no mirror script is needed. Rename or drop the clashing skills listed under "Keep, merge or drop". Commit both folders: cloud sessions load committed skills.
6. **Context file.** Run `/audit`. Tell it: one root AGENTS.md, no nested ones (cloud threads and root-CLAUDE.md setups skip nested files). Paste the rules block from the kit at its top. Make the root `CLAUDE.md` exactly `@AGENTS.md`.
7. **Plan.** Run `/scope` and point it at `docs/blueprint.md` and the owner's brief, `docs/brief.md`. Pick **Tracer bullet** delivery (the golden path working end to end first) and **Beta** depth. Mark the label and wallet work **GA**.
8. **Cloud environment** (claude.ai/code, edit your environment):
   - Network access: **Custom**, keep the default domains, add only the hosts your app calls.
   - Network secrets: the API keys your app uses. The proxy attaches them outside the VM, so Claude never sees them.
   - Environment variables: non-secret config only, such as the test `DATABASE_URL` and `REDIS_URL`. Anyone using the environment can read them.
   - Setup script: from the kit. Keep it under 5 minutes so the environment gets cached.
   - Tests run on the VM's own Postgres 16 and Redis. Neon is for previews and production.
9. **Connectors.** Connect Neon and Vercel on claude.ai. Cloud sessions and scheduled tasks reach them without allowlist entries.
10. **Repo settings.** Commit `.claude/settings.json` and `.claude/skills/steward/SKILL.md` from the kit.
11. **Scheduled tasks.** Create the three in "Chores on autopilot" with `/schedule`.
12. **Gate scripts.** The kit's commands (`pnpm run ci`, `pnpm run gate <id>`, `pnpm run env:check`) arrive in Phase 0 with the monorepo scaffold. Until then, no build session can pass its done check.
13. **Projects, later and optional.** Project threads don't load repo skills, hooks or settings, only the root CLAUDE.md. Before using one, upload the skills to your claude.ai account and set the thread model to Sonnet. Until then, plain cloud sessions do everything this doc describes.

## The feature loop at a glance

```mermaid
flowchart TD
    decide["1 Decide: spec-writer agent (Fable 5.2) drafts the spec"]
    subgraph session["One cloud session, runs without you"]
        build["2 Build: /goal runs /develop"] --> prove["3 Prove: /check verify"]
        prove --> lockin["4 Lock in: /test"]
        lockin --> fresh["4b Fresh model review: reviewer agent (Fable 5.2)"]
        fresh --> writeup["5 Write up: /document, then /sync"]
        writeup --> openpr["6 Open PR, auto-fix on"]
    end
    decide -->|"you read the criteria and say go"| build
    openpr --> review["7 Review: /code-review and the scheduled PR review"]
    review -->|"findings or red CI"| autofix["Auto-fix pushes a fix"]
    autofix --> review
    review -->|"green, no open findings"| merge["8 Merge: you, then archive the session"]
    bug(["Bug"]) --> debug["/debug"]
    debug --> bugverify["/check verify"]
    bugverify --> bugtest["/test"]
    bugtest --> bugreview["/check review, reviewer agent"]
    bugreview -->|"open a PR"| review
```

Steps 2–6 run in one cloud session without you, and the agent runs every skill itself (see "Autopilot loop" in `CLAUDE.md`): you never need to type `/check verify`, `/test`, `/check review`, `/document` or `/sync`. Review findings loop back to auto-fix until the PR is green. The owner's merge rule (21 Dec 2026): Greptile 5/5 plus green CI means the agent may merge.

## Models: Opus builds, Fable specs and reviews

Keep every session on Opus 5.5; you never switch models by hand. Two project agents in `.claude/agents/` pin Fable 5.2 (`claude-fable-5-2`) in their frontmatter, so Claude Code runs them on Fable automatically (owner, 21 Dec 2026):

| Agent | Step | What it does |
| --- | --- | --- |
| `spec-writer` | 1 Decide | The `/architect` job. Phase `questions` returns the owner questions round by round, each with a recommended pick (the last round shows the data model to confirm when tables change); the session asks you; phase `write` writes `docs/specs/NNNN-*` from your answers. |
| `reviewer` | 4 Lock in | The `/check review` job, in a fresh context with no build history. Reads the diff against `main` and writes `docs/reviews/<date>-<feature>.md`. Read only on code. |

The session passes no `model` override when it calls them, because a per call model beats the agent's frontmatter. If `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` is set, or an `availableModels` setting leaves Fable out, the agents quietly run on another model, so fix that first. If Fable can't run at all (for example no usage credits), the session says so in the review or spec file and falls back to a fresh Opus subagent with the same agent file. To check they load, ask the session "which subagents can you call?" and look for both names; `claude plugin validate .claude/agents` checks the frontmatter.

## The feature loop, step by step

Each feature runs these eight steps. Steps 2–6 happen in one cloud session, so you only start two sessions per feature.

| # | Step | Run | Where | Writes | Done when |
| --- | --- | --- | --- | --- | --- |
| 1 | Decide | `spec-writer` agent (Fable 5.2) does the `/architect` job: `phase: questions`, then `phase: write` with your answers | Cloud session; answer its questions from your phone | `docs/specs/NNNN-<feature>.md` (Proposed) with numbered acceptance criteria | You've read the criteria and said go |
| 2 | Build | The `/goal` prompt from the kit (it runs `/develop`) | New cloud session | Code, migrations, `design.md`; spec moves to In Progress | The spec's gate and `pnpm run ci` pass in the transcript |
| 3 | Prove | `/check verify` | Same session | Check steps (`verify.md`) | Every criterion walked in the running app |
| 4 | Lock in | `/test`, then `/check review` by the `reviewer` agent (Fable 5.2, fresh context, never Sonnet) | Same session | Tests; `docs/reviews/<date>-<feature>.md`; spec moves to Accepted | Tests pass; every blocker and major fixed |
| 5 | Write up | `/document`, then `/sync` | Same session | PR body, CHANGELOG, scope and AGENTS.md fixes | Edits ride in the same PR |
| 6 | Open PR | "Open a PR and turn on auto-fix" | Same session | PR, watched by auto-fix | CI green |
| 7 | Review | `/code-review <PR#> --comment`, plus the PR-review scheduled task | Laptop; cloud | Inline PR comments, which auto-fix answers | No open findings |
| 8 | Merge | You | Phone or GitHub | — | Merged; archive the session |

- **Local variant.** For work that needs your laptop, run steps 1–5 in your terminal, then `/ship`. It commits, pushes, opens the PR, runs `/code-review`, and watches the PR until it's green. Keep that session open and start your next change in a second clone.
- **Bugs and small changes** run the same loop, scaled down but with no step left out: `/debug` (or `/develop`), `/check verify`, `/test`, `/check review` on a fresh model, then the PR. Skipping a step needs the owner's explicit say so. Status check: `/scope` with no arguments.
- **Parallel work.** At most 3 build sessions at once, on specs that touch different folders. Two sessions on one spec will conflict.
- **Why step 2 starts fresh.** The spec carries every decision, so the build reads the file instead of a long design chat.

## Reviews: what checks what

`/ship` is real, but it runs only from your laptop's terminal; cloud sessions don't have it. For PRs built in the cloud, the same job is auto-fix plus `/code-review <PR#> --comment`.

| Check | Catches | When | Runs |
| --- | --- | --- | --- |
| CI: `pnpm run ci` + gates | Broken contracts, slice-boundary leaks, failing acceptance checks | Every push | GitHub Actions |
| `/check verify` | Features that don't work in the real app; missing empty, loading and error states | Before the PR | Cloud session |
| PR-review scheduled task | First-pass bugs while you're away | Each new PR | Cloud |
| `/code-review <PR#> --comment` | Correctness bugs, posted inline; auto-fix then fixes them | Every PR, before merge | Laptop |
| `/ship` | The same review, plus a watch that fixes CI, comments and conflicts | PRs you built locally | Laptop |
| `/security-review` | Vulnerabilities in your branch's diff | Auth, uploads, money; before submitting | Laptop |
| agy (Gemini) review | Blind spots Claude models share | Contracts and core logic; before submitting | Laptop |
| `/code-review ultra` | A deeper multi-agent review in the cloud | The one or two riskiest PRs | Laptop, runs in cloud |

- **What `/ship` does.** Commits and pushes your branch, opens the PR as you, reviews it with `/code-review`, then watches it: fixes failing checks, merge conflicts, review comments and its own findings. You merge. `/steward` starts the watch without the review.
- **Its limits.** Terminal only, session open, computer awake, branch checked out. A `Bash(git push *)` deny rule stops the watch from starting. Its pushes skip your git hooks, so branch protection is the real guard. Keep auto-merge off, or a watch can end in a merge.
- **`/check review` runs every time** (since 21 Dec 2026), through the `reviewer` agent in `.claude/agents/reviewer.md`: Fable 5.2 in a fresh context with no build context (owner, 21 Dec 2026: Fable is the independent reviewer, never Sonnet), before the PR opens. Claude Code Review and PR Steward: Team and Enterprise plans only.

## Chores on autopilot

Six chores run without you, plus one optional. The prompts are in the kit.

| Chore | How | Cadence | Where |
| --- | --- | --- | --- |
| Fix red CI, answer review comments | Auto-fix on each PR | Every GitHub event | Cloud |
| Merge `main` into conflicted PRs | "PR babysitter" scheduled task | Hourly, in your working hours | Cloud |
| Review each new PR | "PR review" scheduled task, GitHub trigger `pull_request.opened` | Per PR | Cloud |
| Health check of `main` | "Nightly health" scheduled task | Once a night | Cloud |
| Status while you're at the desk | `/loop 30m …` | Every 30 minutes | Laptop |
| Push a number up (test coverage, a load-test target) | `/goal …` with a turn limit | Until met | Cloud session |
| Cluster tester feedback (optional) | Scheduled task, GitHub trigger on issues labelled `feedback` | Per issue | Cloud |

- Auto-fix never sees merge conflicts, because GitHub sends no event for them. That's why the babysitter exists.
- Create scheduled tasks with `/schedule` or at claude.ai/code/routines. The minimum interval is one hour, each run counts against your plan like a normal session, and GitHub events past the hourly cap are dropped.
- `/loop` runs only while that terminal session stays open, and recurring loops expire after 7 days.
- `/goal` checks its condition after every turn with a small model that only reads the transcript. Write conditions the transcript can prove: an exit code, a number a command prints.

## Your daily rhythm

Your job is decisions and taste; everything else waits in a queue for you. Spend the time you save on what only you can do: the domain rules in each spec and the small details users notice.

| When | Where | Time | Do |
| --- | --- | --- | --- |
| Morning | Phone | 10 min | Read the nightly-health summary. Merge green PRs. Answer sessions waiting on you. |
| Start of work | Phone or laptop | 15 min | `/scope` with no arguments for status. Pick the next 2–3 features and start an `/architect` session for each. |
| During the day | Phone | As things land | Approve specs. Start one build session per approved spec, at most 3 at once. |
| At the desk | Laptop | 30 min | `/code-review <PR#> --comment` on new PRs, the status `/loop` running, merges, `/ship` for laptop work. |
| Evening | Laptop | 30 min | agy pass and `/security-review` on core or risky PRs. Start 1–2 long `/goal` sessions (coverage, hardening) for the night. |
| Night | — | — | The babysitter pauses; nightly health runs. |

## Files and who owns them

Each file has one owner, which is what keeps them trustworthy. A spec moves Proposed → In Progress → Accepted; it becomes Superseded when replaced, or Assumed when something gets built before it was decided.

| File | Created by | Changed by | Holds |
| --- | --- | --- | --- |
| `AGENTS.md` (root only), `CLAUDE.md` = `@AGENTS.md` | `/audit` plus your rules block | `/sync` | Stack, commands, conventions, rules |
| `docs/Blueprint_OMS_WMS.pdf` and `docs/blueprint.md`; the owner's brief, `docs/brief.md` | You | You | The problem and the MUSTs |
| `docs/scope/` | `/scope` | `/develop` advances it; `/scope` and `/sync` reconcile it | What to build, in what order; replaces PLAN.md and STATUS.md |
| `docs/specs/NNNN-*.md` | `/architect` | `/develop` moves the status line only | One decision with numbered acceptance criteria; replaces new ADRs |
| `design.md` + CSS tokens | `/develop`, on the first UI build | `/develop` | Art direction; the real values live in CSS |
| `contracts/openapi.json` | The spec that needs it | Only through a spec | The API-to-web contract |
| `CHANGELOG.md`, PR bodies | `/document` | `/document` | Write-ups from the real diff |
| `scripts/gates.ts`, `scripts/gates.json` (planned, Phase 0) | Claude, in Phase 0 | You | The "done when" commands, run with `pnpm run gate <id>` |
| `.claude/skills/`, `.agents/skills/` | `npx skills` plus the skills you keep | You, never mid-event | The pipeline; cloud sessions load it |
| `.claude/skills/steward/SKILL.md` | You | You | House rules for `/ship` and `/steward` watches |
| `.claude/settings.json` | You | You | The read-deny on `.env` files |

## Keep, merge or drop

Run one pipeline: JS Mastery's nine skills. Keep your own skills only where they add expertise the nine lack, because two skills for the same stage make Claude load the wrong one.

**Worth taking from JS Mastery:** state lives in files, not chat, which is exactly what fresh cloud sessions need. Numbered acceptance criteria run from decision to test. Built is not done until verify and tests pass. `/develop` stops instead of guessing, and records any guess as an Assumed spec. **Skip:** nested AGENTS.md files (cloud threads ignore them). `/check review` is kept (since 21 Dec 2026) and always runs through the `reviewer` agent (Fable 5.2) with no build context.

| Skills | Decision | Why |
| --- | --- | --- |
| scope, audit, architect, develop, check, test, document, sync, debug | Keep | The pipeline. Its `/debug` replaces Claude Code's built-in `/debug`, which only reads Claude Code's own logs |
| Your `code-review` | Rename, e.g. `review-standards` | The same name replaces the built-in `/code-review`, which `/ship` runs |
| Your `security-review` | Rename, e.g. `security-checklist` | The same name replaces the built-in `/security-review` in terminal sessions |
| swarm-lead, tech-lead-integration, credentials-gate, receiving-code-review | Drop | Orca-era roles; PRs, auto-fix and the rules block replace them |
| product-requirements, solution-architecture, system-design, ux-flow-design | Drop; move project facts into AGENTS.md or a spec | `/scope` and `/architect` own these stages |
| backend-engineering, frontend-engineering, verification-before-completion, sqa-testing | Drop; move stack rules into AGENTS.md | `/develop`, `/check verify` and `/test` own these stages |
| production-standards, production-hardening | Keep | Your definition of done; the rules block points to it |
| ai-engineering, claude-api, llmops-observability, eval-engineering, ai-red-team | Keep | AI expertise the nine don't have |
| data-engineering, database-engineering | Keep, merged into one | Migrations and data pipelines |
| frontend-design, web-design-guidelines, vercel-react-best-practices, webapp-testing | Keep | UI quality, and browser driving for `/check verify` |
| semgrep, supply-chain-risk-auditor, differential-review, find-bugs, property-based-testing | Keep | Review and test techniques, not stages |
| vercel-deploy, demo-docs | Keep | Deploys and the demo script |

Also retire: Orca workers, the LEAD role, `model-routing.md` and the quota ladders. agy stays as an optional second-opinion reviewer.

## Copy-paste kit

Everything marked "from the kit" above. Replace the `<…>` placeholders.

**Commands the kit uses.** They're planned, not built yet: Phase 0 adds them with the monorepo scaffold (see [docs/phases.md](phases.md)). Until then, every step that runs them fails.

| Command | Runs |
| --- | --- |
| `pnpm run ci` | The PR checks from [ARCHITECTURE.md](../ARCHITECTURE.md) §14: typecheck, lint, unit, integration and e2e smoke tests, dependency audit, migration check |
| `pnpm run gate <id>` | One gate: a phase exit (`phase-0` to `phase-6`) or the gate a spec names; `all` runs every gate |
| `pnpm run env:check` | Lists missing environment variables by name, never their values |
| `pnpm run test:coverage` | Unit tests with a coverage report |

**1. Root `CLAUDE.md`.** One line, so Claude Code always loads AGENTS.md:

```
@AGENTS.md
```

**2. Rules block.** Paste at the top of AGENTS.md once `/audit` has written it:

```markdown
## Rules for every agent
1. The scope is in docs/blueprint.md and the owner's brief (docs/brief.md); the plan is in docs/scope/. Never ask the human to restate them. Missing detail: make the most reasonable assumption and record it as an Assumed spec or in the PR body.
2. Load `production-standards` before building or reviewing. Speed cuts scope, never quality.
3. Build only from a spec in docs/specs/. If something load-bearing is undecided, run /architect first.
4. Done = /check verify walked every acceptance criterion, /test passes, /check review on a fresh model has no open blocker or major, and `pnpm run ci` plus the spec's gate are green. Built is not done.
5. One feature per branch and PR. Edit only the paths in the spec's build plan. contracts/openapi.json changes only through its own spec.
6. Never read, print, log or commit .env or any key. Check env with `pnpm run env:check`. A missing key goes in the PR body.
7. Never merge a PR, push to main, deploy to production, submit, delete data or spend money. Open a PR and say what is needed.
8. Commit small and often.
```

**3. `.claude/settings.json`.** Blocks reading `.env` files and prepares cloud sessions. Don't add a `Bash(git push *)` deny: it stops `/ship`'s watch.

```json
{
  "permissions": {
    "deny": ["Read(./.env)", "Read(./.env.*)", "Read(!.env.example)"]
  },
  "hooks": {
    "SessionStart": [
      {
        "matcher": "startup|resume",
        "hooks": [
          { "type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR\"/scripts/cloud_start.sh" }
        ]
      }
    ]
  }
}
```

**4. `scripts/cloud_start.sh`.** Runs only in cloud sessions: starts Postgres and Redis, and reinstalls dependencies when the lockfile changes.

```bash
#!/bin/bash
[ "$CLAUDE_CODE_REMOTE" = "true" ] || exit 0
cd "$CLAUDE_PROJECT_DIR" || exit 1
service postgresql start >/dev/null 2>&1 || true
service redis-server start >/dev/null 2>&1 || true
hashes=node_modules/.deps.sha256
if ! sha256sum --check --status "$hashes" 2>/dev/null; then
  pnpm install --frozen-lockfile && sha256sum package.json pnpm-lock.yaml > "$hashes"
fi
exit 0
```

**5. `.claude/skills/steward/SKILL.md`.** House rules that `/ship` and `/steward` follow during a watch:

```markdown
---
name: steward
description: House rules for /ship and /steward watches in this repository
user-invocable: false
disable-model-invocation: true
---

- Work on failing checks, merge conflicts and correctness findings from /code-review.
- Required checks: `pnpm run ci`, then the gate named in the PR's spec (`pnpm run gate <id>`).
- Fix the cause, never the test. Don't skip, delete or loosen a failing test.
- Don't edit contracts/openapi.json, merged migrations or another feature's folder to make a check pass. Comment what's needed instead.
- Regenerate lockfiles with the package manager; never edit them by hand.
```

**6. Cloud environment.** Environment variables (a throwaway test database and Redis, not secrets):

```
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres
REDIS_URL=redis://localhost:6379
```

Setup script. The cloud image already ships Postgres 16, Redis 7 and pnpm 10 (checked November 2026), so the script only sets the test password and installs the browser:

```bash
#!/bin/bash
service postgresql start && su postgres -c "psql -c \"ALTER USER postgres PASSWORD 'postgres'\"" || true
service postgresql stop || true
npx --yes playwright install --with-deps chromium || true
```

**7. Session prompts.** Run build sessions in Auto mode.

Decide:

```
/architect <feature>. Read docs/blueprint.md, docs/brief.md and docs/scope/ first. Ask me only what you can't work out yourself. End with numbered acceptance criteria and the gate id that proves them.
```

Build, in a new session:

```
/goal Spec docs/specs/<NNNN>-<feature>.md is built with /develop, proven with /check verify, covered by /test and reviewed by /check review on the `reviewer` agent (Fable 5.2) with every blocker and major fixed; /document and /sync have run; and a PR is open with auto-fix on. The transcript must show every acceptance criterion passing, `pnpm run gate <id>` exiting 0 and `pnpm run ci` exiting 0. Change no files outside the spec's build plan. Stop after 40 turns.
```

Push a number up:

```
/goal `pnpm run test:coverage` reports at least <target>% line coverage for packages/domain, and `pnpm run ci` exits 0. Add or improve tests only: never change production code to raise the number, and never skip, delete or loosen a test. Stop after 25 turns.
```

**8. Scheduled tasks.** Create each with `/schedule` or at claude.ai/code/routines.

PR babysitter, custom cron `0 9-23 * * *` (check the timezone):

```
For each open PR in this repo: if GitHub shows a merge conflict with main, merge main into the PR's branch, resolve it keeping both sides' intent, run `pnpm run ci`, and push to that branch. If CI has been red for over 30 minutes with no new commits, fix the cause and push. Never merge, approve, force-push or edit files outside the PR's spec. End with one line per PR: number, state, action taken.
```

PR review, GitHub trigger `pull_request.opened`:

```
Review the pull request that started this run. Read its spec in docs/specs/ and load production-standards. Check the diff against the acceptance criteria; look for correctness bugs, security holes and missing error states. Post at most 10 findings as inline review comments with gh, worst first, no style nits. If nothing is serious, post one comment saying so. Don't push code.
```

Nightly health, daily around 02:00:

```
On main: run `pnpm run ci` and `pnpm run gate all`. If anything is red, fix the smallest cause on a new claude/ branch and open a PR naming the failing gate. Then run /sync; if it changed files, add them to that PR or open one. End with five lines: gates green or red, PRs opened, specs flagged stale.
```

Feedback triage (optional), GitHub trigger on issues opened:

```
If the issue that started this run isn't labelled feedback, stop. Otherwise find the docs/scope/ row it belongs to, label the issue with that feature, and comment one line: duplicate of #N, bug for /debug, or needs a new spec. Change no code.
```

**9. Status loop**, on the laptop:

```
/loop 30m List my open PRs with gh: CI state, merge conflicts, unresolved review threads. One line each, worst first. Fix nothing.
```

**10. `.github/workflows/ci.yml`**, only if you have no CI yet. Use the sandbox or mocked carrier, Stripe and Shopify adapters in CI; never put real keys in a workflow.

```yaml
name: ci
on:
  pull_request:
  push:
    branches: [main]
jobs:
  ci:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:16
        env:
          POSTGRES_PASSWORD: postgres
        ports: ["5432:5432"]
        options: >-
          --health-cmd pg_isready --health-interval 5s
          --health-timeout 5s --health-retries 10
      redis:
        image: redis:7
        ports: ["6379:6379"]
        options: >-
          --health-cmd "redis-cli ping" --health-interval 5s
          --health-timeout 5s --health-retries 10
    env:
      DATABASE_URL: postgresql://postgres:postgres@localhost:5432/postgres
      REDIS_URL: redis://localhost:6379
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4   # reads the pnpm version from "packageManager" in package.json
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm run ci
```

## Hard rules and gotchas

**Only you, always:** merging to `main`, production deploys, submitting the project, adding or rotating secrets, and anything that costs money. Keep auto-merge off so a watch or auto-fix can never end in a merge.

- **`/ship` and `/steward`** run only in a terminal, never in cloud sessions. The watch ends if the session closes, you switch branches, run `/clear`, or start a `/loop` in that session, so run the status loop elsewhere. `/ship` spots secrets by file name only; check your files.
- **Auto-fix ignores merge conflicts.** The babysitter, or a "merge main" message to the session, handles them.
- **`/loop`** stops with its session, and recurring loops expire after 7 days. **Scheduled tasks** run at most hourly and draw on your plan like any session.
- **Project threads** load only the root `CLAUDE.md` and `.claude/rules/`: no repo skills, hooks, settings or `.mcp.json`. Plain cloud sessions load all of them.
- **Nested AGENTS.md files** are skipped once a root `CLAUDE.md` exists, and Project threads skip subfolder instruction files entirely. Keep one root AGENTS.md.
- **Same-name skills win.** Your `code-review` skill would replace the review `/ship` runs; rename it.
- **Cloud sessions start from a fresh clone:** no `.env`, no local MCP servers, only allowlisted hosts. Playwright fetches browsers from its own CDN; if the setup script's install fails, add that host to the allowlist.
- **No Docker in cloud sessions.** The VM has the Docker CLI, but its daemon can't start (checked November 2026), so Testcontainers can't run there. In cloud sessions, integration tests have to use the VM's Postgres and Redis through `DATABASE_URL` and `REDIS_URL`; CI and laptops can still use Testcontainers.
- **Network secrets** don't attach for every host; the docs list the exceptions. Mock the carrier, Stripe and Shopify calls in tests regardless.
- **Neon from the cloud:** test that a session can actually reach it before you rely on it. Tests don't need it.
- **Limits.** Parallel sessions use your plan in proportion. Three focused sessions beat five scattered ones.

## Sources

- Claude Code docs: [/ship and /steward](https://code.claude.com/docs/en/ship-command.md), [/code-review](https://code.claude.com/docs/en/code-review-local.md), [PR Steward instructions file](https://code.claude.com/docs/en/pr-steward-pull-requests.md), [Claude Ship plans](https://code.claude.com/docs/en/claude-ship.md)
- Claude Code docs: [cloud sessions and auto-fix](https://code.claude.com/docs/en/claude-code-on-the-web.md), [cloud environments](https://code.claude.com/docs/en/cloud-environments.md), [Projects](https://code.claude.com/docs/en/claude-projects.md), [mobile](https://code.claude.com/docs/en/mobile.md)
- Claude Code docs: [/loop](https://code.claude.com/docs/en/scheduled-tasks.md), [/goal](https://code.claude.com/docs/en/goal.md), [scheduled tasks (routines)](https://code.claude.com/docs/en/routines.md), [agent teams](https://code.claude.com/docs/en/agent-teams.md)
- Claude Code docs: [CLAUDE.md and AGENTS.md](https://code.claude.com/docs/en/memory.md), [permissions](https://code.claude.com/docs/en/permissions.md), [skills](https://code.claude.com/docs/en/skills.md), [commands](https://code.claude.com/docs/en/commands)
- JS Mastery: [workflow guide](https://jsmastery.com/workflow-guides), [skills page](https://jsmastery.com/skills), [repository](https://github.com/jsmastery-pro/skills)
