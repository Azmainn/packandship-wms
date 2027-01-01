# 0029. Markup engine: two price layers and their rule storage

**Date**: 2027-01-01
**Status**: Accepted (Ayaz, 1 Jan 2027)

## Summary

A label's price to a client is the carrier cost, plus the platform's markup, plus the 3PL's markup. This spec defines the one function that works that price out, in whole cents, the same way every time, and the tables that hold the price grids as versions that never change once they are live. It also fixes what each level may see of a price, and what goes back on a void. For building, it means a pure module in `packages/domain`, three new tables with one migration, and writer and reader functions in `packages/db`. There is no endpoint and no screen here.

**Owner basis (Ayaz, 31 Dec 2026 and 1 Jan 2027, ADR 0007)**:
- Two layers. The platform sets its grid per 3PL, with an optional different grid for one warehouse. Each 3PL sets its grid per client.
- The base of the 3PL's percent is a setting per 3PL that only the platform changes. The default is the platform's price to the 3PL.
- A zone the grid does not name uses an optional "Other zones" column, or the quote is blocked.
- Without a carrier billable weight, the band weight is the larger of package weight and our own dimensional weight, from one list of divisors for the whole platform.
- A void gives everything back.
- Every change is a new version, starting now or at a later time.
- The tables were confirmed as shown here.

Scope row: 27 in `docs/scope/shipping.md`. Build approach: Tracer Bullet. Tier: GA. Two key (pricing, `packages/db/`, a migration). Phase 2: nothing merges before Phase 1's exit check passes (ADR 0007 item 10).

## Context

> ⚠️ Premise note: this spec leans on three things that have no spec yet.
> 1. The platform role, its scope in `Database.withScope`, the SQL check `app.is_platform()` and the home of platform audit rows belong to spec 0032 (platform role and finance screen shell). The storage part of this spec can't merge before that piece.
> 2. The list of carrier service codes, the zone and the carrier's billable weight come from the rates adapter (scope row 26). The engine takes them as inputs and assumes nothing about Calatonship's answer.
> 3. The frozen price is stored by the rates and purchase specs (rows 26 and 31). This spec only defines its shape.
>
> ADR 0007 item 9 put the platform console after Phase 2. Ayaz's answer of 1 Jan 2027 brings the role and the finance screen into Phase 2, so that ADR needs one amending line.

ADR 0007 turned one operator into three levels: the platform, each 3PL, each client. Every label is bought through the platform's carrier account, the client's wallet pays the platform, and the platform owes the 3PL its share. So a price has three parts that must add up to the cent, on the quote, on the wallet debit, on the amount owed and on a void.

The rules change over time and are not fully in the owner's hands: carrier costs move, and each 3PL has its own contract. A charge that was made must never change afterwards (CLAUDE.md rules 2 and 7). The 3PL must never learn the carrier cost, warehouse staff and clients see the client price only (ADR 0007 item 8), and the code today still gives admin and finance the cost (`packages/domain/src/policy/visibility.ts`).

`ARCHITECTURE.md` section 11.1 and the blueprint describe one layer, with rule rows, priorities, wildcards and a fixed selling rate. ADR 0001 item 5 replaced rule rows with a grid per carrier service, each cell a percent plus dollars, and ADR 0007 wins over the older text until it is rewritten. No pricing code or table exists yet.

## Requirements

**User stories**:

- As the platform owner, I want to set what each 3PL pays me per service, zone and weight, per warehouse where the contract differs, and change it from any date, so that my prices follow my costs.
- As a 3PL's admin or finance user, I want to set my markup per client on top of what I pay, so that I earn on every label.
- As a client, I want the price I was quoted to be the price I pay, and a bought label never to change price.
- As the builder of rates, purchase, wallet and void, I want one function and one frozen record, so that every module uses the same cents.

**Acceptance criteria**:

