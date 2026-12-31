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

## Still open (asked during the Phase 2 spec rounds)

- How the 3PL is paid its share: a monthly payout, or a credit against its software invoice.
- One wallet per client, or several.
- On a void or refund, how each markup layer is reversed.
- Legal review of holding prepaid postage money for other companies' clients. This moves earlier than "Before Phase 5" in `docs/phases.md`.
