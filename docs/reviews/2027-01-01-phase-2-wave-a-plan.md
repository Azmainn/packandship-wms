# Phase 2 wave A plan: specs 0029, 0030, 0031 and 0032

The moderator (Fable 5.2) wrote this plan on 1 Jan 2027, by reading only. It read branch `docs/phase-2-specs-wave-a` at 452e6d5 and `main` at 2e71d94. It did not check spec 0032, which was written later; section 6 lists what 0032 had to settle. Ayaz's answers are in section 7. The main session saved the plan in shortened form, with the same decisions.

## Verdict

**GO now, as draft PRs.** None of these has a migration:
- 0029 PR 1, the whole PR: the engine, the views and the publish checks.
- 0031 PR 1, its pure part only: build plan step 2 and the shared shapes.
- 0030 PR 1, its Stripe adapter part only: step 3 without the env values and the boot check, plus `topUpFee`.

**NO GO:** everything else. Each PR waits for its migration slot and for 0032 PR 1. See section 3.

Rules for every build:
- One migration is open at a time (ADR 0006 item 9). A schema change can't be built ahead of its slot.
- No Phase 2 code merges before Phase 1's exit check passes.
- Each Phase 2 two key PR waits for Ayaz's approval. "Finishing Phase 1 faster" was for Phase 1 only.

## 1. Conflicts between the specs, and their fixes

| # | Conflict | Fix |
|---|---|---|
| C1 | Two specs could create `platform_settings` | 0032 alone creates it. 0030 adds only its keys. |
| C2 | 0030 still leaves the role names and the database login open | Settled by ADR 0007 item 11 |
| C3 | Nobody owns the rows of the policy table | Owners are listed in the table below |
| C4 | The money views change, but no role holds `platform` until 0032 | 0029 PR 1 owns the views and the `/me` enum. 0032 adds its roles. |
| C5 | No PR owns the `labels.buy` right for `client_admin` | The main session: (a) the rules text now; (b) the policy row after the phase gate, before 0031 PR 2 |
| C6 | The house 3PL has no platform grid | An exempt mark on the organization (Q2) |
| C7 | One account with two modes | Settled by spec 0032: a grant on a house 3PL staff user, and the mode comes from the route |
| C8 | A platform scope is read only, but it must write some rows | 0032 keeps an allow list, and later PRs add to it |
| C9 | The audit actor and rows with no org | Owned by 0032 |
| C10 | Foreign keys for the actor columns | Each spec's own migration adds a plain key to `users (id)` |
| C11 | A buyer's scope must post the 3PL share | Write only for the two label types (Q3) |
| C12 | The rules of `organizations` and `statement_name` | 0032 owns the rules. 0030 grants update on `statement_name` only. |
| C13 | The Stripe webhook arrives before any scope | 0030 reuses the way 0026 PR 1 handles a call before a scope (edit W6) |
| C14 | A tenant could post money that matches nothing | The ledger is tightened in the database (Q4) |
| C15 | Seven SECURITY DEFINER functions in 0030 | Approved (Q5), under edit W9 |
| C16 | Small shared lists and error code prefixes | Edits M3 and P3. 0032 uses its own code prefix. |

**Rows of `packages/domain/src/policy/table.ts`:**

| PR | Rows |
|---|---|
| 0026 PR 1 | `stores.sync`, `exceptions.read` |
| 0032 PR 1 | `PLATFORM_PERMISSIONS`, a separate table: settings, pricing, the list of 3PLs, audit |
| Main session, policy PR (C5 b) | `client_admin` gets `labels.buy` |
| 0030 PR 3 | the wallet and 3PL share actions, tenant and platform |

## 2. Migration order

One migration is open at a time.

| Slot | PR | Waits for |
|---|---|---|
| 0020 | 0026 PR 1 (Phase 1) | #157 merged after the real store check |
| 0021 | 0032 PR 1 | 0020 merged |
| 0022 | 0031 PR 1 | 0021 merged |
| 0023 | 0030 PR 1 | 0022 merged |
| 0024 | 0029 PR 2 | 0023 merged |

These have no migration:
- 0029 PR 1
- 0030 PR 2 to 6
- 0031 PR 2
- 0026 PR 2
- the two rules PRs

## 3. Wave plan

| PR | Verdict | Builder |
|---|---|---|
| 0029 PR 1 | GO | offset 40, branch `phase-2/0029-markup-engine-1` |
| 0031 PR 1, part A | GO | offset 60, branch `phase-2/0031-package-presets-1` |
| 0030 PR 1, part A | GO | offset 60 after 0031 part A, branch `phase-2/0030-wallet-1` |
| Rules text PR (C5 a) | GO | main session |
| 0032 PR 1 | NO GO until 0020 merges | holds 0021 |
| Everything else | NO GO | follows its slot |

**Merge order once Phase 1's exit has passed:**
1. 0029 PR 1
2. 0032 PR 1
3. 0031 PR 1 and the policy row PR
4. 0030 PR 1
5. 0029 PR 2

Later PRs follow their first PRs.

## 4. Files each GO builder may touch

**0029 PR 1**
- Owns: `packages/domain/src/pricing/**`, and its verify file.
- Edits:
  - `packages/domain/src/index.ts` (one line)
  - `policy/visibility.ts` and `policy.test.ts`
  - `packages/shared/src/users.ts` (the money enum only)
  - `apps/api/src/auth/policy.e2e.test.ts` (the two visibility lines)
