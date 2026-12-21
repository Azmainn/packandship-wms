import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { OPERATOR, OPERATOR_FINAL_PASSWORD } from "./users";

// Spec 0008 slice 1: the showcase page (AC-20), no third party requests (AC-2), and the
// theme choice (AC-4). Signs in as the operator the auth story created.

async function signIn(page: Page) {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OPERATOR);
  await page.getByLabel("Password").fill(OPERATOR_FINAL_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
}

const isDark = (page: Page) =>
  page.evaluate(() => document.documentElement.classList.contains("dark"));

test("a signed out visit to the showcase goes to sign in", async ({ page }) => {
  await page.goto("/design-system");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page).toHaveTitle("Pack&Ship");
});

test("the showcase loads with no request to another origin, and Inter from our own", async ({
  page,
  baseURL,
}) => {
  await signIn(page);
  const origin = new URL(baseURL ?? "").origin;
  const foreign: string[] = [];
  const fonts: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.protocol.startsWith("http") && url.origin !== origin) foreign.push(req.url());
    if (req.resourceType() === "font") fonts.push(req.url());
  });
  // Not "networkidle": the app layout keeps the session fresh in the background.
  await page.goto("/design-system", { waitUntil: "load" });
  await expect(page.getByRole("heading", { name: "Design system" })).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect(page.getByRole("heading", { name: "Measured contrast" })).toBeVisible();
  expect(foreign).toEqual([]);
  expect(fonts.length).toBeGreaterThan(0);
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toMatch(/Inter/i);
  // Every measured pair passes in the light theme.
  await expect(page.getByText("(fails)")).toHaveCount(0);
});

test.describe("theme", () => {
  // A device that prefers dark still starts Light when nothing is stored (AC-4).
  test.use({ colorScheme: "dark" });

  test("starts Light, remembers Dark with no flash, and follows the device on request", async ({
    page,
  }, testInfo) => {
    await signIn(page);
    await page.goto("/design-system");
    expect(await isDark(page)).toBe(false);
    await expect(page.getByRole("radio", { name: "Light" })).toBeChecked();
    const shots = process.env.E2E_SCREENSHOT_DIR ?? testInfo.outputPath();
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, "design-system-light.png"), fullPage: true });

    await page.getByText("Dark", { exact: true }).click();
    expect(await isDark(page)).toBe(true);

    // On reload the class is on <html> before the page is parsed: no light first paint.
    await page.addInitScript(() => {
      document.addEventListener("DOMContentLoaded", () => {
        (window as unknown as { firstPaintDark: boolean }).firstPaintDark =
          document.documentElement.classList.contains("dark");
      });
    });
    await page.reload();
    expect(
      await page.evaluate(() => (window as unknown as { firstPaintDark: boolean }).firstPaintDark),
    ).toBe(true);
    await expect(page.getByRole("radio", { name: "Dark" })).toBeChecked();
    await expect(page.getByText("(fails)")).toHaveCount(0);
    await page.screenshot({ path: join(shots, "design-system-dark.png"), fullPage: true });

    // Match device follows the (dark) device preference.
    await page.getByText("Match device", { exact: true }).click();
    expect(await isDark(page)).toBe(true);
    await page.emulateMedia({ colorScheme: "light" });
    await expect.poll(() => isDark(page)).toBe(false);
  });
});
