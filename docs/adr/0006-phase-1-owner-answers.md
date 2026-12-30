# 0006: Phase 1 answers, agent roles and merge rule

- Status: accepted by Ayaz, 25 Dec 2026. Items 2 and 3 are on Azman's list (issue #19) and wait for his confirmation; we build on them until he says otherwise.

## Decisions

1. **Phase 1 starts now, built by Ayaz.** Step 17 of the staging isolation check is repeated before the first Phase 1 feature merges. Knowingly still open from Phase 0: the four unticked owner decisions under "Before Phase 0 exits" in `docs/phases.md`, the two key reviews in `docs/scope/foundation.md`, and the developers' self test in `docs/learn/`.
2. **Clients request a cancellation, they don't cancel.** A request from a client admin puts the order on hold until staff confirm or decline it. `client_admin` leaves the `orders.hold` permission, which settles the conflict between `ARCHITECTURE.md` section 8 and the table in spec 0005. The change ships with the feature that builds the request (20).
3. **Hold reasons:** address problem, customer request, cancellation requested, payment or fraud check, stock problem, client instruction, other. "Other" needs a note.
4. **Stock control is the default** for new clients. Shipping only is a switch per client and skips the reservation.
5. **The paid gate is for orders that come from a sales channel.** Manual and CSV orders always pass it; staff can still place a hold. Shopify is only the first channel: clients also sell on Walmart, Etsy, Amazon and others, which are connected later, so rules are written for any channel and Shopify's details stay in its own branch or adapter.
6. **Shopify is built on the dev store first**, with credentials stored per store. The spec of feature 23 settles the app type for real clients: Shopify's docs (read 25 Dec 2026) let a custom app cover several stores only inside one Plus organization.
7. **Agents.** Opus 5.6 builds, with up to 3 `builder` agents at once, each on one spec in its own git worktree. Fable 5.2 writes the specs, reviews, and moderates. The reviewer stays separate from the moderator, so its review is independent. Every spec is approved by Ayaz before its build starts.
8. **Merging.** An ordinary PR merges at Greptile 5/5, green CI and a clean Fable review. A two key PR also waits for Ayaz and Alif: stock, auth, tenancy, the worker, any migration, and every other path `.github/CODEOWNERS` names below its catch all line, plus the rules agents follow (`CLAUDE.md`, `AGENTS.md`, `.claude/`). Branch protection is off, so agents hold to this by instruction, as they do to "read only" and "never push" in the agent files.
   - **While Greptile can't review** (out of credits since 25 Dec 2026; decided by Ayaz that day): a clean review by an independent Opus agent, in a fresh context and separate from the Fable reviewer, counts in place of the Greptile 5/5, here and in `CLAUDE.md` step 6, on every PR. It ends when Greptile reviews again, through new credits or another account. The PR says when it was used. Who has to approve does not change.
   - **Alif reviews at the end of Phase 1** (Ayaz, 26 Dec 2026): until Phase 1 is documented, a two key PR waits for Ayaz's approval of that PR, and no longer for Alif's. Green CI and clean reviews are still needed. Each such PR goes on the list under "Owed" for Alif to check.
   - **Exception for test only PRs** (Alif's suggestion on PR 116, agreed by Ayaz, 25 Dec 2026): an agent may merge one without waiting for either of them, also on a two key path, when all of this holds:
     - Only test files change (`*.test.ts`, `*.test.tsx`, `*.spec.ts` under `apps/web/e2e/`). Shared test helpers that ship in a package, such as `packages/db/src/testing.ts`, don't count, and neither do CI, configuration or snapshots of the permission table.
     - No check on security, tenant isolation, roles, money or stock is removed, skipped or loosened. When in doubt, it is not test only.
     - The Fable review is clean, Greptile gives 5/5 and CI is green.
     - The PR body says it uses this exception, and the agent tells Ayaz after the merge.
9. **One migration open at a time.** Migrations share one numbered journal, so each merges before the next is generated.

## Build order

| Wave | Screens | Stock and data | Orders and channels |
| --- | --- | --- | --- |
| 1 | 11 Client and store management | 13 SKU catalog | 15 Order lifecycle and gates |
| 2 | 16 Manual order to Ready to ship | 14 Stock ledger, opening stock | 19 Order drawer and notes |
| 3 | 17 Orders queue | 18 Reservations, Awaiting stock | 23 Shopify connect, mapping, backfill |
| 4 | 20 Holds, cancels, exception queue | 24 Shopify webhooks and polling | 22 CSV import |
| 5 | 25 By SKU view | 24 Shopify edits and cancels, Sync orders button | 21 Address and item edits (merges first) |

Feature 24 is split over two waves. Until reservations land in wave 3, a stock controlled client's order waits in New and a shipping only client's order can reach Ready to ship, so wave 2 is shown with a shipping only client.

Feature 12 (user management) goes to the first free builder after wave 1.

Changed on 25 Dec 2026: "Complete an incomplete order" (scope row 21a, split from 21) comes first in wave 3, because a manual order may be saved incomplete. The rest of 21 stays in wave 5.

One import pipeline serves all three sources. It ends by emitting `order.imported`; the reservation step (18) consumes it, which removes the loop between issues #4 and #8.

## Owed

- Done with spec 0016 slice 1: the first feature that reads `DATA_ENCRYPTION_KEYS` and `DATA_INDEX_KEY` checks their shape when the app starts, so a wrong key stops the deploy and not a later save.
- Show Alif when Phase 1 is documented, the two key PRs that merged on Ayaz's approval alone: 125 (clients, spec 0015 part 1), 126 (manual orders, spec 0016 part 1), 127 (stock, spec 0017 part 1), 128 (order notes, spec 0018 part 1), 130 (stock, spec 0017 part 2), 131 (order drawer, spec 0018 parts 2 and 3) and 132 (stores of a client, spec 0015 part 2). Also 133 (agent rules after wave 2) and 134 (follow-ups of wave 2, with the check that a page belongs to who is signed in), and 135 (specs of wave 3 and the token saving rule in `CLAUDE.md`) and 136 (completing an order, spec 0019 part 1) and 137 (CI skips the long jobs for documents) and 138 (the worker cleans its errors, spec 0021 PR 0) and 139 (orders queue database, spec 0020 slice 2) and 140 (CI in parts and the rules for finishing Phase 1 faster) and 142 (specs 0022 to 0028) and 144 (user management, spec 0024) and 145 (stock reservations, spec 0021 slices 1 and 2) and 147 (handoff for another device, with changes to `CLAUDE.md` and the builder agent) and 148 (`scripts/heavy.py` on Windows) and 149 (wave 4 plan and spec fixes for 0022 and 0023) and 150 (stock numbers on screen, spec 0021 slice 3) and 151 (holds and cancels, server side, spec 0023 PR 1) and 152 (Shopify connect, products and matching, outside our area, spec 0022 PR 1, migration 0017) and 153 (step 1 status and Windows notes) and 154 (test fixes: a smaller API test pool) and 155 (wave 5 plan and spec fixes for 0022, 0023 and 0025) and 156 (CSV import on the server, spec 0025 PR 1, migration 0018) and 159 and 160 (step 2 status, the wave 6 plan and spec edits). 161 (By SKU view, spec 0027) and 163 (a store connect test waits for its toast) merged on green CI and touched no two key path, as did 166 (Phase 1 changelog and demo script), 167 (wave 7 plan and spec 0026 edits), 168 (toasts above a drawer's footer), 170 (a stable CSV upload gate test) and 171 (a By SKU test waits for the list). Two key, merged on Ayaz's approval of 30 Dec 2026: 164 (address and item edits, spec 0028, migration 0019, with new bodies for two stock functions) and 162 (CSV import job and screens, spec 0025 PR 2). 169 (saved views keep "only this product") touched no two key path. 158 (hold and cancel screens, spec 0023 PR 2) merged on green CI and touched no two key path. Add each later one here. Changes Alif wants are made afterwards.

