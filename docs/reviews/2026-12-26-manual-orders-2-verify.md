# Verify: manual orders, slices 2 and 3 (feature 16, spec 0016)

**Date**: 26 Dec 2026 · **Branch**: `phase-1/0016-manual-orders-2`, on `c0ac43d` (`main` with PR 127) · **By**: builder agent (Opus 5.6)
**Contract**: [spec 0016](../specs/0016-manual-order-ready-to-ship/index.md), build plan tasks 6 to 12. Slice 1: [its verify file](2026-12-26-manual-orders-1-verify.md).
**Verdict**: PASS. Every criterion of the spec now has evidence, here or in slice 1's file.

"API test" is `apps/api/src/orders/orders.e2e.test.ts` (70 tests, the real API on PostgreSQL 16 as `pns_app`). "Unit test" is `apps/web/lib/orders.test.ts`. "Browser test" is `apps/web/e2e/manual-order.spec.ts` against the built apps. Pictures are in `evidence/2026-12-26-manual-orders-2/`, each at 1280 and 390 px, light and dark.

## Evidence ledger

| AC | Check | Where | Result |
| --- | --- | --- | --- |
| 5 | An incomplete order is refused without the flag, saved with it | API test `AC-5, AC-6` | without: `422 ORDER_INCOMPLETE` with codes and positions, nothing stored; with: `201`, `NEW`, `address_incomplete`, `sku_unmapped` or both; an empty address with one described line is saved; a complete order with the flag is Ready |
| 5 | The flag lifts no other rule | API test | no lines, another client's product, quantity 0: `422` at the field; an archived client: `409`; nothing written |
| 6 | Lines are stored as sent | API test | described and catalog lines mixed, in order; the text trimmed; `sku_id`, `external_sku` and `source_line_id` null for a described one; the same description twice is fine |
| 7 | Client and stock gates add their reasons | API test | paused with stock control: `client_inactive`, `stock_pending`, with no flag needed |
| 8 | One key, one order, with the flag too | API test; browser test | refused, then sent 5 times at once with the flag under the same key: one order. A lost answer to "Save anyway": "Check again" sends the same body and flag, and finds it |
| 9, 21 | Roles and isolation on both tabs | API test `AC-21` | each role sees the waiting orders of the same clients as the Ready ones and no other; the flag gets nobody past `403` or `404`; finance reads masked names on both |
| 10 | `tab=all` | API test | New, Ready, Awaiting stock and On hold, newest first, paged without a gap; `ready` holds Ready only; `clientId` narrows both |
| 13 | Two tabs with their own address | browser test; [All orders](evidence/2026-12-26-manual-orders-2/all-1280-light.webp), [390](evidence/2026-12-26-manual-orders-2/all-390-light.webp), [empty Ready list](evidence/2026-12-26-manual-orders-2/ready-empty-1280-light.webp) | `/orders` and `/orders?tab=all`; All orders adds Status; nothing sticks out of its cell and nothing scrolls sideways at 1280 or 390 px, measured; the same with very long names at 390 px. On a phone the quantity follows the last word of the full name (Ayaz), measured |
| 14 | Why an order waits | unit test; browser test | the pill, the first reason and "+N", all of them in the title; "Not in catalog" with the neutral tile and no weight; "No address"; the empty Ready list leads to All orders; no reason under Cancelled, Shipped or any other end state (Ayaz) |
| 15, 16 | Described lines | browser test ([picker](evidence/2026-12-26-manual-orders-2/picker-1280-light.webp), [lines](evidence/2026-12-26-manual-orders-2/warning-390-light.webp)) | the typed text is the last choice, only once the search has answered; with a result, Enter picks the product; the client is fixed by a product, not by a described line; a product already on the order says so and is not described beside itself, nor is anything after a search that failed |
| 17 | The warning and "Save anyway" | unit test; browser test ([1280](evidence/2026-12-26-manual-orders-2/warning-1280-light.webp), [390](evidence/2026-12-26-manual-orders-2/warning-390-light.webp)) | only for gaps, never for a broken rule; the reasons follow what is typed; it goes once the order can ship and a new gap warns again; "Create order" sends nothing incomplete; a product only the server knows is inactive leads to the same place; the first wrong field takes focus, a line too, with its message in view; read out once, not for every key |
| 18 | The toasts | unit test; browser test ([toast](evidence/2026-12-26-manual-orders-2/toast-1280-light.webp)) | ready with no "View"; saved as incomplete, waits in New and already saved with "View", which opens All orders; the page does not change by itself; with another client picked in the sidebar "View" switches to the order's client, and then a Ready order has it too |
| 19, 20 | Form rules | browser test | as in slice 1, now for "Save anyway" too: focus moves to "Check again" when it is gone |
| 11, 12 | An address that can't be read (Ayaz, 26 Dec 2026) | API test; browser test ([1280](evidence/2026-12-26-manual-orders-2/unreadable-all-1280-light.webp), [390](evidence/2026-12-26-manual-orders-2/unreadable-all-390-light.webp), [Ready](evidence/2026-12-26-manual-orders-2/unreadable-ready-390-light.webp)) | one damaged row among good ones, three kinds of damage: `shipTo.unreadable` is true and the three details null, for admin, finance and client admin, on both tabs; the other rows stay whole and finance's masked; one log line and one report to Sentry per request, with the order ids (log only), the count and the cause, no address, key or key id; when no address of a page of two or more can be read the keys are wrong, and the list answers `500` as in slice 1; a page of one is marked; a create answer about that order still answers `500`. The page says "Address can't be read", on a phone under the status |
| 22 | The walk and axe | browser test | the whole story of the criterion; no serious or critical issue on the list, the picker, the warning, the toast and both empty lists, in both themes at both widths |
| 23 | Nothing else changed | knip, `git diff` | clean; no migration, audit action, event, queue or permission change; no two key path touched; `lib/orders.ts` exports for spec 0018 the query keys, "Not in catalog", "No address" and the "View" target |

