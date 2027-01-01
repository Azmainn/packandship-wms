# 0030. Prepaid wallet and Stripe top ups

**Date**: 2027-01-01
**Status**: Accepted (Ayaz, 1 Jan 2027)
Edited 1 Jan 2027: wave A plan edits (W1 to W17 of `docs/reviews/2027-01-01-phase-2-wave-a-plan.md`, and the changes spec 0032 asked of this spec).
Edited 2 Jan 2027: Ayaz's answers of 1 and 2 Jan 2027 (an eighth function that empties old event payloads, a 35 minute payment page, the refund job's 23 hour stop and lookup, a letter in the statement name, the update rule on `organizations` now in spec 0032).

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
- Database rules (ADR 0007 item 18; plan answers Q3 to Q5): a buyer's scope may write the two label share entries and never read them; a carrier adjustment needs the platform or the system, and a void refund must match its debit exactly; eight SECURITY DEFINER functions are approved under the conditions of "Database pieces" (seven on 1 Jan 2027, the eighth, which empties old event payloads, on 2 Jan 2027).
- From the review of the Stripe adapter (Ayaz, 2 Jan 2027): the payment page stays open 35 minutes; the refund job stops sending after 23 hours and checks Stripe; a statement name needs a letter.
- Pack and Ship's own 3PL (the house 3PL) still gets its share posted, and its payout is marked internal (spec 0032).

Scope row: 29 in `docs/scope/shipping.md`. Build approach: Tracer Bullet. Tier: GA. Two key (wallet, billing, `packages/db/`, a migration, one new column on `organizations`). Phase 2: nothing merges before Phase 1's exit check passes (ADR 0007 item 10). Migration: slot 0023, in PR 1, after 0022 (spec 0031) and before 0024 (spec 0029 PR 2); one migration is open at a time (ADR 0007 item 16).

**Depends on**:
- **Spec 0032** (platform role and finance screen shell), which is written and accepted: the platform scope (`Database.withPlatformScope`, a target 3PL or home), the SQL check `app.is_platform()`, `PLATFORM_PERMISSIONS` with `@CanPlatform`, the access row written by every target scope, the `platform_settings` table with its registry, reader and routes, `readPlatformContacts`, the house mark `organizations.is_house` and the platform screen shell. Two points are settled (ADR 0007 item 11): the platform roles are `platform_admin` and `platform_finance`, and the platform uses the same database login as the app, with a flag. This spec never creates `platform_settings`: spec 0032's migration (slot 0021) does, and this spec only adds its nine keys to the registry.
- **Spec 0029** (markup engine): the price snapshot and `reversalOf(snapshot)`, both in its PR 1, which has no migration.
- **Migration number**: slot 0023. It needs spec 0032 PR 1 merged, and does not need spec 0029 PR 2.

## Requirements

**User stories**:
- As a client admin, I want to add money to my wallet and see every entry, so that my labels can be bought without delay.
- As a 3PL's admin or finance user, I want to see each client's balance and what the platform owes me, so that I can plan and check my payout.
- As the platform owner, I want every cent to be traceable, a top up to count exactly once, and nobody but me to create money.
- As the builder of label purchase, recovery and void, I want a few wallet commands that are safe to repeat.

**Acceptance criteria**:

Ledger and balance
- **AC-1 (one wallet)**: Every client has exactly one USD wallet. It is made by the Billing command `createWalletForClient`, called in the transaction that creates the client, and the migration makes one for every client that exists. No other module inserts into `wallets`. `db:seed` and the test helpers that make a client call the same command. The nightly job reports any client without a wallet.
- **AC-2 (insert only)**: As `pns_app`, an `UPDATE`, `DELETE` or `TRUNCATE` on `wallet_ledger` or `partner_ledger` is refused. A second entry with the same `event_key` is never written: the writer returns the first one. For a share entry written from a buyer's scope, which can't read it back, the writer reports "already posted" in place of the row.
- **AC-3 (balance)**: After every transaction `wallets.posted_cents` equals the sum of the wallet's entries and `held_cents` the sum of its active holds. Available = posted minus held. A nightly job reports any difference and changes nothing.
- **AC-4 (a buy must fit)**: `authorizeHold` succeeds only when available is at least the amount. Otherwise it returns `INSUFFICIENT_FUNDS` with `shortByCents` and writes nothing. Of two holds taken at the same moment that together exceed the balance, only what fits is authorized; a database guard (`WL002`) holds this whatever code runs.
- **AC-5 (hold life)**: `captureHold` posts one `label_debit` for the snapshot's client price, which must equal the hold, and ends the hold as `captured`. `releaseHold` ends it as `released`. Both are safe to repeat. A hold never ends by time; the nightly job lists holds older than 24 hours.
- **AC-6 (3PL share)**: `captureHold` also posts one `label_share` entry of the snapshot's `threePlMarkupCents` to `partner_ledger`, in the same transaction. A share of 0 posts nothing. The scope of whoever buys the label (a client admin, a supervisor or an operator included) writes this entry and can never read it back. The house 3PL's share is posted like any other, so the numbers stay whole.
- **AC-7 (void)**: `postVoidRefund` posts one `void_refund` of `reversalOf(snapshot).clientRefundCents` and one `label_share_reversal` of minus `threePlOwedCents`, in one transaction, once, however often it is called. It is refused (`NO_DEBIT_TO_REVERSE`) when the label has no debit. The credit is spendable at once. The database holds the same rule whatever code runs: a `void_refund` entry that does not match a `label_debit` of the same wallet and label, to the cent, is refused (`WL003`).

Top ups
- **AC-8 (amount rules)**: A top up is a whole number of cents, at least `topup_min_cents` (2500). It is refused above `topup_max_cents` when that is set, and when the wallet's top ups of the last 24 hours (open, processing or paid) plus this one would pass `topup_daily_max_cents` when that is set. A frozen wallet or an archived client is refused.
- **AC-9 (fee)**: Fee = `amount × card_fee_bp ÷ 10,000`, rounded half up, plus `card_fee_fixed_cents`. The fee and both settings are stored on the top up and never change. The client sees the fee and the total before leaving our screen, and as its own line on Stripe's page. The wallet is credited the amount only. With both settings 0 there is no fee line.
- **AC-10 (Stripe's page)**: The server creates a Stripe hosted Checkout Session (Stripe's own payment page) and answers with its address. The page stays open for 35 minutes. That end time is set once, when the top up row is made, stored on the row (`expires_at`), and sent to Stripe unchanged on every repeat of the call, because Stripe refuses an expiry under 30 minutes, counted when the call arrives, and refuses a repeat whose values differ. No card number, expiry or security code is ever typed into, sent through, stored in or logged by our apps. The same `Idempotency-Key` returns the same top up and page. One user may start at most 10 top ups in 10 minutes (`429` after that).
- **AC-11 (credited once)**: A wallet is credited only by a worker job, from a signed Stripe event or from the check of AC-15. One top up gives exactly one `top_up` entry, even when Stripe sends the event again, sends both success events, or the event and the check run at the same moment. The return page and the browser never credit.
- **AC-12 (only a paid, matching payment)**: The credit needs `payment_status` `paid`, `amount_total` equal to the stored total, currency `usd` and `livemode` false. A mismatch credits nothing, ends the event as `dead` with `AMOUNT_MISMATCH` and puts it on the platform work list.
- **AC-13 (other outcomes)**: A session that completes unpaid (a delayed payment method) sets the top up to `processing`; it is credited when `checkout.session.async_payment_succeeded` arrives and becomes `failed` on `checkout.session.async_payment_failed`. `checkout.session.expired` sets `expired`.
- **AC-14 (webhook)**: `POST /api/hooks/stripe` is public. It checks Stripe's signature on the raw body with a 5 minute tolerance. A wrong or missing signature answers `400` and stores nothing. A valid event is first stored, once by its Stripe event id, through `app.stripe_event_store`. The route has no scope yet, so it calls that one function the way spec 0026 PR 1 calls `app.webhook_store` before a scope. Only after the store has committed does the route send the `billing.stripe-event` job, and it answers `200` before any wallet work. If the job can't be sent, the route answers `500`, so that Stripe delivers the event again. A repeat of an event that is no longer `received` answers `200` and does nothing more. A repeat of an event still `received` (stored, but its job was never sent or never ran) sends the job again. A type we do not handle ends as `skipped`. The payload is stored encrypted, emptied after 30 days and never logged.
- **AC-15 (lost webhook)**: Every 5 minutes a job asks Stripe about each top up that has been `open` or `processing` for more than 15 minutes and applies the answer through the same function as the webhook. A top up that never got a Stripe session is set to `cancelled` after one hour.
- **AC-16 (return page)**: After paying, the client lands on a page that shows "Payment received, adding it to your balance" until the top up is `paid`, then the new balance. A failed or expired top up says so and offers to try again.
- **AC-17 (saved card)**: Only a `client_admin` can ask to save the payment method; the flag from anyone else is refused (`422 SAVE_NOT_ALLOWED`). With the flag, the session is created with `setup_future_usage` `off_session`. Nothing in this spec charges a saved method. "Remove saved payment method" detaches every method of the wallet's Stripe customer.
- **AC-18 (name on the statement)**: When the 3PL has a `statement_name`, it is sent as the card statement suffix. Without one, no suffix is sent. A statement name is 2 to 10 capital letters or digits with at least one letter and no space; the column's check and the route both refuse anything else (`422`), so `2468` can never stop a 3PL's top ups.
- **AC-19 (test mode only)**: The API refuses to start with a Stripe key that is not a test key. An event with `livemode` true is stored as `skipped` and never processed.

