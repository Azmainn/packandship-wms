import { expect, test, type Page } from "@playwright/test";
import {
  acceptInvite,
  account,
  dropSession,
  saveAccount,
  setPassword,
  setUpTwoFactor,
  signInAs,
  signInFresh,
  signOut,
  submitSignIn,
} from "./session";
import { lastMailLink, readState } from "./stack";
import { freshCode } from "./totp";
import { ADMIN, CLIENT_ADMIN, OPERATOR } from "./users";

// Spec 0004, end to end in a real browser: first admin invite, two factor setup,
// an invite sent from the UI and accepted, sign out, and a two factor sign in.
// One story, run in order: each step builds on the last.
test.describe.configure({ mode: "serial" });

const ADMIN_PASSWORD = "first admin long passphrase 1";

/** User management, then one of its tabs (spec 0008 AC-17). */
async function openUserManagement(page: Page, tab: "Users" | "Invites") {
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "User management" })
    .click();
  await expect(page.getByRole("heading", { name: "User management" })).toBeVisible();
  if (tab === "Invites") {
    await page
      .getByRole("navigation", { name: "User management sections" })
      .getByRole("link", { name: "Invites" })
      .click();
    await expect(page).toHaveURL(/\/users\/invites$/);
  }
}

/** Picks a role in the invite form's Select. */
async function pickRole(page: Page, role: string) {
  await page.getByLabel("Role").click();
  await page.getByRole("option", { name: role, exact: true }).click();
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

  const { secret } = await setUpTwoFactor(page, ADMIN_PASSWORD);
  await saveAccount(page, ADMIN, ADMIN_PASSWORD, secret);
});

test("the admin invites an operator, who accepts and lands in the app", async ({ page }) => {
  // Sign back in (each test has its own browser context): password, then the code.
  await signInFresh(page, ADMIN);

  await openUserManagement(page, "Invites");
  await page.getByLabel("Email").fill(OPERATOR);
  await page.getByLabel("Name").fill("Op E2E");
  await pickRole(page, "Operator");
  await page.getByRole("checkbox").first().check();
  await page.getByRole("button", { name: "Send invite" }).click();
  await expect(page.getByText("Invite sent")).toBeVisible();
  await expect(page.getByRole("cell", { name: /operator\.e2e@example\.com/ })).toBeVisible();
  await signOut(page);

  await acceptInvite(page, OPERATOR, "operator long passphrase 22");
  await expect(page.getByRole("button", { name: /^Account menu: Op E2E/ })).toBeVisible();
  // An operator sees no admin pages.
  await expect(page.getByRole("link", { name: "User management" })).toHaveCount(0);
  expect((await page.goto("/settings/users"))?.status()).toBe(404);
  expect((await page.goto("/users/invites"))?.status()).toBe(404);
});

test("an invite link that can't be checked offers Retry; a dead one says so", async ({ page }) => {
  let status = 500;
  await page.route("**/api/v1/invites/preview", (route) =>
    route.fulfill({ status, json: { code: "X", message: "Something went wrong. Try again." } }),
  );
  await page.goto(`/invite#t=${"a".repeat(32)}`);
  await expect(page.getByText("Your invite could not be loaded")).toBeVisible();
  status = 410;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("This link doesn't work")).toBeVisible();
});

test("a wrong password and a wrong code are refused with a clear message", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(ADMIN);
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
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByLabel(/Six digit code/).fill(await freshCode(account(ADMIN).secret!));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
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

  // The mail goes out after the answer, so the answer takes the same time for any email.
  await expect.poll(() => lastMailLink(OPERATOR)).toContain("/reset-password#t=");
  const password = "operator new passphrase 333";
  await page.goto(lastMailLink(OPERATOR));
  await expect(page).not.toHaveURL(/#t=/);
  await setPassword(page, password);
  await page.getByRole("button", { name: "Save password" }).click();
  await expect(page.getByRole("heading", { name: "Password changed" })).toBeVisible();

  // The used link is forgotten: going back does not offer the form again.
  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "This link doesn't work" })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();

  await submitSignIn(page, OPERATOR, { password, secret: null });
  await expect(page.getByRole("button", { name: /^Account menu: Op E2E/ })).toBeVisible();
  await saveAccount(page, OPERATOR, password); // the reset ended the session saved before
});

test("a client admin sees only their own team and no staff tools (spec 0005)", async ({ page }) => {
  await signInAs(page, ADMIN);
  await openUserManagement(page, "Invites");
  await page.getByLabel("Email").fill(CLIENT_ADMIN);
  await page.getByLabel("Name").fill("Client Admin E2E");
  await pickRole(page, "Client admin");
  await page.getByRole("checkbox", { name: /ACME/ }).check();
  await page.getByRole("button", { name: "Send invite" }).click();
  await expect(page.getByText("Invite sent")).toBeVisible();
  await dropSession(page);

  await acceptInvite(page, CLIENT_ADMIN, "client admin long passphrase 4", {
    needsTwoFactor: true,
  });
  await page.getByRole("link", { name: "Back to the app" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();

  await openUserManagement(page, "Users");
  await expect(page.getByRole("cell", { name: new RegExp(CLIENT_ADMIN) })).toBeVisible();
  // No staff in the list, and no admin only reset.
  await expect(page.getByText(ADMIN)).toHaveCount(0);
  await expect(page.getByText(OPERATOR)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reset two factor" })).toHaveCount(0);

  await openUserManagement(page, "Invites");
  await page.getByLabel("Role").click();
  const roles = await page.getByRole("option").allTextContents();
  expect(roles.sort()).toEqual(["Client admin", "Client viewer"]);
  await page.keyboard.press("Escape");
});
