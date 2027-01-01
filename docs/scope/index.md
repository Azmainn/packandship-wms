# Scope: Pack and Ship OMS/WMS

An OMS first warehouse platform for a multi client 3PL (US domestic parcel). Staff capture every client's orders in one queue, buy labels with a markup from each client's prepaid wallet, and run receiving, pick, pack, dispatch and returns. Clients see their own orders, stock and statements in a portal.

**Build approach:** Tracer Bullet (prove the whole pipe works end to end first, then thicken one segment at a time, each slice real and shippable).
**Workflow:** GA (after `/develop`: `/check verify`, `/test`, a fresh model `/check review`, then `/document`). The project default level of rigor, because this product moves money and stock for many tenants and every two key area needs a careful review. A few low risk features carry `· Beta`. `/architect` is the recommended first stop for a feature with a real decision, but you can skip it when you already know the build.

_After `/develop`, the closing steps (`/check verify`, `/test`, a fresh model `/check review`, `/document`, `/sync`) are mandatory and run automatically (`CLAUDE.md`, Autopilot loop); skipping one needs the owner's explicit say so. Only `/architect` may be skipped, when you already know the build. A feature is `done` only after those steps and `CLAUDE.md`'s Definition of done hold (CI, tests, isolation and role tests, staging check)._

**Sources this scope follows:** `ARCHITECTURE.md` (v3), `CLAUDE.md`, `docs/blueprint.md`, `docs/phases.md` (lanes, exit checks, owner decisions), ADR 0001 and ADR 0002. Phases run strictly in order: a phase starts only after the previous exit check passes on staging and is marked here. Phase 1 started early, on 25 Dec 2026, on the conditions in [ADR 0006](../adr/0006-phase-1-owner-answers.md).

## Phases

| Phase | File | Features | Exit check | Status |
|---|---|---|---|---|
| 0 Foundation | [foundation.md](foundation.md) | 1 to 10 | Sandbox accounts and decisions approved; isolation test passes. Then the close out (code audit, study guide, exam) before Phase 1 | in progress |
| 1 OMS core | [oms-core.md](oms-core.md) | 11 to 25 | No duplicate imports; orders reach Ready to Ship | in progress |
| 2 Shipping MVP | [shipping.md](shipping.md) | 26 to 36, 70 | One real test shipment; correct debit and refund | not started |
| 3 Warehouse | [warehouse.md](warehouse.md) | 37 to 48 | Inventory matches a physical count | not started |
| 4 SKU batches + billing | [batches-billing.md](batches-billing.md) | 49 to 57 | 100 order sandbox batch; costs reconcile | not started |
| 5 Hardening | [hardening.md](hardening.md) | 58 to 65 | Acceptance tests pass; one pilot client signs off | not started |
| Multi warehouse navigation | [platform-nav.md](platform-nav.md) | 66 to 69 | Built inside phases 1 to 3 (see the file); no exit check of its own | not started |
| Deferred | [deferred.md](deferred.md) | Phase 6 and later | Each integration passes its own check | not started |

## At a glance

