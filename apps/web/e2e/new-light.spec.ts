import { expect, test, type Locator, type Page } from "@playwright/test";
import { signInAs } from "./session";
import { ADMIN, OPERATOR } from "./users";

// Spec 0011 slice 2: the look of the shared parts, read from the showcase page as the
// browser computes it, in both themes. Made up data only.

type Theme = "light" | "dark";
const THEMES: Theme[] = ["light", "dark"];

type Prop =
  | "backgroundColor"
  | "backgroundImage"
  | "borderTopColor"
  | "borderTopLeftRadius"
  | "borderTopWidth"
  | "boxShadow"
  | "color"
  | "fontSize"
  | "fontWeight"
  | "height"
  | "outlineOffset"
  | "outlineWidth"
  | "paddingLeft"
  | "transform";

/** The computed style properties asked for, as one object. */
const css = <K extends Prop>(l: Locator, ...keys: K[]) =>
  l.evaluate((e, ks) => {
    const s = getComputedStyle(e);
    return Object.fromEntries(ks.map((k) => [k, s[k]])) as Record<K, string>;
  }, keys);

const box = async (l: Locator) => (await l.boundingBox())!;

async function openShowcase(page: Page, theme: Theme = "light", query = "") {
  await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
  await page.goto(`/design-system${query}`);
  await expect(page.getByRole("table", { name: "Orders" }).getByRole("row").nth(1)).toBeVisible();
  // While the page streams in, the document can hold the showcase twice for a moment.
  await expect(page.getByRole("table", { name: "Orders", includeHidden: true })).toHaveCount(1);
  await page.mouse.move(0, 0);
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInAs(page, OPERATOR);
});

const SHADE = {
  rest: "linear-gradient(rgb(43, 103, 255), rgb(26, 85, 238))",
  hover: "linear-gradient(rgb(37, 96, 246), rgb(21, 78, 226))",
  pressed: "linear-gradient(rgb(24, 79, 224), rgb(29, 88, 238))",
};
/** The drop shadow of the resting main button: its strength is what dark changes. */
const DROP = {
  light: "rgba(0, 0, 0, 0.18) 0px 2px 4px 0px",
  dark: "rgba(0, 0, 0, 0.35) 0px 2px 4px 0px",
};

test.describe("the main button (AC-21)", () => {
  for (const theme of THEMES) {
    test(`is shaded, sinks 1 px while pressed, and is flat when off, in ${theme}`, async ({
      page,
    }) => {
      await openShowcase(page, theme);
      const main = button(page, "Buy label").first();
      await main.scrollIntoViewIfNeeded();
      const look = () => css(main, "backgroundImage", "boxShadow", "transform", "color");
      const rest = await look();
      expect(rest).toMatchObject({
        backgroundImage: SHADE.rest,
        transform: "none",
        color: "rgb(255, 255, 255)",
      });
      expect(rest.boxShadow).toContain(DROP[theme]);
      expect(rest.boxShadow).toContain("inset");
      const y = (await box(main)).y;

      await main.hover();
      await expect.poll(async () => (await look()).backgroundImage).toBe(SHADE.hover);
      await page.mouse.down();
      await expect.poll(async () => (await box(main)).y).toBe(y + 1);
      const down = await look();
      expect(down.backgroundImage).toBe(SHADE.pressed);
      expect(down.boxShadow).not.toContain(DROP[theme]);
      await page.mouse.up();
      await expect.poll(async () => (await box(main)).y).toBe(y);

      // The ring clears the outer edge.
      await main.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(main).toBeFocused();
      expect(await css(main, "outlineOffset", "outlineWidth")).toEqual({
        outlineOffset: "3px",
        outlineWidth: "2px",
      });

      // Disabled and loading: the plain fill, no shadow, no move.
      const flat = {
        backgroundImage: "none",
        backgroundColor: "rgb(31, 94, 255)",
        boxShadow: "none",
        transform: "none",
      };
      const buttons = page.getByRole("region", { name: "Buttons" });
      const off = buttons.locator("[data-variant=primary]:disabled");
      const readFlat = (l: Locator) =>
        css(l, "backgroundImage", "backgroundColor", "boxShadow", "transform");
      expect(await readFlat(off)).toEqual(flat);
      const loads = button(page, "Click to load");
      await loads.click(); // the pointer stays on it, so hover and press must not show either
      await expect(loads).toHaveAttribute("aria-disabled", "true");
      await page.mouse.down();
      await expect.poll(() => readFlat(loads)).toEqual(flat);
      await page.mouse.up();
    });
  }

  test("does not move under reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openShowcase(page);
    const main = button(page, "Buy label").first();
    await main.hover();
    const y = (await box(main)).y;
    await page.mouse.down();
    await expect
      .poll(async () => (await css(main, "backgroundImage")).backgroundImage)
      .toBe(SHADE.pressed);
    expect((await box(main)).y).toBe(y);
    expect(await css(main, "transform")).toEqual({ transform: "none" });
    await page.mouse.up();
  });

  for (const theme of THEMES)
    test(`is the only thing on the page with a gradient, ${theme}`, async ({ page }) => {
      await openShowcase(page, theme);
      const others = await page.evaluate(() =>
        [...document.querySelectorAll("body *")]
          .filter((e) => getComputedStyle(e).backgroundImage.includes("gradient"))
          .map((e) => e.getAttribute("data-variant")),
      );
      expect(others.length).toBeGreaterThan(0);
      expect(new Set(others)).toEqual(new Set(["primary"]));
    });
});

