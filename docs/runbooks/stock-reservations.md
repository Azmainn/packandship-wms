# Reservations do not match the orders

Units set aside for an order are rows in `reservations` (spec 0021). Every day at 08:37 UTC the job `stock.check-ledger` compares them with the orders, right after it checks the ledger ([stock-ledger-check.md](stock-ledger-check.md)).

Half an hour earlier, at 08:07, the job `stock.sweep-nightly` settles every order that disagrees with its rows and every order in Awaiting stock. So **a row that is still reported was not healed by itself and needs a person.**

**You see it by**: a "stock reservations differ from orders" report (Sentry, or the API's log) with three counts and `orgs`. Right after it the log has up to 20 lines "stock reservation difference" with ids. A good day logs "stock reservations checked".

**Never edit or delete a reservation by hand, and never settle an order by hand.** The jobs do it, under the right locks, and the database refuses a row that promises too much.

| Kind (count in the report) | What it means | What to do |
|---|---|---|
| `order_without_stock` (`orderWithoutStock`) | An open order says its stock is set aside, but its rows do not match its lines | Look why the sweep failed on it (step 2). The next sweep repairs it |
| `stock_without_order` (`stockWithoutOrder`) | A cancelled order, or one that must be looked at again, still holds units | The same |
| `reserved_above_shelf` (`reservedAboveShelf`) | A product holds more units than its shelf has. A correction took them, and the job that gives them back failed or found nobody to take them from | Count the shelf. A correction of the product on the Stock tab, also of one unit, starts its job again |

- [ ] **1. See all of them.** As the database owner:

```sql
select * from app.stock_reservation_differences();
```

- [ ] **2. Find why it was not healed.** Search the log for the order's id: "order stock could not be settled" says which error (`code` is the SQLSTATE; `55P03` means that something held the order or the product for more than 3 seconds, so look for a long transaction in `pg_stat_activity`). A connection timeout beside it has the same cause: the jobs share two connections, and one waits 5 seconds for its turn. Every job is safe to repeat, so both cost only a retry. "stock reserved above the shelf" names a product with nobody left to take units from.
- [ ] **3. After the cause is gone, wait for the next sweep**, or start the product's job with a correction on the Stock tab. The query of step 1 then returns no row.

## An order waits and nobody knows why

- **New, "Waiting for stock check"**: nothing answered yet. `stock.sweep-pending` runs every 5 minutes and answers every such order that has not changed for 2 minutes, oldest first, 2,000 per run. This also covers a deploy, when the old version marks events sent without a job, and the first deploy of this feature.
- **Awaiting stock while units are on the shelf**: they are its safety stock, or fewer than the order needs. An order gets all its items or none. A supervisor may lower the product's safety stock, which starts its job.

## The jobs themselves failed

A "job dead lettered" report names its `queue`:

- `stock.settle-order` or `stock.settle-sku`: 12 tries over at least 80 minutes failed. The sweeps repeat the work, so nothing is lost; find the cause in the log as in step 2.
- `stock.sweep-pending` or `stock.sweep-nightly`: the sweep could not read its orders, usually because the database was away. The next run does it. With tens of thousands of orders in Awaiting stock the nightly sweep may also run out of its 15 minutes, and then never reaches the newest: tell the developers.
- `stock.check-ledger`: see [stock-ledger-check.md](stock-ledger-check.md).

"job dead lettered" for several orders at once can come from one bad order: a batch of up to 20 is tried again together. The ones that had succeeded change nothing when they run again.
