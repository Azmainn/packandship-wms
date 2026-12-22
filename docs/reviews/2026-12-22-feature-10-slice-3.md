# Review, claude/brave-tesla-kkynf2, 2026-12-22

**Reviewed by**: claude-fable-5-2 (author on Claude Opus 5.5, per the commit trailers)
**Scope**: 23 files, branch vs `origin/main` (2 commits, `b608025` and `e9b2eae`; merge base `37a0c38`), feature 10 slice 3 only (spec 0009 build plan steps 14 to 17; AC-8, AC-9, AC-10, AC-11 web part, AC-13; section "Screens")
**Verdict**: Approve with nits

## Summary

The slice replaces the `/stores` placeholder with the clients table and a "New client" dialog, adds the read only client drawer with its "Invite user" link, makes the invite form read `clientId` and `role` from the URL, puts "Your clients" on Overview, adds client and store status displays, and writes the browser thread (`isolation-thread.spec.ts`). It is web only: no endpoint, table, migration or policy changes. I found no blocker and no major. The server stays the only judge of scope: the web sends no tenant id, treats the URL id as a lookup key only, parses every answer with the strict shared schemas, and shows the same "Not available" for a junk id, a missing id and another client's id. Four minors: closing the dialog while a create is in flight leaves a stale error (and the client may still be created after Cancel), one deviation from the spec text is not recorded in the spec, the nav table still calls Store management unbuilt, and a handful of UI branches have no committed test.

What I ran, beyond reading every changed file in full with its neighbours (`drawer-param`, `cursor-pages`, `detail-drawer`, `data-table`, `api.ts`, the clients controller, the shared and domain schemas, the invite options route, the policy table, the Playwright config and seed): `vitest run` on `lib/clients.test.ts`, `components/app/client-drawer.test.tsx`, `lib/status.test.ts` and `checks/tokens.test.ts` in `apps/web` (4 files, 232 tests, all pass). As instructed I did not run `pnpm e2e`, `pnpm run ci`, a build, typecheck or lint, and I did not drive the kept e2e stack, so nothing below was reproduced in a browser; each finding says "by reading" where that matters. The verify ledger (`docs/reviews/2026-12-22-feature-10-slice-3-verify.md`, PASS, `ci` green, e2e 62 of 62) appeared while I worked and I read it; it is the builder side's claim and I did not re-run it.

## The four judgement calls I was asked about

1. **Channel label hidden when it equals the store name** (`client-drawer.tsx:60`): sound. The label is hidden only when the name is exactly that store's own channel label, so the channel is never lost: a manual store renamed later shows both lines, and a Shopify store named "Manual and CSV" still shows "Shopify". It is pinned by a unit test. It does differ from the spec text, which is not recorded (minor 2).
2. **When the suggested code stops following the name** (`lib/clients.ts:57`): sound, and it is the spec's literal rule ("until the person types in the code field"). Any input in the code field makes it the person's own for the life of the dialog, including after they empty it; closing the dialog resets it. A `409` on a suggested (untouched) code clears when the name changes, because the code moves with it; that is right. Unit tested, including the emptied case. One small typing wart is listed under Nits.
3. **Invite prefill and later changes** (`invites-manager.tsx:81` to `89`): correct by reading. The prefill is derived on every render from the URL and the loaded options, not copied in an effect, so it follows a late or refetched options answer and disappears when the URL loses the params. It is all or nothing: both params must be valid, the role must be offered and must be a client role, the client must be in the caller's options. Ticking or unticking a box makes the ticks the person's own; picking a role makes the role the person's own and clears the ticks (as the form always did); after a send the ticks clear and the role stays. Nothing here can widen what the server accepts, and an empty tick list for a client role is refused by the API. Two preferences are under Nits, and the interplay has no committed test (minor 4).
4. **No jsdom component tests**: acceptable for this slice, with one condition. The pure parts were pulled out and unit tested (`draftAfter`, `draftErrors`, `createErrors`, `invitePrefill`, `clientIdParam`), the static bodies are rendered with `renderToStaticMarkup`, and the hooks run in Playwright. What that leaves untested is small and listed in minor 4. I would not add jsdom for it; pulling two more derivations out as pure functions closes most of the gap. Since this is now the web's test convention, write it down in `AGENTS.md` at `/sync`.

