# Database connection budget (spec 0007, updated by spec 0009)

Render Postgres allows 100 connections on plans under 8 GB of RAM (staging's `0.1c-256mb`). We use no PgBouncer yet (spec 0001).

| Who | Login | Pool max | Notes |
|---|---|---|---|
| API app pool | `pns_app` | `DATABASE_POOL_MAX` = 8 | tenant requests |
| API auth pool | `pns_auth` | 5 (constant `AUTH_POOL_MAX`) | Better Auth, session guard, lockouts, rate limits (ADR 0005) |
| pg-boss (in the API) | `pns_app` | `DATABASE_POOL_MAX` = 8 | queue polling and sends |
| Job consumers (in the API) | `pns_app` | 2 | `WORKER_IN_PROCESS=true` |
| Outbox relay (in the API) | `pns_relay` | 2 | |
| **One API instance** | | **25** | was 20 before the auth pool |
| Daily auth sweep (in the API) | `pns_auth` | 1, for seconds | one short lived connection per `auth.cleanup` job, closed after it |
| Second API instance during a deploy | | 25 | old and new overlap for up to `maxShutdownDelaySeconds` |
| Pre deploy step | owner | 1 to 2 | migrate, queues, roles, seed, `pg_dump` |
| Render shell, admin tools | owner | a few, plus 5 `pns_auth` | the auth CLI boots the API module, so it opens its own auth pool |
| **Peak** | | **about 55 of 100** | |

Free staging (`render.free.yaml`) has the same pools and also allows 100 connections. A start holds one more for the deploy lock, on both setups.

The web service holds no database connections.

Raise `DATABASE_POOL_MAX` only after checking this table. At the paid switch the worker moves to its own service (another 12: pg-boss 8, consumers 2, relay 2, plus the sweep's one short lived `pns_auth` connection) and production gets its own database and budget.
