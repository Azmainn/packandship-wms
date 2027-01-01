# 0007: Three levels (platform, 3PL, client), label money and the start of Phase 2 specs

- Status: accepted by Ayaz on 31 Dec 2026. Item 7 also waits for Azman, because it is a business and legal call.
- Changes: `ARCHITECTURE.md` section 6 (hierarchy), section 11 (pricing and wallet), and `CLAUDE.md` rules 8 and 9. Those texts are rewritten in a separate two key PR; until it merges, this ADR wins where they differ.

## Context

Pack and Ship runs one warehouse, in Florida, but is building the software for any 3PL to use. So the software has three levels of access, not one operator:

| Level | Who | In the data model |
|---|---|---|
| Platform ("grandfather") | Pack and Ship as the software company | new: a platform role above `organizations` |
| 3PL ("father") | each 3PL company using the software; one or more warehouses | `organizations` (and `warehouses`) |
| Client ("child") | each brand the 3PL ships for | `clients` |

Pack and Ship's own Florida warehouse is one 3PL organization like any other. Its staff accounts are separate from platform accounts.

Most of this already fits the code: every tenant table has `org_id` with row-level security, so two 3PLs can't see each other. An organization can already have several warehouses (`warehouses`, and `warehouse_id` on clients, orders, stock and reservations). Clients have their own roles (`client_admin`, `client_viewer`).

## Decisions

1. **One carrier account.** Every 3PL buys labels through Pack and Ship's Calatonship vendor account, and Pack and Ship pays the carriers. A 3PL can't connect its own carrier account.
2. **Label money goes to Pack and Ship.** Every client's Stripe top-up goes to Pack and Ship's Stripe account. The wallet is prepaid postage money held by the platform.
   - For each client, the platform tracks the amount topped up, the amount spent, the balance, its stores, and the orders it bought labels for.
   - Wallet rows still carry `org_id` and `client_id`.
3. **Two price layers.** Client price = carrier cost + platform markup + 3PL markup.
   - Each layer is a grid by carrier service, zone and weight band. Each cell has a percent and a dollar amount, and each layer has a minimum.
   - Each label freezes the cost, both markups, the price and both rule versions.
   - The platform keeps its markup and owes the 3PL its markup. Each label posts an append-only entry for the amount owed to the 3PL.
4. **Who sets the grids.** The platform sets its own grid for each 3PL. Each 3PL's `admin` or `finance` sets the 3PL's grid for each client.
5. **Warehouse service fees** (receiving, pick and pack, storage and similar; Phase 4): the 3PL bills its own clients. The software records the fees and keeps the statements, but none of that money passes through Pack and Ship.
6. **Clients buy labels themselves.** A `client_admin` can rate, review, buy and top up in the portal, for its own orders only. 3PL staff can still buy for any client in their scope. Clients never see the carrier cost or either markup.
7. **The platform sees everything, read only.** Platform users can read every 3PL's money, orders, stores and customer details, so they can keep an eye on every client.
   - Every platform read of a 3PL's data is written to the audit log.
   - Platform accounts require MFA.
   - Platform users change nothing in a 3PL's operations.
   - **Waits for Azman:** this reverses the first idea that the platform would not see clients' personal data. The 3PL contract and privacy terms must say the platform can see it.
8. **Visibility by level:**

   | Who | Sees |
   |---|---|
   | Platform | the carrier cost, both markups and the price |
   | 3PL `admin` / `finance` | the platform's price to them, their own markup and the client price; never the carrier cost |
   | 3PL warehouse staff | the client price only |
   | Clients | their own price only |

9. **Phases.**
   - Phase 2 builds label buying on this model: two layers, the platform wallet, client self-buy and the amount owed to the 3PL.
   - Its events carry `org_id`, `client_id` and units, so the platform level can count usage later.
   - The platform console, the usage meter for each 3PL, setting up a new 3PL and invoicing 3PLs for the software come next, as their own phase after Phase 2.
10. **Phase 2 specs start now.** Spec question rounds for Phase 2 start while Phase 1 finishes. They begin with wave A: markup engine (27), wallet and Stripe (29), package presets (30). No Phase 2 code merges before Phase 1's exit check passes.

## Amendments, 1 Jan 2027 (Ayaz)

