# 0003: Stack open decisions (queue, hosting, storage, auth)

- Status: proposed, 16 Dec 2026 (accepted when the spec PR merges; owner approves as part of the Phase 0 decisions list)
- Full decision and reasoning: [docs/specs/0001-stack-architecture/](../specs/0001-stack-architecture/index.md)

## Decisions

Answers to `ARCHITECTURE.md` section 18 items 4 and 5, and the auth library confirmation asked for in section 3:

1. **Queue (item 4):** BullMQ on Redis, behind the Postgres outbox. The worker relays outbox rows with `FOR UPDATE SKIP LOCKED` polling, using the event id as the job id.
2. **Hosting (item 5):** Render, Virginia (US East) region, for dev, staging and production: API, web and worker services, managed Postgres 16 with point in time recovery, and Render Key Value (Redis, `noeviction`).
3. **Object storage (item 5):** Cloudflare R2, one private bucket per environment, signed expiring URLs on the S3 endpoint. MinIO locally.
4. **Auth library (section 3):** Better Auth, pinned to an exact version at or above 1.7.16, with database sessions, the TOTP two factor plugin, and Argon2id through its custom hash hook (to be verified before feature 6).

The spec also settles the smaller setup choices (Node 24, Turborepo, node-postgres, nestjs-zod with a generated client, shadcn/ui, Postmark, the same origin proxy). See the spec's Proposed stack table.

## Consequences

- `ARCHITECTURE.md` section 3 and section 18 should be updated to match.
- Accounts to open: Render, Cloudflare R2, Postmark.
