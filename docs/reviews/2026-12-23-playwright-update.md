# Review, local/deps (Playwright 1.66, replaces Dependabot PR 86), 2026-12-23

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6: the commit carries `Co-Authored-By: Claude Opus 5.6`)
**Scope**: 3 files, 1 commit (`cf6cecf`), `local/deps` against `origin/main` (`3358711`); 33 lines added, 20 removed
**Verdict**: Approve with nits (on the condition that the `pnpm run ci` and `pnpm e2e` runs under way in this worktree come back green; I did not run them)

## Summary

The commit takes `@playwright/test` from 1.63.0 to 1.66.0 in `apps/web`, leaves `better-call` at 1.4.6 and `express` at 5.2.1, and tells Dependabot to stop offering version updates for those two. Every claim I was asked to check holds. One minor: the "move it by hand with its parent" rule now depends on a person remembering, with no check behind it. No rule in `CLAUDE.md` is touched: no app code, schema, endpoint or migration changes.

## What I checked

| Claim | Result | How |
| --- | --- | --- |
| PR 86 holds exactly these three bumps | True | GitHub REST: `apps/api/package.json` (better-call 1.4.6 to 1.4.9, express 5.2.1 to 5.3.0), `apps/web/package.json` (Playwright 1.63.0 to 1.66.0), lockfile. PR is open, by `dependabot[bot]` |
| Better Auth 1.7.31 pins better-call 1.4.6 | True | `npm view better-auth@1.7.31 dependencies.better-call` gives `1.4.6` (exact). `@better-auth/core@1.7.31` asks for `~1.4.5` as a peer. Lockfile resolves one copy, 1.4.6 |
| Installed `@nestjs/platform-express` pins express 5.2.1 | True | Lockfile has 11.2.14; `npm view @nestjs/platform-express@11.2.14 dependencies.express` gives `5.2.1` (exact). 11.2.15, the newest 11, pins 5.2.1 too. Lockfile resolves one copy |
| The API really shares these copies | True | `apps/api/src/invites/invite-accept.service.ts:154` signs the session cookie with better-call's `serializeSignedCookie` for Better Auth to read; `apps/api/src/bootstrap.ts:5` uses express's `raw` on Nest's express app. PR 86 would have given the API a second copy of each |
| Ignore rules are valid Dependabot syntax | True | File parses; both entries use `dependency-name` plus the three supported `update-types` values (GitHub's options reference, `ignore`). Both names are direct dependencies of `apps/api`, which is what version updates look at. No `target-branch`, no `versions` key |
| Security updates stay on | True for the rule | dependabot-core, `common/lib/dependabot/config/ignore_condition.rb`: for a security update only `versions` entries are applied, `update-types` are skipped. See nit 1 for the repo setting |
| Lockfile changed only for Playwright | True | Every changed line names `@playwright/test`, `playwright`, `playwright-core` or their integrity. The three integrity hashes match the registry. No `1.63.0` left in the lockfile |
| Nothing else depends on the old version | True | `next@16.5.3` asks for `^1.51.1` (optional peer), `@axe-core/playwright@4.14.1` for `playwright-core >= 1.0.0`. No Docker image, CI cache key or doc names a Playwright version; CI installs the browser from the pinned package |
| pnpm's own rules allow 1.66.0 | True | Published 10 Dec 2026, 13 days old (rule: 3 days). Node engine `>=20`, we run 24 |
| Playwright 1.64 to 1.66 breaking changes against our tests | None hit, by reading | Release notes read in full for the three versions. Our tests add cookies with an explicit `domain` and `path` or replay stored ones, read cookies without a URL, use no `devices[...]`, aria snapshots, page object classes with field initialisers, `Locator.waitForFunction`, `inert`, proxy or string `data`. Screenshots in `look.spec.ts` and `design-system.spec.ts` are written as evidence, not compared with a stored picture, so the newer Chromium (160) cannot break a baseline. The e2e run is the proof; this is only why I expect it to pass |
| `git diff --check` | Clean | |

Not run, as asked: `pnpm run ci`, `pnpm e2e`, any install.

## Minor

### 1. Nothing checks that the two pins still match their parents, `apps/api/package.json:29,31`, `.github/dependabot.yml:24-36`

**Problem**: the new rule stops Dependabot from moving `better-call` and `express` on their own, which is right. It also means that when the parent moves, the child stays. Better Auth gets its own Dependabot PRs and `@nestjs/*` comes as a group; if a new Better Auth pins better-call 1.4.9, or a new platform-express pins express 5.3.0, that PR leaves the API's own pin where it is. pnpm then installs two copies and nothing fails: typecheck, tests and the frozen install all pass.
**Why it matters**: the reason for the rule is that the API must sign cookies with the same copy Better Auth reads them with. The rule protects that today and only by a comment tomorrow. The drift would land in the sign in path, in a PR that looks like a routine bump.
**Suggested fix**: a small test (in `/test`, not here) that reads the `better-call` version from Better Auth's own `package.json` and the `express` version from `@nestjs/platform-express`'s, and fails when the API's pin differs. Add one sentence on the rule to the "Dependencies" line of `AGENTS.md` in `/sync`.

## Nits

- `.github/dependabot.yml:26`, "Security updates still come through" is true of the rule, but the repo had Dependabot alerts off on 22 Dec (`docs/reviews/2026-12-22-security-supply-chain.md`, SC-14, an owner action). I could not read the setting from this session. Until it is on, no security PR comes for any package, and `pnpm audit --prod` in CI is the only net.
- `apps/web/package.json:34`, 1.66.1 came out on 17 Dec. Taking 1.66.0 matches PR 86 and Dependabot's 7 day wait; the next weekly run will offer 1.66.1. Nothing to do.

## Strengths

- Listing all three `update-types` instead of a bare `dependency-name` is the form that leaves security updates alone, and the comment says why the rule exists and what to do instead.
- The lockfile diff is as small as it can be: three packages, three hashes, no unrelated churn.
- Leaving the two packages out is the right call, not just the cautious one: both parents pin exact versions, so PR 86 could only have produced second copies.

## Test coverage

Test signal: configured. The change adds no logic, so there is nothing new to cover; the browser tests themselves are what prove the Playwright bump, and they are being run by someone else. The one gap is Minor 1, a guard that does not exist yet.

## What was done (23 Dec 2026)

- Minor: added `apps/api/src/config/pinned-parents.test.ts` (fails when either version drifts, tried with better-call 1.4.9) and a sentence in `AGENTS.md`.
- Nits: Dependabot alerts stay an owner action (SC-14); 1.66.0 kept.
