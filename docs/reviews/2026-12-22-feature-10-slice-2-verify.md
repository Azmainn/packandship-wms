# Verify, feature 10 slice 2 (clients API and isolation test), 2026-12-22

**Run by**: Claude Opus 5.5. Checks: `pnpm run ci`, `pnpm e2e` (fresh database), the API isolation test against the real API, Better Auth and Postgres as `pns_app`, and a live migration run on a scratch database.
**Spec**: [0009](../specs/0009-tenant-isolation-thread/index.md), slice 2 (build plan steps 8 to 13): AC-1 to AC-7, AC-11 (the client parts) and AC-12.
**Verdict**: PASS for slice 2.

## Found during build and verify
- **`drizzle-kit generate --custom` copies the previous snapshot**, so `db:check` would have generated a second migration for the CHECK. The CHECK is now also declared in the Drizzle schema, and the generated SQL was replaced by hand.
- **Plain `toUpperCase` would let some invalid codes pass**: `ı` becomes `I` and `ﬀ` becomes `FF`. Only ASCII letters are upper-cased, so those characters fail the rule as typed.
- **No test had run 0007 over existing lowercase codes.** Checked live below.

## Evidence ledger
| AC | Check | Command | Result |
| --- | --- | --- | --- |
| 1 | Four rows in one transaction; the event is sent with no job | `clients.e2e.test.ts` "writes the client, its manual store, one audit row and one event" | client `onboarding` on the default warehouse, store "Manual and CSV" (`manual`, `active`), `client.created` audit row with `client_id` and no details, event `{ clientId }`. The relay sets `sent_at` and no `pgboss.job` row exists |
| 1 | All or nothing | "rolls back all four rows when the last write fails" (a temporary trigger fails the outbox insert) | 500, and none of the four rows exists |
| 2 | Name and code rules; `422` names the field | "refuses bad names and codes"; `packages/domain/src/clients/code.test.ts` | names of 0 and 121 characters; codes `A`, `-AB`, `AB-`, `A B`, 13 characters refused; `ab-1` stored as `AB-1` |
| 2 | Code unique in any letter case per org | "a taken code in any letter case is 409"; "two creates with one code at the same moment" | `409 CLIENT_CODE_TAKEN` with `details.field` `code`; another org may use the code; a race gives one 201 and one 409, with one client, one store and one audit row |
| 3 | No usable default warehouse | "no default, an archived default or a default marked archived" | `409 DEFAULT_WAREHOUSE_MISSING`, nothing written |
| 4 | Admin only; strict body | "POST /clients: admin only"; "refuses any key besides name and code" | the other five roles get `403 FORBIDDEN` with an `authz.denied` row; `orgId`, `warehouseId` and `status` in the body each answer `422` |
| 5 | List by scope, paged, archived left out | role table test; "pages newest first with no repeat" | each role lists exactly its row of the table; 3 clients at `limit=2` give two pages with no repeat; archived clients are absent; a bad cursor or limit is `422` |
| 6 | Get by id: out of scope looks like missing | "GET /clients/:id answers in scope, 404 out of scope" | out of scope, another org's id and an unknown id all give the same `404 NOT_FOUND "Client not found"`, with no audit row; a non UUID gets `400` |
| 7 | Database rules as `pns_app` | the five "AC-7" tests | a client scope insert fails `42501`; a client scope update changes 0 rows even on its own client; an all clients update of `code` fails `permission denied`; no DELETE; a lowercase code fails the CHECK even for the owner |
| 7 | Existing codes upper-cased by the migration | live: scratch database with 0000 to 0006 applied, one client `acme-1`, then 0007 | `before: acme-1`, `0007 applied`, `after: ACME-1`; inserting `low` then fails `clients_code_format_check` |
| 11 | `client.created` in the registries; invite rows carry the one client | `shared/audit.test.ts`; "one client: its id; staff or two clients: null" | invite create, resend and revoke rows carry `client_id` for one client, and null for staff or two clients |
| 12 | Isolation test in `pnpm run ci` | `apps/api/src/clients/clients.e2e.test.ts` (23 tests) | two orgs, all six roles, 401 signed out, `403 MFA_ENROLLMENT_REQUIRED` without two factor; all pass |

## Checks run
- `pnpm run ci`: green (api 162, domain 55, db 81, worker 26, web 317, shared 10, email 5).
- `pnpm e2e`: 56 of 56.

## For /check review
- The migration 0007 policy split on `clients` and `stores`, and the column grant (`updated_at` is set by a trigger).
- `normalizeClientCode` upper-cases ASCII letters only, and caps the raw input at 200 characters.
- Status and channel lists are copied into `@pns/shared`, with a test that pins them to `@pns/db`.
- The relay check: it waits for `sent_at`, then counts `pgboss.job` rows for the event.
