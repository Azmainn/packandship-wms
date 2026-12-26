# A stock balance does not match its history

Every day at 08:37 UTC the job `stock.check-ledger` compares each product's on hand number with the sum of its movements (spec 0017, AC-17). The database keeps the two equal by itself, so a difference means that someone or something changed the tables by hand.

**You see it by**: a "stock ledger differs from balances" report (Sentry, or the API's log) with `rows` (how many balances) and `orgs`. Right after it the log has up to 20 lines "stock ledger difference" with `orgId`, `skuId` and `locationId`. A good day logs "stock ledger checked".

**Never edit a balance to make them agree.** You don't know yet which of the two is wrong.

- [ ] **1. See all of them.** As the database owner:

```sql
select * from app.stock_ledger_differences();
```

`on_hand` is the balance and `ledger` is what the movements add up to.

- [ ] **2. Read the product's movements**, and when the balance last changed:

```sql
select created_at, type, reason_code, qty, from_location_id, to_location_id, scan_id, actor_user_id
  from stock_movements where sku_id = '<skuId>' order by created_at, line_no;
select on_hand, updated_at from stock_balances where sku_id = '<skuId>';
```

- [ ] **3. Find what changed them.** Compare `updated_at` with the last movement's `created_at`. A balance that changed later was changed outside the ledger: look for a hand run statement, a migration or a restore at that time.
- [ ] **4. Count the shelf**, so you know the true number.
- [ ] **5. Put it right.** Write down what happened first.

| What is wrong | Do this |
|---|---|
| The balance, and the movements tell the true story | A reviewed migration that sets the balance to the sum of its movements |
| The movements miss something that did happen | First the migration above, then a correction with a reason on the Stock tab |

- [ ] **6. Check.** The query of step 1 returns no row.

## After a restore

- The documented full restore is safe: it loads the data before the triggers.
- **Never restore only the data of `stock_movements` or `stock_balances` with the trigger on.** The trigger adds every restored movement on top of the restored balances, and on hand doubles.
- Run the query of step 1 after every restore.

## The job itself failed

A "job dead lettered" report with `queue` = `stock.check-ledger` means the check could not run, usually because the database was away or something held the tables. A check gives up after 5 minutes: the job's error then says "canceling statement due to statement timeout", so look for a long transaction in `pg_stat_activity`. It tells nothing about the stock. Run the query of step 1 by hand; the next run is a day later.