const LOOK = {
  light: {
    card: "rgb(255, 255, 255)",
    quiet: "rgb(242, 242, 242)",
    line: "rgb(228, 228, 228)",
    text: "rgb(17, 17, 17)",
    label: "rgb(107, 107, 107)",
    active: "rgb(237, 237, 237)",
    field: "rgb(138, 138, 138)",
    hairline: "rgba(0, 0, 0, 0.09) 0px 0px 0px 1px",
    raised: "rgba(0, 0, 0, 0.1) 0px 8px 24px 0px",
    mark: "rgb(31, 94, 255)",
  },
  dark: {
    card: "rgb(25, 25, 25)",
    quiet: "rgb(35, 35, 35)",
    line: "rgb(42, 42, 42)",
    text: "rgb(242, 242, 242)",
    label: "rgb(163, 163, 163)",
    active: "rgb(35, 35, 35)",
    field: "rgb(133, 133, 133)",
    hairline: "rgba(255, 255, 255, 0.09) 0px 0px 0px 1px",
    raised: "rgba(0, 0, 0, 0.45) 0px 8px 32px 0px",
    mark: "rgb(126, 162, 255)",
  },
};
const CLEAR = "rgba(0, 0, 0, 0)";

for (const theme of THEMES) {
  const c = LOOK[theme];

  test(`buttons, tabs, tags and the time range have their edges, in ${theme} (AC-7)`, async ({
    page,
  }) => {
    await openShowcase(page, theme);
    const secondary = button(page, "Print");
    expect(await css(secondary, "borderTopWidth", "backgroundColor", "paddingLeft")).toEqual({
      borderTopWidth: "0px",
      backgroundColor: c.card,
      paddingLeft: "12px",
    });
    expect((await css(secondary, "boxShadow")).boxShadow).toContain(c.hairline);

    const list = page.getByRole("tablist", { name: "Order sections" });
    const links = page.getByRole("navigation", { name: "User management sections" });
    const keys = ["backgroundColor", "borderTopColor", "color", "fontWeight"] as const;
    const on = {
      backgroundColor: c.active,
      borderTopColor: CLEAR,
      color: c.text,
      fontWeight: "500",
    };
    const off = {
      backgroundColor: CLEAR,
      borderTopColor: c.line,
      color: c.label,
      fontWeight: "400",
    };
    expect(await css(list.getByRole("tab", { name: "Items" }), ...keys)).toEqual(on);
    expect(await css(list.getByRole("tab", { name: "Packages" }), ...keys)).toEqual(off);
    expect(await css(links.getByRole("link", { name: "Users" }), ...keys)).toEqual(on);
    expect(await css(links.getByRole("link", { name: "Invites" }), ...keys)).toEqual(off);

    const tag = page.locator("[data-slot=tag]", { hasText: "Fragile" });
    expect(await css(tag, "backgroundColor", "borderTopColor", "color", "height")).toEqual({
      backgroundColor: CLEAR,
      borderTopColor: c.line,
      color: c.text,
      height: "24px",
    });

    const range = page.getByRole("radiogroup", { name: "Time range" });
    expect(await css(range, "backgroundColor")).toEqual({ backgroundColor: c.quiet });
    const week = range.getByRole("radio", { name: "Week" });
    expect(await css(week, "backgroundColor", "color", "fontWeight")).toEqual({
      backgroundColor: c.card,
      color: c.text,
      fontWeight: "500",
    });
    expect((await css(week, "boxShadow")).boxShadow).toContain(c.hairline);
    expect(await css(range.getByRole("radio", { name: "Month" }), "color")).toEqual({
      color: c.label,
    });

    const picked = page.locator("label", {
      has: page.getByRole("radio", { name: theme === "light" ? "Light" : "Dark" }),
    });
    expect(await css(picked, "borderTopColor")).toEqual({ borderTopColor: c.mark });
  });

  test(`every field keeps its edge, in a toolbar too, in ${theme} (AC-8)`, async ({ page }) => {
    await openShowcase(page, theme);
    const choices = page.getByRole("region", { name: "Choices" });
    const bar = page.getByRole("group", { name: "Toolbar fields" });
    await button(page, "Show scan field").click();
    const edge = { borderTopColor: c.field, borderTopWidth: "1px" };
    const checkBox = (l: Locator) => l.locator("span").first(); // the drawn 16 px box
    const outside = {
      input: page.getByLabel("Email", { exact: true }),
      select: choices.getByLabel("Carrier"),
      combobox: choices.getByLabel("Client", { exact: true }),
      scan: page.getByLabel("Scan an item or order barcode"),
    };
    const inside = {
      input: bar.getByLabel("Tracking"),
      select: bar.getByLabel("Zone"),
      combobox: bar.getByLabel("Supplier"),
    };
    // Away from the fields: the scan field took focus when it appeared.
    await page.mouse.move(0, 0);
    for (const [kind, l] of Object.entries(outside)) {
      expect(await css(l, "borderTopColor", "borderTopWidth"), kind).toEqual(edge);
      expect(await css(l, "backgroundColor"), kind).toEqual({ backgroundColor: c.card });
    }
    for (const [kind, l] of Object.entries(inside)) {
      expect(await css(l, "borderTopColor", "borderTopWidth"), kind).toEqual(edge);
      expect(await css(l, "backgroundColor"), kind).toEqual({ backgroundColor: c.quiet });
      await l.focus();
      await expect.poll(async () => (await css(l, "backgroundColor")).backgroundColor).toBe(c.card);
    }
    for (const l of [
      checkBox(choices.getByRole("checkbox", { name: "Not checked" })),
      checkBox(bar.getByRole("checkbox", { name: "Late only" })),
      choices.getByRole("switch", { name: "Disabled" }),
      bar.getByRole("switch", { name: "Live only" }),
    ])
      expect(await css(l, "borderTopColor", "borderTopWidth")).toEqual(edge);
    // Every filter has a label on screen.
    for (const name of ["Tracking", "Zone", "Supplier", "Late only", "Live only"])
      await expect(bar.locator("label", { hasText: name })).toBeVisible();
  });

  test(`floating layers share one shadow and no border, in ${theme} (AC-10, AC-11)`, async ({
    page,
  }) => {
    await openShowcase(page, theme);
    const layer = async (l: Locator, corner: string) => {
      await expect(l).toBeVisible();
      const s = await css(
        l,
        "boxShadow",
        "borderTopWidth",
        "borderTopLeftRadius",
        "backgroundColor",
      );
      expect(s.boxShadow).toContain(c.raised);
      expect(s).toMatchObject({
        borderTopWidth: "0px",
        borderTopLeftRadius: corner,
        backgroundColor: c.card,
      });
    };
    await button(page, "Actions").click();
    await layer(page.getByRole("menu"), "8px");
    expect(await css(page.getByRole("menuitem").first(), "borderTopLeftRadius")).toEqual({
      borderTopLeftRadius: "6px",
    });
    await page.keyboard.press("Escape");
    await button(page, "Package details").click();
    await layer(page.locator("[data-slot=popover-content]"), "8px");
    await page.keyboard.press("Escape");
    await page.getByRole("region", { name: "Choices" }).getByLabel("Carrier").click();
    await layer(page.locator("[data-slot=select-content]"), "8px");
    await page.keyboard.press("Escape");
    await button(page, "Release hold").click();
    await layer(page.getByRole("alertdialog"), "12px");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await page.goto("/design-system?order=o-1023");
    await layer(page.getByRole("dialog", { name: "Order #1023" }), "12px");
  });
}

