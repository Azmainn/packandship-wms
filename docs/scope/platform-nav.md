# Navigation for 3PLs with several warehouses

The screens that let one 3PL organization run several warehouses and many clients ([ADR 0007](../adr/0007-platform-3pl-client-levels.md)). Asked for by Ayaz on 31 Dec 2026.

**Already in the data model:** `warehouses`, `clients.warehouse_id`, and `user_scopes` by warehouse.

**When they are built:**
- Rows 66 and 68 are screens only. Their Warehouse management page is read only until 67 lands. They can come at the end of Phase 1 or early in Phase 2.
- Row 67 lands in Phase 2, because rates need the warehouse's ship-from address. It is two key: it writes tenancy data.
- Row 69 comes with Dispatch (43) in Phase 3.

Back to [index](index.md).

### 66. Client switcher grouped by warehouse · planned · needs a decision · Alif
The switcher at the top left ("All clients · Pack and Ship") shows "All clients" first, then one heading per warehouse of the 3PL. Each heading opens to list that warehouse's clients.
- Choosing a client limits the app to that client. Choosing a warehouse heading limits it to that warehouse.
- Clicking a warehouse opens its own page, `/warehouses/<code>`, in a new browser tab. The page shows the warehouse's address and timezone, its counts, and every client of that warehouse.

**Done when:**
- A 3PL with two warehouses sees two groups, each with only its own clients.
- Staff limited to one warehouse see only that group.
- The warehouse page lists only that warehouse's clients.
- A user outside the 3PL, or without that warehouse, gets a 404.
- [ ] Design it (spec): `/architect client switcher by warehouse`

### 67. Warehouse management · planned · needs a decision · Ayaz · two key
The list of the 3PL's warehouses, with a switch between them when there is more than one.
- An admin can add a warehouse or edit one: name, code, ship-from address, timezone and country. Admin needs MFA, and every change is audited.
- Rates and zones use the ship-from address of the order's warehouse.

**Done when:**
- An admin adds a second warehouse and it appears in the switcher.
- Other roles can't open the page.
- Each change writes an audit row.
- A quote uses the ship-from address of the order's warehouse.
- [ ] Design it (spec): `/architect warehouse management`

### 68. Management menu and store management for every client · planned · needs a decision · Alif
One "Management" menu in the left nav holds User management, Store management and Warehouse management. It replaces the separate nav items, and roles that can use none of its pages don't see it.

Store management lists every store of every client of the 3PL. It can be filtered by:
- channel: All, Shopify, CSV and manual today; Walmart, Etsy, Amazon and others show up when their connectors are built (Phase 6, see `deferred.md`)
- client
- warehouse

Client users see only their own stores.

**Done when:**
- The menu shows only the pages a role can use.
- The channel filter lists only the channels that have stores.
- A client user sees only its own stores.
- [ ] Design it (spec): `/architect management menu`

### 69. Dispatch by channel · planned · Alif
On Dispatch, a dropdown chooses "All channels" or one store or channel. The list view groups packages by store, with a count for each.

**Done when:** choosing a store shows only its packages, and the group counts add up to the total.
- [ ] Built with 43, Dispatch: scan to verify
