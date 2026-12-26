# 0015. Client and store management

**Date**: 2026-12-25
**Status**: In Progress

## Summary

This spec lets an admin run a client after it is created: edit its name, return address and shipping only switch, move it between Onboarding, Active, Paused and Archived, and add, rename, pause and archive its stores. A client's status is a gate that other features read: only an Active client's orders can ship, and this feature never touches an order itself. Pausing a client only stops shipping, pausing one store stops new orders from that store, an archive is refused while orders are open and takes the client away from its own users, and a restore gives it back. For building, it means no new table or column, one migration with stricter rules, twelve new endpoints for clients and stores, and a client drawer that an admin can act from.

**Owner basis (25 Dec 2026)**: Ayaz answered the six owner questions (Q1 to Q6), confirmed the data model ("no new columns, stricter rules") and overruled none of the recommended calls. After the wave 1 plan check (`docs/reviews/2026-12-25-wave-1-plan.md`) he added two answers. A client pause stops shipping and a store pause stops new orders, which are fetched when the store resumes; both meanings stay, and the store action says so on screen. Shopify is only the first sales channel (Walmart, Etsy, Amazon and others come later), so every Shopify rule here sits in a channel branch, and no other channel is designed now. The full list is in [rationale.md](rationale.md), "Decision log".

