# 0015. Client and store management: rationale

The decision record for [index.md](index.md). A build does not need this file.

## Context

> ⚠️ Premise note: this spec leans on two specs that are not built. Spec 0013 (feature 15, the order lifecycle) was written at the same time and owns the readiness gate that gives a client's status its meaning, so this spec is always built after its first slice; feature 23 owns connecting a Shopify store. Without the gate, a pause is a label and nothing more. The contract lines both specs share are written out in `index.md`, "Contracts with other specs", in the same words. The topic also covers two entities, clients and stores. They stay in one spec because they share one module, one drawer, one migration and the same rules; they ship as two PRs.

Spec 0009 built the first half of client management: an admin can create a client, everyone can read the clients in their scope, and a drawer shows one client with its stores. Nothing can be changed after that. A client is born Onboarding and stays there, its return address is always empty, the shipping only switch cannot be flipped, and the only store a client can have is the "Manual and CSV" one made with it. Phase 1 needs the rest before orders arrive: the readiness gate asks for an "active client", stock reservation asks whether a client is shipping only, and Shopify work needs a store row to connect.

The forces:

- **Status is read by others.** `ARCHITECTURE.md` section 8 lists "active client" among the gates for Ready to ship. So what a status means for orders is not this feature's alone to settle, and spec 0013 is written in the same wave.
- **Modules do not write each other's tables.** `CLAUDE.md` says OMS owns the order lifecycle and that order status changes only through `transition()`. Client management may not move an order.
- **The words in the scope row had no agreed meaning.** "Deactivate" is not a status; the data has `paused` and `archived`. "Contract version" names a number that nothing reads until pricing arrives in Phase 2. What a pause or an archive does to open orders and to the client's users was a business call nobody had made.
- **Nothing is ever deleted.** Clients and stores are archived (spec 0002). An archive therefore has to say what happens to everything that still points at the row.
- **A gap exists today.** `resolveScope` keeps an archived client in its users' scope, while `/me/context` hides it. The screen shows no client; the API still answers for it.
- **Stores are half defined.** The schema demands a shop domain for a Shopify store and holds one unique index over all rows, but has no status that says "not connected yet", and the app login may update every column of `stores`.
- **Some clients have no manual store.** Rows made before spec 0009's second slice (by tests or by hand on staging) lack it, and features 16 and 22 will assume it.
- **Wave 1 builds three features at once**, and only one migration may be open at a time (ADR 0006).
- **Shopify is only the first sales channel.** The owner expects Walmart, Etsy, Amazon and others later (25 Dec 2026). None is designed now, but a rule written as "every store with a domain" or "not Shopify" would have to be undone for the second channel.

Not deciding means each later feature guesses what Paused means, an archive strands orders and reserved stock, and an archived client's users keep reading its data through the API.

## Options considered

### Option 1: status as a gate that others read, changed only by commands (chosen)

Each status move is a named command that checks the move, writes an audit row and emits an event in one transaction. Other modules read the status or consume the event. This feature writes nothing outside its own tables and refuses an archive while orders are open. (basis: `CLAUDE.md`, Module ownership and rule 3; `ARCHITECTURE.md` section 13)

**Pros**:
- No cross module write, so it can be built in wave 1, right after spec 0013's first slice, on a short written contract.
- A pause and a restore are free to undo: no order was rewritten.
- The rules live in one pure function per entity, used by the API and by the web's buttons.

**Cons**:
- Its effect depends on other features honoring the gate; until they exist a pause does nothing.
- Refusing is less convenient than doing: an admin must clear a client's orders by hand before an archive.

### Option 2: cascade on every status change

A pause moves every open order to On hold with a note; an archive cancels open orders, archives the stores and disables the users; a resume and a restore undo exactly what the first step did.

**Pros**:
- The effect is visible everywhere at once: orders sit in the On hold tab, users are plainly disabled.
- An archive is one click however busy the client is.

**Cons**:
- It needs the hold and cancel commands of feature 20 (wave 4) and the deactivate command of feature 12, so client management could not ship in wave 1.
- Each undo must remember which rows it changed; a hold placed by a person for another reason must survive the resume. That bookkeeping is where such designs go wrong.
- One click cancels every open order of a client. A mistaken archive is expensive.

### Option 3: one generic edit endpoint

A single `PATCH` accepts every column, status included, and the screens decide which changes make sense.

**Pros**:
- The smallest API: one endpoint per entity.

**Cons**:
- The rules live in the web, so any other caller can skip them. `ARCHITECTURE.md` section 13 asks for business commands, not unrestricted status edits.
- An audit row can say only "updated", not "paused" or "archived".
- Guards such as "no open orders" become special cases inside a general update.

