# Phase 2: Shipping MVP

Regular fulfillment end to end: package, quote with markup, pay from the wallet, buy, print, void. The thread is one order, one label, bought for real in the sandbox; then it thickens with recovery, voids, channel sync and bulk.

**Exit check:** Ayaz buys one real label and voids another; Alif confirms the debit, the refund and the statement lines match. Live bulk label buying stays off until wallet and unknown outcome tests pass. · not yet passed

Back to [index](index.md).

### 26. Shipping provider adapter: rates · planned · needs a decision · Ayaz
The `ShippingProvider` interface (rates, labels, voids, tracking, SCAN forms) and the Calatonship adapter, starting with rates. Coded only against Calatonship's current official docs and our own vendor account.
**Done when:** a sandbox rate request returns normalized rates with cost, service, zone and billable weight where available; no endpoint is invented; the interface leaves room for other providers.
- [ ] Design it (spec): `/architect shipping provider adapter`

### 27. Markup engine · planned · needs a decision · Ayaz · two key
A pure, deterministic function in `packages/domain`: resolve the rule (client, carrier, service, origin, zone, weight band; then wildcard; then default), apply percent plus dollars with a minimum, integer cents, half up rounding; block on a missing zone or weight unless an approved fallback exists.
**Done when:** the four worked examples in `ARCHITECTURE.md` section 11.1 pass as unit tests, the 1 lb boundary lands in the right band, an unknown zone blocks the quote, and selling below cost is rejected. Two layers (ADR 0007): the platform's grid per 3PL, with an optional grid for one warehouse, then the 3PL's grid per client, each rounded on its own and frozen at purchase; the house 3PL's platform layer is a recorded zero (`house_exempt`); the weight rules (billable weight, dimensions) block a quote they can't settle; each level sees only its own view of a price (`platform`, `three_pl`, `client_price`).
spec [0029](../specs/0029-markup-engine.md) (approved by Ayaz, 1 Jan 2027). PR 1, the pure engine, is draft #180.
- [x] Design it (spec): `/architect markup engine`

### 28. Markup plan editor · planned · needs a decision · Alif · two key
The matrix per carrier service (weight bands down, zones across, each cell "10% + $0.30"), clone plan, draft, validate, publish with an effective date, preview of affected prices, and a test quote. Admin and finance only.
**Done when:** a plan goes draft to published with audit history, ambiguous overlaps are rejected at publish, a test quote matches the engine, and warehouse and client roles cannot open it.
- [ ] Design it (spec): `/architect markup plan editor`

### 29. Prepaid wallet & Stripe top ups · planned · needs a decision · Ayaz · two key
The wallet ledger per client (credits, holds, debits, refunds, unique by business event), top ups through Stripe hosted checkout credited only from a verified webhook, and the wallet screen with a top up prompt when a buy does not fit.
**Done when:** a test mode top up credits exactly once even when the webhook repeats, available balance = posted credits minus posted debits minus active holds, two simultaneous purchases above the balance authorize only what fits, and no card data touches our servers. Also: the client pays the listed top up fee as its own line; a dispute takes the money back and freezes the wallet; a refund of unused balance returns only what was paid in; each label writes the share the platform owes the 3PL, paid out monthly by bank.
spec [0030](../specs/0030-prepaid-wallet-stripe-top-ups/index.md) (approved by Ayaz, 1 Jan 2027). Part A, the Stripe adapter, is draft #179. Stripe test mode only in Phase 2.
- [x] Design it (spec): `/architect prepaid wallet & stripe top ups`

### 30. Package presets & package step · planned · needs a decision · Alif
Package presets and the Package step of the fulfillment drawer: preset, dimensions, weight, per order edits, validation before fetching rates.
**Done when:** a preset fills dimensions and weight, invalid packages cannot fetch rates, and any change invalidates earlier quotes.
spec [0031](../specs/0031-package-presets-package-step.md) (approved by Ayaz, 1 Jan 2027). Part A, the pure package rules, is draft #178. On Alif's list (ADR 0006).
- [x] Design it (spec): `/architect package presets & package step`

