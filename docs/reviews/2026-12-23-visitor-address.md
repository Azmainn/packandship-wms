# Review, local/step17 (visitor address for the sign in limits, spec 0012), 2026-12-23

**Reviewed by**: Fable 5.2 (`claude-fable-5-2`), fresh context, no build conversation (author on Opus 5.6: both commits carry `Co-Authored-By: Claude Opus 5.6`)
**Scope**: 22 files, 2 commits, `local/step17` vs `origin/main` (`git diff origin/main...HEAD`, merge base `acb407e`). The verify file `docs/reviews/2026-12-23-visitor-address-verify.md` is staged but not committed; I read it as evidence only.
**Verdict**: Approve with nits

## Summary

The change moves every per address limit (sign in, two factor, password reset, invite preview and accept) onto one resolver, `ClientAddress`. When deployed it counts the address in Cloudflare's `CF-Connecting-IP` header, and falls back to today's counting (`req.ip`, one trusted hop) whenever that header is not exactly one valid address. The code is small, does what the spec says, and I found no blocker and no major. I found no way for a visitor to choose the counted address inside our code, and no address or header value in any log line or Sentry event the change adds.

One thing no review of this branch can settle: the whole fix rests on Cloudflare refusing or overwriting a `CF-Connecting-IP` the visitor sends, and on Render passing the header on. The spec says so plainly. If that turns out false, the deployed limits become fully choosable, which is worse than today's shared counters. Step 17 part 2 is the only proof, so AC-9 stays open and nothing should be ticked, and nothing carried to a production setup, until part 2 passes on that setup.

The minors are about the proof around the code, not the code: the new step 17 text fits free staging only, its two commands can give a false alarm on some networks, the "no address in a log" claim is checked on the logger's argument and not on the lines the image writes, and one risk the fix newly opens (IPv6 rotation) is not written down in the spec.

What I ran: `client-address.test.ts` and `env.test.ts` (36 pass), `client-address.e2e.test.ts` and `rate-limits.e2e.test.ts` (10 pass), `tsc --noEmit` for `apps/api` (clean), eslint on the changed API files (clean), `bash -n deploy/free/ci-check.sh` (clean). I did not run `ci-check.sh` (needs Docker), the full CI or the browser tests.

## Minor

### Step 17 names free staging only, so at the switch part 4 can pass by looking in the wrong place, `docs/runbooks/isolation-check.md:103` and `:122`, `docs/runbooks/deploy.md:49`
**Problem**: The runbook's own rule, in its "Which staging?" table, is that steps name the $20 setup and the table maps them to free staging. The new step 17 does the opposite: part 1 says the address "is at the top of the `pns-staging-free` page" and sets `S=https://pns-staging-free.onrender.com`, and part 4 says "open `pns-staging-free` > Logs". `deploy.md` now sends the reader to this step on the new $20 setup, where `pns-staging-free` no longer exists and the line `auth.client_address_fallback` is written by `pns-staging-api`, not by `pns-staging-web`.
**Why it matters**: A non developer at the switch has to guess. If they search the web service's log, part 4 finds nothing and "passes" while the API is in fact falling back. AC-9 asks for the same step to work right after the switch, and that run is the only live proof for the $20 layout.
**Suggested fix**: Write step 17 the way the other steps are written: `<staging>` for the address and `pns-staging-api` for the log, and let the table at the top map both to free staging (it already maps the log and the address). Or add one line to part 1 and part 4 naming the $20 service. The spec's "Step 17, new text" block needs the same edit so the two stay equal.

### Parts 1 and 2 of step 17 assume every curl call leaves from one address, `docs/runbooks/isolation-check.md:107` and `:115`
**Problem**: The 31 calls of part 1 and the one call of part 2 are separate curl runs. On a network with both IPv4 and IPv6, curl picks the family per run. If it picks IPv6 for some and IPv4 for others, the tries are split over two budgets (the IPv4 address and the IPv6 /64).
**Why it matters**: Part 1 then ends in `401` and reads as "a visitor can dodge the limit". Worse, part 2 can answer `401` although nothing is wrong, and the text for that says "a visitor can pick their own address. Tell the developers at once". The last run of this step already cost a day of guessing over mixed answers. It can only cause a false fail, never a false pass, and it needs an unlucky network, so it is minor.
**Suggested fix**: Add `-4` to both curl commands so every call uses IPv4. While there, say what to do with an answer that is neither `401`, `429` nor `403` (for example `000`, `502` or `503` while a free instance wakes up): wait a minute and paste again, and write it down if it stays.

