# Review, local/sec-deploy, 2026-12-22

**Reviewed by**: Fable 5.2, fresh context, not the author (author on Opus 5.6)
**Scope**: 49 files, `93e2fa1..3af6b21` (13 commits; the base is itself in another pull request)
**Verdict**: Approve with nits. 0 blockers, 0 majors, 8 minors, 11 nits.

## Summary

The branch fixes the supply chain and deploy findings SC-1, 2, 4 to 11, 13, 15 and 16 of `2026-12-22-security-supply-chain.md`. The fixes do what they claim: the paid launcher now leaves no owner login in the running API, Postgres receives password verifiers only, a production start must name its `DEPLOY_ENV`, and the Blueprint check denies by default. I found no broken rule from `CLAUDE.md` and nothing lost in the rebase. The open points are hardening: the new redaction patterns are slow on some inputs and miss some shapes, a role password with `%41` in it passes the new rule and then cannot log in, and three assumptions about Render (forwarded addresses, build arguments from an env group, Dependabot with the new pnpm rules) cannot be proven before the first real deploy.

How to read the evidence: **ran** = I executed it here and saw the result; **read** = traced in source. Scratch scripts were in `/tmp/claude-0/s/561566714179/scratchpad/rev/` (may be cleared). No verify file exists for this work (`2026-12-22-security-deploy-fixes-verify.md`); the only record of what ran is the "Fixed" table in the audit file.

## Answers to the eight questions

**1. `process.execve` in `launch.ts`.** Sound.
- No owner login is left (**ran**, Node 24.24.0, clean environment): after the hand over `/proc/self/environ` and `process.env` hold neither the owner URL nor a role password. `launch.test.ts` checks the same for every `DEPLOY_ONLY_VARS` name and passes.
- Signals, exit codes, start order (**ran**): same process id before and after; `SIGTERM` reaches the API's own handler (exit 0); with no handler the process ends with 143; an exit code of 7 from the API is the launcher's exit code; `--max-old-space-size` is passed on; output through a pipe works. `main.ts` is unchanged, so Sentry still starts first.
- `execve` missing (**ran**, simulated): `TypeError: process.execve is not a function`, exit 1, no value printed. Node 22.24 and 24.24 both have it.
- `execve` fails (**ran**, with a missing and a non executable target): Node does not throw. It prints a native stack trace and aborts (`SIGABRT`, exit 134). A `try/catch` cannot catch it. With `process.execPath` as the target this needs an environment too large for the kernel or no memory. A missing `dist/main.js` is different: the hand over succeeds and the new process ends with "Cannot find module", exit 1.
- Not provable here: that Render starts the image's `CMD` as process 1 with no wrapper of the same user that keeps the full environment. One look at `/proc/1/cmdline` in a Render shell on the paid service settles it.

**2. `X-Forwarded-For`.** A stranger cannot choose a bucket on Render, if Render's proxy adds the address it saw to the header, which every such proxy does. What is not proven is which address the API ends up counting. See Minor 5.
- **Read**: every limit uses Express `req.ip` (`bootstrap.ts:18,42`, `invites.controller.ts:94`; Better Auth reads only our own header, `auth.ts:323`). With `TRUST_PROXY=1` that is the last entry of the header. Next 16.5.3 forwards the header unchanged and adds nothing (`proxy-request.js`: no `xfwd`; `base-server.js:620` only fills it when absent). So the API counts whatever the hop in front of the web app wrote last.
- In CI nothing stands in front of the web app, so the test's own header is the last entry. That is why the load test gets 200 buckets. It shows that whoever talks to the web app directly controls the bucket.
- Free single container: the only way to the web app is Render's proxy (a free web service takes no private network traffic), and the API listens on `127.0.0.1`. A header sent by a stranger sits to the left of what Render appends and is ignored.
- Paid: the same through Render's proxy. The web service and the private API can also be reached by other services in the same Render workspace over the private network, and such a caller can set the header freely. Those are the owner's own services, not strangers.

**3. Env rules against the two Blueprints.** Neither start is stopped (**ran**: both files parsed, every variable filled the way Render fills it plus `RENDER=true`, then run through the built `predeployEnvSchema`, `freeStartEnvSchema`, `handOverEnv` and `validateApiEnv`).
- Paid: pre deploy accepted; API accepted with `WEB_ORIGIN` typed as https and `BETTER_AUTH_URL`, `SENTRY_DSN` left blank. `WEB_ORIGIN` not typed yet is refused as before; typed as `http://` is now refused, with a clear message.
- Free: start step accepted; `WEB_ORIGIN` comes from `RENDER_EXTERNAL_URL` (https); the API under `start.sh` accepted; nothing deploy only is handed over.
- No variable is newly required that the files do not set. Generated values are base64, so they pass the ASCII rule.
- One thing is unproven: the paid web build. See Minor 7.

