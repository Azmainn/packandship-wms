import { expect, test, type Page } from "@playwright/test";
import { seriousAxe } from "./axe";
import {
  acceptInvite,
  dropSession,
  invite,
  signInAs,
  signInFresh,
  signOut,
  submitSignIn,
} from "./session";
import { ADMIN, CLIENT_ADMIN, OPERATOR } from "./users";

// Spec 0008 slice 3: the shell. The auth story has made the admin, an operator and a
// client admin; this file adds finance, supervisor and client viewer, then reads the
// sidebar as each of the six roles (AC-15), checks the URL guard (AC-16), the rail,
// the slide over and the skip link (AC-12 to AC-14, AC-22) and the client switcher
// (AC-18, AC-23). Made up users only.
test.describe.configure({ mode: "serial" });

const FINANCE = "finance.e2e@example.com";
const SUPERVISOR = "supervisor.e2e@example.com";
const CLIENT_VIEWER = "client.viewer.e2e@example.com";
const NEW_PASSWORD = "shell role long passphrase 5";

const sidebar = (page: Page) => page.getByRole("navigation", { name: "Main" });

async function sidebarItems(page: Page) {
  return sidebar(page).getByRole("link").allTextContents();
}

const ALL = [
  "Overview",
  "Orders",
  "Dispatch",
  "Inventory",
  "Warehouse",
  "Shipments",
  "Returns",
  "Store management",
  "User management",
  "Billing",
  "Reports",
  "Settings",
];

test("the admin invites finance, supervisor and client viewer", async ({ page }) => {
  await signInAs(page, ADMIN);
  await invite(page, { email: FINANCE, name: "Finance E2E", role: "finance" });
  await invite(page, { email: SUPERVISOR, name: "Supervisor E2E", role: "supervisor" });
  await invite(page, { email: CLIENT_VIEWER, name: "Viewer E2E", role: "client_viewer" });

  await dropSession(page);
  await acceptInvite(page, SUPERVISOR, NEW_PASSWORD);
  await dropSession(page);
  await acceptInvite(page, CLIENT_VIEWER, NEW_PASSWORD);
  await dropSession(page);
  await acceptInvite(page, FINANCE, NEW_PASSWORD, { needsTwoFactor: true });
});

test.describe("each role sees exactly its items, in order (AC-15) and no more by URL (AC-16)", () => {
  test("admin", async ({ page }) => {
    await signInAs(page, ADMIN);
    expect(await sidebarItems(page)).toEqual(ALL);
  });

  test("finance", async ({ page }) => {
    await signInAs(page, FINANCE);
    expect(await sidebarItems(page)).toEqual([
      "Overview",
      "Orders",
      "Inventory",
      "Billing",
      "Reports",
      "Settings",
    ]);
    expect((await page.goto("/dispatch"))?.status()).toBe(404);
  });

  test("supervisor", async ({ page }) => {
    await signInAs(page, SUPERVISOR);
    expect(await sidebarItems(page)).toEqual([
      "Overview",
      "Orders",
      "Dispatch",
      "Inventory",
      "Warehouse",
      "Shipments",
      "Returns",
      "Reports",
      "Settings",
    ]);
    expect((await page.goto("/users"))?.status()).toBe(404);
  });

  test("operator", async ({ page }) => {
    await signInAs(page, OPERATOR);
    expect(await sidebarItems(page)).toEqual([
      "Overview",
      "Orders",
      "Dispatch",
      "Inventory",
      "Warehouse",
      "Shipments",
      "Returns",
      "Settings",
    ]);
    // Not allowed and unknown URLs give the same not found page, inside the shell.
    for (const url of ["/billing", "/stores", "/no-such-page"]) {
      expect((await page.goto(url))?.status(), url).toBe(404);
      await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
      await expect(sidebar(page)).toBeVisible();
    }
  });

  test("client admin", async ({ page }) => {
    await signInAs(page, CLIENT_ADMIN);
    expect(await sidebarItems(page)).toEqual([
      "Overview",
      "Orders",
      "Inventory",
      "Returns",
      "User management",
      "Billing",
      "Reports",
      "Settings",
    ]);
    expect((await page.goto("/stores"))?.status()).toBe(404);
  });

  test("client viewer", async ({ page }) => {
    await signInAs(page, CLIENT_VIEWER);
    expect(await sidebarItems(page)).toEqual([
      "Overview",
      "Orders",
      "Inventory",
      "Billing",
      "Reports",
      "Settings",
    ]);
    expect((await page.goto("/users/invites"))?.status()).toBe(404);
    // One client: its name, with no menu (AC-18).
    const switcher = page.locator("[data-slot=sidebar] [data-slot=client-switcher]");
    await expect(switcher).toContainText(/\S/);
    await expect(switcher).not.toContainText("All clients");
    await expect(
      page.locator("[data-slot=sidebar]").getByRole("button", { name: /^Client/ }),
    ).toHaveCount(0);
  });
});