Scope row: feature 11 in `docs/scope/oms-core.md` (GitHub issue #3, slices 1 and 2). Build approach: Tracer Bullet. Tier: GA. Two key (both developers approve): slice 1 holds a migration and a change to `resolveScope` (tenancy); slice 2 writes tenant tables.

## Requirements

**User stories**:
- As an admin, I want to correct a client's name and set its return address, so that the record is right before orders ship.
- As an admin, I want to switch a client to Active when it is ready, pause it when shipping must stop, and archive it when it leaves, so that the client's state is one click and always on record.
- As an admin, I want to add a client's online store before it is connected (Shopify is the first channel), so that onboarding does not wait for the connection work.
- As an admin, I want to pause or archive one store without touching the client's other stores.
- As a client user, I want to be told when my account is paused, so that I know why nothing ships.
- As the owner, I want an archived client's users shut out at once and no order or stock left hanging, so that leaving is clean.
- As the builder of the order lifecycle (spec 0013), I want one clear status to read and one event to listen to, so that the "active client" gate has a single source.

**Acceptance criteria** (AC-1 to AC-9 are the client, AC-10 and AC-11 the stores, AC-12 the migration, AC-13 the reads, AC-14 to AC-18 permissions, screens and proof, AC-19 this spec's half of the race between a new order and an archive):

- **AC-1 (edit)**: An admin sends `PATCH /api/v1/clients/:id` with at least one of `name`, `returnAddress` and `shippingOnly`, and gets `200` with the client. The name is trimmed and must be 1 to 120 characters. The body is strict: any other key (for example `code`, `status`, `warehouseId` or `orgId`) answers `422 VALIDATION_FAILED` and writes nothing. One transaction locks the client row `FOR UPDATE`, saves only the fields whose value differs from what is stored, and writes one `client.updated` audit row that names those fields. An edit that changes nothing answers `200` and writes no audit row. An archived client answers `409 CLIENT_ARCHIVED`. No endpoint changes the code or the warehouse. Changed after review (26 Dec 2026): a body with `returnAddress` must also carry `previousReturnAddress`, the address the person saw when the form opened. It is compared under the row lock; when the stored address differs the answer is `409 CLIENT_ADDRESS_CHANGED` with the current address, nothing is saved, and the form shows it. Saving again replaces it on purpose. Name and shipping only keep "the last save wins".
- **AC-2 (return address)**: `returnAddress` is `null` (clears it) or an object with `name` (1 to 100), `company` (up to 100, optional), `address1` (1 to 100), `address2` (up to 100, optional), `city` (1 to 60), `region` (a two letter US state, district, territory or military code from the fixed list, in capitals), `postalCode` (five digits, or five digits, a hyphen and four digits) and `phone` (7 to 20 characters of digits, spaces and `+ ( ) - .`, optional). `country` is always stored as `US`; a body that sends another country is refused. Every text is trimmed; an optional field sent empty is stored as absent. Any other key is refused. A bad value answers `422` naming the field as `returnAddress.<field>`. These are format checks only; no outside service is called.
- **AC-3 (shipping only)**: A request that changes `shippingOnly`, in either direction, is refused with `409 CLIENT_HAS_OPEN_ORDERS` and `details.count` while the client has at least one open order (counted under the `FOR UPDATE` lock of AC-1), and nothing else in that request is saved. With no open order it is saved, and the `client.updated` audit row carries the new value. A new client still starts with stock control (`shipping_only` false). No event is emitted for an edit.
- **AC-4 (status commands)**: Five endpoints change a client's status and nothing else does: `activate` (Onboarding to Active), `pause` (Active to Paused), `resume` (Paused to Active), `archive` (Onboarding, Active or Paused to Archived) and `restore` (Archived to Paused). Each takes an empty strict body and answers `200` with the client. One transaction takes `FOR UPDATE` on the client row (all five commands: the lighter lock a plain update takes would not wait for an order insert in flight), checks the move, sets `status` (and `archived_at` to now on archive, to null on restore), writes one `client.status_changed` audit row with `from` and `to`, and emits one `client.status_changed` event with payload `{ clientId, from, to }`. If any part fails, none is written. A command the current status does not allow answers `409 CLIENT_STATUS_CONFLICT` with `details.status` (the current status) and writes nothing. Of two same commands at the same moment, one succeeds and the other gets that `409`.
- **AC-5 (archive needs no open orders)**: `archive` counts the client's open orders after it holds the `FOR UPDATE` lock on the client row. An open order is one whose status is in `OPEN_ORDER_STATUSES`, the shared list of spec 0013 (every status except `SHIPPED`, `DELIVERED`, `CANCELLED`). With one or more, it answers `409 CLIENT_HAS_OPEN_ORDERS` with `details.count` and writes nothing. Archiving leaves the client's store rows, user rows and scope rows exactly as they are.
- **AC-6 (orders are never touched)**: No endpoint in this spec inserts, updates or deletes a row in `orders`, `order_lines` or any other table of the orders module; it only counts orders. A test seeds orders in several statuses, runs pause, resume, archive (after the open ones are closed) and restore, and finds every order row unchanged and exactly one `client.status_changed` outbox row per command. The test asserts nothing about routes or jobs, so it stays true when spec 0013 adds its route.
- **AC-7 (archived: the client's users lose access)**: `resolveScope` leaves an archived client (either mark: `archived_at` set or `status` `archived`) out of the scope of a `client_admin` or `client_viewer`. From that user's next request, `GET /api/v1/clients` does not list it, `GET /api/v1/clients/:id` answers `404 NOT_FOUND`, and row level security hides every row of that client from them. No session is ended, and no `users` or `user_scopes` row changes. A user with no client left can still sign in and sees no client. After `restore` the same user sees the client again on the next request. Admin and finance keep all clients, and a supervisor and an operator keep the archived clients of their warehouses, so staff can still read the history. Changed after review (26 Dec 2026): people and open invites that also belong to a live client of the caller stay visible and revocable, so archiving one of a client admin's clients never hides who can reach the other. What belongs only to the archived client is hidden. Accepting an invite that names both opens only the live client. A client admin who resends such an invite gets `409 CLIENT_ARCHIVED`, with the advice to revoke it and invite again.
- **AC-8 (paused: users carry on, with a notice)**: Pausing changes nothing about who can sign in or what they may do: a paused client stays in every scope it was in. The Overview page shows an inline notice (not a toast) to a caller who holds `clients.read` but not `clients.manage` when at least one client in their scope is paused. It names up to three paused clients, adds "and more" when there are others, and says that orders keep arriving but nothing ships until the warehouse team resumes the account. The notice is gone on the next load after a resume.
- **AC-9 (activation forces nothing)**: `activate` checks the status only. While a client is Onboarding, the drawer shows a caller who holds `clients.manage` a setup list with three lines, none of which blocks the Activate button: Return address ("Added", or "Not added. Returns come back to the warehouse."), Users (the number of users, or "No user invited yet" beside the "Invite user" link), and Sales channel ("Connected", "Added, not connected", or "None. Manual and CSV orders only."). The Sales channel line is computed over the client's stores that are not the manual store, whatever their channel. The users line reads `userCount` from the client detail. Changed by the owner (26 Dec 2026): Users counts people with access and open invites, for example "1 user, 1 invited"; the Return address line shows the address itself, and the drawer does not repeat it while the list is there.
- **AC-10 (add a store; Shopify is the first channel)**: An admin sends `POST /api/v1/clients/:id/stores` with `channel`, `name` (trimmed, 1 to 120) and the channel's own fields, and gets `201` with the client. The body is a union on `channel`. Today its only member is `shopify`, whose own field is `shopDomain`, so a later channel adds a member and changes nothing else. `manual`, a missing channel or an unknown one answers `422` naming `channel`. In the Shopify branch the domain is trimmed, put in lower case, loses a leading `http://` or `https://` and anything from the first `/`, and must then match `^[a-z0-9][a-z0-9-]*\.myshopify\.com$` and be at most 100 characters; otherwise `422` naming `shopDomain`. One transaction locks the client row `FOR NO KEY UPDATE` and writes the `stores` row (the channel from the body, status `disconnected`, no sync time), one `store.created` audit row and one `store.created` event with payload `{ storeId, channel }`. A domain that any store row already holds, archived ones too, answers `409 SHOP_DOMAIN_TAKEN` with `details.field` `shopDomain` and `details.sameClient` (true only when that store belongs to this client), and writes nothing. A client that already has 100 stores answers `409 STORE_LIMIT_REACHED`. An archived client answers `409 CLIENT_ARCHIVED`. No endpoint in this spec creates a manual store, stores a credential, or moves a store to `active` from `disconnected`; connecting is feature 23.
- **AC-11 (rename, pause, archive and restore a store)**: `PATCH /api/v1/clients/:id/stores/:storeId` with `name` renames any store that is not archived, the manual store too; an archived store answers `409 STORE_ARCHIVED`. Four commands change the status of any store except the manual store, whatever its channel: `pause` (Active to Paused), `resume` (Paused to Active), `archive` (Active, Paused or Disconnected to Archived, with `archived_at` set) and `restore` (Archived to Disconnected, with `archived_at` cleared). Pausing a store stops new orders from that store (spec 0013's `importOrder` refuses them with `STORE_NOT_ACTIVE`); orders already here carry on, and orders placed meanwhile are fetched after a resume (features 23 and 24). The rename and the four commands lock the client row `FOR NO KEY UPDATE`, then the store row `FOR UPDATE`. A command writes one `store.status_changed` audit row and one event with payload `{ storeId, from, to }`, in one transaction. A move the current status does not allow answers `409 STORE_STATUS_CONFLICT` with `details.status`. `archive` is refused with `409 STORE_HAS_OPEN_ORDERS` and `details.count` while the store has an open order. Any of the four on the manual store answers `409 MANUAL_STORE_FIXED`; the code tests for `channel = 'manual'`, never for "not Shopify". Every store endpoint answers `409 CLIENT_ARCHIVED` when the client is archived, and `404 NOT_FOUND` ("Store not found") when the store is not one of that client's. The shop domain and the channel never change.
- **AC-12 (migration)**: One forward only migration (the builder takes the next free number) puts six rules in the database. (1) Every client without a manual store gets one (channel `manual`, name "Manual and CSV", status `active`), archived clients too; an existing manual store that is not `active` is set to `active` with `archived_at` null. (2) On `clients` and on `stores`, `status` and `archived_at` are made to agree, then a CHECK holds `(status = 'archived') = (archived_at IS NOT NULL)`. (3) A CHECK holds that a manual store is `active` and has no shop domain. (4) A CHECK holds that `clients.return_address` is null or a JSON object. (5) The shop domains of Shopify stores are put in lower case, then a CHECK written as a channel branch (`channel <> 'shopify' OR ...`) holds the AC-10 pattern for them (with the cast to `text`, as migration 0007 does for codes); it says nothing about a store of another channel. (6) `pns_app` may update only `name`, `status`, `last_synced_at` and `archived_at` on `stores`, so an update of `client_id`, `channel` or `shop_domain` fails with `permission denied` in any scope. A stored domain that breaks rule 5, or a manual store that holds a shop domain (rule 3), makes the migration fail: the deploy stops and the old version keeps serving. `docs/runbooks/deploy.md` gains the query that finds such rows first. The migration works with the API version before it. A seventh rule (review, 26 Dec 2026) splits the policy on `invites`, so an invite that also names a live client of the caller stays readable and revocable.
- **AC-13 (reads)**: `GET /api/v1/clients/:id` adds `shippingOnly`, `returnAddress`, `updatedAt` and `userCount` to the client, and `shopDomain` and `lastSyncedAt` to each store. `userCount` is the number of users with status `invited` or `active` that hold a scope row for this client; it is a number only when the caller's scope is all clients, and null otherwise. `GET /api/v1/clients` gains two optional query params. `status` (one of the four statuses) keeps only that status; without it the list leaves archived clients out, as today. `q` (trimmed, 1 to 120 characters) keeps clients whose name contains it or whose code starts with it, ignoring letter case, with `%`, `_` and `\` taken as plain characters. Both apply before paging; order, cursor and `limit` are unchanged. A bad `status` or `q` answers `422`. One response shape serves every role. `invitedCount` (26 Dec 2026) is the number of open invites that name this client, with the same null rule.
- **AC-14 (permissions and isolation)**: Every write endpoint here carries `@Can("clients.manage")`, held by admin only; no new action is added to the policy table. The other five roles get `403 FORBIDDEN` and the usual `authz.denied` audit row, and nothing else is written. A client or store of another org, or an id that does not exist, answers `404 NOT_FOUND` with no audit row. No tenant id is read from a body. An API test inside `pnpm run ci` checks every line of the role table in Feature design, AC-6, AC-7 and the database rules of AC-12 as `pns_app`.
- **AC-15 (admin screens)**: On `/stores` the list has a search field and a status filter (All, Onboarding, Active, Paused, Archived), both kept in the URL as `q` and `status`, with an empty state for "no match". For a caller who holds `clients.manage` the client drawer has one main button by status (Onboarding: "Activate"; Active: "Edit"; Paused: "Resume"; Archived: "Restore") and a menu with the other actions the status allows (Edit, Pause, Archive, and "Invite user" for a caller who also holds `invites.manage`, as today). Pause and Archive ask for confirmation in a dialog that says what will happen; a refusal for open orders is shown in that dialog with the count. "Edit" opens a form with Name, the Shipping only switch and the return address fields, with each `422` or `409` shown at the field it names. The Stores section has "Add Shopify store" (Name and Shop domain) and a menu per store (Rename; Pause or Resume; Archive or Restore); the manual store offers Rename only. A store's Pause and Archive ask for confirmation too, and the Pause dialog says: "Stops new orders from this store. Orders already here carry on, and orders placed meanwhile are fetched when you resume it." Every success shows a toast and refreshes the drawer and the list. An archived client offers Restore only.
- **AC-16 (read only views and labels)**: For a caller without `clients.manage` (the "Your clients" drawer on Overview) the drawer shows the return address and the shipping mode ("Stock control" or "Shipping only") and has no edit control, no status action and no store action. Each store shows its shop domain (Shopify only) and "Last sync" (the time, or "Never"). A `disconnected` store that has never synced reads "Not connected" with a grey dot; one that has synced before reads "Disconnected" with a red dot. The manual store shows no "Last sync", because it never syncs (owner, 26 Dec 2026). The system health lines on Overview show only to a caller who holds `audit.read`.
- **AC-17 (browser test)**: A test inside `pnpm e2e` walks the thread. The admin edits a client's name and return address, sees the setup list, activates it, and pauses it; that client's user sees the paused notice on Overview and can still open the client. The admin resumes it, adds a Shopify store (shown "Not connected"), renames it, archives it and restores it. The admin archives the client; the client's user then sees no client and gets `404` for it. The admin finds it under the Archived filter, restores it, and the user sees it again. The search and the filter survive a reload. Axe finds nothing serious on `/stores` with the drawer open.
- **AC-18 (audit and events)**: The audit registry gains `client.updated`, `client.status_changed`, `store.created`, `store.updated` and `store.status_changed`, each with `client_id` set. The event registry gains `store.created` (payload `{ storeId, channel }`) and `store.status_changed` (payload `{ storeId, from, to }`), each with `client_id` set on the event row. `client.status_changed` (payload `{ clientId, from, to }`) is already in the registry from spec 0013 slice 1; this spec emits it. None is routed by this spec. Details and payloads hold ids, field names, statuses, the channel and booleans only: never a client name, an address, a phone number or a shop domain. A test reads the audit rows of the AC-17 path and finds none of those values.
- **AC-19 (lock, then count, proven end to end)**: Spec 0013 owns the import side of the race between a new order and an archive, and its description (spec 0013 AC-14). This spec owns its own half only: `archive` of a client takes `FOR UPDATE` on the client row, and `archive` of a store takes `FOR UPDATE` on the store row, before it counts open orders. A test in this feature calls the merged `importOrder` and an archive of the same client at the same moment, at least 50 times, and always finds one of two outcomes: the order exists and the archive got `409 CLIENT_HAS_OPEN_ORDERS`, or the client is archived and the import was refused with `CLIENT_ARCHIVED` and left no order. The same test runs for a store, where the outcomes are `409 STORE_HAS_OPEN_ORDERS`, or an import refused with `STORE_NOT_ACTIVE` that left no order. This feature never edits `packages/db/src/orders/`.

## Decision

**Chosen option**: Option 1: status as a gate that others read, changed only by commands (see [rationale.md](rationale.md)).

A client's and a store's status change only through named commands that check the move, write an audit row and emit an event in one transaction. Other modules read the status or consume the event; this feature never writes into their tables, and it refuses a change (archive, the shipping only switch) while orders are open, with no cascade of its own. (basis: `CLAUDE.md`, Module ownership; `ARCHITECTURE.md` section 13, business commands; owner answers Q3, Q5 and Q6)

**Implementation skills**: `nestjs` · `nestjs-data` · `nestjs-testing` · `supabase-postgres-best-practices` · `shadcn` · `tanstack-query` · `tanstack-table` · `playwright-cli` (all in `.agents/skills/`)

## Feature design

### Where things live

| What | Where (follow what spec 0009 left in place) |
| --- | --- |
| Return address schema and the region list, the edit input schema, the client and store status moves, the add store input (a union on `channel`) with the Shopify shop domain rule in its Shopify branch | `packages/domain/src/clients/` (pure, with unit tests; exported through `@pns/domain/browser` where the web needs them) |
| The lists `CLIENT_STATUSES`, `STORE_STATUSES` and `STORE_CHANNELS` | Moved to `packages/domain/src/clients/`, because the move tables need them and the domain package cannot import `packages/shared`. `packages/shared/src/clients.ts` exports them again (taking them from `@pns/domain/browser`), so no importer changes |
| The shared list of open statuses | `OPEN_ORDER_STATUSES` in `packages/domain/src/orders/statuses.ts`, created by spec 0013 slice 1; this spec only imports it |
| Response shapes, audit actions, event types | `packages/shared/src/clients.ts`, `audit.ts`, `events.ts` |
| Migration | `packages/db/migrations/` (hand written, forward only, next free number) |
| Schema checks | `packages/db/src/schema/tenancy.ts` (`clients`) and `packages/db/src/schema/catalog.ts` (`stores`; spec 0014 edits `skus` in the same file, in separate hunks) |
| Scope change | `packages/db/src/scope.ts` (`resolveScope`) |
| API | `apps/api/src/clients/` (the same module; a second controller and service for stores is fine) |
| Screens | `apps/web/app/(app)/stores/`, `apps/web/components/app/client-drawer.tsx`, the Overview page |
| Browser test | `apps/web/e2e/client-management.spec.ts` |

### Data model

No new table and no new column. The owner confirmed this model on 25 Dec 2026.

| Entity | Key | Fields this feature uses | Links |
| --- | --- | --- | --- |
| `clients` (exists) | `id` | `code` (fixed), `name` (editable), `status` (`onboarding`, `active`, `paused`, `archived`), `shipping_only`, `return_address` (JSON object or null), `archived_at`, `updated_at`; `warehouse_id` is shown and never changed | `(warehouse_id, org_id)` to `warehouses`; one warehouse has many clients |
| `stores` (exists) | `id` | `channel` (`shopify` and `manual` today; fixed), `name` (editable), `shop_domain` (required for Shopify, null for manual, fixed, unique over all rows), `status` (`active`, `paused`, `disconnected`, `archived`), `last_synced_at` (written by feature 24), `archived_at` | `(client_id, org_id)` to `clients`; one client has many stores and exactly one manual store; one store has many orders |

Return address as stored in `clients.return_address`: `{ name, company?, address1, address2?, city, region, postalCode, country: "US", phone? }`. Stored plain: it is the client's own business address, not a customer detail (spec 0002 encrypts customer details only).

The migration (AC-12), in this order:

1. Manual stores: `INSERT INTO stores (org_id, client_id, channel, name, status) SELECT c.org_id, c.id, 'manual', 'Manual and CSV', 'active' FROM clients c WHERE NOT EXISTS (SELECT 1 FROM stores s WHERE s.client_id = c.id AND s.channel = 'manual')`. Then set any manual store that is not `active` to `active` with `archived_at` null. A manual store that holds a shop domain is not changed: it fails rule 3 and stops the migration, and the staging check looks for it first. A migration writes no audit row.
2. Agreement: on both tables, set `archived_at = now()` where `status = 'archived'` and it is null, and set `status = 'archived'` where `archived_at` is set and the status says otherwise. Then add `clients_archived_agree` and `stores_archived_agree`: `CHECK ((status = 'archived') = (archived_at IS NOT NULL))`.
3. `stores_manual_fixed`: `CHECK (channel <> 'manual' OR (status = 'active' AND shop_domain IS NULL))`.
4. `clients_return_address_object`: `CHECK (return_address IS NULL OR jsonb_typeof(return_address) = 'object')`.
5. `UPDATE stores SET shop_domain = lower(shop_domain::text) WHERE channel = 'shopify'`, then `stores_shop_domain_format`, written as a channel branch like the existing `stores_shopify_needs_domain`: `CHECK (channel <> 'shopify' OR shop_domain::text ~ '^[a-z0-9][a-z0-9-]*\.myshopify\.com$')`. A store of a later channel is not held to this pattern.
6. `REVOKE UPDATE ON stores FROM pns_app`, then `GRANT UPDATE (name, status, last_synced_at, archived_at) ON stores TO pns_app`. `updated_at` is set by its trigger, which needs no column grant.

No policy changes and no new index: the lists hold a few hundred rows per org, and the open order count runs only on an admin's archive or switch, served by spec 0013's index `orders_open_by_client_idx`. Test fixtures that store other shop domains, or a manual store with a domain, change with this migration (`SAME.myshopify.com` in `packages/db/src/schema.test.ts` and the raw store insert in `apps/api/src/clients/clients.e2e.test.ts` are the known ones), and so does the catalog test that pins the `stores` grants.

### State transitions

Client (changed only by the five commands of AC-4):

| Command | From | To | Extra |
| --- | --- | --- | --- |
| `activate` | `onboarding` | `active` | none |
| `pause` | `active` | `paused` | none |
| `resume` | `paused` | `active` | none |
| `archive` | `onboarding`, `active`, `paused` | `archived` | refused while orders are open; sets `archived_at` |
| `restore` | `archived` | `paused` | clears `archived_at`; nothing ships until someone resumes on purpose |

Store (any store except the manual store, whatever its channel; the manual store is always `active`):

| Command | From | To | Extra |
| --- | --- | --- | --- |
| create (AC-10) | none | `disconnected` | shown as "Not connected" |
| connect (feature 23, not here) | `disconnected` | `active` | stores the credentials |
| `pause` | `active` | `paused` | stops new orders from this store; orders already here carry on; orders placed meanwhile are fetched after a resume |
| `resume` | `paused` | `active` | none |
| `archive` | `active`, `paused`, `disconnected` | `archived` | refused while the store has open orders; sets `archived_at` |
| `restore` | `archived` | `disconnected` | clears `archived_at`; it must be connected again |

Both tables of moves live as pure functions in `packages/domain/src/clients/` (given a command and the current status, return the next status or refuse), so the API and the web's choice of buttons read the same rule.

### Contracts with other specs

- **Order of building.** This spec is always built after spec 0013 slice 1 (wave 1 plan check, ruling 4). It reuses what that slice leaves: `OPEN_ORDER_STATUSES` in `packages/domain/src/orders/statuses.ts`, the `client.status_changed` entry in the event registry, the foreign key `orders_client_fk`, the index `orders_open_by_client_idx`, and `importOrder` (called by this spec's race test only).
- Spec 0013 (feature 15) consumes `client.status_changed` (`clientId`, `from`, `to`) and adds its route in its slice 3. This spec emits it and never writes an order row.
- Only a client whose status is `active` passes the "active client" gate. Spec 0013 owns the gate and says which moves it stops (spec 0013 AC-4); this spec owns the status it reads and does not test the gate.
- On a client pause, orders already Ready or Awaiting stock keep their status. Spec 0013 states what new orders do meanwhile (they wait in New and reserve no stock until the client is resumed; owner, 25 Dec 2026), and that the claim and label steps check the client status again.
- **Archive race (wave 1 plan check, ruling 1).** Spec 0013 owns the import side and the description: `orders_client_fk`, the reads of the client and the store after the insert in `importOrder`, and the import side test. This spec owns "lock, then count" on its own commands and the end to end test of AC-19. Why every client command takes `FOR UPDATE`: an order insert takes the foreign key's lock (`FOR KEY SHARE`) on its client row, and only `FOR UPDATE` excludes that lock. So an import in flight is finished before the command reads, and an import that arrives during the command waits and then reads the new status, the new shipping mode and the new store status after its insert.
- `importOrder` refuses a store that is not `active` with `STORE_NOT_ACTIVE` and an archived client with `CLIENT_ARCHIVED` (spec 0013 AC-14), and accepts an order for an Onboarding or Paused client, which waits. The manual store is always `active` (rule 3 of the migration), so a manual or CSV order is never refused for its store. Feature 23 commits `disconnected` to `active` before its first import.
- Features 23 and 24 consume `store.created` (`{ storeId, channel }`) and `store.status_changed` (`{ storeId, from, to }`), and `client.status_changed`, to start and stop pulling and webhooks; they add the routes.
- Feature 23 owns connecting a store, its credentials and the app type (ADR 0006 item 6). It adds its own columns and their grants in its own migration.
- Migrations: this spec fixes no number. The builder takes the next free one, and only one migration is open at a time (ADR 0006 item 9). In the wave 1 order this spec's slot comes after spec 0013 slice 1 and spec 0014.

### API surface

All under `/api/v1`, session required, strict bodies. Every write returns the whole `ClientDetail`, so the web refreshes from one answer.

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/clients` | GET | query `cursor` (opt), `limit` 1 to 100 (default 50), `status` (opt), `q` (opt) | `{ items: ClientSummary[], nextCursor }` | `@Can("clients.read")` | `401`; `422` bad cursor, limit, status or q |
| `/clients/:id` | GET | path `id: uuid` | `ClientDetail` | `@Can("clients.read")` | `401`; `404 NOT_FOUND` |
| `/clients/:id` | PATCH | `name: string` (opt), `returnAddress: object or null` (opt), `shippingOnly: boolean` (opt); at least one | `200` `ClientDetail` | `@Can("clients.manage")` | `403 FORBIDDEN`; `404`; `422 VALIDATION_FAILED`; `409 CLIENT_ARCHIVED`; `409 CLIENT_HAS_OPEN_ORDERS` (`details.count`) |
| `/clients/:id/activate`, `/pause`, `/resume`, `/restore` | POST | empty body | `200` `ClientDetail` | `@Can("clients.manage")` | `403`; `404`; `409 CLIENT_STATUS_CONFLICT` (`details.status`) |
| `/clients/:id/archive` | POST | empty body | `200` `ClientDetail` | `@Can("clients.manage")` | `403`; `404`; `409 CLIENT_STATUS_CONFLICT`; `409 CLIENT_HAS_OPEN_ORDERS` (`details.count`) |
| `/clients/:id/stores` | POST | `channel: "shopify"` (req; a union on `channel`), `name: string` (req), `shopDomain: string` (req in the Shopify branch) | `201` `ClientDetail` | `@Can("clients.manage")` | `403`; `404`; `422`; `409 CLIENT_ARCHIVED`; `409 SHOP_DOMAIN_TAKEN` (`details.field`, `details.sameClient`); `409 STORE_LIMIT_REACHED` |
| `/clients/:id/stores/:storeId` | PATCH | `name: string` (req) | `200` `ClientDetail` | `@Can("clients.manage")` | `403`; `404` (client or store); `422`; `409 CLIENT_ARCHIVED`; `409 STORE_ARCHIVED` |
| `/clients/:id/stores/:storeId/pause`, `/resume`, `/restore` | POST | empty body | `200` `ClientDetail` | `@Can("clients.manage")` | `403`; `404`; `409 CLIENT_ARCHIVED`; `409 MANUAL_STORE_FIXED`; `409 STORE_STATUS_CONFLICT` (`details.status`) |
| `/clients/:id/stores/:storeId/archive` | POST | empty body | `200` `ClientDetail` | `@Can("clients.manage")` | as above, plus `409 STORE_HAS_OPEN_ORDERS` (`details.count`) |

- `ClientSummary` is unchanged: `{ id, code, name, status, warehouse: { id, code, name }, createdAt }`.
- `ClientDetail`: `ClientSummary` plus `{ shippingOnly: boolean, returnAddress: ReturnAddress | null, updatedAt, userCount: number | null, stores: [{ id, channel, name, status, shopDomain: string | null, lastSyncedAt: string | null }], storesTruncated }`. Stores stay oldest first and include archived ones.
- An admin without two factor gets `403 MFA_ENROLLMENT_REQUIRED` on every route, as today. An id that is not a UUID is refused by `ParseUUIDPipe`.
- No idempotency key: nothing here moves money or stock. A repeated status command gets the `409` conflict, a repeated store create gets `409 SHOP_DOMAIN_TAKEN`, and a repeated edit changes nothing.
- Checks run in this order inside the transaction, and the first that fails gives the answer: the client exists (`404`), the store is one of its stores (`404`), the client is not archived (`409 CLIENT_ARCHIVED`, on the client edit and on every store endpoint), the store is not the manual store (`409 MANUAL_STORE_FIXED`, store commands only), the status allows the move (`409` conflict), no order is open (`409` with the count).
- Locks. Every client endpoint (the edit and the five commands) takes `FOR UPDATE` on the client row. Every store endpoint takes `FOR NO KEY UPDATE` on the client row, then `FOR UPDATE` on the store row (store create has no store row to lock). The lighter client lock still makes a store command wait for a client archive and for the other store commands of that client, and it does not block an order import. An import locks the store row first and the client row second; with `FOR UPDATE` on the client, a store command and an import of the same client could wait on each other until Postgres ends one of them as a deadlock (`40P01`).
- In the Shopify branch, store create inserts with `ON CONFLICT DO NOTHING` on the shop domain (the partial unique index `stores_shop_domain_key`, so the conflict target repeats its `WHERE shop_domain IS NOT NULL`); no row back means taken. `details.sameClient` comes from one read of this client's stores for that domain, so a store of another client or another org is never described.
- Each change logs one line like the existing `client.created` line (`event`, `orgId`, `clientId`, and `storeId`, `from`, `to` where they apply), with no name, address or domain.

Role table the API test pins (AC-14). Fixture as in spec 0009: org A with warehouses W1 and W2, client C1 on W1 and C2 on W2, each with a Shopify store; org B with client X and its store.

| Caller in org A | Any write on C1, C2 or their stores | Any write naming X or X's store | `GET /clients/:id` of C1 after C1 is archived |
| --- | --- | --- | --- |
| admin | allowed | `404` | C1, status `archived` |
| finance | `403 FORBIDDEN` | `403 FORBIDDEN` | C1, status `archived` |
| supervisor on W1 | `403 FORBIDDEN` | `403 FORBIDDEN` | C1, status `archived` |
| operator on W1 | `403 FORBIDDEN` | `403 FORBIDDEN` | C1, status `archived` |
| client admin of C1 | `403 FORBIDDEN` | `403 FORBIDDEN` | `404`; list is empty |
| client viewer of C2 | `403 FORBIDDEN` | `403 FORBIDDEN` | `404` (never in scope) |

A store id of C2 under the path of C1 answers `404` for the admin. A body with `orgId`, `clientId` or `status` answers `422`. On add store, `channel` must be a channel that can be added (`shopify` today): `manual`, no channel or any other value answers `422`.

### Screens

Requirements only; layout follows `design.md` and specs 0008 and 0011, with no new component.

- **Store management (`/stores`)**: the existing table, plus a `FilterBar` with a search field (sent as `q` after a short pause in typing) and a status filter. Both live in the URL and reset the pager. The status filter's "All" sends no `status`. Empty states: "No clients yet" (nothing at all, as today) and "No client matches" (with a filter or search on).
- **Client drawer, admin**: the fields of spec 0009 plus Shipping mode and Return address. Main button and menu as in AC-15. Activate, Resume and Restore act at once; Pause and Archive use `ConfirmDialog`. Pause text: "Orders keep arriving, but nothing ships for this client until you resume it." Archive text: "This client's users lose access at once. You can restore it later." A dialog cannot be closed while it saves (as spec 0009 amendment A3).
- **Setup list** (Onboarding, admin only): the three lines of AC-9.
- **Edit client form**: Name; Shipping only switch with the hint "Skips stock reservation. It can change only while the client has no open orders."; the return address fields with Region as a list of the allowed codes and a "Clear address" action. Hint under the address: "If empty, returns come back to the warehouse."
- **Stores section**: per store its name, channel or shop domain, status and last sync. "Add Shopify store" opens a form with Name and Shop domain (hint "yourshop.myshopify.com"). `SHOP_DOMAIN_TAKEN` reads "This shop is already on this client. Restore it from the list if it is archived." when `sameClient` is true, and "This shop is already linked to another client." otherwise. Store pause and store archive use `ConfirmDialog`; the pause text is the one in AC-15, so that nobody takes a store pause (stops new orders) for a client pause (stops shipping). There is no Connect control; feature 23 adds it.
- **Read only drawer** (no `clients.manage`): AC-16.
- **Overview notice**: AC-8. It sits above "Your clients" and reads, for one client, "Acme Tees is paused. Orders keep arriving, but nothing ships until the warehouse team resumes the account."
- **Status display**: `apps/web/lib/status.ts` gains a pure function for the store label and tone of AC-16, with a unit test. The buttons a status offers come from the domain's move tables, never from a list kept in the web.
- The web hides and shows by `meCan(me, "clients.manage")`, never by a role name. The server still decides.

### Value sourcing

| Action | Value produced / displayed | Source |
| --- | --- | --- |
| Every write | which client, which org | path `:id` plus row level security under `auth.scope` (spec 0003); never the body |
| Every write | audit actor | `app.user_id` from the scope (spec 0006) |
| Every write | audit `client_id`, event `clientId` | the client row's `id`; for a store write, the store's `client_id` |
| Edit | `name` | body `name`, trimmed |
| Edit | `return_address` | body `returnAddress`, parsed by the domain schema; `country` the constant `US`; null clears |
| Edit | `shipping_only` | body `shippingOnly` |
| Edit | audit `fields` | the names of the columns whose stored value differs from the parsed input (`name`, `return_address`, `shipping_only`) |
| Edit | audit `shippingOnly` | the new value, only when that field changed |
| Edit, archive, store archive | open order count | `count(*)` over `orders` for the client (or the store) whose `status` is in `OPEN_ORDER_STATUSES` (`packages/domain/src/orders/statuses.ts`, spec 0013), read after the lock |
| Status command | `from` | `clients.status` read under `FOR UPDATE` |
| Status command | `to` | the domain's move table, from the command and `from` |
| Archive, restore | `archived_at` | database `now()` on archive; null on restore |
| Add store | `org_id`, `client_id` | the locked client row |
| Add store | `channel` | body `channel`; the union allows only `shopify` today |
| Add store | `status`, `last_synced_at` | constants: `disconnected`, null |
| Add store | `shop_domain` | body `shopDomain` through `normalizeShopDomain` in `@pns/domain`, in the Shopify branch of the union |
| Add store | event payload `storeId`, `channel` | the new row's `id`; the row's `channel` |
| Add store | `details.sameClient` | whether a store of this client holds that domain |
| Add store | store count for the limit | `count(*)` of the client's stores, any status, under the client lock; limit is `CLIENT_STORES_MAX` (100) from `@pns/shared` |
| Store command | `from`, `to` | `stores.status` under `FOR UPDATE`, and the domain's store move table |
| Store command | event payload `storeId`, `from`, `to` | path `:storeId`; the two values above |
| Detail | `userCount` | `count(DISTINCT user_id)` over `user_scopes` joined to `users` with status `invited` or `active` for this client; returned only when `auth.scope.clientIds` is `"all"`, else null |
| Detail | `shopDomain`, `lastSyncedAt` | `stores.shop_domain`, `stores.last_synced_at` |
| List | `status` filter, `q` | query params; `q` escaped and matched with `ILIKE` on `name` (contains) and `code` (starts with) |
| Scope | a client user's clients | `user_scopes` joined to `clients` where the client is not archived (`resolveScope`), read fresh on every request |
| Setup list | Return address line | `returnAddress` is null or not |
| Setup list | Users line | `userCount` |
| Setup list | Sales channel line | the client's stores that are not the manual store (`channel <> 'manual'`): any with status `active` ("Connected"), else any that is not archived ("Added, not connected"), else none |
| Drawer | main button and menu | the domain's move table for the client's status, shown only with `clients.manage` |
| Drawer | store label and tone | `status` plus whether `lastSyncedAt` is null |
| Overview notice | paused client names | `GET /api/v1/clients?status=paused&limit=4`: the first three names, and "and more" when a fourth exists |
| Overview notice | whether it shows | `me.permissions`: `clients.read` without `clients.manage`, and at least one item |
| Shipping mode text | "Stock control" or "Shipping only" | `shippingOnly` |

### Key invariants

- A client's status changes only through the five commands; a store's only through its commands and, later, feature 23's connect.
- `status = 'archived'` and `archived_at` set always go together, on both tables (CHECK).
- Every client has exactly one manual store, always `active`, with no shop domain (unique index, CHECK, and the backfill).
- A Shopify store's shop domain is lower case, a `myshopify.com` name, held by at most one store row ever, and never changes. An archived store keeps its domain and is restored, never added a second time, because a second row would import its old orders again under a new `store_id`.
- Only the manual store (`channel = 'manual'`) is fixed. Every other store, of any channel, takes the store commands.
- A client's code, org and warehouse, and a store's client, channel and domain, cannot be updated by the app login (column grants).
- A status change, its audit row and its event commit together or not at all.
- This feature writes no row of the orders module, and no `users`, `user_scopes` or auth row.
- A client or a store with an open order cannot be archived, and a client with an open order cannot change its shipping mode.
- No order is ever committed for an archived client or for a store that is not `active`. This spec locks and then counts; spec 0013's `importOrder` reads the client and the store again after its insert (AC-19 here, spec 0013 AC-14).
- A client user's scope never holds an archived client; a paused client stays in scope.
- Only an all clients scope can write `clients` and `stores` (spec 0009), and only an admin reaches these endpoints.

### Security model

- **Who does what**: admin edits clients and stores and changes their status. All six roles read the clients in their scope, as in spec 0009. Client roles change nothing here: client self service is "Next" in `ARCHITECTURE.md` section 2.
- **Three walls**: the policy guard (`@Can`), the service (zero rows means `404`), and row level security under the caller's scope, with the column grants as a fourth for the fixed columns.
- **Tenant ids**: from the session and the path only. Strict bodies refuse `orgId`, `clientId` and the like.
- **Denied means not found** for records out of scope (`404`, no audit row); a refused action stays `403` with `authz.denied`, as specs 0005 and 0006 set.
- **Archive and access**: the scope change is the access rule. It needs no session to be ended, takes effect on the next request, and is undone by restore. It closes a gap that exists today: the context list hides an archived client while the API still answers for it.
- **What a "taken" answer says**: the unique shop domain is checked over all orgs, so `409 SHOP_DOMAIN_TAKEN` tells an admin the shop is linked somewhere. `sameClient` is the only detail given. Accepted while there is one operator; see Follow-up.
- **Personal data**: a return address can hold a contact name and a phone number. It is stored plain, shown to every role in the client's scope, and never written to the audit log, an event or a log line. No customer detail and no money is added, so `project()` is not needed.
- **Audit**: required, because status decides whether orders ship and who has access. Rows hold ids, field names, statuses and booleans only.
- **Compliance**: no regulated data is added.

### Configuration required

None. No new environment variable, secret or outside account.

### Staging check (after each slice deploys)

1. Before the slice 1 deploy, in the Render shell: `select id, channel, shop_domain from stores where (channel = 'manual' and shop_domain is not null) or (channel = 'shopify' and lower(shop_domain::text) !~ '^[a-z0-9][a-z0-9-]*\.myshopify\.com$')` returns no row. Fix any row by hand first.
2. After it: `select count(*) from clients c where not exists (select 1 from stores s where s.client_id = c.id and s.channel = 'manual')` returns 0.
3. As the admin: edit a client, activate it, pause it, resume it. As that client's user: see the notice while it is paused.
4. Archive the client: its user sees no client. Restore it: the user sees it again.
5. After slice 2: add a Shopify store, see "Not connected", rename it, archive it, restore it; try the same domain again and read the message.
6. Read `/api/v1/audit`: one row per step, with no name, address or domain in any of them.

### Critical test scenarios

- Happy path: an admin edits the name and the return address; one audit row names both fields; the same body again writes nothing, verifies **AC-1**, **AC-2**.
- Validation: names of 0 and 121 characters; a region `ZZ`; postal codes `1234` and `12345-67`; a country `CA`; an extra key in the address; `returnAddress: null` clears it, verifies **AC-1**, **AC-2**.
- Failure case: with one order in `NEW`, a switch of `shippingOnly` sent with a new name answers `409` with count 1 and the name is not saved; after the order is `SHIPPED` it is saved, verifies **AC-3**.
- State machine: every command from every status, allowed or refused, matches the table; the domain function and the endpoint agree, verifies **AC-4**.
- Concurrency: two `pause` calls at once give one `200`, one `409`, one audit row and one event, verifies **AC-4**.
- Atomicity: a failure forced after the status update leaves the status, the audit log and the outbox unchanged, verifies **AC-4**.
- Failure case: `archive` with orders in `ON_HOLD` and `AWAITING_STOCK` answers `409` with count 2; with only `SHIPPED`, `DELIVERED` and `CANCELLED` orders it succeeds and sets `archived_at`, verifies **AC-5**.
- Orders untouched: every order row is the same before and after pause, resume, archive and restore; each command leaves exactly one `client.status_changed` outbox row, verifies **AC-6**.
- Access: a client admin of an archived client gets an empty list and `404`, with their session still valid and their `user_scopes` row in place; after restore they get the client; a supervisor on its warehouse still reads it throughout, verifies **AC-7**.
- Paused access: a client user of a paused client lists it and opens it; the Overview notice names it; with four paused clients it names three and says "and more", verifies **AC-8**.
- Setup list: an Onboarding client with no address, no user and no store besides the manual one shows the three "missing" texts and still activates; `userCount` is null for a client admin and a number for an admin, verifies **AC-9**, **AC-13**.
- Stores, happy path: a body with `channel` `shopify` and `https://Acme-Tees.myshopify.com/admin` is stored as `acme-tees.myshopify.com` with status `disconnected`, one audit row and one event with payload `{ storeId, channel }`, verifies **AC-10**.
- Stores, failure cases: a body with `channel` `manual`, with no channel or with an unknown channel gets `422`; `acme.com`, `-a.myshopify.com` and `a.myshopify.com.evil.example` get `422`; the same domain again gets `409` with `sameClient` true; on another client `sameClient` false; a domain held by an archived store is still taken; the 101st store gets `409`; two creates of one domain at once give one `201` and one `409`, verifies **AC-10**.
- Store commands: every command from every status matches the table and its event carries `{ storeId, from, to }`; any command on the manual store gets `409 MANUAL_STORE_FIXED` and a rename of it works; archive with an open order gets `409` with the count; a store id of another client gets `404`, verifies **AC-11**.
- Database: after the migration every client has one manual store; as `pns_app` in an all clients scope `UPDATE stores SET shop_domain`, `SET channel` and `SET client_id` fail with `permission denied`; as the owner, a manual store set to `paused`, a client with `status = 'archived'` and no `archived_at`, an upper case domain on a Shopify store, and a `return_address` holding a JSON array each fail their CHECK, verifies **AC-12**.
- Reads: `status=paused` lists only paused clients; no `status` leaves archived out; `q=acm` finds "Acme Tees" by name and by code; `q=%` finds only a name that holds a percent sign; three matches with `limit=2` page with no repeat, verifies **AC-13**.
- Auth and permission: the role table call by call; a refused write leaves `authz.denied` and nothing else; a forged body key gets `422`; signed out gets `401`, verifies **AC-14**.
- Screens: the main button for each status; Pause and Archive ask first and show a refusal with its count; the edit form shows each error at its field; the manual store's menu holds Rename only; a store's Pause dialog says it stops new orders from that store; the search and filter are in the URL, verifies **AC-15**.
- Read only: a client admin's drawer has no control; a never synced `disconnected` store reads "Not connected", a synced one "Disconnected", verifies **AC-16**.
- The whole thread in the browser, as written in AC-17, verifies **AC-17**.
- Audit: the rows of the thread hold no client name, address, phone or domain; the registry test accepts the five actions and refuses an unknown detail key, verifies **AC-18**.
- Race: the merged `importOrder` and an archive of one client started together, repeated at least 50 times, give only the two outcomes of AC-19; the same for a store, where a refused import carries `STORE_NOT_ACTIVE`; a store pause and an import of the same client started together never end in a deadlock (`40P01`), verifies **AC-19**, **AC-11**.

## Build plan

Tracer Bullet, two slices, one PR each, as issue #3 slices them. Slice 1 first proves one thin thread through every layer (migration, edit, activate, drawer), then thickens it. Slice 2 adds stores on the same pattern. The one migration ships whole in slice 1, because only one migration may be open at a time. Both slices need both approvals.

Order of merges (wave 1 plan check, 25 Dec 2026): slice 1 starts from a `main` that holds spec 0013 slice 1, and its migration takes the slot after spec 0013 slice 1 and spec 0014. A builder who waits may keep a provisional migration in the worktree to run tests, and makes its number, journal entry and snapshot again after the PR ahead merges. Slice 2 has no migration and needs only slice 1.

**Slice 1: the client (thread first)**
1. Write the migration with the six rules; fix the fixtures (`SAME.myshopify.com` in `packages/db/src/schema.test.ts`, the raw store insert in `apps/api/src/clients/clients.e2e.test.ts`) and the catalog test that pins the `stores` grants; add the check query to `docs/runbooks/deploy.md`, satisfies **AC-12**.
2. Add to `@pns/domain`: the return address schema and region list, the edit input schema and the client move table, with unit tests; move `CLIENT_STATUSES` there and export it again from `packages/shared`; import `OPEN_ORDER_STATUSES` from spec 0013's `statuses.ts`, satisfies **AC-2**, **AC-4**, **AC-5**.
3. Extend the shared shapes (`ClientDetail`, the store shape), and add the audit actions `client.updated` and `client.status_changed` (the event entry `client.status_changed` is already there from spec 0013 slice 1), satisfies **AC-13**, **AC-18**.
4. Build `PATCH /clients/:id` (name and return address) and `activate`, with the richer `GET /clients/:id`, satisfies **AC-1**, **AC-2**, **AC-4**, **AC-13**.
5. Give the drawer its main button, the edit form and the setup list for a caller with `clients.manage`; show the new fields read only to everyone else, satisfies **AC-9**, **AC-15**, **AC-16**.
6. Add `pause`, `resume`, `archive` and `restore`, each under `FOR UPDATE` like the edit and `activate`, the open order count, and the shipping only rule on the edit, satisfies **AC-3**, **AC-4**, **AC-5**, **AC-6**, **AC-19**.
7. Change `resolveScope` for client roles and extend the scope and row level security tests, satisfies **AC-7**.
8. Add `status` and `q` to the list and `userCount` to the detail, satisfies **AC-13**, **AC-9**.
9. Add the status actions with their confirmations, the filter and search on `/stores`, and the Overview notice, satisfies **AC-8**, **AC-15**.
10. Write the API test: the role table, the state machine, the two concurrency cases, orders untouched, the database rules, and the race of a client archive against the merged `importOrder`, satisfies **AC-14**, **AC-6**, **AC-12**, **AC-18**, **AC-19**.
11. Write the first half of the browser test (edit, activate, pause and notice, resume, archive and access, restore, filter and search), satisfies **AC-17**.

**Slice 2: the stores**
12. Add to `@pns/domain`: the add store input (a union on `channel`, with `normalizeShopDomain` in its Shopify branch) and the store move table, with unit tests; move `STORE_STATUSES` and `STORE_CHANNELS` there and export them again from `packages/shared`, satisfies **AC-10**, **AC-11**.
13. Build store create, rename and the four commands with their locks (client row `FOR NO KEY UPDATE`, then store row `FOR UPDATE`), the three store audit actions, and the two store event types with their payloads, satisfies **AC-10**, **AC-11**, **AC-18**, **AC-19**.
14. Build the Stores section of the drawer: add, rename, pause (with its dialog text), resume, archive, restore, and the label rule, satisfies **AC-15**, **AC-16**.
15. Extend the API test to the store endpoints (role table, another client's store, the channel and domain cases), add the race of a store archive and of a store pause against the merged `importOrder`, and finish the browser test, satisfies **AC-14**, **AC-17**, **AC-19**.

## Consequences

**Positive**:
- One status, read in one place, decides whether a client's orders may ship. Spec 0013's gate and the Phase 2 label steps have a single source.
- Leaving is clean: no order or reservation can be stranded by an archive, and the client's users are out from the next request.
- A pause costs nothing to undo: no order was rewritten, so resume is one click.
- Every client has its manual store, so features 16 and 22 can rely on it with no check of their own.
- The fixed columns of `stores` are fixed in the database, as `clients.code` already is.
- A Shopify shop can be on record before feature 23 exists, and feature 23 only has to connect it.
- A later sales channel adds one member to the add store union and one branch to one CHECK. The store statuses, commands, events and screens already fit it.

**Negative / tradeoffs**:
- A client pause is only as strong as the gate in spec 0013, and in Phase 1 nothing stops work on an order that was already Ready when its client was paused; that stop arrives with the claim and label steps in Phase 2 (spec 0013).
- "Pause" means two things. On a client it stops shipping while orders keep arriving; on a store it stops new orders from that store. The owner confirmed both (25 Dec 2026). The two dialogs are the only thing that tells them apart.
- Archiving a busy client is manual work: every open order must be shipped or cancelled first, and feature 20 (cancel) arrives in wave 4. Until then an order that cannot ship keeps its client from being archived.
- The shipping only switch needs an empty queue. A client with a steady flow of Shopify orders must have its store paused and its queue cleared before the switch.
- This feature cannot be built before spec 0013 slice 1 is on `main`, and its migration waits for its slot. The race between an import and an archive is closed only by both specs together; this spec's race test is the proof.
- Every client edit and command waits for order imports of that client that are in flight, and holds new ones back for its own few milliseconds.
- While a store is paused or not connected, its orders are refused by the import and must be fetched again later. That fetch belongs to features 23 and 24; until they exist only the manual store brings orders in, and it cannot be paused.
- An archived store keeps its shop domain for good. A shop that moves from one client to another needs the database owner.
- A client code and a shop domain can never be corrected. A wrong one is archived and made again; the wrong code stays taken.
- No reason is stored for a pause or an archive; the audit row says who and when only.
- A user whose only client is archived can still sign in and lands on an empty Overview with no explanation.
- An admin can still invite a user for an archived client (the invite service does not look at the status). The invite gives no access, but it is confusing; see Follow-up.
- `userCount` is null for every caller whose scope is not all clients, so the field means "not shown to you", not zero.
- The paused notice is on Overview only. A user who opens a deep link to another page does not see it.
- Spec 0009 AC-9 ("the drawer has no edit control") now holds only for a caller without `clients.manage`; its drawer test changes with slice 1.
- `SHOP_DOMAIN_TAKEN` reveals that a shop is linked somewhere on the platform.

**Neutral**:
- No new table, column, permission, environment variable or queue. One hand written migration.
- `store.created` and `store.status_changed` wait in the registry with no route until features 23 and 24 arrive. `client.status_changed` gets its route in spec 0013 slice 3.
- The supervisor and operator scope still holds archived clients; lists hide them unless the Archived filter is on.
- The `AGENTS.md` line "Clients made before slice 2 have no Manual and CSV store" stops being true once the migration runs.

## Changed while building

Slice 2 (27 Dec 2026). Where this differs from the text above, this wins:
- The button and the form are "Add store", not "Add Shopify store". The form shows "Sales channel: Shopify" as text, because there is one channel to choose. So a later channel changes the form only.
- The archive question of a store reads "Stops new orders from this store. You can restore it later, and then it must be connected again." For a store that was never connected it ends "then it must be connected."
- Archived stores come last in the drawer's list, and "Manual and CSV" first. The rest stay oldest first (Ayaz).
- An empty store name reads "Enter a name.", when adding and when renaming. A name that is too long or on more than one line keeps the longer text (Ayaz).
- "Add store" says "You can connect it later. No orders come in until then." (Ayaz).
- A store's name and shop domain wrap in the drawer instead of being cut.
- A rename to the name a store already has writes nothing: no audit row, as for a client edit.
- A store's name is one line of visible characters, 1 to 120, like a client's name.
- The limit of 100 stores counts the manual store and archived ones.
- After an "Add store" with no clear answer, a second try that finds this client with the same shop, under the same name and not archived, counts as added.

## Follow-up

- [ ] Feature 23: decide how a paused shop reads in the setup list (today "Added, not connected"). Start from the `stores` table, not from the event: a `store.created` sent before its route exists is marked as sent with no job, so it is lost.
- [ ] Feature 22: a rename of the manual store waits for every import into it that is still open. A long CSV file can hold it past the web's 30 seconds; it then lands later. A lighter lock (`FOR NO KEY UPDATE`) would be enough for a rename.
- [ ] Scope row 11: drop the words "contract version" (owner answer Q1) when the row is linked to this spec.
- [ ] Spec 0013 slice 1 merges before slice 1 of this spec starts. It brings `OPEN_ORDER_STATUSES`, `orders_client_fk`, `orders_open_by_client_idx`, the `client.status_changed` registry entry and `importOrder`.
- [ ] Feature 12 (user management): leave archived clients out of `GET /invites/options` and refuse a new invite that names one; consider a plain message for a user with no client left.
- [ ] Features 23 and 24: stop pulling from a store that is `paused` or `disconnected`. A pull cursor never passes an order the import refused, and a resume or a reconnect starts a catch up, so orders placed during a store pause are fetched (owner, 25 Dec 2026).
- [ ] Feature 23 (Shopify connect): move a store from `disconnected` to `active` before its first import, add the Connect control to the drawer, decide whether a restored store reuses its old credentials, and name whatever it adds to `stores` without "shopify" in the name.
- [ ] The first sales channel after Shopify: add its member to the add store union, and look again at `stores_shop_domain_key`, which is unique over every row that holds a domain and is right only while Shopify alone uses that column.
- [ ] Feature 17 (orders queue): mark the orders of a paused client, so staff see why they cannot ship them.
- [ ] Features 13, 14 and Phase 2 (features 27 to 29): add their own lines to the setup list (SKUs, opening stock, wallet, markup plan). Phase 2 carries the contract and its version through markup plans; no column is added here.
- [ ] Phase 2 label spec: use the warehouse address when a client has no return address (owner answer Q2), and check return addresses with the provider.
- [ ] Features 14 and 29: decide whether a client with stock on hand or a wallet balance may be archived, and add that guard to `archive` in their own specs.
- [ ] `/sync`: `ARCHITECTURE.md` section 7 still lists `clients.contract_version`, `clients.markup_plan_id`, `stores.credentials_ref` and `last_sync_at`; note that the first is dropped, the next two arrive with Phase 2 and feature 23, and the column is `last_synced_at`. Remove the `AGENTS.md` line about clients with no manual store, and add the rules of this spec to its "Clients and stores" line.
- [ ] If the platform is ever sold to other operators (`ARCHITECTURE.md` section 18, item 8): make the shop domain answer blind across orgs.
- [ ] A person walks the staging check above after each slice and records it in the verify ledger.

## Rationale

Reasoning, options and the decision log: see [rationale.md](rationale.md).