## Answers for wave 2 (Ayaz, 25 and 26 Dec 2026)

- **Manual orders (0016):** may be saved with an incomplete address and with typed products that aren't in the catalog. Admins, supervisors and client admins create them.
- **Stock (0017):** one opening count per product, then corrections with a reason: entry mistake, count correction, stock received, damaged, lost, found, returned to client, other (needs a note). Operators, supervisors and admins count; supervisors and admins correct. A client with stock on hand can't be archived or switched to shipping only.
- **Order notes (0018):** clients see status changes with the real hold reason, that a cancellation request arrived, and why an order went back to New; staff read as the organization's name; "Show to client" starts off; finance reads notes in full; client admins may add notes.
- **A cancel needs a written reason.**

## Answers for wave 3 (Ayaz, 27 Dec 2026)

- **Completing an incomplete order (21a):** the people who may create orders may complete them: admins, supervisors and client admins. The address of any incomplete order can be fixed, whatever its source; products are matched by hand only on orders entered by hand or from a file. The new address must be complete to be saved. Matching a typed line changes the product only, not the quantity.
- **Orders page (17):** four tabs: Ready to ship, On hold, Shipped (empty until labels exist) and All orders. Ready to ship and On hold show the oldest first, All orders the newest first. Week, month and quarter mean the calendar week (from Monday), month and quarter so far. The day starts by the warehouse's clock. Search finds the order number, words of the customer's name and company, and the full email, phone, ZIP or city; finance searches by order number only. Saved views belong to the person who made them. Checkboxes come with the first bulk action.
- **Reservations (18):** ship what can ship. An order takes stock only when all its items are there; an order that can't be filled is skipped, holds nothing and keeps waiting. Orders never take safety stock. When a correction leaves less than was promised, the newest order gives its stock back first, also one on hold. The `reservations` table is confirmed: one row per order line with its product and quantity, released and never deleted.
- **Small changes:** "Show more" on short lists that are cut off, Previous and Next on the big tables; "Shown in part" where finance sees a masked address; an old tab reloads when someone else signs in.
- **How agents work (all of Phase 1 from here):** save tokens. Fable 5.2 advises: hard decisions, spec checks, and one review of a risky PR (stock, money, sign in, tenant isolation, worker, migrations). Opus and Sonnet do the building. Small screen, text and docs PRs get no separate review; CI still runs on all. No agent waits on standby. This replaces the two reviews per PR and "never Sonnet" for building.
- **Tests where they matter:** a PR with documents only skips the long CI jobs and keeps the secret scan and the format check. Everything with code still runs all of them.

