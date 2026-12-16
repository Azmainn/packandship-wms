# 0003: Stack open decisions (queue, hosting, storage, auth)

- Status: accepted in principle by the owner, 16 Dec 2026, with one condition: **$0 until the first paying customer**. Revised the same day to add the free Stage 0 setup and replace BullMQ/Redis with pg-boss.
- Full decision and reasoning: [docs/specs/0001-stack-architecture/](../specs/0001-stack-architecture/index.md) (see "Stage 0")

## Decisions

Answers to `ARCHITECTURE.md` section 18 items 4 and 5, and the auth library confirmation asked for in section 3:

1. **Queue (item 4):** a Postgres-only queue, **pg-boss**, behind the Postgres outbox, reached only through a `JobQueue` port. No Redis. The worker moves outbox rows into pg-boss in the same transaction that marks them sent. BullMQ on Redis stays a fallback behind the same port if throughput ever needs it.
2. **Hosting (item 5):**
   - **Stage 0 (now, $0):** Render free web services for the API (with the worker running inside it) and the web app; **Neon free** Postgres. Staging only, no real client data.
   - **Paid (before the first paying client's first real order):** Render, Virginia (US East): API, web and worker services, managed Postgres 16 with point in time recovery of at least 7 days.
3. **Object storage (item 5):** Cloudflare R2, one private bucket per environment, signed expiring URLs on the S3 endpoint. MinIO locally. Free allowance covers us until well after launch.
4. **Auth library (section 3):** Better Auth, pinned to an exact version at or above 1.7.16, with database sessions, the TOTP two factor plugin, and Argon2id through its custom hash hook (to be verified in the feature 1 spike).
5. **Email:** Resend (free plan now) instead of Postmark, whose free plan is too small to use.

The spec also settles the smaller setup choices (Node 24, Turborepo, node-postgres, nestjs-zod with a generated client, shadcn/ui, the same origin proxy). See the spec's Proposed stack table.

## Consequences

- `CLAUDE.md` (Stack line) and `ARCHITECTURE.md` section 3 (Jobs row) and section 18 item 4 are updated to pg-boss in the same PR as this revision.
- Free accounts to open now: Render, Neon, Cloudflare R2, Resend, Sentry. Nothing is paid until the switch above.
- Free services sleep; nothing that moves real money or stock runs on Stage 0.
