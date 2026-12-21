# Review, feature 4 data model v0 (PR 76), 2026-12-21

**Reviewed by**: fresh-context reviewer (author on Sonnet 5.5)
**Scope**: 31 files (diff 45fab76..571aa29, merged PR), branch vs main
**Verdict**: Approve with nits

## Summary
Adds the Drizzle schema, forward-only migration 0000, an idempotent seed, AES-256-GCM field encryption with a rotating keyring, per-org HMAC blind indexes, and order-create helpers (order numbers, CSV/manual idempotency). The design is tight: composite tenant FKs, CHECKs, DB-backed uniqueness, AAD-bound ciphertext. No blockers or majors. The ledger rules (money, stock) have no tables in v0, so nothing there to violate. The findings are edge cases. I could not run the Vitest suite here (no Postgres reachable), so this is a static review.

## Minor
### 🟡 Order number uniqueness is not enforced by the database, `packages/db/migrations/0000_data_model_v0.sql` (orders_org_number_idx)
**Problem**: `orders (org_id, number)` is a plain index. AC-7 says PS numbers are unique per org; only the counter guarantees it.
**Why it matters**: A manual insert, a bug, or a Shopify name like `PS-000007` could duplicate a generated number, and nothing would reject it.
**Suggested fix**: In a new forward migration, add a partial unique index on `(org_id, number)` where `source <> 'shopify'` (Shopify names legitimately repeat across stores).

### 🟡 Identical CSV rows without an order id collapse silently, `packages/db/src/orders.ts:csvSourceId`
**Problem**: The fallback id hashes store plus normalized row content. Two genuinely separate identical rows in one file get the same `source_id`, so the second returns `created: false`.
**Why it matters**: A legitimate order can vanish without a trace, which cuts against rule 11 ("never silently discard"). The caller can't tell a repeated import from an in-file duplicate.
**Suggested fix**: Mix the row index within the file into the hash for rows with no own id (re-import of the same file stays stable), or have the import surface an in-file duplicate as a row result.

### 🟡 `source` is not checked against the store's channel, `packages/db/src/orders.ts:createOrderOnce`
**Problem**: `source: "shopify"` can be written to a manual store, or `csv` to a Shopify store. Neither the DB nor the helper checks it.
**Why it matters**: Wrong provenance corrupts the rules for numbering and later sync. It also lets a caller bypass the Shopify-number rule by picking the source.
**Suggested fix**: Verify the source/channel pairing in the helper (shopify to shopify store; csv/manual to manual store), or add a DB trigger or CHECK.

### 🟡 Ciphertext is not bound to its row, `packages/db/src/ship-to.ts:shipToContext`
**Problem**: AAD is `orgId:orders.ship_to.<field>`. A ciphertext copied between two orders of the same org (same field) decrypts fine.
**Why it matters**: A DB-write-capable attacker, or a buggy copy, can swap customer details between orders undetected. The blind indexes would also not match.
**Suggested fix**: Include the order id (or the row's immutable id) in the context. This needs the id before encrypting (generate the UUID in app), so decide it before real data exists. After that it is a breaking change.

### 🟡 Seed bumps `updated_at` and can fail on a pre-existing default warehouse, `packages/db/src/seed.ts:30-45`
**Problem**: The org upsert uses `DO UPDATE SET slug = excluded.slug`, a no-op write that fires `set_updated_at`, so every re-run changes `organizations.updated_at`. Separately, if the org already has a different default warehouse and no `MAIN`, the insert hits the one-default-per-org partial unique index and aborts.
**Why it matters**: The seed is not strictly "changes nothing" on rerun (AC-8 only checks row counts). The second case is an unlikely edge case.
**Suggested fix**: Use `ON CONFLICT DO NOTHING` followed by a select, and set `isDefault` only if the org has no default.

## Nits
- ⚪ `packages/db/src/protection.ts:createDataProtection`, nothing stops `DATA_INDEX_KEY` from equalling an encryption key. Reject key reuse. There is also no rotation path for the index key (it would need a reindex job). Note it in the runbook.
- ⚪ `packages/shared/src/env.ts:dataProtectionEnvSchema`, defined but unused in this PR, and only `min(1)`. Wire it into API/worker boot so a bad key fails at startup, not at the first order.
- ⚪ `packages/db/src/ship-to.ts:shipToSearch.nameWord`, a search word like `o'neil` hashes only `o`. Hash all tokens and AND them, or document it.
- ⚪ `packages/db/src/ship-to.ts:encryptShipTo`, a whitespace-only value is encrypted but gets a null blind index. Treat blank-after-trim as null for both.
- ⚪ `stores` has no CHECK that `manual` stores have no `shop_domain`, and no CHECK that `archived_at` agrees with `status`.

## Strengths
- Key handling is careful: strict 32-byte base64 decoding, kid-tagged keyring with the first key active, and old-key reads after rotation (tested). Errors never include key material or plaintext. AES-GCM uses a fresh 12-byte random IV and an authenticated tag, and the AAD binds org and field.
- Blind indexes are HMAC-SHA256 per org and field (`org:field:value`), so the same value in two orgs differs. Normalizers are shared between write and search, and the single `encryptShipTo` entry point keeps `_enc` and `_bidx` from drifting.
- Migration is solid: composite `(id, client_id, org_id)` FKs, ON DELETE RESTRICT, CHECK-based statuses, partial uniques, and a `db:check` CI step against schema drift.
- `createOrderOnce` takes a per-key advisory lock, so a concurrent importer gets the winner's row. Tenant columns come from the store row, not the caller (rule 9). The counter upsert is row-locked, gap-free, and rolls back with the transaction.
- Seed settings and counter use insert-if-missing, so a re-run does not reset them.

## Test coverage
`schema.test.ts` (651 lines) is structured by AC: tenant column classification, cross-tenant FK rejections, duplicates, conventions, ciphertext at rest, blind-index search, 50 concurrent order numbers, seed idempotency, CSV/manual idempotency, platform tables. `protection.test.ts` covers round trip, IV freshness, AAD mismatch, tamper, rotation, bad keyrings. Untested paths: source/channel mismatch, identical in-file CSV rows, and key reuse between index and encryption keys. Not run by me (no Postgres available).

## Resolution (21 Dec 2026)
- Fixed: partial unique index `orders_org_own_number_key` on `(org_id, number) where source <> 'shopify'` (migration 0003), with a test.
- Open, decide in feature 21 (CSV import spec): identical CSV rows without an order id share a source id (rule 11 says never drop silently; the import must report them). Source vs store channel check and row bound ciphertext (AAD with the row id) go with the order import work, before real data. Seed nits stay open.