Warning, disputes and freeze
- **AC-20 (low balance)**: When available falls below the wallet's threshold, the wallet is marked and the client's admins get one email. The mark clears when available is at or above the threshold again, so the next fall sends one more. Nothing is blocked. The threshold starts at `low_balance_default_cents` and an admin, finance user or client admin can change it.
- **AC-21 (chargeback)**: The first time a dispute on a top up is seen with a status that does not start with `warning_`, the wallet is debited once (`dispute_debit`), frozen with reason `dispute`, and the 3PL's admins and the platform's people (read with `readPlatformContacts` of spec 0032) are told. The debit is the lower of the disputed amount and what that top up still holds (`amount_cents` minus `refunded_cents` minus earlier dispute debits); the wallet may go below zero. An inquiry (`warning_` status) debits nothing. The first time the dispute is seen as `won`, one `dispute_reversal` credits the debit back; the freeze stays. Events in any order and any number give the same result.
- **AC-22 (frozen)**: A frozen wallet refuses new holds, top ups, refund requests and refund approvals (`WALLET_FROZEN`). Capture, release and void refund still work. Only a platform scope can lift a freeze or freeze by hand; a database guard (`WL001`) refuses anyone else.
- **AC-23 (below zero)**: A label purchase never takes a wallet below zero. A dispute, an adjustment or a carrier adjustment may. While available is below zero every new hold fails.

Refunds of unused balance
- **AC-24 (request)**: A `client_admin` asks for an amount of at least 1 cent and at most the refundable amount: the lower of available and the sum, over eligible top ups, of `amount_cents` minus `refunded_cents`. A top up is eligible when it is `paid` and has no dispute other than a `won` or `warning_closed` one. A wallet has at most one open request. The amount is put on hold at once. The client can cancel while it is `requested`, which releases the hold. A platform user can open a request for a wallet too (needed for an archived client).
- **AC-25 (decision)**: Only a platform user decides. A rejection needs a note and releases the hold. An approval splits the amount over eligible top ups, newest first, into parts, posts one `refund_out` debit for the whole amount from the hold, and raises each top up's `refunded_cents`. If the amount can no longer be covered, the approval is refused (`AMOUNT_NO_LONGER_REFUNDABLE`). The client's admins are told of either decision, and the 3PL's admins of an approval.
- **AC-26 (fee share)**: With `refund_fee_share_enabled` on (the default), each part also returns `part amount × fee ÷ top up amount`, rounded half up, never more than the fee not yet returned; a part that returns the last of a top up's amount returns all the fee that is left. With the setting off, no fee is returned.
- **AC-27 (sending)**: Each part becomes one Stripe refund of its amount plus its fee share, against that top up's payment. The part row exists before Stripe is called, the call carries the part's own idempotency key, and a timeout is tried again with the same key and the same values. Stripe may forget a key once it is 24 hours old, and a call after that could refund twice. So 23 hours after the part was made the job stops sending it. From then on it only looks the refund up: it lists the refunds of that top up's payment and matches our part id. Exactly one match gives the part its Stripe refund id and status. No match, more than one match, or no clear answer from Stripe leaves the part as it is, puts it on the platform work list, and the job never sends it again by itself. A `REFUSED` answer to a part whose earlier call got no answer (a timeout or a `5xx`) is not taken as a failure, because Stripe may have refunded it the first time: the job calls `findRefund` first. Exactly one match takes that refund. Otherwise the part stays `pending`, goes on the platform work list and posts no `refund_out_reversal` (agent default, Ayaz to confirm). No part is ever refunded twice.
- **AC-28 (refund outcome)**: Stripe's refund events set each part's status. A part that fails or is cancelled posts one `refund_out_reversal` credit of its amount, lowers the top up's refunded amounts again and goes on the platform work list. The request ends `succeeded`, `partly_failed` or `failed` from its parts.

Platform by hand
- **AC-29 (adjustment)**: Only a platform user can post an `adjustment`, with a sign, a reason code (`goodwill`, `correction`, `carrier_adjustment`, `fraud_recovery`, `other`) and a note. The command is safe to repeat by its key. When `adjustment_second_approval_over_cents` is set, an amount above it is refused (`SECOND_APPROVAL_REQUIRED`). A 3PL's whole org scope can't insert an `adjustment` or a `refund_out` entry; the database refuses it. A `carrier_adjustment` entry can be inserted only by a platform scope or by the system (a scope with no user); the database refuses it from any signed in 3PL or client scope.

3PL share
- **AC-30 (statement)**: For an org and a month, the statement shows the opening balance, the label shares (sum and count), the reversals, the payouts and adjustments written in that month, the closing balance, what has been paid for that month and the due date (first day of the next month plus `payout_due_days`). An entry's month is set when it is written, in `platform_timezone`, so the numbers of a past month never change. A void after the month closed is a minus line in the month it happens.
- **AC-31 (payout)**: A platform user records a payout: the month it pays, the amount, the date paid and the bank reference. It posts one `payout` entry and is refused above the total owed (`AMOUNT_ABOVE_OWED`). No 3PL bank details are stored. A payout to the house 3PL is recorded as `internal`: it posts the same `payout` entry, with no bank transfer and no bank reference. The method comes from the house mark of the 3PL, never from the request.

