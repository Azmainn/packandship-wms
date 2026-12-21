# Verify, features 1, 4, 5 and 6, 2026-12-21

**Run by**: Claude Opus 5.5, against the real built app: `E2E_KEEP=1 pnpm e2e` (production builds; API :4100, web :3100, fresh database, rate limits on, `TRUST_PROXY=1`).
**Verdict**: PASS, with one minor finding (unknown route body, below).

## Evidence ledger
| Feature | Check | Command | Result |
| --- | --- | --- | --- |
| 1 | Web proxies `/api/*` to the API; health reports database and queue up | `curl :3100/api/health` | 200, `database up`, `queue up` |
| 1 | No `x-powered-by` header | `curl -D -` | absent |
| 1 | Unknown route | `curl :3100/api/nope` | 404, but Nest's default body, not `{ code, message }` (minor, open) |
| 6 | Browser flows: invite accept, two factor setup, sign in with code, reset, invite manage | `pnpm e2e` | 5 of 5 passed |
| 6 | Sign up and parameter routes closed | `POST /api/auth/sign-up/email`, `GET /api/auth/callback/google` | 404, 404 |
| 6 | No session | `GET /api/v1/me` | 401 `UNAUTHENTICATED` |
| 6 | Wrong password | `POST /api/auth/sign-in/email` | 401, generic message |
| 6 | Cross site POST | origin `https://evil.example` | 403 `CSRF_ORIGIN_REJECTED` |
| 6 | Reset mail limit per IP | 6 x `request-password-reset` | 200 x4 (one used by the e2e run), then 429 |
| 6 | Spoofed internal IP header | `x-pns-client-ip: 203.0.113.9` | still 429 |
| 6 | Signed out page access | `GET /settings/users` | 307 to `/sign-in` |
| 6 | `open_invite` search path | `pg_proc.proconfig` | `search_path=pg_catalog, pg_temp` |
| 5 | App logins | `pg_roles` | pns_app, pns_relay: not superuser, no BYPASSRLS |
| 5 | Every public table has RLS | `pg_class.relrowsecurity` | 0 tables without |
| 5 | No scope, deny by default | pns_app counts clients, users, orders | 0, 0, 0 (owner sees users 2, org 1) |
| 5 | No deletes | pns_app `delete from orders` | permission denied |
| 5 | Client scope | pns_app scoped to the owning client vs another client | 1 order vs 0 |
| 4 | Manual order number | `createOrderOnce` on the live DB | `PS-000001` |
| 4 | Customer details encrypted | stored row | `v1:k1:...` ciphertext, no plain name; only country plain (`US`) |
| 4 | Own numbers unique per org | `pg_indexes` | `orders_org_own_number_key` present |

## Not covered here
- Staging: no deploy pipeline yet (feature 3), so nothing is checked on Render.
- Two key review by Ayaz for features 4, 5 and 6 is still owed.
