# CLAUDE.md: WMS + OMS

Multi-client warehouse system. Full design is in `ARCHITECTURE.md`. Read it before starting any task.

## How to work
- Plan first (plan mode) for each task; then build in thin vertical slices: schema, domain logic, API, UI, tests.
- Follow the build phases in `ARCHITECTURE.md` section 15. Do not start a phase early.
- If the spec is silent or conflicts with the task, ask. Record any decision in `docs/adr/NNNN-title.md`.
- Commit small and often. Never commit secrets or `.env` files.
- Run typecheck, lint and tests before saying a task is done. Show the results.

## Stack
TypeScript (strict), pnpm monorepo, PostgreSQL + Drizzle, NestJS API, Next.js web (PWA), pg-boss worker, Zod everywhere, Vitest + Testcontainers + Playwright.

## Rules that must never be broken
1. **Inventory is a ledger.** Never overwrite a stock number. Insert a `stock_movements` row and update `stock_balances` in the same transaction, with row locks. No negative stock.
2. **Order status changes only through the domain `transition()` function**, and every change writes an `order_events` row in the same transaction.
3. **Tenant isolation:** every tenant table has `org_id` and Postgres RLS. The app connects as a non-owner role and sets `app.org_id` per transaction. Never trust a client-supplied `org_id` or `client_id`.
4. **Label buying spends money.** Write a `label_attempts` row before calling the vendor, use an idempotency key (`batchId:orderId`), reconcile `unknown` outcomes before any retry, isolate failures per order. Never blindly retry a purchase.
5. **An order is `SHIPPED` only after its label is purchased AND printed.** SHIPPED means handed off, not delivered.
6. **Batch creation is one transaction** that locks orders `READY → IN_BATCH` and verifies the affected row count. An order can be in only one active batch.
7. **Validate every boundary with Zod** (HTTP, webhooks, jobs, env). Parameterized queries only.
8. **Webhooks:** verify the signature on the raw body, store in `webhook_inbox` (unique event id), return 200 fast, process in the worker, upsert idempotently.
9. **Secrets** live only in the environment or secret manager. Encrypt integration credentials at rest. Never log secrets or PII.
10. **Authorization is checked on the server** with the central policy function, deny by default. The UI hiding a button is not security.
11. **Migrations** are forward-only SQL, reviewed by a human, and never run on production without a fresh backup.
12. Do not invent third-party API endpoints. Read the vendor's or platform's official docs first, and code against our adapter interfaces.

## Conventions
- IDs: UUIDv7. Time: `timestamptz` in UTC. Money: integer minor units + currency. Weight in grams, dimensions in mm.
- Business logic lives in `packages/domain` (pure, no I/O). Controllers stay thin.
- Errors: `{ code, message, details? }`. Mutating endpoints that spend money accept `Idempotency-Key`.
- Every new feature ships with tests. Domain code needs unit tests; anything touching the database needs an integration test; anything user-facing in the main flow needs an e2e test.
- Add tenant-isolation and role tests for every new endpoint.

## Definition of done
Typecheck, lint, tests and migration check pass in CI. Tenant isolation and permission tests exist for new endpoints. Audit log written for business changes. Deployed to staging and checked by a human.

## Scope guard
v1 excludes returns, delivery tracking, client billing, native scanner apps, forecasting, multiple label vendors and multiple store platforms. Keep adapter interfaces ready; do not build these.