## Also in this round

| What | Where | Result |
| --- | --- | --- |
| The invite form counts as open while something is typed, or a role or ticks were chosen, until it is sent | `invites.spec.ts`, four tests | a reconnect on an ended session keeps the page; emptied or sent, the page goes to sign in; text typed before the page was ready counts |
| Orders is a built page in the nav table | `nav.test.ts` | no phase mark |
| `.gitleaksignore` | gitleaks 8.30.1 over every ref, as in CI | kept as on `main`: a remote branch still holds that commit. No leaks found |
| "The largest order the rules allow" | API test | 3 byte characters, over 340 kB, read normally |
| The picker's note after a search | unit test | "Type more to narrow it." |

## Found during verify

- Fixed: at 1280 px the five columns of All orders ran into each other. The Store cell takes two lines there, like the status, and a test now measures every cell.
- Fixed: a described line said "not in the catalog" twice. It now has the tag, and after "Create order" the text "Can't ship until it is matched to a product."
- Fixed in a test: `client-management.spec.ts` stored an order encrypted with keys of its own, which the API cannot read. It now makes that order over the API.
- That order showed that one unreadable address made the whole list answer `500`. Ayaz decided on 26 Dec 2026; see the row above.
- The browser tests of the review round were run first against the web code before the fixes: all 11 failed. The one on a cancelled order failed there only because an earlier test had not made its order; the rule itself has a unit test over every status.

## Checks run

| Where | `pnpm run ci` | `pnpm e2e` (`E2E_PORT_OFFSET=10`) |
| --- | --- | --- |
| This branch, on `c0ac43d`, at `1ac58b6` (only docs came after) | green: web 605, api 497, db 230, domain 207, worker 39, shared 17, email 5; script tests, knip, lint and format clean | 234 of 234 |

The 2 skipped API tests are `launch.test.ts`, which runs on Linux only. Every database test ran. gitleaks finds nothing over every ref.