**4. `redact.ts`.** Works for the audit's cases; details in Minors 1 to 3.
- First admin link: still readable. `auth-cli` writes it with `process.stdout.write`, outside the logger, and the fragment is `#t=`, which no pattern matches. The mail log line keeps its link too (**ran**, with an `onrender.com` address and with `localhost:3100`).
- Cyclic object: `redact` throws `RangeError` (**ran**). Not reachable today: the only caller passes the result of `JSON.parse`, and a throw falls back to text redaction of the line.
- Outside this diff, found while measuring: the older email pattern in `scrub.ts:1` also turns stack frames under `.pnpm/@scope+name@version/…` into `[email]`, so the file name of a frame is lost (**ran**).

**5. SCRAM verifiers.** Correct (**ran** on my own PostgreSQL 16.16 cluster on port 5477, since removed; the shared one was not touched).
- Stored value starts `SCRAM-SHA-256$4096:`; `pns_app` logs in through node-pg and through `psql` (libpq); a wrong password is refused.
- A failing `ALTER ROLE` (owner without `CREATEROLE`): the server log holds the verifier only, the thrown error holds no password.
- Passwords with quotes, a backslash, `$`, spaces, `:@/?#`: fine.
- Not plain ASCII: the env rule refuses them. That is right: with characters that Postgres normalises (`ª`, a no-break space, a soft hyphen) neither node-pg nor `psql` could log in against our verifier (**ran**, calling `setupRoles` directly). `setupRoles` itself does not check (nit).
- `%41` inside a password: Minor 4.
- Not provable here: that Render's Postgres accepts a ready-made verifier (a host can forbid it).

**6. Checks that could pass while checking nothing.**
- `.dockerignore` check (**ran**): passes; fails on the old file naming the three nested files; fails with "nothing was copied" when the ignore file hides everything. Sound.
- CI `/proc` step for the paid image (**read**): finds the process by `dist/main.js` in its command line and requires `DATABASE_URL` as `pns_app` first, so it cannot look in the wrong place. Sound.
- CI tool check (**read**): requires `better-auth@` in the listing first. Sound, for the six names it knows.
- Blueprint rules (**ran**): deny by default works, also in env groups and through a YAML merge key. Gaps in Minor 6 and the nits.

**7. pnpm settings.** Valid for pnpm 12.30.1 (**read** in its changelog, **ran** in a scratch copy).
- Frozen install passes: "Lockfile passes supply-chain policies". A forced re-resolve changes neither the lockfile nor `pnpm-workspace.yaml`.
- The three exact exceptions are exactly the three entries that would fail without them (**ran**): `tinyexec@1.6.0` until 22 Dec 17:00 UTC, the two TanStack packages until 23 Dec 19:13 UTC. The comment's date is right.
- With an explicit `minimumReleaseAge`, pnpm 12 is strict: it fails instead of quietly adding exceptions.
- `overrides` with `"-"` do remove optional peers: the API's production set is 261 packages with no Next.js, Vitest, esbuild, Playwright or drizzle-kit (**ran**, `pnpm list --prod`).
- `skills.dirs: []` is the one value pnpm accepts in a project file; `pnpm permissions list` shows the TanStack skill as denied.
- `packageManager` hash equals the npm registry's for `pnpm@12.30.1` (**ran**).
- Dependabot: Minor 8.