- Never touches:
  - `table.ts` and `roles.ts`
  - `browser.ts` and its test
  - `packages/db/**`, `apps/worker/**` and `apps/web/**`
  - the rest of `apps/api/**`
  - package files
  - specs

**0031 PR 1, part A**
- Owns: `packages/domain/src/packages/**` and `packages/shared/src/packages.ts`.
- Edits:
  - `packages/domain/src/index.ts`
  - `browser.ts` and `browser.test.ts`
  - `packages/shared/src/index.ts`
- Never touches, until its slot: `packages/db/**`, `apps/**`, `domain/src/skus/**`, the registries and package files.

**0030 PR 1, part A**
- Owns: `packages/integrations/stripe/**` and `packages/domain/src/wallet/**` (`topUpFee`).
- Edits:
  - `pnpm-lock.yaml`
  - `packages/domain/src/index.ts`
  - `browser.ts` and `browser.test.ts`
  - `knip.jsonc` or `pnpm-workspace.yaml`, only if a check needs it
- Never touches: `apps/**`, `packages/db/**`, the registries and other integration packages.
- Read Stripe's docs first (rule 14). Pin the newest version the 3 day rule allows.

## 5. Spec edits

Each edit is FIX (corrects something) or GAP (fills something missing). The main session applies them through the spec writer. Edits marked "now" are also given to the builders directly.

**0029 (markup engine)**
- M1 (FIX, now): the `/me` enum and the server change ship together. The levels are `platform`, `three_pl` and `client_price`. No role maps to `platform` yet.
- M2 (FIX, now): the house 3PL is `house_exempt`, following Q2: a recorded zero, never a block.
- M3 (GAP): `markup_plans` joins the list of nullable `client_id` columns.
- M4 (GAP): weight rules are written in the platform home scope, and the platform layer in a target scope. The audit follows 0032.
- M5 (FIX): `created_by` and `published_by` get a key to `users (id)` in this spec's own migration.
- M6 (FIX): the action is `platform.pricing.manage`, through `PLATFORM_PERMISSIONS`.
- M7 (FIX): migration slot 0024.

**0030 (wallet)**
- W1 (FIX): no fallback `platform_settings` table. 0030 adds its nine keys.
- W2 (FIX): the role names and the database login are settled.
- W3 (FIX): `platform.settings.manage` belongs to 0032.
- W4 (FIX): each PR lists its own audit actions, events, jobs and queues.
- W5 (FIX): return URLs use `WEB_ORIGIN`.
- W6 (GAP): the webhook stores the event, then sends the job. Resend events left `received`. Use the pre-scope call from 0026 PR 1.
- W7 (FIX): share entries are write only (Q3).
- W8 (GAP): `carrier_adjustment` needs a platform scope or the system. `void_refund` must match a `label_debit` exactly, checked in the database (Q4).
- W9 (GAP): each of the seven functions is SECURITY DEFINER, has `REVOKE ALL FROM PUBLIC`, allows one login, has a pinned `search_path`, a row cap and a catalog test (Q5).
- W10 (GAP): the user columns get a key to `users (id)`.
- W11 (GAP): `GRANT UPDATE (statement_name)` only. The policy belongs to 0032.
- W12 (GAP): a Billing command creates the wallet when a client is created. The seed and the helpers call it. The nightly job reports any client without a wallet.
- W13 (GAP): the controllers go in `apps/api/src/billing/`.
- W14 (GAP, now): how a browser test reaches the fake Stripe page. The builder proposes it, then stops.
- W15 (GAP): `billing.refund-send` ignores rejected requests.
- W16 (FIX, now): PR 1 step 3 may be built first.
- W17 (FIX): migration slot 0023.
- Also, from spec 0032:
  - use `PLATFORM_PERMISSIONS` and `@CanPlatform`, not role strings
  - the house 3PL's share is posted, but its payout is marked internal
  - the worklist opens one target scope per 3PL
  - nine keys, not ten

**0031 (package presets)**
- P1 (GAP, now): PR 1 is all the server work and PR 2 is `apps/web` only. Step 2 may be built before its slot.
- P2 (GAP): the audit actions and the fields of `package.saved`.
- P3 (GAP): `TABLE_CLASSES`, the list of nullable `client_id` columns, and `SKU_CHANGED_FIELDS`.
- P4 (FIX): the `labels.buy` row arrives with the main session's policy PR.
- P5 (FIX): migration slot 0022.

## 6. What spec 0032 had to settle

Spec 0032 settles these, as written on 1 Jan 2027:
- the names of the platform role and its actions
- the platform scope, with the mode taken from the route
- the house 3PL, with platform members as a grant
- every list of roles, with the six roles unchanged
- the allow list for writes
- the audit
- `platform_settings`
- the exempt mark
- the rules of `organizations`
- a contact list of platform people
- one migration with its own code prefix

## 7. Questions and Ayaz's answers (1 Jan 2027)

| # | Question | Answer |
|---|---|---|
| Q1 | May Phase 2 builds start now as draft PRs, merging nothing before Phase 1's exit? | Yes ("let's lock in and do everything tonight") |
| Q2 | How is the house 3PL's zero platform markup recorded? | An exempt mark on the organization, recorded as `house_exempt` on each label |
| Q3 | May a buyer's scope post the 3PL share, write only? | Yes |
| Q4 | Should the wallet ledger be tightened in the database? | Yes |
| Q5 | Seven SECURITY DEFINER functions in 0030 | All approved, under edit W9 |
| Q6 | Keep one open migration at a time? | Kept; not asked |
