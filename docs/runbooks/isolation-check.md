# Isolation check on staging (spec 0009, AC-19)

One person walks this by hand on staging, in about 15 minutes. It proves that a user of client A can't see client B, and the other way round. It is part of the Phase 0 exit check: Phase 1 waits until every step passes.

- **Who**: Ayaz, or whoever the owner names.
- **When**: once staging is live, and again whenever sign in, roles or tenant isolation change in a big way.
- **Use only made up names and addresses.** Staging mail goes to the log, so nothing is really sent. The test clients stay on staging for good: nothing deletes a client.

If a step fails, stop, write down what you saw, and don't tick anything. A user seeing the other client's name anywhere is a serious failure: tell the owner straight away.

## Before you start

You need:

- Staging running, and your own admin account with two factor on it ([deploy runbook](deploy.md), sections 1 and 2).
- Access to the Render dashboard, to read the API's log.
- An authenticator app on your phone.
- Two separate browser sessions: your normal window for the admin, and a private window for the test users. All private windows share one sign in, so close every private window before you switch from user A to user B.

Two checks on Render. **Skip both if staging was created after 22 Dec 2026**: a new staging gets everything on its first deploy.

- [ ] **0a.** Before feature 10 slice 1 deploys to an older staging: `DATABASE_AUTH_PASSWORD` is listed in the `pns-staging-api-secrets` group. If not, add it by hand ([deploy runbook](deploy.md), "Before the first deploy of feature 10 slice 1").
- [ ] **0b.** Before slice 2 deploys to an older staging: the client code query returns no rows ([deploy runbook](deploy.md), "Before migration 0007").

Below, `<staging>` is the web address, for example `https://pns-staging-web.onrender.com`.

## Part 1: the admin sets up two clients

- [ ] **1. Note the versions.** Open `<staging>/healthz` and `<staging>/api/health`. Both say `"status":"ok"` and `"deployEnv":"staging"`. Write down both `commit` values. They can differ, because a change to only one of the two apps deploys only that one.
- [ ] **2. Sign in as the admin** in your normal window, with your password and the six digit code. You land on **Overview**.
- [ ] **3. Create client A.** Open **Store management**, click **New client**, and enter the name `Alpha Check` and the code `CHKA`. "Client created" appears and the client's panel opens. Copy the long id after `?client=` in the address bar: this is **A's id**.
- [ ] **4. Create client B** the same way: name `Beta Check`, code `CHKB`. Copy **B's id**.

On a repeat run these codes are taken. Use `CHKA2` and `CHKB2`, and so on.

## Part 2: a user of client A sees only A

- [ ] **5. Invite A's user.** Open A's panel and click **Invite user**. The form opens with only `CHKA · Alpha Check` ticked and the role **Client admin**. Enter the email `check.a@example.com` and any made up name, then click **Send invite**.
- [ ] **6. Get the link.** Render > `pns-staging-api` > **Logs**, search `mail:log`. Find the line with `to=check.a@example.com` and copy the address after `link=`. If the line ends with `"}`, leave those two characters out, or the link won't work. The link works once, for 7 days.
- [ ] **7. Accept it.** Open the link in a private window. Set a password of at least 12 characters, then set up two factor when asked. Sign out and sign in again with the password and a code.
- [ ] **8. Only A shows.** **Overview** has a **Your clients** list with one row, `Alpha Check`. Open it: the store "Manual and CSV" is listed.
- [ ] **9. B is refused.** In the same private window, open each address:

  | Open | You must see |
  | --- | --- |
  | `<staging>/?client=<B's id>` | A panel that says "Not available", with no name or code |
  | `<staging>/stores` | The "Not found" page |
  | `<staging>/api/v1/clients/<B's id>` | `{"code":"NOT_FOUND","message":"Client not found"}` |
  | `<staging>/api/v1/clients` | One client in `items`: `Alpha Check` |

- [ ] **10. A can't create a client.** In the same window, go back to `<staging>`, open the browser console (F12, then **Console**), paste this and press Enter. Chrome may ask you to type `allow pasting` first.

  ```js
  await fetch("/api/v1/clients", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Should Fail", code: "NOPE" }),
  }).then(async (r) => [r.status, (await r.json()).code]);
  ```

  It must answer `403` and `FORBIDDEN`. Step 14 looks for the record this leaves.

Close every private window.

## Part 3: a user of client B sees only B

- [ ] **11. Invite B's user** as the admin, from B's panel. Change the role to **Client viewer** and use the email `check.b@example.com`. Get the link from the log as in step 6.
- [ ] **12. Accept it** in a new private window. A viewer doesn't have to set up two factor. **Your clients** shows one row, `Beta Check`.
- [ ] **13. A is refused.** Repeat the table in step 9 with **A's id**. The last address must list only `Beta Check`.

## Part 4: every step left a record

- [ ] **14. Read the audit log.** As the admin, open `<staging>/api/v1/audit?limit=100`. Newest rows come first. Search the page (Ctrl+F or Cmd+F) for each action:

  | Action | How many from this run |
  | --- | --- |
  | `client.created` | 2, with A's id and B's id as `targetId` |
  | `invite.created` | 2, with A's id and B's id as `clientId` |
  | `invite.accepted` | 2 |
  | `user.scopes_changed` | 2 |
  | `user.two_factor_enabled` | 1 (A's user) |
  | `auth.sign_in` | At least 2 (you, and A's user in step 7) |
  | `authz.denied` | 1 (step 10) |

- [ ] **15. No personal details in it.** Search the same page for `@`, `Alpha`, `Beta` and `CHK`. None may appear.

## Record the result

Create `docs/reviews/<date>-feature-10-verify.md` (or ask Claude to, and give it your notes) with this section:

```md
## Staging check

- Date:
- Checked by:
- Web commit (`/healthz`):
- API commit (`/api/health`):

| Step | Pass or fail | Notes |
| --- | --- | --- |
| 1 | | |
```

Add one row per step, 1 to 15, plus 0a and 0b if you ran them. Leave out passwords, invite links and two factor codes.

When every step passes, tick feature 10, slice 4 in `docs/scope/foundation.md`. If any step fails, leave it open and start a `/debug` session with your notes.
