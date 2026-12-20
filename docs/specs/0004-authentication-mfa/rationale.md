# 0004. Authentication and two factor sign in: rationale

## Context

Phase 0 needs real sign in before any business screen can exist: every later endpoint must know who is calling, which org they belong to and which clients they may see. Spec 0003 already filters rows by a scope, but something has to turn a browser request into that scope safely. CLAUDE.md asks for server side sessions, Argon2id, MFA for privileged roles, login throttling, secure cookies and CSRF protection, with no hand rolled password code.

The users are a small mix: our own staff (admins, finance, supervisors, warehouse operators on shared scanners) and client users who log in to see their orders and top up a prepaid wallet. Access is closed: Azman decided on 13 Dec 2026 that only stores we approve get in, so there is no public sign up. Money moves through the wallet, and admins and finance see carrier cost and margin, so a stolen password for those roles is the most damaging failure.

Spec 0001 already chose Better Auth (database sessions in our Postgres, a TOTP plugin, built in rate limiting) and the feature 1 spike proved Argon2id works through its hooks. What is left is how invites, roles, session lengths and the tenant scope fit around it, and which of Better Auth's options to turn on. The team is two developers, so every extra flow is code to secure and test.

## Options considered

### Option 1: Better Auth for credentials, sessions and TOTP, plus our own invites, role rules and session guard

Better Auth handles password storage, sessions, the two factor plugin, reset tokens and per IP limits. We add an invite table and service, a per email lockout, a breach check helper, and a Nest guard that maps a session to a user, checks status and role rules, and opens `withScope`.

**Pros**:
- Matches spec 0001 and the spike; the risky crypto and session code is a maintained library's.
- Our rules (who may invite whom, which roles need MFA, shift long staff sessions) stay in our code, next to `users` and `user_scopes`.

**Cons**:
- Invite acceptance needs Better Auth's server side context, which is less stable than its public endpoints.
- Better Auth releases often and has a recent advisory history; we carry patching duty.

### Option 2: Better Auth with its admin and organization plugins

Use Better Auth's organization plugin for invites and memberships and its admin plugin for user management and two factor resets.

**Pros**:
- Invites and admin actions come ready made, with less of our own code.

**Cons**:
- Duplicates our `users`, `user_scopes` and role model in a second set of tables, which spec 0001 ruled out; the RLS scope would have two sources of truth.
- Its invite and role semantics don't match ours (warehouse scopes, client scopes), so we'd still write the rules.

### Option 3: A hosted identity provider (for example Auth0, Clerk or WorkOS)

Hand sign in, MFA and sessions to a hosted service and verify its tokens in the API.

**Pros**:
- Least security code of our own; polished MFA and recovery flows.

**Cons**:
- A monthly cost per active user, against the $20 a month Stage 0 budget.
- Identity leaves our database, so disabling a user or mapping a session to RLS scope crosses a network boundary; spec 0001 chose in house sessions for this reason.

### Option 4: Build it ourselves on NestJS (Passport plus our own session table)

**Pros**:
- Full control and no third party release cadence.

**Cons**:
- Hand rolled password, token, session and TOTP code, which CLAUDE.md forbids and which is where breaches come from.

## Rationale

Option 1 keeps the split spec 0001 set: Better Auth owns identity, credentials, sessions and MFA, and our tables own roles and scopes. The forces here are a closed, invite only user base, roles whose rules don't fit a generic organization plugin, a tiny budget and a two person team. Option 2 would put a second role model next to the one RLS already trusts. Option 3 costs money and moves identity out of reach of the database that enforces tenancy. Option 4 is exactly the hand rolled code we must not write.

Inside Option 1, a few smaller calls:

- **Invites in our own table, accepted through Better Auth's password hashing.** Better Auth has no invite flow without the organization plugin, and its reset tokens have one global expiry (30 minutes here), so reusing them for 7 day invites would weaken resets. Our invite table carries the role and scopes and is covered by RLS, so a client admin can only see invites in their clients. Runner up: reuse Better Auth's reset token with a long expiry, rejected because it lengthens every reset link.
- **Open invite lookup through one `SECURITY DEFINER` function, `app.open_invite`.** The invite and accept pages come before any sign in, so no org scope exists and RLS hides the row. The function returns only the org id and invite id for a matching, still open token hash, and everything after it runs in the normal scoped transaction. Runners up: give the API the migrator login for these routes (rejected, it bypasses RLS for the whole request), or a policy that allows reads without an org (rejected, it would expose every invite to any query that forgets a scope). Raised by Greptile on PR 79.
- **`client_ids uuid[]` on the invite, not one `client_id`.** A client user can be granted several clients (spec 0002), so the invite carries all of them, and RLS shows it only to someone who can see every one. That makes ownership clear: a client admin manages an invite only when all its clients are theirs. Raised by Greptile on PR 79.
- **Emails from the `mail.` subdomain, log only until the domain exists.** Azman chose `mail.<domain>` (20 Dec 2026), the usual way to keep sending reputation off the root domain. The root domain is not bought yet, so `EMAIL_FROM` is config and staging prints links to its log.
- **Staff 12 hour limit in our guard and a session hook.** Better Auth has one global `expiresIn`; setting it to 7 days with renewal suits clients, and a hard cut off on `created_at` for staff gives the shift length Azman chose. Runner up: 12 hours for everyone, rejected because clients would sign in daily.
- **Per email lockout of our own.** Better Auth's limits are per IP and path, which doesn't stop a slow attack spread across addresses. A small table keyed by an HMAC of the email adds the account side without storing emails. Runner up: per IP limits alone.
- **Breach check helper of our own, called from Better Auth's before hooks and from invite accept.** One implementation covers all three password paths. It uses the k anonymity range API with padding, so the password never leaves our servers. Fail open on timeout, so an outage at Have I Been Pwned doesn't block resets. Runner up: Better Auth's breach check plugin, which only covers its own endpoints and not our invite accept.
- **Two factor secrets encrypted by Better Auth with `BETTER_AUTH_SECRET`.** Spec 0001 wanted our keyring to cover them, but wrapping the plugin's storage would mean patching its internals. The tradeoff (rotating the secret resets everyone's two factor) is acceptable at pilot size and is a follow-up.
- **Email sent directly through a small mailer port, Resend in staging and production.** The outbox and email queue arrive in feature 8; until then a direct call is simpler, and resets don't await it.
