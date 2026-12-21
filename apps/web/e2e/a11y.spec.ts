import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { OPERATOR, OPERATOR_FINAL_PASSWORD } from "./users";

// Spec 0008 AC-12: an axe scan (WCAG 2.2 A and AA rules) of the showcase, Overview and
// sign in pages finds no serious or critical issue, in light and dark, at 1280 and
// 390 px wide. Slice 3 adds the shell and reruns this on Overview.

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

async function signIn(page: Page) {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OPERATOR);
  await page.getByLabel("Password").fill(OPERATOR_FINAL_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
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
        expect(await serious(page)).toEqual([]);

        await page.goto("/design-system");
        await expect(
          page.getByRole("table", { name: "Orders" }).getByRole("row").nth(1),
        ).toBeVisible();
        await expect(page.getByTestId("contrast-ratio").first()).not.toHaveText("…");
        expect(await serious(page)).toEqual([]);
      });
    });
  }
}
