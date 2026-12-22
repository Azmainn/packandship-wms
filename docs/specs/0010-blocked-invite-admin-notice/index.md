# 0010. Admin notice for a blocked invite

**Date**: 2026-12-22
**Status**: Accepted (owner approved the design on 22 Dec 2026: "Build admin notice", then "Build with speed fix"; built the same day)

## Summary

One email can hold one open invite. When a client admin invites an email that another client already invited, the app answers "sent" and sends nothing, so no client learns who else the owner works with. This spec keeps that silence and lets the owner's admins see it: each blocked try is written to the audit log (the record of who did what), and the Invites page shows admins which invite holds the email and which client tried. The same change sends the "you already have an account" mail after the answer, so the speed of the answer no longer tells the two cases apart. No database change.

Builds on specs [0004](../0004-authentication-mfa/index.md) (invites), [0005](../0005-roles-authorization-policy/index.md) (who may do what), [0006](../0006-audit-log-outbox-queue/index.md) (audit log) and [0008](../0008-design-system-app-shell/index.md) (screens). Scope: feature 6 in `docs/scope/foundation.md`. Build approach: Tracer Bullet. Tier: GA. Two key paths: invites, the audit registry.

## Requirements

**User stories**:
- As an admin, I want to see when one client's open invite stops another client from inviting the same person, so that I can free the email before anyone is stuck.
- As a client, I want nobody outside the warehouse team to learn that I invited someone, so that my business stays private.

**Words used below**: the *holding invite* is the open invite (not accepted, not revoked; an expired one still counts) that keeps the email. A *blocked try* is an invite or resend from a client admin that the one open invite rule refused.

**Acceptance criteria**:

