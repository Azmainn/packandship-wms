# Review, claude/amazing-johnson-9i79af (feature 10 slice 4, the isolation check runbook), 2026-12-22

**Reviewed by**: claude-fable-5-2 (author on Claude Opus 5.6, per the commit trailer and the verify ledger)
**Scope**: 4 files, branch vs `main` (merge base `b050250`); docs only, test signal none by design
**Verdict**: Changes requested

## Summary

The branch adds `docs/runbooks/isolation-check.md` (the AC-19 staging checklist), its local verify ledger, and scope and handoff edits, including a new "Phase 0 close out" plan. Every label, address and answer in steps 1 to 13 was checked against the code and matches it. Two steps do not hold up when a person follows them as written: the audit counts in step 14 are wrong on the very first walk and four of the seven rows cannot be tied to this run, and the repeat run note changes the client codes but not the emails, so a second walk dies at step 6. No rule in `CLAUDE.md` is broken; no code changed.

What was checked and matches: `/healthz` and `/api/health` shapes (`release.deployEnv`, `release.commit`), the build filters behind "the commits can differ", nav and page titles, the New client dialog, `?client=<id>`, the invite prefill (`CHKA · Alpha Check`, Client admin, Send invite), the `[mail:log]` line and the trailing `"}` of the pino JSON line, the 7 day single use link, the 12 character password, two factor required for client admin and not for client viewer, "Not available", the "Not found" page, the exact `404` body, the `403 FORBIDDEN` snippet, the audit field names (`targetId`, `clientId`), group and service names in `render.yaml`, and the two deploy runbook headings.

## Major

### 🟠 Step 14's counts are wrong on the first walk, and most rows cannot be tied to this run, `docs/runbooks/isolation-check.md:73`

**Problem**: The step opens `/api/v1/audit?limit=100` with no time filter and tells the person to count each action with Ctrl+F. Three things break that.

1. The page also holds the admin's own setup, which the runbook itself requires ("your own admin account with two factor on it", deploy runbook section 2). That setup writes `invite.created` (`invite.service.ts:315`, through `issueFirstAdmin`), `invite.accepted` (`:613`), `user.two_factor_enabled` (`auth.ts:498`) and `auth.sign_in`. On a new staging those rows are well inside the newest 100. So the person finds 3 `invite.created`, 3 `invite.accepted` and 2 `user.two_factor_enabled` where the table says 2, 2 and 1. Every repeat run adds more.
2. Only `client.created` and `invite.created` carry an id the person wrote down. `invite.accepted`, `user.scopes_changed`, `user.two_factor_enabled` and `auth.sign_in` target a user id, and the runbook never has the person note the two test users' ids. "From this run" cannot be decided for those rows.
3. `auth.sign_in` "at least 2" is met by the admin's earlier sign ins alone, and a Ctrl+F for `auth.sign_in` also counts every `auth.sign_in_failed` row (one mistyped code makes one). So the step cannot show that A's user's sign in was recorded, which is the row AC-11 names.

The local verify did not catch this because it did not do what the step says: its ledger reports exactly 2, 2, 2, 2, 1, 2, 1 "in the run's rows" on a database that had just run the whole e2e suite, which is only possible with a time filter. The e2e test itself uses `&from=<start>` and the user ids from `/api/v1/me` (`isolation-thread.spec.ts:349`).

**Why it matters**: This step is the evidence for AC-11 on staging and part of the Phase 0 exit check. As written the person either stops on a false failure (the runbook says "if a step fails, stop") or decides by eye which rows are theirs, and the sign in row can pass without existing. A reader who did not write the code has no way to resolve it.

**Suggested fix**: In step 1 have the person write down the start time in UTC. In steps 8 and 12 have them open `<staging>/api/v1/me` in the private window and note the user's `id`. In step 14 use `/api/v1/audit?limit=100&from=<start time, e.g. 2026-12-23T09:00:00Z>` (the endpoint already takes `from`), give exact counts for that window, and name the id to match per row (`targetId` = A's user for `invite.accepted`, `user.scopes_changed`, `user.two_factor_enabled` and one `auth.sign_in`; `actorUserId` = A's user for `authz.denied`). Tell them to search `"auth.sign_in"` with the closing quote, or use `&action=auth.sign_in`. Then walk the step once by hand on the kept e2e stack exactly as worded.

