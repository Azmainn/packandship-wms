import { expect, test, type Browser, type Page } from "@playwright/test";
import { seriousAxe } from "./axe";
import { acceptInvite, invite, signInAs, submitSignIn } from "./session";
import { ADMIN, CLIENT_ADMIN } from "./users";

// Spec 0024 AC-10: the row menu of the Users page. An admin deactivates, reactivates and edits
// a person; a client admin deactivates a colleague; a person without a client is told so. Made
// up people and clients only, all of this file's own.
test.describe.configure({ mode: "serial" });

const PASSWORD = "user management long passphrase 3";
const VIEWER = { email: "um.viewer@example.com", name: "Una Viewer", role: "client_viewer" };
const WORKER = { email: "um.worker@example.com", name: "Wes Worker", role: "operator" };
const client = { id: "", name: "Quarry Goods" };

const row = (page: Page, text: string) => page.locator("[data-row-id]", { hasText: text });
const menuButton = (page: Page, person: { email: string; name: string }) =>
  row(page, person.email).getByRole("button", { name: `Actions for ${person.name}` });
const editDialog = (page: Page) => page.getByRole("dialog", { name: "Edit role and access" });

async function openUsers(page: Page) {
  await page.goto("/users");
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
  await expect(page.locator("[data-row-id]").first()).toBeVisible();
}
async function pick(page: Page, person: { email: string; name: string }, item: string) {
  await menuButton(page, person).click();
  await page.getByRole("menuitem", { name: item }).click();
}
const post = (page: Page, path: string, body: object = {}) =>
  page.evaluate(
    async ([p, b]) => {
      const res = await fetch(p, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: b,
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    },
    [path, JSON.stringify(body)] as const,
  );
/** A page in a browser session of its own. */
const elsewhere = async (browser: Browser) => (await browser.newContext()).newPage();

test("setup: a viewer of Acme and an operator accept, and there is one more client", async ({
  page,
  browser,
}) => {
  await signInAs(page, ADMIN);
  for (const person of [VIEWER, WORKER]) {
    await invite(page, person);
    const own = await elsewhere(browser);
    await acceptInvite(own, person.email, PASSWORD);
    await own.context().close();
  }
  const made = await post(page, "/api/v1/clients", { name: client.name, code: "QUARRY" });
  expect(made.status).toBe(201);
  client.id = String(made.body.id);
});

test("deactivating signs the person out, and reactivating lets them back in", async ({
  page,
  browser,
}) => {
  const own = await elsewhere(browser);
  await signInAs(own, VIEWER.email);

  await signInAs(page, ADMIN);
  await openUsers(page);
  // Nothing to do to yourself.
  await expect(row(page, ADMIN)).toBeVisible();
  await expect(row(page, ADMIN).getByRole("button")).toHaveCount(0);

  await pick(page, VIEWER, "Deactivate");
  const dialog = page.getByRole("alertdialog", { name: `Deactivate ${VIEWER.name}?` });
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(row(page, VIEWER.email)).toContainText("active");
  await expect(row(page, VIEWER.email)).not.toContainText("deactivated");

  await pick(page, VIEWER, "Deactivate");
  await dialog.getByRole("button", { name: "Deactivate" }).click();
  await expect(page.getByText(`${VIEWER.name} is deactivated`)).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(row(page, VIEWER.email)).toContainText("deactivated");

  await own.goto("/orders");
  await expect(own).toHaveURL(/\/sign-in/);

  await pick(page, VIEWER, "Reactivate");
  await page
    .getByRole("alertdialog", { name: `Reactivate ${VIEWER.name}?` })
    .getByRole("button", { name: "Reactivate" })
    .click();
  await expect(page.getByText(`${VIEWER.name} is active again`)).toBeVisible();
  await expect(row(page, VIEWER.email)).not.toContainText("deactivated");
  // The old session stays dead; the old password works.
  await own.goto("/orders");
  await expect(own).toHaveURL(/\/sign-in/);
  await submitSignIn(own, VIEWER.email, { password: PASSWORD, secret: null });
  await own.context().close();
});

test("an admin changes a client user's clients in one save", async ({ page }) => {
  await signInAs(page, ADMIN);
  await openUsers(page);
  await pick(page, VIEWER, "Edit role and access");
  const dialog = editDialog(page);
  await expect(dialog).toContainText(VIEWER.email);
  const clients = dialog.getByRole("group", { name: "Clients" });
  await expect(clients.getByRole("checkbox", { name: /ACME/ })).toBeChecked();
  await expect(clients.getByRole("checkbox", { name: /QUARRY/ })).not.toBeChecked();
  expect(await seriousAxe(page)).toEqual([]);

  // Only the two client roles: a client user never becomes staff.
  await dialog.getByLabel("Role").click();
  await expect(page.getByRole("option")).toHaveText(["Client admin", "Client viewer"]);
  await page.keyboard.press("Escape");

  // Nobody is left without a client.
  await clients.getByRole("checkbox", { name: /ACME/ }).click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText("Choose at least one client.")).toBeVisible();

  await clients.getByRole("checkbox", { name: /QUARRY/ }).click();
  const sent = page.waitForRequest((r) => r.method() === "PATCH");
  await dialog.getByRole("button", { name: "Save" }).click();
  expect((await sent).postDataJSON()).toEqual({
    role: "client_viewer",
    clientIds: [client.id],
    warehouseIds: [],
  });
  await expect(page.getByText(`${VIEWER.name}'s role and access are saved`)).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await pick(page, VIEWER, "Edit role and access");
  await expect(clients.getByRole("checkbox", { name: /QUARRY/ })).toBeChecked();
  await expect(clients.getByRole("checkbox", { name: /ACME/ })).not.toBeChecked();
});