- **AC-1 (one layer)**: `layerMarkup` returns `max(min, flat + percent part)`, where the percent part is the base in cents times the percent in basis points (hundredths of a percent), divided by 10,000 and rounded half up to a whole cent with integer math only. The four examples of `ARCHITECTURE.md` section 11.1 pass: 510 with flat 75 gives 585; 840 with flat 155 gives 995; 1000 with 12% and flat 50 gives markup 170 and 1170; 1620 with 10% and minimum 200 gives markup 200 and 1820.
- **AC-2 (two layers)**: The platform markup is one layer on the carrier cost. Platform price = carrier cost + platform markup. The 3PL markup is one layer on the base the 3PL's setting names: the platform price (`platform_price`) or the carrier cost (`carrier_cost`). Client price = platform price + 3PL markup. Each minimum applies to its own layer only. The worked examples in "Feature design" pass as unit tests, for both bases.
- **AC-3 (rounding)**: Each layer rounds its own percent part. 1050 cents at 5% gives 53, not 52. Carrier cost, platform markup and 3PL markup always add up exactly to the client price; a test checks this over a wide range of generated inputs.
- **AC-4 (which grid)**: Platform layer: the grid for the service in the order's warehouse override plan, else in the 3PL's org plan, else the quote is blocked with `NO_PLATFORM_RULE`. An org plan version in effect is required in every case, because it carries the percent base. 3PL layer: the grid for the service in the client's own plan, else in the 3PL's default plan, else `NO_3PL_RULE`. Once a grid is chosen for a layer, only that grid is used: a missing zone or band in it never falls through to another grid.
- **AC-5 (zone)**: A zone that a column of the chosen grid names uses that column. A zone no column names, or no zone at all, uses the grid's "Other zones" column when the grid has one; otherwise the quote is blocked with `NO_ZONE` and the layer's name.
- **AC-6 (weight band)**: A band includes its top edge. With bands ending at 8, 16 and 32 oz, 16.00 oz uses the band that ends at 16 and 16.01 oz uses the next. A weight above the last band is blocked with `NO_WEIGHT_BAND` and the layer's name, unless the last band is open ended. Both layers use the same band weight.
- **AC-7 (band weight)**: The carrier's billable weight is the band weight when the input has one. Otherwise the platform's weight rules in effect decide, per service:
  - marked "no dimensional weight": the package weight;
  - a divisor: the larger of package weight and dimensional weight, where dimensional ounces = length × width × height ÷ divisor × 16, worked out exactly and then rounded up to the next hundredth of an ounce;
  - a divisor with a size threshold: the package weight when the volume is not above the threshold, else as above.

  No rules version in effect, or no entry for the service, blocks with `NO_WEIGHT_RULE`. A divisor entry with no package sizes blocks with `NO_DIMENSIONS`. The package weight must be above 0.
- **AC-8 (never silent)**: A blocked quote returns its reason and no price. No code path returns a price when a grid, a cell, a zone, a band or a weight rule was missing. A published cell of 0% and $0.00 is a stated choice and prices normally.
- **AC-9 (never under cost)**: A negative percent, flat amount or minimum, a value above the caps, or a carrier cost that is not a whole number of cents above 0, is refused by the schemas before any math. The engine also checks that each markup is 0 or more and refuses (`INVALID_RULE`) if not.
- **AC-10 (the frozen record)**: A priced quote returns a snapshot with the fields listed in "Feature design". The same input always gives a deeply equal snapshot. The module reads no clock, no database and no environment, which `boundary.test.ts` already enforces. Pricing is never exported from `@pns/domain/browser`.
- **AC-11 (who sees what)**: Three output schemas exist for a snapshot:
  - `platform`: everything.
  - `three_pl`: platform price, own markup, client price, own matched cell, percent base, zone and weights. Never the carrier cost, the platform markup or the platform's cell.
  - `client_price`: the client price and currency only.

  `visibilityFor` gives admin and finance `three_pl`, and supervisor, operator and both client roles `client_price`. The level `none` and the level `full` are gone. A test parses one snapshot through each schema and checks the keys.
