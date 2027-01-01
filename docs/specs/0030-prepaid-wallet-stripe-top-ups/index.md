# 0030. Prepaid wallet and Stripe top ups

**Date**: 2027-01-01
**Status**: Accepted (Ayaz, 1 Jan 2027)

## Summary

Every client pays for postage in advance. This spec adds one wallet per client, kept as a ledger (a list of money entries that is only ever added to), and lets a client add money through Stripe's own payment page. The balance goes up only when Stripe tells our server, with a signed message, that the payment arrived. The spec also covers what the platform owes each 3PL per label, refunds of unused balance, chargebacks, and the few things only the platform may do by hand. For building, it means ten new tables in one migration, one writer per ledger, a Stripe adapter with a fake, a webhook route, five worker jobs and the Billing screens.

**Owner basis (Ayaz, 31 Dec 2026 and 1 Jan 2027, ADR 0007)**:
- The platform (Pack and Ship) holds all wallet money in its own Stripe account. One USD wallet per client. Service fees are not in this wallet.
- The client pays a card fee that the platform sets (a percent plus a fixed amount). It starts at 0 and is turned on after the lawyer clears it.
- A top up is any amount from $25 up. A ceiling per top up and per 24 hours are optional platform settings, empty at first.
- Minimum balance is a warning only, $25 by default.
- A client admin may tick a box to save the card. Nothing is ever charged by itself in this spec.
- A client admin may ask for unused balance back. The platform alone decides. Only money paid in by top up can come out, newest top up first. The matching share of the fee goes back too, unless the platform turns that off.
- A chargeback debits the wallet (it may go below zero) and freezes it until a platform person lifts it.
- The 3PL's share is paid monthly by bank transfer. One statement per calendar month, due in a number of days the platform sets (15 by default).
- Only platform finance corrects a balance by hand, with a reason and a note.
- A void gives everything back (spec 0029).
- Test mode only. The tables were confirmed as shown here.

Scope row: 29 in `docs/scope/shipping.md`. Build approach: Tracer Bullet. Tier: GA. Two key (wallet, billing, `packages/db/`, a migration, one new column on `organizations`). Phase 2: nothing merges before Phase 1's exit check passes (ADR 0007 item 10).

**Depends on**:
- **Spec 0032** (platform role and finance screen shell): the roles (written here as `platform_admin` and `platform_finance`, to be confirmed), the platform scope in `Database.withScope` with one target org, the SQL check `app.is_platform()`, the audit of platform reads, the `platform_settings` table and the platform screen shell. If 0032 has not landed when this migration is written, this migration creates `platform_settings`.
- **Spec 0029** (markup engine): the price snapshot and `reversalOf(snapshot)`.
- **Migration number**: the next free one at build time, after the migrations of 0032 and 0029. The moderator sets it.

## Requirements

**User stories**:
- As a client admin, I want to add money to my wallet and see every entry, so that my labels can be bought without delay.
- As a 3PL's admin or finance user, I want to see each client's balance and what the platform owes me, so that I can plan and check my payout.
- As the platform owner, I want every cent to be traceable, a top up to count exactly once, and nobody but me to create money.
- As the builder of label purchase, recovery and void, I want a few wallet commands that are safe to repeat.

**Acceptance criteria**:

Ledger and balance
- **AC-1 (one wallet)**: Every client has exactly one USD wallet. It is made in the transaction that creates the client, and the migration makes one for every client that exists.
- **AC-2 (insert only)**: As `pns_app`, an `UPDATE`, `DELETE` or `TRUNCATE` on `wallet_ledger` or `partner_ledger` is refused. A second entry with the same `event_key` is never written: the writer returns the first one.
- **AC-3 (balance)**: After every transaction `wallets.posted_cents` equals the sum of the wallet's entries and `held_cents` the sum of its active holds. Available = posted minus held. A nightly job reports any difference and changes nothing.
- **AC-4 (a buy must fit)**: `authorizeHold` succeeds only when available is at least the amount. Otherwise it returns `INSUFFICIENT_FUNDS` with `shortByCents` and writes nothing. Of two holds taken at the same moment that together exceed the balance, only what fits is authorized; a database guard (`WL002`) holds this whatever code runs.
- **AC-5 (hold life)**: `captureHold` posts one `label_debit` for the snapshot's client price, which must equal the hold, and ends the hold as `captured`. `releaseHold` ends it as `released`. Both are safe to repeat. A hold never ends by time; the nightly job lists holds older than 24 hours.
- **AC-6 (3PL share)**: `captureHold` also posts one `label_share` entry of the snapshot's `threePlMarkupCents` to `partner_ledger`, in the same transaction. A share of 0 posts nothing.
- **AC-7 (void)**: `postVoidRefund` posts one `void_refund` of `reversalOf(snapshot).clientRefundCents` and one `label_share_reversal` of minus `threePlOwedCents`, in one transaction, once, however often it is called. It is refused (`NO_DEBIT_TO_REVERSE`) when the label has no debit. The credit is spendable at once.