## Minor

### Closing the dialog while the create is in flight leaves a stale error, and Cancel does not stop the create, `apps/web/app/(app)/stores/new-client-dialog.tsx:98`

**Problem**: by reading, not run. `onOpenChange(false)` (Esc, Cancel, the overlay) resets the draft and the errors, but the request keeps running and nothing blocks the close while `busy` is true (Cancel is not disabled). If the request then fails, line 89 sets the errors on the closed dialog, and the next open shows, for example, "This code is already used by another client." over two empty fields. If it succeeds, the person who pressed Cancel still gets the toast, a new client and its drawer.
**Why it matters**: a client cannot be deleted and its code cannot be changed, so a create that lands after Cancel is permanent. The window is one request long, so this is rare, but the stale error on a fresh form is confusing when it happens.
**Suggested fix**: ignore a close request while `busy` (and mark Cancel inert while saving), or keep a token for the current attempt and drop its result once the dialog has been closed. Clear the errors on open as well as on close.

### The hidden channel label differs from the spec text and is not recorded there, `apps/web/components/app/client-drawer.tsx:60`

**Problem**: AC-9 says the drawer shows each store's "name, channel, status" and the Screens section says the list carries the channel label. The build hides the label for the default manual store, and `client-drawer.test.tsx:48` pins that. The call is only in `docs/handoff.md`, which is rewritten every session.
**Why it matters**: the code is right (see judgement call 1), but the next reader comparing the screen with AC-9, or the person walking the staging checklist, will see a store row with no channel and no note saying why. `CLAUDE.md` asks for such decisions to be recorded.
**Suggested fix**: add a short build amendment to spec 0009 (as spec 0008 did with A1 to A3): the channel label is omitted when it equals the store name. The same note can carry the two other calls: a staff role in the link is ignored, and the prefill is all or nothing.

### The nav table still marks Store management as not built, `apps/web/lib/nav.ts:57`

**Problem**: the `stores` row keeps `phase: "Phase 1: OMS core"`. The field's own comment says "null when the screen is built", and `nav.test.ts:81` ("gives every unbuilt item a phase sentence") still lists "Store management" among the unbuilt items.
**Why it matters**: nothing reads `phase` for a built page today, so no user sees it. But the table is the one source for the placeholder text, and a test now asserts something false; the next person who trusts it (a "coming soon" tag in the sidebar, say) inherits the error.
**Suggested fix**: set `phase: null` on the `stores` row and take "Store management" out of the list in `nav.test.ts`.

### Several new UI branches have no committed test, `apps/web/lib/clients-query.ts:53`

**Problem**: with no jsdom, these branches are reachable only in a browser, and the committed Playwright files do not reach them:
- `useClientDetail`'s state ladder: the "error" branch (a failure that is not a `404`) is never hit. The ladder also decides that a `404` and a junk id read the same, which is the on screen half of the isolation invariant; it is covered only end to end.
- The invite form after the person acts (`invites-manager.tsx:87` to `89`): a role change clears the prefilled tick, an unticked prefill stays unticked, the state after a send. Only the three opening states are asserted.
- The client admin's own path: no test asserts that a client admin sees "Invite user" in the drawer on Overview, or that the two role form (`canInviteStaff` false) takes the prefill. The unit test covers only the refusal for `roles: ["client_viewer"]`.
- The dialog: a `422` and a form level `409` shown through the component, and errors clearing on edit. `createErrors` is unit tested; its wiring is not.
The verify ledger exercised most of these by hand with stubs (the `500`, the stubbed `422`, `DEFAULT_WAREHOUSE_MISSING`, paging with 55 rows), which is good evidence for today but does not stay in CI.
**Why it matters**: these are the branches a later change to the shared hooks or the invite form is most likely to break without a red test. None is a security control; the server refuses regardless.
**Suggested fix**: move the two derivations into `lib/clients.ts` as pure functions with unit cases, as was done for the draft: the drawer state from `(rawId, id, isPending, isError, is404)`, and the invite form's `{ role, picked }` from `(roleChoice, pickedChoice, prefill, defaultRole)`. Add to the thread spec: the client admin of A sees "Invite user" and the form opens with A ticked; changing the role unticks it.