| # | Feature | Phase | Status |
|---|---------|-------|--------|
| 1 | Stack & architecture | Foundation | done |
| 2 | Coding standards & tooling | Foundation | planned |
| 3 | Environments & deploy pipeline | Foundation | planned |
| 4 | Data model v0 | Foundation | in-progress |
| 5 | Tenancy & row level security | Foundation | in-progress |
| 6 | Authentication & MFA | Foundation | in-progress |
| 7 | Roles & authorization policy | Foundation | in-progress |
| 8 | Audit log, outbox & job queue | Foundation | in-progress |
| 9 | Design system & app shell | Foundation | done |
| 10 | Tenant isolation thread (walking skeleton) | Foundation | planned |
| 11 | Client & store management | 1 OMS core | in-progress |
| 12 | User management & invites | 1 OMS core | planned |
| 13 | Product catalog (SKUs) | 1 OMS core | done |
| 14 | Stock ledger core & opening stock | 1 OMS core | in-progress |
| 15 | Order lifecycle & status machine | 1 OMS core | in-progress |
| 16 | Manual order to Ready to Ship | 1 OMS core | in-progress |
| 17 | Orders queue: tabs, columns, filters, saved views | 1 OMS core | planned |
| 18 | Stock reservation & Awaiting stock | 1 OMS core | planned |
| 19 | Order detail drawer & order notes | 1 OMS core | in-progress |
| 20 | Holds, cancellations & exception queue | 1 OMS core | planned |
| 21a | Complete an incomplete order | 1 OMS core | planned |
| 21 | Address & item edits | 1 OMS core | planned |
| 22 | CSV order import | 1 OMS core | planned |
| 23 | Shopify connect, SKU mapping & backfill | 1 OMS core | planned |
| 24 | Shopify webhooks, polling & reconciliation | 1 OMS core | planned |
| 25 | By SKU view (groups only) | 1 OMS core | planned |
| 26 | Shipping provider adapter: rates | 2 Shipping MVP | planned |
| 27 | Markup engine | 2 Shipping MVP | planned |
| 28 | Markup plan editor | 2 Shipping MVP | planned |
| 29 | Prepaid wallet & Stripe top ups | 2 Shipping MVP | planned |
| 30 | Package presets & package step | 2 Shipping MVP | planned |
| 31 | Buy one label (label purchase saga) | 2 Shipping MVP | planned |
| 32 | Unknown outcome recovery | 2 Shipping MVP | planned |
| 33 | Print & reprint labels | 2 Shipping MVP | planned |
| 34 | Void before handoff | 2 Shipping MVP | planned |
| 35 | Channel fulfillment sync | 2 Shipping MVP | planned |
| 36 | Bulk regular fulfillment | 2 Shipping MVP | planned |
| 37 | Locations & bin labels | 3 Warehouse | planned |
| 38 | Receiving & putaway | 3 Warehouse | planned |
| 39 | Stock movements & adjustments | 3 Warehouse | planned |
| 40 | Cycle counts | 3 Warehouse | planned |
| 41 | Pick tasks | 3 Warehouse | planned |
| 42 | Pack station | 3 Warehouse | planned |
| 43 | Dispatch: scan to verify | 3 Warehouse | planned |
| 44 | USPS SCAN forms | 3 Warehouse | planned |
| 45 | Handoff & dispatch stage | 3 Warehouse | planned |
| 46 | Returns (RMA) | 3 Warehouse | planned |
| 47 | Shopify inventory sync | 3 Warehouse | planned |
| 48 | Overview dashboard | 3 Warehouse | planned |
| 49 | SKU group key & batch claim | 4 SKU batches + billing | planned |
| 50 | Batch label buying with progress & retry | 4 SKU batches + billing | planned |
| 51 | Aggregate pick list for SKU batches | 4 SKU batches + billing | planned |
| 52 | Service fee events & charges | 4 SKU batches + billing | planned |
| 53 | Client statements | 4 SKU batches + billing | planned |
| 54 | Client portal: orders & tracking | 4 SKU batches + billing | planned |
| 55 | Client portal: inventory, ASNs & returns | 4 SKU batches + billing | planned |
| 56 | Client portal: wallet, statements & exports | 4 SKU batches + billing | planned |
| 57 | Reports | 4 SKU batches + billing | planned |
| 58 | Daily reconciliation report | 5 Hardening | planned |
| 59 | Carrier adjustments | 5 Hardening | planned |
| 60 | Monitoring & alerts | 5 Hardening | planned |
| 61 | Release acceptance suite | 5 Hardening | planned |
| 62 | Security hardening (ASVS Level 2) | 5 Hardening | planned |
| 63 | Backups, restore test & runbooks | 5 Hardening | planned |
| 64 | Order grid performance | 5 Hardening | planned |
| 65 | Client onboarding & pilot | 5 Hardening | planned |
| 66 | Client switcher grouped by warehouse | Multi warehouse | planned |
| 67 | Warehouse management | Multi warehouse | planned |
| 68 | Management menu & store management | Multi warehouse | planned |
| 69 | Dispatch by channel | Multi warehouse | planned |
| 70 | Platform role, Master Control & finance shell | 2 Shipping MVP | planned |

## Legend

**The decision box.** Every feature carries exactly one, the sub task whose label ends with `(spec)`. Its wording varies (`Design it (spec)` normally, `Decide the stack (spec)` on Stack & architecture), so skills locate it by that `(spec)` suffix, never by an exact label. Every other box is an execution box and `/architect` never ticks one.

**Feature lifecycle**: the scope updates as a feature moves; each row is what it shows and who sets it:

| State | Set by | The feature shows |
|---|---|---|
| `planned` · needs a decision | `/scope` | one box: `Design it (spec): /architect <feature>` |
| `in-progress` (designed) | **`/architect` at spec capture** | `Design it` ticked; spec linked; `Build it: /develop <feature>` + **2 to 5 milestones**; the tier's closing boxes (`Verify it` Alpha+, `Test it` Beta+, `Review it` + `Document it` GA); any surfaced follow up enrolled |
| `in-progress` (building) | `/develop` | milestone sub boxes tick one by one; code pointer filled |
| `in-progress` (verified) | `/check verify` | `Build it` + milestones ticked; `Verify it` ticked |
| `done` | **you, when you decide it is** (any skill sets it when you say so); `/sync` reconciles | boxes you ran ticked, skipped ones marked skipped; the tier's last stage (`Prototype` after `/develop`; `Alpha` after `/check verify`; `Beta`/`GA` after `/test`) is the suggested point to call it done; `/sync` captures conventions |

- **Next step** = the first unticked box (always a command or a tracked milestone).
- **needs a decision** = run `/architect` first; otherwise straight to `/develop` (or `/audit` for standards & tooling). The tag drops once the spec is captured.
- **Atomic build tasks live in the spec's `## Build plan`, not here**: the scope carries only the milestone rollup.
- **Status** `planned` → `in-progress` → `done`, plus `existing` (pre workflow) and `dropped` (taken out of scope, kept for history).
- **Approach tag** beside a heading (e.g. `· Facade`) overrides the project default for that feature; no tag = inherits it.
- **Workflow tier tag** beside a heading (e.g. `· Beta`) sets that one feature's rigor above or below the project default; no tag inherits the default.
- **Workflow** (header line) is the project default, what runs after `/develop`: **Prototype** = nothing; **Alpha** = `/check verify`; **Beta** = `/check verify` then `/test`; **GA** = adds a fresh model `/check review` then `/document`. A feature built on an unratified decision (an `Assumed` spec) stays flagged, but that never blocks `done`.
- **Pointer line** (`spec <n> · code in <path>`): the spec link added by `/architect`, the code path by `/develop`.
- **Lane** (`Alif` or `Ayaz`) follows `docs/phases.md`: Alif owns what users see and do, Ayaz owns what moves money, stock and data. **Two key** marks features that need both developers' approval.
