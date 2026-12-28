# CLAUDE.md: OMS-first WMS (multi-client 3PL)

Full design: `ARCHITECTURE.md` (v3; founder decisions of 15 Dec 2026 are in `docs/adr/0001-dispatch-prepaid-sku-view-design.md` and `docs/adr/0002-shipped-at-label-purchase-calatonship.md`). Source of truth for scope and workflow: `docs/Blueprint_OMS_WMS.pdf`; read its Markdown copy, `docs/blueprint.md`, instead of the PDF (the PDF wins if they differ). Read both before starting any task. If they disagree, stop and ask.

**Start every session with `docs/handoff.md`:** how we work now, where things stand and what is next, on any device.

- How we work: `docs/workflow.md`
- Phases and who owns what: `docs/phases.md`

## How to work
- Plan first (plan mode) for each task, then build in thin vertical slices: schema, domain logic, API, UI, tests.
- Follow the phases in `ARCHITECTURE.md` section 17. Do not start a phase before the previous exit criteria pass. One exception: Phase 1 started on 25 Dec 2026 with the Phase 0 items in ADR 0006 still open; no Phase 1 feature merges before step 17 of the staging check passes.
- If the spec is silent or conflicts with the task, ask. Record decisions in `docs/adr/NNNN-title.md`.
- Commit small and often. Never commit secrets or `.env` files.
- Run typecheck, lint and tests before saying a task is done, and show the results.

## Autopilot loop (mandatory, no slash commands needed)
The owner does not type skill commands. For any feature or fix (from the spec, when one is owed, through to the report), the agent runs every step below itself, in order, in the same session, and reports only once all of them are done. Skipping a step needs the owner's explicit say so.

**Since 27 Dec 2026 (Ayaz; ADR 0006, "How agents work"):** save tokens. Fable advises and reviews only risky PRs (stock, money, sign in, tenant isolation, worker, migrations), Opus and Sonnet build, small PRs merge on green CI without a separate review, and no agent waits on standby. PRs are combined, specs are short, and a two key PR may merge without asking when it meets every condition in ADR 0006, "Finishing Phase 1 faster". Where the text below asks for more, this wins.

Models (owner, 21 Dec 2026; builder moved to Opus 5.6 on 22 Dec 2026): the main session stays on Opus 5.6 for building, tests and fixes. Specs and reviews run on Fable 5.2 through the project agents in `.claude/agents/`, which set the model themselves, so nobody switches models by hand. When you call them, pass no `model` override. Never Sonnet or a smaller model for either job. In Phase 1 the main session may hand builds to up to 3 `builder` agents (Opus 5.6, one spec and one git worktree each), and the `moderator` agent (Fable 5.2) checks specs against each other, file ownership and migration order (Ayaz, 25 Dec 2026, ADR 0006). The main session still launches every agent, asks the owner, opens the PRs and merges. If Fable can't run (no credits, blocked by `availableModels`, the agent not loaded), say so in the spec or review file and in the report, and fall back to a fresh Opus subagent given the same agent file; never let a fallback pass silently.