## Finishing Phase 1 faster (Ayaz, 27 Dec 2026)

For Phase 1 only:

1. **Fewer, bigger PRs.** One or two per feature, with the spec inside the first one. Slices already planned are combined too.
2. **Short specs:** two or three pages with the decisions, the data model and the acceptance criteria.
3. **Questions at once.** The owner questions of all features not started (12, 20, 21, 22, 23, 24 and 25) are asked in one sitting, Shopify (23 and 24) first.
4. **Standing approval for two key PRs.** An agent may merge one without asking Ayaz when all of this holds: its review found no blocker or major, CI is green on the head commit, and nothing differs from the approved spec. Any difference from the spec: ask first. The agent tells Ayaz after each merge and adds the PR to the list under "Owed" for Alif.
5. **Faster CI.** The browser tests, about 10 of the 14 minutes, run in four parts at once. No test is dropped.

Added on 28 Dec 2026 (Ayaz):

6. **GitHub runs the full tests.** A builder pushes its own unfinished branch and the main session opens a draft PR for it. The machine at hand runs only the tests a builder wrote or changed. Before each push the diff is checked for secrets and real people's data, because the repo is public.
7. **Up to three builders at once**, on files that don't overlap, with one open migration.
8. **A test that fails when it shouldn't is told to Ayaz at once**, with its name, the cause and the plan, not at the end of the task. No test is weakened, skipped or deleted to get green.

What does not change: the tests, and the one review of a risky PR.

## Answers for the last seven features (Ayaz, 27 Dec 2026)

Asked in one sitting, as "Finishing Phase 1 faster" item 3 says. Specs 0022 to 0028 are written on them.

- **Shopify, real clients (23):** a private app per client store, made by us, with its keys stored per store. This settles item 6. Phase 1 connects only the test store.
- **Which store orders (23):** every order that is not fulfilled and has something to ship. An earlier answer, "only items for our location", was taken back the same day: Shopify must approve each app before it may read an item's location.
- **Our area (all sources):** the warehouse has a country. An order for another country is kept and shown under All orders with the mark "Outside our area" and a filter for only those; the client sees the mark too. It can't become Ready to ship, reserve stock or get a label. US territories count as the United States. Going global is a direction, not Phase 1 scope: no international shipping, customs, currencies or routing over several warehouses.
- **First import (23):** open orders of the last 60 days, from a day the admin picks.
- **Paid (23):** paid or partly refunded. Authorized, pending and partly paid wait in New as "Not paid".
- **Cancelled in the store (24):** the order goes On hold as "Cancellation requested" and staff confirm.
- **Changes to a store order (21, 24):** items change only in the store and arrive by sync; the address may be fixed here, and a later address from the store wins, with a note. Manual and CSV orders are fully editable here.
- **Hold, release, cancel (20):** operators, supervisors and admins hold; only supervisors and admins release, cancel and answer a client's request.
- **Exception queue (20):** the On hold tab, with "Overdue" after 24 hours. Problems that are not an order show under "Needs attention" on Overview.
- **CSV (22):** a row that can be read is imported and waits in New with its reason; only rows that can't be read go to the error file.
- **Users (12):** admins manage everyone; client admins deactivate and reactivate the users of their own clients.
- **Smaller choices and tables:** confirmed as shown. Each spec lists the calls of the spec writer that were not shown word for word, so they can still be overruled.