## Nits

- `apps/web/lib/clients.ts:45`, by reading: turning letters into capitals inside a controlled input moves the caret to the end when a small letter is typed in the middle of the code. Typing at the end (the normal case) is unaffected.
- `apps/web/app/(app)/users/invites/invites-manager.tsx:229`, preference: switching between Client admin and Client viewer clears the client that the drawer link ticked, although both roles use the same list. It fails safe (the API refuses an empty list), but the person must tick again. Keeping the ticks when the old and new role take the same kind of choice would serve AC-9's "one click" better.
- `apps/web/app/(app)/users/invites/invites-manager.tsx:87`: the role shows the default (Client viewer) and flips to the linked role when the options arrive, and nothing on the form says it was filled from a link. A link can therefore preselect Client admin for a person who expects the usual default. This is the spec's design and the build already narrows it (client roles only, client must be in the options); a one line cue such as "Filled in from the client's page" would make it visible. For the owner, not a defect.
- `apps/web/lib/clients.ts:137`: the two client roles are written out again here while `CLIENT_ROLES` lives in `invites-manager.tsx`; a third client role would silently never prefill. `codeAsTyped` (line 45) likewise repeats `asciiUpper` from `@pns/domain`.
- `apps/web/app/(app)/stores/page.tsx:15`: `canCreate` is always true here, because `requireNav("stores")` already requires `clients.manage`; the prop and both conditionals can go.
- `apps/web/app/(app)/stores/stores-clients.tsx:21` and `apps/web/app/(app)/your-clients.tsx:19`: the query to table state ladder is written out twice (and a third time in the invite list); one small helper would do.
- `apps/web/app/(app)/stores/new-client-dialog.tsx:54`: a form level error (`errors.form`) stays on screen while the person edits; it clears only on the next submit.
- `apps/web/app/(app)/stores/new-client-dialog.tsx:81`: a create made from a later page of the list refreshes that page, where the new (newest) client is not shown. The drawer opens, so nothing is lost.
- `apps/web/app/(app)/stores/new-client-dialog.tsx:36`: `CODE_HINT` is exported but used only in this file.
- `apps/web/components/app/client-drawer.tsx:51`: the list has `aria-label="Stores"` inside a section already named by the "Stores" heading, so a screen reader hears it twice.
- `apps/web/e2e/isolation-thread.spec.ts:301`: the "no email, name or code" check leaves out `B.code` and "Thread Viewer B".
- `apps/web/e2e/a11y.spec.ts:43`: axe runs on Overview with the sheet and the drawer, as the build plan asks. `/stores` and the "New client" dialog (the first form in a dialog) are not scanned; one more page in the loop would cover them.
- `apps/web/lib/clients.ts:1`: this is the first run time import of `@pns/domain` in the browser bundle (before, type only). The package is a CommonJS barrel, so everything it exports ships to every browser as it grows (the policy table today; transitions and pricing code later). Not a rule break, since the spec asks for the shared code rule, but worth a subpath export before pricing lands.
- From the verify ledger: the "Client created" toast covers "Invite user" for a few seconds. Cosmetic; record or move the toast.
- `CLAUDE.md:18`: the builder model line changes to Opus 5.6 in this branch, attributed to the owner. The repository cannot show that instruction; the owner should confirm it when approving the PR.

## Strengths

