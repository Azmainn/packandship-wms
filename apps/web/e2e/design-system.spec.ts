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

/** Every row of the live contrast table shows a number and none says it fails (AC-3). */
async function expectAllPairsMeasured(page: Page) {
  const measured = page.getByTestId("contrast-ratio");
  await expect(measured.first()).not.toHaveText("…");
  const values = await measured.allTextContents();
  expect(values.length).toBeGreaterThan(20);
  for (const v of values) expect(v).toMatch(/^\d+\.\d\d$/);
  await expect(page.getByText("(fails)")).toHaveCount(0);
}

/** The toast's look, read from the page, for the AC-6 token check. */
async function toastLook(page: Page) {
  const toast = page.locator("[data-sonner-toast]").first();
  await expect(toast).toBeVisible();
  return toast.evaluate((e) => {
    const s = getComputedStyle(e);
    return {
      bg: s.backgroundColor,
      border: s.borderTopColor,
      font: s.fontFamily,
      shadow: s.boxShadow,
    };
  });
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
  await expectAllPairsMeasured(page);
});

test("fields show the focus ring, a loading button keeps its name, errors are tied to fields", async ({
  page,
}) => {
  await page.goto("/sign-in");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeEnabled(); // hydrated
  await page.keyboard.press("Tab");
  const email = page.getByLabel("Email");
  await expect(email).toBeFocused();
  // 2 px solid ring in the --ring token (after the 150 ms colour transition).
  await expect
    .poll(() =>
      email.evaluate((e) => {
        const s = getComputedStyle(e);
        return [s.outlineWidth, s.outlineStyle, s.outlineColor].join(" ");
      }),
    )
    .toBe("2px solid rgb(31, 94, 255)");

  // Links are near black and underlined, on new pages and on pages not yet moved.
  const underline = (name: string) =>
    page.getByRole("link", { name }).evaluate((e) => getComputedStyle(e).textDecorationLine);
  expect(await underline("Forgot password?")).toBe("underline");

  // A loading button keeps keyboard focus through a failed sign in.
  await email.fill(OPERATOR);
  await page.getByLabel("Password").fill("not the right passphrase");
  const submit = page.getByRole("button", { name: "Sign in" });
  await submit.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: /invalid/i })).toBeVisible();
  await expect(submit).toBeFocused();

  await page.goto("/reset-password");
  expect(await underline("Send a new link")).toBe("underline");

  await signIn(page);
  await page.goto("/design-system");
  const loading = page.getByRole("button", { name: "Loading keeps width" });
  await expect(loading).toHaveAttribute("aria-disabled", "true");
  await expect(loading).toHaveAttribute("aria-busy", "true");
  const weight = page.getByLabel("Package weight in ounces");
  await expect(weight).toHaveAttribute("aria-invalid", "true");
  await expect(weight).toHaveAccessibleDescription("Enter a weight above zero.");
  await expect(page.getByLabel("Order number")).toHaveAccessibleDescription(
    "The store's own number, for example 1001.",
  );

  // Controls: 36 px, 44 px under touch density.
  const height = (name: string) =>
    page
      .getByRole("button", { name, exact: true })
      .evaluate((e) => e.getBoundingClientRect().height);
  expect(await height("Print")).toBe(36);
  expect(await height("Confirm scan")).toBe(44);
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

    await page.getByRole("button", { name: "Success toast" }).click();
    expect(await toastLook(page)).toMatchObject({
      bg: "rgb(255, 255, 255)",
      border: "rgb(236, 236, 236)",
      font: expect.stringMatching(/^inter/i),
      shadow: expect.stringContaining("rgba(0, 0, 0, 0.06) 0px 8px 24px"),
    });
    // The checked pill is marked by a blue edge, not by the faint fill alone.
    const lightPill = page.locator("label", { has: page.getByRole("radio", { name: "Light" }) });
    expect(await lightPill.evaluate((e) => getComputedStyle(e).borderTopColor)).toBe(
      "rgb(31, 94, 255)",
    );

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
    await expectAllPairsMeasured(page);
    await page.screenshot({ path: join(shots, "design-system-dark.png"), fullPage: true });
    await page.getByRole("button", { name: "Success toast" }).click();
    expect(await toastLook(page)).toMatchObject({
      bg: "rgb(25, 25, 25)",
      border: "rgb(42, 42, 42)",
      font: expect.stringMatching(/^inter/i),
      shadow: "none",
    });

    // Match device follows the (dark) device preference.
    await page.getByText("Match device", { exact: true }).click();
    expect(await isDark(page)).toBe(true);
    await page.emulateMedia({ colorScheme: "light" });
    await expect.poll(() => isDark(page)).toBe(false);
  });
});