Top ups
- **AC-8 (amount rules)**: A top up is a whole number of cents, at least `topup_min_cents` (2500). It is refused above `topup_max_cents` when that is set, and when the wallet's top ups of the last 24 hours (open, processing or paid) plus this one would pass `topup_daily_max_cents` when that is set. A frozen wallet or an archived client is refused.
- **AC-9 (fee)**: Fee = `amount × card_fee_bp ÷ 10,000`, rounded half up, plus `card_fee_fixed_cents`. The fee and both settings are stored on the top up and never change. The client sees the fee and the total before leaving our screen, and as its own line on Stripe's page. The wallet is credited the amount only. With both settings 0 there is no fee line.
- **AC-10 (Stripe's page)**: The server creates a Stripe hosted Checkout Session (Stripe's own payment page) and answers with its address. No card number, expiry or security code is ever typed into, sent through, stored in or logged by our apps. The same `Idempotency-Key` returns the same top up and page. One user may start at most 10 top ups in 10 minutes (`429` after that).
- **AC-11 (credited once)**: A wallet is credited only by a worker job, from a signed Stripe event or from the check of AC-15. One top up gives exactly one `top_up` entry, even when Stripe sends the event again, sends both success events, or the event and the check run at the same moment. The return page and the browser never credit.
- **AC-12 (only a paid, matching payment)**: The credit needs `payment_status` `paid`, `amount_total` equal to the stored total, currency `usd` and `livemode` false. A mismatch credits nothing, ends the event as `dead` with `AMOUNT_MISMATCH` and puts it on the platform work list.
- **AC-13 (other outcomes)**: A session that completes unpaid (a delayed payment method) sets the top up to `processing`; it is credited when `checkout.session.async_payment_succeeded` arrives and becomes `failed` on `checkout.session.async_payment_failed`. `checkout.session.expired` sets `expired`.
- **AC-14 (webhook)**: `POST /api/hooks/stripe` is public. It checks Stripe's signature on the raw body with a 5 minute tolerance. A wrong or missing signature answers `400` and stores nothing. A valid event is stored once by its Stripe event id (a repeat answers `200` and does nothing more), a job is queued, and the route answers before any wallet work. A type we do not handle ends as `skipped`. The payload is stored encrypted, emptied after 30 days and never logged.
- **AC-15 (lost webhook)**: Every 5 minutes a job asks Stripe about each top up that has been `open` or `processing` for more than 15 minutes and applies the answer through the same function as the webhook. A top up that never got a Stripe session is set to `cancelled` after one hour.
- **AC-16 (return page)**: After paying, the client lands on a page that shows "Payment received, adding it to your balance" until the top up is `paid`, then the new balance. A failed or expired top up says so and offers to try again.
- **AC-17 (saved card)**: Only a `client_admin` can ask to save the payment method; the flag from anyone else is refused (`422 SAVE_NOT_ALLOWED`). With the flag, the session is created with `setup_future_usage` `off_session`. Nothing in this spec charges a saved method. "Remove saved payment method" detaches every method of the wallet's Stripe customer.
- **AC-18 (name on the statement)**: When the 3PL has a `statement_name`, it is sent as the card statement suffix. Without one, no suffix is sent.
- **AC-19 (test mode only)**: The API refuses to start with a Stripe key that is not a test key. An event with `livemode` true is stored as `skipped` and never processed.

Warning, disputes and freeze
- **AC-20 (low balance)**: When available falls below the wallet's threshold, the wallet is marked and the client's admins get one email. The mark clears when available is at or above the threshold again, so the next fall sends one more. Nothing is blocked. The threshold starts at `low_balance_default_cents` and an admin, finance user or client admin can change it.
- **AC-21 (chargeback)**: The first time a dispute on a top up is seen with a status that does not start with `warning_`, the wallet is debited once (`dispute_debit`), frozen with reason `dispute`, and the 3PL's admins and platform finance are told. The debit is the lower of the disputed amount and what that top up still holds (`amount_cents` minus `refunded_cents` minus earlier dispute debits); the wallet may go below zero. An inquiry (`warning_` status) debits nothing. The first time the dispute is seen as `won`, one `dispute_reversal` credits the debit back; the freeze stays. Events in any order and any number give the same result.
- **AC-22 (frozen)**: A frozen wallet refuses new holds, top ups, refund requests and refund approvals (`WALLET_FROZEN`). Capture, release and void refund still work. Only a platform scope can lift a freeze or freeze by hand; a database guard (`WL001`) refuses anyone else.
- **AC-23 (below zero)**: A label purchase never takes a wallet below zero. A dispute, an adjustment or a carrier adjustment may. While available is below zero every new hold fails.

Refunds of unused balance
- **AC-24 (request)**: A `client_admin` asks for an amount of at least 1 cent and at most the refundable amount: the lower of available and the sum, over eligible top ups, of `amount_cents` minus `refunded_cents`. A top up is eligible when it is `paid` and has no dispute other than a `won` or `warning_closed` one. A wallet has at most one open request. The amount is put on hold at once. The client can cancel while it is `requested`, which releases the hold. A platform user can open a request for a wallet too (needed for an archived client).
- **AC-25 (decision)**: Only a platform user decides. A rejection needs a note and releases the hold. An approval splits the amount over eligible top ups, newest first, into parts, posts one `refund_out` debit for the whole amount from the hold, and raises each top up's `refunded_cents`. If the amount can no longer be covered, the approval is refused (`AMOUNT_NO_LONGER_REFUNDABLE`). The client's admins are told of either decision, and the 3PL's admins of an approval.
- **AC-26 (fee share)**: With `refund_fee_share_enabled` on (the default), each part also returns `part amount × fee ÷ top up amount`, rounded half up, never more than the fee not yet returned; a part that returns the last of a top up's amount returns all the fee that is left. With the setting off, no fee is returned.
- **AC-27 (sending)**: Each part becomes one Stripe refund of its amount plus its fee share, against that top up's payment. The part row exists before Stripe is called, the call carries the part's own idempotency key, and a timeout is tried again with the same key. No part is ever refunded twice.
- **AC-28 (refund outcome)**: Stripe's refund events set each part's status. A part that fails or is cancelled posts one `refund_out_reversal` credit of its amount, lowers the top up's refunded amounts again and goes on the platform work list. The request ends `succeeded`, `partly_failed` or `failed` from its parts.

Platform by hand
- **AC-29 (adjustment)**: Only a platform user can post an `adjustment`, with a sign, a reason code (`goodwill`, `correction`, `carrier_adjustment`, `fraud_recovery`, `other`) and a note. The command is safe to repeat by its key. When `adjustment_second_approval_over_cents` is set, an amount above it is refused (`SECOND_APPROVAL_REQUIRED`). A 3PL's whole org scope can't insert an `adjustment` or a `refund_out` entry; the database refuses it.

3PL share
- **AC-30 (statement)**: For an org and a month, the statement shows the opening balance, the label shares (sum and count), the reversals, the payouts and adjustments written in that month, the closing balance, what has been paid for that month and the due date (first day of the next month plus `payout_due_days`). An entry's month is set when it is written, in `platform_timezone`, so the numbers of a past month never change. A void after the month closed is a minus line in the month it happens.
- **AC-31 (payout)**: A platform user records a payout: the month it pays, the amount, the date paid and the bank reference. It posts one `payout` entry and is refused above the total owed (`AMOUNT_ABOVE_OWED`). No 3PL bank details are stored.