- **AC-12 (void)**: `reversalOf(snapshot)` returns the client refund (the whole client price), the platform markup to reverse, the 3PL's owed amount to reverse and the carrier cost, all read from the snapshot. It reads no plan and does no percent math.
- **AC-13 (tables)**: The three tables exist with the columns, checks and unique rules of "Data model". No existing table changes.
- **AC-14 (version life)**: A version goes from `draft` to `published` or `cancelled`, and from `published` to `cancelled` only while its start time is still in the future. Nothing else about a published or cancelled version can change; a database guard refuses it (`PR001`), whatever code tries. At publish the start time is never in the past (a past time is refused, not moved), and it must be later than the start of every other published version of that plan (`LATER_VERSION_SCHEDULED`). A plan has at most one draft.
- **AC-15 (publish checks)**: `checkPlanForPublish` refuses a plan document and returns every problem with its place, when: a service appears twice; a service code is not in the known list passed in; a zone code sits in two columns of one grid; band edges do not rise; an open ended band is not last; a cell is missing or the cell count does not match the bands and columns; a value is out of range. The percent base must be set on a platform org plan and absent everywhere else. A refused publish changes nothing. An empty list of grids is allowed.
- **AC-16 (in effect)**: `readPlansForQuote` returns, for a client, a warehouse and a time, the version in effect of each of the four plans (the published version with the latest start time that has passed) and the weight rules version in effect. A version scheduled for tomorrow is not used today and is used tomorrow. A snapshot made before a new version started is unchanged by it.
- **AC-17 (percent base)**: `three_pl_percent_base` is stored only on versions of a 3PL's platform org plan. A warehouse override inherits it. Only a platform scope can write it. The snapshot records the base that was used.
- **AC-18 (tenant isolation)**: Tests show, as the app login:
  - another org reads and writes no row of `markup_plans` or `markup_plan_versions`;
  - a client list scope reads no row of either;
  - a 3PL's whole org scope reads both layers, writes its own 3PL layer and can't insert or change a platform layer row;
  - a platform scope reads both layers of its target org, writes the platform layer and can't insert or change a 3PL layer row;
  - nobody can delete.
- **AC-19 (weight rules)**: `carrier_weight_rule_versions` has no org. Every scope reads it, only a platform scope writes it, and it follows the version life of AC-14.
- **AC-20 (audit and event)**: A publish and a cancel each write one audit row in the same transaction, with ids, enums, counts and booleans only (no percent, no cents). A plan publish also emits `pricing.published`.
- **AC-21 (two people at once)**: A draft save or a publish with an old `row_version` is refused with `VERSION_CONFLICT` and changes nothing. A second publish of the same draft is refused with `VERSION_NOT_DRAFT`.

## Options considered

### Option 1: One pure two layer function over versioned grid documents

Each plan version holds its grids as one checked JSON document. The engine gets the versions in effect and the quote inputs, and returns a snapshot or a block reason.

**Pros**:
- A version is one value: easy to freeze, copy to a draft, check at publish and test.
- Two tables cover both layers.

**Cons**:
- The database can't check single cells; the Zod schema and the publish check carry that.
- No SQL question such as "which clients pay under $0.50 in zone 8".

### Option 2: Rule rows with priority and wildcards

The shape in `ARCHITECTURE.md` section 7: one row per rule, matched by specificity and an explicit priority.

**Pros**:
- Very flexible; cells are typed columns with database checks.

**Cons**:
- Overlaps become possible and must be detected; a price is hard to explain.
- Five or more tables, each with its own row level security.
- ADR 0001 item 5 already chose a grid over loose rules.

### Option 3: One merged grid per client

At publish, fold the platform grid and the 3PL grid into one client grid.

**Pros**:
- One lookup per quote.

**Cons**:
- A platform change means publishing every client's grid again.
- The split between the two markups is lost unless both are stored anyway, and rounding a merged percent gives different cents than rounding each layer.

## Decision

**Chosen option**: Option 1: one pure two layer function over versioned grid documents.

The price is worked out layer by layer from the plan versions in effect, and everything used is frozen in one snapshot.

**Implementation skills**: `supabase-postgres-best-practices` (`.claude/skills/supabase-postgres-best-practices/`) for the policies and indexes · `nestjs-testing` (`.claude/skills/nestjs-testing/`) for the integration tests.

Calls made with the owner's agreement (each with its runner up):

1. No wildcard grids, no origin warehouse on a 3PL grid, no fixed selling rate. Runner up: the rule rows of Option 2.
2. The minimum sits on each service grid. Runner up: one minimum per plan.
3. No disclosed fees in v1. Runner up: an empty fees list in the snapshot.
4. Each 3PL has its own platform plan; there is no shared default row. Runner up: a default with no org.
5. An unexpired quote is bought at its quoted price, even if a new version started in between. Runner up: a new version cancels open quotes.
6. Start times of published versions of one plan must rise. Runner up: allow any order and let the latest start win.

