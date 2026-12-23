# 0012. Visitor address for the per address limits

**Date**: 2026-12-23
**Status**: In Progress (owner approved, 23 Dec 2026)

Corrects one statement in specs [0001](0001-stack-architecture/index.md), [0004](0004-authentication-mfa/index.md) and [0007](0007-environments-deploy-pipeline/index.md) (each now points here). Unblocks feature 10, slice 4 in `docs/scope/foundation.md` (spec 0009, AC-19). Tier GA. Every file it touches is a two key path (auth, deploys, CI), so the PR needs both approvals.

## Summary

The sign in limit and the invite limit count tries per visitor address. On Render they count the wrong address: one of a few addresses that belong to Render itself, so all visitors share a handful of counters and step 17 of the isolation check failed. This spec makes the API read the visitor's address from the header that Cloudflare (the network Render puts in front of every app) sets itself, and fall back to today's safe but shared counting whenever that header is missing or odd. It is one small build slice with no database change and no new package.

## Context

**What went wrong.** On free staging, 31 wrong sign ins that each claimed another address gave `401` mixed with `429`, and a phone on another network was refused, then let in after a few tries. So several visitors share a few counters. A few wrong sign ins from anyone can then refuse everyone for 15 minutes.

**What is proven and what is not.**

| Fact | How sure |
|---|---|
| Express with `trust proxy` 1 counts the last entry of `X-Forwarded-For` (the list of addresses a request passed through) | Proven: read in the installed `proxy-addr` 2.0.8 |
| The web app's `/api` rewrite passes every header on unchanged and adds only `x-forwarded-host` | Proven: read in the installed Next 16.5.3 |
| Only two places read the address: `bootstrap.ts` (feeds Better Auth through `x-pns-client-ip`) and the invite limiter in `invites.controller.ts` | Proven: searched `apps/api/src` |
| Better Auth groups IPv6 addresses by /64 (one home or phone line) and turns an IPv4 mapped address into IPv4. Our invite limiter does neither | Proven: read in the installed Better Auth 1.7.31 and in `ip-limit.ts` |
| Server side page reads (`apps/web/lib/server-api.ts`) send only the cookie and call no limited route | Proven: read |
| Render's edge adds two addresses after the visitor's: a Cloudflare one, then an internal `10.x` one. It also passes `CF-Connecting-IP` holding the visitor's address | **Not proven on our deployment.** Seen on other people's Render services (the two GitHub pages in References) |
| Cloudflare refuses a request that brings its own `CF-Connecting-IP` (403, error 1000) | **Not proven on our deployment.** Reported by the same demo, and stated in Cloudflare's docs, which could not be opened from the writing session |
| Every public request to a Render web service passes Cloudflare | **Not stated as a promise.** Render's docs say only that Cloudflare protects every app "behind the scenes" |

The likely cause follows from the first row and the sixth: we count the internal `10.x` address, and Render has a handful of those. The $20 layout in `render.yaml` uses the same edge and the same setting, so it would fail the same way.

**Forces.** A visitor must never be able to choose the address a limit counts. The fix may not rest on a guess about Render, because Render documents nothing here. It must work the same in the free and the $20 layout, and leave local development, CI and the tests simple. No address may reach a log (CLAUDE.md rule 12).

## Requirements

**User stories**:
- As a person signing in, I want my own tries counted, so that someone else's wrong passwords never refuse me.
- As the owner, I want the limits to hold against someone who fakes an address, so that password guessing stays slow.
- As a developer, I want to hear about it when the address can't be read, so that a change at Render does not go unseen.

