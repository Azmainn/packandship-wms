import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./session";

// Spec 0008 AC-12: an axe scan (WCAG 2.2 A and AA rules) of the showcase, Overview and
// sign in pages finds no serious or critical issue, in light and dark, at 1280 and
// 390 px wide. Slice 3 adds the shell and reruns this on Overview; spec 0009 reruns it
// with the "Your clients" sheet and the client drawer.

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];

async function serious(page: Page) {
  const result = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  return result.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => ({
      id: v.id,
      impact: v.impact,
      nodes: v.nodes.slice(0, 5).map((n) => n.target.join(" ")),
    }));
}

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 390]) {
    test.describe(`${theme} at ${width} px`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        // next-themes reads its choice from local storage before the first paint.
        await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
      });

      test("sign in has no serious or critical axe issue", async ({ page }) => {
        await page.goto("/sign-in");
        await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(
          theme === "dark",
        );
        expect(await serious(page)).toEqual([]);
      });

      test("Overview and the showcase have no serious or critical axe issue", async ({ page }) => {
        await signIn(page);
        // With the "Your clients" sheet loaded (spec 0009 AC-10; the operator holds
        // clients.read), then with a client's drawer open.
        const sheet = page.getByTestId("your-clients");
        await expect(sheet.locator("[data-row-id]").first()).toBeVisible();
        expect(await serious(page)).toEqual([]);
        await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
        await sheet.locator("[data-row-id]").first().click();
        await expect(
          page.getByRole("dialog").getByRole("heading", { name: "Stores" }),
        ).toBeVisible();
        expect(await serious(page)).toEqual([]);

        await page.goto("/design-system");
        await expect(
          page.getByRole("table", { name: "Orders" }).getByRole("row").nth(1),
        ).toBeVisible();
        await expect(page.getByTestId("contrast-ratio").first()).not.toHaveText("…");
        expect(await serious(page)).toEqual([]);

        // With the detail drawer open (review minor 2).
        await page.goto("/design-system?order=o-1023");
        await expect(page.getByRole("dialog", { name: "Order #1023" })).toBeVisible();
        expect(await serious(page)).toEqual([]);
      });
    });
  }
}

// Review minor 2: the overlays, scanned while open (light, 1280 px). Radix menus and
// Selects set aria-hidden on the rest of the page without making it inert, which axe
// reports as aria-hidden-focus; dialogs are let off that rule, menus are not. The
// page behind cannot be reached while the menu is open (focus is trapped in it and an
// outside click closes it), so that one rule is set aside for menus and Selects only.
test.describe("open overlays", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signIn(page);
    await page.goto("/design-system");
    await expect(page.getByRole("table", { name: "Orders" }).getByRole("row").nth(1)).toBeVisible();
  });

  async function seriousExcept(page: Page, rule: string) {
    return (await serious(page)).filter((v) => v.id !== rule);
  }

  test("a menu and a Select", async ({ page }) => {
    await page.getByRole("button", { name: "Actions", exact: true }).first().click();
    await expect(page.getByRole("menu")).toBeVisible();
    expect(await seriousExcept(page, "aria-hidden-focus")).toEqual([]);
    await page.keyboard.press("Escape");

    await page.getByRole("region", { name: "Choices" }).getByLabel("Carrier").click();
    await expect(page.getByRole("listbox")).toBeVisible();
    expect(await seriousExcept(page, "aria-hidden-focus")).toEqual([]);
  });

  test("the combobox, More filters and a confirm dialog", async ({ page }) => {
    await page.getByLabel("Client", { exact: true }).first().click();
    await expect(page.getByRole("listbox")).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "More filters" }).click();
    await expect(page.getByRole("dialog", { name: "More filters" })).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Release hold" }).click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    expect(await serious(page)).toEqual([]);
  });
});
