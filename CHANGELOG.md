# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), grouped by feature while we are before the first release.
Numbers in parentheses are the merged pull requests; "spec" points to `docs/specs/`.

## [Unreleased]: Phase 1 (OMS core)

Everything below is merged on `main` as of 29 Dec 2026 and runs on free staging after a redeploy. Phase 1 is not finished yet: see "Waiting" at the end.

### Clients and stores (spec 0015)

- Admins edit a client's name, US return address and the shipping only switch. (#125)
- A client can be activated, paused, resumed, archived and restored. Archiving, or turning on shipping only, is refused while the client has open orders or stock on hand. (#125, #127)
- Users of a paused client see a notice; users of an archived client lose access at once, and a restore gives it back. (#125)
- Store management has a search, a status filter and a setup list for a new client. (#125)
- In the client drawer, admins add, rename, pause, resume, archive and restore a client's stores. A store with open orders can't be archived, and one shop can be linked to one client only. (#132)

### Users and invites (spec 0024)

- Admins deactivate and reactivate people, and change a person's role and access in one save. Client admins do the same for users of their own clients. (#144)
- Nobody can change their own account this way, and the last active admin always stays, even when two requests arrive at once. (#144)
- An invite can't name an archived client. (#144)

### Product catalog (spec 0014)

- The Inventory page lists each client's products: SKU, name, up to 20 barcodes, weight, size, five handling flags, reorder level and safety stock, with search, a details drawer and one form to add and edit. (#119)
- Admins and supervisors edit; every other role only reads its own clients' products. The same SKU code works for two clients, a duplicate within one client is refused, and a barcode sits on one product at a time. (#119)

### Stock ledger (spec 0017)

- Every stock movement is recorded and never changed. The database keeps the on hand number equal to that record and never below zero. (#127)
- A Stock tab under Inventory, and an Opening stock page for the first count of each product (up to 200 products per save). Saving the same count twice never counts twice. (#127)
- Supervisors and admins correct stock up or down with a reason; operators can look. Each product shows its history (who, when, why) to warehouse staff; clients see only the number on hand. (#130)
- A nightly check compares the record with the balances and reports any difference without changing anything. (#130)

### Stock reservations and Awaiting stock (spec 0021)

- An order of a client whose stock we keep reserves all its units or none. Without enough stock it waits in Awaiting stock, and arriving stock, cancels, edits and corrections settle the waiting orders, oldest first. (#145)
- Regular sweeps and a nightly check repair anything that was missed. (#145)
- The Stock tab and drawer show Reserved and Available (and Held back when safety stock is set). The correction form warns when a correction would leave less than what orders have reserved. (#150)
- In the order drawer each line shows "Reserved" or what it needs and what is available. After a save, one message goes from "Checking stock." to the answer. (#150)

### Order lifecycle (spec 0013)

- Every order, from any source, is created through one import step: the same order sent five times at once makes one. An order that fails a check waits in New with its reasons; one that passes every check moves to Ready to ship. (#115)
- Each status change writes one history row that nobody can edit. Hold, release and cancel are recorded with who did it, and the same request sent twice counts once. (#115, #120, #121)
- Orders waiting for stock are asked again after a hold, a client pause or a fixed address, and a resumed client's waiting orders are rechecked, oldest first. (#120)

### Manual orders (spec 0016)

- A real Orders page with a New order form: client, products from the catalog, ship to address. A valid order shows under Ready to ship for its own client only. (#126)
- Saving the same order twice never makes a second one. If a save gets no clear answer, the form keeps what was typed and "Check again" finds out safely. (#126)
- "Save anyway" keeps an order with an incomplete address or a typed product that isn't in the catalog, after a warning. Such an order never reaches Ready to ship. (#129)
- An All orders tab shows each order's status and the reason it waits. (#129)
- Finance sees customer details masked, and client users see only their own orders. (#126, #134)

### Order drawer and notes (spec 0018)

- Open any order from the list, or by link, and see its items, full address, what it can't ship without, its notes and its history. (#131)
- Staff add notes and choose whether the client sees each one (off by default); the form always says who will see it. Notes are encrypted and can never be edited or deleted. (#128, #131)
- The latest note shows on the order's row. Clients see only notes meant for them, and the organization's name instead of a staff member's. (#131)
- Every hold and cancel writes its own note in the same step, and a cancel needs a written reason. (#128)

### Completing an order (spec 0019)

- An order saved incomplete can be finished in its drawer: fill in a missing address, or match a typed line to a product. Its checks run again, and it moves to Ready to ship by itself when nothing else fails. (#136, #143)
- Only orders in New or On hold can be completed, and an order on hold stays on hold. Admins, supervisors and client admins may do it. (#136)

### Orders queue (spec 0020)

- Four tabs: Ready to ship and On hold (oldest first, with counts), Shipped and All orders (newest first). (#143)
- Filters for store, time range, status and product, kept in the address bar, and a search by order number or customer name that never puts the words in the address bar or the logs. Finance searches by order number only. (#139, #143)
- Saved views: each person saves, opens, renames, updates and deletes up to 20 of their own. (#139, #146)
- A speed test over 200,000 orders keeps every call under 2 seconds. (#146)

### Holds and cancels (spec 0023)

- The server side: hold, release, cancel, a client's cancellation request, and its decline, plus hold and release in bulk. Every action takes a request key, so a repeat counts once. A decline puts the order back as it was and tells the client why in a note. (#151)
- In the order drawer: Hold, Release, Cancel order, Request cancellation, Confirm cancellation and Decline, each shown only to the roles and statuses that allow it. (#158)
- Hold and Release for up to 100 selected orders at once, with an answer such as "N released, M could not be released", one line per reason, and "Try the rest again". (#158)
- The On hold tab shows the reason, how long ago, who placed the hold, and "Overdue" after 24 hours. (#158)

### Shopify connect, products and matching (spec 0022, part 1)

- An admin connects a client's Shopify store from the client drawer with the store app's two keys, approves once in Shopify, sees any missing access, and can disconnect. Access is stored encrypted and renewed before it expires. (#152)
- The store's products are read page by page and matched to our SKUs by exact code; admins and supervisors match and unmatch by hand, and open orders follow. (#152)
- An order that ships outside our area (for example a US territory) stays in New with the reason "Outside our area" and reserves no stock; All orders can filter by it. (#152)
- No real Shopify shop has been connected yet: the first real connection on staging is a check for a person.

### CSV order import, server side (spec 0025, part 1)

- Upload a CSV of orders (up to 5 MB and 5,000 rows), see the guessed column mapping (the client's last choice is reused), change it, preview every row with the same checks manual orders get, and download a file of the rows in error and a template. (#156)
- Unclear files are refused with a plain reason (not a CSV, wrong separator, not UTF 8, no header, too many rows, too large, archived client). Stored rows are encrypted and removed after 30 days. (#156)
- There is no screen and no "start import" yet: those are in #162 (see Waiting).

### By SKU view (spec 0027)

- Ready to ship gets a List / By SKU switch. By SKU shows one card per client and product for orders that hold that one product only, with order and unit counts; orders that mix products are counted apart. (#161)
- A card opens exactly its orders in the list, with "Only this product" on the Product filter. (#161)

### Safety and behind the scenes

- When someone else signs in on the same browser, an old tab reloads and says so, and the server refuses what the old page still sends. (#134)
- Private values (addresses, notes) are taken out of a failed query's error before the log, Sentry or the job store keep it. (#130, #132, #138)
- The API checks both data keys when it starts and before any migration; a missing or wrong key stops the deploy and the old version keeps running. (#126)
- Phase 1 setup: owner decisions in ADR 0006, the builder and moderator agents, browser tests that run side by side, and the data keys in the Render files. (#113)
- Tests and CI: browser tests in four parts, document only PRs skip the long jobs, a smaller API test pool, Windows fixes for the scripts and stock path tests. (#137, #140, #148, #154)

### Waiting (built, not merged)

- #157: Shopify order backfill by day. Waits for Ayaz's check against the real test store.
- #162: CSV import, the job, the start route, the screens and the purge. Waits for Ayaz on the spec 0025 defaults.
- #164: address and item edits (spec 0028, migration 0019). Waits for Ayaz on wave 6 question Q1.
