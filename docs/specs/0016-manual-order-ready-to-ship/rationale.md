# 0016. Manual order to Ready to ship: rationale

The decision record for [index.md](index.md). A build does not need this file.

## Context

> Premise note: the owner chose to let people save an order with an incomplete address or a product that is not in the catalog (Q1, answer C). When this feature ships, nothing can change such an order and nothing can cancel it, and every open order blocks archiving its client and changing its shipping mode (spec 0015). The recommendation was to hold incomplete orders back until edits exist. The owner accepted the stuck period knowingly and shortened it: completing an incomplete order moves to the start of wave 3. The design keeps the risk small in three ways: the server never saves an incomplete order unless the request says so, the form says before saving that the order cannot be changed or cancelled yet, and the fix is named as its own feature in Follow-up.

Feature 16 is the first slice of the order thread that a person can see. Spec 0013 built the one import step, the gates and the status machine, with no screen and no route. Nothing can create an order outside a test, the Orders page is a placeholder, and no person has yet checked on staging that an order reaches Ready to ship. This feature is where that check happens (spec 0013, Consequences).

The forces:

- **One way in.** `importOrder` is the only way to create an order (spec 0013 AC-13). Whatever this feature builds has to be a caller of it, not a second path.
- **Stock control is the default, and reservations arrive in wave 3.** Until then only a shipping only client's order can reach Ready; every other order waits in New with a reason (ADR 0006, build order). So orders that are saved and not Ready are the normal case from the first day, and they have to be visible somewhere.
- **The neighbours are being built at the same time.** Feature 17 owns the full queue, feature 19 (spec 0018) the drawer and notes, feature 20 holds and cancels, feature 21 edits, feature 22 CSV. Spec 0018 is written in the same hour and built in the same wave. Whatever 16 ships must be something they add to, not replace.
- **No edit and no cancel yet.** A saved order cannot be changed before the completing feature (start of wave 3) or cancelled before feature 20 (wave 4).
- **Customer details.** The form takes a name and an address. They are encrypted at rest, finance sees them masked (spec 0005 AC-6), and nothing may reach a log. This is the first feature that reads `DATA_ENCRYPTION_KEYS` and `DATA_INDEX_KEY`, and ADR 0006 ("Owed") asks it to check their shape at start.
- **A double click must not make two orders** (issue #14, rule 1), and a save with no answer must not be repeated blindly (the form rules of the reviews of 25 Dec 2026).
- **The look is settled.** Calm: five columns, details in a drawer, status only on All orders, one main button per screen.
- **Who.** The scope row and issue #14 say "staff"; the approved permission table (spec 0005) also lets client admins create orders.

Not deciding means features 17, 19 and 22 each guess the list answer, the module layout and where a waiting order shows, and the first real address is saved with keys nobody checked.

`ARCHITECTURE.md` and the blueprint do not disagree on this feature in a way that is still open. Slide 09 of the blueprint shows six columns and other tab names; ADR 0001 and the Calm choice settle that. Slide 07 says "paid or approved terms" where the architecture says "paid on the channel"; ADR 0006 item 5 settles that. Both say a manual order can be "draft or ready", and slide 08 files a draft under New, which is what this spec does.

## Options considered

### Option 1: A strict form and a Ready list only

The route refuses any order that cannot ship as typed (address problems, a product not in the catalog). The page shows the Ready to ship tab and nothing else.

**Pros**:
- No order is ever stuck for a reason the person could have fixed at the form.
- The smallest screen and the smallest route.

**Cons**:
- Orders still wait in New for reasons outside the form (stock check, a client that is not active), and with one tab they vanish after saving. Under stock control, the default, that is every order until wave 3.
- A person who lacks one detail loses everything typed.
- The owner asked for the opposite on the first point (Q1, answer C).

### Option 2: One create route on `importOrder` that warns before it saves, and a two tab list (chosen)

`POST /api/v1/orders` checks the order, refuses an incomplete one unless the request carries `allowIncomplete`, and hands it to `importOrder`. The page has Ready to ship and All orders; the second shows the status and the reason. (basis: spec 0013 AC-13, AC-14 (f); ADR 0006; the owner's answers)

**Pros**:
- An incomplete order is an ordinary New order with stored blockers. No new status, table or rule.
- Every saved order is findable, which the default stock mode needs anyway.
- The server, not the form, decides whether an incomplete order is saved, so one click on the main button can never do it.
- Features 17, 19 and 22 extend the same route, answer and page.

**Cons**:
- Incomplete orders exist before anything can complete or cancel them, and they block archiving their client.
- A second button and a warning state in the form.
- All orders is pulled forward from feature 17 in a thin form, so the edge between 16 and 17 moves a little.

### Option 3: A draft that is not an order yet

A drafts table holds unfinished forms. A draft becomes an order only when it is complete.

**Pros**:
- Nothing incomplete ever enters the order tables, so nothing can be stuck there or block an archive.
- A draft can be edited and deleted freely, with no versions or gates.

**Cons**:
- A new table with its own policies, a migration slot (ADR 0006 item 9), its own list and screen, and customer details stored in a second place.
- It does not help CSV and channel orders, which are kept incomplete in New by spec 0013 anyway, so the product would have two kinds of "not finished".
- The blueprint files a draft under New, and the owner wants the same status names for everyone.

## Rationale

Option 2 follows from the forces, not from taste. The import step already keeps an incomplete order and stores why it waits, so the cheapest honest model of "save what I have" is the one that exists: a New order with blockers. Option 3 builds a second model of the same thing and takes a migration slot in a wave that has two migrations queued. Option 1 cannot stand even on its own terms: with stock control as the default and reservations in wave 3, most saved orders wait in New for a reason no form can remove, so a second place to see them is needed whatever the answer to the draft question is.

The owner expressed a preference for saving incomplete orders (answer C). The recommendation was to refuse them until edits exist, because of the stuck period. Answer C works, and its cost is one the owner accepted with open eyes and then cut by moving the completing feature to the start of wave 3. What the design adds on top is that the cost cannot be paid by accident: `allowIncomplete` is a server rule, and the warning names the consequence before the click.

The two tab list is the smallest thing feature 17 can grow without rework. It uses the parts and the names the queue will keep (`DataTable`, `usePagedList`, page level tabs, `tab`, `clientId`, one item shape) and leaves out everything 17 owns. The key check sits in the env schema and in the pre deploy step because that is the only place where "a wrong key stops the deploy" is true: a check at first use would fail in the middle of someone's save.

## Decision log

Owner answers (Ayaz, 25 Dec 2026):

| Question | Answer |
| --- | --- |
| Q1. How strict is the manual order form? | C: the address and the products may both be incomplete; the form warns and a second button saves anyway. Against the recommendation (A, strict). |
| Q2. Who gets "New order"? | A: admin, supervisor and client admin, the table of spec 0005 as it is. |
| Should completing an incomplete order move forward? | Yes: a small feature of its own at the start of wave 3, right after this spec and spec 0018. The main session splits scope row 21 and amends ADR 0006. |

Calls made by the spec writer, none overruled (runner up after the slash):

1. Thin list: two tabs on one endpoint, four Calm columns plus Status on All orders, newest first, 50 a page, the sidebar client pick as the only filter. / Ready to ship tab only.
2. How 17 follows: it adds tabs, counts, filters, search, saved views, sort, selection and the fifth column; nothing shipped here is renamed.
3. The fifth column waits for rates in Phase 2. / Show it empty.
4. A waiting order shows on All orders with its first reason, and the toast after saving names the reason. / A message only.
5. No draft status and no draft table. / Option 3.
6. The form is a dialog, like "New product". / Its own page `/orders/new`.
7. Left out of the form: note (spec 0018 owns notes), service promise, tags, a back dated time, a client reference. / Promise as free text now.
8. The page's main button reads "New order". / "Manual order", as the blueprint words it.
9. `POST /api/v1/orders`; the server picks the manual store, the source, the time and the country. / `POST /orders/import`, the name in the architecture's illustrative table.
10. The key: a required `idempotency-key` header holding a UUID, one per opening of the form; a repeat answers `200` with the first order. The body may change until an order exists under the key; after an unclear save the form is locked. / Refuse a changed body with `409`, which needs a stored fingerprint and so a column.
11. The form rules of the reviews of 25 Dec 2026 apply as they are.
12. The list sends name, city and state only; finance gets them masked.
13. Both keys are required everywhere and checked at start and in the pre deploy step. / Check at API start only.
14. No new index now. / An index for All orders (a migration).
15. Never savable: no client, no line, a line with nothing in it, a bad quantity, a repeated product, a foreign product, an oversized field. Savable with a warning: any address gap, a description line, a product that is no longer active. / Also require a name or a company.
16. A description line is one text field stored in `title`. / A second field for a SKU code, stored in `external_sku`.
17. "Create order" is always the one main button; "Save anyway" is a plain button that appears only when the form found warnings and nothing worse. / Both always visible.
18. `allowIncomplete` in the body, checked by the server. / The form alone warns.
19. The list orders by `placed_at`. / `created_at`, as other lists do.
20. The Client field locks while a catalog line is on the order. / Clear the lines when the client changes.

After the wave 2 plan check (`docs/reviews/2026-12-25-wave-2-plan.md`, 25 Dec 2026), applied in place:

- This spec owns `ADDRESS_PROBLEM_LABELS` (its form needs the texts first) and the one `idempotency-key` helper in `apps/api/src/common/`; specs 0017 and 0018 reuse both.
- `latestNote` is spec 0018's field, always present, and it also appears in the `POST` answer because both use one item shape. The earlier sentence that spec 0018 does not change the two routes was too strong and is reworded.
- The "View" target of the toast sits in one function, and `apps/web/lib/orders.ts` names what it exports for spec 0018.
- Two key by slice: slice 1 is two key; slices 2 and 3 follow the path rule, checked per PR (owner's answer 3, the main session's call).
- The browser test makes its own clients; the free staging check gains a missing key case; two older browser tests stop using `/orders` as a placeholder.

One correction made on the way: the brief for round 2 counted "no name at all" as bad input of `importOrder`. It is not. The code accepts it and stores `name_missing` (spec 0013 AC-5, and `packages/domain/src/orders/address.ts`). Bad input is a `null` address field, a country that is not two letters, an empty line title and zero lines.

## References

**Project sources** (verifiable, in this repo):
- `docs/scope/oms-core.md`, row 16; GitHub issues #14 and #11
- `docs/adr/0006-phase-1-owner-answers.md` (build order, items 4, 5, 8, 9, and "Owed")
- Spec 0013 (`importOrder`, the gates, AC-3, AC-5, AC-13 to AC-16, Follow-up); `packages/db/src/orders/import.ts`, `packages/domain/src/orders/address.ts`, `packages/shared/src/orders.ts`
- Spec 0014 (`GET /api/v1/skus`, `SKU_NAME_MAX`, the form pattern) and its review of 25 Dec 2026 (the form rules)
- Spec 0015 (the manual store, AC-3 and AC-5 on open orders)
- Spec 0002 (`manual:` plus the idempotency key; the key ring and the index key); `packages/db/src/protection.ts`, `packages/db/src/ship-to.ts`
- Spec 0005 (the permission table, AC-6 masking); `packages/domain/src/policy/`
- `docs/reviews/2026-12-25-phase-1-setup.md` (the minor on `DATA_INDEX_KEY`)
- `docs/reviews/2026-12-25-wave-2-plan.md` (the contract with spec 0018, the two key split, the fixtures)
- `ARCHITECTURE.md` sections 8, 8.1, 13, 15; `docs/blueprint.md` slides 07, 08, 09; `design.md`; `design-refs/new-light/orders.webp`; `docs/handoff.md` (Orders layout: Calm)
- `AGENTS.md` (endpoints, cursor, authorization, web conventions)

**Practices & standards**:
- Idempotency keys for commands that create business records
- Fail fast on configuration: check secrets at start, not at first use
- Data minimisation: send only the personal details a screen shows

**Links** (web verified 25 Dec 2026):
- Render Blueprint YAML reference (`generateValue` gives "a randomized, base64-encoded, 256-bit value"; `sync: false` asks for the value by hand): https://render.com/docs/blueprint-spec