### 🟠 A repeat run fails at step 6: the emails are taken too, `docs/runbooks/isolation-check.md:34`

**Problem**: The repeat note says only the codes are taken (`CHKA2`, `CHKB2`). The emails `check.a@example.com` and `check.b@example.com` are taken as well: after a first walk both are active users. Inviting an active user's email takes the "existing account" path (`invite.service.ts:203`, `#reusableInvited` returns false unless the user is still `invited`): no invite row, no `invite.created` audit row, and the log line is `kind=existing_account` with no `link=`. The API answers the same `201` on purpose, so the screen still says "Invite sent".

**Why it matters**: The runbook plans repeats ("again whenever sign in, roles or tenant isolation change in a big way") and a second walk is the normal outcome of any failed first walk. On it the person sees "Invite sent", finds no new link, or finds the old used link from the first run in the log and gets "This link doesn't work". That reads as a product failure in a security check and sends someone to `/debug` for nothing. Steps 7, 8, 12 and the step 14 counts then all fail behind it.

**Suggested fix**: Extend the repeat note to the emails (`check.a2@example.com`, `check.b2@example.com`, matching the code suffix), and say why in one line: an email that already has an account gets no new link although the screen says "Invite sent". In step 6 add the expected shape, `kind=invite ... link=`, so a `kind=existing_account` line is recognised.

## Minor

### 🟡 Step 9 has no positive control for the other client's id, `docs/runbooks/isolation-check.md:42`

