# OMS/WMS phases: deliverables for Claude, Alif and Ayaz

Claude writes every slice: specs, code, tests and PR write-ups. Alif owns what users see and do; Ayaz owns what moves money, stock and data; the owner makes the business calls. Each phase ends on staging, and the next starts only after its exit check passes.

## At a glance

```mermaid
flowchart TD
    p0["Phase 0: Foundation"] --> g0{{"Exit: sandbox accounts and decisions approved, isolation test passes"}}
    g0 --> p1["Phase 1: OMS core"]
    p1 --> g1{{"Exit: no duplicate imports, orders reach Ready to Ship"}}
    g1 --> p2["Phase 2: Shipping MVP"]
    p2 --> g2{{"Exit: one real test shipment, correct debit and refund"}}
    g2 --> p3["Phase 3: Warehouse"]
    p3 --> g3{{"Exit: inventory matches a physical count"}}
    g3 --> p4["Phase 4: SKU batches + billing"]
    p4 --> g4{{"Exit: 100-order sandbox batch, costs reconcile"}}
    g4 --> p5["Phase 5: Hardening"]
    p5 --> g5{{"Exit: acceptance tests pass, one pilot client signs off"}}
    g5 --> p6["Phase 6: Expansion"]
    p6 --> g6{{"Exit: each integration passes its own check before the next starts"}}
```

Phases run strictly in order, but inside a phase both lanes build in parallel.

## Who owns what

Claude writes the code; people decide, check and merge. Splitting the work into two lanes keeps Alif and Ayaz from waiting on each other.

| Who | Owns | Delivers in every phase | Never does |
| --- | --- | --- | --- |
| Claude (Claude Code sessions) | Spec drafts, code, migrations, tests, PR write-ups, first-pass reviews | Specs with numbered acceptance criteria; PRs that pass CI; nightly health report | Merge, deploy to production, open accounts, use live payment or carrier credentials |
| Alif | What users see and do: Orders and both fulfillment tabs, inventory and scan screens, client portal, design system; the build workflow and docs/scope | Approves his lane's specs, checks each slice on staging, merges his lane, runs the phase demo | Approve his own two-key PRs |
| Ayaz | What moves money, stock and data: Shopify and carrier integrations, wallet and ledger, markup engine, stock ledger, background jobs; environments, CI and warehouse hardware | The same for his lane; owns staging and production setup | Approve his own two-key PRs |
| Owner | Business calls: carrier and Stripe contracts, prices and fees, pilot client, sign-offs | The decisions in the last section, before the phase that needs them | — |

The lanes are a proposal: swap them if Ayaz is the stronger UI person. **Two-key areas** need both developers' approval: auth and tenancy, wallet and ledger, markup and charges, the stock ledger, and any migration that touches them.

## How one slice moves between you

Every slice follows the same six steps; the commands and prompts are in [docs/workflow.md](workflow.md). Slices are vertical: schema, domain, API, UI, tests.

1. The lane owner starts an `/architect` session. Claude drafts the spec with numbered acceptance criteria.
2. The spec lands as its own small PR. The lane owner merges it, and both of you do for two-key areas. Merged means approved, and spec numbers can't collide.
3. The lane owner starts a build session from `main` with the `/goal` prompt. Claude builds, verifies, tests and opens the PR.
4. Auto-fix and `/code-review` handle the first review. Two-key PRs also need the other developer's GitHub approval.
5. The lane owner checks it on staging the way warehouse staff would, then merges.
6. At the end of a phase: run the exit check on staging, mark the phase done in docs/scope, and demo it to the owner.

## Phase 0: Foundation

Goal: decisions made, sandbox accounts open, and a deployed hello-world that already has auth, tenant isolation and an audit log. **Exit:** sandbox accounts and decisions approved; isolation test passes.

