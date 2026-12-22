# Verify: fixes for the app security audit, 22 Dec 2026

Findings: `2026-12-22-security-app.md`. Every test below was written first and seen to fail
on the old code (17 failing), then to pass. Tests: `apps/api/src/auth/auth-hardening.e2e.test.ts`
unless another file is named; they run the real API on a real Postgres.

| Finding | What the old code did when tried | Now |
| --- | --- | --- |
| S-1 trusted device | set `pns.trust_device`; the next sign in asked no code | no cookie by code or backup code; a genuine, correctly signed old cookie is ignored |
| S-2 reset token | the mailed token stood in `auth.verification` | no stored value contains it, and the link still works |
| S-3 body size | read a body of any size, chunked ones too | 413 over 20 KB, with or without a length, for any content type |
| S-4 code reuse | one code completed two sign ins | the second gets 409, also when both arrive together, also for the code used to turn two factor on |
| S-5 log scrubber | 19 seconds for a 200,000 character string | under 0.2 s; strings are cut at 20,000 (`scrub.test.ts`) |
| S-6 invite for another account | the database accepted it | refused by the policy, the function and a constraint (`packages/db`: `auth-schema.test.ts`, `auth-login.test.ts`) |
| S-7 older links | stayed valid after a reset | a completed reset ends them and an open recovery link; an admin's reset does too; no link gives a session past two factor |
| S-8 invite abuse | no limit; any text as the name | 5 mails an hour per address from one client (or the staff), 30 an hour per client user, 50 working links per client, short plain names only. Not closed: see "Left" |
| S-9 audit | nothing written | a row for two factor off and for new backup codes; none for a refused try |
| S-10 origin check | off whenever Better Auth thinks it runs in a test | always on. The environment value rules are in the deploy fixes |
| Nit: caching | no `Cache-Control` | `no-store` on every API answer |

Migration `0008_account_guards` also ran on a separate Postgres whose owner login is not a
superuser (as on Render), twice: the second run did nothing, the functions still belong to
`pns_auth_fn`, and its right to create in `app` was gone again.

Left, with reasons:

- **S-8, blocking an address**: a client admin can invite another client's staff first (at
  most 30 an hour, 50 at a time). The other client's own admin then gets "sent" and no mail
  goes out. The answer is the same on purpose, so it needs the owner's decision
  (`docs/handoff.md`, open items). Staff can always free an address.
- A short sentence without a link can still be sent as a name.
- A signed in session may try `verify-totp` 30 times in 15 minutes per address. No code
  confirms a dangerous action today; it goes on the "before real money" list.
- `processed_events` is keyed without the org. Part of the first Phase 1 event work.
- The "before real money" list of the audit is input for the Phase 1 specs.