Access, records and screens
- **AC-32 (tenant isolation)**: Tests show, as the app login: another org reads and writes no row of any table here; a client user reads only its own clients' wallet tables and no row of `partner_ledger` or `partner_payouts`; a 3PL's whole org scope reads all of them for its org; a platform scope reads them for its target org; nobody can delete; no scope of a signed in user can read or change `stripe_events`, or insert a `top_up`, `dispute_debit`, `dispute_reversal` or `refund_out_reversal` entry. A client list scope can insert a `label_share` or `label_share_reversal` entry for its own client, can insert no other type and no entry for another client, and still reads no row of `partner_ledger`. A catalog test shows that each of the eight functions of "Database pieces" is `SECURITY DEFINER`, has a pinned `search_path`, gives `EXECUTE` to exactly one login and to nobody through `PUBLIC`; a test per function shows its row cap and that every other login is refused.
- **AC-33 (roles and money fields)**: The routes carry the actions in "Security model". A tenant route carries `@Can` and a platform route `@CanPlatform`; no code names a platform role string. A supervisor or operator gets `403` on every wallet route. Wallet answers hold client price amounts only, never a carrier cost or a markup. The 3PL share is returned only to the 3PL's admin and finance and to the platform. An adjustment's note is returned only to the platform.
- **AC-34 (audit and events)**: Every command here writes one audit row in its transaction (ids, enums, counts and booleans only, no amounts), and the events in "Events" are emitted with it. A row written in a platform scope sits under the target 3PL with actor kind `platform` (spec 0032 AC-8). A debit or void refund posted for a label is audited by the purchase and void specs, and `createWalletForClient` writes no row of its own: the client's `client.created` row is the record.
- **AC-35 (settings)**: The nine keys in "Settings" exist in the registry of spec 0032 with their defaults, beside `platform_timezone`, which spec 0032 ships. A change applies from the next top up, request or statement read; stored top ups and entries keep what they froze.
- **AC-36 (screens)**: Billing shows, per client: available, held and spent this month; pending lines (a top up on its way, an open refund request); banners for frozen, below zero and low balance; Add funds as the one main action; the transactions list, paged newest first, with a type filter; for the 3PL's admin and finance, the share statement by month. The platform pages show a 3PL's wallets, one wallet with Adjust, Freeze and Lift, the work list, the refund decisions, the 3PL statement with Record payout, and the 3PL's statement name. Every state (loading, empty, error) is drawn.

## Decision

**Chosen option**: Option 1: our own ledger in Postgres, money in through Stripe hosted Checkout, credited from the signed webhook.

The wallet and the amount owed to each 3PL are two insert only ledgers owned by the Billing module; Stripe is only the way money comes in and goes back.

**Implementation skills**: `stripe-best-practices` (`stripe/ai`, `.claude/skills/stripe-best-practices/`) for Checkout, webhooks, keys and saved methods · `supabase-postgres-best-practices` (`.claude/skills/supabase-postgres-best-practices/`) for policies, locks and indexes · `nestjs-testing` (`.claude/skills/nestjs-testing/`) for the integration tests.

## Rationale

Reasoning, the options, the calls with their runner ups and the Stripe sources: see [rationale.md](rationale.md).

## Feature design

### Data model (one migration, slot 0023; confirmed by Ayaz, 1 Jan 2027)

Money is `bigint` cents with `currency` (`USD`). Class is the one used by `TABLE_CLASSES` in `packages/db/src/schema.test.ts`.

Every column that names a user gets a plain foreign key to `users (id)`, declared in this migration: `wallet_ledger.actor_user_id`, `wallet_topups.requested_by`, `wallet_refund_requests.requested_by` and `decided_by`, `partner_ledger.actor_user_id` and `partner_payouts.recorded_by`. The key can't include `org_id`, because a platform person is a user of the house 3PL and acts on other 3PLs' rows.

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