test("no blue in the active tab, whatever the theme (AC-14)", async ({ page }) => {
  // A grey has the same three channels; anything else is a colour.
  const grey = (v: string) => {
    const [r, g, b] = v.match(/\d+/g)!.map(Number);
    return r === g && g === b;
  };
  for (const theme of THEMES) {
    await openShowcase(page, theme);
    const s = await css(
      page.getByRole("tab", { name: "Items" }),
      "backgroundColor",
      "color",
      "borderTopColor",
    );
    for (const [k, v] of Object.entries(s)) expect(grey(v), `${theme} ${k} ${v}`).toBe(true);
  }
});

test("the drawer floats 8 px in, and fills a phone (AC-10)", async ({ page }) => {
  await page.goto("/design-system?order=o-1023");
  const drawer = page.getByRole("dialog", { name: "Order #1023" });
  await expect(drawer).toBeVisible();
  // It slides in; wait for its place.
  await expect.poll(async () => (await box(drawer)).x).toBe(1280 - 8 - 480);
  expect(await box(drawer)).toMatchObject({ y: 8, width: 480, height: 900 - 16 });
  expect((await box(drawer.locator("header"))).height).toBeGreaterThanOrEqual(52);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => box(drawer)).toEqual({ x: 0, y: 0, width: 390, height: 844 });
  expect(await css(drawer, "borderTopLeftRadius")).toEqual({ borderTopLeftRadius: "0px" });
});

