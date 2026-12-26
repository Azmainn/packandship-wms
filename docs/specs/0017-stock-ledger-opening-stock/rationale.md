# 0017. Stock ledger core and opening stock: rationale

The build spec is [index.md](index.md). This file holds the why: the problem, the options, the reasoning, the decision log and the references. A build does not need it.

## Context

Phase 1 ends with orders that reach Ready to Ship. For a stock control client (the default, ADR 0006 item 4) an order is Ready only when stock is reserved for it, and feature 18 can reserve only what the system knows is on the shelf. Today the system knows nothing: there is no stock table, no location, and no way to say "we hold 40 of this". The ledger was planned for Phase 3 and was moved up for this reason (issue #8).

The forces at play:

- **The rule that cannot bend.** `CLAUDE.md` rule 1 and `ARCHITECTURE.md` section 7.1: stock is a ledger, a quantity is never overwritten, the movement and the balance change in one transaction under row locks taken in one order, on hand is never negative, and a repeated scan never posts twice. Section 7 already names the tables: `stock_movements`, `stock_balances` with a check, and `locations`.
- **Many writers to come.** Reservations (18), the issue at label purchase and its reversal (31, 34), receiving (38), transfers and the other kinds (39), counts (40) and returns (46) all move stock. Whatever this feature builds is the path each of them takes, written by different builders months apart.
- **Neighbours that are not built.** Locations and bin labels are feature 37 and bin naming is still an open owner decision. Receiving is feature 38, in Phase 3. So stock has to live somewhere before bins exist, and stock that arrives before Phase 3 has to get in somehow.
- **Locks already in force.** Spec 0013 locks the order row first and says stock rows come after. Spec 0014 edits a product under `FOR UPDATE` on its row. Spec 0015 changes a client under `FOR UPDATE` on its row, and a scope that lists clients cannot lock a client row at all (spec 0009).
- **Tenancy and roles.** Stock is client owned, behind row level security (spec 0003). `stock.read`, `stock.work` and `stock.approve` exist in the permission table with their roles (spec 0005). Warehouse staff act from a scope that lists their warehouse's clients, which the database cannot tell from a client user's scope.
- **Delivery rules.** Migrations are forward only, one open at a time, and any migration is a two key change (ADR 0006). Money and stock commands take a request key (`CLAUDE.md`, conventions), and the web's `ConfirmDialog` already makes one.
- **People.** A typed first count will sometimes be wrong. With no way to fix it, and no way to overwrite, a wrong number would stay until Phase 3 while reservations trust it.

Not deciding means feature 18 invents its own stock table, each later feature writes balances its own way, and the first disagreement between a balance and its history has no owner. This feature builds on spec 0014 (merged, PR 119) and, for its migration number and its last task of slice 1, on spec 0015's client slice.

## Options considered

### Option 1: an append only ledger that the database applies to the balances, behind one writer (chosen)

Every change is one row in `stock_movements`, inserted by one function, `postStock`. A database trigger applies that row to `stock_balances` in the same transaction. The app login can insert and read movements and only read balances. Every stock writer locks the product rows first, in ascending id.

**Pros**:
- The balance cannot disagree with the ledger through app code, at a fixed small cost per movement.
- "Never overwrite a quantity" is a grant, not a habit: the app has no statement that can write a balance.
- One lock that always exists (the product row) serves postings, reservations and product archive, and does not block order imports.

**Cons**:
- A write that the app code does not show. Someone reading `postStock` must know about the trigger.
- A trigger that runs as the table owner is a piece of the security model that needs its own review and tests.
- All stock work on one product is serial, also against an edit of that product.

### Option 2: the app writes both rows, and a commit guard checks them

`postStock` inserts the movement and updates the balance itself. A deferred constraint trigger refuses a commit in which a balance changed by another amount than this transaction's movements say, in the way spec 0013 guards an order's status with `PO001` and a transaction id column.

**Pros**:
- Follows a pattern the repo already has and reviewers know.
- Both writes are visible in the app code.

**Cons**:
- The app login must hold update on `on_hand`, so the rule rests on the guard being complete, in both directions (a movement with no balance change, and a balance change with no movement).
- Two code paths per movement kind to keep in step, and a guard that must learn each new kind.
- More to write and test than the trigger it replaces.

### Option 3: no balance table, on hand computed from the ledger

Only `stock_movements` exists. On hand is a sum over a product's movements, taken when it is needed.

**Pros**:
- Nothing can drift, because nothing is stored twice.
- One table less.

**Cons**:
- "Never below zero" has no row to hold a check or a lock, so every writer must sum under a lock of its own.
- Every list, every reservation and every label would sum a history that only grows.
- It departs from `ARCHITECTURE.md` section 7, which names `stock_balances` and its check.

### Option 4: a quantity on the product, edited by staff, with an audit row

The simplest thing: an `on_hand` column on `skus`, changed by an edit, with the audit log as the history.

**Pros**:
- A day of work, no new table, no trigger.

**Cons**:
- It is exactly what rule 1 forbids: a quantity overwritten in place.
- Two edits at once lose one. A retried request applies twice. The audit log is not a ledger and cannot be summed.
- Every later stock feature would have to replace it.

## Rationale

Option 4 is ruled out by rule 1, and Option 3 by the need for a locked row that holds "never below zero" and by the cost of summing on every read. The real choice is between Options 1 and 2, and it turns on the force "many writers to come". With seven later features posting stock, the property worth the most is that a balance cannot be changed any other way than by a ledger row, whoever writes the code. Option 1 gives that by construction and Option 2 gives it only as far as its guard reaches. Option 1 also costs the same for the first movement of a product as for the millionth.

The product row as the lock follows from the locks already in force: it always exists (a balance row may not, for a product with no stock yet), the app login may already lock it, `FOR NO KEY UPDATE` leaves order imports alone because they take only the foreign key's lock, and it is the row product archive must lock anyway. One lock for postings and reservations also closes the gap in which stock arrives while an order is being told there is none.

Putting the request key on the ledger rows, not in `idempotency_keys`, follows spec 0013, and has one more reason here: a ledger row lives for good, while an idempotency row expires and may then be deleted, after which a late repeat would post twice.

Shipping the simple correction, the nightly check and the client rule here, and not in Phase 3, follows from the force "people" and from the ledger having moved to Phase 1: the ledger takes real movements from wave 2 on, so its safety net should exist from the same day. What stays in Phase 3 is what needs bins and scanners: transfers, receiving, counts and the approval flow.

## Decision log

### Owner answers (Ayaz, 25 Dec 2026)

| Question | Answer |
| --- | --- |
| Q1. What can staff do to stock before receiving exists? | A: a first count once per product, plus a simple correction now. Stock that arrives before Phase 3 goes in as a correction with the reason "Stock received". |
| Q2. Which reasons can a correction carry? | A: the full list: Entry mistake, Count correction, Stock received, Damaged, Lost, Found, Returned to client, Other (needs a note). |
| Q3. Who may enter opening stock, and who may correct? | A: admin, supervisor and operator enter opening stock (`stock.work`); admin and supervisor correct (`stock.approve`), in one step. |
| Q4. How do staff enter stock for many products? | A: a table on screen, up to 200 products per post. |
| Q5. May a client with stock on the shelves be archived or switched to shipping only? | A: no, both are refused until on hand is zero. |
| The data model | Confirmed as drafted. |

Settled before the questions (not asked again): stock control is the default and shipping only is a switch per client; one warehouse at launch; no negative stock; product archive comes after this feature and spec 0014 hands its rule to this spec.

### Calls made by the architect (none overruled), each with its runner up

1. One sellable location per warehouse, "General stock" (code `GENERAL`), made by the migration and the seed, with no location in any request; letting staff type a bin code now.
2. `postStock` is the one writer and a trigger applies each movement to its balance; the app updating the balance itself under a commit guard like `PO001`.
3. The `idempotency-key` header stored as `scan_id` with a `line_no`, unique per org; the `idempotency_keys` table. (After the checks: the header is a UUID and is stored behind the prefix `request:`.)
4. Lock order: the order row, then the product rows by id with `FOR NO KEY UPDATE`, then the balance rows; locking balance rows directly.
5. A check `on_hand >= 0`, with `409 INSUFFICIENT_STOCK` from the writer first; relying on the check's error alone.
6. A query that lists every balance that differs from its ledger sum, run after every stock test and by a nightly job that ships here; the job in feature 39.
7. One `stock.changed { skuId }` event per product per post, with no route until feature 18; one event per post with a list.
8. A correction adds or removes N units of one product; typing the counted number.
9. Refused: an archived product, an archived client, a shipping only client; onboarding and paused clients accepted; whole units, 1 to 1,000,000; one client per post; all or nothing. Runner up: stock allowed for shipping only clients, shown and unused.
10. Inventory gets the tabs Products and Stock; Stock shows Product, SKU, Client, On hand to everyone with `stock.read`; the history only to holders of `stock.work`; no Reserved, Available or Bin yet. Runner up: clients see the history without staff names.
11. One audit row per command; the actor of a movement comes from the transaction; an audit row per line.
12. Movements carry a foreign key to the client and the writer reads the client again after its insert; accepting the small gap.
13. Product archive is its own follow up spec, with its rule recorded here; a second slice of this spec.
14. Kinds now are `opening` and `adjustment`; the `ref` column arrives with 38 and 39; adding every kind of section 7.1 now.
15. Screens follow `design.md` and the components in place, with a review step in `ConfirmDialog`; asking for a new design.
16. One migration; slices for the thread, the thickening and the client rule; one large PR. (After the checks: two slices, with the client rule as the last task of the first.)

### Added while writing (for the owner to confirm)

Small calls made while turning the answers into a spec. Each can be overruled as an update to the spec.

1. A reason that only makes sense one way is fixed to that way: "Stock received" and "Found" only add; "Damaged", "Lost" and "Returned to client" only remove. The database checks it too.
2. Opening stock is refused once the product has any movement at that location, not only another opening. So a product whose first units came in as "Stock received" is corrected from then on, never opened.
3. A correction is allowed on a product with no opening stock (this is how stock that arrives for a new product gets in).
4. Opening stock carries no note. Reasons and notes belong to corrections.
5. The Stock tab has its own address (`/inventory/stock`) and opening stock is a page (`/inventory/stock/opening`), not a dialog, because a table of up to 200 rows does not fit one.
6. The stock list has a filter for products that are not counted yet. (It first also allowed 200 rows per page; after the second opinion it keeps the usual 100, and the opening page loads more.)
7. Products of shipping only clients are left out of the Stock list. A product with no movement shows "Not counted", not 0.
8. The history is for holders of `stock.work`, so finance sees quantities only, like a client.
9. A repeat answers `200`, the first post `201`. (The key header was first any 8 to 100 visible characters; after the plan check it is a UUID, as in specs 0016 and 0018.)
10. A movement's time is the clock time read after the product locks are held, so a product's history is in the order things happened to it.
11. The nightly check runs at 08:37 UTC as `pns_relay` on its own connection, reports through the worker's error reporter and ends normally. `pns_relay` gains the right to run that one function.
12. `CLIENT_HAS_STOCK` carries the number of products with stock, is reported after open orders when both apply, and only guards the switch to shipping only, not the switch back.
13. The audit row of an opening post names the client; that of a correction names the product.
14. A warehouse with no default location is a broken setup and answers `500`, not a message to the user.
15. Limits: location code 1 to 40 characters, location name 1 to 120, note 1 to 500.

### Changed by the plan check and the second opinion (25 Dec 2026)

The wave 2 plan check (`docs/reviews/2026-12-25-wave-2-plan.md`, moderator) read specs 0016, 0017 and 0018 together. An independent second opinion (`docs/reviews/2026-12-25-spec-0017-second-opinion.md`) tested this design on PostgreSQL 16 and found nothing that must be fixed, five things that should be, and seven minor ones. All were applied; none was refused.

From the plan check:

1. **Must fix 2.** The key header is a UUID and a bad one is reported at `idempotency-key`, as in specs 0016 and 0018. The helper belongs to slice 1 of spec 0016; an inline copy is allowed until it is on `main`. `scanId` in `postStock` stays 1 to 200 characters.
2. **Must fix 6.** `apps/api/src/stock/` was not a two key path. Slice 1 adds it to `.github/CODEOWNERS`.
3. **Must fix 7.** AC-19 names `apps/web/lib/clients.ts` and its test, and the rule about spec 0015's slice 2 (now against slice 1, see point 7 below).
4. **Must fix 8.** The stock drawer shows the product's name once, as its title.
5. **Ruling 4.** A correction below what is reserved is never refused; feature 18's handler moves orders back, with no database check "reserved is at most on hand" and no "available" below zero.
6. **While building.** The browser test uses ACME and BOLT as they are and changes neither client's mode. The stale line about PR 119 is corrected.

From the second opinion:

7. **A refusal could leave stock behind** if a later caller caught it and committed. `postStock` now runs in a savepoint, as `importOrder` does, with a test.
8. **The archived and shipping only refusals blocked a void or a return.** They are now a rule per movement kind (`STOCK_KIND_RULES`), on for `opening` and `adjustment`. What a reversal does is left to features 31, 34 and 46 and to product archive.
9. **The separate slice 3 left a window** in which a client could be archived with stock, and nothing repaired it. The client rule is now the last task of slice 1. This holds with the plan's rules, because slice 1's PR needs 0015's client slice on `main` anyway; the cost is that 0015's slice 2 may not be open beside slice 1. The plan's three rows that name "0017 slice 3" change, which the moderator confirms. Runner up: keep slice 3 and add a one time query at its deploy.
10. **Browser keys and system keys shared one namespace for good.** A key from the header is stored as `request:` plus the UUID, a later kind of key gets its own prefix, and a database check holds the shape.
11. **The opening page could get stuck on the first 200 products.** It now has a search and "Load more", still with at most 200 products per post, and says that a zero cannot be recorded.
12. **Minor points.** "No product twice" is a rule of the opening route, and `postStock` adds up several lines of one product; database refusals are mapped by constraint name; ids are compared in small letters; the runbook warns against a data only restore; the deadlock test uses two line corrections; `ensureTestStockLocation` gives a test's warehouse its location; after an unanswered correction the drawer reads the numbers again.

Kept as it was: the one way reasons. The owner saw them and raised no objection.

### Conflicts found and their fixes

| Conflict | Fix |
| --- | --- |
| Issue #8, slice 1, lists "adjustments with a reason code and supervisor permission" and "a ledger against balance check"; `docs/scope/warehouse.md` row 39 owns both. | The owner chose to ship the simple correction now (Q1 A), and the check ships here (call 6). Row 39 keeps transfers, the other kinds and the approval flow; its text is flagged for `/sync`. |
| `docs/phases.md` lists "adjustment reason codes and approvers" as an open Phase 3 decision. | Asked now and answered (Q2 A, Q3 A). Flagged for `/sync`. |
| Spec 0002 says `idempotency_keys` is "used from feature 14 on". | The key lives on the ledger rows (call 3), as spec 0013 did on `order_events`. Spec 0002 gets a note at `/sync`. |
| Spec 0015 (approved, in build) archives a client and switches shipping only by open orders alone. | The owner decided both are refused while stock is on hand (Q5 A). Spec 0015 is not edited: the change is AC-19 and task 7 here, the last task of slice 1, built after spec 0015's client slice merges, and listed for the owner. |
| Product archive has no scope row. | Its rule is recorded in index.md; the row is for the owner or `/scope` to place. |
| `ARCHITECTURE.md` section 7 lists `ref` on `stock_movements` and more location columns. | Left to the features that fill them (37, 38, 39), as nullable columns, which spec 0002 allows. |
| `ARCHITECTURE.md` and the blueprint on this feature. | They agree: ledger plus balances, on hand zero or more, reason codes with supervisor permission, clients read only their own balances. |

## Evidence: what exists and what is missing

| Thing | State on 25 Dec 2026 (`origin/main` at `4fb2629`, which holds spec 0014; branch `phase-1/0015-clients-1`) |
| --- | --- |
| Stock tables, locations | None. `warehouses` exists with one default per org; the seed creates warehouse `MAIN`. |
| `skus` | Exists with the key `(id, client_id, org_id)`; since PR 119 also `safety_stock`, `reorder_level` and a column grant that includes `status` and `archived_at`. Its policy is `FOR ALL`, so a scope that lists clients can lock a product row. |
| Order side | `readOrderForStock` locks the order row and returns its lines; `order.imported`, `order.stock_needed` and `order.cancelled` have no route yet (spec 0013). |
| Request key | The web sends `idempotency-key` (`apps/web/lib/api.ts`), made by `ConfirmDialog`. No API route reads it yet; slice 1 of spec 0016 adds the shared helper `apps/api/src/common/idempotency-key.ts` (a UUID). `idempotency_keys` exists and nothing uses it. |
| Permissions | `stock.read` (all six roles), `stock.work` (admin, supervisor, operator), `stock.approve` (admin, supervisor) are in `packages/domain/src/policy/table.ts`. |
| Guards in the database | A deferred constraint trigger with its own SQLSTATE (`PO001`, migration 0009) and several `SECURITY DEFINER` functions in schema `app` already exist. `pns_relay` holds only the outbox. |
| Worker | Daily jobs are listed in `apps/worker/src/queues.ts`; the auth cleanup opens its own connection for the run, which the nightly check copies. |
| Client commands | On the 0015 branch, `edit` and `command` in `apps/api/src/clients/clients.service.ts` lock the client row `FOR UPDATE` and count open orders. |
| Inventory screen | Since PR 119, `/inventory` is the Products list with no tab row; `AppPage` has a `tabs` slot and `TabLinks` exists (`app/(app)/users/tabs.tsx` is the pattern). `requireNav(key, action)` guards a page by action. |
| Two key paths | `.github/CODEOWNERS` names `/apps/api/src/wms/` and `/packages/domain/src/stock/` under "Stock ledger", not `/apps/api/src/stock/`. |
| Browser test setup | `apps/web/e2e/global-setup.ts` runs the seed and inserts two clients, ACME and BOLT, with stock control and status `onboarding`; `users.ts` has an admin, an operator and a client admin. |

## References

**Project sources** (in this repo):
- `docs/scope/oms-core.md`, row 14; `docs/scope/warehouse.md`, rows 37 to 40; GitHub issue #8 (first slice)
- `CLAUDE.md` rule 1, rule 9, rule 10, rule 13 and the conventions on request keys; `ARCHITECTURE.md` sections 6, 7, 7.1 and 13; `docs/blueprint.md` slides 14 and 15; `docs/phases.md`
- ADR 0006 (Phase 1 answers: stock control by default, lanes, merge and migration rules)
- Spec 0002 (tenant columns, composite keys, `idempotency_keys`), spec 0003 (row level security, grants, the three logins), spec 0005 (permission table, `@Can`, `404` for out of scope), spec 0006 (audit, outbox, `handleEventOnce`), spec 0008 and `design.md` (shell, `DataTable`, `DetailDrawer`, `ConfirmDialog`), spec 0009 (locking reads of `clients`)
- Spec 0013 (one writer, the order lock first, the commit guard, the stock port and its events), spec 0014 (products, what it leaves for feature 14), spec 0015 (client commands and their lock)
- `AGENTS.md` (endpoint, list, audit, worker and web conventions)

**Practices & standards**:
- An append only ledger with a derived balance kept in the same transaction
- Invariants held by the database (checks, unique indexes, grants), not by an application check alone
- Idempotency keys for commands that move money or stock, stored with the effect they guard
- One fixed lock order across every writer, to rule out deadlocks
- Least privilege for database logins: the login that serves requests cannot write a balance or read across orgs
- A scheduled reconciliation of a derived value against its source