## Rationale

Three forces decide it. The three parts must add up to the cent everywhere, so each layer rounds once and the snapshot stores the results; nothing downstream does percent math again. Rules change often and a past charge must never move, so a version is a value that can't be edited, and the label keeps its version ids and the matched cells. The 3PL must not learn the carrier cost, so its percent is taken of the platform price by default, and its view of a snapshot leaves out the cost, the platform markup and the platform's cell.

A grid has no overlap between bands by construction (a band is only its top edge), so the only overlap left to reject is a zone in two columns. That is why the document beats rule rows here: the hard part of the old design, ambiguous matches, mostly can't be written down.

The carrier cost base stays available because the owner asked for it. Its risk is stated under "Security model".

## Feature design

### The engine (`packages/domain/src/pricing/`, pure)

| Function | Inputs | Output |
| --- | --- | --- |
| `layerMarkup` | `baseCents`, `percentBp`, `flatCents`, `minCents` | `percentPartCents`, `markupCents`, `minApplied` |
| `bandWeight` | service, `carrierBillableOz` or none, `packageOz`, the three sizes or none, the weight rules in effect or none | band weight in ounces with its source, the dimensional weight when one was worked out, or a block reason |
| `findCell` | a grid, zone or none, band weight | the cell, whether the column was named or "Other", the band's top edge, or a block reason |
| `priceQuote` | the input below | `{ ok: true, snapshot }` or `{ ok: false, reason, layer? }` |
| `reversalOf` | a snapshot | `clientRefundCents`, `platformMarkupCents`, `threePlOwedCents`, `carrierCostCents` |
| `checkPlanForPublish` | a plan document, `layer`, whether it is the platform org plan, the percent base, `knownServices` | a list of problems (`code`, `path`), empty when it may be published |
| `checkWeightRulesForPublish` | a rules document, `knownServices` | the same |

`priceQuote` input:

- `service`: the normalized service code.
- `carrierCostCents`: a whole number from 1 to 10,000,000.
- `zone`: a code of 1 to 4 characters (`A-Z`, `0-9`) or none; `zoneSource`: `carrier` or `computed`, none when the zone is none.
- `weight`: `carrierBillableOz` or none, `packageOz`, and `lengthIn`, `widthIn`, `heightIn` (all three or none). Decimal text with at most two places; the engine turns each into whole hundredths and uses integer math (big integers for the volume).
- `weightRules`: the version in effect (`versionId`, `rules`) or none.
- `platform`: `org` (plan id, version id, version number, percent base, grids) or none, and `override` (the same without a percent base) or none.
- `threePl`: `client` and `default`, each a version or none.

Block reasons: `NO_PLATFORM_RULE`, `NO_3PL_RULE`, `NO_ZONE`, `NO_WEIGHT_BAND` (the last two with `layer`: `platform` or `three_pl`), `NO_WEIGHT_RULE`, `NO_DIMENSIONS`, `INVALID_RULE`. The engine writes no task; the rates and purchase specs decide how a block is shown.

Order of work: band weight, platform grid and cell, platform markup, 3PL grid and cell, 3PL markup, snapshot. The first block ends it.

Half up in integers: `floor((baseCents × percentBp + 5000) / 10000)`. Dimensional hundredths of an ounce, with sizes in hundredths of an inch: `ceil(l × w × h × 1600 / (1,000,000 × divisor))`. The threshold compares the exact volume: dimensional weight applies only when the volume is above it.

Caps: percent 0 to 100,000 basis points; flat and minimum 0 to 100,000 cents; divisor 1 to 100,000; threshold 1 to 1,000,000 cubic inches.

Worked examples (unit tests; all numbers are made up):