**Problem**: "Not available" and `404 NOT_FOUND` are also what a wrong id gives. A mis-copied id (a valid UUID that is not B's) passes rows 1 and 3 without proving anything; by design the answers are identical.
**Why it matters**: The two rows that prove the cross client refusal can pass on a typo. Row 4 and step 8 still cover the list.
**Suggested fix**: Before the private window opens the addresses, have the admin open `<staging>/stores?client=<B's id>` in the normal window and see `Beta Check`. Same for A's id in step 13.

### 🟡 The test users also stay on staging, and the runbook does not say so, `docs/runbooks/isolation-check.md:7`

**Problem**: The header says the test clients stay for good. So do the two users: there is no disable or delete user endpoint (`users.controller.ts` has list and two factor reset only). `check.b` is a client viewer with a password and no two factor, live on a public address for as long as staging exists.
**Why it matters**: A throwaway password chosen in a hurry becomes a permanent credential on an internet facing app. Low value target, but it is avoidable, and the person should know the accounts remain.
**Suggested fix**: Add one line: the test users stay too, so give each a long random password from a password manager and never one used elsewhere. Note it as a follow up for feature 12 (user management) to disable them.

### 🟡 Steps 3 to 5 leave out what the screen does, `docs/runbooks/isolation-check.md:31`

**Problem**: Typing the name fills the Code field with a suggestion (`ALPHAC`, then `BETACH`); the person must replace it with `CHKA`, and nothing says so. The save button ("Create client") is not named. After step 3 A's panel is open over the page, and after step 4 B's is; neither step says to close it before "New client" or before opening A's panel in step 5. "Invite sent" is not given as step 5's expected result.
**Why it matters**: The runbook is for someone who did not write the code. Accepting the suggested code makes step 5's `CHKA · Alpha Check` label and the `CHK` search in step 15 not match what they see.
**Suggested fix**: Step 3: "the Code field fills itself; replace it with `CHKA`, then click **Create client**". Steps 4 and 5: "close the panel (Esc) first". Step 5: "'Invite sent' appears".

### 🟡 The close out is a new gate before Phase 1 that the phase documents do not know, `docs/scope/foundation.md:128`

**Problem**: The new section says the close out "finishes before Phase 1 starts". `docs/phases.md` ("Phase gate": no phase starts until the previous exit check passes), the `Exit check` line at the top of `foundation.md`, and the phase table in `docs/scope/index.md` still name the exit check as the only gate. The section is also unnumbered and has no At a glance row, unlike every other section in the scope files (`scope-template.md`).
**Why it matters**: Two documents now state the Phase 1 start condition differently. `handoff.md` carries it today, but that file is rewritten every session; a later session reading `phases.md` or `index.md` would start Phase 1 after the exit check.
**Suggested fix**: In `/sync`, add one line to the Phase 0 block of `docs/phases.md` and to the Phase 0 row of `docs/scope/index.md` (owner, 22 Dec 2026), or state in the close out section that it is deliberately kept out of the phase gate. Decide whether it gets a number or a row.

## Nits

- ⚪ `docs/runbooks/isolation-check.md:20`, 0a and 0b are "before the deploy" checks inside a walk that starts "once staging is live", and no staging existed when slices 1 and 2 merged (handoff, feature 3 row). Say plainly that they do not apply to the first staging; "created after 22 Dec 2026" is unclear for the day itself. 0b also relies on deploy.md, which does not say where to run the SQL.
- ⚪ `docs/runbooks/isolation-check.md:18`, "all private windows share one sign in" is true for Chrome, Edge and Firefox, not Safari (each private tab is separate, so step 9 would land on sign in). Name the browsers.
- ⚪ `docs/runbooks/isolation-check.md:38`, "any made up name": give fixed names (`Alpha User`, `Beta User`) so step 15's search also covers the user's name, as AC-11 requires.
- ⚪ `docs/runbooks/isolation-check.md:40`, say that the Sign out button is at the bottom of the security page, that the sign in email is `check.a@example.com`, and that the authenticator app now has a second entry for it.
- ⚪ `docs/runbooks/isolation-check.md:106`, the scope tick goes through a PR (`docs/phases.md`, "Shared files"); say so.
- ⚪ `docs/scope/foundation.md:125`, "every step tried on the local built app" overstates: the verify ledger lists 0a, 0b and everything on Render as not checked. Write "steps 1 to 15".
- ⚪ `docs/handoff.md:82`, the owner line still asks for the slice 1 and slice 2 pre deploy checks, which the runbook now says to skip on a new staging. Make the two agree.
- ⚪ `docs/runbooks/deploy.md:45`, the deploy runbook does not point to the new runbook; one line at the end of section 2 ("then walk isolation-check.md") would make it findable.

## Strengths

- Steps 1 to 13 are exact: every button, heading, checkbox label, address and JSON answer matches the code, including the non obvious ones (`CHKA · Alpha Check`, the `"}` after the link in the JSON log line, the viewer needing no two factor, the two commit values and why they can differ).
- It covers the whole spec checklist (items 1 to 10) and goes further where it counts: the refused create (`authz.denied`), names and codes in the PII search, both commits recorded.
- Step 10's snippet is the same call the browser test makes, so the staging check and CI prove the same thing.
- The verify ledger is honest about its limits: it keeps AC-19 open and lists what was not checked (Render, 0a, 0b, the paste warning).
- The handoff edits are accurate (slice 3 is on `main` as #95) and the scope row splits "written" from "walked", so the staging box stays unticked as AC-19 requires.

## Test coverage

None by design: the diff is documentation only, and its gate is the walk itself plus `/check verify`. The verify ledger shows steps 1 to 13 and 15 exercised on the local production build. Step 14 was exercised with a filter the runbook does not give the reader (first major), and the repeat run path was not exercised (second major). After the fixes, `/check verify` should walk step 14 by hand as worded, and run the walk twice on one database.

## Resolution (22 Dec 2026)

Step numbers above are the old ones; a new step 5 moved the later steps by one.

| Finding | Result |
| --- | --- |
| Major: audit counts | Fixed. Step 2 notes the start time, step 15 uses `from=<start time>`, searches with quotes and names the id for each row; steps 9 and 13 note the user ids |
| Major: repeat run | Fixed. New emails as well as new codes, with the reason; step 7 gives the `kind=invite` shape. Walked twice on one database |
| Minor: no positive control | Fixed. New step 5 opens both ids as the admin first |
| Minor: test users stay | Fixed in the header, with a long random password each. Disabling users is feature 12 |
| Minor: missing screen steps | Fixed in steps 3, 4 and 6 |
| Minor: close out unknown to the phase documents | Fixed in `docs/phases.md`, `docs/scope/index.md` and the exit check line. It stays unnumbered on purpose: it is a phase step, not a feature |
| Nits | All eight fixed |
