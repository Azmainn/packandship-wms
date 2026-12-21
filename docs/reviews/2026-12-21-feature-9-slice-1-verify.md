# Verify, feature 9 slice 1 (tokens, theme, base components, design.md), 2026-12-21

**Run by**: Claude Opus 5.5, against the real built app: `E2E_KEEP=1 pnpm e2e` (production builds; API :4100, web :3100, fresh database), a second `next start` on :3200 with `DEPLOY_ENV=production`, Playwright scripts driving Chromium, and curl.
**Spec**: [0008](../specs/0008-design-system-app-shell/index.md), slice 1 (build plan steps 1 to 4).
**Verdict**: PASS for slice 1. Each acceptance criterion this slice covers has evidence below. Parts of AC-4, AC-6, AC-20 and AC-21 belong to slices 2 and 3 and are listed under Owed.

## Found and fixed during verify
- **Input focus ring missing.** The Input carried `outline-none`, which in Tailwind 4 pins `--tw-outline-style` to `none`, so `focus-visible:outline-2` drew nothing. Removed it; a Tab now shows a 2 px solid `#1f5eff` ring (`rgb(31, 94, 255)`, offset 1 px).
- **Loading button lost its name.** The label was hidden with `invisible`, which removes it from the accessible name. Now hidden with `opacity-0`; the button keeps its name, is disabled and has `aria-busy="true"`.

## Evidence ledger
| AC | Check | Command | Result |
| --- | --- | --- | --- |
| 1 | No raw colour, arbitrary value, inline style or fractional spacing in `app`, `components`, `lib` | `apps/web/checks/tokens.test.ts` (one case per file) | all pass; the 7 old inline styles were moved to classes |
| 1 | The checker catches `text-[#333]`, `style={{ color: "red" }}`, `p-1.5`, `w-(length:13px)`; `token-exempt: reason` passes, an empty reason does not | `apps/web/checks/token-rules.test.ts` | 7 of 7 |
| 1 | Stock scales removed | Tailwind `compile()` of `globals.css` in the token test | `bg-red-500`, `text-white`, `text-lg`, `rounded-md`, `shadow-md`, `bg-black` produce no CSS; `bg-primary`, `text-grid`, `rounded-sheet`, `shadow-raised` do |
| 2 | Token values match the spec table, light and dark | token test | 30 roles in both themes, sizes, radii, spacing, motion |
| 2 | Inter from our own origin | `curl :3100/sign-in` | font is `/_next/static/media/inter_latin_wght_normal-…woff2`; no `http(s)://` host in the HTML; body font `inter, "inter Fallback", …` |
| 2 | No request to another origin | e2e `the showcase loads with no request to another origin`; live script on sign in, design system, 390 px | `foreign requests []` |
| 3 | Contrast pairs in both themes | token test | every pair passes; the old `#8a8a8a` label grey fails on white (guard case) |
| 3 | Measured live on the showcase | e2e (light and after switching to dark) | no row reads "(fails)"; dark table in the screenshot below |
| 4 | A dark device with nothing stored starts Light | e2e theme test, `colorScheme: "dark"` | no `dark` class, Light radio checked |
| 4 | Dark survives a reload with no flash | e2e theme test, `DOMContentLoaded` probe | `dark` class present before the page finished parsing |
| 4 | Match device follows the device | e2e theme test | dark, then light after `emulateMedia({ colorScheme: "light" })` |
| 4 | Full page screenshot in each theme | e2e theme test | [light](evidence/2026-12-21-feature-9-slice-1/design-system-light.webp), [dark](evidence/2026-12-21-feature-9-slice-1/design-system-dark.webp) |
| 5 | `design.md` at the repo root | file review | colour roles, type, spacing, shape, shadow, motion, theme, icons, every component (built and to come) with states, do and don't, names `globals.css`, the three section 15 amendments |
| 6 | Built from shadcn source on Radix | file review | Button (Radix `Slot`), Input, Label (Radix `Label`), Sonner Toaster from shadcn `new-york-v4`, restyled; `components.json` has `iconLibrary: phosphor` |
| 6 | No Lucide | token test `never imports Lucide` | no source file or dependency mentions it |
| 6 | One Toaster, bottom right, tokens, Phosphor icon | live script on `/design-system`, Success toast; e2e theme test after review | bottom right (right edge 1256 of 1280), an `svg` icon ([screenshot](evidence/2026-12-21-feature-9-slice-1/toast.webp)). **Corrected after review**: the first run only looked right in light by coincidence; Sonner's own stylesheet beat our block. Fixed by specificity; the e2e now reads light `rgb(255,255,255)` on `rgb(236,236,236)` with the sheet shadow and dark `rgb(25,25,25)` on `rgb(42,42,42)` with no shadow, Inter in both |
| 6 | Field ties its error to the control | live script | `aria-invalid="true"`, `aria-describedby` points at "Enter a weight above zero." |
| 11 (early) | Control heights | live script | 36 px at 1280; 44 px inside `data-density="touch"`; 44 px at 390 px wide |
| 12 (early) | Visible focus | live script after the fix | 2 px solid ring in `--ring` blue on the first Tab |
| 20 | Signed out visit | `curl :3100/design-system`; e2e | 307 to `/sign-in` |
| 20 | Signed in, outside production | live script | 200, foundations and first components rendered |
| 20 | Production | live script against :3200 (`DEPLOY_ENV=production`) | 404 page; `showcaseVisible` unit test |
| 21 | Sign in on the new components, "Pack&Ship" in title and sign in | live script, `curl` | `<title>Pack&amp;Ship</title>`, eyebrow "Pack&Ship", h1 "Sign in", labels Email and Password; bad password shows "Invalid email or password" as an alert in `--destructive-text` ([screenshot](evidence/2026-12-21-feature-9-slice-1/sign-in-error.webp)) |
| 21 | Auth e2e suite still passes | `pnpm e2e` | 6 of 6 auth tests (one selector moved from `p.error` to the alert role), 4 of 4 showcase tests (10 in all after the review fixes) |
| 22 (early) | Sign in at 390 px | live script | scroll width 390 of 390 ([screenshot](evidence/2026-12-21-feature-9-slice-1/sign-in-390.webp)) |

## Checks run
- `pnpm run ci`: green (web: 149 tests).
- `pnpm e2e`: 9 of 9 passed before and after the two verify fixes; 10 of 10 after the test step and the review fixes.
- `next build`: compiles; the font resolves from `@fontsource-variable/inter` inside the package, so no copy into `app/fonts/` was needed.

## Owed to later slices (not failures of slice 1)
- AC-4: the Appearance choice moves into Settings with slice 3 (today it is on `/design-system`); the dark axe runs come with slice 2 (AC-12).
- AC-6, AC-20: the rest of the component set and every state on the showcase (slice 2).
- AC-21: the other existing pages still use the old classes, now scoped to `.sheet` and `.nav` in the base layer so they never reach a new component (slice 3).
- AC-22: `/design-system` at 390 px scrolls sideways (590 of 390) because the old 200 px nav column is still in place; the slice 3 shell replaces it.

## For /check review
- The old page styles live on in `globals.css` until slice 3; check they cannot leak onto new components.
- `lib/contrast.ts` holds one exempt raw white for the "white on `--destructive`" pair.