**Acceptance criteria**:
- **AC-1**: When the source is `cloudflare`, the address every per address limit counts is the value of the `CF-Connecting-IP` header, when that header arrives as one line holding exactly one valid IPv4 or IPv6 address. An `X-Forwarded-For`, `True-Client-IP` or `x-pns-client-ip` the visitor sends never changes it.
- **AC-2**: When that header is missing, arrives twice, holds a list or holds anything that is not one valid address, the request is still served and still limited, counted under `req.ip` with one trusted hop (what we count today). It is never counted under a value the visitor wrote.
- **AC-3**: Each such fallback writes a warn log line `auth.client_address_fallback` with only `reason` (`missing` or `invalid`), at most once a minute per reason, and one Sentry event per process per reason when Sentry is on. Neither holds an address or a header value. The request log still holds no address.
- **AC-4**: `CLIENT_IP_SOURCE` is `forwarded` or `cloudflare`. Unset, it is `cloudflare` when `DEPLOY_ENV` is `staging` or `production` and `forwarded` in `development`. `forwarded` on staging or production stops the boot with `CLIENT_IP_SOURCE: must be cloudflare when deployed`. The `TRUST_PROXY` rules stay as they are (1 when deployed).
- **AC-5**: With `forwarded` nothing changes: the address is `req.ip` by `TRUST_PROXY`, a `CF-Connecting-IP` header is ignored, and the existing cases of `rate-limits.e2e.test.ts` pass unchanged.
- **AC-6**: One piece of code decides the address: `ClientAddress` in `apps/api/src/auth/client-address.ts`. `bootstrap.ts` and the invite limiter both use it, and a test fails when `.ip` of a request is read anywhere else in `apps/api/src`.
- **AC-7**: Both limiters count the same key. Two IPv6 addresses in one /64 share one budget on sign in, password reset and invite preview and accept; another /64 has its own. An IPv4 mapped IPv6 address counts as its IPv4.
- **AC-8**: `deploy/free/ci-check.sh`, which runs the image the way staging does, proves it: 200 sign ins with 200 different `cf-connecting-ip` values all answer `401`; 40 sign ins with one `cf-connecting-ip` value and 40 different `x-forwarded-for` values answer `401` 30 times, then `429` 10 times.
- **AC-9**: Step 17 of `docs/runbooks/isolation-check.md` is replaced by the text in "Step 17, new text" below, and `docs/runbooks/deploy.md` asks for the same step right after the switch to the $20 setup. The fix is done when the owner's run of step 17 on free staging passes all four parts and is recorded in `docs/reviews/`.

## Options considered

### Option 1: Read Cloudflare's own header, fall back to today's counting

Take the address from `CF-Connecting-IP`. If it is not exactly one valid address, count as today and raise a signal.

**Pros**:
- Cloudflare sets the header itself and refuses a request that brings a copy, so the visitor has no say.
- Does not depend on how many addresses Render adds, now or later.
- Small: one resolver, one optional setting, no list to maintain.

**Cons**:
- Rests on Render passing the header on and on no public way around Cloudflare. Neither is written down by Render.
- Ties the deployed app to a Cloudflare edge; another host needs another source value.

### Option 2: Walk `X-Forwarded-For` from the right, skipping known proxies

Skip private addresses and exactly one Cloudflare address, take the next one.