| Case | Carrier cost | Platform cell | Platform markup and price | 3PL cell | Base | 3PL markup | Client price |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A | $10.00 | 10% + $0.20 | $1.20, $11.20 | 10% + $0.30 | platform price | $1.42 | $12.62 |
| A2 | $10.00 | 10% + $0.20 | $1.20, $11.20 | 10% + $0.30 | carrier cost | $1.30 | $12.50 |
| B | $10.05 | 12.5% | $1.26, $11.31 | 10% | platform price | $1.13 | $12.44 |
| B2 | $10.05 | 12.5% | $1.26, $11.31 | 10% | carrier cost | $1.01 | $12.32 |
| C | $5.00 | 5%, minimum $0.50 | $0.50, $5.50 | 10%, minimum $1.00 | platform price | $1.00 | $6.50 |

Weight examples (made up divisors): a 12 × 10 × 8 in box at 32 oz with divisor 200 gives 76.80 oz, source `dimensional`. A 10 × 10 × 10 in box with divisor 300 gives 53.34 oz (53.33… rounded up). The first box with a threshold of 1,728 cubic inches gives 32 oz, source `package`.

**The snapshot** (`priceSnapshot`, a Zod schema, `schema: 1`):

- `currency` (`USD`), `service`.
- `carrierCostCents`, `platformMarkupCents`, `platformPriceCents`, `threePlMarkupCents`, `clientPriceCents`.
- `percentBase`.
- `platform` and `threePl`, each: `planId`, `versionId`, `versionNo`, `scope` (`org` or `warehouse`; `default` or `client`), `zoneColumn` (`named` or `other`), `bandUpToOz` (none for an open ended band), `percentBp`, `flatCents`, `minCents`, `percentPartCents`, `minApplied`. `platform` also has `orgVersionId`, the version the percent base came from.
- `zone`, `zoneSource`.
- `weight`: `packageOz`, `dimensionalOz` or none, `carrierBillableOz` or none, `bandOz`, `source` (`carrier`, `package` or `dimensional`), `weightRuleVersionId` or none.

### Data model (one migration; confirmed by Ayaz, 1 Jan 2027)

**`markup_plans`** (class `org`): one row per thing that can have prices.

| Column | Type | Rule |
| --- | --- | --- |
| `id` | uuid | primary key |
| `org_id` | uuid, required | the 3PL; foreign key to `organizations` |
| `layer` | text, required | `platform` or `three_pl` |
| `warehouse_id` | uuid, optional | platform layer only; set means that warehouse's override; composite foreign key `(warehouse_id, org_id)` to `warehouses` |
| `client_id` | uuid, optional | 3PL layer only; set means that client's own plan, empty means the 3PL's default plan; composite foreign key to `clients` |
| `created_at`, `updated_at` | timestamptz | |

- Check: a platform row has no `client_id`; a 3PL row has no `warehouse_id`.
- Unique: `(id, org_id)`; one platform org plan per org; one override per `(org_id, warehouse_id)`; one default 3PL plan per org; one plan per `(org_id, client_id)`. Partial unique indexes.
- Rows are never deleted. The writer makes a plan row the first time a draft is saved for it.

**`markup_plan_versions`** (class `org`): plan 1:N versions.

| Column | Type | Rule |
| --- | --- | --- |
| `id` | uuid | primary key; the "rule version" a label freezes |
| `org_id`, `plan_id` | uuid, required | composite foreign key to `markup_plans (id, org_id)` |
| `version_no` | integer, required | unique per plan; the highest of the plan plus 1, taken when the draft is made |
| `status` | text, required | `draft`, `published`, `cancelled` |
| `effective_at` | timestamptz | required once published |
| `three_pl_percent_base` | text, optional | `platform_price` or `carrier_cost`; see AC-17 |
| `grids` | jsonb, required | the grid document |
| `note` | text, optional | at most 500 characters |
| `row_version` | integer, required, default 1 | rises on every save |
| `created_by`, `published_by` | uuid, optional | the actor from the scope; no foreign key yet (spec 0032 adds it). The audit row is the record of who |
| `published_at`, `created_at`, `updated_at` | timestamptz | |

- Unique: one draft per plan (partial); `(plan_id, effective_at)` among published versions.
- Index: `(plan_id, effective_at DESC)` among published versions.
- The guard trigger of AC-14, error code `PR001`.

**The grid document** (`grids`): `{ grids: [...] }`, at most 60 entries, each:

