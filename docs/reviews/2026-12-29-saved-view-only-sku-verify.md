# Verify: a saved view keeps "only this product" (specs 0020 AC-18, AC-19 and 0027 AC-4)

**Date**: 2026-12-29 · **Branch**: `phase-1/saved-view-only-sku` · **Verdict**: PASS; the full suites run on GitHub. **Not merged until Ayaz confirms**: question Q3 of the wave 6 plan.

`onlySku` joins what a saved view holds. It is part of the `params` JSON in `saved_views`, so there is no migration. Checked on Windows 11 against PostgreSQL 16 and the built app (Chromium). Made up people only.

| What | Evidence |
| --- | --- |
| A view saved from a By SKU card's list opens the same list again | `by-sku.spec.ts`: a client user saves "Tees alone", opens every order with the product (one more order, and the button says "Views"), then chooses the view: the card's three orders, `sku` and `only` in the URL, the same after a reload, and "Only this product" in the filter |
| Saved, listed and changed over the API | `order-views.e2e.test.ts`: a view with `onlySku` is saved, listed and renamed with it; new filters replace it |
| Only with a product, and only `true` | the same file: `422` at `params.onlySku` without `skuId`, for `false` and for `"true"` |
| A damaged stored part is dropped (AC-18) | the same file: `onlySku` without a product, with a damaged product, and with another value than `true` |
| Two views of one product, with and without it, are told apart; a client that is gone takes both parts along | `order-queue.test.ts` |
| Each view is its owner's alone, for all six roles and two orgs | unchanged tests of `order-views.e2e.test.ts`, still green |

| Run | Result |
| --- | --- |
| Typecheck, lint, format check, knip | clean |
| `apps/api`: `order-views.e2e`, `orders-queue.e2e`, `order-by-sku.e2e`, 3 workers | 33 passed, none skipped |
| `apps/web` unit tests, `packages/shared` unit tests | 825 and 19 passed |
| Browser, whole files: `by-sku`, `orders-queue`, `bundle` | 40 passed, with the sign in setup |

Not run: the other browser specs and suites (GitHub runs them).

## The red CI run on 48c5a2d

`by-sku.spec.ts` "AC-8: words typed on the list never narrow a card's orders" failed once in CI. It was not this change: the test typed into Search at once, before the browser had taken over that part of the page, and such words are dropped. Shown with a throwaway probe, 12 loads per speed: at normal and 4 times slower processor speed no words were lost, at 10 and 20 times slower all were, and none at any speed once the list's rows had been waited for. The test now waits for the rows first, as the other search tests do; nothing it checked was taken out. `by-sku` and `orders-queue` then passed together twice, 39 each time.

Left open, for a person too: words typed in the first moments of a slow page load are lost, and the field is empty again. It is as old as the search field (spec 0020).

## Differences from the specs

- Spec 0027 AC-4 says "Saved views stay as spec 0020 AC-18 says, without `only`", and spec 0020 AC-18 lists what a view holds without `onlySku`. This change does the opposite on purpose. Both texts are to be edited once Ayaz confirms.
- A view saved from a card before this change keeps opening every order with the product, until it is updated.
- Deploy the API before the web app: an older API refuses to save a view with `onlySku` (`422`).