- **AC-1**: A blocked try answers exactly as today (`POST /invites`: `201 { status: "sent" }`; resend: `{ status: "sent", expiresAt }`), sends no mail and changes no `users` or `invites` row. After the answer it writes one audit row per distinct client the try named: action `invite.blocked`, target type `user`, target the invited person's user id, `client_id` that client, actor the caller, details `{ role }` (the role asked for). No row holds an email or a name.
- **AC-2**: The audit write never delays or changes the answer. It runs after the answer through `BackgroundWork`. If it fails, the answer is the same and one log line `audit.write_failed` (action, error name and SQLSTATE only) is written.
- **AC-3**: Every blocked try is recorded; none is merged or skipped. A try stopped earlier by a limit (`429 TOO_MANY_INVITES`) writes no row. An admin (all clients scope) is never blocked: their invite replaces the open one, is sent, and writes no `invite.blocked` row.
- **AC-4**: When the email already has an account, the "someone tried to invite you" mail is sent after the answer through `BackgroundWork`. The answer does not wait for the mailer and is the same when the mail fails (log line `invite.notice_failed`, as today). For a client user, an answer that created nothing (an account, or a blocked try) comes a fixed 250 ms after the work began, so the database work of the two cases can't be told apart either (amendment A1).
- **AC-5**: `GET /api/v1/invites/blocking` returns every holding invite of the caller's org that names at least one client and has at least one counting row. A row counts when it is an `invite.blocked` row whose target is the holding invite's user and whose `client_id` is not among the holding invite's clients, or which was written after the holding invite's mail went out (amendment A2). Each item carries the fields in the API table, with the tries grouped by the client that tried. Items come newest try first, at most 50, with `truncated: true` when more exist.
- **AC-6**: The notice ends by itself. An item is gone once its holding invite is accepted or revoked, and a client's tries are gone once the email's open invite includes that client; a try that client makes after that shows until the invite is sent again, accepted or revoked (A2). A resend of the holding invite (by its client or by an admin) keeps the tries. An expired holding invite still shows, with status `expired`.
- **AC-7**: The route needs `audit.read` (admin only today). The other five roles get `403 FORBIDDEN` and the usual `authz.denied` row. An admin of another org sees none of these items.
- **AC-8**: A client role can read nothing new. For the client admin who holds the email and for the one who was blocked, `GET /invites`, `GET /users` and `GET /invites/options` answer the same before and after a blocked try (same items, same keys), and `inviteListSchema` is unchanged. `GET /audit` stays `403` for them.
- **AC-9**: On `/users/invites`, a caller whose `/me` permissions hold `audit.read` sees a section "Blocked invites" at the top of the page, above the invite form, when the list has at least one item, and nothing in its place when it is empty or still loading. For each item it shows the person (name, email), the role, the status, the clients the holding invite is for, and per client that tried: its name, how many times, when last (the browser's time zone), who tried last (name, email) and the role they asked for. Each item has Resend and Revoke, which behave as in the Sent list. After a send, resend or revoke both the section and the list reload. A caller without `audit.read` never requests the route.

## Decision

**Chosen option**: Option 1: record blocked tries in the audit log and read the notice from it (see [rationale.md](rationale.md)).

Each blocked try becomes audit rows written after the answer, and admins read a notice derived from those rows and the open invites; no new table, no stored notice state, no mail to admins.

## Feature design

**Data model sketch**: no table, column, index, policy or grant changes. No migration.

- New audit action in `packages/shared/src/audit.ts`: `"invite.blocked": { targetType: "user", details: z.strictObject({ role }) }`.
- The row is written in the caller's own scope. The existing insert policy of `audit_log` allows it (own org, a client the caller can see, the caller as actor), and the select policy hides it from every scope that is not all clients.
- The read uses the existing index `audit_log_target_idx (org_id, target_type, target_id)`: start from the open invites and look up each one's user.

**State transitions**: none stored. The notice is true or not from current rows (AC-5, AC-6).

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/v1/invites` and `/api/v1/invites/:id/resend` | POST | unchanged | unchanged | unchanged | unchanged |
| `/api/v1/invites/blocking` | GET | none | `{ items: [{ id, email, name, role, status, clients: [{ id, name }], attempts: [{ clientId, clientName, count, lastAt, lastRole, lastBy: { name, email } }] }], truncated }` | `@Can("audit.read")` | 401, 403 |

The answer's shape is a plain `z.object` named `blockingInvitesSchema` in `packages/shared/src/users.ts`, parsed by the service and again by the web. `status` is one of `pending`, `sent`, `expired`. `clients` is ordered by name; `attempts` newest first.

The counting rule in SQL terms, run in the admin's scope:

```sql
from invites i
join audit_log a on a.org_id = i.org_id and a.target_type = 'user'
                and a.target_id = i.user_id and a.action = 'invite.blocked'
where i.kind = 'invite' and i.accepted_at is null and i.revoked_at is null
  and cardinality(i.client_ids) > 0
  and (not (a.client_id = any (i.client_ids)) or a.occurred_at > coalesce(i.sent_at, i.created_at))
```

**Value sourcing**:

| Action | Value produced / displayed | Source |
|---|---|---|
| record a blocked try | target user id | the email lookup on `auth.user` that every invite already starts with (`#createInvite`) |
| record a blocked try | client ids | the try's `clientIds`, duplicates removed (a resend: the invite row's `client_ids`) |
| record a blocked try | role | the try's `role` (a resend: the invited user's role) |
| record a blocked try | actor, org | the scope's user and org (column defaults, pinned by RLS) |
| notice | `id`, `status` | the holding invite's id; `statusOf` on its row |
| notice | `email`, `name`, `role` | the `users` row of `invites.user_id` |
| notice | `clients` | `invites.client_ids` joined to `clients.id`, `clients.name` |
| notice | `attempts.clientId`, `clientName` | the counting rows' `client_id`, joined to `clients.name` |
| notice | `attempts.count` | number of counting rows for that client and user |
| notice | `attempts.lastAt`, `lastRole`, `lastBy` | the newest counting row for that client (by `occurred_at`, then `id`): its time, `details.role`, and the `users` name and email of its `actor_user_id` |
| notice | order, `truncated` | items by their newest `lastAt`, then invite id; the 51st item sets `truncated` |
| web | date and time shown | `lastAt` through `formatDateTime` in the browser's time zone |
| web | whether to show the section | `meCan(me, "audit.read")` and a non empty answer |

**Key invariants**:
- The answer to a blocked try, and everything a client role can read, is the same with and without this feature.
- Nothing in the notice path is awaited before the answer: neither the audit write nor the "already has an account" mail.
- Audit rows hold ids and the role only. Names and emails are read from `users` at display time, for admins only.
- The notice stores nothing of its own, so it can never disagree with the invites.

**Security model**: writing needs nothing new (the caller already passed `invites.manage`; RLS pins org, client and actor). Reading needs `audit.read` at the route, and RLS on `audit_log` returns no rows outside an all clients scope, so a client scope gets an empty answer even if the route check were lost. No new policy action. The web hides the section with `meCan`; the server still decides. Names and emails of invited people are shown only to admins, who already see them in the invites list.