Migrations, one open at a time: 0015 (spec 0024, one missing right), 0016 (spec 0021), 0017 (spec 0022), 0018 (spec 0025), 0019 (spec 0026), 0020 (spec 0028); swapped on 29 Dec 2026, see Overnight rules: 0019 is spec 0028 and 0020 is spec 0026. Specs 0023 and 0027 have none.

### What Ayaz sets up for Shopify

1. In the Dev Dashboard of the Shopify account that owns the test store: one app, with the access `read_orders` and `read_products` and nothing else.
2. In that app, under Settings, Access requests, Protected customer data: the form's steps 1 to 6, with name, address, phone and email. A test store needs no review.
3. The app's redirect address: the staging address followed by `/api/v1/channels/shopify/callback`. Webhook addresses are set by our code.
4. In the test store: a few products whose SKU text equals product codes of the test client, one product with another SKU text, and orders of each kind: paid, not paid, with a note, partly fulfilled, on hold, one for Puerto Rico and one for another country.
5. Staging must be awake when the webhook check is run; it sleeps after 15 minutes.
6. Before the first real client store, not in Phase 1: one custom distribution app per store, its install link, and our servers on Shopify's IP allowlist.

## Answers for wave 4 (Ayaz, 28 Dec 2026)

- **Declined cancellation request (0023, AC-7):** the client's note is type "Customer issue", shown to the client, with the body "Cancellation declined: (reason)". No new note type. Plan: `docs/reviews/2026-12-28-wave-4-plan.md`, which also holds the spec text fixes C1 to C3 and C5 to C7 that Ayaz approved.
- **Q2, release while a cancellation is pending (0023, AC-3):** the server refuses it, for one order and in bulk, with `ORDER_CANCELLATION_PENDING`. Staff confirm or decline the request, so the client always gets an answer and an earlier hold is never lost.
- **Q3, a hold that comes back after a decline (0023, AC-7):** it keeps its first time and the person who placed it, so "Overdue" does not start again.
- **Q4, a repeated request (0023, AC-11):** the same key answers the order as it is now, as spec 0013 AC-11 says, not the first answer.
- **Q5, a manual unmatch (0022, AC-12):** a manual unmatch sticks across refreshes. Only a match by hand turns matching by code on again for that variant.

## Answers for wave 5 (Ayaz, 28 Dec 2026)

- **Q1, the text of the new refusals (0023, PR 2):** as recommended. One order: "The client asked to cancel this order. Confirm or decline the request first.", and an order with an open request shows only "Confirm cancellation" and "Decline". Bulk: "47 released, 3 could not be released", then one line per reason, with the button "Try the rest again" for the orders not tried. Rows with an open request may be selected; the server's answer is shown. Every line is in spec 0023.
- **Q2, a long store note (0022, AC-17):** it is cut to 2,000 characters, ending with "…"; the order arrives.
- **Q3, the real test store (0022, PR 2):** wait for the real app. PR 2 is built and tested against the fake, and merges only after the check against the real test store passes. That check needs the Dev Dashboard app and a redeployed staging, both owed by Ayaz.
- **Q4, the purge finder (0025, migration 0018):** yes to one new SECURITY DEFINER function, `app.imports_to_purge`, built like `app.store_tokens_to_renew`: ids only, `pns_relay` only, pinned `search_path`, limit capped at 1,000, with its catalog test.
- **Q5, the spec edits:** yes to the moderator's edits C1 to C11 and S1 to S10 of specs 0022, 0023 and 0025, as one batch. Plan: `docs/reviews/2026-12-28-wave-5-plan.md`.
- **Q6, what the CSV import refuses (0025, PR 1; Ayaz, 29 Dec 2026):** all six rules stand. (1) One unreadable row makes every row of its order an error (`ORDER_HAS_ERRORS`), so no order ships short. (2) A row with more cells than the header is an error (`TOO_MANY_CELLS`). (3) A placed date that can't be read is an error; `YYYY-MM-DD` and `MM/DD/YYYY` are read, and a date alone is noon UTC. (4) "No header" also covers a first row that looks like data, too many columns (100 since the review), and a column name over 200 characters. (5) A two letter country must be a real code. (6) An error wins over "already imported".
- **Q7, the same file again (0025, PR 1; Ayaz, 29 Dec 2026):** the same file for the same client answers the import that is there, until that one is purged.
- **Q8, plain text in an import (0025, migration 0018; Ayaz, 29 Dec 2026):** the purge after 30 days also empties the column names, the file name and the order references.