These change or settle items above. Specs 0029 to 0032 carry the detail.

11. **The platform role and its finance screen move into Phase 2**, changing item 9.
    - Ayaz sets the platform's markup grids whenever he wants, from the platform finance screen.
    - The screen has two roles: `platform_admin` does everything, and `platform_finance` does all money work but can't manage people.
    - Platform people are added and recovered only by a terminal command.
    - Until Azman confirms item 7, the screen opens money only: grids, weight rules, wallets, payouts and settings. Orders, stores and customer details come later. The database rules for read only and audited access are built now.
    - 3PL admins see the platform's changes that affect them, shown as "Pack and Ship platform". They don't see the platform's views of their data.
    - The platform uses the same app database login as everyone else, with a platform flag set for each transaction.
12. **Pricing details** (spec 0029):
    - Each 3PL has one platform grid, and any of its warehouses can have its own grid that overrides it.
    - Only the platform sets, for each 3PL, whether the 3PL's percent is taken of the platform price (the default) or of the carrier cost.
    - A grid may have an "Other zones" column. If it doesn't, a quote for an unknown zone is blocked.
    - The weight band uses the carrier's billable weight. When the carrier gives none, it uses the larger of the package weight and the dimensional weight. The dimensional divisors are one list for the whole platform, set by the platform.
    - A void reverses all three amounts.
13. **Wallet details** (spec 0030):
    - Each client has one USD wallet.
    - The 3PL is paid its share by bank transfer every month, due within 15 days (a platform setting).
    - Clients pay a card fee shown before they pay. It is set by the platform and starts at 0. On a refund, the client gets the fee back in proportion; the platform can switch this off.
    - A top-up is at least $25. Optional limits per top-up and per day can be set.
    - The low balance mark is a warning only.
    - A client can save its card by ticking a box. It is never charged automatically.
    - A client asks for unused balance back in the portal, and only the platform decides. Only money the client paid in can come out.
    - A chargeback takes the money out of the wallet and freezes it until the platform lifts the freeze.
    - Only platform finance corrects a balance by hand, with a reason and a note.
    - Stripe runs in test mode only. Ayaz has a lawyer and a Stripe test account; going live comes later.
14. **House 3PL and one account with two modes** (spec 0032, still being written):
    - Pack and Ship's own Florida warehouse is a full 3PL organization on the software. It pays no software fee and no platform markup, but still counts in the usage numbers, marked as exempt.
    - The platform account can also run that house 3PL. A switch in the sidebar changes between "Master Control" (the platform view) and "3PL mode" (staff of the house 3PL only, never of another 3PL).
15. **Package details** (spec 0031):
    - Presets are kept on one list per 3PL plus one list per client. Admins and supervisors edit them.
    - Each order has one package in Phase 2.
    - Clients and staff can both enter a weight below the products' total. It shows a warning and is not blocked.

16. **Phase 2 builds start now as draft PRs.** They merge only after Phase 1's exit check passes. One migration is open at a time, in this order: 0020 (spec 0026), then 0021 (0032), 0022 (0031), 0023 (0030) and 0024 (0029 PR 2). The plan is in `docs/reviews/2027-01-01-phase-2-wave-a-plan.md`.
17. **One account for both jobs, in the house 3PL only** (spec 0032). This changes the Context line that kept platform accounts apart from 3PL staff.
    - A platform person is an admin or finance user of the house 3PL who also holds a platform grant.
    - No extra code is asked for when switching to Master Control. This was chosen knowingly and recorded as a tradeoff.
    - In the house 3PL, admin and finance see the real carrier cost, because the platform markup there is zero. So item 8 can't hold there.
18. **Database rules for the wallet** (spec 0030):
    - A buyer's scope may write the two label share entries and may not read them.
    - The ledger is tightened in the database: a carrier adjustment needs the platform or the system, and a void refund must match its debit exactly.
    - Seven SECURITY DEFINER functions are approved, each under the same conditions as the Shopify finders.

## Still open

- Item 7, customer details for the platform, still waits for Azman.
- The legal review before going live with Stripe: card surcharges, holding prepaid money for other companies' clients, payouts to 3PLs, saved cards, unclaimed balances and sales tax.