- `service`: a code matching `^[a-z][a-z0-9_]{1,59}$`.
- `minMarkupCents`.
- `zoneColumns`: 1 to 20 columns, each a list of 1 to 20 zone codes.
- `otherZones`: true or false. When true, every band row has one more cell, at the end.
- `weightBands`: 1 to 40 bands, each `upToOz` (decimal text, above 0) or none for an open ended last band.
- `cells`: one row per band, each row one cell per column, each cell `percentBp` and `flatCents`.

A draft may be incomplete (cells may be empty, bands in any order). Publish requires the strict form.

**`carrier_weight_rule_versions`** (class `global`, no org): the platform's divisor list.

| Column | Type | Rule |
| --- | --- | --- |
| `id` | uuid | primary key |
| `version_no` | integer, required | unique |
| `status`, `effective_at`, `note`, `row_version`, `created_by`, `published_by`, `published_at`, `created_at`, `updated_at` | | as above, with the same guard |
| `rules` | jsonb, required | `{ services: { <code>: { kind: "none" } or { kind: "divisor", divisor, appliesOverCubicIn or none } } }` |

- Unique: one draft; `effective_at` among published versions.

**State transitions**: `draft` → `published` → (only before its start) `cancelled`; `draft` → `cancelled`. Nothing leaves `cancelled`.

### Writer and reader functions (`packages/db/src/pricing/`; no HTTP route in this spec)

| Function | Key inputs | Key outputs | Scope needed | Key errors |
| --- | --- | --- | --- | --- |
| `saveMarkupDraft` | plan key (`layer`, `warehouseId` or `clientId`, each may be none), `expectedRowVersion` (none for a first draft), `grids`, `threePlPercentBase`, `note` | the draft | whole org for the 3PL layer; platform for the platform layer | `VERSION_CONFLICT`, `PLAN_TARGET_NOT_FOUND`, `422` for a document that does not parse |
| `publishMarkupDraft` | `versionId`, `expectedRowVersion`, `effectiveAt` (a time or `now`), `knownServices` | the published version | as above | `VERSION_CONFLICT`, `VERSION_NOT_DRAFT`, `PLAN_NOT_VALID` (with the problems), `EFFECTIVE_AT_IN_PAST`, `LATER_VERSION_SCHEDULED` |
| `cancelMarkupVersion` | `versionId`, `expectedRowVersion` | the cancelled version | as above | `VERSION_CONFLICT`, `VERSION_IN_EFFECT` |
| `saveWeightRulesDraft`, `publishWeightRulesDraft`, `cancelWeightRulesVersion` | the same shapes | the same | platform | the same |
| `readPlansForQuote` | `clientId`, `warehouseId`, `at` | the `platform`, `threePl` and `weightRules` parts of the engine input | whole org, opened by the server | none; a missing plan is simply none |

Audit details: `layer`, `planScope` (`org`, `warehouse`, `default`, `client`), `versionNo`, `scheduled` (true when the start is later than now) and `gridCount` for a plan; `versionNo`, `scheduled` and `serviceCount` for the weight rules; a cancel adds `wasDraft`. The target is the version id. Event `pricing.published`: `planVersionId`, `layer`, `clientId` or none, `warehouseId` or none, `effectiveAt`; no routes yet.

Each writer locks the plan row `FOR UPDATE` first, then the version. The rates and purchase specs call `readPlansForQuote` once per quote request and pass the result to `priceQuote` for every service.

**Value sourcing**:

| Action | Value | Source |
| --- | --- | --- |
| quote | carrier cost, service, zone, zone source, carrier billable weight | the rates adapter's normalized rate (row 26) |
| quote | package weight and the three sizes | `packages.weight_oz`, `length_in`, `width_in`, `height_in` (spec 0031) |
| quote | which warehouse's override | `orders.warehouse_id`, never a value from the screen |
| quote | which client's plan | `orders.client_id` |
| quote | `at` | the server clock when the quote is made, passed to `readPlansForQuote` |
| quote | percent base | `three_pl_percent_base` of the platform org plan version in effect |
| quote | cell, minimum | the chosen grid in `grids` |
| quote | divisor, threshold | `rules` of the weight rules version in effect |
| publish | `knownServices` | the service list of row 26's spec, passed in by the caller |
| publish | `effective_at` for `now` | the transaction's `now()` |
| publish, save | `org_id`, actor | the scope (`app.org_id()`, `app.user_id`) |
| publish | `version_no` | highest of the plan plus 1, under the plan's lock |
| void | the three amounts | the stored snapshot, through `reversalOf` |
| any screen | which fields of a snapshot | the viewer's money level and its schema (AC-11) |

