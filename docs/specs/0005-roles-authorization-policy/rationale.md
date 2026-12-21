# 0005. Roles and authorization policy: rationale

## Context

Specs 0003 and 0004 made the app know who the caller is and which tenant rows they can reach. They left open what each role may do and see. Today three routes check roles by hand (`users.controller.ts`, `invites.controller.ts`, `invite.service.ts`), and nothing stops a new route from forgetting a check. CLAUDE.md rules 8 and 10 ask for a central deny by default policy, and for warehouse users never to see cost, markup or margin.

The feature 5 review (docs/reviews/2026-12-21-feature-5-rls.md) found that org level tables (`users`, `user_scopes`, `org_settings`, `warehouses`) accept writes from any scope, including client only scopes. RLS was meant as the last line, and the policy was meant to sit above it. This feature closes both.

Owner decisions (Azman, 21 Dec 2026, all recommended options): the supervisor and operator split, finance's reach, client admin vs viewer, customer details masked for finance only, no money at all for warehouse roles, and fixed roles with one per user.

## Options considered

### Option 1: Our own table and guard (chosen)

A pure permission table in `packages/domain`, a decorator plus a global guard in the API, and output schemas per audience.

**Pros**: no new dependency; pure and easy to snapshot test; one file to review; fits the existing explicit `@Inject` style and Zod at every boundary.
**Cons**: we own the code (small: a table, a guard, a boot check).

### Option 2: `@nestjs/authorization` (1.0.0, 4 Dec 2026)

NestJS's first party package (policy classes on routes and in services).

**Pros**: an official pattern, and less code of our own.
**Cons**: its peer dependencies need `@nestjs/core` and `@nestjs/common` 12 plus `@nestjs/authentication`. We stay on Nest 11 because nestjs-zod supports only 10 and 11 (build notes, spec 0001). It's also only a few weeks past 1.0.

### Option 3: CASL (`@casl/ability` 7.1)

An ability library with conditions on fields and records.

**Pros**: mature, supports field level rules.
**Cons**: it overlaps with RLS for record rules, and its rules are harder to review than a table. Ayaz reviews access, and a table is the clearest form for that.

## Rationale

The access model here is small and fixed: six roles, about 25 actions, record scoping already done by RLS. A table is the simplest thing that is complete, and a snapshot test turns every access change into a visible diff for the two key review. Option 2 would be the natural choice on Nest 12, and the follow up keeps it open. Option 3 solves record conditions we already solve in the database.

Out of scope records answer 404 rather than 403, so ids from other clients reveal nothing. Field cutting happens in output schemas per audience rather than by deleting keys, so a new field is hidden by default until a schema lists it.