### 31. Buy one label (label purchase saga) · planned · needs a decision · two key
The first shipping thread: one order through Orders, Package, Rates (3 best shown, cost hidden from non finance roles), Review, Buy. Claim, wallet hold, persist the attempt before the call, buy, then one transaction stores the label, posts the debit, releases the hold, sets Shipped, issues stock once and writes the outbox event.
**Done when:** a sandbox purchase sets the order Shipped with exactly one label, one debit and one stock issue; a wallet short order stays Ready to Ship with no hold and a top up prompt; the frozen quote (rule version, inputs, cost, price) is stored.
- [ ] Design it (spec): `/architect buy one label`

### 32. Unknown outcome recovery · planned · needs a decision · Ayaz · two key
When the provider times out or the response is lost, the attempt is marked unknown, funds stay held, and a reconciliation worker queries the provider by the stored reference (or routes to manual review). Never buys blindly again.
**Done when:** a provider success with a timed out response ends with one label and one debit after reconciliation; a definite failure releases the hold; retry is possible only after fresh validation.
- [ ] Design it (spec): `/architect unknown outcome recovery`

### 33. Print & reprint labels · planned
Print the stored 4x6 PDF through a signed, expiring URL; reprint reuses the same file and never buys a new label.
**Done when:** print and reprint serve the same stored file, the URL expires, and no reprint path can reach the provider purchase call.
- [ ] Build it: `/develop print & reprint labels`

### 34. Void before handoff · planned · needs a decision · two key
Void a label before handoff and while it is on no active SCAN form. A confirmed void reverses everything once: order back to Ready to Ship, stock returned, wallet refund entry, outbox event to cancel or update the channel fulfillment.
**Done when:** a confirmed void reverses status, stock, debit and channel fulfillment exactly once, even if retried; a handed off package cannot be voided and points to the RMA flow.
- [ ] Design it (spec): `/architect void before handoff`

### 35. Channel fulfillment sync · planned · needs a decision · Ayaz
The outbox consumer that posts the Shopify fulfillment with tracking after a purchase, cancels or updates it after a void, and sends new tracking after a relabel, retrying independently.
**Done when:** a failed Shopify call never undoes the Shipped state, it retries until it succeeds or lands in the exception queue, and duplicate deliveries create one fulfillment.
- [ ] Design it (spec): `/architect channel fulfillment sync`

### 35a. Tracking updates and Delivered · planned · Ayaz
Receive Calatonship tracking webhooks and run a daily poll for shipped, undelivered packages (ADR 0004); normalize events; move orders to `DELIVERED` through `transition()`; flag exceptions on Needs attention with an order note; record a carrier acceptance scan as handoff when none exists.
**Done when:** a sandbox delivered event moves the order to `DELIVERED` once even if sent twice; a missed webhook is caught by the poll; an exception changes no status and adds a note.
- [ ] Design it (spec): `/architect tracking updates`

### 36. Bulk regular fulfillment · planned · needs a decision
Select several orders in the list view, run the same drawer with "apply to selected orders" only for compatible orders, claim them as a `REGULAR` batch in one transaction that checks order versions, and persist each row's result independently. Live bulk buying stays off until features 29 and 32 are tested.
**Done when:** a changed order fails the claim with a clear list, partial success keeps the good labels, failed rows retry with no duplicate charge, and the review step shows the total before any spend.
- [ ] Design it (spec): `/architect bulk regular fulfillment`

### 70. Platform role, Master Control and finance shell · planned · Ayaz · two key
A Pack and Ship staff account with a platform grant switches between "3PL mode" (staff of the house 3PL) and "Master Control" from the sidebar. Master Control reads every 3PL's money, read only and audited, behind MFA, and is the only place platform money rules change. Grants are given and taken by terminal commands only.
**Done when:** the mode comes from the route, never from the client; a platform scope targets one 3PL at a time and writes only its allow list; every look is in the audit log; a user without a grant gets a 404; orders, stores and shopper details stay closed until Azman's yes on ADR 0007 item 7.
spec [0032](../specs/0032-platform-role-finance-shell.md) (approved by Ayaz, 1 Jan 2027). PR 1 takes migration 0021 after 0020 is on `main`.
- [x] Design it (spec): `/architect platform role`
