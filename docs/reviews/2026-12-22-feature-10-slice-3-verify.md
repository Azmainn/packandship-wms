# Verify, feature 10 slice 3 (client screens and the browser thread), 2026-12-22

**Run by**: Claude Opus 5.6 (the slice was built by Opus 5.5), against the real built app: `E2E_KEEP=1 pnpm e2e` (production builds; API :4100, web :3100, fresh database), then Playwright scripts and live SQL on the same stack.
**Spec**: [0009](../specs/0009-tenant-isolation-thread/index.md), slice 3 (build plan steps 14 to 17): AC-8, AC-9, AC-10, AC-11 (the thread), AC-13.
**Verdict**: PASS for slice 3. AC-19 (staging) belongs to slice 4.

## Found during verify
- No acceptance criterion failed.
- **The "Client created" toast covers the drawer's "Invite user" button** for the few seconds it shows ([screenshot](evidence/2026-12-22-feature-10-slice-3/drawer.webp)). Cosmetic; it clears by itself.

## Evidence ledger
"Live script" means a Playwright script on the kept stack. "Stubbed" marks an answer the browser was given in place of the API's.

| AC | Check | Command | Result |
| --- | --- | --- | --- |
| 8 | List: columns, newest first | e2e `the admin creates two clients`; live script against SQL | headers Name, Code, Warehouse, Status; row ids equal `select id from clients ... order by created_at desc, id desc` ([screenshot](evidence/2026-12-22-feature-10-slice-3/stores.webp)) |
| 8 | Paged | live script, 55 rows added by SQL and removed after | 50 then 10 of 60, no repeat; Previous returns to page 1 |
| 8 | Loading, empty, error | live script (list delayed; empty and `500` stubbed) | `aria-busy` rows; "No clients yet" with its own New client button; error with Retry, and Retry loads the rows ([screenshot](evidence/2026-12-22-feature-10-slice-3/stores-error.webp)) |
| 8 | Suggested code, capitals, hint | live script; e2e | "Acme Tees" gives `ACMETE`; a typed code stays when the name changes and shows in capitals; the hint is visible |
| 8 | `409` and `422` under their field | live script | the real `409 CLIENT_CODE_TAKEN` shows under Code ([screenshot](evidence/2026-12-22-feature-10-slice-3/new-client-409.webp)); a stubbed `422` naming `name` shows under Name; the real API's `422` has the same shape (`details.issues[].path` `name`, `code`) |
| 8 | A refusal that names no field | live script, default warehouse unset by SQL then restored | the real `409` shows on the form: "Set a default warehouse before creating a client"; no client row written |
| 8 | Success | e2e; live script and SQL | toast, list refreshed, drawer open; one client, one "Manual and CSV" store, one audit row with empty details, one sent event `{ clientId }`. A real double click sends one POST |
| 9 | Drawer fields, read only | e2e; live script | name, code, status, warehouse, created date, stores; no text box, only the Close button ([light](evidence/2026-12-22-feature-10-slice-3/drawer.webp), [dark](evidence/2026-12-22-feature-10-slice-3/drawer-dark.webp), [390 px](evidence/2026-12-22-feature-10-slice-3/drawer-390.webp)) |
| 9 | URL, keyboard, focus, failure | live script | Enter opens a row; Esc clears `?client=`; Back closes and focus returns to the row; a stubbed `500` shows Retry and no invite link |
| 9 | Invite user prefill | e2e; live script | exactly that client ticked and Client admin chosen ([screenshot](evidence/2026-12-22-feature-10-slice-3/invite-prefill.webp)); an unknown client, `role=admin` and `role=bogus` each open the form as usual, nothing ticked |
| 9 | Link needs `invites.manage` | e2e (client viewer); live script (operator) | no "Invite user" link |
| 10 | "Your clients" by permission | e2e; live script | operator, client admin and client viewer see it ([screenshot](evidence/2026-12-22-feature-10-slice-3/your-clients.webp)); the admin does not; an empty list (stubbed) says "No clients yet" |
| 10 | Out of scope equals missing | e2e `sees only A`, `sees only B`; live script | the other client's link and an unknown id both show "Not available"; `/stores` answers 404 with the not found page ([screenshot](evidence/2026-12-22-feature-10-slice-3/stores-404.webp)) |
| 11 | Each step leaves its row, ids only | e2e `every step left its audit row`; SQL | sign in, client, invite, accept, scopes, two factor and refused create all found; 0 of the run's audit rows hold an `@` or the thread's names or codes |
| 13 | The whole thread in a browser | `apps/web/e2e/isolation-thread.spec.ts` | 6 of 6: A's admin sees only A, B's viewer sees only B, and `GET /api/v1/clients/<other id>` answers `404` from each session |
| 13 | Axe on Overview with the sheet and the drawer | `a11y.spec.ts` | no serious or critical issue, light and dark, 1280 and 390 px |

The browser console showed only the failed requests these checks caused on purpose.

## Checks run
- `pnpm run ci`: green (web 348, api 164, db 83, domain 63, worker 26, shared 10, email 5).
- `pnpm e2e`: 62 of 62.

## After the review fixes
The fixes changed the New client dialog, the invite form and the drawer's state code, so both suites ran again:
- `pnpm run ci`: green (web 353, the rest as above).
- `pnpm e2e`: 63 of 63, with a new thread test: Esc and Cancel do nothing while saving, a `422` shows under Name, a form level `409` clears on edit, and the drawer's error offers Retry. The client admin's own invite link and prefill, and axe on `/stores` and the dialog, are covered too.