test.describe("the shell", () => {
  test("placeholders name their phase; old settings URLs land on User management (AC-17)", async ({
    page,
  }) => {
    await signInAs(page, OPERATOR);
    await sidebar(page).getByRole("link", { name: "Warehouse" }).click();
    await expect(page.getByRole("heading", { name: "Warehouse" })).toBeVisible();
    await expect(
      page.getByText("This screen is not built yet. It arrives in Phase 3: Warehouse."),
    ).toBeVisible();
    await expect(sidebar(page).getByRole("link", { name: "Warehouse" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await sidebar(page).getByRole("link", { name: "Settings" }).click();
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Account security" })).toBeVisible();

    await dropSession(page);
    await signInAs(page, ADMIN);
    await page.goto("/settings/users");
    await expect(page).toHaveURL(/\/users$/);
    await page.goto("/settings/invites");
    await expect(page).toHaveURL(/\/users\/invites$/);
  });

  test("the page sits in one frame beside the sidebar, title bar first (spec 0011 AC-3)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInAs(page, OPERATOR);
    await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
    const frame = page.locator("[data-slot=frame]");
    const look = () =>
      frame.evaluate((e) => {
        const s = getComputedStyle(e);
        return {
          line: `${s.borderTopWidth} ${s.borderLeftWidth}`,
          colour: s.borderTopColor,
          corner: s.borderTopLeftRadius,
          shadow: s.boxShadow,
          fill: s.backgroundColor,
        };
      });
    const wide = {
      line: "1px 1px",
      colour: "rgb(228, 228, 228)",
      corner: "12px",
      shadow: "none",
      fill: "rgb(255, 255, 255)",
    };
    expect(await look()).toEqual(wide);
    // Dark has the same shape (AC-15).
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    expect(await look()).toEqual({ ...wide, colour: "rgb(42, 42, 42)", fill: "rgb(25, 25, 25)" });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    /** The gaps from the frame to the sidebar and to the page's other three edges. */
    const gaps = () =>
      frame.evaluate((e) => {
        const f = e.getBoundingClientRect();
        const side = document.querySelector("[data-slot=sidebar]")!.getBoundingClientRect();
        const root = document.documentElement;
        return {
          sidebar: f.left - side.right,
          top: f.top + window.scrollY,
          right: root.clientWidth - f.right,
          bottom: root.scrollHeight - (f.bottom + window.scrollY),
          tall: f.height >= window.innerHeight - 16,
        };
      });
    const flush = { sidebar: 0, top: 8, right: 8, bottom: 8, tall: true };
    // A short page fills the window; a page longer than the window grows the frame.
    await page.goto("/settings");
    expect(await gaps()).toEqual(flush);
    await page.setViewportSize({ width: 1280, height: 300 });
    expect(await gaps()).toEqual(flush);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(page.locator("[data-slot=sidebar]")).toHaveAttribute("data-rail", "true");
    expect(await gaps()).toEqual(flush);
    await page.getByRole("button", { name: "Expand sidebar" }).click();

    // The title bar is the first thing inside: 52 px, a line under it, a 14/20 title.
    const bar = frame.locator("[data-slot=title-bar]");
    const at = await bar.evaluate((e) => {
      const b = e.getBoundingClientRect();
      const f = e.closest("[data-slot=frame]")!.getBoundingClientRect();
      return { fromTop: b.top - f.top, h: b.height, line: getComputedStyle(e).borderBottomWidth };
    });
    expect(at).toEqual({ fromTop: 1, h: 52, line: "1px" });
    const title = await bar.getByRole("heading", { level: 1 }).evaluate((e) => {
      const s = getComputedStyle(e);
      return `${s.fontSize} ${s.lineHeight} ${s.fontWeight}`;
    });
    expect(title).toBe("14px 20px 600");

    // Below 768 px the frame fills the screen, with no edge, corner or gap.
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await look()).toMatchObject({ line: "0px 0px", corner: "0px", shadow: "none" });
    const box = (await frame.boundingBox())!;
    expect([box.x, box.y, box.width]).toEqual([0, 0, 390]);
    expect(box.height).toBeGreaterThanOrEqual(844);
  });

  test("the active nav row is grey, never blue, in both themes (spec 0011 AC-4, AC-14)", async ({
    page,
  }) => {
    const rgb = (fill: string, text: string, quiet: string, icon: string, hover: string) => ({
      hover,
      on: { fill, text, weight: "500", icon: text, h: 32, corner: "6px" },
      off: { fill: "rgba(0, 0, 0, 0)", text: quiet, weight: "400", icon, h: 32, corner: "6px" },
    });
    const looks = {
      light: rgb(
        "rgb(237, 237, 237)",
        "rgb(17, 17, 17)",
        "rgb(107, 107, 107)",
        "rgb(138, 138, 138)",
        "rgb(240, 240, 240)",
      ),
      dark: rgb(
        "rgb(35, 35, 35)",
        "rgb(242, 242, 242)",
        "rgb(138, 138, 138)",
        "rgb(133, 133, 133)",
        "rgb(26, 26, 26)",
      ),
    };
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInAs(page, OPERATOR);
    const row = (name: string) =>
      sidebar(page)
        .getByRole("link", { name })
        .evaluate((e) => {
          const s = getComputedStyle(e);
          return {
            fill: s.backgroundColor,
            text: s.color,
            weight: s.fontWeight,
            icon: getComputedStyle(e.querySelector("svg")!).color,
            h: e.getBoundingClientRect().height,
            corner: s.borderTopLeftRadius,
          };
        });
    for (const [theme, look] of Object.entries(looks)) {
      await page.evaluate((t) => window.localStorage.setItem("theme", t), theme);
      await page.reload();
      await page.mouse.move(700, 700); // off the sidebar, so no row is hovered
      await expect.poll(() => row("Overview")).toEqual(look.on);
      expect(await row("Orders")).toEqual(look.off);
      // Pointed at, a row takes the ground's hover fill and the full text colour.
      await sidebar(page).getByRole("link", { name: "Orders" }).hover();
      await expect
        .poll(() => row("Orders"))
        .toEqual({ ...look.off, fill: look.hover, text: look.on.text, icon: look.on.text });
      // A link in the page is text coloured too.
      await page.goto("/settings");
      const link = page.getByRole("link", { name: "Account security" });
      expect(await link.evaluate((e) => getComputedStyle(e).color)).toBe(look.on.text);
      await page.goto("/");
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
    await page.getByRole("button", { name: "Open menu" }).click();
    const inMenu = page.getByRole("dialog", { name: "Menu" }).getByRole("link", { name: "Orders" });
    expect((await inMenu.boundingBox())!.height).toBe(44);
  });

  test("outside the shell a page is one framed card (spec 0011 AC-13)", async ({ page }) => {
    const card = () =>
      page.locator("[data-slot=sheet]").evaluate((e) => {
        const s = getComputedStyle(e);
        const r = e.getBoundingClientRect();
        const centred = Math.abs(r.left + r.right - document.documentElement.clientWidth) <= 1;
        return `${r.width} ${s.borderTopWidth} ${s.borderTopLeftRadius} ${s.boxShadow} ${centred}`;
      });
    await page.setViewportSize({ width: 1280, height: 800 });
    for (const url of [
      "/sign-in",
      "/sign-in/code",
      "/forgot-password",
      "/reset-password",
      "/invite",
    ]) {
      await page.goto(url);
      expect(await card(), url).toBe("420 1px 12px none true");
    }
    await signInAs(page, OPERATOR);
    await page.goto("/account/security");
    expect(await card()).toBe("880 1px 12px none true");
  });

  test("text is 13 px at both widths (spec 0011 AC-6)", async ({ page }) => {
    await signInAs(page, OPERATOR);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 800 });
      const size = await page.evaluate(() => {
        const s = getComputedStyle(document.body);
        return `${s.fontSize} ${s.lineHeight}`;
      });
      expect(size, `${width}`).toBe("13px 20px");
    }
  });

  test("the skip link comes first and moves focus to the content (AC-12)", async ({ page }) => {
    await signInAs(page, OPERATOR);
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#content$/);
    await expect(page.locator("main#content")).toBeFocused();
  });

  test("collapses to a rail that names its items and survives a reload (AC-14)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInAs(page, OPERATOR);
    const aside = page.locator("[data-slot=sidebar]");
    await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(aside).toHaveAttribute("data-rail", "true");
    expect(Math.round((await aside.boundingBox())!.width)).toBe(56);
    // Each icon keeps its name for screen readers and shows it in a tooltip.
    const orders = sidebar(page).getByRole("link", { name: "Orders" });
    await orders.hover();
    await expect(page.getByRole("tooltip", { name: "Orders" })).toBeVisible();

    // The switcher in the rail: the tile names the client and opens the client menu
    // beside the rail (an operator sees every client of the org).
    const tile = aside.locator("[data-slot=client-switcher]");
    await page.mouse.move(600, 600, { steps: 5 }); // off the Orders tooltip first
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await tile.hover();
    await expect(page.getByRole("tooltip", { name: "All clients" })).toBeVisible();
    await tile.click();
    await expect(page.getByRole("menuitem", { name: "All clients" })).toBeVisible();
    await page.keyboard.press("Escape");
    // No serious or critical axe issue in the rail (AC-12).
    expect(await seriousAxe(page)).toEqual([]);

    const stored = (await page.context().cookies()).find((c) => c.name === "pns_sidebar");
    expect(stored?.value).toBe("rail");
    await page.reload();
    await expect(aside).toHaveAttribute("data-rail", "true");
    await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
    await page.getByRole("button", { name: "Expand sidebar" }).click();
    expect(Math.round((await aside.boundingBox())!.width)).toBe(240);
  });

  test("below 768 px the menu button opens the slide over, and nothing scrolls sideways (AC-14, AC-22)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signInAs(page, OPERATOR);
    await expect(page.locator("[data-slot=sidebar]")).toBeHidden();
    await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
    await page.getByRole("button", { name: "Open menu" }).click();
    const menu = page.getByRole("dialog", { name: "Menu" });
    await expect(menu).toBeVisible();
    await menu.getByRole("link", { name: "Inventory" }).click();
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Inventory" })).toBeVisible();
    // Opened, then the window grows past 768 px (a tablet turned on its side): the
    // slide over closes, so the page is not left inert behind an unseen dialog.
    await page.getByRole("button", { name: "Open menu" }).click();
    await expect(menu).toBeVisible();
    await page.setViewportSize({ width: 1133, height: 744 });
    await expect(menu).toHaveCount(0);
    await expect(sidebar(page).getByRole("link", { name: "Orders" })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    for (const url of ["/", "/inventory", "/settings"]) {
      await page.goto(url);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(wide, url).toBeLessThanOrEqual(390);
    }
  });

  test("the client switcher: pick, keep across pages, clear at sign out (AC-18)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInFresh(page, ADMIN);
    const aside = page.locator("[data-slot=sidebar]");
    const switcher = aside.locator("[data-slot=client-switcher]");
    await expect(switcher).toContainText("All clients");
    await switcher.click();
    const first = page.getByRole("menuitem").nth(1); // after "All clients"
    const name = ((await first.textContent()) ?? "").trim();
    await first.click();
    await expect(switcher).toContainText(name);
    await sidebar(page).getByRole("link", { name: "Orders" }).click();
    await expect(page.getByRole("heading", { name: "Orders" })).toBeVisible();
    await expect(switcher).toContainText(name);
    await page.reload();
    await expect(switcher).toContainText(name);

    // A stored id that is not in the list (another org's client) is ignored.
    const url = new URL(page.url());
    await page.context().addCookies([
      {
        name: "pns_client",
        value: "00000000-0000-4000-8000-000000000000",
        domain: url.hostname,
        path: "/",
      },
    ]);
    await page.reload();
    await expect(switcher).toContainText("All clients");

    await signOut(page);
    const cookies = await page.context().cookies();
    expect(cookies.find((c) => c.name === "pns_client")).toBeUndefined();
  });

  test("when the context call fails the shell still renders with Retry (AC-23)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    let fail = true;
    await page.route("**/api/v1/me/context", (route) =>
      fail ? route.fulfill({ status: 500, body: "{}" }) : route.continue(),
    );
    await signInAs(page, OPERATOR);
    const aside = page.locator("[data-slot=sidebar]");
    await expect(aside.getByText("Clients unavailable")).toBeVisible();
    await expect(sidebar(page).getByRole("link", { name: "Orders" })).toBeVisible();
    fail = false;
    await aside.getByRole("button", { name: "Retry" }).click();
    await expect(aside.getByText("Clients unavailable")).toHaveCount(0);
  });

  test("tables on real pages scroll inside their box, not the page (AC-22)", async ({ page }) => {
    await signInAs(page, ADMIN);
    for (const width of [390, 768]) {
      await page.setViewportSize({ width, height: 844 });
      for (const url of ["/users", "/users/invites", "/stores"]) {
        await page.goto(url);
        await expect(page.getByRole("table").first().getByRole("row").nth(1)).toBeVisible();
        const wide = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(wide, `${url} at ${width}`).toBeLessThanOrEqual(width);
      }
    }
  });

  test("resetting someone's two factor is confirmed in a dialog first (AC-10)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInAs(page, ADMIN);
    await page.goto("/users");
    const row = page.getByRole("row").filter({ hasText: FINANCE });
    await row.getByRole("button", { name: "Reset two factor" }).click();
    const dialog = page.getByRole("alertdialog", { name: "Reset two factor?" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toContainText("On"); // nothing changed
  });

  test("the next person on the same tab never sees the last one's data (rules 8 and 9)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    // Records any moment the page shows the other client or a staff member's email.
    await page.addInitScript(() => {
      const w = window as unknown as { leaked?: string[] };
      w.leaked = [];
      const watch = () => {
        const text = document.body?.innerText ?? "";
        for (const needle of ["Bolt Goods", "operator.e2e@example.com", "All clients"])
          if (text.includes(needle) && location.pathname !== "/sign-in") w.leaked!.push(needle);
      };
      new MutationObserver(watch).observe(document, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    });
    await signInFresh(page, ADMIN);
    // The admin loads both clients and the whole team into the browser.
    const aside = page.locator("[data-slot=sidebar]");
    await aside.locator("[data-slot=client-switcher]").click();
    await expect(page.getByRole("menuitem", { name: "Bolt Goods" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.goto("/users");
    await expect(page.getByRole("row").filter({ hasText: OPERATOR })).toBeVisible();
    await signOut(page);
    await page.evaluate(() => ((window as unknown as { leaked: string[] }).leaked = []));

    // Same tab: the client admin of Acme Tees signs in and opens their team.
    await submitSignIn(page, CLIENT_ADMIN);
    await expect(aside.locator("[data-slot=client-switcher]")).toContainText("Acme Tees");
    await sidebar(page).getByRole("link", { name: "User management" }).click();
    await expect(page.getByRole("row").filter({ hasText: CLIENT_ADMIN })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { leaked: string[] }).leaked)).toEqual(
      [],
    );
  });

  test("the invite form waits for its client choices and offers Retry when they fail", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    let fail = true;
    await page.route("**/api/v1/invites/options", (route) =>
      fail ? route.fulfill({ status: 500, body: "{}" }) : route.continue(),
    );
    await signInAs(page, ADMIN);
    await page.goto("/users/invites");
    // The default role is Client viewer, which needs a client.
    await expect(page.getByText("The clients could not be loaded.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send invite" })).toBeDisabled();
    fail = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByRole("group", { name: "Clients" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send invite" })).toBeEnabled();
  });

  test("a table keeps its cells when the page around it changes", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInAs(page, ADMIN);
    await page.goto("/users/invites");
    const cell = page.getByRole("table", { name: "Invites" }).getByText(FINANCE);
    await expect(cell).toBeVisible();
    await cell.evaluate((el) => el.setAttribute("data-same", ""));
    const box = page.getByRole("group", { name: "Clients" }).getByRole("checkbox").first();
    await box.click();
    await expect(box).toBeChecked();
    await expect(cell).toHaveAttribute("data-same", "");
  });

  test("Resend works once while it runs; a failed refresh keeps the loaded rows", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInAs(page, ADMIN);
    let calls = 0;
    let finish = () => {};
    const held = new Promise<void>((r) => (finish = r));
    let listDown = false;
    await page.route("**/api/v1/invites?*", (route) =>
      route.fulfill({
        ...(listDown ? { status: 503 } : {}),
        json: {
          items: [
            {
              id: "00000000-0000-4000-8000-000000000001",
              email: "new@example.com",
              name: "New Person",
              role: "finance",
              kind: "invite",
              clientIds: [],
              status: "sent",
              expiresAt: "2030-01-01T00:00:00.000Z",
              sentAt: "2026-01-01T00:00:00.000Z",
            },
          ],
          nextCursor: null,
        },
      }),
    );
    await page.route("**/api/v1/invites/*/resend", async (route) => {
      calls++;
      await held;
      await route.fulfill({ json: {} });
    });
    await page.goto("/users/invites");
    await page.getByRole("button", { name: "Resend" }).dblclick();
    await expect(page.getByRole("button", { name: "Resend" })).toHaveAttribute("aria-busy", "true");
    listDown = true;
    finish();
    await expect(page.getByText("A new link was sent.")).toBeVisible();
    expect(calls).toBe(1);

    // The list was read again and that failed: the rows stay, with a note and Retry.
    const stale = page.getByText("This list could not be refreshed, so it may be out of date.");
    await expect(stale).toBeVisible();
    const row = page.getByRole("row").filter({ hasText: "new@example.com" });
    await expect(row).toBeVisible();
    listDown = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(stale).toHaveCount(0);
    await expect(row).toBeVisible();
  });

  test("a session that ends during a write keeps what was typed; the next page is sign in", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInAs(page, ADMIN);
    await page.goto("/users/invites");
    await expect(page.getByRole("group", { name: "Clients" })).toBeVisible();
    await page.context().clearCookies();
    await page.getByLabel("Email").fill("someone@example.com");
    await page.getByLabel("Name").fill("Someone");
    await page.getByRole("group", { name: "Clients" }).getByRole("checkbox").first().click();
    await page.getByRole("button", { name: "Send invite" }).click();
    await expect(page.getByText("Your session has ended, so nothing was saved.")).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveValue("someone@example.com");
    await page.goto("/users");
    await expect(page).toHaveURL(/\/sign-in$/);
  });
});