## Rationale

The force that settles it is module ownership. Client management cannot move an order, and the owner chose the answers that never ask it to: a pause only stops shipping (Q3), and an archive waits until the orders are finished (Q5). Once nothing cascades, the status only has to be correct, guarded and announced, which is Option 1. It is also the only option that fits the build order: Option 2 waits for features in waves 3 and 4, while spec 0013, written in the same wave, needs a status and an event it can rely on now.

The one place this spec reaches outside its module is `resolveScope`. The owner's answer Q6 (an archived client's users lose access, a restore gives it back) could have been built by disabling users, but that cannot be undone cleanly and belongs to feature 12. Leaving the archived client out of the scope does exactly what was asked, takes effect on the next request, reverses itself, and closes the gap that exists today. It is a tenancy change, so it is two key.

Refusing is the honest cost. Until feature 20 can cancel an order, an archive may wait on an order that cannot ship. That is accepted: a wrong mass cancel is far worse than a late archive, and nothing forces a client to be archived on a given day, because a pause already stops shipping.

## Decision log

### Owner answers (Ayaz, 25 Dec 2026)

| # | Question | Answer |
| --- | --- | --- |
| Q1 | Keep "contract version" on the client now? | No. Left out until pricing arrives; markup plans carry their own version in Phase 2 |
| Q2 | What must be in place before a client can be Active? | Nothing is forced. The drawer lists what is missing; an empty return address means returns come back to the warehouse |
| Q3 | Paused: what happens to open orders? | Only shipping stops. Orders keep arriving and keep their status and reserved stock |
| Q4 | Paused: can the client's users sign in? | Yes, as before, with a notice |
| Q5 | Can a client with open orders be archived? | No, finish them first. The same holds for a store |
| Q6 | Archived: what happens to the client's users? | They lose access to that client at once; a restore gives it back |
| Model | No new columns, stricter rules | Confirmed |
| Plan check 1 | Pausing a client lets orders arrive; pausing a store stops them. Keep both? | Yes. A client pause stops shipping; a store pause stops new orders, which are fetched when it resumes; the store action says so on screen |
| Plan check 3 | Is Shopify the only channel? | No, only the first. The channel changes of the plan check are accepted; no other channel is designed now |

Decided earlier and built on, not asked again (ADR 0006): Phase 1 has started; stock control is the default and shipping only is a switch per client; Shopify is built on a dev store with credentials per store, owned by feature 23.

### Calls made by the spec writer (none overruled by the owner; calls 13, 16 and 21 were reworded by the plan check, see below)