**`wallet_topups`** (class `client`): `wallet_id`; `amount_cents` (at least 100, at most 10,000,000); `fee_cents`, `fee_bp`, `fee_fixed_cents`; `total_cents` (check: amount plus fee); `status` (`created`, `open`, `processing`, `paid`, `failed`, `expired`, `cancelled`); `idempotency_key` (unique per wallet); `stripe_session_id` (unique); `stripe_payment_intent_id` (unique); `stripe_charge_id` (optional, filled when a dispute or refund names it); `save_method_opt_in`; `requested_by`; `expires_at` (required; the row's creation time plus 35 minutes, set once and never changed); `paid_at`; `refunded_cents`, `fee_refunded_cents` (default 0, never above amount and fee); `ledger_id`. This table does the job `ARCHITECTURE.md` section 7 gives to `payments`.

**`wallet_refund_requests`** (class `client`): `wallet_id`; `amount_cents` (above 0); `status` (`requested`, `approved`, `rejected`, `cancelled`, `sending`, `succeeded`, `partly_failed`, `failed`); `requested_by`, `requested_at`, `client_note` (at most 500); `decided_by`, `decided_at`, `decision_note`; `hold_id`; `ledger_id`. Partial unique index: one request per wallet in `requested`, `approved` or `sending`.

**`wallet_refund_parts`** (class `client`): `refund_request_id`; `topup_id`; `amount_cents` (above 0); `fee_refund_cents` (0 or more); `stripe_refund_id` (unique, empty until Stripe answers); `status` (`pending`, `requires_action`, `succeeded`, `failed`, `canceled`; a `pending` part with no Stripe id has not been sent yet); `failure_reason`; `reversal_ledger_id`.

**`wallet_disputes`** (class `client`): `wallet_id`; `topup_id`; `stripe_dispute_id` (unique); `amount_cents`; `wallet_debit_cents` (0 or more); `reason`; `status` (Stripe's text); `opened_at`, `evidence_due_by`, `closed_at`; `debit_ledger_id`, `reversal_ledger_id`.

**`stripe_events`** (class `global`): `stripe_event_id` (unique); `type`; `object_id`; `api_version`; `livemode`; `payload_enc`; `status` (`received`, `done`, `skipped`, `failed`, `dead`); `attempts`; `last_error_code`; `received_at`, `processed_at`.

**`partner_ledger`** (class `org`, insert only, `created_at` only): `org_id`; `event_key` (unique); `type` (`label_share` above 0, `label_share_reversal` below 0, `payout` below 0, `adjustment` not 0); `amount_cents`; `currency`; `period` (date, first day of the month); `client_id` (optional, for reports; add the table to the nullable `client_id` list of `schema.test.ts`); `ref_type`, `ref_id`; `payout_id`; `note`; `actor_user_id`. Index `(org_id, period)`. Event keys: `label:<label id>:share` · `label:<label id>:share_reversal` · `payout:<payout id>` · `adjustment:<idempotency key>`.

**`partner_payouts`** (class `org`): `org_id`; `period`; `amount_cents` (above 0); `method` (`bank_transfer`, or `internal` for the house 3PL); `bank_reference` (at most 100; a check: set for `bank_transfer`, empty for `internal`); `paid_on`; `recorded_by`; `note`; `ledger_id`.

**`platform_settings`**: not created or changed here. Spec 0032's migration (slot 0021) creates it, and there is no fallback. This spec adds its nine keys to the registry; see "Settings".

**`organizations.statement_name`** (new column): optional; 2 to 10 characters of `A-Z` and `0-9`, with at least one letter and no space. A column check holds it: `statement_name ~ '^[A-Z0-9]{2,10}$' AND statement_name ~ '[A-Z]'`. Stripe asks for a letter in the statement suffix. For this column the migration adds only `GRANT UPDATE (statement_name) ON organizations TO pns_app`. The rules (policies) of `organizations` belong to spec 0032, and this spec adds none: spec 0032's migration carries the update rule `organizations_platform_update`, which lets a platform scope update the row of its target 3PL and no other.

Relationships: client 1:1 wallet. Wallet 1:N entries, holds, top ups, refund requests, disputes. Top up 1:0 or 1 `top_up` entry, 1:N parts, 1:N disputes. Request 1:N parts, 1:1 hold. Org 1:N share entries and payouts. Payout 1:1 entry.

**Database pieces in the same migration**:
- `app.apply_wallet_entry` (trigger on `wallet_ledger`): adds the amount to `posted_cents` and fills `balance_after_cents`.
- `app.apply_wallet_hold` (trigger on `wallet_holds`): keeps `held_cents`; a new active hold that would take available below zero fails with `WL002`.
- `app.wallet_guard` (trigger on `wallets`): setting or clearing a freeze needs `app.is_platform()`, except setting reason `dispute` from a scope with no user; else `WL001`.
- `app.wallet_entry_guard` (trigger on `wallet_ledger`, before insert): a `void_refund` must have `ref_type` `label`, the event key `label:<ref_id>:void_refund`, and a `label_debit` entry of the same wallet and the same `ref_id` whose amount is exactly minus the refund's amount; else `WL003`. The unique event key then allows one refund per label.
- `app.stripe_event_store`, `app.stripe_event_open`, `app.stripe_event_close`: the only way to write or read `stripe_events`; they refuse a scope with a user.
- `app.stripe_target(kind, id)`: finds the org, client and row for a Stripe session, payment, refund or dispute id; refuses a scope with a user.
- `app.wallet_topups_to_check()` and `app.wallet_ledger_differences()`: ids across orgs for the two jobs, run as `pns_relay` like `app.stock_ledger_differences()`. The second also returns every client that has no wallet.
- `app.wallet_platform_worklist()`: across orgs, for a platform scope only: open refund requests, open disputes, frozen wallets, wallets below zero, dead Stripe events, failed refund parts, and refund parts still `pending` with no Stripe refund id 23 hours after they were made (AC-27).
- `app.stripe_event_payloads_purge()`: empties `payload_enc` of events received more than 30 days ago, for the nightly job; the rest of the row stays.
- A wallet for every existing client.

**The eight functions** (approved by Ayaz: seven on 1 Jan 2027, plan answer Q5, and the payload purge on 2 Jan 2027, all on the conditions of the Shopify finders of spec 0026). Each one is `SECURITY DEFINER`, has `REVOKE ALL ... FROM PUBLIC`, gives `EXECUTE` to exactly one login, pins `search_path` to `pg_catalog, pg_temp` and names every table with its schema, has a row cap, and has a catalog test and a test of its own. A ninth function needs a new yes from Ayaz.

| Function | The one login | Returns | Row cap |
| --- | --- | --- | --- |
| `app.stripe_event_store` (Stripe event id, type, object id, API version, livemode, encrypted payload, first status) | `pns_app` | the event's row id, whether it is new, and its status | one row |
| `app.stripe_event_open` (event row id) | `pns_app` | that event: type, object id, livemode, status, attempts and the encrypted payload | one row |
| `app.stripe_event_close` (event row id, status, error code) | `pns_app` | nothing; it changes that one row | one row |
| `app.stripe_target` (kind, Stripe id) | `pns_app` | org id, client id and the row's id | one row |
| `app.wallet_topups_to_check` (limit) | `pns_relay` | top up id, org id, client id | 1,000 |
| `app.wallet_ledger_differences` (limit) | `pns_relay` | kind (`posted`, `held` or `no_wallet`), org id, client id, wallet id or none | 1,000 |
| `app.wallet_platform_worklist` (after, limit) | `pns_app` | org id or none, client id or none, kind, ref id, since | 100 |
| `app.stripe_event_payloads_purge` (limit) | `pns_relay` | one number: how many events it emptied | 1,000 events per call |

The first four are for the webhook route and the worker only and refuse when `app.user_id()` is set. The work list returns no row unless `(SELECT app.is_platform())` is true. None returns an amount, a note or any card or shopper data; the payload of an event stays encrypted.

The purge is the only one of the eight that writes on its own account. The 30 days are fixed inside the function and are not an input, so no caller can empty a younger event. It sets `payload_enc` to empty and changes nothing else, on at most 1,000 events per call, oldest first, and returns the count. The nightly job calls it again until it answers 0.

### State transitions

- **Top up**: `created` → `open` → `paid` · `open` → `processing` → `paid` or `failed` · `open` → `expired` · `created` → `cancelled`. Nothing leaves `paid`, `failed`, `expired` or `cancelled`.
- **Hold**: `active` → `captured` or `released`.
- **Refund request**: `requested` → `cancelled`, `rejected` or `approved` → `sending` → `succeeded`, `partly_failed` or `failed`.
- **Refund part**: `pending` → `succeeded`, `failed`, `canceled` or `requires_action` (Stripe's states).
- **Wallet**: not frozen → frozen → not frozen.

### Wallet commands for other specs (`packages/db/src/wallet/`)

Each takes the caller's transaction. Lock order: the order (when the caller holds one), then the wallet row `FOR UPDATE`, then the other rows. A platform command (adjust, freeze, a refund decision, a payout) locks only tables of this spec: in a platform scope a locking read of `clients` or `orders` returns no row (spec 0032), so such a command reads them without a lock.

| Command | Key inputs | Result | Key errors |
| --- | --- | --- | --- |
| `createWalletForClient` | `clientId` | the wallet (the one that exists, on a repeat) | none |
| `authorizeHold` | `clientId`, `holdKey`, `amountCents`, `ref` | the hold | `INSUFFICIENT_FUNDS` (with `shortByCents`), `WALLET_FROZEN`, `HOLD_KEY_REUSED` (same key, other amount) |
| `captureHold` | `holdKey`, `labelId`, the price snapshot | the debit entry, and `sharePosted` (true when the snapshot's 3PL markup is above 0) | `HOLD_NOT_ACTIVE`, `HOLD_AMOUNT_MISMATCH` |
| `releaseHold` | `holdKey` | the hold | none (a released hold is returned as is) |
| `postVoidRefund` | `labelId`, the price snapshot | the refund entry, and `shareReversed` (true when the snapshot's 3PL markup is above 0) | `NO_DEBIT_TO_REVERSE` |

`postWalletEntry` and `postPartnerEntry` are the only code that inserts into the two ledgers. Every command above and below ends in them.

`createWalletForClient` is the only code that inserts into `wallets`. The Clients module calls it inside the transaction that creates a client (a command across modules, never a write into Billing's table), and so do `db:seed` and the test helpers that make a client.

Share entries are write only for a buyer. `postPartnerEntry` makes the entry's id itself and inserts with `ON CONFLICT (event_key) DO NOTHING` and no `RETURNING`, because the scope of a client admin, a supervisor or an operator may insert a `label_share` or a `label_share_reversal` and may never read one. One row inserted means posted, and the event `partner.entry_posted` carries the id the writer made. No row inserted means it was posted before, and no event is emitted. No wallet command returns a share row or a share amount.

### API surface

Every controller of this spec, the webhook route included, lives in `apps/api/src/billing/`, a new folder and one Nest module.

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

Platform routes (prefix `/api/v1/platform`, fixed by spec 0032). Each carries `@CanPlatform(action)` with an action from `PLATFORM_PERMISSIONS`, never a role string. Each route with `:orgId` runs in `withPlatformScope` on that 3PL as target, which writes the 3PL's `platform.accessed` row before anything is read (spec 0032 AC-7).

`/wallet-worklist` spans 3PLs, and a platform scope names one. So the route first calls `app.wallet_platform_worklist` in a home scope for one page of ids. Then, for each 3PL on that page, it opens one target scope, which writes that 3PL's access row, and returns that 3PL's lines from inside it. A line with no 3PL (a dead Stripe event that matched nothing) is returned from the home scope.

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/wallet-worklist` | GET | `cursor`, `limit` (1 to 100, default 50) | page of `orgId` (or none), `clientId` (or none), `kind`, `refId`, `since` | `platform.wallets.read` | 422 |
| `/orgs/:orgId/wallets` | GET | `cursor` | page of wallets with balances and freeze | `platform.wallets.read` | 404 |
| `/orgs/:orgId/wallets/:walletId` and `/entries` | GET | as the tenant reads | the same, plus `note` on adjustments | `platform.wallets.read` | 404 |
| `/orgs/:orgId/wallets/:walletId/adjustments` | POST | `amountCents` (signed, not 0), `reasonCode`, `note`, `Idempotency-Key` | the entry | `platform.wallets.adjust` | 422; 409 `SECOND_APPROVAL_REQUIRED` |
| `/orgs/:orgId/wallets/:walletId/freeze`, `/unfreeze` | POST | `note` | the wallet | `platform.wallets.freeze` | 409 `ALREADY_FROZEN`, `NOT_FROZEN` |
| `/orgs/:orgId/wallets/:walletId/refund-requests` | POST | `amountCents`, `note`, `Idempotency-Key` | the request | `platform.refunds.decide` | as the tenant route |
| `/orgs/:orgId/refund-requests/:requestId/approve` | POST | `note` (optional), `Idempotency-Key` | the request with its parts | `platform.refunds.decide` | 409 `REFUND_NOT_OPEN`, `WALLET_FROZEN`, `AMOUNT_NO_LONGER_REFUNDABLE` |
| `/orgs/:orgId/refund-requests/:requestId/reject` | POST | `note` | the request | `platform.refunds.decide` | 409 `REFUND_NOT_OPEN` |
| `/orgs/:orgId/partner/statement`, `/entries` | GET | as the tenant reads | the same | `platform.wallets.read` | 422 |
| `/orgs/:orgId/partner/payouts` | POST | `period`, `amountCents`, `paidOn`, `bankReference` (required, except for the house 3PL, where it must be absent), `note` (optional), `Idempotency-Key` | the payout, with its `method` | `platform.payouts.record` | 422 `AMOUNT_ABOVE_OWED`, `BANK_REFERENCE_NOT_ALLOWED` |
| `/orgs/:orgId/partner/adjustments` | POST | `amountCents` (signed), `note`, `Idempotency-Key` | the entry | `platform.payouts.record` | 422 |
| `/orgs/:orgId/statement-name` | PUT | `statementName` or none | the org | `platform.settings.manage` (an action of spec 0032) | 422 |

The nine settings are read and changed through the settings routes of spec 0032. This spec adds no settings route.

### The Stripe adapter (`packages/integrations/stripe`, `@pns/integrations-stripe`, fake at `/fake`)

A `PaymentProvider` port. Nothing outside this package imports the Stripe library.

| Port method | Stripe call (checked against Stripe's docs) |
| --- | --- |
| `ensureCustomer` | create a Customer: `name` (the client's business name), `metadata` (`wallet_id`); idempotency key `customer:<wallet id>` |
| `createCheckout` | create a Checkout Session: `mode` `payment`; `customer`; `client_reference_id` (the top up id); `metadata[topup_id]`; `line_items` with inline `price_data` (`usd`, "Postage balance", the amount; when the fee is above 0 a second line "Card processing fee"); `success_url` and `cancel_url`; `expires_at` (given by the caller from `wallet_topups.expires_at`, which is 35 minutes after the top up was made; Stripe allows 30 minutes to 24 hours, counted when the call arrives, so exactly 30 on our clock would be refused; the adapter never works the time out itself); `payment_intent_data[metadata][topup_id]`; `payment_intent_data[statement_descriptor_suffix]` when there is a statement name; `payment_intent_data[setup_future_usage]` `off_session` only with the opt in; `integration_identifier`; never `payment_method_types`; idempotency key `topup:<topup id>` |
| `getCheckout` | retrieve the Checkout Session |
| `parseEvent` | the library's webhook check of raw body, `Stripe-Signature` and the endpoint secret, tolerance 5 minutes |
| `createRefund` | create a Refund: `payment_intent`, `amount`, `reason` `requested_by_customer`, `metadata[refund_part_id]`; idempotency key `refundpart:<part id>` |
| `findRefund` (the payment id, the part id) | list Refunds (`GET /v1/refunds`) with `payment_intent` and `limit` 100, paging with `starting_after` until the list ends; return every refund whose `metadata[refund_part_id]` equals the part id, with its id and status. A read, so it carries no idempotency key. The caller decides what none, one or several matches mean |
| `hasSavedMethod`, `removeSavedMethods` | list the Customer's PaymentMethods; detach each |

The adapter returns `UNAVAILABLE` (try again) or `REFUSED` (a definite no) and never a raw Stripe error. "Try again" holds only while the key is fresh: Stripe saves the first answer under a key, a `500` included, replays it on every repeat, and may remove the key once it is 24 hours old. A repeat must send the same values as the first call. The top up row holds the amount, the fee, the save flag and `expires_at`, so a repeat of `createCheckout` reads them from the row and never works them out again. The statement name is read when the call is made and is not stored on the top up: a name changed between two tries of one top up makes Stripe refuse the repeat, and that top up then ends as AC-15 says. This is a known limit. A `REFUSED` answer to a repeat of `createCheckout` (for example, too little time left before `expires_at`, or a changed statement name) ends that top up as `cancelled` at once; the route answers so, and the client starts a new top up. It is never sent again under a new key (agent default, Ayaz to confirm).

Events the webhook is subscribed to (snapshot payloads): `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated`, `refund.created`, `refund.updated`, `refund.failed`, `radar.early_fraud_warning.created`. An early fraud warning only goes on the platform work list.

### Jobs

| Job | When | What |
| --- | --- | --- |
| `billing.stripe-event` | per stored event; sent by the webhook route after the store has committed, and sent again on a repeat of an event still `received` (AC-14). It does not come through the outbox, because the route has no scope | reads the event through `app.stripe_event_open`, finds the target through `app.stripe_target`, opens that org's scope with no user, applies the event, and ends it through `app.stripe_event_close`; up to 5 tries, then `dead` |
| `billing.topups-reconcile` | every 5 minutes | AC-15 |
| `billing.refund-send` | from `wallet.refund_decided` | for `decision` `approved` it sends each unsent part (AC-27). For `rejected`, or for a request that is not `approved` or `sending` when the job runs, it does nothing and ends as done. A part made less than 23 hours ago is sent with `createRefund`, and an `UNAVAILABLE` answer is tried again later with the same key. A part made 23 hours ago or more is never sent: the job calls `findRefund` once per run and takes the refund's id and status on exactly one match. Any other answer leaves the part for the platform work list |
| `billing.notify` | from the events below | the emails of AC-20, AC-21 and AC-25, through the mailer port |
| `billing.nightly` | nightly | ledger check, clients without a wallet and old holds (reports only); empties event payloads older than 30 days by calling `app.stripe_event_payloads_purge` as `pns_relay`, again and again until it answers 0, and logs the total as a count only |

Each job has a queue of the same name in `apps/worker/src/queues.ts`. The PR that adds a job adds its queue; see "Build plan".

### Events (outbox; ids and enums only)

`wallet.entry_posted` (`walletId`, `entryId`, `type`) · `wallet.low_balance` (`walletId`) · `wallet.frozen` (`walletId`, `reason`) · `wallet.unfrozen` (`walletId`) · `wallet.refund_requested` (`requestId`) · `wallet.refund_decided` (`requestId`, `decision`) · `wallet.refund_finished` (`requestId`, `status`) · `partner.entry_posted` (`entryId`, `type`) · `partner.payout_recorded` (`payoutId`).

Audit actions: `wallet.topup_started`, `wallet.credited`, `wallet.threshold_changed`, `wallet.payment_method_removed`, `wallet.adjusted` (`reasonCode`, `direction`), `wallet.frozen` (`reason`), `wallet.unfrozen`, `wallet.dispute_opened`, `wallet.dispute_closed` (`outcome`), `wallet.refund_requested`, `wallet.refund_cancelled`, `wallet.refund_decided` (`decision`, `partCount`), `wallet.refund_part_failed`, `partner.payout_recorded`, `partner.adjusted`, `org.statement_name_changed`.

No PR registers all of these at once. Each PR adds to the registries (`packages/shared/src/audit.ts`, `packages/shared/src/events.ts`, `apps/worker/src/queues.ts`) only the audit actions, events, jobs and queues it uses itself, as listed per PR in "Build plan".

### Settings (nine keys in the registry of spec 0032, `packages/shared/src/platform-settings.ts`)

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
| `adjustment_second_approval_over_cents` | empty (none) | empty, or above 0 |

`platform_timezone` is not in this list: spec 0032 ships it (default `America/New_York`), and this spec only reads it. Every value is read with `readPlatformSetting` of spec 0032.

### Value sourcing

| Action | Value | Source |
| --- | --- | --- |
| any tenant route | org, client, user | the session scope and the `:id` in the path, checked by row level security; never a body field |
| wallet read | available | `posted_cents` minus `held_cents` |
| wallet read | `monthToDateCents` | minus the sum of `label_debit` and `void_refund` entries since the first of the month in `platform_timezone` |
| wallet read | `refundableCents` | AC-24, from `wallets` and `wallet_topups` |
| wallet read | `limits` | the four top up and fee settings |
| top up | fee | AC-9, from `card_fee_bp` and `card_fee_fixed_cents` at creation; the screen uses the same pure function (`topUpFee`, exported from `@pns/domain/browser`) and the server's answer wins |
| top up | return and cancel addresses | the origin of `WEB_ORIGIN`, which the API already requires at boot, plus `/billing/top-ups/<topup id>` and `/billing`; never `BETTER_AUTH_URL` and never a value from the request |
| top up | customer name sent to Stripe | `clients.name` |
| top up | statement suffix | `organizations.statement_name`, read when the call is made |
| top up | `expires_at` | the server clock when the top up row is made, plus 35 minutes; stored on the row and read from it on every repeat, never worked out again |
| refund send | whether a part may still be sent | `wallet_refund_parts.created_at` against the server clock: under 23 hours, send; 23 hours or more, look up only |
| refund lookup | which refund is ours | `findRefund` with the top up's `stripe_payment_intent_id` and the part's id, matched on `metadata[refund_part_id]` |
| work list | a refund part left unclear | a part still `pending` with no `stripe_refund_id`, made 23 hours ago or more |
| nightly purge | which payloads | `stripe_events.received_at` older than 30 days, decided inside `app.stripe_event_payloads_purge` |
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
| payout | `method` | `organizations.is_house` of the target 3PL, read in the target scope: `internal` when true, else `bank_transfer` |
| any platform route | the person and the platform role | the session and `platform_members.role`, through `@CurrentPlatform()` (spec 0032) |
| any platform route with `:orgId` | the 3PL | the path, checked by `withPlatformScope` |
| work list | the page of lines | `app.wallet_platform_worklist`, called in a home scope |
| webhook | whether to send the job | the answer of `app.stripe_event_store`: the event is new, or its status is still `received` |
| new client | its wallet | `createWalletForClient`, with the threshold from `low_balance_default_cents` |
| nightly check | clients without a wallet | the `no_wallet` rows of `app.wallet_ledger_differences` |
| low balance email | who | active `client_admin` users with that client in scope |
| freeze email | who | the org's active `admin` users, and every platform person returned by `readPlatformContacts` of spec 0032 (no role filter, because both platform roles do all money work) |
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
| `wallet_ledger` | select, insert | as `wallets` | as `wallets`, and the actor is the scope's user; `adjustment` and `refund_out` need a platform scope; `carrier_adjustment` needs a platform scope or a scope with no user; `top_up`, `dispute_debit`, `dispute_reversal` and `refund_out_reversal` need a scope with no user; a `void_refund` must pass `app.wallet_entry_guard` (`WL003`) |
| `wallet_holds`, `wallet_topups`, `wallet_refund_requests`, `wallet_refund_parts`, `wallet_disputes` | select, insert, update of the status and result columns | as `wallets` | as `wallets` |
| `partner_ledger` | select, insert | `org_id = app.org_id() AND app.all_clients()` | `label_share` and `label_share_reversal`: `org_id = app.org_id() AND app.client_visible(client_id)`, with `client_id` set, so a buyer's scope can write them and a client scope can never read them; `payout` and `adjustment`: the read rule and a platform scope |
| `partner_payouts` | select, insert | as `partner_ledger` | a platform scope |
| `stripe_events` | nothing | none | only the three `app.stripe_event_*` functions |
| `organizations` | update of `statement_name` only (this spec's one grant) | as spec 0032 | as spec 0032, which owns the rules of this table |

No table grants delete or truncate. A platform scope on a target names one 3PL and all its clients (spec 0032), so the rules above also serve the platform. Every rule calls the check as `(SELECT app.is_platform())`, so it runs once per statement.

- **Share entries and staff who buy**: the read rule of `partner_ledger` is the whole org scope. A supervisor or operator whose scope covers every client is kept out by the permission table (`partner.read` is for `admin` and `finance`), and no reader or wallet command returns a share row to them.
- **The allow list of spec 0032 AC-6**: this migration adds `wallets`, `wallet_ledger`, `wallet_holds`, `wallet_topups`, `wallet_refund_requests`, `wallet_refund_parts`, `partner_ledger`, `partner_payouts` and `organizations` to the catalog test's allow list, named for this spec, because a platform command writes them. `wallet_disputes` is written only by the worker, so it gets the `_no_platform_insert` and `_no_platform_update` policies.

Tenant actions (in `PERMISSIONS`, `packages/domain/src/policy/table.ts`):

| Action | Roles |
| --- | --- |
| `billing.read` (exists) | `admin`, `finance`, `client_admin`, `client_viewer` |
| `wallet.top_up` (exists) | `admin`, `finance`, `client_admin` |
| `wallet.settings` (new) | `admin`, `finance`, `client_admin` |
| `wallet.refund_request` (new) | `client_admin` |
| `wallet.payment_method` (new) | `client_admin` |
| `partner.read` (new) | `admin`, `finance` |

Platform actions (added to `PLATFORM_PERMISSIONS`, `packages/domain/src/policy/platform.ts`, with its snapshot test; both platform roles hold each one):

| Action | Used by |
| --- | --- |
| `platform.wallets.read` (new) | the work list, a 3PL's wallets, one wallet and its entries, the 3PL statement and entries |
| `platform.wallets.adjust` (new) | a wallet adjustment |
| `platform.wallets.freeze` (new) | freeze and lift |
| `platform.refunds.decide` (new) | open, approve and reject a refund request |
| `platform.payouts.record` (new) | record a payout, adjust the 3PL ledger |
| `platform.settings.manage` (exists; it belongs to spec 0032, and this spec only uses it) | the statement name |

The platform roles are never added to `PERMISSIONS`, and no route or test of this spec names a platform role string: they check actions through `canPlatform` and `@CanPlatform`. PR 3 adds all nine new rows: four tenant, five platform.

- Wallet answers pass one output schema for tenant readers: they hold client price amounts only. The platform's schema adds the adjustment note. The share routes answer only at the money level `three_pl` or `platform` (spec 0029).
- Compliance scope: card data stays with Stripe (hosted page only), so our own card data duty is the smallest one. The legal questions of holding prepaid money are in Follow-up and are a gate for live keys, not for this build.
- The webhook route has no session. Its only trust is the signature. It never reads an org or amount from the payload without looking the row up.
- Emails name the client and link to the app. They carry no card data.

### Configuration required

- `STRIPE_SECRET_KEY`: a restricted test key (`rk_test_`), with write on Checkout Sessions, Customers, Refunds and PaymentMethods, and read on PaymentIntents and Disputes. The API refuses to start when it is set and is not a test key.
- `STRIPE_WEBHOOK_SECRET`: the signing secret of the webhook endpoint (`whsec_`).
- Both or neither. With neither, the top up and refund routes answer `503 PAYMENTS_NOT_CONFIGURED`. Staging sets both; add them to `render.yaml`, `render.free.yaml` and the worker's environment.
- No new origin value: the return and cancel addresses are built from `WEB_ORIGIN`, which the API already has.
- By hand in the Stripe test account: the webhook endpoint at the API's public address with the thirteen event types, cards as the only payment method, Stripe's own receipt and refund emails on.
- The Stripe library and its API version: the newest the 3 day rule of `pnpm-workspace.yaml` allows at build time, pinned.

### Critical test scenarios

- A test mode top up of $25 credits 2500 once; the same event sent three times, and both success events, still give one entry, verifies **AC-10**, **AC-11**, **AC-14**.
- The event and the reconcile job run together on one top up: one entry, verifies **AC-11**, **AC-15**.
- A forged signature, a changed body and an old timestamp answer 400 and store nothing, verifies **AC-14**.
- The job send fails after the store: the route answers 500 and the event stays `received`; the same event delivered again sends the job and credits once; a repeat of a `done` event sends nothing, verifies **AC-11**, **AC-14**.
- A session paid with another total credits nothing and lands on the work list, verifies **AC-12**.
- Unpaid completion, later success, later failure, and expiry, verifies **AC-13**.
- Two holds at once above the balance: one succeeds, one gets `INSUFFICIENT_FUNDS` with the right `shortByCents`; a raw insert of a hold hits `WL002`, verifies **AC-4**.
- Capture, release, capture again, capture with another amount, verifies **AC-5**, **AC-6**.
- A void twice gives one refund and one reversal, equal to `reversalOf` of cases A and C of spec 0029, verifies **AC-7**.
- A raw insert of a `void_refund` for a label with no debit, for another wallet's label, and for an amount one cent off, each hits `WL003`, verifies **AC-7**.
- A capture in a client admin's scope and in an operator's scope posts the share entry; the same scope selects no row of `partner_ledger`, can't insert a `payout` or an `adjustment`, and can't insert a share for another client, verifies **AC-6**, **AC-32**.
- A raw insert of a `carrier_adjustment` by a 3PL admin's scope and by a client scope is refused; by a platform scope and by a scope with no user it is accepted, verifies **AC-29**.
- The catalog test of the eight functions; each function called by the other login is refused, and each finder stops at its cap, verifies **AC-32**.
- The purge empties the payload of an event of 31 days and leaves one of 29 days; `pns_app` can't call it; 1,001 old events take two calls; the row's other columns stay, verifies **AC-14**, **AC-32**.
- A client made through the API, by `db:seed` and by a test helper each has one wallet; a client left without one shows in the nightly report, verifies **AC-1**, **AC-3**.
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
- A part of 23 hours with no Stripe id is not sent: with the fake provider having forgotten its keys, the job calls `findRefund` and no `createRefund`. One match sets the part's refund id and status; no match and two matches leave the part `pending`, put it on the work list, and a second run sends nothing, verifies **AC-27**.
- A top up started twice with the same `Idempotency-Key`, five minutes apart, sends the same `expires_at` both times, 35 minutes after the row was made; the fake provider refuses an expiry under 30 minutes on its own clock, verifies **AC-10**.
- A statement name of `2468`, of `AB CD`, of one character and of eleven is refused by the route and by a direct update; `PNS1` is accepted. A platform scope on 3PL A changes A's statement name and can't change B's; a 3PL admin's scope and a home scope change none; a platform scope can't change `name`, `slug`, `kind` or `is_house`, verifies **AC-18**, **AC-32**.
- An adjustment by a 3PL scope is refused by the database; above the set limit it is refused, verifies **AC-29**.
- Shares in two months, a void in the second month, a payout: both statements, and the first never changes, verifies **AC-30**, **AC-31**.
- A label of the house 3PL posts its share; a payout to the house 3PL is stored as `internal` with no bank reference, and a bank reference sent for it is refused, verifies **AC-6**, **AC-31**.
- The work list with lines of two 3PLs writes one access row under each of them and none under a third; a `platform_finance` person reaches every platform route of this spec, and a 3PL admin without a grant gets `403`, verifies **AC-33**, **AC-36**.
- The isolation cases of AC-32 as `pns_app`; each role against each route; the keys of every answer, verifies **AC-1**, **AC-2**, **AC-3**, **AC-32**, **AC-33**.
- Every command writes its audit row and event with allowed keys only, verifies **AC-34**.
- The Billing page and the return page in Playwright with the fake provider, with axe, verifies **AC-16**, **AC-36**. How the browser test reaches the fake provider's payment page is not settled in this spec. The builder of PR 1 writes a short proposal in the PR and stops for an answer before building that test (see Follow-up).

## Build plan

Six PRs, all two key. PR 1 holds the only migration, slot 0023: it waits for 0022 (spec 0031 PR 1) and for spec 0032 PR 1, and it needs the snapshot schema of spec 0029 PR 1. PRs 2 to 6 have no migration. The first proves the whole thread: pay in test mode, see the balance rise once.

**Built before the slot (allowed now, as a draft PR)**: the Stripe adapter part of task 3 (`packages/integrations/stripe` with the port, the adapter and the fake) and the pure `topUpFee` in `packages/domain/src/wallet/`, exported from `@pns/domain/browser`. Not the two environment values and not the boot check: those touch `apps/`, and they come with the rest of PR 1 in its slot. The builder reads Stripe's docs first (rule 14) and pins the newest library version the 3 day rule allows.

Each PR adds to the registries only what it uses itself. The line "Registers" under each PR is the whole list for that PR: audit actions, outbox events, and jobs with their queues.

PR 1, the thread
1. The migration (slot 0023): all tables, triggers, guards (`WL001`, `WL002`, `WL003`), the eight functions, policies, grants, the foreign keys to `users (id)`, the wallet per client, `statement_name` with its check and its one column grant, the allow list entries; the schema files, `TABLE_CLASSES`, `partner_ledger` on the nullable `client_id` list, the catalog tests, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-32**.
2. `postWalletEntry`, `createWalletForClient` called by the client creation, `db:seed` and the test helpers, and the wallet read, satisfies **AC-1**, **AC-2**, **AC-3**.
3. `packages/integrations/stripe` with the port, the adapter and the fake; the two environment values and the boot check, satisfies **AC-10**, **AC-19**.
4. `apps/api/src/billing/`: start a top up (amount rule for the minimum only; `expires_at` stored at 35 minutes and sent unchanged), the webhook route (store through `app.stripe_event_store` before a scope, then send the job), `stripe_events`, the `billing.stripe-event` job for the four Checkout events, satisfies **AC-10**, **AC-11**, **AC-12**, **AC-13**, **AC-14**.
5. The Wallet tab with the balance and Add funds, and the return page, satisfies **AC-16**, **AC-36**. The builder proposes how the browser test reaches the fake payment page and stops for an answer first.

Registers: audit `wallet.topup_started`, `wallet.credited` · event `wallet.entry_posted` · job and queue `billing.stripe-event`.

PR 2, holds and labels
6. `authorizeHold`, `captureHold`, `releaseHold`, `postVoidRefund`, `postPartnerEntry` (write only for a buyer), with the concurrency tests, satisfies **AC-4**, **AC-5**, **AC-6**, **AC-7**, **AC-23**.
7. `billing.topups-reconcile` and `billing.nightly` (with the report of clients without a wallet and the payload purge through `app.stripe_event_payloads_purge`), satisfies **AC-1**, **AC-3**, **AC-5**, **AC-14**, **AC-15**.

Registers: event `partner.entry_posted` · jobs and queues `billing.topups-reconcile`, `billing.nightly`. No audit action: a label's debit and refund are audited by the purchase and void specs.

PR 3, rules and the full screen
8. The nine keys added to the settings registry of spec 0032, the fee, the ceilings and the rate limit, satisfies **AC-8**, **AC-9**, **AC-10**, **AC-35**.
9. The saved card opt in, its two routes, and the statement suffix with its platform route, satisfies **AC-17**, **AC-18**.
10. The low balance mark, the threshold change and `billing.notify`, satisfies **AC-20**.
11. The transactions list, pending lines and banners; the nine new permission rows (four in `PERMISSIONS`, five in `PLATFORM_PERMISSIONS`), satisfies **AC-33**, **AC-34**, **AC-36**.

Registers: audit `wallet.threshold_changed`, `wallet.payment_method_removed`, `org.statement_name_changed` · event `wallet.low_balance` · job and queue `billing.notify`.

PR 4, disputes and the platform's hand
12. The dispute events, the debit, the freeze and its emails (platform recipients from `readPlatformContacts`), satisfies **AC-21**, **AC-22**, **AC-23**.
13. Platform: the work list (one target scope per 3PL), wallets of a 3PL, adjust, freeze and lift, with their pages in the shell of spec 0032, satisfies **AC-22**, **AC-29**, **AC-36**.

Registers: audit `wallet.adjusted`, `wallet.frozen`, `wallet.unfrozen`, `wallet.dispute_opened`, `wallet.dispute_closed` · events `wallet.frozen`, `wallet.unfrozen`.

PR 5, refunds
14. Request and cancel, the platform's open, approve and reject, the split and the fee share, satisfies **AC-24**, **AC-25**, **AC-26**.
15. `billing.refund-send` (it ignores a rejected request, stops sending a part after 23 hours and then only looks it up), the port method `findRefund` with a fake that can forget its keys (in the adapter PR if that one is still open, else here), the refund events, the reversal, and the screens on both sides, satisfies **AC-27**, **AC-28**, **AC-36**.

Registers: audit `wallet.refund_requested`, `wallet.refund_cancelled`, `wallet.refund_decided`, `wallet.refund_part_failed` · events `wallet.refund_requested`, `wallet.refund_decided`, `wallet.refund_finished` · job and queue `billing.refund-send`.

PR 6, the 3PL share
16. The statement and entries for the 3PL and the platform, the payout (internal for the house 3PL) and the share adjustment, and their pages, satisfies **AC-30**, **AC-31**, **AC-33**, **AC-36**.

Registers: audit `partner.payout_recorded`, `partner.adjusted` · event `partner.payout_recorded`.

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
- A refund part that Stripe never clearly answered within 23 hours waits for a person. Nothing of ours settles it yet, and its wallet can open no new refund request until then (see Follow-up).
- A payment page is open for 35 minutes, 5 more than Stripe's shortest. A first try that reaches Stripe more than 5 minutes after the top up was made is refused, and the client starts a new top up.
- An event whose job could not be sent is picked up only when Stripe delivers it again; nothing of ours sweeps for events left `received`. A lost top up is still found by the check of AC-15.
- A share entry written from a buyer's scope is checked in the database for its type and its client only, not against a label. The void refund is matched to its debit; the share is not.
- The house 3PL is "paid" by an internal payout line with no bank transfer, so its statement balances like any other.

**Neutral**:
- `ARCHITECTURE.md` section 7 names `payments`, `charges`, `invoices` and a service charge entry. None is built here; `wallet_topups` replaces `payments`.
- The platform's own markup has no ledger here. It is read from the label snapshots.
- `billing.manage` (3PL admin and finance) no longer covers wallet credits; it stays for the service fees of Phase 4.
- ACH is not switched on. The code already handles a delayed payment, but a fee per payment method needs the client to choose the method on our screen first.

## Follow-up

- [ ] **Gate for live keys** (not for this build): the lawyer, Stripe in writing, and Azman say yes to: holding prepaid money for other companies' clients; paying 3PLs a share; the card fee (Stripe's guide pages say US rules allow no surcharge on debit or prepaid cards, cap it near 3%, ask for notice to the card networks, and some states forbid it); giving the fee back on refunds; consent and privacy for saved cards; unclaimed balances; sales tax; tax reporting on payouts; the wording of the 3PL contract and the client terms. `docs/phases.md` still lists "Stripe model cleared with Stripe" as open.
- [x] Spec 0032: settled on 1 Jan 2027. The role names, the route prefix, the same database login with a flag (the separate login is closed), the access row on platform reads, `platform_settings` (owned and created by spec 0032), `platform.settings.manage` (owned by spec 0032) and `readPlatformContacts` for the emails. This spec's own five platform actions go into `PLATFORM_PERMISSIONS` in PR 3.
- [x] The update rule on `organizations`: settled on 2 Jan 2027 (Ayaz). Spec 0032's migration carries `organizations_platform_update`; this spec grants the column `statement_name` and adds no rule.
- [x] The nightly emptying of event payloads: settled on 2 Jan 2027 (Ayaz). An eighth function, `app.stripe_event_payloads_purge`, for `pns_relay`, capped, returning a count.
- [ ] A platform action to settle a refund part left unclear after 23 hours (send it again under a new key once Stripe shows no refund, or mark it failed so the amount comes back). Until it exists such a part stays `pending`, its request stays `sending`, and that wallet can open no new refund request. To decide before PR 5.
- [ ] Ayaz to confirm the two agent defaults of 2 Jan 2027 (rationale calls 74 and 75): a `REFUSED` repeat of a top up ends it; a `REFUSED` refund after a lost answer looks the refund up first.
- [ ] PR 1: how the Playwright test reaches the fake provider's payment page. The builder proposes it and stops for an answer.
- [ ] Rows 31, 32 and 34 (buy, recovery, void): call the four wallet commands, keep funds held on an unknown outcome, add the order number reader for label lines, and show the "short by" prompt.
- [ ] The ADR 0007 rules: `client_admin` in `labels.buy` (the main session's rules text PR and its policy row PR). ADR 0007 item 13 has closed "how the 3PL is paid" and "one wallet or several".
- [ ] A two person approval for large adjustments (a pending table), once a second platform person exists.
- [ ] A writer for `carrier_adjustment` entries, with the carrier adjustments spec.
- [ ] Auto reload as its own spec: its own consent with amounts, charges while the client is away, failure notices.
- [ ] ACH: the method choice on our screen, a fee per method.
- [ ] The daily reconciliation report of `ARCHITECTURE.md` section 12 rule 8 (ledger against Stripe's balance): not in scope row 29.
- [ ] Verify before the first live use: the length left for the statement suffix after Stripe's own prefix; how long after payment Stripe still refunds a card; Stripe's US fees, to set the fee.
- [x] Scope row 29: its "Done when" needs the fee, disputes, refunds and the 3PL share.
- [ ] `/sync`: `ARCHITECTURE.md` sections 6, 7 and 11.2 and `docs/blueprint.md` slides 23 and 24 (who holds the money, no service charge in the wallet, the tables built here); a runbook for the nightly wallet check and for a dead Stripe event.