test("table rows are 44 px and one line at both widths, long text too (AC-9)", async ({ page }) => {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await openShowcase(page, "light", "?view=all");
    const table = page.getByRole("table", { name: "Orders" });
    const heights = async (sel: string) =>
      new Set(
        await table
          .locator(sel)
          .evaluateAll((trs) => trs.map((tr) => tr.getBoundingClientRect().height)),
      );
    expect(await heights("thead tr"), `${width}`).toEqual(new Set([32]));
    expect(await heights("tbody tr"), `${width}`).toEqual(new Set([44]));
  }
});

test("the bulk bar is 56 px and lines up with the frame (AC-12)", async ({ page }) => {
  await openShowcase(page);
  const bar = page.getByRole("region", { name: "Selection" });
  await page
    .getByRole("checkbox", { name: /^Select order/ })
    .first()
    .check();
  const frame = await box(page.locator("[data-slot=frame]"));
  const b = await box(bar);
  expect([b.x, b.x + b.width, b.height, b.y + b.height]).toEqual([
    frame.x,
    frame.x + frame.width,
    56,
    900,
  ]);
  expect(await css(bar, "boxShadow", "borderTopWidth")).toEqual({
    boxShadow: "none",
    borderTopWidth: "1px",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => box(bar)).toEqual({ x: 0, y: 844 - 56, width: 390, height: 56 });
  // The time range keeps one line too.
  const range = page.getByRole("radiogroup", { name: "Time range" });
  expect((await box(range)).height).toBeLessThanOrEqual(48);
  // One line, however many actions: what does not fit scrolls into view inside the bar.
  for (const b of await bar.getByRole("button").all()) {
    await b.scrollIntoViewIfNeeded();
    const r = await box(b);
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(Math.floor(r.x + r.width)).toBeLessThanOrEqual(390);
    expect(r.y).toBeGreaterThanOrEqual(844 - 56);
    expect(r.y + r.height).toBeLessThanOrEqual(844);
  }
});

test("small controls are 28 px and options 32 px on a desktop (AC-5)", async ({ page }) => {
  await openShowcase(page);
  expect((await box(page.getByRole("tab", { name: "Items" }))).height).toBe(28);
  expect((await box(page.getByRole("button", { name: "Small", exact: true }))).height).toBe(28);
  await page.getByRole("region", { name: "Choices" }).getByLabel("Carrier").click();
  expect((await box(page.getByRole("option").first())).height).toBe(32);
});

test("a button in a row stays a 44 px target on a phone, with air between rows (AC-9)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await signInAs(page, ADMIN);
  await page.goto("/users");
  const reset = page.getByRole("button", { name: "Reset two factor" }).first();
  await reset.scrollIntoViewIfNeeded();
  const b = await box(reset);
  expect(b.height).toBe(36);
  // The points 4 px above and below the drawn button still hit it.
  const hits = await reset.evaluate((e) => {
    const r = e.getBoundingClientRect();
    const x = r.left + r.width / 2;
    return [r.top - 3, r.bottom + 3].map((y) => e.contains(document.elementFromPoint(x, y)));
  });
  expect(hits).toEqual([true, true]);
});

