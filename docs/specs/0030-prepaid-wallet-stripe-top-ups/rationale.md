# 0030. Prepaid wallet and Stripe top ups: the reasoning

The build spec is [index.md](index.md). This file is the record of why: the problem, the options, the owner's answers, the calls made for him with their runner ups, and the sources. A build does not need it.

Edited 1 Jan 2027: wave A plan edits. What changed and why is under "Changed by the wave A plan" below.
Edited 2 Jan 2027: Ayaz's answers of 1 and 2 Jan 2027, under "Changed on 2 Jan 2027" below.

## Context

> ⚠️ Premise note:
> 1. This spec leans on two specs that are not built. Spec 0032 (platform role and finance screen shell) is written and accepted since 1 Jan 2027: the role names, the platform scope, `app.is_platform()`, the access row on platform reads and `platform_settings` are its own, and this spec builds on them. Spec 0029 gives the price snapshot and `reversalOf` in its PR 1. The migration here (slot 0023) can't merge before spec 0032 PR 1; it does not wait for spec 0029 PR 2.
> 2. The feature grew beyond the text of scope row 29. The owner's answers added a card fee, chargebacks, refunds of unused balance, saved cards, the amount owed to each 3PL and the platform's own actions. They stay in one spec because they all write the same two ledgers and share one webhook; they are built as six PRs.
> 3. Compliance: card data is in scope of PCI DSS (the card industry's security standard). It never reaches our systems, because only Stripe's hosted page takes it. Holding prepaid money for other companies' clients raises legal questions that no code answers; they are a gate for live keys and are listed in the Follow-up of `index.md`.
> 4. ADR 0007 item 9 put the platform console after Phase 2. ADR 0007 item 11 (1 Jan 2027) brings the platform role into Phase 2.

Every client is prepaid (ADR 0001): a label the wallet can't cover is blocked before anything is bought. ADR 0007 made the platform the holder of that money. Every client of every 3PL pays into Pack and Ship's own Stripe account, Pack and Ship pays the carriers, and for each label it owes the 3PL that 3PL's markup. So three parties must agree on the same cents: the client (what was paid in and spent), the 3PL (what it is owed), and the platform (what Stripe and the carrier say).

Money moves in places we don't control. A card payment is confirmed by Stripe after the client has left our page, the message can arrive twice, late or never, and a bank can take a payment back months later. A label purchase can time out with the money already spent. CLAUDE.md rule 2 answers this with a ledger that is only added to, unique by business event, in whole cents, and rule 11 with signed webhooks that are stored first and worked later.

The 3PL is a tenant, not the operator. It must see its clients' balances and its own share, and it must never be able to add money to a wallet, because the money is the platform's to answer for. Clients see their own wallet only, and never the 3PL's share (rule 8, ADR 0007 item 8). The rules around the money (fee, limits, payout terms) are not fully in the owner's hands and change over time, so he asked for them as settings he can change any day.

Nothing exists in code yet besides three policy actions and an empty Billing page. `ARCHITECTURE.md` section 11.2 and the blueprint (slides 23 and 24) describe a wallet held by the operator that also carries service charges; ADR 0007 wins over both until they are rewritten.

## Options considered

### Option 1: Our own ledger in Postgres, Stripe hosted Checkout for money in, credit from the signed webhook

Two insert only tables (the client wallet and the amount owed to each 3PL), a balance row kept by a trigger, holds in their own table. The client pays on Stripe's page; a worker credits the wallet from the signed event.

**Pros**:
- A label purchase can hold, debit and post the 3PL share in the same database transaction as the label and the stock.
- Row level security covers it like every other tenant table.
- Smallest card data duty: our apps never see a card.

**Cons**:
- We own the hard parts: exactly once credit, disputes, refunds, and the match between ledger and Stripe.
- The client waits for a webhook before the balance shows.
- The plain hosted page can't vary a fee by card type.

### Option 2: Let Stripe hold the balance (its customer balance or credit features)

Keep each client's prepaid amount as a balance on its Stripe customer, and read it from Stripe.

**Pros**:
- Far less code and no ledger tables.
- Stripe's own reports are the record.

**Cons**:
- No hold, and no way to debit inside the transaction that stores the label and issues stock. Rule 5's "keep funds held on an unknown outcome" can't be done.
- Every "does it fit" check is a network call to a third party.
- Our tenant rules and visibility rules don't reach it, and the 3PL share has no home.

### Option 3: Stripe Connect, each 3PL a connected account

Each 3PL onboards with Stripe; a top up is split by Stripe between the platform and the 3PL, and Stripe pays the 3PL out.

**Pros**:
- Stripe's own route for sharing money with third parties, with identity checks and payouts done by Stripe.
- The monthly payout and its records disappear from our side.

**Cons**:
- ADR 0007 item 2 says all wallet money goes to the platform, and the share is only known per label, long after the top up.
- 3PL onboarding, more webhooks, transfer reversals on voids: a spec of its own.
- The owner chose a monthly bank payout (answer of 1 Jan 2027).

### Option 4: Our own ledger, with an embedded payment form (Payment Element and PaymentIntents)

As Option 1, but the payment form sits inside our page.

**Pros**:
- Full control of the flow; the card type is known before payment, so a fee could follow the card rules exactly.
- No redirect.

**Cons**:
- More code in the browser and a larger card data duty than a hosted page.
- Scope row 29 and rule 12 say hosted Checkout only.

## Rationale

Three forces decide it. First, a label purchase must hold and debit the wallet in the same transaction as the label, the stock and the order status (rules 2, 4 and 5). Only a ledger in our own database can do that, which rules out Option 2. Second, the platform holds the money and the 3PL's share is only known when a label is bought, so the share is a second ledger and a monthly payment, not a split at payment time; that and the owner's choice rule out Option 3. Third, card data must never touch our servers and the owner asked for Stripe's hosted page, which rules out Option 4 for now. Its one real advantage, a fee that follows the card type, is recorded as the reason the fee starts at 0.

The rest follows from treating Stripe as an unreliable messenger about real money. A row is written before Stripe is asked to do anything, every call carries that row's key, every incoming event is stored once by its id and applied by a function that is safe to repeat, and a job asks Stripe directly when a message seems lost. The browser is never trusted to say that money arrived.

The 3PL can't create money in two places on purpose: the policy table gives it no such action, and the database refuses the entry types that add or remove money by hand unless the scope is the platform's. A wrong query or a future route can't open that door.

## Owner's answers

Round 1 (1 Jan 2027): a platform role comes in Phase 2 through spec 0032 · one USD wallet per client · monthly bank payout of the full 3PL share, no Stripe Connect · the client pays a listed card fee · any amount from $25, ceilings as optional settings · minimum balance is a warning, $25 · save the card with consent, never charge it yet · refunds asked for in the portal, approved by the platform, back to the original payment · a chargeback debits and freezes · Pack and Ship plus the 3PL's short name on the card statement.

Round 2 (1 Jan 2027): a fee line from platform settings, starting at 0 · the fee share goes back on a refund, with a setting to turn that off · an opt in tick box, for the client's own admin only · the platform alone decides refunds, the 3PL's admin is told · only money paid in can come out, newest first, credit given by the platform is postage only, a disputed top up gives nothing back · platform finance adjusts with a reason and a note, with an optional limit · one statement per month, due in a set number of days, later voids as minus lines · the data model confirmed as described.

## Calls made for the owner (runner up after the semicolon)

Accepted by Ayaz on 1 Jan 2027, calls 1 to 30:

1. The spec is a directory; one file.
2. Two ledgers, wallet and 3PL share, each insert only with a unique `event_key`; one ledger with an account column.
3. Anything pending lives outside the ledger; a status column with a one way update.
4. Stored balance, kept in the same transaction, checked nightly; a sum on every read.
5. A hold ends only by capture or release; an expiry by time (it would free money for a label that was really bought).
6. Eight entry types and no service charge type (call 26 added the ninth, `refund_out_reversal`); keep one reserved for service charges.
7. A purchase never takes the wallet below zero. A dispute or a carrier adjustment may, and then buying is blocked until a top up; no such exception.
8. One Stripe account, one Stripe customer per client, hosted Checkout with an inline amount; Payment Links.
9. Credit only from the signed webhook, on a paid session, against our stored amount, keyed by the Stripe payment id (the key changed while writing, see call 34); also from the return page (Stripe suggests it, the scope row forbids it).
10. A job asks Stripe about top ups still open after 15 minutes; webhook only, with a resend by hand.
11. Its own `stripe_events` table; reuse `webhook_inbox` (it is tied to a store).
12. Cards only at first; ACH from day one.
13. Test mode, a restricted key, the boot check, and a `PaymentProvider` port with a fake; the Stripe library called from the API.
14. Access by the policy table plus the platform role; supervisors reading the balance.
15. Four wallet commands that other specs call; those specs writing the tables themselves.
16. A share entry at purchase, a reversal at void, a monthly statement, a monthly bank payout; payable only after handoff.
17. No tax on a top up, Stripe's own receipts; our own receipts.
18. Billing with Wallet and Transactions tabs, export later; a CSV export now.
19. An archived client takes no top ups or holds and keeps its balance; no archiving while a balance remains.
20. An audit row and an outbox event on every money change, carrying the org, the client and the cents (the cents were dropped while writing, see call 38), and a rate limit on starting a top up; no limit.
21. Fee = percent rounded half up plus the fixed part, on top of the amount; grossing up so the platform nets the amount.
22. One fee setting for the whole platform; one per 3PL.
23. The daily ceiling counts the last 24 hours; the calendar day.
24. A frozen wallet refuses buying, refund requests and top ups; allow top ups.
25. The dispute debit is capped at what the top up still holds, an inquiry debits nothing, an early fraud warning only alerts; freeze on the warning.
26. A refund request holds the amount, approval debits and sends, a failed refund is credited back; debit only when Stripe confirms.
27. Emails for low balance, freeze and refund decisions; screen only.
28. A short statement name per 3PL as the card statement suffix; the full name cut short.
29. Fee and saved card for cards only; one session for every method.
30. `wallet_topups` takes the place of `payments`; keep the old name.

Made while writing (each can be overruled; calls 34 and 38 change a call the owner had accepted, so they need his yes):

31. The policies use `app.is_platform()` inside the `pns_app` rules, as spec 0029 does, so the two specs match. My first recommendation, a separate database login for platform reads, was passed to spec 0032 as an open point. It is closed: the owner chose the same login with a flag (ADR 0007 item 11; spec 0032, option 3 refused).
32. The second approval setting refuses an adjustment above the limit. The confirmed tables hold no pending adjustment, so a real two person flow is a Follow-up.
33. A platform user can open a refund request for a wallet, because the users of an archived client are outside its scope; leave archived balances to a later spec.
34. Changes call 9. The ledger key of a top up is our own top up id (`topup:<topup id>`), and the Stripe payment id is unique on the top up row. The effect is the same, one credit per payment, and the key is known before Stripe answers; the Stripe payment id as the ledger key, as first accepted.
35. A dispute is matched by its payment id. `stripe_charge_id` is kept for reference only; a lookup by charge.
36. Whether a card is saved is asked from Stripe when the screen needs it and answered as yes or no; a stored flag, or the card's brand and last digits.
37. Sanity bounds: a top up of at most $100,000, a fee setting of at most 10% and $10, a minimum setting of at least $1; no bounds.
38. Changes call 20. Events and audit rows carry ids and enums, not amounts, as `AGENTS.md` and spec 0029 ask. The usage meter of ADR 0007 item 9 reads the ledger by the entry id in the event; cents inside the event, as first accepted.
39. Three database guards: `WL001` (freeze), `WL002` (a hold must fit) and the entry types a scope may insert; code checks only.
40. A platform work list read across orgs by one function, because a platform scope names one org; one list per 3PL.
41. The platform can also correct the 3PL ledger with an `adjustment`; payouts only.
42. The rate limit is 10 starts per user per 10 minutes, counted from `wallet_topups`; per address.
43. A top up that never got a Stripe session is cancelled after one hour; left as `created`.
44. Problems with Stripe events go on the platform work list and not in `exceptions`, which needs a store.

## Changed by the wave A plan (1 Jan 2027)

The moderator's plan (`docs/reviews/2027-01-01-phase-2-wave-a-plan.md`, edits W1 to W17), spec 0032's section "Changes owed by other specs" and Ayaz's answers Q3 to Q5 (ADR 0007 items 16 to 18) changed the build spec as follows.

Decided by the owner or by an accepted spec:

45. No fallback `platform_settings` table. Spec 0032 creates it, and this spec adds nine keys to its registry; `platform_timezone` is spec 0032's (W1, plan C1).
46. The platform roles are `platform_admin` and `platform_finance`, on the same database login with a flag. Routes name actions through `PLATFORM_PERMISSIONS` and `@CanPlatform`, never a role string. `platform.settings.manage` belongs to spec 0032 (W2, W3).
47. A buyer's scope may write the two label share entries and may never read them (Q3, W7). Ayaz's yes named a client, a supervisor and an operator buying a label.
48. The ledger is tightened in the database: a `carrier_adjustment` needs the platform or the system, and a `void_refund` must match its `label_debit` exactly (Q4, W8). This adds a fourth guard, `WL003`, to the three of call 39.
49. The seven SECURITY DEFINER functions are approved, each with one login, no `PUBLIC` access, a pinned `search_path`, a row cap and a catalog test (Q5, W9).
50. The house 3PL's share is posted like any other, and its payout is marked internal, with no bank transfer and no bank reference (spec 0032).
51. The work list opens one target scope per 3PL, each with its access row (spec 0032). This narrows call 40: the one function still finds the lines across 3PLs, and the route reads each 3PL's lines inside that 3PL's own scope.
52. Each PR registers only its own audit actions, events, jobs and queues (W4). Return addresses come from `WEB_ORIGIN` (W5). The controllers live in `apps/api/src/billing/` (W13). `billing.refund-send` ignores a rejected request (W15). The Stripe adapter and `topUpFee` may be built before the migration slot (W16). The migration is slot 0023 (W17). User columns get a plain key to `users (id)` (W10). The migration grants update on `statement_name` only, and the rules of `organizations` stay with spec 0032 (W11).

Made while applying the edits, where the plan's short text left the how open (each can be overruled; runner up after the semicolon):

53. W6, "resend events left `received`": the route stores the event, then sends the job, and answers `500` when the send fails so that Stripe delivers again; a repeat of an event still `received` sends the job again. This needs no new function; a sweep by the 5 minute job, which would need an eighth SECURITY DEFINER function to list those events and so a new yes from Ayaz.
54. W12, the nightly report of a client without a wallet: `app.wallet_ledger_differences` returns those clients as rows of kind `no_wallet`, so the count of functions stays seven; a new finder.
55. W12, the Billing command is named `createWalletForClient` and writes no audit row of its own, because `client.created` is the record; its own audit action.
56. W7, how a buyer's scope writes without reading: the writer makes the id itself and inserts with `ON CONFLICT (event_key) DO NOTHING` and no `RETURNING`, and the capture and void commands answer `sharePosted` and `shareReversed` in place of the share row; a definer function that posts the share.
57. W7, staff whose scope covers every client can still read `partner_ledger` at the database level, because the read rule is the whole org scope; they are kept out by `partner.read`. Stated in the security model; a role check inside the read rule, which the database has no helper for today.
58. W8, the match is checked by a trigger, `app.wallet_entry_guard`, with error code `WL003`; a check inside `app.apply_wallet_entry`.
59. W9, the logins: the four Stripe event functions and the work list run as `pns_app`, the two job finders as `pns_relay`; caps of one row, 1,000 and 100.
60. The house payout: `partner_payouts.method` gains `internal`, set from `organizations.is_house` and never from the request, and a bank reference sent for the house 3PL is refused; a boolean column.
61. The freeze email goes to every person `readPlatformContacts` returns, with no role filter, because both platform roles do all money work; `platform_finance` only.
62. Spec 0032's allow list (its AC-6) is written out for this spec's tables: nine tables a platform command writes, and `wallet_disputes` closed to the platform; leaving it to the builder.

Two points were still open after these edits: the update rule on `organizations` that spec 0032 owed, and how the nightly job empties event payloads with only the seven functions. Both were settled on 2 Jan 2027, below.

## Changed on 2 Jan 2027

Ayaz answered the two open points, and three questions from the review of the Stripe adapter (`docs/reviews/2027-01-01-0030-pr1a.md`).

Decided by the owner:

63. An eighth SECURITY DEFINER function empties the payload of events older than 30 days: for `pns_relay` only, capped, returning a count, on the conditions of call 49. This changes call 49 from seven to eight.
64. The update rule on `organizations` goes into spec 0032's migration: a platform scope may update the row of its target 3PL, and only the column this spec grants.
65. A payment page stays open 35 minutes. The end time is stored on the top up and sent unchanged on every repeat, because Stripe counts its 30 minute floor when the call arrives.
66. The refund job stops sending a part after 23 hours and then checks Stripe, because Stripe may remove an idempotency key once it is 24 hours old. Anything unclear goes on the platform work list.
67. A statement name needs at least one letter, as Stripe asks of a statement suffix. It is capital letters and digits only, with no space.

Made while applying them (each can be overruled; runner up after the semicolon):

68. The purge is `app.stripe_event_payloads_purge(limit)`, 1,000 events per call, with the 30 days fixed inside the function so no caller can empty a younger event; the age as an input.
69. The 23 hours are counted from the part's `created_at`, which is the approval and so never later than the first call to Stripe; a new column for the first send.
70. The lookup is a port method `findRefund` that lists the payment's refunds and matches `metadata[refund_part_id]`. Exactly one match is taken. No match, several matches or no answer all count as unclear; treating "no match" as safe to send again under a new key, which the owner's "stop and check Stripe" rules out for the job.
71. An unclear part has no new status: it is a part still `pending` with no Stripe refund id after 23 hours, and the work list function finds it that way; a new status value.
72. The statement name keeps its shortest length of 2. The owner's answer named the longest length and the letter, not the shortest; a shortest length of 1.
73. The statement name is not stored on the top up. A name changed between two tries of one top up makes Stripe refuse the repeat, and that top up ends through the check of AC-15; a copy of the name on the top up row, which is a new column.

Left open, in the Follow-up of `index.md`: the platform action that settles an unclear refund part. The two points this paragraph also left open (a refused repeat of a top up, and a `REFUSED` refund after a lost answer) are closed below as calls 74 and 75.

Closed the same day, as agent defaults for Ayaz to confirm (the review's note 1 and MIN-2; runner up after the semicolon):

74. A `REFUSED` answer to a repeat of `createCheckout` ends the top up as `cancelled`, and the client starts a new one. Stripe refuses the repeat when too little time is left or the values changed, so trying again can't help; sending it again under a new key, which could open a second payment page for one top up.
75. A `REFUSED` answer from `createRefund` for a part whose earlier call got no answer first calls `findRefund`. One match takes that refund; anything else stays `pending` on the platform work list, and no money goes back to the wallet. Stripe answers a repeat of a refund that already went through with a refusal (`charge_already_refunded`), so taking the refusal as a failure would credit the wallet for money that also went back to the card; taking every `REFUSED` as final.

## What was checked in Stripe's docs

- A hosted Checkout Session in `payment` mode, its parameters, the 30 minute shortest expiry, and that fulfilment must come from a webhook handler that is safe to run twice and checks `payment_status`.
- The two success events, the failure and expiry events, the five dispute events, the three refund events and the early fraud warning event exist under those names.
- A webhook is verified on the raw body with the `Stripe-Signature` header, with a default tolerance of 5 minutes; events can arrive twice and out of order; a sandbox retries three times over a few hours.
- When a dispute opens, Stripe takes the disputed amount and a fee from the account balance at once and returns the amount if the dispute is won; a `warning_` status is an inquiry.
- A refund goes only to the original payment method, Stripe's fee is not returned, a refund can fail, and a payment under an open dispute can't be refunded.
- `setup_future_usage` `off_session` saves the method to the customer with a notice on Stripe's page; Stripe advises a legal and privacy check first.
- `statement_descriptor_suffix` is for card payments and at most 22 characters.
- Listing a customer's payment methods and detaching one exist as API calls.
- Stripe's automatic surcharge for Checkout is a private preview, US only, through a third party app.
- Read on 2 Jan 2027: for API v1 Stripe saves the status and body of the first request under an idempotency key, replays it on a repeat, `500` errors included, compares the parameters of a repeat with the first call and errors when they differ, and removes keys once they are at least 24 hours old, after which a reused key counts as a new request.
- Read on 2 Jan 2027: the list of refunds (`GET /v1/refunds`) takes `payment_intent`, `charge`, `created`, `limit` (1 to 100) and the two paging cursors, and each refund in it carries its `metadata`.
- From the review of the Stripe adapter, which quotes Stripe's pages: a Checkout Session's expiry may be 30 minutes to 24 hours after its creation, counted by Stripe; a statement descriptor suffix must hold at least one letter.

Not checked, and so not relied on: Stripe's US fee figures (the pricing page served another country), how long after payment a card can still be refunded, and the exact space left for the statement suffix. The surcharge limits quoted in the Follow-up come from Stripe's guide pages through a search summary and are pointers for the lawyer.

## References

**Project sources**:
- ADR 0007 (three levels, who holds the money, two price layers, visibility; items 11, 13, 14 and 16 to 18 of 1 Jan 2027); ADR 0001 item 3 (prepaid only); ADR 0002 (Shipped at label purchase, void).
- `docs/reviews/2027-01-01-phase-2-wave-a-plan.md` (edits W1 to W17, conflicts C1 to C3 and C8 to C15, answers Q3 to Q5, the migration slots).
- `docs/reviews/2027-01-01-0030-pr1a.md` (the review of the Stripe adapter: the expiry, refunds after 24 hours, the letter in the statement name).
- Spec 0032 (the platform scope, `PLATFORM_PERMISSIONS`, `platform_settings` and its registry, `readPlatformContacts`, the house 3PL, the allow list, and its section "Changes owed by other specs").
- `CLAUDE.md` rules 2, 4, 5, 8, 9, 10, 11, 12, 14; `ARCHITECTURE.md` sections 7, 11.2 and 12; `docs/blueprint.md` slides 23 and 24 and its payment and legal review line ("No cash transfer or withdrawal assumed").
- Spec 0029 (price snapshot, `reversalOf`, `app.is_platform()`, money levels); spec 0003 (row level security); spec 0005 (policy table); spec 0006 (audit and outbox); spec 0017 (the stock ledger pattern: insert only, a trigger for the balance, a nightly check); spec 0026 (webhook inbox).
- `packages/domain/src/policy/table.ts`, `packages/db/src/schema.test.ts` (`TABLE_CLASSES`), migration 0012 (stock ledger), `apps/api/src/common/idempotency-key.ts`.
- The installed skill `stripe-best-practices` (`SKILL.md`, `references/payments.md`, `references/security.md`, `references/connect.md`).

**Practices & standards**:
- An append only ledger with one entry per business event.
- Idempotency keys for every money command and every call to the payment provider.
- Store, then process: a webhook inbox with a unique event id.
- Persist before calling the provider; reconcile an unknown outcome, never repeat it blindly.
- Least privilege: a restricted API key, and database guards under the policy table.

**Links** (read on 31 Dec 2026 and 1 Jan 2027):
- Fulfil orders from Checkout: https://docs.stripe.com/checkout/fulfillment
- Create a Checkout Session: https://docs.stripe.com/api/checkout/sessions/create
- Save payment details during payment: https://docs.stripe.com/payments/checkout/save-during-payment
- Webhooks: https://docs.stripe.com/webhooks
- Types of events: https://docs.stripe.com/api/events/types
- How disputes work: https://docs.stripe.com/disputes/how-disputes-work
- Disputes API: https://docs.stripe.com/disputes/api
- Refund and cancel payments: https://docs.stripe.com/refunds
- Create a refund: https://docs.stripe.com/api/refunds/create
- List all refunds (read on 2 Jan 2027): https://docs.stripe.com/api/refunds/list
- Idempotent requests (read on 2 Jan 2027): https://docs.stripe.com/api/idempotent_requests
- List a customer's payment methods: https://docs.stripe.com/api/payment_methods/customer_list
- Detach a payment method: https://docs.stripe.com/api/payment_methods/detach
- ACH Direct Debit: https://docs.stripe.com/payments/ach-direct-debit
- Automatic surcharge in Checkout: https://docs.stripe.com/payments/checkout/surcharge/automatic-surcharge
- Restricted businesses: https://stripe.com/legal/restricted-businesses
