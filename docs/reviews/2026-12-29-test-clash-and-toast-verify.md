# Verify: one client code per browser spec, and a toast that covers no action

**Date**: 2026-12-29 · **Branch**: `phase-1/fix-test-clash-and-toast` · **Verdict**: PASS; the full suites run on GitHub

Two open items of `docs/handoff.md`. Checked on Windows 11 against PostgreSQL 16 and the built app (Chromium). Made up names only. No two key path, no migration.

| What | Evidence |
| --- | --- |
| `store-connect.spec.ts` and `manual-order.spec.ts` can share a shard | `store-connect` now makes client `SUMAC` ("Sumac Goods") with its own product, shop and supervisor. Both files passed in one run on one database. |
| No other pair clashes | Every client code a browser spec makes, and the seeded `ACME` and `BOLT`, was listed: `MAPLE` was the only one used twice. |
| Before the fix the toast hid the drawer's actions | The new test failed at 1280 px: the toast ended at 820 px, over the footer that starts at 771 px. |
| After it, "Client created" covers no action | `client-management.spec.ts`, at 1280 and 390 px, while the toast shows: it overlaps neither the footer, the header nor "Invite user"; axe finds nothing serious; "Invite user" is clicked at once and opens the invite form. Pictures looked at. |

"Invite user" itself moved from the footer to the setup list with spec 0015, so what the toast still hid was "Activate" and the menu beside it (which also holds "Invite user"). The rule is in `globals.css`: while a drawer shows its footer, toasts stand above it. It holds for every drawer (order, product, stock), and assumes the footer is one row of buttons.

| Run | Result |
| --- | --- |
| Typecheck, lint, format check, knip | clean |
| `apps/web` unit tests | 825 passed |
| Browser, whole files: `client-management`, `store-connect`, `isolation-thread`, `manual-order` | 114 passed, with the sign in setup |
| Browser, whole files: `client-management`, `holds-cancels`, `order-complete`, `stock-reservation`, `design-system`, `order-drawer` | 116 passed, 1 failed, 4 not run: the known red of this laptop, `order-drawer` axe staff (sideways overflow after other specs) |
| Browser: `order-drawer` alone | 34 passed, with the sign in setup |

Not run: the other browser specs and the API suites (GitHub runs them).
