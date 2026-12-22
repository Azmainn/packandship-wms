# 0010. Admin notice for a blocked invite: rationale

The decision record for [index.md](index.md). A build does not need this file.

## Context

One email can have one open invite (the partial unique index `invites_one_open_per_user`). Row level security hides another client's invite from a client admin, so when they invite an email that another client already invited, only that index stops them. Since the Phase 0 audit (FB-2, `docs/reviews/2026-12-22-phase-0-audit/fable-backend.md`) the API answers "sent" and sends nothing, on purpose: any other answer would tell a client who else the owner works with.

The forces:

- **Nobody can see it.** The blocked client believes the invite went out. The transaction rolls back, so no row records the try. A client could hold up to 50 addresses of another client's people this way, and an expired invite keeps the email until someone revokes it (`docs/handoff.md`, security audit S-8).
- **The silence must hold.** The owner decided on 22 Dec 2026 to keep the answer silent for clients and to show the owner's admins a notice, nothing wider. So no client role may see or work out the block: not from the answer, the invites list, the audit list, or how long the answer takes.
- **Speed already told.** A blocked try sent no mail, while an email with an account waited for a notice mail. A client who saw "sent" and no new invite could tell the two apart by the speed. The owner approved closing this in the same change ("Build with speed fix").
- **The parts exist.** The audit log takes a row from a client scope that the same scope can never read (`0005_audit_log.sql`), `GET /audit` is admin only, and the Invites page exists. Phase 0 is closing, and every path here is two key, so the change should be small.

## Options considered

### Option 1: audit rows plus a notice derived from them (chosen)

Write `invite.blocked` rows after the answer, one per client the try named, and show admins the open invites that still block someone, read from those rows.

**Pros**:
- No migration, no new table, no stored state that can go stale.
- The record is append only and already admin only by RLS.

**Cons**:
- A write after the answer can be lost in a crash.
- The read joins invites to the audit log, which no other screen does yet.

### Option 2: a `blocked_invites` table

A table with its own RLS, written by the blocked try and cleared when the invite closes.

**Pros**:
- A simple read; a dismiss button would be easy.

**Cons**:
- A migration, grants, a policy and a catalog test for a rare case.
- State to keep in step with invites, written from a scope that must not read it.

### Option 3: mail the admins

Send each admin a mail when a try is blocked.

**Pros**:
- Seen without opening the app.

**Cons**:
- A client could make the app mail the owner's staff at will; needs its own limits and a template.
- Does not say whether the block still holds.

### Option 4: a field on the invites list

Add a `blocked` field to `GET /invites` items for admins.

**Pros**:
- No new route.

**Cons**:
- Changes the one endpoint client roles read, so the "nothing new for clients" proof gets harder.
- The list is paged newest first; an old or expired holding invite sits on a later page.

## Rationale

The silence must hold and the change must stay small, so the record goes where a client scope can already write but never read, and the notice is worked out from current rows. That removes every question about state: the notice ends when the invite is accepted, revoked, or widened to include the client that tried, with nothing to clear.

The calls inside the chosen option, each with its runner up:

- **One row per client named**, details `{ role }`; runner up one row with a list of client ids, which the registry's safety test refuses on purpose.
- **Written after the answer** through `BackgroundWork`, as the failed sign in record is; runner up an awaited write, which would add time on the blocked path only and so create the very signal this feature must not add.
- **The rule looks at the client first, and since amendment A2 also at the date for a client the invite names**: a try counts while the open invite leaves that client out; runner up "tries since this invite row was made", which a resend by the holding client would wipe.
- **A route of its own** behind `audit.read`; runner up a new policy action, a two key table change for the same people.
- **A section on the Invites page**; runner up a count on the menu item as well, which touches the shell and every page load and can follow later from the same route.
- **Every try recorded**, bounded by the existing limits; runner up one row per time window held in memory, which loses the count and differs per server.
- **A blocked resend counts** like any other try. It can only happen when an admin replaced the invite between the two steps of a client's resend.
- **Admins need no change**: they are never blocked, and the index firing for an all clients scope stays a real error.

References were not asked for, so this spec carries no References section.