## Overnight rules (Ayaz, 29 Dec 2026)

- **The swap:** step 3 builds 0028 (with migration 0019), 0025 PR 2 and 0027. 0026 PR 1 comes after the real store check of 0022 PR 2, with migration 0020; 0026 PR 2 after it.
- **Questions while Ayaz is away:** take the moderator's recommendation and mark it "(agent default, Ayaz to confirm)" in the spec and here. A question about money, stock rules, sign in, permissions, tenant isolation or a new SECURITY DEFINER function pauses that one build until Ayaz answers. A PR that relies on a default is built but not merged.
- **Merges:** 0027 merges on green CI. 0025 PR 2 and 0028, migration included, merge on the standing rule (item 4 of "Finishing Phase 1 faster"). A PR with a difference from the spec or a default waits for Ayaz, green and ready.
- **Wave 6 defaults (agent default, Ayaz to confirm):** spec 0025 edits H1 (what a repeat start answers), H2 (`outcomes` counts), H4 (the job runs as the system, one batch at a time under the import's lock), H5 (the last attempt marks the import `failed`) and H6 (the screens' place and the "Import CSV" button). Waiting for Ayaz: Q1, whether migration 0019 may give `app.stock_reservation_differences` and `app.reservation_guard` new bodies that skip removed lines. Plan: `docs/reviews/2026-12-29-wave-6-plan.md`.
- **Wave 6 choices filled in by builders (agent default, Ayaz to confirm):** 0027 (#161, merged): By SKU drops `sku` and `only` from the address; opening a card clears the search words; another product drops "only this product"; past 500 cards a line says so; the Views button stays. 0028 (#164): AC-8 as now written; the stock warning only for clients whose stock we keep. 0025 PR 2 (#162): a purge of a running import ends it.
- **Wave 7, planned ahead (29 Dec 2026):** spec 0026 now has edits S1 to S21 (`docs/reviews/2026-12-29-wave-7-plan.md`). AC-8 moves into PR 1, so PR 1 is the whole server side and PR 2 the screens (moderator's answer to wave 6 Q4; Ayaz to confirm). Gap-filling edits are marked "(agent default, Ayaz to confirm)". Waiting for Ayaz: Q1, three SECURITY DEFINER functions for PR 1 (`app.webhook_store`, a finder of stores to poll, a finder of inbox rows to purge); Q3, a cancel from the store is asked once per order; Q4, an order we never imported that changes in the store is imported if it has something to ship; Q5, keep `exceptions.read` for the resolve route.

## Answers of 30 Dec 2026 (Ayaz)

- **Wave 6 Q1 (spec 0028, migration 0019):** yes to both new function bodies, `app.stock_reservation_differences` and `app.reservation_guard`, each adding only `removed_at IS NULL`. Yes to the extra nightly check that reports an active reservation left on a removed line (#164's last commit).
- **Wave 6 defaults:** confirmed: spec 0025 H1, H2, H4, H5 and H6, and the builders' choices recorded under "Wave 6 choices filled in by builders" (0027, 0028 AC-8, the purge of a running import). Every "(agent default, Ayaz to confirm)" of wave 6 now stands as decided.
- **Wave 6 Q3:** a view saved from a By SKU card keeps "only this product" (#169); specs 0020 AC-18 and 0027 AC-4 changed to match.
- **Wave 7 Q1 (spec 0026, migration 0020):** yes to three SECURITY DEFINER functions: `app.webhook_store(shop_domain)` for `pns_app` (one store by exact domain, `STABLE`, at most one row), and a finder of stores to poll and a finder of inbox rows to purge, both like `app.store_tokens_to_renew` (ids only, `pns_relay` only, limit capped at 1,000), each with `REVOKE ALL FROM PUBLIC`, a pinned `search_path` and a catalog test.
- **Wave 7 Q2 to Q5:** accepted as recommended. PR 1 is the whole server side, AC-8 included, and PR 2 the screens. A cancel from the store is asked once per order. An order never imported that changes in the store is imported if it is not fulfilled and has something to ship. The resolve route stays under `exceptions.read`.
- **Wave 7 defaults:** spec 0026 S2 to S20 accepted as written. PR 1 still has its Fable review and, being two key with a migration, merges on the standing rule only.
- **Merges:** #164, #162 and #169 merge now, in that order, each on a fresh green CI.
