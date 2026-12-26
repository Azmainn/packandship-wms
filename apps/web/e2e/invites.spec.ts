import { expect, test, type Page } from "@playwright/test";
import { invite, reconnectRefused, signInAs } from "./session";
import { lastMailLink } from "./stack";
import { ADMIN } from "./users";

// Spec 0004 AC-12: resend and revoke from the invites list, against the real API.
const INVITED = "resend.e2e@example.com";

test("resend replaces the link, and revoke ends it", async ({ page, browser }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAs(page, ADMIN);
  await invite(page, { email: INVITED, name: "Resend E2E", role: "finance" });
  const first = lastMailLink(INVITED);

  /** Opens an invite link as the invited person: another browser, signed in as nobody. */
  const heading = async (link: string) => {
    const context = await browser.newContext();
    const other = await context.newPage();
    await other.goto(link);
    const text = await other.getByRole("heading").first().textContent();
    await context.close();
    return text;
  };
  expect(await heading(first)).toBe("Join Pack&Ship");

  await page.goto("/users/invites");
  const rows = page.getByRole("row").filter({ hasText: INVITED });
  await rows.getByRole("button", { name: "Resend" }).click();
  await expect(page.getByText("A new link was sent.")).toBeVisible();
  const second = lastMailLink(INVITED);
  expect(second).not.toBe(first);
  expect(await heading(first)).toBe("This link doesn't work");
  expect(await heading(second)).toBe("Join Pack&Ship");

  // The list keeps the replaced invite; only the new one still has its buttons.
  await expect(rows).toHaveCount(2);
  await rows.getByRole("button", { name: "Revoke" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke invite" }).click();
  await expect(page.getByText("Invite revoked")).toBeVisible();
  await expect(rows.getByText("revoked", { exact: true })).toHaveCount(2);
  await expect(rows.getByRole("button")).toHaveCount(0);
  expect(await heading(second)).toBe("This link doesn't work");
});

test.describe("a session that ends while someone fills in the invite form", () => {
  const reads = ["/api/v1/me/context", "/api/v1/invites", "/api/v1/invites/options"];
  const email = (page: Page) => page.getByLabel("Email", { exact: true });

  async function openForm(page: Page) {
    await signInAs(page, ADMIN);
    await page.goto("/users/invites");
    await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Send invite" })).toBeEnabled();
  }

  test("a reconnect keeps the page while something is typed, and no longer", async ({ page }) => {
    await openForm(page);
    await email(page).fill("someone.new@example.com");
    await page.context().clearCookies();
    await reconnectRefused(page, reads);
    // Give a wrong redirect the time to happen, then look.
    await page.waitForTimeout(1_000);
    await expect(page).toHaveURL(/\/users\/invites$/);
    await expect(email(page)).toHaveValue("someone.new@example.com");
    // Emptied, there is nothing left to lose.
    await email(page).fill("");
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test("a role alone counts too, and clearing the email does not lose it", async ({ page }) => {
    await openForm(page);
    await email(page).fill("someone.new@example.com");
    await page.getByRole("combobox", { name: "Role" }).click();
    await page.getByRole("option", { name: "Operator" }).click();
    await email(page).fill("");
    await page.context().clearCookies();
    await reconnectRefused(page, reads);
    await page.waitForTimeout(1_000);
    await expect(page).toHaveURL(/\/users\/invites$/);
    await expect(page.getByRole("combobox", { name: "Role" })).toContainText("Operator");
  });

  test("what was typed before the page was ready counts", async ({ page }) => {
    await signInAs(page, ADMIN);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/_next/static/**/*.js", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto("/users/invites", { waitUntil: "commit" });
    await email(page).fill("early.bird@example.com");
    release();
    await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Send invite" })).toBeEnabled();
    await expect(email(page)).toHaveValue("early.bird@example.com");
    await page.context().clearCookies();
    await reconnectRefused(page, reads);
    await page.waitForTimeout(1_000);
    await expect(page).toHaveURL(/\/users\/invites$/);
  });

  test("once the invite is sent, the page goes to sign in like any other", async ({ page }) => {
    await openForm(page);
    // Answered here, so no invite of this test stays behind for the specs after it.
    await page.route("**/api/v1/invites", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({ status: 201, json: {} })
        : route.fallback(),
    );
    await email(page).fill("someone.new@example.com");
    await page.getByLabel("Name", { exact: true }).fill("Someone New");
    await page.getByRole("checkbox").first().check();
    await page.getByRole("button", { name: "Send invite" }).click();
    await expect(page.getByText("Invite sent")).toBeVisible();
    await expect(email(page)).toHaveValue("");
    await page.context().clearCookies();
    await page.evaluate(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    await expect(page).toHaveURL(/\/sign-in$/);
  });
});
