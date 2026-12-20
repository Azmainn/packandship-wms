# 0001. Stack and architecture: rationale

Decision record for [index.md](index.md). `/develop` builds from `index.md`; this file holds the why.

## Context

Pack and Ship is building an OMS first warehouse platform for a multi client 3PL: orders from Shopify, CSV and manual entry; labels bought from each client's prepaid wallet through Calatonship with a markup; receiving, pick, pack, dispatch with USPS SCAN forms, and returns; a client portal. It moves money and stock for many tenants, so the stack has to make ledgers, row level security (Postgres rules that hide other tenants' rows), idempotent sagas and reconciliation easy to get right, and hard to get wrong. (basis: `CLAUDE.md`, the rules that must never be broken)

`ARCHITECTURE.md` section 3 already fixes most layers (TypeScript, a pnpm monorepo, Postgres 16, Drizzle, NestJS, Next.js, Zod, Stripe, Calatonship behind an adapter, Vitest, Testcontainers, Playwright, Sentry, pino). Section 18 leaves the queue (item 4) and the hosting and object storage provider (item 5) open, and section 3 asks for the auth library to be confirmed. The scope row for feature 1 asks this spec to settle those and then scaffold the monorepo. (basis: `docs/scope/foundation.md`, feature 1)

The team is two developers (Alif and Ayaz) with Claude writing most code, one warehouse at launch, US domestic parcel only, and pilot scale volume (hundreds to low thousands of orders a day, batches of up to 100). Nobody on the team runs infrastructure full time. Phase 0 cannot exit until these decisions are approved and the isolation test passes on staging. (basis: `docs/phases.md`, Phase 0)

Leaving the smaller setup calls open (runtime version, driver, contract tooling, how the browser reaches the API, email provider) would push each one into a build session where it would be guessed, possibly differently by each developer.

## Options considered

All four options keep the fixed layers; they differ in the open ones. Each is described as its best advocate would.

