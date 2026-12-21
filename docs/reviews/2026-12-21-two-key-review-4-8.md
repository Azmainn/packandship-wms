# Two key review packet, features 4 to 8, 2026-12-21

**Status**: waiting for the second key (Azman and Alif). Prepared by the build session (Opus 5.5); this file is a reading guide, not an approval. Each reviewer records their verdict in the table at the bottom.

Each feature already passed an independent AI review (see its review file). The two key review is the human check: read the spec, skim the diff, read the review file, and confirm the open items below are acceptable or must be fixed first.

## What to read per feature
| # | Feature | Spec | PRs | Review file | AI verdict |
|---|---|---|---|---|---|
| 4 | Data model v0 | `docs/specs/0002-data-model-v0` | 76 | `2026-12-21-feature-4-data-model.md` | Approve with nits |
| 5 | Tenancy and RLS | `docs/specs/0003-tenancy-row-level-security` | 77, 78 | `2026-12-21-feature-5-rls.md` | Approve with nits |
| 6 | Sign in and 2FA | `docs/specs/0004-authentication-mfa` | 80, 81 | `2026-12-21-feature-6-auth.md` | Changes requested, majors fixed on the branch |
| 7 | Roles and policy | `docs/specs/0005-roles-authorization-policy` | 82, 83 | `2026-12-21-feature-7-roles.md` | Approve (two reviews) |
| 8 | Audit, outbox, queue | `docs/specs/0006-audit-log-outbox-queue` | 84 | `2026-12-21-feature-8.md`, `-verify.md` | Approve with fixes, three majors fixed |

## Open findings still on main
Checked against the migrations on main (0000 to 0005).

**Feature 4**
- Ciphertext is not bound to its row: customer PII is encrypted without the row id as additional authenticated data (AAD), so a ciphertext could be copied between rows and still decrypt. Call 1 below.
- Identical CSV rows without an order id share a source id (rule 11: never drop silently). Goes to the CSV import spec (issue #14).
- `source` is not checked against the store's channel. Goes to orders core (issue #4).
- Seed nits (bumps `updated_at`, fails on a pre existing default warehouse). Low.

**Feature 5**
- `pns_app` has full DML on every `pgboss` table (`0001_row_level_security.sql:147-150`), across tenants. Call 3 below.
- `app.client_visible` parses the client list per row. Performance only; fix when lists grow.
- `db:roles` sets passwords with a cleartext `ALTER ROLE ... PASSWORD`. Low; switch to a SCRAM verifier.

**Feature 6**
- `pns_app` has full DML on every Better Auth table (`0002_authentication.sql:123`), so an app bug or injection could read or change sessions and password hashes. Call 2 below.
- The recovery CLI deletes credentials before the mail is sent.
- `/change-password` is allowed before 2FA is set up (handoff open item).

**Feature 7**
- `project()` trusts the caller's schema to strip keys. Revisit with the first money endpoint (feature 11).
- Resend of a malformed stored invite has no API test (row can only come from a direct DB write).

**Feature 8**
- Audit `client_id` is null on invites (invites can name several clients).
- No test forces an audit write to fail (the code path is wrapped in `auditSafely`, but nothing proves it).
- `system.noop.note` is a test probe only; the uuid rule is revisited with the first real event.

## Three calls for the owners
Owner answers (21 Dec 2026, Max account session 1): all three as recommended. 1 yes, built with orders core (#4) before real data. 2 yes, ADR now, built with feature 10. 3 accepted for now.

1. **Bind encrypted customer details to their order (AAD) before real data.** Recommended: yes. Cheap now (no rows to re-encrypt), costly after go live. Build it with orders core (issue #4).
2. **Move the Better Auth tables onto their own DB login.** Recommended: yes. Write an ADR now, build with feature 10. `pns_app` then has no grant on `auth.*`; the auth module connects as a separate `pns_auth` login.
3. **Accept that `pns_app` can access the pg-boss tables for now.** Recommended: yes. Rows hold ids only, no PII or money. Revisit if a job payload ever carries more than ids.

## Sign off
| Feature | Reviewer | Verdict | Date | Notes |
|---|---|---|---|---|
| 4 | | | | |
| 5 | | | | |
| 6 | | | | |
| 7 | | | | |
| 8 | | | | |