**Key invariants**:

- Client price = carrier cost + platform markup + 3PL markup, always, in whole cents.
- A published version never changes. A price change is always a new version.
- A quote uses only versions whose start time has passed.
- No missing rule ever becomes a zero markup.
- A snapshot holds everything needed to explain and reverse a price without reading a plan.

**Security model**:

- Row level security is on for all three tables, in the same migration, with grants to `pns_app` of select, insert and update. No delete.
- `markup_plans`: read with `org_id = app.org_id() AND app.all_clients()`. Insert and update add: the layer is `three_pl` and not `app.is_platform()`, or the layer is `platform` and `app.is_platform()`.
- `markup_plan_versions`: the same, with the layer read from the plan row.
- `carrier_weight_rule_versions`: everyone reads; insert and update need `app.is_platform()`.
- A platform scope must name one target org and cover all its clients (spec 0032).
- A client user's quote: the server checks the action, then opens its own whole org read for the rules. A client scope never sees a rule row.
- Role checks stay in the policy table: `markup.manage` (admin, finance) for the 3PL layer, and the platform action of spec 0032 for the platform layer and the weight rules. The routes come with row 28.
- A 3PL user never receives the carrier cost, the platform markup or a platform grid. A 3PL's whole org scope can read platform rows in the database only so that a quote can be priced; no reader returns them to a 3PL user.
- **Risk of the `carrier_cost` base**: a 3PL can divide the percent part of its own markup by its percent and get the carrier cost. Only the platform can turn this base on, per 3PL, and the snapshot records it. With the default base this does not arise.
- Audit rows and events hold ids, enums, counts and booleans. No customer data is touched.

**Configuration required**: none.

**Critical test scenarios**:

- The four single layer examples and cases A to C, both bases, verifies **AC-1**, **AC-2**, **AC-3**.
- Generated inputs: the three parts always add up, and the same input gives the same snapshot, verifies **AC-3**, **AC-10**.
- Override grid present, absent, and present without the service; client plan likewise; no org plan in effect, verifies **AC-4**.
- Named zone, unlisted zone with and without "Other zones", no zone; a block in one layer names it, verifies **AC-5**, **AC-8**.
- 16.00 and 16.01 oz; above a capped last band; an open ended band, verifies **AC-6**.
- Carrier weight wins; "no dimensional weight"; the two divisor examples; the threshold; no rule; no sizes, verifies **AC-7**.
- A negative cell and a cost of 0 are refused; an all zero cell prices, verifies **AC-8**, **AC-9**.
- One snapshot through the three schemas; each role's level, verifies **AC-11**.
- `reversalOf` on cases A and C, verifies **AC-12**.
- Each publish problem alone and several together, verifies **AC-15**.
- A version scheduled for tomorrow: not read today, read with tomorrow's time; an update of a published row fails with `PR001`; a cancel after the start fails, verifies **AC-14**, **AC-16**.
- A publish earlier than a scheduled version is refused, verifies **AC-14**.
- The five cases of AC-18 and the weight rules table, as `pns_app`, verifies **AC-13**, **AC-17**, **AC-18**, **AC-19**.
- Two saves with the same `row_version`; two publishes of one draft, verifies **AC-21**.
- A publish writes one audit row and one event with allowed keys only, verifies **AC-20**.

## Build plan

PR 1 is pure and has no migration. PR 2 holds the migration and comes after spec 0032's scope piece. Both are two key.

