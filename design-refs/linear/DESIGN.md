---
name: Linear (linear.app, public website)
captured: 2026-12-23
source: https://linear.app/
method: headless Chromium at 1440x900 and 390x844; computed styles, root CSS variables, stylesheets, screenshots
colors:
  dark:
    page: "#08090a"
    panel: "#0f1011"
    raised: "#141516"
    raised-2: "#191a1b"
    secondary: "#1c1c1f"
    tertiary: "#232326"
    translucent: "#ffffff0d"
    text: "#f7f8f8"
    text-secondary: "#d0d6e0"
    text-muted: "#8a8f98"
    text-faint: "#62666d"
    border: "#23252a"
    border-strong: "#34343a"
    line: "#18191a"
    accent: "#7170ff"
    brand: "#5e6ad2"
    button-invert: "#e5e5e6"
    button-invert-hover: "#ffffff"
  light: # defined in the stylesheet under [data-theme=light]; the home page itself is dark
    page: "#ffffff"
    level-1: "#f8f8f8"
    level-2: "#f4f4f4"
    text: "#282a30"
    text-secondary: "#3c4149"
    text-muted: "#6f6e77"
    text-faint: "#86848d"
    border: "#e9e8ea"
    line: "#eaeaeb"
    brand: "#7070ff"
  status:
    green: "#27a644"
    yellow: "#f0bf00"
    orange: "#fc7840"
    red: "#eb5757"
    blue: "#4ea7fc"
    teal: "#00b8cc"
typography:
  family: "Inter Variable"
  mono: "Berkeley Mono"
  features: '"cv01", "ss03"'
  weights: { normal: 400, medium: 510, semibold: 590, bold: 680 }
  hero: { size: 44px, line: 44px, weight: 590, tracking: -0.44px }
  h2: { size: 32px, line: 40px, weight: 590, tracking: -0.16px }
  feature: { size: 18px, line: 28px, weight: 400 }
  body: { size: 15px, line: 24px, weight: 400, tracking: -0.165px }
  ui: { size: 13px, line: 20px, weight: 400, tracking: -0.13px }
  ui-small: { size: 12px, line: 16px, weight: 510 }
radii: { 4: 4px, 6: 6px, 8: 8px, 12: 12px, 16: 16px, 24: 24px, 32: 32px, pill: 9999px }
spacing:
  header-height: 72px
  page-max: 1344px
  page-gutter-phone: 24px
  min-tap: 44px
components:
  button-primary:
    {
      height: 40px,
      padding: 0 16px,
      radius: 9999px,
      background: "#e5e5e6",
      color: "#08090a",
      font: 15px/510,
    }
  button-secondary:
    {
      height: 40px,
      padding: 0 16px,
      radius: 9999px,
      background: "#ffffff0d",
      color: "#f7f8f8",
      font: 15px/510,
    }
  button-small: { height: 32px, padding: 0 12px, radius: 9999px, font: 13px/510 }
  app-tab:
    { height: 28px, padding: 0 10px, radius: 9999px, font: 12px/510, edge: 1px translucent ring }
  sidebar-item:
    { height: 28px, padding: 0 8px, radius: 6px, font: 13px/400, active-background: "#ffffff0d" }
motion:
  quick: 100ms
  regular: 250ms
  ease-out: "cubic-bezier(.25, .46, .45, .94)"
---

# Linear: design reference

Reference only. It describes another company's site so we can learn from it; our own rules are in [`design.md`](../../design.md). Do not copy Linear's name, logo, artwork or text.

Screenshots: `desktop.webp`, `features.webp`, `phone.webp`.

## Overview

Near black, quiet and dense. The product screen is the picture; everything around it steps back. Hierarchy comes from four shades of text and small weight changes, not from boxes, size or colour.

## Colors

- Surfaces climb in very small steps: `#08090a` page, `#0f1011` panel, `#141516` raised. Each step is barely visible, and a thin line does the rest.
- Text has four levels. The thing you act on is brightest; navigation, labels and details are `#8a8f98`; the least important is `#62666d`.
- The main button is light grey on black, not purple. The purple accent shows up on small things such as the "Beta" tag. Other colours belong to content: icons, status, code.

## Typography

- One family for everything, Inter Variable. Weights are 400, 510 and 590: softer steps than 400, 500 and 600.
- Section titles are two lines of the same size: the first bright, the second muted.
- Interface text is 12 to 13 px. Large text is tightened slightly; small text by about 1%.

## Layout

- Left aligned. Large empty areas around headings, tight spacing inside the product.
- Feature blocks share one outline and are divided by lines instead of floating as separate cards.
- In the pictured app: a dim sidebar on the page colour, and one framed panel for the work, with its title bar and tabs inside the frame.

## Elevation & Borders

- Depth is a 1 px line, usually a translucent white of 5 to 8%. Large shadows appear only under floating layers.
- Corners: 6 px rows, 8 px small tiles, larger outer frames, full pills for buttons and tabs.

## Components

- **Buttons:** pills, 32 or 40 px. One bright, the rest translucent with a faint edge.
- **Tabs:** 28 px pills. The active one is a lighter fill with a brighter edge.
- **Sidebar:** 28 px rows, small icons, muted text. The active row is a faint grey fill, with no accent colour.
- **Menus:** a raised panel with a soft edge; the highlighted row is a faint fill.

## Do's and Don'ts

- Do let one thing per screen be bright and mute the rest.
- Do frame the work area once, then use lines inside it.
- Do keep rows short and on one line.
- Don't outline every control in a dark line.
- Don't use the accent for navigation.
- Don't put cards inside cards.

## Not verified

- Linear's signed in app was not opened. App details come from the live mock up on the home page.
- Values under `light` were read from the stylesheet, not seen on a rendered page.
- Only the home page was read. Forms, tables and error states were not seen, so nothing is recorded for them.
