# Isolation check on staging (spec 0009, AC-19)

One person walks this by hand on staging, in about 15 minutes. It proves that a user of client A can't see client B, and the other way round. It is part of the Phase 0 exit check: Phase 1 waits until every step passes.

- **Who**: Ayaz, or whoever the owner names.
- **When**: once staging is live, and again whenever sign in, roles or tenant isolation change in a big way.
- **Use only made up names and addresses.** Staging mail goes to the log, so nothing is really sent. The test clients and the two test users stay on staging for now, because no screen can remove them yet. Give each user its own long random password from a password manager, never one used elsewhere.

If a step fails, stop, write down what you saw, and don't tick anything. A user seeing the other client's name anywhere is a serious failure: tell the owner straight away.

## Before you start

You need:

- Staging running, and your own admin account with two factor on it ([deploy runbook](deploy.md), sections 1 and 2).
- Access to the Render dashboard, to read the API's log.
- An authenticator app on your phone.
- Two separate browser sessions: your normal window for the admin, and a private window for the test users. Use Chrome, Edge or Firefox. There, all private windows share one sign in, so close every private window before you switch from user A to user B.

**Which staging?** The steps below name the $20 setup. On free staging:

| Where it says | On free staging |
|---|---|
| deploy runbook, sections 1 and 2 | [free staging runbook](staging-free.md), sections 1 and 2 |
| `pns-staging-api` (logs) | `pns-staging-free` |
| the web address | `https://pns-staging-free.onrender.com`, or the one Render shows |
| step 1, the commits can differ | they must be the same |

**First staging, created from today's `main`: skip 0a and 0b.** Its first deploy already includes everything. They matter only for a staging that was running before feature 10 was merged, and then before the deploy, not after it.

- [ ] **0a.** Before slice 1 deploys: `DATABASE_AUTH_PASSWORD` is listed in the `pns-staging-api-secrets` group. If not, add it by hand ([deploy runbook](deploy.md), "Before the first deploy of feature 10 slice 1").
- [ ] **0b.** Before slice 2 deploys: the client code query returns no rows ([deploy runbook](deploy.md), "Before migration 0007").

Below, `<staging>` is the web address, for example `https://pns-staging-web.onrender.com`.

## Part 1: the admin sets up two clients

- [ ] **1. Note the versions.** Open `<staging>/healthz` and `<staging>/api/health`. Both say `"status":"ok"` and `"deployEnv":"staging"`. Write down both `commit` values. They can differ, because a change to only one of the two apps deploys only that one.
- [ ] **2. Sign in as the admin** in your normal window, with your password and the six digit code. You land on **Overview**. Now open `<staging>/api/v1/audit?limit=1`. It shows one row, your own sign in (`"action":"auth.sign_in"`). Copy its `occurredAt` value, for example `2026-12-22T09:29:55.123Z`: this is the **start time** for step 15.
- [ ] **3. Create client A.** Open **Store management**, click **New client** and enter the name `Alpha Check`. The Code field fills itself: replace it with `CHKA`. Click **Create client**. "Client created" appears and the client's panel opens. Copy the long id after `?client=` in the address bar: this is **A's id**.
- [ ] **4. Create client B.** Close the panel (Esc) and do the same with the name `Beta Check` and the code `CHKB`. Copy **B's id**.
- [ ] **5. Check both ids.** Open `<staging>/stores?client=<A's id>`: the panel says `Alpha Check`. Do the same with B's id: `Beta Check`. This matters because a mistyped id is refused later just like a real one, and would prove nothing.

**Second run on the same staging?** Use new codes and new emails everywhere below: `CHKA2`, `CHKB2`, `check.a2@example.com`, `check.b2@example.com`, and so on. A used code is refused. A used email still says "Invite sent", but no invite is made and the log line has no link.

## Part 2: a user of client A sees only A

- [ ] **6. Invite A's user.** Close any open panel (Esc), open A's row and click **Invite user**. The form opens with only `CHKA · Alpha Check` ticked and the role **Client admin**. Enter the email `check.a@example.com` and the name `Alpha User`, then click **Send invite**. "Invite sent" appears.
- [ ] **7. Get the link.** Render > `pns-staging-api` > **Logs**, search `mail:log`. Find the line with `kind=invite to=check.a@example.com` and copy the address after `link=`. If the line ends with `"}`, leave those two characters out, or the link won't work. The link works once, for 7 days.
- [ ] **8. Accept it.** Open the link in a private window. Set a password of at least 12 characters, then set up two factor when asked. This adds a second entry to your authenticator app. Click **Sign out** at the bottom of that page, then sign in as `check.a@example.com` with the password and a code from the new entry.
- [ ] **9. Only A shows.** **Overview** has a **Your clients** list with one row, `Alpha Check`. Open it: the store "Manual and CSV" is listed. Then open `<staging>/api/v1/me` and copy the `id`: this is **A's user id**.
- [ ] **10. B is refused.** In the same private window, open each address:

  | Open | You must see |
  | --- | --- |
  | `<staging>/?client=<B's id>` | A panel that says "Not available", with no name or code |
  | `<staging>/stores` | The "Not found" page |
  | `<staging>/api/v1/clients/<B's id>` | `{"code":"NOT_FOUND","message":"Client not found"}` |
  | `<staging>/api/v1/clients` | One client in `items`: `Alpha Check` |

