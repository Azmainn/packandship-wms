import { expect, test, type Page } from "@playwright/test";
import { seriousAxe } from "./axe";
import { invite, signInAs } from "./session";
import { lastMailLink } from "./stack";
import { ADMIN, CLIENT_ADMIN } from "./users";

// Spec 0010 AC-9: ACME's admin invites someone another client already invited. They see
// "sent" and nothing else; the owner's admin sees why, and frees the email.
const PERSON = "blocked.e2e@example.com";

/** The admin creates another client and invites `PERSON` for it, as the forms would. */
async function invitedElsewhere(page: Page) {
  const status = await page.evaluate(async (email) => {
    const post = (path: string, body: object) =>
      fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify(body),
      });
    const made = await post("/api/v1/clients", { name: "Gamma Blocked Co", code: "GAMBLK" });
    const client = (await made.json()) as { id: string };
    const sent = await post("/api/v1/invites", {
      email,
      name: "Sam Blocked",
      role: "client_viewer",
      clientIds: [client.id],
    });
    return [made.status, sent.status];
  }, PERSON);
  expect(status).toEqual([201, 201]);
}

test("an admin sees a blocked invite and frees the email; the client sees nothing", async ({
  browser,
}) => {
  const open = async (email: string) => {
    const page = await (
      await browser.newContext({ viewport: { width: 1280, height: 800 } })
    ).newPage();
    await signInAs(page, email);
    return page;
  };
  const admin = await open(ADMIN);
  await admin.goto("/users/invites");
  const sent = admin.getByRole("table", { name: "Invites", exact: true });
  await expect(sent.locator("[data-row-id]").first()).toBeVisible();
  const section = admin.getByRole("region", { name: "Blocked invites" });
  await expect(section).toHaveCount(0);
  await invitedElsewhere(admin);
  const link = lastMailLink(PERSON);

  const client = await open(CLIENT_ADMIN);
  const asked: string[] = [];
  client.on("request", (r) => asked.push(new URL(r.url()).pathname));
  await invite(client, { email: PERSON, name: "Sam", role: "client_admin" });
  await invite(client, { email: PERSON, name: "Sam", role: "client_admin" });
  expect(lastMailLink(PERSON)).toBe(link);
  await client.goto("/users/invites");
  await expect(client.getByRole("heading", { name: "Sent" })).toBeVisible();
  await expect(client.getByRole("table", { name: "Invites", exact: true })).toBeVisible();
  await expect(client.getByText("Blocked invites")).toHaveCount(0);
  await expect(client.getByText(PERSON)).toHaveCount(0);
  expect(asked).toContain("/api/v1/invites");
  expect(asked).not.toContain("/api/v1/invites/blocking");

  await admin.goto("/users/invites");
  const row = section.getByRole("row").filter({ hasText: PERSON });
  await expect(row).toContainText("Sam Blocked");
  await expect(row).toContainText("Gamma Blocked Co");
  await expect(row).toContainText("2 times");
  await expect(row).toContainText(CLIENT_ADMIN);
  await expect(row).toContainText("as Client admin");
  await expect(row).toContainText(/\d{1,2}:\d{2} [AP]M/);
  expect((await row.boundingBox())!.height).toBe(44); // one line (spec 0011 AC-9)
  // What the admin acts with stays in view.
  await expect(row.getByRole("button", { name: "Revoke" })).toBeInViewport({ ratio: 1 });
  expect(await seriousAxe(admin)).toEqual([]);

  await row.getByRole("button", { name: "Resend" }).click();
  await expect(admin.getByText("A new link was sent.")).toBeVisible();
  expect(lastMailLink(PERSON)).not.toBe(link);
  await expect(row).toContainText("2 times");

  await row.getByRole("button", { name: "Revoke" }).click();
  await admin.getByRole("alertdialog").getByRole("button", { name: "Revoke invite" }).click();
  await expect(admin.getByText("Invite revoked")).toBeVisible();
  await expect(section).toHaveCount(0);

  // The email is free: the client's next invite really goes out.
  const before = lastMailLink(PERSON);
  await invite(client, { email: PERSON, name: "Sam", role: "client_admin" });
  expect(lastMailLink(PERSON)).not.toBe(before);
  await admin.context().close();
  await client.context().close();
});

test("a failed load of the notice says so, with Retry", async ({ page }) => {
  await signInAs(page, ADMIN);
  await page.route("**/api/v1/invites/blocking", (route) =>
    route.fulfill({ status: 500, json: { code: "INTERNAL", message: "Server error" } }),
  );
  await page.goto("/users/invites");
  const section = page.getByRole("region", { name: "Blocked invites" });
  await expect(section.getByRole("button", { name: "Retry" })).toBeVisible();
  await page.unroute("**/api/v1/invites/blocking");
  await section.getByRole("button", { name: "Retry" }).click();
  await expect(section).toHaveCount(0);
});
