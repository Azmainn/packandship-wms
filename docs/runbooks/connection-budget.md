# Database connection budget (spec 0007)

Render Postgres allows 100 connections on plans under 8 GB of RAM (staging's `0.1c-256mb`). We use no PgBouncer yet (spec 0001).

| Who | Login | Pool max | Notes |
|---|---|---|---|
| API app pool | `pns_app` | `DATABASE_POOL_MAX` = 8 | requests, Better Auth |
| pg-boss (in the API) | `pns_app` | `DATABASE_POOL_MAX` = 8 | queue polling and sends |
| Job consumers (in the API) | `pns_app` | 2 | `WORKER_IN_PROCESS=true` |
| Outbox relay (in the API) | `pns_relay` | 2 | |
| **One API instance** | | **20** | |
| Second API instance during a deploy | | 20 | old and new overlap for up to `maxShutdownDelaySeconds` |
| Pre deploy step | owner | 1 to 2 | migrate, queues, roles, seed, `pg_dump` |
| Render shell, admin tools | owner | a few | |
| **Peak** | | **about 45 of 100** | |

The web service holds no database connections.

Raise `DATABASE_POOL_MAX` only after checking this table. At the paid switch the worker moves to its own service (another 12: pg-boss 8, consumers 2, relay 2) and production gets its own database and budget.
