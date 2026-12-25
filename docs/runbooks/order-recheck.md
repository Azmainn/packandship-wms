# A client's orders did not move after it became active

When a client is activated or resumed, the job `orders.recheck-client` checks its waiting orders again (spec 0013, AC-19). It tries 12 more times over at least 80 minutes. If it still fails, those orders stay in New with "Client not active", although the client is active. This page brings them back.

**You see it by**: a "job dead lettered" report (Sentry, or the API's log) with `queue` = `orders.recheck-client` and an `eventId`. Before that, every attempt logs one "order recheck failed" line per order, with `orderId` and `code`.

- [ ] **1. Find the client.** As the database owner: `select client_id from outbox where id = '<eventId>';`
- [ ] **2. Repair the orders the log names.** Look at `code`:

| `code` | What it means | Do this |
|---|---|---|
| `55P03` | Another session held the order locked for more than 3 seconds | Find that session in `pg_stat_activity` (`state` is `idle in transaction`, or a long query) and end it |
| `08...`, `57P...` or `ECONNREFUSED` | The database was away | Nothing, once it is back |
| anything else | A fault in the order or in the code | Send the line to the developers, and go on only when it is fixed |

- [ ] **3. Pause the client, then resume it** on the Stores page. Resuming starts a new job. Pausing moves no order. Orders that already moved stay where they are.
- [ ] **4. Check.** The log shows "client orders rechecked" with `failed` 0, and this returns 0:

```sql
select count(*) from orders
 where client_id = '<client_id>' and status in ('NEW', 'ON_HOLD')
   and 'client_inactive' = any(readiness_blockers);
```

Never change an order's status by hand in the database: the change would have no history, and the app would not know what stock the order holds.
