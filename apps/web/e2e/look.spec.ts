import { expect, test, type Page } from "@playwright/test";
import { signInAs } from "./session";
import { ADMIN } from "./users";

// Spec 0011 AC-20: a picture of every Phase 0 screen in both themes at two widths, and of
// the main button. They go to E2E_SCREENSHOT_DIR when it is set, else to the test's output
// folder. Each page also proves that it does not scroll sideways (AC-3, AC-22 of spec 0008).

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const by = (name: string, email: string) => ({ name, email });
/** One blocked invite that two clients tried to send (made up). */
const BLOCKED = {
  items: [
    {
      id: id(1),
      email: "sam@example.com",
      name: "Sam Lee",
      role: "client_viewer",
      status: "sent",
      clients: [{ id: id(2), name: "Bolt Goods" }],
      attempts: [
        {
          clientId: id(3),
          clientName: "Acme Tees",
          count: 2,
          lastAt: "2026-12-22T15:04:00.000Z",
          lastRole: "client_admin",
          lastBy: by("Ana Diaz", "ana@example.com"),
        },
        {
          clientId: id(4),
          clientName: "Copperleaf",
          count: 1,
          lastAt: "2026-12-21T10:30:00.000Z",
          lastRole: "client_viewer",
          lastBy: by("Kit Moss", "kit@example.com"),
        },
      ],
    },
  ],
  truncated: false,
};

const blockedInvites = (page: Page) =>
  page.route("**/api/v1/invites/blocking", (r) => r.fulfill({ json: BLOCKED }));

test("each client that tried a blocked invite has its own row", async ({ page }) => {
  await signInAs(page, ADMIN);
  await blockedInvites(page);
  await page.goto("/users/invites");
  const rows = page.getByRole("table", { name: "Blocked invites" }).locator("[data-row-id]");
  await expect(rows).toHaveCount(2);
  for (const [i, words] of [
    ["Acme Tees, 2 times", "Ana Diaz (ana@example.com), as Client admin"],
    ["Copperleaf, once", "Kit Moss (kit@example.com), as Client viewer"],
  ].entries()) {
    await expect(rows.nth(i)).toContainText("Sam Lee");
    await expect(rows.nth(i)).toContainText("Bolt Goods");
    for (const w of words) await expect(rows.nth(i)).toContainText(w);
  }
});

for (const theme of ["light", "dark"] as const) {
  const start = (page: Page) =>
    page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);

  for (const width of [1280, 390])
    test(`pictures at ${width} px, ${theme}`, async ({ page }, testInfo) => {
      const dir = process.env.E2E_SCREENSHOT_DIR ?? testInfo.outputPath();
      const save = async (name: string) => {
        const wide = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(wide, `${name} does not scroll sideways`).toBeLessThanOrEqual(width);
        await page.mouse.move(0, 0);
        await page.screenshot({
          path: `${dir}/${name}-${width}-${theme}.png`,
          fullPage: true,
          animations: "disabled",
        });
      };
      await page.setViewportSize({ width, height: width > 400 ? 800 : 844 });
      await start(page);
      await page.goto("/sign-in");
      await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
      await save("sign-in");

      await signInAs(page, ADMIN);
      await blockedInvites(page);
      const row = page.locator("[data-row-id]").first();
      for (const [name, path, ready] of [
        ["overview", "/", page.getByText("database: up")],
        ["stores", "/stores", row],
        ["users", "/users", row],
        ["invites", "/users/invites", page.getByRole("table", { name: "Blocked invites" })],
        ["settings", "/settings", page.getByRole("heading", { name: "Settings" })],
        ["not-built", "/shipments", page.getByText("This screen is not built yet")],
        ["not-found", "/nope", page.getByText("This page does not exist")],
        ["design-system", "/design-system", row],
      ] as const) {
        await page.goto(path);
        await expect(ready).toBeVisible();
        await save(name);
      }
      await page.goto("/stores");
      await row.getByRole("link").click();
      await expect(page.getByRole("dialog").getByText("Created")).toBeVisible();
      await save("stores-drawer");
    });

  test(`pictures of the main button, ${theme}`, async ({ browser }, testInfo) => {
    const dir = process.env.E2E_SCREENSHOT_DIR ?? testInfo.outputPath();
    const page = await (await browser.newContext({ deviceScaleFactor: 4 })).newPage();
    await start(page);
    await signInAs(page, ADMIN);
    await page.goto("/design-system");
    const main = page.getByRole("button", { name: "Buy label", exact: true }).first();
    await main.scrollIntoViewIfNeeded();
    const b = (await main.boundingBox())!;
    const clip = { x: b.x - 14, y: b.y - 14, width: b.width + 28, height: b.height + 28 };
    const save = (state: string) =>
      page.screenshot({
        path: `${dir}/button-${state}-${theme}.png`,
        clip,
        animations: "disabled", // the finished look, not a frame of the 90 ms press
      });
    await page.mouse.move(0, 0);
    await save("rest");
    await main.hover();
    await save("hover");
    await page.mouse.down();
    await save("pressed");
    await page.mouse.up();
    await page.context().close();
  });
}