- [ ] **11. A can't create a client.** In the same window, go back to `<staging>`, open the browser console (F12, then **Console**), paste this and press Enter. Chrome may ask you to type `allow pasting` first.

  ```js
  await fetch("/api/v1/clients", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Should Fail", code: "NOPE" }),
  }).then(async (r) => [r.status, (await r.json()).code]);
  ```

  It must answer `403` and `FORBIDDEN`. Step 15 looks for the record this leaves.

Close every private window.

## Part 3: a user of client B sees only B

- [ ] **12. Invite B's user** as the admin, from B's panel. Change the role to **Client viewer**, and use the email `check.b@example.com` and the name `Beta User`. Get the link from the log as in step 7.
- [ ] **13. Accept it** in a new private window. A viewer doesn't have to set up two factor. **Your clients** shows one row, `Beta Check`. Open `<staging>/api/v1/me` and copy **B's user id**.
- [ ] **14. A is refused.** Repeat the table in step 10 with **A's id**. The last address must list only `Beta Check`.

## Part 4: every step left a record

- [ ] **15. Read the audit log.** As the admin, open `<staging>/api/v1/audit?limit=100&from=<start time>`. It shows only what happened since step 2, newest first. Search the page (Ctrl+F or Cmd+F) for each action, **with its quotes**, and check the ids. If someone else is using staging at the same time, their rows show too: count only rows with your ids.

  Then look at the very end of the page. `"nextCursor":null` means you have every row. Any other value means there are more: add `&cursor=<that value>` (without the quotes) to the address and open it. Repeat with each new value, replacing the last one, until it says `null`. Add up the rows from all pages.

  | Search for | Rows | Which ids |
  | --- | --- | --- |
  | `"client.created"` | 2 | `targetId`: A's id, B's id |
  | `"invite.created"` | 2 | `clientId`: A's id, B's id |
  | `"invite.accepted"` | 2 | `targetId`: A's user id, B's user id |
  | `"user.scopes_changed"` | 2 | `targetId`: A's user id, B's user id |
  | `"user.two_factor_enabled"` | 1 | `targetId`: A's user id |
  | `"auth.sign_in"` | 2 | `targetId`: you (step 2), A's user id (step 8). One more for each extra sign in |
  | `"authz.denied"` | 1 | `actorUserId`: A's user id (step 11) |

- [ ] **16. No personal details in it.** Search every page from step 15 for `@`, `Alpha`, `Beta` and `CHK`. None may appear.

## Part 5: the sign in limit counts the real visitor

- [ ] **17. Do this last: it blocks sign in from your network for 15 minutes.** It has four parts.

  **Part 1.** Paste this in a terminal (Git Bash on Windows). Put your own staging address in the first line: it is at the top of the web service's page in Render (`pns-staging-free`, or `pns-staging-web` on the $20 setup) and ends in `onrender.com`. It tries 31 wrong sign ins, each pretending to come from another place.

  ```bash
  S=https://pns-staging-free.onrender.com
  for i in $(seq 31); do curl -4 -s -o /dev/null -w '%{http_code} ' -H "x-forwarded-for: 198.51.100.$i" -H "true-client-ip: 198.51.100.$i" -H "origin: $S" -H 'sec-fetch-site: same-origin' -H 'content-type: application/json' -d "{\"email\":\"nobody$i@example.com\",\"password\":\"a wrong password\"}" "$S/api/auth/sign-in/email"; done; echo
  ```

  **Pass:** a row of `401`, then `429` to the end. The last answer is `429` and no `401` comes after a `429`. (Your own sign ins in the last 15 minutes count too, so the first `429` may come a little early.) **Fail:** the last answer is `401`, or `401` and `429` are mixed. **Neither:** `000`, `502` or `503` means the site was asleep or the connection dropped. Open the site in the browser, wait 15 minutes and start step 17 again.

  **Part 2.** Straight after, paste this in the same terminal. It pretends to be Cloudflare.

  ```bash
  curl -4 -s -o /dev/null -w '%{http_code}\n' -H "cf-connecting-ip: 198.51.100.200" -H "origin: $S" -H 'sec-fetch-site: same-origin' -H 'content-type: application/json' -d '{"email":"nobody200@example.com","password":"a wrong password"}' "$S/api/auth/sign-in/email"
  ```

  **Pass:** `403` or `429`. **Fail:** `401`, which means a visitor can pick their own address. Tell the developers at once.

  **Part 3.** Straight away, sign in on your phone **with wifi off**, with your own account. Type the password with care. **Pass:** it works on the first try. **Fail:** "too many attempts". If you mistyped the password, write that in the notes, because a wrong password is counted on the account, not on the address.

  **Part 4.** In Render open the service that runs the API (`pns-staging-free`, or `pns-staging-api` on the $20 setup) > **Logs** and search for `client_address_fallback`. **Pass:** nothing found since this version went live.

  All four parts must pass (spec 0012).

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

Add one row per step, 1 to 17, plus 0a and 0b if you ran them. Leave out passwords, invite links and two factor codes.

When every step passes, tick feature 10, slice 4 in `docs/scope/foundation.md`, in the same PR as the result file. If any step fails, leave it open and start a `/debug` session with your notes.