Access, records and screens
- **AC-32 (tenant isolation)**: Tests show, as the app login: another org reads and writes no row of any table here; a client user reads only its own clients' wallet tables and no row of `partner_ledger` or `partner_payouts`; a 3PL's whole org scope reads all of them for its org; a platform scope reads them for its target org; nobody can delete; no scope of a signed in user can read or change `stripe_events`, or insert a `top_up`, `dispute_debit`, `dispute_reversal` or `refund_out_reversal` entry.
- **AC-33 (roles and money fields)**: The routes carry the actions in "Security model". A supervisor or operator gets `403` on every wallet route. Wallet answers hold client price amounts only, never a carrier cost or a markup. The 3PL share is returned only to the 3PL's admin and finance and to the platform. An adjustment's note is returned only to the platform.
- **AC-34 (audit and events)**: Every command here writes one audit row in its transaction (ids, enums, counts and booleans only, no amounts), and the events in "Events" are emitted with it. A debit or void refund posted for a label is audited by the purchase and void specs.
- **AC-35 (settings)**: The ten keys in "Settings" exist with their defaults. A change applies from the next top up, request or statement read; stored top ups and entries keep what they froze.
- **AC-36 (screens)**: Billing shows, per client: available, held and spent this month; pending lines (a top up on its way, an open refund request); banners for frozen, below zero and low balance; Add funds as the one main action; the transactions list, paged newest first, with a type filter; for the 3PL's admin and finance, the share statement by month. The platform pages show a 3PL's wallets, one wallet with Adjust, Freeze and Lift, the work list, the refund decisions, the 3PL statement with Record payout, and the 3PL's statement name. Every state (loading, empty, error) is drawn.

## Decision

**Chosen option**: Option 1: our own ledger in Postgres, money in through Stripe hosted Checkout, credited from the signed webhook.

The wallet and the amount owed to each 3PL are two insert only ledgers owned by the Billing module; Stripe is only the way money comes in and goes back.

**Implementation skills**: `stripe-best-practices` (`stripe/ai`, `.claude/skills/stripe-best-practices/`) for Checkout, webhooks, keys and saved methods · `supabase-postgres-best-practices` (`.claude/skills/supabase-postgres-best-practices/`) for policies, locks and indexes · `nestjs-testing` (`.claude/skills/nestjs-testing/`) for the integration tests.

## Rationale

Reasoning, the options, the calls with their runner ups and the Stripe sources: see [rationale.md](rationale.md).

## Feature design

### Data model (one migration; confirmed by Ayaz, 1 Jan 2027)

Money is `bigint` cents with `currency` (`USD`). Class is the one used by `TABLE_CLASSES` in `packages/db/src/schema.test.ts`.

**`wallets`** (class `client`)

| Column | Rule |
| --- | --- |
| `id` | primary key |
| `org_id`, `client_id` | required; composite foreign key to `clients`; unique `(client_id, currency)`; unique `(id, client_id, org_id)` |
| `currency` | required, `USD` |
| `posted_cents` | required, default 0, may be below zero; written only by the ledger trigger |
| `held_cents` | required, default 0, check `>= 0`; written only by the hold trigger |
| `low_balance_threshold_cents` | required, check `>= 0`; starts at `low_balance_default_cents` |
| `low_balance_notified_at` | optional; set while the wallet is below its threshold |
| `frozen_at`, `frozen_reason`, `frozen_ref` | all set or all empty; reason `dispute` or `platform`; the ref is the dispute row or none |
| `stripe_customer_id` | optional, unique |
| `created_at`, `updated_at` | |

**`wallet_ledger`** (class `client`, insert only, `created_at` only)

| Column | Rule |
| --- | --- |
| `id`, `org_id`, `client_id`, `wallet_id` | composite foreign key to `wallets` |
| `event_key` | required, unique |
| `type` | `top_up`, `label_debit`, `void_refund`, `carrier_adjustment`, `adjustment`, `dispute_debit`, `dispute_reversal`, `refund_out`, `refund_out_reversal` |
| `amount_cents` | required, not 0; above 0 for `top_up`, `void_refund`, `dispute_reversal`, `refund_out_reversal`; below 0 for `label_debit`, `dispute_debit`, `refund_out` |
| `balance_after_cents` | filled by the trigger |
| `ref_type`, `ref_id` | what the entry is about: `topup`, `label`, `dispute`, `refund_request`, `refund_part`, or none |
| `reason_code`, `note` | adjustments only; the note is at most 500 characters |
| `actor_user_id` | the scope's user, or none for a job |

Index `(wallet_id, created_at DESC, id DESC)`. `carrier_adjustment` has no writer yet (see Follow-up).

Event keys: `topup:<topup id>` · `label:<label id>:debit` · `label:<label id>:void_refund` · `dispute:<Stripe dispute id>:debit` and `:reversal` · `refund:<request id>:out` · `refundpart:<part id>:reversal` · `adjustment:<idempotency key>`.

**`wallet_holds`** (class `client`): `wallet_id`; `hold_key` (unique: `label_attempt:<id>` or `refund_request:<id>`); `amount_cents` (above 0); `status` (`active`, `captured`, `released`); `purpose` (`label`, `refund`); `ref_type`, `ref_id`; `captured_ledger_id`; `ended_at`. Partial index on `wallet_id` where `active`.

**`wallet_topups`** (class `client`): `wallet_id`; `amount_cents` (at least 100, at most 10,000,000); `fee_cents`, `fee_bp`, `fee_fixed_cents`; `total_cents` (check: amount plus fee); `status` (`created`, `open`, `processing`, `paid`, `failed`, `expired`, `cancelled`); `idempotency_key` (unique per wallet); `stripe_session_id` (unique); `stripe_payment_intent_id` (unique); `stripe_charge_id` (optional, filled when a dispute or refund names it); `save_method_opt_in`; `requested_by`; `expires_at`; `paid_at`; `refunded_cents`, `fee_refunded_cents` (default 0, never above amount and fee); `ledger_id`. This table does the job `ARCHITECTURE.md` section 7 gives to `payments`.

**`wallet_refund_requests`** (class `client`): `wallet_id`; `amount_cents` (above 0); `status` (`requested`, `approved`, `rejected`, `cancelled`, `sending`, `succeeded`, `partly_failed`, `failed`); `requested_by`, `requested_at`, `client_note` (at most 500); `decided_by`, `decided_at`, `decision_note`; `hold_id`; `ledger_id`. Partial unique index: one request per wallet in `requested`, `approved` or `sending`.

