# 0003: Stack open decisions (queue, hosting, storage, auth)

- Status: accepted in principle by the owner, 16 Dec 2026, with one condition: **$0 until the first paying customer**. Revised the same day to add the free Stage 0 setup and replace BullMQ/Redis with pg-boss.
- Revised 20 Dec 2026 (owner decision): free Render services sleep after 15 minutes, so the API and web run on **Render paid web services from the start**, with the smallest **Render Postgres** (Neon free can't stay up for an always-on worker: its 100 compute hours a month run out), about **$20 a month**, the owner's budget until the first paying customer. Everything else stays free.
- Revised 22 Dec 2026 (owner decision): while we are still developing, staging runs on **Render's free plan** (one free web service holding both apps, one free Postgres, updated by one click), about **$0 a month**. After two weeks of beta testing it moves to the $20 setup of the 20 Dec revision, which stays as designed in `render.yaml`. Known costs of free, accepted: it sleeps after 15 minutes, the database expires after 30 days and has no backups, and jobs pause while asleep. Both the free and the $20 setup hold made up data only; real orders need production. Design: [spec 0007, free staging](../specs/0007-environments-deploy-pipeline/0007-free-staging.md).
- Full decision and reasoning: [docs/specs/0001-stack-architecture/](../specs/0001-stack-architecture/index.md) (see "Stage 0")

## Decisions

Answers to `ARCHITECTURE.md` section 18 items 4 and 5, and the auth library confirmation asked for in section 3:

1. **Queue (item 4):** a Postgres-only queue, **pg-boss**, behind the Postgres outbox, reached only through a `JobQueue` port. No Redis. The worker moves outbox rows into pg-boss in the same transaction that marks them sent. BullMQ on Redis stays a fallback behind the same port if throughput ever needs it.
2. **Hosting (item 5):**
   - **Stage 0 (now, about $20 a month):** Render's smallest paid web services ($7 a month each, 512 MB, always on, Hobby workspace at $0) for the API (with the worker running inside it) and the web app; the smallest **Render Postgres** ($6 a month plus $0.30 per GB, 3 days of point in time recovery on Hobby). Staging only, no real client data.
   - **Not chosen:** Cloudflare Workers Paid with Containers (about $12 a month). Containers can't be pinned near the database, Cloudflare restarts them without notice, and it needs a Cloudflare-specific front Worker and Next.js build.
   - **Paid (before the first paying client's first real order):** Render, Virginia (US East): API, web and worker services, managed Postgres 16 with point in time recovery of at least 7 days.
3. **Object storage (item 5):** Cloudflare R2, one private bucket per environment, signed expiring URLs on the S3 endpoint. MinIO locally. Free allowance covers us until well after launch.
4. **Auth library (section 3):** Better Auth, pinned to an exact version at or above 1.7.16, with database sessions, the TOTP two factor plugin, and Argon2id through its custom hash hook (to be verified in the feature 1 spike).
5. **Email:** Resend (free plan now) instead of Postmark, whose free plan is too small to use.

The spec also settles the smaller setup choices (Node 24, Turborepo, node-postgres, nestjs-zod with a generated client, shadcn/ui, the same origin proxy). See the spec's Proposed stack table.

## Consequences

- `CLAUDE.md` (Stack line) and `ARCHITECTURE.md` section 3 (Jobs row) and section 18 item 4 are updated to pg-boss in the same PR as this revision.
- Accounts to open now: Render (two $7 web services and a $6 Postgres), Cloudflare R2, Resend, Sentry. Nothing else is paid until the switch above; a separate worker service waits for it too, since it would take Stage 0 over $20.
- The Stage 0 database keeps only 3 days of restore; nothing that moves real money or stock runs on Stage 0.