### "No address in any log line" is proven on the logger's argument, not on the lines the image writes, `apps/api/src/auth/client-address.e2e.test.ts:52` and `deploy/free/ci-check.sh:157`
**Problem**: The AC-3 test spies on `Logger.prototype.warn` and checks the object handed to it. That is a good check of our own call. It does not look at what pino, the request logger and Better Auth's own logger actually write when the limits run. The only look at real output is the manual run in the verify file. `ci-check.sh` already has the real image, real traffic with known test addresses and the whole log in a file, and it already greps that log for passwords.
**Why it matters**: CLAUDE.md rule 12 and AC-3 ("the request log still holds no address") are the part of this change most likely to break later without anyone noticing, for example through a logging change or a Better Auth upgrade. A grep in CI would catch it; the unit level spy would not.
**Suggested fix**: In `ci-check.sh`, after the second `sign_ins`, fail when the log holds `198.51.100.`, `203.0.113.7` or `10.0.0.1`. Optionally send one sign in without `cf-connecting-ip` and require the line `auth.client_address_fallback` with `"reason":"missing"`, which also proves AC-2 and AC-3 in the real image.

### The fix removes an accidental cap and the spec does not record what replaces it for IPv6, `docs/specs/0012-visitor-address-rate-limits.md:139`
**Problem**: Until now every visitor on Render shared a few counters, so sign in tries were capped for the whole site by accident. After this change each IPv4 address and each IPv6 /64 has its own budget (AC-7, Better Auth's rule). Someone with a routed /48, which any hosting company or tunnel hands out, has 65,536 budgets of 30 sign ins per 15 minutes, and more with a bigger block.
**Why it matters**: The per email lockout (5 failures per 15 minutes) still protects one account. It does not slow trying one leaked password on each of many accounts, and that is now limited only per /64. This is true of every per address limit and is not a fault of the build, but it is a way to dodge the limit that this change newly opens on Render, and the spec's Security model and Consequences list only the Cloudflare bypass and the shared office address.
**Suggested fix**: Add it to the spec's residual risks as accepted, with the owner's say so, or note a follow up (a site wide cap per route, or a wider IPv6 group). No code change is needed in this PR.

## Nits

- `apps/api/src/auth/client-address.e2e.test.ts:105`, the "a minute later" case only passes after the case before it has logged `missing` once in the same process. Run alone (`-t`), `last` is undefined and `reportToSentry` is called, so the test fails. Make it stand alone (send one fallback first, then move the clock).
- `apps/api/src/auth/client-address.ts:33` and `:56`, the comments say the key is empty when there is no usable address. Under `NODE_ENV=test` or `development` Better Auth's `getIP` returns `127.0.0.1` in that case (checked against the installed 1.7.31), so the `|| "unknown"` branch in `invites.controller.ts:87` and Better Auth's `no-trusted-ip` bucket can't be reached by any test. Both buckets are shared and can't be chosen, so it is safe; say it in the comment.
- `apps/api/src/auth/client-address.test.ts:44`, the scan catches `.ip`, `.ips` and `remoteAddress`. It misses `req["ip"]`, `const { ip } = req`, and a direct read of `x-forwarded-for`, `x-real-ip` or `cf-connecting-ip` from the headers. Adding the three header names to the pattern is cheap and closes the likeliest way around the one place rule.
- `apps/api/src/auth/client-address.e2e.test.ts:77`, the spec's scenario says 20 fallbacks in a row write one line; the test sends six over two reasons. Same logic, thinner than promised.
- `AGENTS.md:44`, the line names `ClientAddress` but not `CLIENT_IP_SOURCE` or that staging and production refuse `forwarded`; the spec's follow up asks for both. For `/sync`.
- `apps/api/src/auth/client-address.e2e.test.ts:16`, the two spies are made in the `describe` body, which also runs when the suite is skipped, and `afterAll` does not run then. Harmless today (one file per worker); `beforeAll` is the tidier place.

## Strengths

- Fails closed in the right direction. Every odd form of the header (missing, twice, a list, a port, brackets, a zone id, junk) ends in the shared `req.ip` bucket, never in a value the visitor wrote. The e2e test proves it by reading the one row in `auth.rate_limit`, not only the status codes.
- The author caught that `net.isIP` accepts an IPv6 zone (`fe80::1%eth0`) and refuses it explicitly.
- One key for both limiters by calling Better Auth's own `getIP`, with a unit test that pins the /64 rule, the IPv4 mapped rule and that making a key of a key changes nothing. I compared 36 address forms against `net.isIP`: none that `isIP` accepts gives an empty or different key, so validation and key making can't disagree.
- The signal holds `reason` only, is throttled per reason, and reports to Sentry once per process. An attacker who could force the fallback can't flood the log.
- The boot guard works both ways: unset resolves by `DEPLOY_ENV`, `forwarded` is refused on staging and production, and neither Render file needs a new variable, so nobody can forget one.
- `ci-check.sh` is built so each run fails if the wrong source is active: 200 different Cloudflare addresses with one `X-Forwarded-For` would give 170 `429` under `forwarded`, and 40 different `X-Forwarded-For` with one Cloudflare address would give 40 `401`.
- The spec is honest about what is proven and what is not, and I checked its three code claims: Express with one hop takes the last `X-Forwarded-For` entry, Next's rewrite passes headers on and adds only `x-forwarded-host`, and the web app's server side reads call only `/api/v1/me`. All hold. Every page that calls a limited route is a client component.

## Test coverage

Test signal: configured. Per criterion:

| AC | Covered by | Gap |
| --- | --- | --- |
| 1 | unit (valid forms), e2e (own budget on reset and invite preview; `x-forwarded-for`, `true-client-ip`, `x-pns-client-ip` change nothing) | sign in and two factor run the same middleware and are covered in cloudflare mode only by `ci-check.sh` (sign in) |
| 2 | unit (missing and seven invalid forms), e2e (missing, twice, list, junk, all under Render's address) | the invite limiter's fallback is not exercised; same code path |
| 3 | e2e (one line and one report per reason, a later line without a second report) | emitted lines not checked (minor above); order dependent case (nit) |
| 4 | `env.test.ts` (defaults per environment, refusal on staging and production, bad value) | none that matters |
| 5 | `rate-limits.e2e.test.ts` unchanged cases pass, plus the ignored header case | none |
| 6 | the source scan | bracket, destructure and header reads (nit) |
| 7 | unit and e2e (/64 on reset and invite preview, IPv4 mapped) | none that matters |
| 8 | `ci-check.sh`, syntax checked only | **not run by me or by verify; first proof is the PR's CI** |
| 9 | text is in both runbooks | **open by design: the owner's run of step 17 on free staging, all four parts** |

Development mode: with `CLIENT_IP_SOURCE` unset nothing changes for sign in, two factor or reset. The invite limiter's key changes form in every mode (IPv6 by /64, IPv4 mapped as IPv4), which AC-7 asks for; old `pns-invites:` rows are simply left to expire. A local run with `NODE_ENV=production` and `DEPLOY_ENV=development` now puts a junk `X-Forwarded-For` into the shared invite bucket where it used to get its own, which is an improvement.

None of the "Rules that must never be broken" is broken. Rule 12 (no address in logs) and rule 10 (Zod at the boundary: the new setting is a Zod enum) are the two in play, and both hold. No endpoint, table, migration, ledger, status or tenant code is touched, so no new isolation, role, audit or outbox work is owed.

## What was done (23 Dec 2026)

- Minor 1: step 17 names the right service for both setups, in the runbook and the spec.
- Minor 2: both commands use `-4`, and the text says what `000`, `502` and `503` mean.
- Minor 3: `ci-check.sh` fails when an address is in the image's log, and checks the one `missing` line.
- Minor 4: recorded in the spec as an accepted tradeoff, with a decision to take before the first real client.
- Nits: all six done.
