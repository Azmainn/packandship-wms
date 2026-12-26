# Second opinion on spec 0017 (independent Opus agent, 25 Dec 2026)

**Verdict on spec 0017: the core design is sound. I found nothing that must be fixed before building.** The three tables, the trigger, the lock order and the nightly check held up in the Postgres tests below. Later movement types fit by swapping check constraints and adding nullable columns, with no reshaping. Five things should be corrected in the spec text first. Each is small now and awkward later.

## Must fix before building
None.

## Should fix (in the spec, before the build starts)

**1. AC-4, AC-18, step 9: a refusal can leave stock behind if the caller catches it.**
- `postStock` refuses an archived or shipping only client after its inserts, and relies on every caller letting the transaction die.
- Sequence: an archive commits while a post waits. Step 9 throws `CLIENT_ARCHIVED`. A later worker or saga catches the error, records an exception and commits. The movement and balance stay, on an archived client.
- Tested in SQL: after the late read shows "archived", committing keeps the row.
- `importOrder` already guards against this with a savepoint, and its comment says why.
- Fix: run `postStock` inside `tx.transaction(...)` (a savepoint), and add a test that catches the refusal, commits, and finds no movement. I confirmed that a rollback to a savepoint also undoes the trigger's balance change.

**2. AC-7, steps 4, 5 and 9: the archived and shipping only refusals apply to every movement kind, which blocks a void or a return.**
- `OPEN_ORDER_STATUSES` leaves out `SHIPPED`. Rule 4 lets a label be voided after `SHIPPED` and before handoff, with stock returned.
- Sequence: the last unit is sold, so on hand is 0 and no order is open. The client is archived or switched to shipping only (AC-19 allows it), or the product is archived (the recorded archive rule allows it). The label is then voided. `postStock` refuses with `CLIENT_ARCHIVED`, `CLIENT_SHIPPING_ONLY` or `SKU_ARCHIVED`, so the void cannot complete.
- Fix: say these refusals are a rule per movement kind, on for `opening` and `adjustment`, and that each later kind declares its own. Add a follow up for features 31, 34 and 46 and for product archive: either allow reversals, or count labels that can still be voided as blocking the archive. No table change.

**3. AC-19 and the build plan: slice 3 leaves a window that nothing repairs.**
- Until slice 3 is live, a client with 40 units can be archived. Its products leave the Stock list, corrections answer `CLIENT_ARCHIVED`, and slice 3 checks only new transitions. The nightly check stays quiet because ledger and balance agree. The invariant "an archived client has no stock on hand" is then false.
- The split isn't needed. Slice 1's migration must already follow 0015's, and `phase-1/0015-clients-1` holds both that migration (0011) and the two client commands.
- Fix: move the `CLIENT_HAS_STOCK` refusal into slice 1. Otherwise, add a one-off query to slice 3's deploy that lists archived or shipping only clients with a balance above zero.

**4. AC-5, `scan_id`: browser keys and future machine keys share one permanent namespace.**
- The header is stored as sent (any 8 to 100 visible characters) under unique `(org_id, scan_id, line_no)`. Features 31 and 34 will use "a key made from the shipment".
- Sequence: a staff request uses the same text as a shipment's key. When that label is confirmed, `postStock` throws a key conflict and the confirm rolls back, after the provider has sold the label. An accident is unlikely, but any holder of `stock.work` could cause it, and the rows can't be renamed later.
- Fix: store the header with a prefix, for example `request:<key>`, and reserve other prefixes for machine keys. `manualSourceId` already does this with `manual:`. Also require a UUID, as specs 0016 and 0018 do for the same header.

**5. AC-22 with AC-8: the opening page can get stuck on the first 200 products.**
- It loads one page of 200 uncounted products, has no search or next page, and says the rest "follow after this post". But an empty field means skip, and zero is not accepted.
- Sequence: a client has 300 products, and the newest 200 have none on the shelf. They stay uncounted, fill the page every time, and the other 100 are never reachable there.
- Fix: add "Load more" or the existing `q` search to that page, still with at most 200 filled lines per post. Also state that a true zero can't be recorded and keeps showing "Not counted".

## Minor
- **Step 1, "no product twice":** make this a rule of the opening route, not of `postStock`. Picking one product from two bins, or a receipt split between sellable and quarantine, needs two lines. When it is relaxed, step 7 must add up the removals per product and location, and the insert order needs a tie break.
- **Step 8, error mapping:** a failed `on_hand` check has the same SQLSTATE (`23514`) as the other checks, and the key and opening indexes both give `23505`. Say the mapping goes by constraint name.
- **IDs in capitals:** the repo notes that a UUID may arrive in either case. Lower case `clientId` and `skuId` before the duplicate check and comparisons, or a valid request may get a `404`.
- **Restore:** a data-only restore of both tables runs the trigger on top of the restored balances, or fails on duplicates. The documented full restore is fine. Add one line to the stock runbook: never restore these tables data-only with the trigger on, and run `app.stock_ledger_differences()` after any restore.
- **AC-6 test:** openings can't repeat for the same products, so the 50 runs should use multi-line `adjustment` posts through `postStock`.
- **Test fixtures:** `createTestDatabase` migrates an empty database, so warehouses that tests insert later have no `GENERAL` location. AC-24 needs two warehouses. Add a shared helper.
- **AC-23, after a timeout:** closing the correction dialog and reopening it makes a new key, so a correction that did go through can be entered twice. Refetch on hand and history after an `ApiTimeout`.

## What I tested
On PostgreSQL 16, in throwaway databases that I dropped afterwards. I did not touch `packandship`. I used migrations 0000, 0001 and 0010 plus my own version of the spec's tables, trigger and check function, so this tests the design, not the builder's code.

| Test | Result |
| --- | --- |
| Bulk insert as `pns_app` | Balances created correctly |
| Another client's product | `23503` |
| Removal too large / no balance row | `23514` / `PS001` |
| App writes a balance, deletes a movement, or runs the check function | Permission denied |
| 6,651 posts with two sides (8 products each, random direction, 4 connections, products locked first) | No failures |
| Nightly check run 25 times as `pns_relay` during those posts | No false alarm |
| Same load without the product lock | 3 of 6 transactions failed; `pgbench` counts only deadlock and serialization errors there. The lock order is doing real work. |
| Client held `FOR UPDATE` during a post | The post waited, then read "archived" |
| Full dump and `pg_restore --no-owner` | Totals equal, no differences |
| Data-only restore | On hand doubled |

By reading, I found no lock cycle against order commands, order import, product edits or the 0015 client commands. The grants and row level security are complete as described. The migration only adds tables, so the running version is unaffected apart from brief locks while foreign keys are added.

## What I did not check
- The real `postStock`, API, worker or web code, since none exists yet. That includes the twenty-requests-at-once case and the 50 run races.
- The nightly check's speed on a large ledger, and behaviour on Render.
- Specs 0016 and 0018 beyond their request key rules, and the screens against `design.md`.
- Migrations 0002 to 0009 were not applied in my test databases, so the split `clients` policies were read, not run.