**Web**: a client component beside `invites-list.tsx`, rendered by `app/(app)/users/invites/page.tsx` above the form and the list. It loads through TanStack Query with the key `["invites", "blocking"]`, so the existing refresh of `invitesKey` reloads it too. It is a plain section built from existing parts (heading, table or list rows, `Tag`, the list's Resend button and Revoke `ConfirmDialog`); it is not a toast and not a coloured banner. It carries one sentence of help: resend the invite, revoke it to free the email, or invite the person yourself with every client they need. With `truncated` it says that the 50 most recent are shown. A failed load shows the existing `ErrorState` with Retry.

**Critical test scenarios**:
- Client admin of C1 invites an email pending at C2: same answer keys as a normal invite, no mail, user row unchanged, one `invite.blocked` row with C1, the user id, the role, and no email in it; a try naming two clients writes two rows. Verifies **AC-1**.
- The audit write is made to fail: the answer is still `201` and `audit.write_failed` is logged; the answer returns before the write settles. Verifies **AC-2**.
- Two blocked tries give `count` 2; a try refused with `429` adds nothing; an admin inviting the same email replaces the invite, mails it and writes no `invite.blocked` row. Verifies **AC-3**.
- With a mailer that never settles, inviting an email that has an account still answers `201`; with a failing mailer the answer is the same. Verifies **AC-4**.
- Admin reads the route after the try: one item, the C2 invite, with C1 under `attempts`, the right count, time, role and the C1 admin's name. A staff invite never shows. Verifies **AC-5**.
- The item stays after C2 resends; it goes after revoke, after accept, and after an admin invites the email again with C1 and C2; with the clock moved 7 days it shows as `expired`. Verifies **AC-6**.
- Each of the six roles calls the route: admin `200`, the rest `403`; an admin of a second org gets no item of the first. Verifies **AC-7**.
- Both client admins read `/invites`, `/users` and `/invites/options` before and after the try: equal answers; `/audit` is `403`. Verifies **AC-8**.
- Browser: the admin sees "Blocked invites" with the person, both clients and the count, revokes from the section, and the section goes; a client admin's page has no such section and makes no request to the route; axe passes. Verifies **AC-9**.

## Build amendments (22 Dec 2026, from the review; A2 goes beyond the approved AC-5 and AC-6, reported to the owner, who may reverse it)

- **A1, a fixed answer time.** The review measured a blocked try about 2.4 ms slower than an email with an account (10 against 7.5 ms, 400 rounds), from the rolled back write. Both now wait until `NOTHING_CREATED_MS` (250 ms) after `InviteSender.send` began. Admins don't wait. If the database takes longer than that, the difference could show again for that one answer. It hides the answer's own time only: a real invite the same client sends at that very moment waits on the same lock, about 1.7 ms longer beside a blocked try. Accepted: each sample costs a real invite and mail, whose own time varies far more, within 5 an hour per address.
- **A2, a client named by an invite it can't see.** After an admin invites someone for C1 and C2, the C1 admin can't see or resend that invite, and trying again is blocked. The first rule hid that try. It now shows, and a resend, which mails the person again, answers it. The time compared is when the mail went out, so a try at the same moment as the admin's invite counts as answered.

## Build plan

Tracer Bullet: one thin path from a blocked try to the admin's screen, then the rest.

1. Add `invite.blocked` to the audit registry; in `InviteSender`, return the found user id with the blocked result and record the rows through `BackgroundWork` after the answer. Satisfies **AC-1**, **AC-2**, **AC-3**.
2. Send the "already has an account" mail through `BackgroundWork`. Satisfies **AC-4**.
3. Add `blockingInvitesSchema`, the service read and `GET /invites/blocking` with `@Can("audit.read")`. Satisfies **AC-5**, **AC-6**, **AC-7**.
4. Add the "Blocked invites" section to `/users/invites`. Satisfies **AC-9**.
5. Tests: API tests for the scenarios above (roles, second org, unchanged client answers), and one browser test. Satisfies **AC-1** to **AC-9**, **AC-8** in particular.

## Consequences

**Positive**:
- A blocked email is no longer invisible: an admin sees who holds it and who wants it, and can fix it in one click.
- Clients learn nothing new, and the speed of the answer no longer tells a blocked try from an existing account (A1).
- No migration, no new table, no new policy action.

**Negative / tradeoffs**:
- A crash between the answer and the write loses that one row (and, since AC-4, that one notice mail). Accepted, as for the failed sign in record.
- The notice lives only on the Invites page. An admin who never opens it does not see it.
- An old try can show on a later invite for the same person, because the rule keeps every try of a client the invite does not name, whatever its date. The shown date tells its age.
- A client whose invite an admin revokes sees it as revoked in their own list, as with any admin revoke.
- The section's wording ships in the web bundle to every signed in browser. It holds no data.

**Neutral**:
- The audit log grows by one row per client per blocked try, bounded by the existing invite limits (30 an hour per sender, 5 an hour per address and client).
- `GET /audit?action=invite.blocked` gives the full history.

## Follow-up

- [ ] If the Invites page proves too quiet, add a count on the User management menu item from the same route.
- [ ] Not decided here (outside the owner's approval): an expired holding invite keeps the email until someone revokes it; a client admin who invites an email with a pending staff invite causes a "you already have an account" mail to a person who has none yet; an admin who invites an email another client invited replaces that invite without being told, and that revoke writes no audit row.
- [x] `/sync`: close the open item in `docs/handoff.md` ("Owner to decide ... answers sent and sends nothing") and note the new route and action in `AGENTS.md`.

## Rationale

Reasoning and options: see [rationale.md](rationale.md).