**8. The rebase.** Nothing lost (**ran**).
- A trial merge of the old tip `19d4a29` with the new base gives a tree identical to `HEAD` outside the conflicted files.
- Each conflict, read side by side: both sides kept (`package.json` has `test:scripts` and `knip`; `env.ts` has the unexported schema and the new rules; `apps/web/Dockerfile` copies `public/` once, without `--chown`; `global-setup.ts` uses the new standalone start plus `DEPLOY_ENV`; `ci-check.sh` keeps the base's failed start check). The test "tests are silent unless LOG_LEVEL is set" was deleted by the base, not by the rebase.
- Lockfile: the removed `spikes/better-auth-argon2` importer is the base's deletion; the lockfile matches the manifests.
- Two leftovers from merging by hand are in the nits (`.env.example`, `AGENTS.md:53`).

## Minor

### 1. Redaction patterns are slow on long unbroken text, `apps/api/src/observability/redact.ts:11,13,24`
**Problem**: `NAMED_VALUE` and `URL_LOGIN` take time that grows with the square of the length on text without spaces. They also run before `scrubText` cuts the query parameters of a failed query, so they scan text that is thrown away a moment later.
**Evidence (ran)**: a 16 KB request path of `a-a-a-…` costs 271 ms per log line (120 ms before this branch, from the older email pattern). A failed query whose parameter is 256 KB of ids joined by `-` costs 10 seconds (0.8 ms before). Compact JSON and comma separated values stay under 4 ms.
**Why it matters**: the request path is chosen by the caller and logged for every request, and the work blocks the API's one thread. On the free plan's 0.1 CPU one such request stalls the API for seconds. Half of the path cost was there before; the failed query case is new.
**Suggested fix**: cut the query parameters first; bound the name part of `NAMED_VALUE` (a short fixed maximum instead of `*`); scan at most a fixed length of any one string and mark the rest as cut. Add a test with a time limit.

### 2. Shapes the redaction still lets through, `apps/api/src/observability/redact.ts:6-14`
**Problem (ran)**: written to the log unchanged:
- text: `Authorization: Bearer <token>`, `set-cookie: sid=<value>`, `password: <value>`, `{"password":"<value>"}` inside a string, `token = <value>` with spaces, `token="<value with a space>"`, `user:password@host` without `://`, a URL password that holds a space;
- a URL password with a raw `@` loses only its first part: `postgresql://pns_app:p@ss@db` becomes `postgresql://[redacted]@ss@db`;
- field names: `key`, `otp`, `code`, `session`, `sessionId`, `jwt`, `auth`, `passphrase`, `recoveryCode`, `card`, and customer fields `name`, `first_name`, `last_name`, `company`, `city`, `zip`, `street`, `address`. Shopify's `shipping_address` block keeps name, city and zip.
**Why it matters**: rule 12 (never log secrets or PII). This is the second line, behind "never log a body or header", so nothing leaks today. Phase 1 starts with Shopify and Stripe payloads.
**Suggested fix**: add the header and `name: value` text shapes, quoted values, and the missing field names (at least the Shopify address fields) before the first integration code; add each as a test case.

### 3. Redaction hides things operators need, `apps/api/src/observability/redact.ts:11,33`
**Problem (ran)**: `URL_LOGIN` treats `host:port/…` as `user:password` when an `@` comes later in the same word: `GET http://localhost:4000/api/v1/users/x@y.z failed` becomes `GET http://[redacted]@y.z failed`, and a mail log link on a local port would lose its address if the token ever held an `@`. Field name matching also replaces flags and counts: `emailVerified: true`, `tokenCount: 3`, `totpEnabled`, `hasPassword`, `shipToCount`, `credentialId`, `authorizationStatus` all become `[redacted]`.
**Why it matters**: an error about an outgoing call loses the host and path that explain it; flags that carry no secret disappear.
**Suggested fix**: let the password part of `URL_LOGIN` stop at `/`, `?` or `#` unless the text before the `@` cannot be a port and path; pass booleans and `null` through unredacted.

### 4. A role password with `%` and two hex digits passes the rule, then the API cannot log in, `packages/shared/src/env.ts:75`, `packages/db/src/roles.ts:63`
**Problem**: `urlForRole` sets the password through `URL`, which leaves `%41` as it is; the pg driver then decodes it to `A`. The verifier was made from the real text.
**Evidence (ran, PostgreSQL 16.16)**: with `percent%41pass-word-16`, `psql` logs in and node-pg through `urlForRole` gets "password authentication failed". `predeployEnvSchema` accepts the value.
**Why it matters**: the pre deploy step succeeds and the new API then never starts. Render's generated values hold no `%`, so this needs a value typed by hand, which the runbook asks for in one case (`DATABASE_AUTH_PASSWORD` on an existing env group). The new runbook line "letters, digits and signs of an English keyboard" (`deploy.md:118`) promises more than is true.
**Suggested fix**: encode the password in `urlForRole` before setting it, or refuse `%` in `rolePasswordSchema`. One test with `%41`.

### 5. `TRUST_PROXY` is fixed at 1 on an unchecked belief about Render, `apps/api/src/config/env.ts:81`, `deploy/free/ci-check.sh:124`
**Problem**: with 1, the API counts the last address in `X-Forwarded-For`. Whether that is the visitor depends on how many addresses Render's own chain (its edge, then its load balancer) appends. The audit listed this as not checked; the branch then made any other value a refused start, and the check's comment states Render's behaviour as fact.
**Why it matters**: if Render appends more than one address, every visitor behind the same edge address shares one bucket: 30 wrong sign ins or 10 invite requests by anyone lock the others out, and the right setting cannot be given without a code change. If Render ever passes a visitor's header through as the last entry, a visitor chooses the bucket. Neither can be seen from CI.
**Suggested fix**: on the first staging deploy, send 31 wrong sign ins from one machine, each with a different made up `X-Forwarded-For`; the 31st must get `429`. Then repeat from a second network and expect no `429`. Write the result in `docs/runbooks/isolation-check.md`. If the count differs, raise the cap to the measured number.

### 6. Nothing stops a start that skips the launcher, `scripts/render-yaml-rules.mjs:55`, `apps/api/src/main.ts:13`
**Problem (ran)**: a Blueprint with `dockerCommand: node dist/main.js` on the API (paid) or on the free service passes the rule check; Render would then start the API with the owner login in its environment. CI proves the image's own `CMD` only. The API has no check of its own.
**Why it matters**: AC-5 holds only while the start command stays the launcher, and nothing fails when that changes.
**Suggested fix**: refuse `dockerCommand` in both Blueprints, and have the API refuse to start when any `DEPLOY_ONLY_VARS` name is in its environment (next to the existing database user check).

### 7. The paid web build now needs `DEPLOY_ENV` as a build argument, unproven, `apps/web/Dockerfile:11`, `render.yaml:130`
**Problem**: the fallback to `staging` is gone, as SC-2 asks. The value now has to reach the build from the `pns-staging-shared` env group. Render's docs (read today) say a service's environment variables become build arguments; they do not say whether variables linked from a group do.
**Why it matters**: if they do not, the first paid web build fails with `DEPLOY_ENV: missing`. It fails loudly and before anything runs, so the cost is a confused first deploy.
**Suggested fix**: note it in `deploy.md` section 1 with the remedy (set `DEPLOY_ENV` on the web service itself), or set it there now.

### 8. Dependabot with the new pnpm rules is untried, `pnpm-workspace.yaml:29-34`, `AGENTS.md`
**Problem**: three cases will need a person, and only the first is written down.
- A security update younger than 3 days: refused by design; the fix is `minimumReleaseAgeExclude` (documented).
- A new version published with less proof of origin than the one before: pnpm refuses an exact version, and Dependabot asks for exact versions. The fix is `trustPolicyExclude`, which no document names.
- A direct dependency old enough for Dependabot's 7 days whose newest transitive dependency is younger than 3: strict mode fails the update until it ages.
Also unproven: that GitHub accepts `cooldown` on the `docker` and `github-actions` blocks. A file GitHub rejects stops all updates.
**Suggested fix**: add `trustPolicyExclude` to the AGENTS.md line; after merge, look at the Dependabot tab once for a config error and at the next weekly run.

## Nits

- `apps/api/src/deploy/launch.ts:8`: no guard before `process.execve!`. A one line check with a fixed message would be clearer than a `TypeError`, and the comment could say that a failed `execve` aborts (exit 134) instead of throwing. It also passes `process.execArgv` on, so a launcher ever started with `--env-file` would load the owner login again.
- `.env.example:3-7`: `DEPLOY_ENV` is explained twice, once set and once commented out (both sides of the rebase).
- `AGENTS.md:53`: "pnpm refuses packages published in the last day, so don't add exclusions" contradicts the new line under "Review and merge" (3 days, exclusions for urgent fixes).
- `packages/db/src/roles.ts:15`: the comment says the password must be ASCII; `setupRoles` does not check, only its two env schemas do.
- `scripts/render-yaml-rules.mjs:56`: the free rules apply by file name; the same file under another name passes with a paid plan (**ran**). The unit test covers only the plan rule. The paid file has no rule that the database stays closed (`ipAllowList: []`, AC-1).
- `scripts/render-yaml-rules.mjs:15`: a URL password that holds a `/` is not seen.
- `.github/workflows/ci.yml:137`, `deploy/free/ci-check.sh:49`: the tool check knows six names. Better Auth has more optional peers (Prisma, MongoDB, Vue, Svelte, Solid); adding one to the workspace would bring it into the image unseen.
- `pnpm-workspace.yaml:12-17`: the overrides apply to the whole workspace. If the web app ever imports `better-auth/react`, it gets no `react` peer. Say so in the comment.
- `pnpm-workspace.yaml:30`: the three exceptions are stale from 23 Dec 19:13 UTC; remove them then, and raise the wait to 7 days after 27 Dec as planned.
- `apps/api/src/observability/redact.ts:13`: the log mail link survives only because its fragment is `#t=`. A later mail kind with `?token=` (Better Auth's own default) would lose its link on staging. The test at `logging.test.ts:143` pins the current shape only.
- `scripts/check-docker-context.sh:6`: the temporary folder is never removed.

## Strengths

- `launch.test.ts` runs the real launcher and reads `/proc/self/environ` from inside the stand in API; the CI step for the paid image reads it from the runner and first proves it looks at the right process.
- `roles.test.ts` reads every statement sent, logs in as all three roles and checks that a wrong password is refused, so a local "trust everyone" setup cannot fake a pass.
- The Blueprint check was turned from a list of secret names to a short list of plain settings; the error never prints the value.
- `deployEnvGiven` checks the raw values, so a schema default cannot hide a missing `DEPLOY_ENV`; all three apps and the pre deploy step are covered by tests.
- The `.dockerignore` check builds from made up files and has its own "nothing was copied" guard.
- Overrides instead of a `.pnpmfile.cjs` keeps the lockfile reproducible by tools that skip hooks, and the lockfile records them.

## Test coverage

New logic is covered: launcher (2 tests), `urlForRole` and `setupRoles` (2, one against Postgres), `DEPLOY_ENV` rules (shared, API, web, pre deploy), deployed rules for rate limits, `TEST`, proxy hops and https, role password rule, redaction (2), Sentry tags, private key refusal, Blueprint rules (5). **Ran** here on Node 24.24: 7 API test files, 48 tests, pass; `pnpm test:scripts`, 5 pass; `scripts/check-docker-context.sh`, pass and red on the old file. I did not rerun the whole `pnpm run ci` or `pnpm e2e`.

Not covered by a test: the cases in Minors 1 to 4, and the free Blueprint rules other than the plan.

**Unproven until CI** (a Docker build here stops at Corepack's download of pnpm, because this session's network inspection is not trusted inside the build):
- the three real images: contents, the tool check, file rights of the web files, `pg_dump` 16 installed through the committed key;
- the paid image's `/proc` step and `deploy/free/ci-check.sh` on the real image (the author ran both on a stand in).

Proven here for the build inputs: the `# syntax` digest equals Docker Hub's digest for `docker/dockerfile:1.29.0` and BuildKit loaded it; the base image digest pulls; the committed key's fingerprint is `B97B 0AFC AA1A 47F0 44F2 44A0 7FCC 7D46 ACCC 4CF8`, one RSA 4096 key that never expires. That the key verifies the live repository could not be checked (the host is closed to this session).

**Unproven until the first Render deploy**: the forwarded address chain (Minor 5), whether process 1 is our `node` (question 1), build arguments from an env group (Minor 7), Render's Postgres taking a ready-made verifier (question 5), Dependabot (Minor 8).

Reviewed by Fable 5.2.

## What was done with the findings (22 Dec 2026)

- **1 to 3 (redaction)**: rewritten with length limits, query values cut first, more text shapes and field names; flags stay readable. New `redact.test.ts`. Left: a field called only `name` or `key` is kept, because logs use both for other things.
- **4**: `urlForRole` encodes the password; a test reads one with `%41` back through pg.
- **5**: a check on staging, step 17 of `docs/runbooks/isolation-check.md`.
- **6**: no `dockerCommand` in a Blueprint, and a deployed API refuses to start while it holds a deploy only variable.
- **7**: `DEPLOY_ENV` is set on the web service itself.
- **8**: `trustPolicyExclude` is in `AGENTS.md`. Look at the Dependabot tab once after the merge.
- **Greptile**: a database password that starts with digits and a `/` was taken for a port; fixed with a test.
- **Nits fixed**: the `execve` guard, `.env.example`, the old line in `AGENTS.md`. The others are left; the three pnpm exceptions go after 23 Dec.