0. Spec, when the feature has no approved spec or a load bearing decision is unmade: the `spec-writer` agent (Fable 5.2) does the `/architect` job. Call it with `phase: questions`, ask the owner its ASK list (one decision card each, its recommendation marked), and call `phase: questions` again with every earlier round and answer until it says `ready to write` (the last round shows the assembled data model for the owner to confirm when tables change). Then call it with `phase: write`, passing its whole `questions` return (path, mode, operation, RECOMMEND calls) plus the owner's answers and overrides, because each call starts fresh. Then run the architect skill's `internal/after-subagent.md` steps yourself: offer the cross check (recommend another model, a fresh Opus subagent, at GA or Beta), show the spec for confirmation, set the status line for a standalone spec, and link the scope row. Wait for the owner's go. Spec decisions are the only thing that waits for the owner.
1. `/develop` builds to the approved spec.
2. `/check verify`: drive the running app (`pnpm e2e` with `E2E_KEEP=1`, curl, live SQL), keep an evidence ledger per acceptance criterion, write `docs/reviews/<date>-<feature>-verify.md`, tick `Verify it`.
3. `/test`: add the missing tests the verify and review found; `pnpm run ci` and `pnpm e2e` green.
4. `/check review` by the `reviewer` agent: Fable 5.2 in a fresh context with no build context (never Sonnet or a smaller model; owner, 21 Dec 2026). Skip the skill's author model question and contrast table; always spawn `reviewer`. Findings in `docs/reviews/<date>-<feature>.md`; fix every blocker and major, fix or record each minor; tick `Review it`.
5. `/document` (PR body, CHANGELOG) then `/sync` (AGENTS.md, scope, stale specs).
6. Open the PR, watch it, answer every Greptile and CI finding. Merge when Greptile scores 5/5 and CI is green (owner's rule, 21 Dec 2026). In Phase 1 a two key PR (one that touches a path `.github/CODEOWNERS` names below its catch all line, or the rules agents follow: `CLAUDE.md`, `AGENTS.md`, `.claude/`) also waits for Ayaz and Alif, except a test only PR that meets every condition in ADR 0006 item 8 (ADR 0006). Until Phase 1 is documented Ayaz's approval is enough, and the PR goes on Alif's list there (Ayaz, 26 Dec 2026).
7. Report to the owner: what shipped, the verify and review verdicts, what is still open.

## Stack
TypeScript (strict), pnpm monorepo, PostgreSQL + Drizzle, NestJS API (one modular application), Next.js web, pg-boss jobs on Postgres + Postgres outbox (no Redis; ADR 0003), Zod everywhere, Stripe (wallet top-ups), Calatonship as the shipping provider behind the `ShippingProvider` adapter (Shippo not used for now), Vitest + Testcontainers + Playwright.

## Module ownership
OMS owns the order lifecycle. WMS owns physical stock. Shipping owns packages and labels. Billing owns money. Modules talk only through commands and persisted events (outbox). Never write into another module's tables.

## Rules that must never be broken
1. **Stock is a ledger.** Never overwrite a quantity. Insert a movement and update the balance in the same transaction with row locks. Reservations are separate from on-hand. No negative stock. Scans carry a `scan_id` so repeats never double-post.
2. **Money is a ledger.** Wallet entries are append-only, unique by business event, in integer cents. Available = posted credits − posted debits − active holds. Never recompute or rewrite a past charge. **All clients are prepaid:** no credit, no postpaid, no payment-waiting state; a purchase the wallet can't cover is blocked before any hold.
3. **Order status changes only through the domain `transition()` function**, with an `order_events` row in the same transaction. Never let an external storefront status drive an internal state.
4. **Statuses:** NEW → READY_TO_SHIP → PROCESSING → SHIPPED → DELIVERED, plus exception states (ON_HOLD, AWAITING_STOCK, CANCELLED, PARTIALLY_SHIPPED, RETURN_IN_PROGRESS). **Buying a label sets `SHIPPED`** in the same transaction that stores the label, posts the debit, issues the stock once and queues the channel fulfillment. Dispatch (scan, SCAN form, handoff) is tracked per package, never as an order status; the UI calls shipped packages not yet handed off "Ready to dispatch". A void before handoff (label on no active SCAN form) reverses all of it once: back to READY_TO_SHIP, stock returned, wallet refunded, channel fulfillment cancelled or updated. Holds and cancels write an `order_notes` row with the reason. After handoff use an RMA, never "unship"; never erase the original shipment.
5. **Label purchase is an idempotent saga:** claim → authorize wallet hold → persist `label_attempt` BEFORE calling the provider → confirm (store label, post debit, release hold, set SHIPPED, issue stock, outbox event) → print the stored file → dispatch. On a timeout mark the attempt `unknown`, keep funds held, and reconcile with the provider. **Never blindly buy again.** One active label per package. Reprint never buys a new label. Failed rows release their hold and retry only after fresh validation.
6. **Batches:** regular (manual selection) and SKU group (from the Orders "By SKU" view; there is no Express tab) both claim orders in ONE transaction that checks expected order versions and row counts. SKU-group key = `client_id + warehouse_id + item signature + package profile + required service/handling`; exclude holds, backorders, active batches and labeled lines; no mixed-SKU orders unless a fixed kit signature matches. Max 100 orders per batch (configurable). Each row's result persists independently.
7. **Pricing:** deterministic pure function in `packages/domain`. `markup = max(min_markup, flat_cents + round(base × percent))`; price = base + markup + disclosed fees. Rules are set per carrier service by zone × weight band (a grid), not one percent per carrier; each cell has a percent and a dollar amount. Never assume a zone or silently apply zero markup; block the quote or use an approved fallback. Reject ambiguous rule overlaps at publish. Freeze rule version, inputs, base cost and price at purchase.
8. **Visibility:** warehouse users never see carrier cost, markup or margin (only `admin`/`finance`). Client users see only their own data, client prices and invoice lines. Mask PII for roles without need.
9. **Tenant isolation:** every tenant table has `org_id` (and `client_id` where client-owned) with Postgres RLS. The app connects as a non-owner role and sets scope per transaction. Never trust client-supplied tenant IDs, prices or client IDs from the UI.
10. **Validate every boundary with Zod.** Parameterized queries only. Authorize every operation on the server with the central deny-by-default policy.
11. **Webhooks and imports:** verify signatures on the raw body, store the raw event reference, dedupe by unique event/source ID, return fast, process in the worker. Never silently discard invalid CSV rows.
12. **Secrets** only in the environment/secret manager; encrypt integration credentials and PII at rest; signed expiring URLs for labels; never log secrets or PII. Stripe hosted UI only; never touch card data.
13. **Migrations** are forward-only SQL, reviewed by a human, never run on production without a fresh backup.
14. **Do not invent third-party API endpoints.** Read the official Shopify, Stripe and carrier docs first, and code against our adapter interfaces.
15. **Do not enable live bulk label buying** until wallet and unknown-outcome recovery are tested.
16. **Dispatch and SCAN forms:** scan every package before it goes on a SCAN form; a repeat scan counts once; only scanned labels go on the form; a label can be on one active form only and can't be voided while on it. Create the form through the same Calatonship vendor account that sold the labels, behind the `ShippingProvider` adapter. Handoff records the time on the packages; it changes no order status or stock.

## Conventions
- UUID keys; `timestamptz` UTC; money as integer cents + currency (USD); ounces and inches stored as decimals (convert to lb/oz only for display); percentages as basis points.
- Business logic in `packages/domain` (pure, no I/O). Controllers stay thin.
- Errors `{ code, message, details? }`. Commands that change money or stock take a request/idempotency key.
- Every feature ships with tests: unit for domain code, integration for anything touching the database, e2e for the main flows. Add tenant-isolation and role-visibility tests for every new endpoint. The release scenarios in `ARCHITECTURE.md` section 13 are the minimum sign-off.
- UI: stable left nav, hide features a role can't use, default queue Ready to Ship, one primary action per screen, 44 px scan targets, server-side pagination.
- Look: follow `ARCHITECTURE.md` section 15 ("New light", spec 0011). Light by default, monochrome: one framed white work panel (12 px corners, a thin line, no shadow) on a `#f8f8f8` ground, grey labels, pill buttons, tabs and tags with hairline edges, thin lines, Inter, 13 px interface text. One accent `#1F5EFF` used sparingly (main button, selection, focus, progress) and no other colour for decoration (no tinted status pills, no colour per client); the active nav item is a neutral grey fill, not blue. Fields keep an edge that reaches 3 to 1. No gradients, glows or coloured shadows, with one exception: the main button has a slight top to bottom shade of the blue, a light top edge, a firm lower edge and a small neutral drop shadow, and sinks 1 px when pressed (owner, 23 Dec 2026). Icons: Phosphor, Light weight (Regular at most for the active item); not Lucide. Notifications: Sonner toasts only. Show the essentials first, the rest one click away.

## Definition of done
Typecheck, lint, tests and migration check pass in CI. Isolation, role and visibility tests exist for new endpoints. Audit log and events written for business changes. Deployed to staging and checked by a human.

## Scope guard
MVP = Shopify + manual/CSV orders, multi-client tenancy, regular and SKU-batch fulfillment, order notes, stock and reservation, receiving, pick/pack, dispatch with USPS SCAN forms, returns, rate shopping, labels and voids, markup, prepaid wallet, service billing, client portal essentials. US domestic parcel, one warehouse (data model supports more). Do NOT build: other channels, postpaid invoicing, multi-warehouse routing, EDI/POS, lot/serial scanning, international customs, carrier claims, accounting integrations, combine-orders. Keep adapter interfaces ready for them.