test("an admin moves an operator to supervisor, and a refusal stays in the dialog", async ({
  page,
}) => {
  await signInAs(page, ADMIN);
  await openUsers(page);
  await pick(page, WORKER, "Edit role and access");
  const dialog = editDialog(page);
  await expect(dialog.getByRole("group", { name: "Warehouses" })).toBeVisible();
  await dialog.getByLabel("Role").click();
  await expect(page.getByRole("option")).toHaveText(["Admin", "Finance", "Supervisor", "Operator"]);
  // Finance sees every client, so there is nothing to tick; back again brings the ticks back.
  await page.getByRole("option", { name: "Finance" }).click();
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  await dialog.getByLabel("Role").click();
  await page.getByRole("option", { name: "Operator" }).click();
  await expect(dialog.getByRole("checkbox", { checked: true })).toHaveCount(1);
  await dialog.getByLabel("Role").click();
  await page.getByRole("option", { name: "Supervisor" }).click();
  await dialog.getByRole("group", { name: "Warehouses" }).getByRole("checkbox").first().click();

  await page.route("**/api/v1/users/*", (route) =>
    route.fulfill({
      status: 409,
      json: { code: "LAST_ADMIN", message: "This is the last active admin." },
    }),
  );
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText("This is the last active admin.")).toBeVisible();
  await page.unroute("**/api/v1/users/*");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(page, WORKER.email)).toContainText("Supervisor");
});

test("a row that is out of date: the dialog says why and the list shows what is true", async ({
  page,
}) => {
  await signInAs(page, ADMIN);
  await openUsers(page);
  const id = await row(page, WORKER.email).getAttribute("data-row-id");
  await pick(page, WORKER, "Deactivate");
  // Another admin is faster.
  expect((await post(page, `/api/v1/users/${id}/deactivate`)).status).toBe(200);
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("button", { name: "Deactivate" }).click();
  await expect(dialog.getByText("This account is already deactivated")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(row(page, WORKER.email)).toContainText("deactivated");
});

test("a client admin deactivates and reactivates a colleague, and edits nobody", async ({
  page,
  browser,
}) => {
  const colleague = {
    email: "um.colleague@example.com",
    name: "Cole League",
    role: "client_viewer",
  };
  await signInAs(page, ADMIN);
  await invite(page, colleague);
  const own = await elsewhere(browser);
  await acceptInvite(own, colleague.email, PASSWORD);
  await own.context().close();

  await signInAs(page, CLIENT_ADMIN);
  await openUsers(page);
  await expect(row(page, CLIENT_ADMIN).getByRole("button")).toHaveCount(0);
  // Staff and the viewer who moved to another client are not here at all.
  await expect(row(page, WORKER.email)).toHaveCount(0);
  await expect(row(page, VIEWER.email)).toHaveCount(0);
  await menuButton(page, colleague).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Deactivate"]);
  await page.getByRole("menuitem", { name: "Deactivate" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Deactivate" }).click();
  await expect(row(page, colleague.email)).toContainText("deactivated");
  await pick(page, colleague, "Reactivate");
  await page.getByRole("alertdialog").getByRole("button", { name: "Reactivate" }).click();
  await expect(row(page, colleague.email)).not.toContainText("deactivated");
});

test("a person whose only client is archived is told so, and the dialog says it will go", async ({
  page,
  browser,
}) => {
  await signInAs(page, ADMIN);
  await openUsers(page);
  for (const command of ["activate", "archive"])
    expect((await post(page, `/api/v1/clients/${client.id}/${command}`)).status).toBe(200);

  const own = await elsewhere(browser);
  await own.goto("/sign-in");
  await submitSignIn(own, VIEWER.email, { password: PASSWORD, secret: null });
  await expect(own.getByText("Your account has no active client right now")).toBeVisible();
  expect(await seriousAxe(own)).toEqual([]);
  await own.context().close();

  await pick(page, VIEWER, "Edit role and access");
  const dialog = editDialog(page);
  await expect(dialog.getByRole("note")).toHaveText(
    `${VIEWER.name} also has a client that is archived. It will be removed when you save.`,
  );
  await expect(dialog.getByRole("checkbox", { name: /QUARRY/ })).toHaveCount(0);
  await dialog.getByRole("checkbox", { name: /BOLT/ }).click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await pick(page, VIEWER, "Edit role and access");
  await expect(dialog.getByRole("checkbox", { name: /BOLT/ })).toBeChecked();
  await expect(dialog.getByRole("note")).toHaveCount(0);
});

test("on a phone the menu and the dialog fit and pass axe", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await signInAs(page, ADMIN);
  await openUsers(page);
  await menuButton(page, VIEWER).scrollIntoViewIfNeeded();
  await menuButton(page, VIEWER).click();
  await expect(page.getByRole("menuitem", { name: "Deactivate" })).toBeVisible();
  // Set aside for an open menu only, with the reason in `a11y.spec.ts`.
  const found = (await seriousAxe(page)).filter((v) => v.id !== "aria-hidden-focus");
  expect(found).toEqual([]);
  await page.getByRole("menuitem", { name: "Edit role and access" }).click();
  await expect(editDialog(page).getByRole("button", { name: "Save" })).toBeInViewport();
  await expect(editDialog(page).getByRole("button", { name: "Save" })).toBeEnabled();
  expect(await seriousAxe(page)).toEqual([]);
});