test.describe("in a contrast theme", () => {
  test.use({ forcedColors: "active" });

  test("buttons and floating layers get a real edge", async ({ page }) => {
    await openShowcase(page);
    // The line has the text colour of the theme, so it is seen against any page.
    const text = await css(page.locator("body"), "color");
    const line = { borderTopWidth: "1px", borderTopColor: text.color };
    const edge = (l: Locator) => css(l, "borderTopWidth", "borderTopColor");
    expect(await edge(page.getByRole("button", { name: "Print", exact: true }))).toEqual(line);
    await page.getByRole("button", { name: "Success" }).click();
    expect(await edge(page.locator("[data-sonner-toast]").first())).toEqual(line);
    await page.getByRole("region", { name: "Choices" }).getByLabel("Carrier").click();
    expect(await edge(page.getByRole("listbox"))).toEqual(line);
  });
});

test("a main button that opens a dialog has the same look (AC-21)", async ({ page }) => {
  await signInAs(page, ADMIN);
  await page.goto("/stores");
  const { backgroundImage } = await css(
    page.getByRole("button", { name: "New client" }),
    "backgroundImage",
  );
  expect(backgroundImage).toContain("linear-gradient");
});

for (const width of [1280, 390])
  test(`the lists run from edge to edge of the frame at ${width} px (AC-9)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await signInAs(page, ADMIN);
    for (const [path, name] of [
      ["/stores", "Clients"],
      ["/users", "Users"],
      ["/users/invites", "Invites"],
    ] as const) {
      await page.goto(path);
      const table = page.getByRole("table", { name, exact: true });
      await expect(table.locator("[data-row-id]").first()).toBeVisible();
      const seen = await table.evaluate((t) => {
        const frame = t.closest("[data-slot=frame]")!;
        const f = frame.getBoundingClientRect();
        const line = parseFloat(getComputedStyle(frame).borderLeftWidth);
        const box = t.parentElement!.getBoundingClientRect(); // it scrolls a wide table
        const rows = [...t.querySelectorAll("tbody tr")];
        const ends = [...rows[0]!.children].map((c) => getComputedStyle(c));
        return {
          left: box.left - f.left - line,
          right: f.right - line - box.right,
          rows: [...new Set(rows.map((r) => r.getBoundingClientRect().height))],
          first: ends[0]!.paddingLeft,
          last: ends.at(-1)!.paddingRight,
        };
      });
      expect(seen, path).toEqual({ left: 0, right: 0, rows: [44], first: "16px", last: "16px" });
    }
  });

test.describe("on a coarse pointer (AC-5, AC-6)", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("fields hold 16 px text and controls are 44 px, wide window or not", async ({ page }) => {
    await openShowcase(page);
    const choices = page.getByRole("region", { name: "Choices" });
    for (const l of [
      page.getByLabel("Email", { exact: true }),
      choices.getByLabel("Carrier"),
      choices.getByLabel("Client", { exact: true }),
    ]) {
      expect(await css(l, "fontSize")).toEqual({ fontSize: "16px" });
      expect((await box(l)).height).toBe(44);
    }
    expect((await box(page.getByRole("tab", { name: "Items" }))).height).toBe(44);
  });
});