**Pros**:
- Catches a request that came around Cloudflare (its sender's real address is then the one counted).
- Uses only the header Express already reads.

**Cons**:
- Needs Cloudflare's 22 public address ranges in our code. They change, and a stale list quietly collapses the limits again.
- More code and more cases for the same result on every normal request.

### Option 3: Trust three hops instead of one (`TRUST_PROXY=3`)

**Pros**:
- A one line change that is right for the chain seen today.

**Cons**:
- If Render ever adds one address fewer, the counted entry is one the visitor wrote, and nothing tells us. It fails open.
- Rests entirely on the unproven chain shape.

## Decision

**Chosen option**: Option 1: Read Cloudflare's own header, fall back to today's counting.

When deployed, the API counts the address in `CF-Connecting-IP`; when that header is not exactly one valid address it counts as today and says so, and step 17 proves the result on staging.

## Rationale

The one thing that must never happen is a visitor choosing the counted address. Option 3 can do exactly that after a change at Render. Option 2 is safe but pays for it with a list that goes stale. Option 1 has two outcomes only: the header is there and limits are per visitor, or it is not and we are back to today's counting, which is shared but can't be chosen. So the code stays right whatever Render really sends, which matters because the chain shape is not proven on our deployment.

The one case the code can't see is a request that reaches the app with a `CF-Connecting-IP` the sender wrote. Part 2 of the new step 17 tests exactly that on staging, on every run. Even then the per email lockout of spec 0004 still holds. If part 2 ever fails, the limits can be dodged, which is worse than sharing them: nothing goes to production until it passes there.

The setting defaults by `DEPLOY_ENV`, so neither Render file changes and nobody can forget a variable. Refusing `forwarded` when deployed is the boot time guard.

## Feature design

**Data model sketch**: no change, no migration. Old `auth.rate_limit` rows keyed by Render's addresses expire by themselves. From the deploy on, `auth.session.ip_address` holds the visitor's address (IPv6 as its /64), which is what spec 0004 meant.

**How the address is resolved** (`ClientAddress.of(req)`, called only for `/api/auth/*` in `bootstrap.ts` and for `POST /api/v1/invites/preview` and `/accept`):

1. Source `forwarded`: the address is `req.ip`. Stop.
2. Source `cloudflare`: read `req.headers["cf-connecting-ip"]`. Node joins a header sent twice with a comma, so that case fails the next check.
   - Missing or empty: use `req.ip`, signal `missing`.
   - After trimming, `net.isIP` says it is one IPv4 or IPv6 address: use it.
   - Anything else (a list, a port, brackets, a zone id, junk): use `req.ip`, signal `invalid`.
3. Make the key from the address with Better Auth's own `getIP` (exported from `better-auth/api`), so both limiters group alike. If that export proves awkward to call, a small helper of our own with the same two rules (IPv6 to /64, IPv4 mapped to IPv4) is fine.
4. `bootstrap.ts` writes the key into `x-pns-client-ip` (replacing any copy the visitor sent, as now). The invite limiter uses `pns-invites:` plus the key, or `unknown` when there is none, as now.

**API surface**: no new route and no changed answer. Three places change what they count:

| Route | Limit (unchanged) | Counted under |
|---|---|---|
| `/api/auth/sign-in/email`, `/api/auth/two-factor/*` | 30 per 15 minutes | the resolved key |
| `/api/auth/request-password-reset` | 5 per hour | the resolved key |
| `POST /api/v1/invites/preview`, `/accept` | 10 per 15 minutes, shared | the resolved key (new: /64 grouping) |

**Value sourcing**:

| Action | Value | Source |
|---|---|---|
| any limited request | source | `CLIENT_IP_SOURCE`, else from `DEPLOY_ENV` (AC-4) |
| any limited request | visitor address | `CF-Connecting-IP` when valid, else `req.ip` (Express `trust proxy` = `TRUST_PROXY`) |
| any limited request | limit key | the address through Better Auth's `getIP`; none gives Better Auth's `no-trusted-ip` bucket and our `unknown` |
| fallback | `reason` | `missing` or `invalid`, from step 2 above |
| sign in | `auth.session.ip_address` | Better Auth, from `x-pns-client-ip` |

**Key invariants**:
- A value the visitor can write never becomes the counted address.
- `.ip` of a request is read in `client-address.ts` only.
- No address and no header value in any log line or Sentry event.
- A route with a per address limit is called from the browser only, never from a server side page read, because those carry no visitor address.

**Security model**: these routes are public, and who may call them does not change. Residual risk, accepted: someone who found a way to reach the service around Render's Cloudflare edge could choose the counted address. Render's docs do not rule that out in words. The per email lockout still holds, and step 17 part 2 checks the normal door.

**Configuration required**:
- `CLIENT_IP_SOURCE` (API, optional): `forwarded` or `cloudflare`. Not written into `render.yaml` or `render.free.yaml`; documented as a commented line in `.env.example`. Only `client-address.e2e.test.ts` sets it.

**Critical test scenarios**:
- Happy path: with `cloudflare`, five resets from one header address pass, the sixth is `429`, and another header address still passes, verifies **AC-1**
- Spoofing: with the same header address, a new `x-forwarded-for`, `true-client-ip` and `x-pns-client-ip` on every try still ends in `429`, verifies **AC-1**
- Fallback: no header, the header twice, a list and junk are all counted under `req.ip` and each writes one line with the right reason and no address, verifies **AC-2**, **AC-3**
- Throttle: 20 fallbacks in a row write one line, verifies **AC-3**
- Settings: unset on staging resolves to `cloudflare`; `forwarded` on staging refuses to boot; unset in development resolves to `forwarded`, verifies **AC-4**
- Unchanged path: `rate-limits.e2e.test.ts` as it is, plus one case where a `cf-connecting-ip` header is ignored, verifies **AC-5**
- One place: the source scan test, verifies **AC-6**
- IPv6: two addresses in one /64 share the budget on reset and on invite preview; a third in another /64 passes; `::ffff:198.51.100.9` and `198.51.100.9` share, verifies **AC-7**
- Image: the two `ci-check.sh` runs, verifies **AC-8**

**Step 17, new text** (for `docs/runbooks/isolation-check.md`; the address shown is free staging's, from `docs/runbooks/staging-free.md`):

> **17. Do this last: it blocks sign in from your network for 15 minutes.** It has four parts.
>
> **Part 1.** Paste this in a terminal (Git Bash on Windows). Put your own staging address in the first line: it is at the top of the web service's page in Render (`pns-staging-free`, or `pns-staging-web` on the $20 setup) and ends in `onrender.com`. It tries 31 wrong sign ins, each pretending to come from another place.
>
> ```bash
> S=https://pns-staging-free.onrender.com
> for i in $(seq 31); do curl -4 -s -o /dev/null -w '%{http_code} ' -H "x-forwarded-for: 198.51.100.$i" -H "true-client-ip: 198.51.100.$i" -H "origin: $S" -H 'sec-fetch-site: same-origin' -H 'content-type: application/json' -d "{\"email\":\"nobody$i@example.com\",\"password\":\"a wrong password\"}" "$S/api/auth/sign-in/email"; done; echo
> ```
>
> **Pass:** a row of `401`, then `429` to the end. The last answer is `429` and no `401` comes after a `429`. (Your own sign ins in the last 15 minutes count too, so the first `429` may come a little early.) **Fail:** the last answer is `401`, or `401` and `429` are mixed. **Neither:** `000`, `502` or `503` means the site was asleep or the connection dropped. Open the site in the browser, wait 15 minutes and start step 17 again.
>
> **Part 2.** Straight after, paste this in the same terminal. It pretends to be Cloudflare.
>
> ```bash
> curl -4 -s -o /dev/null -w '%{http_code}\n' -H "cf-connecting-ip: 198.51.100.200" -H "origin: $S" -H 'sec-fetch-site: same-origin' -H 'content-type: application/json' -d '{"email":"nobody200@example.com","password":"a wrong password"}' "$S/api/auth/sign-in/email"
> ```
>
> **Pass:** `403` or `429`. **Fail:** `401`, which means a visitor can pick their own address. Tell the developers at once.
>
> **Part 3.** Straight away, sign in on your phone **with wifi off**, with your own account. Type the password with care. **Pass:** it works on the first try. **Fail:** "too many attempts". If you mistyped the password, write that in the notes, because a wrong password is counted on the account, not on the address.
>
> **Part 4.** In Render open the service that runs the API (`pns-staging-free`, or `pns-staging-api` on the $20 setup) > **Logs** and search for `client_address_fallback`. **Pass:** nothing found since this version went live.
>
> All four parts must pass (spec 0012).

## Build plan

One slice, one PR. Order: the thread first (resolver, wiring, one e2e test), then the proofs around it.

1. [x] `CLIENT_IP_SOURCE` in `apps/api/src/config/env.ts` with the default and the refusal, and its unit tests in `env.test.ts`, satisfies **AC-4**
2. [x] `apps/api/src/auth/client-address.ts`: the pure resolver, the `ClientAddress` provider (resolve, make the key, throttled signal through the logger and `reportToSentry`), with unit tests, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-7**
3. [x] Use it in `bootstrap.ts` and in `invites.controller.ts`; add the source scan test, satisfies **AC-5**, **AC-6**
4. [x] `apps/api/src/auth/client-address.e2e.test.ts` (sets `CLIENT_IP_SOURCE=cloudflare` before `startHarness`); one extra case in `rate-limits.e2e.test.ts`, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-5**, **AC-7**
5. [x] `deploy/free/ci-check.sh`: send `cf-connecting-ip` where it sends `x-forwarded-for` today, add the 40 sign in check, fix its comment, satisfies **AC-8**
6. [x] Words: step 17 in `isolation-check.md`; `deploy.md` (step 17 after the switch, and the `TRUST_PROXY: must be 1` row reworded, plus a row for the new message); `staging-free.md` if it names the limit; `.env.example`; the "one proxy hop" comments in `env.ts`, `auth.ts`, `bootstrap.ts`, `render.yaml` and `render.free.yaml`, satisfies **AC-9**
7. [ ] After the merge: the owner clicks Manual Deploy on `pns-staging-free`, runs step 17, and the result goes into `docs/reviews/`, satisfies **AC-9**

No migration plan: one deploy, no data change, undone by reverting one commit.

## Consequences

**Positive**:
- Limits count each visitor, in both layouts, and can't be dodged with a faked header.
- The invite limiter gets the same IPv6 grouping as sign in.
- A change at Render shows up as a log line, a Sentry event and a failed step 17, never as a silent hole.

**Negative / tradeoffs**:
- The deployed app now assumes a Cloudflare edge. Moving host, or putting our own Cloudflare account in front of a custom domain, needs this spec read again.
- If Render stops passing the header, the shared counters come back until we react. People could again see "too many attempts" for 15 minutes.
- The way around Cloudflare, if one exists, is not closed by code (see Security model).
- Two paths to keep tested: `forwarded` for development and tests, `cloudflare` for deployed.
- The shared counters were, by accident, also a cap on the whole site. Now someone with many addresses (an IPv6 /48 holds 65,536 groups) has 30 tries for each. The per email lockout still guards every single account, but not one leaked password tried once on many accounts. Accepted for now; see Follow-up.
- People behind one office address still share one budget of 30 sign ins per 15 minutes (decided in spec 0004, unchanged).

**Neutral**:
- `TRUST_PROXY=1` stays in every file; it now names the fallback, not the visitor.
- The $20 layout can't be proven live until it exists; CI covers its code, step 17 covers it at the switch.

## Follow-up

- [ ] Owner: after the deploy, run step 17 on free staging (about 10 minutes).
- [ ] Owner, optional: ask Render support to confirm in writing that every public request passes Cloudflare and that `CF-Connecting-IP` always reaches the service.
- [ ] At the switch to the $20 setup: run step 17 again (in `deploy.md` after this build).
- [ ] Before a custom domain goes behind our own Cloudflare account: check what `CF-Connecting-IP` holds then, with step 17.
- [ ] Before the first real client: decide whether sign in also needs a limit for the whole site (or IPv6 by /48), against one password tried on many accounts.
- [x] `/sync`: `AGENTS.md` line "Production refuses `TRUST_PROXY=0`" gains the new setting and the one place rule.
- [ ] To put links on the four pages named below without one, allow `developers.cloudflare.com` and `expressjs.com` in the session's network settings and read them once.

## References

**Project sources** (verifiable, in this repo):
- `apps/api/src/bootstrap.ts`, `apps/api/src/config/env.ts`, `apps/api/src/auth/auth.ts`, `apps/api/src/auth/ip-limit.ts`, `apps/api/src/invites/invites.controller.ts`, `apps/web/lib/server-api.ts`, `deploy/free/ci-check.sh`
- Installed packages, read as source: `proxy-addr` 2.0.8, `next` 16.5.3 (`dist/server/lib/router-utils/proxy-request.js`), `@better-auth/core` 1.7.31 (`dist/utils/ip.mjs`)
- Specs 0001, 0004, 0007 (with `0007-free-staging.md`), 0009; CLAUDE.md rules 10 and 12

**Practices & standards**:
- Never trust the left end of `X-Forwarded-For`; take a visitor address only from a value the nearest trusted proxy set
- Fail closed: when unsure, share a limit, never widen it

**Not opened, named only** (the hosts were not reachable from the writing session; the facts taken from them are marked "not proven" in Context):
- Cloudflare docs, "Cloudflare HTTP headers" (`CF-Connecting-IP`, `X-Forwarded-For`, `True-Client-IP`)
- Cloudflare docs, "Error 1000: DNS points to prohibited IP"
- Cloudflare docs, "Restoring original visitor IPs"
- Express docs, "Express behind proxies"

**Links** (opened and read on 23 Dec 2026):
- Render docs, Web Services (the load balancer ends TLS and forwards over HTTP): https://render.com/docs/web-services
- Render docs, DDoS Protection (Cloudflare in front of every app): https://render.com/docs/ddos-protection
- Render docs, Private Network (paid web services take private traffic, free ones do not): https://render.com/docs/private-network
- arcjet/arcjet-js issue 3899, request headers logged on a Render service, April 2025 (someone else's service): https://github.com/arcjet/arcjet-js/issues/3899
- johnbeynon/header-test, what faked address headers become behind Render (someone else's service, undated): https://github.com/johnbeynon/header-test
