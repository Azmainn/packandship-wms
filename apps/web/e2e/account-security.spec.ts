import { expect, test, type Page } from "@playwright/test";
import {
  acceptInvite,
  account,
  dropSession,
  invite,
  saveAccount,
  setPassword,
  setUpTwoFactor,
  signInAs,
  signInFresh,
} from "./session";
import { ADMIN } from "./users";

// Spec 0004 on the security page: change password, new backup codes, a sign in with a
// backup code, and two factor off. The person is a supervisor, a role that may turn two
// factor off. One story, run in order.
test.describe.configure({ mode: "serial" });

const PERSON = "security.e2e@example.com";
const NEW_PASSWORD = "security changed passphrase 7";

const formOf = (page: Page, button: string) =>
  page.locator("form", { has: page.getByRole("button", { name: button, exact: true }) });

test("changing the password signs out other devices and keeps this one", async ({
  page,
  browser,
}) => {
  await signInAs(page, ADMIN);
  await invite(page, { email: PERSON, name: "Security E2E", role: "supervisor" });
  await dropSession(page);
  await acceptInvite(page, PERSON, "security first passphrase 6");
  const { password } = account(PERSON);
  const otherDevice = await browser.newPage();
  await signInFresh(otherDevice, PERSON);

  await page.goto("/account/security");
  const form = formOf(page, "Change password");
  await form.getByLabel("Current password").fill(password);
  await setPassword(page, NEW_PASSWORD);
  await form.getByLabel("Type it again").fill("something else entirely");
  await form.getByRole("button").click();
  await expect(form.getByRole("alert")).toHaveText("The two passwords differ.");

  await form.getByLabel("Current password").fill("not the right passphrase");
  await setPassword(page, NEW_PASSWORD);
  await form.getByRole("button").click();
  await expect(form.getByRole("alert")).toHaveText(/invalid password/i);

  await form.getByLabel("Current password").fill(password);
  await form.getByRole("button").click();
  await expect(page.getByText("Password changed. Other devices were signed out.")).toBeVisible();
  await expect(form.getByLabel("Current password")).toHaveValue("");
  await saveAccount(page, PERSON, NEW_PASSWORD);

  await otherDevice.goto("/");
  await expect(otherDevice).toHaveURL(/\/sign-in$/);
  await otherDevice.close();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
});

test("new backup codes replace the old ones, one of them signs in, and two factor turns off", async ({
  page,
}) => {
  await signInAs(page, PERSON);
  await page.goto("/account/security");
  const { backupCodes: old } = await setUpTwoFactor(page, NEW_PASSWORD);

  // An error shows on the form it came from and on no other (FW-24).
  const turnOff = formOf(page, "Turn off");
  const newCodes = formOf(page, "New backup codes");
  await turnOff.getByLabel(/^Password/).fill("not the right passphrase");
  await turnOff.getByRole("button").click();
  await expect(turnOff.getByRole("alert")).toHaveText(/invalid password/i);
  await expect(newCodes.getByRole("alert")).toHaveCount(0);

  await newCodes.getByLabel(/^Password/).fill(NEW_PASSWORD);
  await newCodes.getByRole("button").click();
  await expect(page.getByText("New backup codes made.")).toBeVisible();
  const codes = await page.getByTestId("backup-codes").locator("span").allTextContents();
  expect(codes).toHaveLength(10);
  expect(codes.filter((c) => old.includes(c))).toEqual([]);

  // A real sign in with a backup code: an old one is refused, a new one works.
  await dropSession(page);
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(PERSON);
  await page.getByLabel("Password").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Use a backup code" }).click();
  await page.getByLabel("Backup code").fill(old[0]!);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toBeVisible();
  await page.getByLabel("Backup code").fill(codes[0]!);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();

  // Codes on screen go when two factor is turned off, and do not come back when it is
  // set up again: they no longer work (OW-6).
  const turnItOff = async () => {
    await turnOff.getByLabel(/^Password/).fill(NEW_PASSWORD);
    await turnOff.getByRole("button").click();
    await expect(page.getByText("Off", { exact: true })).toBeVisible();
  };
  await page.goto("/account/security");
  // While new codes are on their way, two factor can't be turned off: they would arrive
  // after it and look current at the next set up.
  let answer = () => {};
  const held = new Promise<void>((r) => (answer = r));
  const codesUrl = "**/api/auth/two-factor/generate-backup-codes";
  await page.route(codesUrl, async (route) => {
    await held;
    await route.continue();
  });
  await newCodes.getByLabel(/^Password/).fill(NEW_PASSWORD);
  await newCodes.getByRole("button").click();
  await expect(turnOff.getByRole("button")).toBeDisabled();
  answer();
  await expect(page.getByTestId("backup-codes")).toBeVisible();
  await expect(turnOff.getByRole("button")).toBeEnabled();
  await page.unroute(codesUrl);
  await turnItOff();
  await expect(page.getByText("Two factor is off")).toBeVisible();
  await setUpTwoFactor(page, NEW_PASSWORD);
  await expect(page.getByTestId("backup-codes")).toHaveCount(0);
  await turnItOff();

  // The password alone signs in again.
  await dropSession(page);
  await signInFresh(page, PERSON);
});