**`wallet_refund_parts`** (class `client`): `refund_request_id`; `topup_id`; `amount_cents` (above 0); `fee_refund_cents` (0 or more); `stripe_refund_id` (unique, empty until Stripe answers); `status` (`pending`, `requires_action`, `succeeded`, `failed`, `canceled`; a `pending` part with no Stripe id has not been sent yet); `failure_reason`; `reversal_ledger_id`.

**`wallet_disputes`** (class `client`): `wallet_id`; `topup_id`; `stripe_dispute_id` (unique); `amount_cents`; `wallet_debit_cents` (0 or more); `reason`; `status` (Stripe's text); `opened_at`, `evidence_due_by`, `closed_at`; `debit_ledger_id`, `reversal_ledger_id`.

**`stripe_events`** (class `global`): `stripe_event_id` (unique); `type`; `object_id`; `api_version`; `livemode`; `payload_enc`; `status` (`received`, `done`, `skipped`, `failed`, `dead`); `attempts`; `last_error_code`; `received_at`, `processed_at`.

**`partner_ledger`** (class `org`, insert only, `created_at` only): `org_id`; `event_key` (unique); `type` (`label_share` above 0, `label_share_reversal` below 0, `payout` below 0, `adjustment` not 0); `amount_cents`; `currency`; `period` (date, first day of the month); `client_id` (optional, for reports; add the table to the nullable `client_id` list of `schema.test.ts`); `ref_type`, `ref_id`; `payout_id`; `note`; `actor_user_id`. Index `(org_id, period)`. Event keys: `label:<label id>:share` · `label:<label id>:share_reversal` · `payout:<payout id>` · `adjustment:<idempotency key>`.

**`partner_payouts`** (class `org`): `org_id`; `period`; `amount_cents` (above 0); `method` (`bank_transfer`); `bank_reference` (at most 100); `paid_on`; `recorded_by`; `note`; `ledger_id`.

**`platform_settings`** (class `global`, owned by spec 0032): key and value; see "Settings".

**`organizations.statement_name`** (new column): optional; 2 to 10 characters of `A-Z`, `0-9` and space.

Relationships: client 1:1 wallet. Wallet 1:N entries, holds, top ups, refund requests, disputes. Top up 1:0 or 1 `top_up` entry, 1:N parts, 1:N disputes. Request 1:N parts, 1:1 hold. Org 1:N share entries and payouts. Payout 1:1 entry.

**Database pieces in the same migration**:
- `app.apply_wallet_entry` (trigger on `wallet_ledger`): adds the amount to `posted_cents` and fills `balance_after_cents`.
- `app.apply_wallet_hold` (trigger on `wallet_holds`): keeps `held_cents`; a new active hold that would take available below zero fails with `WL002`.
- `app.wallet_guard` (trigger on `wallets`): setting or clearing a freeze needs `app.is_platform()`, except setting reason `dispute` from a scope with no user; else `WL001`.
- `app.stripe_event_store`, `app.stripe_event_open`, `app.stripe_event_close`: the only way to write or read `stripe_events`; they refuse a scope with a user.
- `app.stripe_target(kind, id)`: finds the org, client and row for a Stripe session, payment, refund or dispute id; refuses a scope with a user.
- `app.wallet_topups_to_check()` and `app.wallet_ledger_differences()`: ids across orgs for the two jobs, run as `pns_relay` like `app.stock_ledger_differences()`.
- `app.wallet_platform_worklist()`: across orgs, for a platform scope only: open refund requests, open disputes, frozen wallets, wallets below zero, dead Stripe events, failed refund parts.
- A wallet for every existing client.

### State transitions

- **Top up**: `created` → `open` → `paid` · `open` → `processing` → `paid` or `failed` · `open` → `expired` · `created` → `cancelled`. Nothing leaves `paid`, `failed`, `expired` or `cancelled`.
- **Hold**: `active` → `captured` or `released`.
- **Refund request**: `requested` → `cancelled`, `rejected` or `approved` → `sending` → `succeeded`, `partly_failed` or `failed`.
- **Refund part**: `pending` → `succeeded`, `failed`, `canceled` or `requires_action` (Stripe's states).
- **Wallet**: not frozen → frozen → not frozen.

### Wallet commands for other specs (`packages/db/src/wallet/`)

Each takes the caller's transaction. Lock order: the order (when the caller holds one), then the wallet row `FOR UPDATE`, then the other rows.

| Command | Key inputs | Result | Key errors |
| --- | --- | --- | --- |
| `authorizeHold` | `clientId`, `holdKey`, `amountCents`, `ref` | the hold | `INSUFFICIENT_FUNDS` (with `shortByCents`), `WALLET_FROZEN`, `HOLD_KEY_REUSED` (same key, other amount) |
| `captureHold` | `holdKey`, `labelId`, the price snapshot | the debit entry, the share entry or none | `HOLD_NOT_ACTIVE`, `HOLD_AMOUNT_MISMATCH` |
| `releaseHold` | `holdKey` | the hold | none (a released hold is returned as is) |
| `postVoidRefund` | `labelId`, the price snapshot | the refund entry, the reversal entry or none | `NO_DEBIT_TO_REVERSE` |

`postWalletEntry` and `postPartnerEntry` are the only code that inserts into the two ledgers. Every command above and below ends in them.

### API surface

Tenant routes (prefix `/api/v1/clients/:id/wallet` unless shown):

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/` | GET | none | `postedCents`, `heldCents`, `availableCents`, `monthToDateCents`, `currency`, `lowBalanceThresholdCents`, `lowBalance`, `frozen` and its reason, `refundableCents`, `limits` (min, max, daily max, fee rule), `pending` (top ups on their way, the open request) | `billing.read` | 404 |
| `/` | PATCH | `lowBalanceThresholdCents` | the wallet | `wallet.settings` | 422 |
| `/entries` | GET | `cursor`, `type` (optional) | page of `id`, `type`, `amountCents`, `balanceAfterCents`, `refType`, `refId`, `reasonCode`, `createdAt` | `billing.read` | 404 |
| `/top-ups` | POST | `amountCents`, `saveMethod` (optional), `Idempotency-Key` | `topUpId`, `checkoutUrl`, `amountCents`, `feeCents`, `totalCents` | `wallet.top_up` | 422 `AMOUNT_BELOW_MIN`, `AMOUNT_ABOVE_MAX`, `DAILY_CAP_REACHED`, `SAVE_NOT_ALLOWED`; 409 `WALLET_FROZEN`, `CLIENT_ARCHIVED`; 429; 502 `PAYMENT_PROVIDER_UNAVAILABLE`; 503 `PAYMENTS_NOT_CONFIGURED` |
| `/top-ups/:topUpId` | GET | none | `status`, `amountCents`, `feeCents`, `totalCents`, `paidAt` | `billing.read` | 404 |
| `/payment-method` | GET | none | `saved` (true or false, asked from Stripe; never a brand or number) | `wallet.payment_method` | 502 |
| `/payment-method` | DELETE | none | 204 | `wallet.payment_method` | 502 |
| `/refund-requests` | GET | `cursor` | page of requests with their parts' statuses | `billing.read` | 404 |
| `/refund-requests` | POST | `amountCents`, `note` (optional), `Idempotency-Key` | the request | `wallet.refund_request` | 422 `AMOUNT_ABOVE_REFUNDABLE`; 409 `REFUND_REQUEST_OPEN`, `WALLET_FROZEN` |
| `/refund-requests/:requestId/cancel` | POST | none | the request | `wallet.refund_request` | 409 `REFUND_NOT_OPEN` |
| `/api/v1/partner/statement` | GET | `period` (`YYYY-MM`) | `openingCents`, `labelShareCents`, `labelCount`, `reversalCents`, `payoutCents`, `adjustmentCents`, `closingCents`, `paidForPeriodCents`, `dueOn` | `partner.read` | 422 |
| `/api/v1/partner/entries` | GET | `period`, `cursor` | page of `type`, `amountCents`, `clientId`, `refType`, `refId`, `createdAt` | `partner.read` | 422 |
| `/api/hooks/stripe` | POST | raw body, `Stripe-Signature` | 200, empty | public, signature | 400 |

Platform routes (prefix `/api/v1/platform`, inside the shell of spec 0032, which may rename the prefix; each runs in a platform scope on the org in the path, and each read is audited by 0032's means):

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/wallet-worklist` | GET | `cursor` | page of `orgId`, `clientId`, `kind`, `refId`, `since` | `platform.wallets.read` | none |
| `/orgs/:orgId/wallets` | GET | `cursor` | page of wallets with balances and freeze | `platform.wallets.read` | 404 |
| `/orgs/:orgId/wallets/:walletId` and `/entries` | GET | as the tenant reads | the same, plus `note` on adjustments | `platform.wallets.read` | 404 |
| `/orgs/:orgId/wallets/:walletId/adjustments` | POST | `amountCents` (signed, not 0), `reasonCode`, `note`, `Idempotency-Key` | the entry | `platform.wallets.adjust` | 422; 409 `SECOND_APPROVAL_REQUIRED` |
| `/orgs/:orgId/wallets/:walletId/freeze`, `/unfreeze` | POST | `note` | the wallet | `platform.wallets.freeze` | 409 `ALREADY_FROZEN`, `NOT_FROZEN` |
| `/orgs/:orgId/wallets/:walletId/refund-requests` | POST | `amountCents`, `note`, `Idempotency-Key` | the request | `platform.refunds.decide` | as the tenant route |
| `/orgs/:orgId/refund-requests/:requestId/approve` | POST | `note` (optional), `Idempotency-Key` | the request with its parts | `platform.refunds.decide` | 409 `REFUND_NOT_OPEN`, `WALLET_FROZEN`, `AMOUNT_NO_LONGER_REFUNDABLE` |
| `/orgs/:orgId/refund-requests/:requestId/reject` | POST | `note` | the request | `platform.refunds.decide` | 409 `REFUND_NOT_OPEN` |
| `/orgs/:orgId/partner/statement`, `/entries` | GET | as the tenant reads | the same | `platform.wallets.read` | 422 |
| `/orgs/:orgId/partner/payouts` | POST | `period`, `amountCents`, `paidOn`, `bankReference`, `note` (optional), `Idempotency-Key` | the payout | `platform.payouts.record` | 422 `AMOUNT_ABOVE_OWED` |
| `/orgs/:orgId/partner/adjustments` | POST | `amountCents` (signed), `note`, `Idempotency-Key` | the entry | `platform.payouts.record` | 422 |
| `/orgs/:orgId/statement-name` | PUT | `statementName` or none | the org | `platform.settings.manage` | 422 |

The ten settings are read and changed through the settings route of spec 0032.

### The Stripe adapter (`packages/integrations/stripe`, `@pns/integrations-stripe`, fake at `/fake`)

A `PaymentProvider` port. Nothing outside this package imports the Stripe library.

| Port method | Stripe call (checked against Stripe's docs) |
| --- | --- |
| `ensureCustomer` | create a Customer: `name` (the client's business name), `metadata` (`wallet_id`); idempotency key `customer:<wallet id>` |
| `createCheckout` | create a Checkout Session: `mode` `payment`; `customer`; `client_reference_id` (the top up id); `metadata[topup_id]`; `line_items` with inline `price_data` (`usd`, "Postage balance", the amount; when the fee is above 0 a second line "Card processing fee"); `success_url` and `cancel_url`; `expires_at` (30 minutes, Stripe's shortest); `payment_intent_data[metadata][topup_id]`; `payment_intent_data[statement_descriptor_suffix]` when there is a statement name; `payment_intent_data[setup_future_usage]` `off_session` only with the opt in; `integration_identifier`; never `payment_method_types`; idempotency key `topup:<topup id>` |
| `getCheckout` | retrieve the Checkout Session |
| `parseEvent` | the library's webhook check of raw body, `Stripe-Signature` and the endpoint secret, tolerance 5 minutes |
| `createRefund` | create a Refund: `payment_intent`, `amount`, `reason` `requested_by_customer`, `metadata[refund_part_id]`; idempotency key `refundpart:<part id>` |
| `hasSavedMethod`, `removeSavedMethods` | list the Customer's PaymentMethods; detach each |

The adapter returns `UNAVAILABLE` (try again) or `REFUSED` (a definite no) and never a raw Stripe error.

Events the webhook is subscribed to (snapshot payloads): `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated`, `refund.created`, `refund.updated`, `refund.failed`, `radar.early_fraud_warning.created`. An early fraud warning only goes on the platform work list.

### Jobs

| Job | When | What |
| --- | --- | --- |
| `billing.stripe-event` | per stored event | finds the target through `app.stripe_target`, opens that org's scope with no user, applies the event; up to 5 tries, then `dead` |
| `billing.topups-reconcile` | every 5 minutes | AC-15 |
| `billing.refund-send` | from `wallet.refund_decided` (approved) | sends each unsent part (AC-27) |
| `billing.notify` | from the events below | the emails of AC-20, AC-21 and AC-25, through the mailer port |
| `billing.nightly` | nightly | ledger check and old holds (reports only); empties event payloads older than 30 days |

### Events (outbox; ids and enums only)

`wallet.entry_posted` (`walletId`, `entryId`, `type`) · `wallet.low_balance` (`walletId`) · `wallet.frozen` (`walletId`, `reason`) · `wallet.unfrozen` (`walletId`) · `wallet.refund_requested` (`requestId`) · `wallet.refund_decided` (`requestId`, `decision`) · `wallet.refund_finished` (`requestId`, `status`) · `partner.entry_posted` (`entryId`, `type`) · `partner.payout_recorded` (`payoutId`).

Audit actions: `wallet.topup_started`, `wallet.credited`, `wallet.threshold_changed`, `wallet.payment_method_removed`, `wallet.adjusted` (`reasonCode`, `direction`), `wallet.frozen` (`reason`), `wallet.unfrozen`, `wallet.dispute_opened`, `wallet.dispute_closed` (`outcome`), `wallet.refund_requested`, `wallet.refund_cancelled`, `wallet.refund_decided` (`decision`, `partCount`), `wallet.refund_part_failed`, `partner.payout_recorded`, `partner.adjusted`, `org.statement_name_changed`.

### Settings (`platform_settings`)

| Key | Default | Allowed |
| --- | --- | --- |
| `topup_min_cents` | 2500 | 100 to 10,000,000 |
| `topup_max_cents` | empty (none) | empty, or from the minimum to 10,000,000 |
| `topup_daily_max_cents` | empty (none) | empty, or from the minimum up |
| `card_fee_bp` | 0 | 0 to 1000 |
| `card_fee_fixed_cents` | 0 | 0 to 1000 |
| `refund_fee_share_enabled` | true | true or false |
| `low_balance_default_cents` | 2500 | 0 to 10,000,000 |
| `payout_due_days` | 15 | 1 to 90 |
| `platform_timezone` | `America/New_York` | an IANA zone name |
| `adjustment_second_approval_over_cents` | empty (none) | empty, or above 0 |

### Value sourcing

| Action | Value | Source |
| --- | --- | --- |
| any tenant route | org, client, user | the session scope and the `:id` in the path, checked by row level security; never a body field |
| wallet read | available | `posted_cents` minus `held_cents` |
| wallet read | `monthToDateCents` | minus the sum of `label_debit` and `void_refund` entries since the first of the month in `platform_timezone` |
| wallet read | `refundableCents` | AC-24, from `wallets` and `wallet_topups` |
| wallet read | `limits` | the four top up and fee settings |
| top up | fee | AC-9, from `card_fee_bp` and `card_fee_fixed_cents` at creation; the screen uses the same pure function (`topUpFee`, exported from `@pns/domain/browser`) and the server's answer wins |
| top up | return and cancel addresses | the web origin the API already holds (`BETTER_AUTH_URL`) plus `/billing/top-ups/<topup id>` and `/billing` |
| top up | customer name sent to Stripe | `clients.name` |
| top up | statement suffix | `organizations.statement_name` |
| top up | who may save the card | the role in the session |
| credit | which top up | `client_reference_id` of the session, looked up through `app.stripe_target`; never trusted for the amount |
| credit | amount | `wallet_topups.amount_cents`; the Stripe total is only compared |
| credit | payment id | `payment_intent` of the session |
| dispute | which top up | the dispute's `payment_intent`; none or unknown ends the event `dead` and on the work list |
| dispute | debit | AC-21, from the dispute's `amount` and the top up row |
| hold | amount | the caller's frozen quote (`clientPriceCents` of the snapshot) |
| capture | debit and share | `clientPriceCents` and `threePlMarkupCents` of the snapshot (spec 0029) |
| void | refund and reversal | `reversalOf(snapshot)` (spec 0029) |
| refund approval | parts | eligible top ups by `paid_at`, newest first |
| refund approval | fee share | AC-26, from the top up's frozen fee and `refund_fee_share_enabled` at approval |
| share entry | `period` | the transaction's `now()` in `platform_timezone` |
| statement | `dueOn` | first day of the next month plus `payout_due_days` |
| statement | `paidForPeriodCents` | sum of `partner_payouts.amount_cents` with that `period` |
| payout | total owed | sum of all `partner_ledger` amounts of the org |
| low balance email | who | active `client_admin` users with that client in scope |
| freeze email | who | the org's active `admin` users, and the platform finance users of spec 0032 |
| label line on the list | order number | not in this spec; `refId` is the label id, and the purchase spec adds the reader |
| a "short by" prompt | amount | `shortByCents` of `authorizeHold`; the prompt itself belongs to the purchase spec, which links to `/billing` |

### Key invariants

- A ledger row is never changed or removed. A correction is a new row.
- One business event gives at most one entry (`event_key`).
- Available = posted minus held, and no hold is granted beyond it.
- A wallet goes up from outside only through a paid Stripe payment. Every other credit is a platform adjustment, a void refund, a won dispute or a failed refund coming back.
- The wallet entry for a label always equals the snapshot's client price, and the share entry its 3PL markup.
- Card data never reaches our systems. We store Stripe ids only.
- A row is written before Stripe is asked to move money, and the call carries that row's key.

### Security model

Row level security is on for every table here, in the same migration.

| Table | `pns_app` may | Read rule | Write rule |
| --- | --- | --- | --- |
| `wallets` | select, insert, update of the threshold, notice, freeze and Stripe customer columns | `org_id = app.org_id() AND app.client_visible(client_id)` | the same; freeze changes pass `app.wallet_guard` |
| `wallet_ledger` | select, insert | as `wallets` | as `wallets`, and the actor is the scope's user; `adjustment` and `refund_out` need `app.is_platform()`; `top_up`, `dispute_debit`, `dispute_reversal` and `refund_out_reversal` need a scope with no user |
| `wallet_holds`, `wallet_topups`, `wallet_refund_requests`, `wallet_refund_parts`, `wallet_disputes` | select, insert, update of the status and result columns | as `wallets` | as `wallets` |
| `partner_ledger` | select, insert | `org_id = app.org_id() AND app.all_clients()` | the same; `payout` and `adjustment` need `app.is_platform()` |
| `partner_payouts` | select, insert | as `partner_ledger` | `app.is_platform()` |
| `stripe_events` | nothing | none | only the three `app.stripe_event_*` functions |
| `platform_settings` | as spec 0032 | everyone | `app.is_platform()` |

No table grants delete or truncate. A platform scope names one target org and all its clients (spec 0032), so the rules above also serve the platform.

Actions (in `packages/domain/src/policy/table.ts`):

| Action | Roles |
| --- | --- |
| `billing.read` (exists) | `admin`, `finance`, `client_admin`, `client_viewer` |
| `wallet.top_up` (exists) | `admin`, `finance`, `client_admin` |
| `wallet.settings` (new) | `admin`, `finance`, `client_admin` |
| `wallet.refund_request` (new) | `client_admin` |
| `wallet.payment_method` (new) | `client_admin` |
| `partner.read` (new) | `admin`, `finance` |
| `platform.wallets.read`, `platform.wallets.adjust`, `platform.wallets.freeze`, `platform.refunds.decide`, `platform.payouts.record`, `platform.settings.manage` (names for spec 0032 to confirm) | `platform_admin`, `platform_finance` |

- Wallet answers pass one output schema for tenant readers: they hold client price amounts only. The platform's schema adds the adjustment note. The share routes answer only at the money level `three_pl` or `platform` (spec 0029).
- Compliance scope: card data stays with Stripe (hosted page only), so our own card data duty is the smallest one. The legal questions of holding prepaid money are in Follow-up and are a gate for live keys, not for this build.
- The webhook route has no session. Its only trust is the signature. It never reads an org or amount from the payload without looking the row up.
- Emails name the client and link to the app. They carry no card data.

### Configuration required

- `STRIPE_SECRET_KEY`: a restricted test key (`rk_test_`), with write on Checkout Sessions, Customers, Refunds and PaymentMethods, and read on PaymentIntents and Disputes. The API refuses to start when it is set and is not a test key.
- `STRIPE_WEBHOOK_SECRET`: the signing secret of the webhook endpoint (`whsec_`).
- Both or neither. With neither, the top up and refund routes answer `503 PAYMENTS_NOT_CONFIGURED`. Staging sets both; add them to `render.yaml`, `render.free.yaml` and the worker's environment.
- By hand in the Stripe test account: the webhook endpoint at the API's public address with the thirteen event types, cards as the only payment method, Stripe's own receipt and refund emails on.
- The Stripe library and its API version: the newest the 3 day rule of `pnpm-workspace.yaml` allows at build time, pinned.

### Critical test scenarios

- A test mode top up of $25 credits 2500 once; the same event sent three times, and both success events, still give one entry, verifies **AC-10**, **AC-11**, **AC-14**.
- The event and the reconcile job run together on one top up: one entry, verifies **AC-11**, **AC-15**.
- A forged signature, a changed body and an old timestamp answer 400 and store nothing, verifies **AC-14**.
- A session paid with another total credits nothing and lands on the work list, verifies **AC-12**.
- Unpaid completion, later success, later failure, and expiry, verifies **AC-13**.
- Two holds at once above the balance: one succeeds, one gets `INSUFFICIENT_FUNDS` with the right `shortByCents`; a raw insert of a hold hits `WL002`, verifies **AC-4**.
- Capture, release, capture again, capture with another amount, verifies **AC-5**, **AC-6**.
- A void twice gives one refund and one reversal, equal to `reversalOf` of cases A and C of spec 0029, verifies **AC-7**.
- Fee maths at 0, at a made up 3% plus 30 cents, and on a half cent; the fee stays after the setting changes, verifies **AC-9**, **AC-35**.
- Below the minimum, above a set ceiling, past a set 24 hour cap, and the 11th start in 10 minutes, verifies **AC-8**, **AC-10**.
- A 3PL admin sending `saveMethod` is refused; a client admin's session carries `off_session`; remove detaches, verifies **AC-17**.
- A top up for a 3PL with a statement name sends the suffix, and one without sends none, verifies **AC-18**.
- A live key stops the boot; a live event is skipped, verifies **AC-19**.
- Balance falls below the threshold twice with a recovery between: two emails, verifies **AC-20**.
- A dispute as created then closed won, as closed won then created, and as an inquiry only, verifies **AC-21**.
- A frozen wallet refuses a hold and a top up and still captures; a 3PL scope's update of `frozen_at` hits `WL001`, verifies **AC-22**, **AC-23**.
- A request above the refundable amount, a second open request, a cancel, verifies **AC-24**.
- An approval over two top ups splits newest first with the fee shares, with the setting on and off, verifies **AC-25**, **AC-26**.
- Stripe times out on a part, the retry uses the same key; a failed part posts one reversal, verifies **AC-27**, **AC-28**.
- An adjustment by a 3PL scope is refused by the database; above the set limit it is refused, verifies **AC-29**.
- Shares in two months, a void in the second month, a payout: both statements, and the first never changes, verifies **AC-30**, **AC-31**.
- The isolation cases of AC-32 as `pns_app`; each role against each route; the keys of every answer, verifies **AC-1**, **AC-2**, **AC-3**, **AC-32**, **AC-33**.
- Every command writes its audit row and event with allowed keys only, verifies **AC-34**.
- The Billing page and the return page in Playwright with the fake provider, with axe, verifies **AC-16**, **AC-36**.

## Build plan

Six PRs, all two key, all after spec 0032's scope piece and spec 0029's snapshot schema. The first proves the whole thread: pay in test mode, see the balance rise once.

PR 1, the thread
1. The migration: all tables, triggers, guards, functions, policies, grants, the wallet per client, `statement_name`; the schema files, `TABLE_CLASSES`, the catalog test, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-32**.
2. `postWalletEntry`, the wallet made with a new client, and the wallet read, satisfies **AC-1**, **AC-2**, **AC-3**.
3. `packages/integrations/stripe` with the port, the adapter and the fake; the two environment values and the boot check, satisfies **AC-10**, **AC-19**.
4. Start a top up (amount rule for the minimum only), the webhook route, `stripe_events`, the `billing.stripe-event` job for the four Checkout events, satisfies **AC-10**, **AC-11**, **AC-12**, **AC-13**, **AC-14**.
5. The Wallet tab with the balance and Add funds, and the return page, satisfies **AC-16**, **AC-36**.

PR 2, holds and labels
6. `authorizeHold`, `captureHold`, `releaseHold`, `postVoidRefund`, `postPartnerEntry`, with the concurrency tests, satisfies **AC-4**, **AC-5**, **AC-6**, **AC-7**, **AC-23**.
7. `billing.topups-reconcile` and `billing.nightly`, satisfies **AC-3**, **AC-5**, **AC-14**, **AC-15**.

PR 3, rules and the full screen
8. The settings keys, the fee, the ceilings and the rate limit, satisfies **AC-8**, **AC-9**, **AC-10**, **AC-35**.
9. The saved card opt in, its two routes, and the statement suffix with its platform route, satisfies **AC-17**, **AC-18**.
10. The low balance mark, the threshold change and `billing.notify`, satisfies **AC-20**.
11. The transactions list, pending lines and banners; the policy rows; audit actions and events so far, satisfies **AC-33**, **AC-34**, **AC-36**.

PR 4, disputes and the platform's hand
12. The dispute events, the debit, the freeze and its emails, satisfies **AC-21**, **AC-22**, **AC-23**.
13. Platform: the work list, wallets of a 3PL, adjust, freeze and lift, with their pages, satisfies **AC-22**, **AC-29**, **AC-36**.

PR 5, refunds
14. Request and cancel, the platform's open, approve and reject, the split and the fee share, satisfies **AC-24**, **AC-25**, **AC-26**.
15. `billing.refund-send`, the refund events, the reversal, and the screens on both sides, satisfies **AC-27**, **AC-28**, **AC-36**.

PR 6, the 3PL share
16. The statement and entries for the 3PL and the platform, the payout and the share adjustment, and their pages, satisfies **AC-30**, **AC-31**, **AC-33**, **AC-36**.

## Consequences

**Positive**:
- One place answers "how much can this client spend" and "what do we owe this 3PL", to the cent, with its history.
- A repeated webhook, a double click or a crashed job can't create or lose money.
- The 3PL can't create money, in the policy table and in the database.
- The fee, the limits and the payout terms change from the platform's screen with no release.

**Negative / tradeoffs**:
- It is a large feature: ten tables, thirteen Stripe event types and five jobs. Six PRs, each two key.
- With no ceiling set, one stolen card can fund a large top up, and the freeze acts only when the dispute arrives, after labels may have been bought. The loss is the platform's.
- A flat fee line can't tell a debit card from a credit card. Until the lawyer clears it, the fee must stay 0.
- A client waits for the webhook before the balance shows: seconds as a rule, up to 15 minutes plus one job run if the webhook is lost.
- Refunds can only go back to the cards that paid. Credit the platform gave can never leave as cash, and an old payment that Stripe will no longer refund blocks part of a request.
- The second approval setting only refuses large adjustments. A real two person flow needs a new table and a new round of this spec.
- The balance columns are stored sums. They are written by triggers and checked nightly, which is the price of a fast "does it fit" check.
- Every Stripe event passes through one job type. A poisoned event ends `dead` after 5 tries and needs a person.

**Neutral**:
- `ARCHITECTURE.md` section 7 names `payments`, `charges`, `invoices` and a service charge entry. None is built here; `wallet_topups` replaces `payments`.
- The platform's own markup has no ledger here. It is read from the label snapshots.
- `billing.manage` (3PL admin and finance) no longer covers wallet credits; it stays for the service fees of Phase 4.
- ACH is not switched on. The code already handles a delayed payment, but a fee per payment method needs the client to choose the method on our screen first.

## Follow-up

- [ ] **Gate for live keys** (not for this build): the lawyer, Stripe in writing, and Azman say yes to: holding prepaid money for other companies' clients; paying 3PLs a share; the card fee (Stripe's guide pages say US rules allow no surcharge on debit or prepaid cards, cap it near 3%, ask for notice to the card networks, and some states forbid it); giving the fee back on refunds; consent and privacy for saved cards; unclaimed balances; sales tax; tax reporting on payouts; the wording of the 3PL contract and the client terms. `docs/phases.md` still lists "Stripe model cleared with Stripe" as open.
- [ ] Spec 0032: confirm the role names, the action names, the route prefix, `app.is_platform()` against a separate database login for platform reads (this spec's first recommendation, see `rationale.md`), the audit of platform reads, who owns `platform_settings`, and the list of platform finance users for emails.
- [ ] Rows 31, 32 and 34 (buy, recovery, void): call the four wallet commands, keep funds held on an unknown outcome, add the order number reader for label lines, and show the "short by" prompt.
- [ ] The ADR 0007 rules PR: `client_admin` in `labels.buy`; close the open points "how the 3PL is paid" and "one wallet or several".
- [ ] A two person approval for large adjustments (a pending table), once a second platform person exists.
- [ ] A writer for `carrier_adjustment` entries, with the carrier adjustments spec.
- [ ] Auto reload as its own spec: its own consent with amounts, charges while the client is away, failure notices.
- [ ] ACH: the method choice on our screen, a fee per method.
- [ ] The daily reconciliation report of `ARCHITECTURE.md` section 12 rule 8 (ledger against Stripe's balance): not in scope row 29.
- [ ] Verify before the first live use: the length left for the statement suffix after Stripe's own prefix; how long after payment Stripe still refunds a card; Stripe's US fees, to set the fee.
- [ ] Scope row 29: its "Done when" needs the fee, disputes, refunds and the 3PL share.
- [ ] `/sync`: `ARCHITECTURE.md` sections 6, 7 and 11.2 and `docs/blueprint.md` slides 23 and 24 (who holds the money, no service charge in the wallet, the tables built here); a runbook for the nightly wallet check and for a dead Stripe event.
