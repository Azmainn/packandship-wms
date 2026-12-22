import { expect, test } from "@playwright/test";
import { invite, signInAs } from "./session";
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