> **Revised 16 Dec 2026 (owner decision):** the owner requires $0 running costs until the first paying customer. That tips the queue choice to the Postgres-only side (pg-boss, close to Option 2): no Redis to host or pay for, and the outbox hand-off becomes one transaction. The rest of Option 1 stands. See the spec's Stage 0 section and ADR 0003.
>
> **Revised 20 Dec 2026 (owner decision):** free Render services sleep after 15 minutes, so the API and web run on Render's smallest paid web services from the start, with the smallest Render Postgres instead of Neon free, whose compute allowance can't cover an always-on worker (about $20 a month, the owner's budget). Cloudflare Workers Paid with Containers (about $12 a month) was compared and not chosen: containers can't be pinned near the database, Cloudflare restarts them without notice, and it needs a Cloudflare-specific front Worker and Next.js build.

### Option 1: The blueprint stack on Render, with BullMQ, R2 and Better Auth (chosen)

NestJS API, Next.js web and a Node worker on Render (Virginia), Render Postgres with point in time recovery, Render Key Value for BullMQ, Cloudflare R2 for files, Better Auth with database sessions, Postmark for email. (basis: `ARCHITECTURE.md` section 3 and the blueprint's Redis backed jobs)

**Pros**:
- Matches the blueprint and `ARCHITECTURE.md`, so no ADR is needed to change a fixed layer.
- BullMQ gives retries, a dead letter set, job progress and rate limiting out of the box, which features 36 and 50 (bulk and batch label buying) need.
- Managed platform: no VPC, IAM or load balancer work for a two person team.
- Sessions in our own Postgres sit next to RLS and role scopes.

**Cons**:
- Redis is one more stateful service, and it must be set to `noeviction`.
- Single vendor for compute and data; leaving Render means moving the database.
- Better Auth needs active patching (Nov 2026 advisories) and a custom Argon2id hook.

### Option 2: Postgres only stack on Render (Graphile Worker, no Redis)

Same as Option 1, but jobs run on Graphile Worker inside Postgres. Jobs can be queued in the same transaction as the state change, which could make the separate outbox relay unnecessary.

**Pros**:
- One stateful service fewer; the job and the state change commit together.
- Graphile Worker is actively maintained (v0.18 line in 2026). (basis: Graphile Worker releases)

**Cons**:
- Batch progress, rate limiting and the dead letter view are yours to build.
- Queue load lands on the same database as the ledgers.
- Changes a layer fixed in `ARCHITECTURE.md` section 3, so it needs an ADR and a blueprint deviation.

### Option 3: AWS native (ECS Fargate, RDS, ElastiCache, S3, SES)

Containers on Fargate behind a load balancer, RDS Postgres, ElastiCache Redis, S3 for files, SES for email, Secrets Manager and KMS.

**Pros**:
- The most control and the strongest compliance and encryption story (KMS everywhere, mature point in time recovery).
- One cloud for everything, including storage and email.

**Cons**:
- A large share of a two person team's time goes to VPCs, IAM, load balancers and infrastructure as code before the first feature ships.
- S3 charges egress on every label download; SES needs a sandbox exit and warmup.

### Option 4: Split serverless (Vercel for Next.js, a separate API host, hosted auth)

Next.js on Vercel, NestJS and the worker on a container host, a hosted auth provider (Clerk or WorkOS) for sign in and MFA.

**Pros**:
- Best in class Next.js hosting and previews.
- A hosted provider owns MFA and auth security patches.

**Cons**:
- Two hosts and a cross domain API, so CORS and cookie domains get harder; serverless limits do not fit long saga calls.
- Users and sessions live outside our Postgres, which complicates RLS scoping and the six role model; there is a per user cost.

## Rationale

Option 1 wins because it fits the forces in Context with the least to operate. The product's hard problems (ledgers, RLS, idempotent label purchase, reconciliation) live in Postgres and in our own code; the stack's job is to stay out of the way. A managed platform with a private network and point in time recovery gives the money and stock ledgers a real recovery story without anyone becoming a part time infrastructure engineer, which rules out Option 3 at this team size. (basis: managed application platform over self run orchestration for small teams)

The general default would be a database backed queue first, and Option 2 is a credible design. BullMQ wins here for specific reasons: the blueprint and section 3 already chose it, the outbox already provides the transactional guarantee Option 2's main advantage offers, and batch label buying needs per row progress, retries and rate limits that BullMQ ships and Graphile Worker leaves to us. The cost is one Redis that holds no business truth; if it is lost, unsent and recent outbox rows can be replayed. (basis: transactional outbox pattern; BullMQ changelog)

Better Auth over a hosted provider (Option 4) keeps users and sessions in our database, where RLS scope and the six roles are enforced, and it avoids hand written password code (section 14). Its Nov 2026 security release is a real signal: the decision is "Better Auth, pinned and patched", and Argon2id through its custom hash hook must be verified before feature 6 relies on it. A library assembled by hand (express-session, argon2, otplib) was the runner up; it has fewer moving parts but puts the sign in, MFA and reset glue on us. (basis: OWASP session management guidance; Better Auth 2FA plugin docs; Vercel bulletin on the Nov 2026 Better Auth release)

The smaller calls follow the same logic. A same origin proxy keeps cookies first party and avoids CORS, at the cost of one hop. Express over Fastify for integration breadth. node-postgres because `SET LOCAL` needs one explicit pooled client per transaction. nestjs-zod plus a generated client because section 13 already says OpenAPI from Zod. R2 over S3 because label downloads are the main read traffic and R2 egress is free. Postmark over Resend for delivery of security emails. Node 24 over 26 because native modules (argon2, pg) are proven on it, with support until about April 2028. (basis: R2 pricing page; Render managed Postgres pricing article)

## Landscape check (16 Dec 2026)

One capped web check ran before the stack questions (5 searches, 8 pages). What it found, with gaps stated:

- **BullMQ**: MIT, maintained; v6.0.0 (Jul 2026) added pluggable backends. Sources disagreed on the newest v6 minor (6.3.5 vs 6.7.2): confirm on scaffold day.
- **Graphile Worker**: v0.18.x, maintained; v0.18.0 dropped Node 20.
- **pg-boss**: not verified this session.
- **Render**: managed Postgres includes continuous point in time recovery (retention window not stated); free private network in the same region; a small HA production setup is about $230 a month. Preview environments not checked.
- **Fly.io**: Managed Postgres from $38 a month (Basic); docs do not describe point in time recovery.
- **Railway**: point in time recovery reported as opt in; not verified.
- **AWS, Vercel**: not researched this session.
- **Cloudflare R2**: $0.015 per GB month, rising to $0.0185 from 1 Jan 2027 for new pay as you go accounts; egress free; 10 GB free each month. Presigned URLs work on the S3 endpoint (secondary source).
- **Better Auth**: 2FA plugin supports TOTP, single use backup codes and trusted devices; default hashing is scrypt with custom hash and verify hooks available. Coordinated security release in Nov 2026 (12 advisories) fixed in 1.7.16 and 1.8.0-beta.5. NestJS integration and Argon2id behavior not verified.
- **Auth.js**: now maintained by the Better Auth team, security fixes only. **Lucia**: deprecated.

## References

**Project sources**:
- `CLAUDE.md`: stack line and the rules that must never be broken (rules 1, 2, 5, 8 to 13, 15)
- `ARCHITECTURE.md` sections 3, 4, 13, 14, 15, 18
- `docs/scope/foundation.md`, feature 1 (Stack & architecture)
- `docs/phases.md`, Phase 0 lanes and exit check
- `docs/blueprint.md`, the application stack line (Redis backed jobs, object storage for labels)
- ADR 0001 and ADR 0002 (Calatonship as the provider behind the adapter)

**Practices & standards**:
- Transactional outbox with at least once delivery and consumer side dedupe
- Monolith first; managed application platform over self run orchestration for a small team
- OWASP session management guidance and ASVS Level 2 (section 14)
- Exact version pinning for security critical dependencies

**Links** (web verified in the landscape check):
- Cloudflare R2 pricing: https://developers.cloudflare.com/r2/pricing/
- Render, managed PostgreSQL pricing 2026: https://render.com/articles/managed-postgresql-pricing-2026
- Better Auth, two factor plugin: https://better-auth.com/docs/plugins/2fa
- Fly.io Managed Postgres: https://docs.fly.io/postgres
- Graphile Worker releases: https://github.com/graphile/worker/releases
- Seen in search results but not fetched, so cited by name only: the BullMQ changelog, the Better Auth July 2026 security update post, and the Vercel bulletin on the Better Auth Nov 2026 security release.
