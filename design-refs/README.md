# Design references (feature 9, specs 0008 and 0011)

Uploaded by the owner on 21 Dec 2026.

- `invoice-reference.webp`: the look until 23 Dec 2026, kept for history; `new-light/` replaced it. White sheet on a light grey ground, grey labels over dark values, pill tags ("From", "To", "Payment"), thin row lines, right-aligned money, no colour except content.
- `sidebar-inspiration.png`: the sidebar layout only. Brand mark top left with a collapse button, a client switcher under it, then a flat list of icon and label items with the active item filled. Its dark theme and pink glow are NOT the look: `ARCHITECTURE.md` section 15 and ADR 0001 decide that (light, a flat neutral grey fill on the active item since spec 0011, no glows).
- `linear/DESIGN.md`: how linear.app looks, with measured values and three screenshots (23 Dec 2026). A study the owner asked for, not our rules; the owner's pick is in `new-light/`.
- `context-dev-taste.md`: the Context.dev "taste" text the owner asked to save. Reference only, not a skill agents load.
- `new-light/`: the look the owner picked on 23 Dec 2026 ("New light", from three clickable looks). Later the same day the owner turned down extra colours (tinted statuses, a colour per client) and asked for main buttons that feel "a little analogue" (`main-button.webp`: resting, hover, pressed). Six screenshots and the prototype's CSS (`[data-look=light]` and the shared rules). Spec 0011 adopts it and sets the final values (our own greys, the 4 px grid, measured contrast); the CSS is a sketch, not code to paste. Screens in the pictures that belong to Phase 1 or later are not built by spec 0011.

There are no HTML prototypes here. The owner asked on 22 Dec 2026 for a clickable one of the whole product; its approved screens will guide the Phase 1 screens (`docs/handoff.md`).
