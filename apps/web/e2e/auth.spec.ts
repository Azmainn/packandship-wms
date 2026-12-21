import { expect, test, type Page } from "@playwright/test";
import { lastMailLink, readState } from "./stack";
import { OPERATOR, OPERATOR_FINAL_PASSWORD } from "./users";
import { totp } from "./totp";

// Spec 0004, end to end in a real browser: first admin invite, two factor setup,
// an invite sent from the UI and accepted, sign out, and a two factor sign in.
// One story, run in order: each step builds on the last.
test.describe.configure({ mode: "serial" });

const ADMIN_PASSWORD = "first admin long passphrase 1";
const OPERATOR_PASSWORD = "operator long passphrase 22";
let secret = "";

async function setPassword(page: Page, password: string) {
  await page.getByLabel("New password (at least 12 characters)").fill(password);
  await page.getByLabel("Type it again").fill(password);
}

async function signOut(page: Page) {
  await page.getByRole("button", { name: "Sign out" }).first().click();
  await expect(page).toHaveURL(/\/sign-in$/);
}

test("signed out pages send you to sign in, and there is no sign up", async ({ page }) => {
  await page.goto("/settings/users");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByText(/sign up/i)).toHaveCount(0);
  const signUp = await page.request.post("/api/auth/sign-up/email", {
    data: { email: "x@example.com", password: "whatever long passphrase", name: "X" },
  });
  expect(signUp.status()).toBe(404);
});

test("the first admin accepts the link and must set up two factor before anything else", async ({
  page,
}) => {
  const res = await page.goto(readState().firstAdminLink);
  expect(res?.headers()["referrer-policy"]).toBe("no-referrer");
  await expect(page).not.toHaveURL(/#t=/); // the token leaves the address bar
  await setPassword(page, ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/account\/security$/);
  await expect(page.getByText("Your role needs two factor")).toBeVisible();

  await page.goto("/settings/invites");
  await expect(page).toHaveURL(/\/account\/security$/); // AC-5: setup comes first

  await page.getByLabel("Password", { exact: true }).fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Set up two factor" }).click();
  await expect(page.getByAltText("QR code for your authenticator app")).toBeVisible();
  await expect(page.getByTestId("backup-codes").locator("span")).toHaveCount(10);
  secret = (await page.getByTestId("totp-secret").textContent()) ?? "";
  await page.getByLabel("Six digit code").fill(totp(secret));
  await page.getByRole("button", { name: "Turn on two factor" }).click();
  await expect(page.getByText("Two factor is on")).toBeVisible();
  await expect(page.getByText("On", { exact: true })).toBeVisible();
});

test("the admin invites an operator, who accepts and lands in the app", async ({ page }) => {
  // Sign back in (each test has its own browser context): password, then the code.
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(readState().firstAdminEmail);
  await page.getByLabel("Password").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sign-in\/code$/);
  await page.getByLabel(/Six digit code/).fill(totp(secret));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Pack and Ship" })).toBeVisible();

  await page.getByRole("link", { name: "Invites" }).click();
  await expect(page.getByRole("heading", { name: "Invites" })).toBeVisible();
  await page.getByLabel("Email").fill(OPERATOR);
  await page.getByLabel("Name").fill("Op E2E");
  await page.getByLabel("Role").selectOption("operator");
  await page.getByRole("checkbox").first().check();
  await page.getByRole("button", { name: "Send invite" }).click();
  await expect(page.getByText("Invite sent")).toBeVisible();
  await expect(page.getByRole("cell", { name: /operator\.e2e@example\.com/ })).toBeVisible();
  await signOut(page);

  await page.goto(lastMailLink(OPERATOR));
  await setPassword(page, OPERATOR_PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText(OPERATOR)).toBeVisible();
  // An operator sees no admin pages.
  await expect(page.getByRole("link", { name: "Invites" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Users" })).toHaveCount(0);
  expect((await page.goto("/settings/users"))?.status()).toBe(404);
});

test("a wrong password and a wrong code are refused with a clear message", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(readState().firstAdminEmail);
  await page.getByLabel("Password").fill("not the right passphrase");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: /invalid email or password/i }),
  ).toBeVisible();

  await page.getByLabel("Password").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sign-in\/code$/);
  await page.getByLabel(/Six digit code/).fill("000000");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.locator("p.error")).toBeVisible();
  await page.getByLabel(/Six digit code/).fill(totp(secret));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Pack and Ship" })).toBeVisible();
});

test("forgot password: the emailed link sets a new password that then signs in", async ({
  page,
}) => {
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible();
  await page.getByLabel("Email").fill(OPERATOR);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();

  await page.goto(lastMailLink(OPERATOR));
  await expect(page).not.toHaveURL(/#t=/);
  await setPassword(page, OPERATOR_FINAL_PASSWORD);
  await page.getByRole("button", { name: "Save password" }).click();
  await expect(page.getByRole("heading", { name: "Password changed" })).toBeVisible();

  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.getByLabel("Email").fill(OPERATOR);
  await page.getByLabel("Password").fill(OPERATOR_FINAL_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText(OPERATOR)).toBeVisible();
});

test("a client admin sees only their own team and no staff tools (spec 0005)", async ({ page }) => {
  const CLIENT_ADMIN = "client.admin.e2e@example.com";
  const CLIENT_PASSWORD = "client admin long passphrase 4";
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(readState().firstAdminEmail);
  await page.getByLabel("Password").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByLabel(/Six digit code/).fill(totp(secret));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Pack and Ship" })).toBeVisible();
  await page.getByRole("link", { name: "Invites" }).click();
  await expect(page.getByRole("heading", { name: "Invites" })).toBeVisible();
  await page.getByLabel("Email").fill(CLIENT_ADMIN);
  await page.getByLabel("Name").fill("Client Admin E2E");
  await page.getByLabel("Role").selectOption("client_admin");
  await page.getByRole("checkbox", { name: /ACME/ }).check();
  await page.getByRole("button", { name: "Send invite" }).click();
  await expect(page.getByText("Invite sent")).toBeVisible();
  await signOut(page);

  await page.goto(lastMailLink(CLIENT_ADMIN));
  await setPassword(page, CLIENT_PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/account\/security$/); // client admins need two factor
  await page.getByLabel("Password", { exact: true }).fill(CLIENT_PASSWORD);
  await page.getByRole("button", { name: "Set up two factor" }).click();
  const clientSecret = (await page.getByTestId("totp-secret").textContent()) ?? "";
  await page.getByLabel("Six digit code").fill(totp(clientSecret));
  await page.getByRole("button", { name: "Turn on two factor" }).click();
  await expect(page.getByText("Two factor is on")).toBeVisible();
  await page.getByRole("link", { name: "Back to the app" }).click();
  await expect(page.getByRole("heading", { name: "Pack and Ship" })).toBeVisible();

  await page.getByRole("link", { name: "Users" }).click();
  await expect(page.getByRole("heading", { name: "Users" })).toBeVisible();
  await expect(page.getByRole("cell", { name: new RegExp(CLIENT_ADMIN) })).toBeVisible();
  // No staff in the list, and no admin only reset.
  await expect(page.getByText(readState().firstAdminEmail)).toHaveCount(0);
  await expect(page.getByText(OPERATOR)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reset two factor" })).toHaveCount(0);

  await page.getByRole("link", { name: "Invites" }).click();
  await expect(page.getByRole("heading", { name: "Invites" })).toBeVisible();
  const roles = await page.getByLabel("Role").locator("option").allTextContents();
  expect(roles.sort()).toEqual(["client admin", "client viewer"]);
});
