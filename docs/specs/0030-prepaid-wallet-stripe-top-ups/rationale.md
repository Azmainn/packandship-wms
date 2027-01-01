# 0030. Prepaid wallet and Stripe top ups: the reasoning

The build spec is [index.md](index.md). This file is the record of why: the problem, the options, the owner's answers, the calls made for him with their runner ups, and the sources. A build does not need it.

## Context

> ⚠️ Premise note:
> 1. This spec leans on two specs that are not built. Spec 0032 (platform role and finance screen shell) is not written yet: the role names, the platform scope, `app.is_platform()`, the audit of platform reads and `platform_settings` are assumed here as spec 0029 assumes them. Spec 0029 gives the price snapshot and `reversalOf`. The migration here can't merge before both.
> 2. The feature grew beyond the text of scope row 29. The owner's answers added a card fee, chargebacks, refunds of unused balance, saved cards, the amount owed to each 3PL and the platform's own actions. They stay in one spec because they all write the same two ledgers and share one webhook; they are built as six PRs.
> 3. Compliance: card data is in scope of PCI DSS (the card industry's security standard). It never reaches our systems, because only Stripe's hosted page takes it. Holding prepaid money for other companies' clients raises legal questions that no code answers; they are a gate for live keys and are listed in the Follow-up of `index.md`.
> 4. ADR 0007 item 9 put the platform console after Phase 2. The owner's answer of 1 Jan 2027 brings the platform role into Phase 2, so that ADR needs one amending line (spec 0029 says the same).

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

31. The policies use `app.is_platform()` inside the `pns_app` rules, as spec 0029 does, so the two specs match. My first recommendation, a separate database login for platform reads, is passed to spec 0032 as an open point; if 0032 takes it, both specs change the same way.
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

Not checked, and so not relied on: Stripe's US fee figures (the pricing page served another country), how long after payment a card can still be refunded, and the exact space left for the statement suffix. The surcharge limits quoted in the Follow-up come from Stripe's guide pages through a search summary and are pointers for the lawyer.

## References

**Project sources**:
- ADR 0007 (three levels, who holds the money, two price layers, visibility); ADR 0001 item 3 (prepaid only); ADR 0002 (Shipped at label purchase, void).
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
- List a customer's payment methods: https://docs.stripe.com/api/payment_methods/customer_list
- Detach a payment method: https://docs.stripe.com/api/payment_methods/detach
- ACH Direct Debit: https://docs.stripe.com/payments/ach-direct-debit
- Automatic surcharge in Checkout: https://docs.stripe.com/payments/checkout/surcharge/automatic-surcharge
- Restricted businesses: https://stripe.com/legal/restricted-businesses
