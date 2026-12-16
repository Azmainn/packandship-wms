# Phase 5: Hardening

Safe enough for a real client: reconciliation, alerts, the release scenarios as automated tests, a security pass, a tested restore, and the pilot.

**Exit check:** all release sign off scenarios in `ARCHITECTURE.md` section 13 pass on staging, run by both developers; the pilot client signs off with the owner. · not yet passed

Back to [index](index.md).

### 58. Daily reconciliation report · planned · needs a decision · Ayaz · two key
Provider labels vs local labels, carrier debits vs expected cost, wallet ledger vs Stripe, and unresolved voids and holds, every day.
**Done when:** a clean day shows zero unexplained differences, a seeded mismatch shows up with its references, and stale holds are listed.
- [ ] Design it (spec): `/architect daily reconciliation report`

### 59. Carrier adjustments · planned · needs a decision · Ayaz · two key
Post carrier cost adjustments after purchase as separate ledger entries linked to the label (pass through or absorb per contract), with provider event ID, reason and dispute status. Never recalculate the original markup.
**Done when:** an adjustment creates one auditable entry, the original charge is untouched, and the client statement shows it correctly.
- [ ] Design it (spec): `/architect carrier adjustments`

### 60. Monitoring & alerts · planned · needs a decision · Ayaz
Alerts for failed or unknown labels, stale holds, low client balance, sync failures, dead letter growth and ledger mismatches; structured logs with PII redacted.
**Done when:** each alert fires on a seeded failure, reaches the support owner, and logs contain no secrets or PII.
- [ ] Design it (spec): `/architect monitoring & alerts`

### 61. Release acceptance suite · planned
Every release sign off scenario in `ARCHITECTURE.md` section 13 as an automated test (Playwright and integration), plus role visibility tests per role.
**Done when:** every scenario has a passing test in CI against staging data, and the suite runs as the Phase 5 gate.
- [ ] Build it: `/develop release acceptance suite`

### 62. Security hardening (ASVS Level 2) · planned · needs a decision · two key
Review against OWASP ASVS Level 2 and the Top 10: headers and CSP, CORS to our origin, webhook size limits and replay protection, secret and PII encryption, a security review of money and tenancy code.
**Done when:** the review findings are fixed or accepted in an ADR, and `/security-review` reports no open high findings on money and tenancy paths.
- [ ] Design it (spec): `/architect security hardening`

### 63. Backups, restore test & runbooks · planned · Ayaz
Encrypted daily backups with point in time recovery, a restore actually tested, and runbooks in `docs/runbooks` for restore, unknown labels, stuck batches and failed syncs.
**Done when:** a restore to a fresh database succeeds and is timed, and each runbook has been walked once.
- [ ] Build it: `/develop backups, restore test & runbooks`

### 64. Order grid performance · planned · Beta
Load test the Orders grid at pilot volume and fix indexes or queries until it meets the target.
**Done when:** the order grid loads in under 2 s at p95 with server side pagination at the agreed volume.
- [ ] Build it: `/develop order grid performance`

### 65. Client onboarding & pilot · planned · needs a decision · Alif
A guided onboarding: create client and contract, invite users, connect stores, map SKUs, assign warehouse and return address, choose the markup plan, fund the wallet; then onboard the pilot client.
**Done when:** a new client goes from creation to first Ready to Ship order following the checklist, and the pilot client signs off.
- [ ] Design it (spec): `/architect client onboarding`