1. `layerMarkup`, a first `priceQuote` over grids given in memory, and the snapshot schema, with the examples, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-10**.
2. `bandWeight`, `findCell`, grid choice per layer and the block reasons, satisfies **AC-4**, **AC-5**, **AC-6**, **AC-7**, **AC-8**, **AC-9**.
3. The three view schemas, the new money levels in `visibility.ts`, the enum in `packages/shared/src/users.ts` (the web learns the new values first), spec 0005's visibility table, and `reversalOf`, satisfies **AC-11**, **AC-12**.
4. The plan and weight rule document schemas and both publish checks, satisfies **AC-15**.
5. The migration: three tables, the guard, row level security and grants, the schema files, `TABLE_CLASSES` and the catalog test of `rls.test.ts`, satisfies **AC-13**, **AC-14**, **AC-18**, **AC-19**.
6. The writers, the new audit actions (`pricing.version_published`, `pricing.version_cancelled`, `pricing.weight_rules_published`, `pricing.weight_rules_cancelled`) and the event `pricing.published`, satisfies **AC-14**, **AC-17**, **AC-20**, **AC-21**.
7. `readPlansForQuote` and one integration test that publishes both layers and the weight rules, reads them and prices case A, satisfies **AC-16**, **AC-2**.

## Consequences

**Positive**:

- One function and one record give the same cents to rates, purchase, wallet, the amount owed and void.
- A price can always be explained from its snapshot, years later.
- Prices change from any date without touching a bought label.

**Negative / tradeoffs**:

- A switch of the percent base, or a new platform grid, changes what every client of that 3PL pays from that date, without the 3PL doing anything. Nothing here tells the 3PL.
- With the platform price as base, the 3PL's percent compounds on the platform's markup.
- To publish for "now" while a later version is scheduled, the scheduled one must be cancelled first.
- Cells live in JSON: no database check per cell and no SQL over cells.
- A service is sold only when both layers have a grid for it and, without a carrier billable weight, a weight rule. Until the first lists are published every quote is blocked.
- Carriers round sizes and weights in their own ways. Our dimensional weight only picks the markup cell, so it can sit one band off the carrier's.

**Neutral**:

- `ARCHITECTURE.md` section 7 names `markup_rules` and `clients.markup_plan_id`; neither is built. The plan points to the client.
- The storage part waits for spec 0032. The migration number is the next free one at build time; the moderator sets it.
- `pricing.published` has no consumer yet.

## Follow-up

- [ ] Spec 0032 (platform role and finance screen shell): `app.is_platform()`, the platform scope (one target org, all clients), the platform action for pricing, where the audit rows of the weight rules go (they have no org), and the foreign key for `created_by` and `published_by`.
- [ ] Row 28 (editor): the routes and screens for both layers and the weight rules, the readers it needs, a warning before a change that moves client prices, and the percent base shown to the 3PL as a read only line.
- [ ] Row 26 (rates adapter): the list of service codes, the zone with its source, the carrier's billable weight, and what counts as carrier cost. Check Calatonship's current docs; a web search on 31 Dec 2026 found no public ones.
- [ ] Row 31 (buy one label) and row 29 (wallet, spec 0030): store the snapshot, honour an unexpired quote, post the debit and the owed amount from it. Row 34 (void): use `reversalOf`.
- [ ] ADR 0007: amend item 9 (the platform role and finance screen are in Phase 2) and close the open point on voids.
- [ ] Scope row 27: its "Done when" needs the two layers, the warehouse override, the weight rules and the views.
- [ ] `/sync`: `ARCHITECTURE.md` sections 6, 7 and 11.1 and `CLAUDE.md` rules 7 and 8 still describe one layer and cost for admin and finance.
- [ ] Later: tell a 3PL when its platform price or percent base will change; carrier rounding of sizes, once the contract is in hand; disclosed fees.

## References

**Project sources**:
- ADR 0007 (three levels, two price layers, visibility by level); ADR 0001 item 5 (grid cells of percent plus dollars).
- `CLAUDE.md` rules 2, 4, 7, 8, 9; `ARCHITECTURE.md` section 11.1; `docs/blueprint.md` slides 19 to 21.
- Specs 0003 (row level security), 0005 (`project`, visibility), 0006 (audit and events), 0031 (package sizes and weight).
- `packages/domain/src/policy/visibility.ts`, `packages/db/src/schema.test.ts` (`TABLE_CLASSES`), migration 0004 (`app.all_clients()`).

**Practices & standards**:
- Money in integer minor units with one stated rounding rule.
- Immutable, effective dated versions for rules that price past events.
- Pure core, I/O at the edges.