- The isolation invariant holds on screen as written. `clientIdParam` lets only a UUID reach the API; `useClientDetail` maps a junk id and a `404` to the same "unavailable" state, checked before the generic error; the drawer keeps the neutral title "Client" and shows no invite link in that state. The thread spec asserts all three refusals from each client session, including the exact `404` body.
- Nothing tenant related comes from the browser. The create body is `name` and `code` only, the list and the drawer ask only for what RLS will give, and "Your clients" ignores the client switcher by construction.
- Answers are parsed with the same strict Zod schemas the API answers with, and a unit test proves an extra field (`orgId`) is refused. Error `details` stay `unknown` on `ApiFailure` until a Zod schema reads them.
- The form's rule is the API's own schema (`clientCreateInputSchema`), not a copy, and a refused create is mapped to its field by code and status, with a forged or unknown issue path falling back to the form line.
- The prefill is derived, not synced through an effect, which is why a cached options answer that lacks a just created client corrects itself when the refetch lands. It is deliberately narrower than the spec allows: a staff role in the URL prefills nothing.
- Visibility is by permission, never by role name (`meCan` on `clients.read`, `clients.manage`, `invites.manage`), and the page guard still returns the real `404` for `/stores`.
- The thread spec is a real end to end proof: two factor sign in, both clients, the drawer link, accept with two factor setup, a second real sign in, the three refusals each way, a refused create, then the audit rows by id with a no PII check. The status tables are pinned against the database lists so a new status cannot ship unlabelled.
- Double submit is closed twice: the synchronous `busy` guard and the unique code on the server.

## Test coverage

Covered: the suggested code and its hand off to the person, the local rule, every create error mapping, the URL id, the invite link and prefill rules, the list URL, the `404` test, the strict schema (`lib/clients.test.ts`); the drawer body, its read only shape, truncated and empty stores, the table's columns and its four states (`client-drawer.test.tsx`, static render); the status and channel tables (`lib/status.test.ts`); in the browser, AC-8 create with the suggestion and a real `409`, AC-9 drawer and prefill (for the admin), AC-10 for a client admin and a client viewer, AC-11 rows, AC-13 whole thread, axe on Overview with the sheet and drawer, and no sideways scroll on `/stores` at 390 and 768 px.

Not covered by a committed test: the items in minor 4 (drawer error state, the invite form after the person acts, the client admin's own invite link, the dialog's `422` and form level error wiring), the close while saving case in minor 1, and a second page of the clients list (the paging hook is shared with the invite list, and the ledger checked it by hand). No new endpoint ships in this slice, so no new tenant isolation or role visibility API test is owed; slice 2's `clients.e2e.test.ts` holds those.

## Resolution (builder, 22 Dec 2026)

| Finding | Outcome | What changed |
| --- | --- | --- |
| Minor: closing the dialog while the create is in flight | Fixed | The dialog ignores a close and Cancel is disabled while saving. Browser test holds the answer back and presses Esc |
| Minor: the hidden channel label is not in the spec | Fixed | Spec 0009, build amendments A1 to A3 |
| Minor: the nav table marks Store management as not built | Fixed | `phase: null`, test list corrected |
| Minor: branches with no committed test | Fixed | `drawerStateOf`, `inviteSelection` and `picksAfterRole` are pure and unit tested. The thread spec now covers a `422`, a form level `409`, the drawer's error with Retry, and the client admin's own invite link |
| Nit: switching between the client roles clears the tick | Fixed | The ticks stay between the two client roles |
| Nit: form level error stays while editing | Fixed | Any edit clears it |
| Nit: client roles written twice | Fixed | One `CLIENT_ROLES` in `lib/clients.ts` |
| Nit: `canCreate` always true; `CODE_HINT` exported; "Stores" read twice | Fixed | Removed; not exported; the list is named by its heading |
| Nit: the PII check leaves out B's code and the viewer's name | Fixed | Both added |
| Nit: axe does not cover `/stores` or the dialog | Fixed in part | Both scanned in the thread spec, light theme at the default size only |
| Nit: caret jumps when typing a small letter mid code | Left | Rare, and the code is at most 12 characters |
| Nit: no cue that a link filled the form | Left for the owner | A preference, not a defect |
| Nit: the table state ladder is written three times; `codeAsTyped` repeats `asciiUpper` | Left | Small; tidy when a fourth table needs it |
| Nit: a create from a later page shows no new row there | Left | The drawer opens on the new client |
| Nit: `@pns/domain` now ships to the browser | Recorded | `docs/handoff.md`, open items: give it a browser entry before pricing code lands |
| Nit: the toast covers "Invite user" briefly | Recorded | `docs/handoff.md`, open items |
| Nit: the builder model line in `CLAUDE.md` | For the owner | Named in the PR body and the report |
