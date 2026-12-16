# Completed tasks

A running log of finished work. Newest first. Each entry links to where the work lives.

## 16 Dec 2026 (Ayaz)

### Shopify dev store: test-order list (#22)
- Posted the list of test orders to make on the dev store: https://github.com/Azmainn/packandship-wms/issues/22#issuecomment-7781052005
- It covers dev store setup (from the Shopify docs, checked 16 Dec 2026), how to place orders by checkout (Bogus Gateway) or as admin drafts, a table of 12 orders and what each one tests, the fake-data rules, and a "done when" check.
- **Still open:** placing the 12 orders, then running the `orders(first: 20)` check. The Shopify box on #22 gets ticked only after that.

### Phase 0 backlog review (#39)
- Reviewed the 21 open issues and posted the findings on #39.
- Findings: slices that need splitting (#29 auth, #47 auto-reload, #52 slice 1); a dependency loop between #4 and #8; gaps (Shopify fulfillment push, SHIPPED → DELIVERED from tracking, Overview dashboard, Phase 2 printer setup and real test shipment); conflicts (`docs/specs` vs `docs/adr`, #33 nav glow vs PR #57); open decisions missing from #19 (`ARCHITECTURE.md` §18 items 4, 6, 7, 8); #5's reorder-level field.
- Banned-terms check on all open issues: pass.
- No boxes were ticked on #39.

### Local repo synced
- The local folder now tracks `origin/main` at `251ed66` (merge of PR #38).

## Waiting on others
- **Calatonship:** vendor account, API token, sandbox, rate card, written permission to resell with markup (#19). To be provided later.
- **Stripe:** test mode keys (#22). To be provided later.
- **Hosting:** dev, staging, production (#22). Not started.
- **Scaffold plan (#27):** waiting for approval. After it merges, add CI checks and protect `main`.