| Who | Delivers |
| --- | --- |
| Owner | Carrier provider and contract (resale with markup allowed), Stripe model, launch scope, pilot client, the "Shipped" rule (see the decisions section) |
| Alif | GitHub repo and the build workflow, adapted to TypeScript (drop the uv and pgvector lines from the kit, no Redis needed, ADR 0003); `/scope` run on the blueprint; approved design system (`design.md`) and navigation shell |
| Ayaz | Hosting for web, API, Postgres and label storage (two small Render paid web services and the smallest Render Postgres, about $20 a month, and free tiers for the rest until the first paying customer; free staging first, until two weeks of beta are done, ADR 0003); dev, staging and production; sandbox accounts (carrier API, Stripe test mode, Shopify dev store); secrets in the cloud environment; CI, branch protection and CODEOWNERS |
| Claude | Specs: stack (the blueprint's Next.js, NestJS and Postgres; jobs on pg-boss, ADR 0003), tenancy with row-level security, the six roles, audit log, schema v0. Code: monorepo scaffold, auth with MFA, RLS scaffold, audit log, staging deploy. Tests: client A can't read client B |

**Exit check:** Ayaz runs the isolation test on staging ([runbook](runbooks/isolation-check.md)); the owner approves the decisions list.

**Close out, after the exit check and before Phase 1 (owner, 22 Dec 2026):** an audit of all Phase 0 code, the fixes, then a study guide and an exam for the developers. Steps in [docs/scope/foundation.md](scope/foundation.md).

## Phase 1: OMS core

Goal: orders from Shopify, CSV and manual entry land once, in one normalized format, and reach Ready to Ship. **Exit:** no duplicate imports; orders reach Ready to Ship.

| Who | Delivers |
| --- | --- |
| Owner | Pilot client's store access; hold reasons and status wording (hold reasons answered in [ADR 0006](adr/0006-phase-1-owner-answers.md), Azman to confirm) |
| Alif | Approved specs, checked on staging, for: the Orders queue (tabs Ready to ship, On hold, Shipped, All orders; list and By SKU views; time filters; Sync orders), order notes, order detail drawer, filters and saved views, manual orders, CSV import with an error file, address and item edits, holds |
| Ayaz | The same for: the Shopify connector (backfill, webhooks plus polling, signature checks, retries, dead-letter queue), idempotent import, stock reservations |
| Claude | Clients, users and stores; the canonical order schema with versions; the status machine with a logged transition for every change; readiness gates; the slices above. Tests: the same webhook or CSV retried 5 times gives one order; two orders competing for the last unit give one reservation |

**Exit check:** Ayaz replays a Shopify webhook 5 times on staging, Alif imports a CSV with bad rows, and both see clean orders reach Ready to Ship. The By SKU view only lists SKU groups until Phase 4 adds batches.

## Phase 2: Shipping MVP

Goal: regular fulfillment end to end: package, quote with markup, pay from the wallet, print, void. **Exit:** one real test shipment; correct debit and refund.

| Who | Delivers |
| --- | --- |
| Owner | Markup matrix v1 for the pilot (zone × weight bands; each cell a percent plus a dollar amount; minimum), package presets, services offered, wallet rules (minimum balance, auto-funding cap), void and refund policy |
| Alif | Regular fulfillment flow (Orders, Package, Rates, Review); rate review that hides cost and margin from non-finance roles; markup matrix editor (draft, validate, publish); wallet screen |
| Ayaz | The Calatonship adapter (rates, labels, voids, tracking) on our own vendor account; the label purchase saga, where an unknown outcome stays held and is never bought twice; Stripe top-ups through hosted checkout and webhooks; wallet ledger; 4×6 printer setup; the real test shipment and void |
| Claude | The markup engine as a pure function in integer cents with versioned rules; wallet holds, debits and refunds; the slices above. Tests: buying a label sets Shipped, issues stock and posts one debit in one transaction; the 1 lb boundary, an unknown zone blocks the quote, two purchases exceeding the balance, a provider timeout after a successful purchase, a void that reverses status, stock and the store's fulfillment, and a re-label that sends its new tracking to the store |

**Exit check:** Ayaz buys one real label and voids another; Alif confirms the debit, the refund and the statement lines match. Per the blueprint, live bulk label buying stays off until the wallet and unknown-outcome tests pass.

## Phase 3: Warehouse

Goal: physical stock under control: receive, put away, pick, pack, dispatch, return. **Exit:** inventory matches a physical count.

| Who | Delivers |
| --- | --- |
| Owner | Location naming (zone, aisle, rack, bin), adjustment reason codes and who approves them, return dispositions, warehouse staff and their roles |
| Alif | Scan-station screens (44 px targets, scanner input, one primary action per screen) for receiving, pick tasks, the pack station and the Dispatch screen (scan packages, SCAN form, Mark handed off); inventory screens; all tested on the actual scanner device |
| Ayaz | The stock ledger and movement rules (receive, allocate, pick, dispatch, cancel, return); ASN receiving and discrepancies; dispatch scans and Calatonship SCAN forms; Shopify stock sync; scanners, scale and bin labels for the pilot area |
| Claude | Locations, products and barcodes; receiving and putaway; immutable stock events; pick and pack with scans; dispatch per client, carrier and ship date with scan to verify, SCAN form and handoff; returns with quarantine and disposition; cycle counts with variance approval. Tests: a voided label returns its stock exactly once; a repeat scan counts once; only scanned labels go on a SCAN form; a label on an active form can't be voided; on-hand, reserved and available always add up |

**Exit check:** count the pilot area with the warehouse supervisor and compare. Ayaz leads; Alif watches how staff use the screens.

## Phase 4: SKU batches + billing

Goal: SKU batches from the Orders By SKU view, and event-based 3PL billing that clients see in their portal. **Exit:** a 100-order sandbox batch; costs reconcile.

| Who | Delivers |
| --- | --- |
| Owner | 3PL fee schedule (receiving, pick and pack, packaging, storage, returns, special work), statement format, batch size limit (blueprint default: 100), which clients get the portal |
| Alif | By SKU batches (SKU cards with photos, order preview, batch progress, retrying failed rows); client portal (orders, inventory, ASN submission, tracking, returns, wallet, invoices); statement layout |
| Ayaz | Batch jobs (async, per-row progress, only unstarted work can be cancelled); fee events to charges to approval to period close; reconciliation of labels, charges and ledger |
| Claude | The exact grouping key (client, warehouse, item signature, package profile, service); claiming a batch and revalidating before buying; partial success without duplicate charges; fee events and statements; the portal. Tests: mixed quantities or clients form separate groups; 40 successes and 2 failures retry with no duplicate charge |

**Exit check:** Ayaz runs a 100-order sandbox batch, Alif checks the portal statement, and label, charge and ledger totals match with no unexplained difference.

## Phase 5: Hardening

Goal: safe enough for a real client. **Exit:** acceptance tests pass; one pilot client signs off.

| Who | Delivers |
| --- | --- |
| Owner | Go-live date; payment and legal review (prepaid credits, auto-funding, chargebacks, sales tax); a support owner; final sign-off with the pilot client |
| Alif | Runs the release sign-off scenarios in `ARCHITECTURE.md` section 13 (14 today) with Ayaz; support SOPs; pilot onboarding (contract, users, store connection, SKU mapping, carrier plan, wallet funding) |
| Ayaz | Security fixes; monitoring and alerts (failed or unknown labels, low balance, sync failures); a backup restore test; carrier adjustment handling; the daily reconciliation report |
| Claude | `/security-review` and `/code-review ultra` on money and tenancy code; the `ARCHITECTURE.md` section 13 sign-off scenarios (14 today) as automated tests; alert rules; reconciliation jobs; SOP and runbook drafts; an order-grid load test (under 2 s at p95) |

**Exit check:** every `ARCHITECTURE.md` section 13 sign-off scenario passes on staging, run by both of you; the pilot client signs off with the owner.

## Phase 6: Expansion

Goal: grow one addition at a time through the same loop. **Exit:** each integration ships and passes its own check before the next starts.

All clients are prepaid (ADR 0001). Postpaid billing is not planned; if it is ever wanted, it gets its own owner decision and ADR first.

| Who | Delivers |
| --- | --- |
| Owner | Order of new channels (WooCommerce, Amazon, eBay, Walmart), a second warehouse, EDI clients |
| Alif | UX for warehouse switching and automation rules |
| Ayaz | One new connector or warehouse at a time, each with its own staging check |
| Claude | One spec and slice per integration; warehouse routing; automation rules that can't bypass holds or permissions |

## Rules for two developers working with Claude

- **Phase gate.** No phase starts until the previous exit check passes on staging and is marked in docs/scope. Phase 1 is the one exception, with its conditions in [ADR 0006](adr/0006-phase-1-owner-answers.md).
- **Specs before builds.** A spec PR merges before its build session starts. Never run two sessions on one spec.
- **Two keys.** CODEOWNERS names both of you on the auth, tenancy, billing, pricing, stock-ledger and migration paths, among others. Branch protection is off, so agents hold to it by instruction ([ADR 0006](adr/0006-phase-1-owner-answers.md), item 8).
- **Session limits.** Each of you runs at most 2 build sessions at a time. In Phase 1 one session may run up to 3 `builder` agents instead ([ADR 0006](adr/0006-phase-1-owner-answers.md)). Sessions use the plan of whoever starts them.
- **Scheduled tasks** belong to one claude.ai account and aren't shared, so they run on Alif's, as workflow owner.
- **Shared files.** AGENTS.md and docs/scope change only through PRs; `/sync` proposes the edits and a person merges them.
- **Money and live accounts.** Claude works in sandbox and test mode only. Real label purchases, top-ups, production deploys and secrets are human actions.
- **Phase demo.** Each phase ends with a short staging demo for the owner; Claude drafts the script with `/document`.

## Decisions the owner must make

Each one blocks the phase it's listed under. Tick them as they're settled.

**Before Phase 0 exits**

- [x] Shipping provider: Calatonship, decided by the owner on 15 Dec 2026 (Shippo not used for now; ADR 0002)
- [ ] Our own Calatonship vendor account (token, API domain, sandbox, rate card); the contract allows reselling labels with markup; void and refund rules are known
- [ ] Stripe model for prepaid top-ups through hosted checkout, cleared with Stripe for service credits
- [ ] Launch scope: U.S. domestic parcel, one warehouse, Shopify plus CSV and manual orders
- [ ] Pilot client chosen
- [x] The "Shipped" rule, decided by the owner on 29 Nov 2026 and confirmed on 15 Dec 2026 (ADR 0002)

  Buying a label marks the order Shipped, issues its stock and notifies the store, and the client's wallet must already cover the label. A void reverses all of it: the order returns to Ready to Ship, the stock goes back, and the store's fulfillment is cancelled or updated with the new tracking. A void is allowed only before handoff and while the label is on no active SCAN form. Scanning, the SCAN form and handoff are tracked per package on the Dispatch screen and don't change the order status.

**Before Phase 2**

- [ ] Markup matrix v1: zone groups, weight bands, minimum markup (cell format decided 15 Dec 2026: percent plus dollars)
- [ ] Wallet rules: minimum balance, auto-funding cap (all clients prepaid, decided 15 Dec 2026: the wallet never goes negative)
- [ ] Void and refund policy for clients

**Before Phase 3**

- [x] Adjustment reason codes and approvers ([ADR 0006](adr/0006-phase-1-owner-answers.md), 25 Dec 2026)
- [ ] Bin naming, return dispositions

**Before Phase 4**

- [ ] 3PL fee schedule, statement format and batch size limit

**Before Phase 5**

- [ ] Payment and legal review (chargebacks, sales tax, contract disclosures), go-live date and support owner

## Sources

- OMS-first WMS: Product & Engineering Blueprint, v1.0, November 2026 (PDF): build phases, acceptance tests, stack, roles, pricing and wallet rules
- The owner's original brief, from the shared ChatGPT conversation
- [docs/workflow.md](workflow.md): the per-slice commands, review stack and copy-paste kit
