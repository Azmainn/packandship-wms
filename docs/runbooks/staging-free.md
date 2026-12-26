# Free staging runbook (spec 0007 amendment)

Staging runs free on Render while we are still developing. This page is written for someone who is not a developer.

**Made up data only, always.** No real customer, order or address. The same is true of the $20 setup later. Real orders need production ([deploy runbook](deploy.md), section 7).

## 1. Create it (once, about 20 minutes, most of it waiting)

- [ ] **1. Sign in** to [Render](https://dashboard.render.com) with GitHub, in a free (Hobby) workspace. **Don't add a card.** Without a card nothing can be billed. If a card is already there, set the build spend limit to $0 in the workspace's billing settings.
- [ ] **2. New > Blueprint.** Pick `Azmainn/packandship-wms`, branch `main`.
- [ ] **3. Blueprint Path: type `render.free.yaml`.** Don't skip this. The path Render fills in by itself creates the paid setup.
- [ ] **4. Check the list Render shows:** one database `pns-staging-free-db` and one web service `pns-staging-free`, both **Free**. If you see more than these two, or a price, stop and go back to step 3.
- [ ] **5. Type the values it asks for:** `FIRST_ADMIN_EMAIL` (your email), `FIRST_ADMIN_NAME` (your name) and `DATA_ENCRYPTION_KEYS` (`k1:` followed by the output of `openssl rand -base64 32`; keep a copy of it and of the generated `DATA_INDEX_KEY` in the password manager). A staging made before 25 Dec 2026 needs `DATA_ENCRYPTION_KEYS` and `DATA_INDEX_KEY` (the plain output of the same command, run again) added by hand under **Environment**. Leave `SENTRY_DSN` empty. Click **Apply**.
- [ ] **6. Wait** until `pns-staging-free` says **Live** (10 to 15 minutes the first time). If the service failed because the database wasn't ready yet, click **Manual Deploy > Deploy latest commit**.
- [ ] **7. Set a reminder for 25 days from today** in your calendar: "Free staging database expires in 5 days". Tell the team the creation date, so it goes into `docs/handoff.md`.

## 2. Become the first admin

- [ ] **1.** Open the service `pns-staging-free` > **Logs** and search for `/invite#`. The line that comes up is your link.
- [ ] **2.** Open the link. Choose a password of at least 12 characters, then set up two factor with an authenticator app. Keep the backup codes: nobody can reset the only admin on the free plan.
- [ ] **3.** You are in. Now walk the [isolation check](isolation-check.md) (about 15 minutes).

**No link in the log?** Search for `first-admin` and look at that line:

| It says | Do this |
|---|---|
| `skipped` | One of the two values is missing or mistyped. Fix it under **Environment** and save. |
| `nothing to do` | A link was already made (scroll up, or widen the time range), or an admin already exists. |
| `failed` | Send that line to the developers. |

**Typed the wrong email, or lost the link?** Change `FIRST_ADMIN_EMAIL` under **Environment** and choose the save button that also **deploys** (if there is only a plain save, click **Manual Deploy > Deploy latest commit** after it). Once the service is live again the log has a new link, and the old one no longer works. To keep the same email, wait 7 days for the old link to expire, then click **Manual Deploy**.

**Locked out later** (lost phone and backup codes)? Start again with an empty database: section 5, choice A.

Later invites, made inside the app, are also in the log: search `mail:log`.

## 3. Update it to the newest version

**Both data keys must be right before this deploys** (from spec 0016 slice 1 on). `DATA_ENCRYPTION_KEYS` is `k1:` followed by 44 characters that end in `=`; `DATA_INDEX_KEY` is 44 characters that end in `=`; the two differ. With a missing or wrong key the new version does not start, the old one keeps running, and the log names the variable. Once an order is saved, never change either value: stored addresses could not be read again.

- [ ] **1.** On GitHub, the newest commit on `main` has a green tick.
- [ ] **2.** Render > `pns-staging-free` > **Manual Deploy > Deploy latest commit**.
- [ ] **3.** The address is at the top of the service's page and ends in `onrender.com`. Done when `<address>/healthz` and `<address>/api/health` show the same, new `commit`.

If a new version can't start, Render keeps the old one running.

## 4. What is normal

- **It sleeps** after 15 minutes without visitors. The next visit takes about a minute; Render shows its own loading page. A page you left open may show an error: reload it.
- **Background jobs** pause while it sleeps and carry on when it wakes.
- **Logs** are kept for 7 days.
- **It is slower** than the real thing. Don't judge speed on it.
- **Don't add another free service** to this workspace: the free hours cover exactly one.

**Sentry says `order.address_keys` or `order.note_keys`, or a page of orders fails with "check the data keys":** the server has another `DATA_ENCRYPTION_KEYS` than the one these orders were written with. Compare both data keys on the server with the ones you kept, and put back the kept value if one differs. Never make a new key: what was written with the old one could then never be read, and new orders would be written with the wrong one. Until it is fixed, enter no orders or notes. `order.address_unreadable` and `order.note_unreadable` are one damaged record, not the keys.

## 5. Day 25: the database is about to expire

Render deletes a free database 30 days after it was made (then 14 days of grace). Choose one:

**A. Start again, free.** All test data is lost.

- [ ] **1.** Delete the database `pns-staging-free-db` (its page > **Settings** > **Delete**).
- [ ] **2.** Blueprints > this Blueprint > **Manual Sync**. Render makes a new empty database.
- [ ] **3.** `pns-staging-free` > **Manual Deploy > Deploy latest commit**.
- [ ] **4.** A new first admin link is in the log. Set the 25 day reminder again.

Nobody could try these four steps outside Render. The first person to do them should correct this page where Render behaves differently.

**B. Keep the data, about $6 a month.** Ask a developer to change the database's `plan` in `render.free.yaml` to the one in `render.yaml` (and the matching rule in `scripts/check-render-yaml.mjs`). This needs a card.

**C. Move to the $20 setup** (next section), if two weeks of beta are done.

## 6. Move to the $20 setup

Do it after two weeks of beta testing. Do it sooner if a check needs webhooks or timed jobs, or if testers can't live with the wake up time.

- [ ] **1.** Add a card and set a build spend limit.
- [ ] **2.** Follow the [deploy runbook](deploy.md), sections 1 and 2. This time leave the Blueprint Path as `render.yaml`.
- [ ] **3.** Walk the [isolation check](isolation-check.md) again. Staging starts empty at a new address, so invite the testers again.
- [ ] **4.** Delete the free Blueprint, the service `pns-staging-free` and the database `pns-staging-free-db`.
- [ ] **5.** Ask a developer for the clean up change (spec 0007 amendment, "Removed at the switch").