| # | Call | Runner up |
| --- | --- | --- |
| 1 | Admin only, under the existing `clients.manage`; no new permission | A separate `stores.manage` |
| 2 | Moves: activate, pause, resume, archive, restore; restore lands in Paused | No restore |
| 3 | "Deactivate" means pause or archive; the gate passes only for `active` | Onboarding passes the gate |
| 4 | `client.status_changed` through the outbox, no route; this feature never writes an order row | A direct call into the orders module |
| 5 | The shipping only switch works only with no open orders | Allow any time and let feature 18 react to an event |
| 6 | One `PATCH` for name, return address and shipping only; status through command endpoints | A status field on the `PATCH` |
| 7 | The code stays fixed for good (spec 0009's open point) | A rename while Onboarding through a narrow database function |
| 8 | The warehouse is shown, not editable | Editable while Onboarding |
| 9 | The create form stays name plus code | A longer create form |
| 10 | Return address stored as plain JSON, format checks only | Encrypt it like ship to |
| 11 | No pause or archive reason is stored | A reason list |
| 12 | Last save wins on an edit; a status command not allowed from the current status gets `409` | A version number on the row |
| 13 | Shopify is the only channel that can be added today, through a body that carries `channel`; the manual store can be renamed, never paused or archived | Let the manual store be paused |
| 14 | A new store starts `disconnected`, shown "Not connected"; only feature 23 makes it `active` | A new status `pending` |
| 15 | A Shopify store's shop domain is lower case, matches Shopify's pattern, and is fixed after create | Editable until first connect |
| 16 | Store commands for any store but the manual one: rename, pause (stops new orders from that store), resume, archive, restore to `disconnected`; an archived store keeps its domain | Free the domain on archive |
| 17 | Archiving a client leaves its store rows as they are | Archive the stores with the client |
| 18 | At most 100 stores per client | No limit |
| 19 | The migration adds the missing manual stores | Heal on first use |
| 20 | A status filter and a search on the list; the detail gains the new fields; one shape for every role | A shape per role |
| 21 | Five audit actions; two new event types (`store.created`, `store.status_changed`) plus `client.status_changed`, whose entry comes from spec 0013 slice 1; none routed by this spec | Events only where a consumer exists |
| 22 | This feature counts open orders with the shared list; it never writes them | Wait for an orders module service |
| 23 | Two PRs, as issue #3 slices them; references are project sources plus one checked Shopify link | One PR |

### Calls made while writing

| # | Call | Why |
| --- | --- | --- |
| W1 | The setup list has three lines (return address, users, sales channel), shown to an admin while the client is Onboarding | Q2 says the drawer lists what is missing; these are the three things this phase can know. Later features add their own lines |
| W2 | `userCount` on the client detail, a number only for an all clients scope | The users line needs a source. A count taken under a narrower scope would differ by viewer, so it is null there |
| W3 | The paused notice is an inline notice on Overview, for a caller with `clients.read` and without `clients.manage`, naming up to three clients | Q4 asks for a notice; Overview is where every user lands, and the wording works for staff and client users alike. A notice on every page would change the shell of spec 0008 |
| W4 | A `disconnected` store reads "Not connected" (grey) until its first sync and "Disconnected" (red) after | One status covers both cases (call 14); the sync time tells them apart with no new column, and red stays for a lost connection as spec 0009 set |
| W5 | Every write answers the whole `ClientDetail` | One refresh path for the drawer |
| W6 | Every client edit and command locks the client row `FOR UPDATE`; store endpoints lock the client row `FOR NO KEY UPDATE`, then the store row `FOR UPDATE` | Only `FOR UPDATE` excludes the lock an order insert takes on its client, so every fact an import reads stays true. The lighter client lock on store endpoints avoids a deadlock with an import, which locks the store first (plan check, ruling 1) |
| W7 | `SHOP_DOMAIN_TAKEN` carries `sameClient` and nothing else | The admin needs to know whether to restore; a store of another client or org is never described |
| W8 | A pasted shop address loses its scheme and path before the check | Admins paste the admin page's address; refusing it would be a needless `422` |
| W9 | The database also holds the shop domain pattern (in a Shopify branch) and "a manual store is always active" | A rule that features 23 and 24 rely on should not live in one service only |
| W10 | No event for an edit | No module reacts to a name or an address, and the switch is refused while any order is open |
| W11 | Region is a fixed list of two letter codes (states, the district, territories, military) | US domestic parcel only (`CLAUDE.md`, Scope guard) |
| W12 | The whole migration ships in slice 1 | One migration open at a time (ADR 0006 item 9) |
| W13 | The race between an import and an archive: spec 0013 owns the import side and the description; this spec owns "lock, then count" and an end to end test, and never edits `importOrder` | Plan check, ruling 1: the first draft of each spec named the other as owner. One owner per side, and the test here proves both together |
| W14 | The lists `CLIENT_STATUSES`, `STORE_STATUSES` and `STORE_CHANNELS` move to the domain package and are exported again from shared | The move tables and the add store union live in the domain package, which cannot import shared. The plan check named the two status lists; the channel list has the same problem |

### Changes after the wave 1 plan check (25 Dec 2026)

The moderator's check of specs 0013, 0014 and 0015 (`docs/reviews/2026-12-25-wave-1-plan.md`) and the owner's answers at its end changed this spec in place. Status stays `Proposed`.

| Finding | What changed here |
| --- | --- |
| Ruling 1: one owner per side of the archive race | AC-19 is now this spec's half only (lock, then count, and an end to end test). Task 16, its consequence and its Follow-up line are gone. An import refused for its store carries `STORE_NOT_ACTIVE` |
| Ruling 1 (b): facts can be stale | All five client commands and the edit take `FOR UPDATE` (AC-1, AC-3, AC-4) |
| Ruling 1 (c): deadlock on store commands | Store endpoints lock the client row `FOR NO KEY UPDATE`, then the store row `FOR UPDATE` (AC-10, AC-11) |
| Ruling 2: a pull never loses a refused order | The Follow-up for features 23 and 24 says so |
| Ruling 4: this spec always follows spec 0013 slice 1 | Every "if built first" text is gone; the spec reuses `statuses.ts` and the registry entry; the build plan names the order of merges |
| Channel table, four rows | The domain CHECK is a Shopify branch (AC-12); the add store body carries `channel` (AC-10); the store commands serve any store but the manual one (AC-11); the setup list line reads "Sales channel" (AC-9) |
| Conflict 1 | AC-6 asserts one outbox row and unchanged orders, and no longer speaks for the gate; AC-18 says "none routed by this spec" |
| Conflict 5 | Payloads: `store.created` `{ storeId, channel }`, `store.status_changed` `{ storeId, from, to }` |
| Owner: both meanings of pause stay | The store Pause dialog says what it does (AC-11, AC-15) |
| Can be fixed while building | The status and channel lists move to the domain package (W14); the two known fixtures are named in task 1 |
| Wrong file name | The "code read" list already named `catalog.ts`, in short form after `tenancy.ts`. It now spells out both paths and which table is in which, and `index.md` names both schema files |

## Evidence: what exists and what is missing

| Exists today | Missing, built here |
| --- | --- |
| Create, list and read of clients; the read only drawer (spec 0009) | Edit, status commands, list filter and search |
| `clients.status`, `shipping_only`, `return_address`, `archived_at`; column grants that fix `code` (migration 0007) | Any way to change them through the API |
| `stores` with `channel`, `shop_domain`, `status`, `last_synced_at`; one manual store per client by a unique index | Adding a Shopify store; store commands; column grants on `stores`; the manual store for older clients |
| `clients.manage` (admin) and `clients.read` (all six) in the policy table (spec 0005) | Nothing: no new action |
| `recordAudit`, `emitEvent` and their registries (spec 0006) | Five audit actions, three event types |
| `resolveScope` (spec 0003), which keeps archived clients for client roles | The archived filter for client roles |
| `/me/context`, which already hides archived clients (spec 0008) | Nothing |
| `orders` with `status` and `client_id`, `store_id` (spec 0002) | The shared list of open statuses (spec 0013 slice 1 creates it) |
| `orders` has a foreign key to `stores` and none to `clients` | `orders_client_fk` arrives with spec 0013 slice 1; the lock rules here rely on it |

Code read for this spec: `packages/db/src/schema/tenancy.ts` (`clients`), `packages/db/src/schema/catalog.ts` (`stores`), `packages/db/src/schema/orders.ts`; `packages/db/src/scope.ts`; `packages/db/migrations/0001_row_level_security.sql`, `0004_policy_hardening.sql`, `0007_client_rules.sql`; `packages/shared/src/clients.ts`, `audit.ts`, `events.ts`, `me-context.ts`; `packages/domain/src/policy/table.ts`; `apps/api/src/clients/`; `apps/api/src/auth/session.guard.ts`, `me.service.ts`; `apps/api/src/invites/invite.service.ts`; `apps/web/app/(app)/stores/page.tsx`; `apps/web/components/app/client-drawer.tsx`, `clients-panel.tsx`; `apps/web/lib/status.ts`, `paged-list.ts`.

Conflicts between the sources, and how each was settled:

- `ARCHITECTURE.md` section 7 lists `clients.contract_version`, `clients.markup_plan_id` and `stores.credentials_ref`; the accepted spec 0002 left them out. Q1 drops the first; the others arrive with Phase 2 and feature 23.
- Issue #3 names three channels; specs 0002 and 0009 have two, with one "Manual and CSV" store. The specs stand. Issue #3's third slice (users) is feature 12.
- The scope row says "deactivate"; see call 3.
- `ARCHITECTURE.md` and the blueprint agree on this feature: both say "client plus contract" for onboarding and "active client" for the gate.

## References

**Project sources** (verifiable, in this repo):
- `docs/scope/oms-core.md`, row 11 (intent and "Done when"); GitHub issue #3, slices 1 and 2
- `CLAUDE.md`: Module ownership, rules 3, 9, 10 and 13, the Scope guard
- `ARCHITECTURE.md` sections 2, 6, 7, 8, 13 and 16; `docs/blueprint.md`, readiness gates and onboarding
- ADR 0006 (`docs/adr/0006-phase-1-owner-answers.md`): items 4, 6, 8 and 9
- The wave 1 plan check and the owner's answers at its end (`docs/reviews/2026-12-25-wave-1-plan.md`); spec 0013 (the gate, `importOrder`, `orders_client_fk`, the open statuses list)
- Spec 0002 (clients, stores, the manual store, no deletes), spec 0003 (`resolveScope`, row level security), spec 0005 (policy table, `404` for out of scope), spec 0006 (audit and events), spec 0008 (drawer, `/me/context`, the archived rule), spec 0009 (create and read, migration 0007, the follow up that names this feature)
- `AGENTS.md`: the endpoint, authorization, audit and web conventions; the "Clients and stores" line

**Practices & standards**:
- Business commands over generic status edits
- State changes, their audit row and their event in one transaction (outbox)
- Least privilege by column grants
- No existence leak: an out of scope record answers the same as a missing one
- Archive marks over deletes; a unique key that survives an archive
- Keyset pagination for lists

**Links** (web verified 25 Dec 2026):
- Shopify, authorization code grant (the shop domain pattern, anchored at both ends): https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/authorization-code-grant
