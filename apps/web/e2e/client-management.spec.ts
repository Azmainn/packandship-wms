import { createDataProtection, MigratorDatabase } from "@pns/db";
import { createTestOrder, testKey } from "@pns/db/testing";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { seriousAxe } from "./axe";
import { acceptInvite, signInAs } from "./session";
import { readState } from "./stack";
import { ADMIN } from "./users";

// Spec 0015 AC-17, first half: the admin edits a client, activates, pauses, resumes,
// archives and restores it, while that client's own user sees the notice, loses the client
// and gets it back. Made up client and user only. The store steps come with slice 2.
test.describe.configure({ mode: "serial" });

const FIRST_NAME = "Harbor Goods";
const NAME = "Harbor Goods Co";
const CODE = "HARBOR";
const VIEWER = "harbor.viewer@example.com";
const PASSWORD = "harbor viewer long passphrase 4";
const CONTACT = "Harbor Returns Desk";
const STREET = "12 Pier Road";
const PHONE = "512-555-0142";
const client = { id: "", storeId: "" };
const startedAt = new Date(Date.now() - 2_000).toISOString();

const table = (page: Page) => page.getByRole("table", { name: "Clients" });
/** By its id, not through the table's role: an open drawer hides the page behind it. */
const row = (page: Page) => page.locator(`[data-row-id="${client.id}"]`);
const drawerOf = (page: Page, name = NAME) => page.getByRole("dialog", { name, exact: true });
const mainButton = (page: Page) => drawerOf(page).locator("footer button[data-variant=primary]");
const notice = (page: Page) => page.getByTestId("paused-notice");

async function open(page: Page, url: string) {
  await page.goto(url);
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
}
const openClient = (page: Page) => open(page, `/stores?client=${client.id}`);

/** Picks an item of the drawer's menu. */
async function menu(page: Page, item: string) {
  await drawerOf(page).getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: item }).click();
}
/** The labels in the drawer's menu, which it closes again. */
async function menuItems(page: Page) {
  await drawerOf(page).getByRole("button", { name: "More actions" }).click();
  const items = await page.getByRole("menuitem").allTextContents();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem")).toHaveCount(0);
  return items;
}

/** A JSON call from the page's own session, as the browser's code would make it. */
const call = (page: Page, path: string, body?: object) =>
  page.evaluate(
    async ([p, b]) => {
      const res = await fetch(
        p,
        b ? { method: "POST", headers: { "content-type": "application/json" }, body: b } : {},
      );
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    },
    [path, body ? JSON.stringify(body) : null] as const,
  );

const databaseUrl = () => {
  const { baseUrl, dbName } = readState();
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  return url.toString();
};
/** No screen makes an order yet, so one comes from the real import. */
async function addOrder() {
  const db = new MigratorDatabase({
    connectionString: databaseUrl(),
    poolMax: 1,
    applicationName: "e2e",
  });
  const dp = createDataProtection({ encryptionKeys: `k1:${testKey()}`, indexKey: testKey() });
  try {
    await db.transaction((tx) => createTestOrder(tx, dp, { storeId: client.storeId }));
  } finally {
    await db.close();
  }
}
async function cancelOrders() {
  const db = new Client({ connectionString: databaseUrl() });
  await db.connect();
  try {
    await db.query("update orders set status = 'CANCELLED' where client_id = $1", [client.id]);
  } finally {
    await db.end();
  }
}

test("setup: a new client, and a viewer of it who accepted", async ({ page, browser }) => {
  await signInAs(page, ADMIN);
  const made = await call(page, "/api/v1/clients", { name: FIRST_NAME, code: CODE });
  expect(made.status).toBe(201);
  client.id = String(made.body.id);
  client.storeId = (made.body.stores as { id: string }[])[0]!.id;

  // Onboarding: the setup list, a main button that nothing blocks, and one way to invite.
  await openClient(page);
  const drawer = drawerOf(page, FIRST_NAME);
  const setup = drawer.getByRole("region", { name: "Setup" });
  await expect(setup).toContainText("Not added. Returns come back to the warehouse.");
  await expect(setup).toContainText("No user invited yet");
  await expect(setup).toContainText("None. Manual and CSV orders only.");
  await expect(setup.getByRole("link", { name: "Invite user" })).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Activate" })).toBeEnabled();

  const sent = await call(page, "/api/v1/invites", {
    name: "Harbor Viewer",
    email: VIEWER,
    role: "client_viewer",
    clientIds: [client.id],
  });
  expect(sent.status).toBe(201);
  const other = await browser.newContext();
  await acceptInvite(await other.newPage(), VIEWER, PASSWORD);
  await other.close();
});

test("the admin edits the name and the return address, and activates", async ({ page }) => {
  await signInAs(page, ADMIN);
  await openClient(page);
  const drawer = drawerOf(page, FIRST_NAME);
  await expect(drawer.getByRole("region", { name: "Setup" })).toContainText("1 user");

  await drawer.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Edit", "Archive", "Invite user"]);
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const form = page.getByRole("dialog", { name: "Edit client" });
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue(FIRST_NAME);
  await expect(form.getByRole("button", { name: "Clear address" })).toHaveCount(0);

  // Half an address names each missing field, and sends nothing.
  let patches = 0;
  page.on("request", (r) => void (r.method() === "PATCH" && patches++));
  await form.getByLabel("Name", { exact: true }).fill(NAME);
  await form.getByLabel("City").fill("Austin");
  await form.getByLabel("ZIP code").fill("7870");
  await form.getByRole("button", { name: "Save client" }).click();
  await expect(form.getByLabel("Contact or business name")).toBeFocused();
  for (const label of ["Contact or business name", "Address line 1", "Region", "ZIP code"]) {
    await expect(form.getByLabel(label)).toHaveAttribute("aria-invalid", "true");
  }
  await expect(form.getByLabel("City")).not.toHaveAttribute("aria-invalid", "true");
  expect(patches).toBe(0);

  await form.getByLabel("Contact or business name").fill(CONTACT);
  await form.getByLabel("Address line 1").fill(STREET);
  await form.getByLabel("Region").click();
  await page.getByRole("option", { name: "TX" }).click();
  await form.getByLabel("ZIP code").fill("78701");
  await form.getByLabel("Phone").fill(PHONE);
  const request = page.waitForRequest((r) => r.method() === "PATCH");
  await form.getByRole("button", { name: "Save client" }).click();
  expect((await request).postDataJSON()).toEqual({
    name: NAME,
    returnAddress: {
      name: CONTACT,
      address1: STREET,
      city: "Austin",
      region: "TX",
      postalCode: "78701",
      country: "US",
      phone: PHONE,
    },
  });
  await expect(page.getByText("Client saved")).toBeVisible();
  await expect(form).toHaveCount(0);
  const saved = drawerOf(page);
  await expect(saved.getByText("Austin, TX 78701")).toBeVisible();
  const setup = saved.getByRole("region", { name: "Setup" });
  await expect(setup).not.toContainText("Not added");
  await expect(row(page)).toContainText(NAME);

  await mainButton(page).click();
  await expect(page.getByText("Client activated")).toBeVisible();
  await expect(setup).toHaveCount(0);
  await expect(mainButton(page)).toHaveText("Edit");
  expect(await menuItems(page)).toEqual(["Pause", "Archive", "Invite user"]);

  // Saving with nothing changed closes the form and sends nothing.
  await mainButton(page).click();
  await page.getByRole("dialog", { name: "Edit client" }).getByText("Save client").click();
  await expect(page.getByRole("dialog", { name: "Edit client" })).toHaveCount(0);
  expect(patches).toBe(1);
});

test("a pause asks first; the client's user sees the notice and can still open it", async ({
  page,
  browser,
}) => {
  await signInAs(page, ADMIN);
  await openClient(page);
  await menu(page, "Pause");
  const ask = page.getByRole("alertdialog", { name: "Pause this client?" });
  await expect(ask).toContainText(
    "Orders keep arriving, but nothing ships for this client until you resume it.",
  );
  await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(mainButton(page)).toHaveText("Edit");

  // While it saves, neither Esc nor Cancel closes the dialog.
  let release!: () => void;
  await page.route(`**/api/v1/clients/${client.id}/pause`, async (route) => {
    await new Promise<void>((resolve) => (release = resolve));
    await route.continue();
  });
  await menu(page, "Pause");
  const sent = page.waitForRequest(`**/api/v1/clients/${client.id}/pause`);
  await ask.getByRole("button", { name: "Pause client" }).click();
  await sent;
  await page.keyboard.press("Escape");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toBeVisible();
  release();
  await expect(page.getByText("Client paused")).toBeVisible();
  await expect(ask).toHaveCount(0);
  await expect(mainButton(page)).toHaveText("Resume");
  expect(await menuItems(page)).toEqual(["Edit", "Archive", "Invite user"]);
  // The admin manages clients, so Overview has no notice for them.
  await open(page, "/");
  await expect(notice(page)).toHaveCount(0);

  const own = await (await browser.newContext()).newPage();
  await signInAs(own, VIEWER);
  await expect(notice(own)).toHaveText(
    `${NAME} is paused. Orders keep arriving, but nothing ships until the warehouse team resumes the account.`,
  );
  expect(await seriousAxe(own)).toEqual([]);
  await row(own).click();
  const drawer = drawerOf(own);
  await expect(drawer.getByText("Paused")).toBeVisible();
  await expect(drawer.getByText("Stock control")).toBeVisible();
  await expect(drawer.getByText(STREET)).toBeVisible();
  await expect(drawer.getByText("Last sync: Never")).toBeVisible();
  // Read only: nothing but Close, and no setup list.
  await expect(drawer.getByRole("button")).toHaveText(["Close"]);
  await expect(drawer.getByRole("link")).toHaveCount(0);

  await openClient(page);
  await mainButton(page).click();
  await expect(page.getByText("Client resumed")).toBeVisible();
  await expect(mainButton(page)).toHaveText("Edit");
  await own.goto("/");
  await expect(row(own)).toContainText("Active");
  await expect(notice(own)).toHaveCount(0);
  await own.context().close();
});

test("an open order holds back an archive and the shipping switch, with the count", async ({
  page,
}) => {
  await addOrder();
  await signInAs(page, ADMIN);
  await openClient(page);
  await menu(page, "Archive");
  const ask = page.getByRole("alertdialog", { name: "Archive this client?" });
  await expect(ask).toContainText(
    "This client's users lose access at once. You can restore it later.",
  );
  await ask.getByRole("button", { name: "Archive client" }).click();
  await expect(ask.getByRole("alert")).toContainText("This client has 1 open order.");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(mainButton(page)).toHaveText("Edit");

  await mainButton(page).click();
  const form = page.getByRole("dialog", { name: "Edit client" });
  const shippingOnly = form.getByRole("switch", { name: "Shipping only" });
  await shippingOnly.click();
  await form.getByRole("button", { name: "Save client" }).click();
  await expect(form.getByText(/This client has 1 open order\./)).toBeVisible();
  await expect(shippingOnly).toBeFocused();

  await cancelOrders();
  await form.getByRole("button", { name: "Save client" }).click();
  await expect(form).toHaveCount(0);
  await expect(drawerOf(page).getByText("Shipping only")).toBeVisible();
});

test("an archive shuts the client's user out, and a restore lets them back in", async ({
  page,
  browser,
}) => {
  const own = await (await browser.newContext()).newPage();
  await signInAs(own, VIEWER);
  await expect(row(own)).toBeVisible();

  await signInAs(page, ADMIN);
  await openClient(page);
  await menu(page, "Archive");
  await page.getByRole("alertdialog").getByRole("button", { name: "Archive client" }).click();
  await expect(page.getByText("Client archived")).toBeVisible();
  // Restore only: no menu, no way to invite.
  await expect(mainButton(page)).toHaveText("Restore");
  await expect(drawerOf(page).getByRole("button", { name: "More actions" })).toHaveCount(0);
  await expect(drawerOf(page).getByRole("link", { name: "Invite user" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(row(page)).toHaveCount(0);

  await own.reload();
  await expect(table(own).getByText("No clients yet")).toBeVisible();
  expect(await call(own, "/api/v1/clients")).toMatchObject({ status: 200, body: { items: [] } });
  expect(await call(own, `/api/v1/clients/${client.id}`)).toEqual({
    status: 404,
    body: { code: "NOT_FOUND", message: "Client not found" },
  });

  await page.getByLabel("Status", { exact: true }).click();
  await page.getByRole("option", { name: "Archived" }).click();
  await expect(page).toHaveURL(/\?status=archived$/);
  await page.reload();
  await expect(page.getByLabel("Status", { exact: true })).toHaveText("Archived");
  await row(page).click();
  await mainButton(page).click();
  await expect(page.getByText("Client restored. It is paused until you resume it.")).toBeVisible();
  await expect(mainButton(page)).toHaveText("Resume");

  await own.reload();
  await expect(row(own)).toContainText("Paused");
  await expect(notice(own)).toContainText(`${NAME} is paused.`);
  await own.context().close();
});

test("the search and the filter live in the URL and survive a reload", async ({ page }) => {
  await signInAs(page, ADMIN);
  await open(page, "/stores");
  await expect(table(page).locator("[data-row-id]").nth(1)).toBeVisible();
  const search = page.getByLabel("Search", { exact: true });
  await search.fill("harb");
  await expect(page).toHaveURL(/\?q=harb$/);
  await expect(table(page).locator("[data-row-id]")).toHaveCount(1);
  await expect(row(page)).toBeVisible();
  await page.getByLabel("Status", { exact: true }).click();
  await page.getByRole("option", { name: "Paused" }).click();
  await expect(page).toHaveURL(/\?q=harb&status=paused$/);
  await page.reload();
  await expect(search).toHaveValue("harb");
  await expect(page.getByLabel("Status", { exact: true })).toHaveText("Paused");
  await expect(row(page)).toBeVisible();
  // A drawer opened over the filtered list keeps both when it closes.
  await row(page).click();
  await expect(drawerOf(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\?q=harb&status=paused$/);

  await page.getByLabel("Status", { exact: true }).click();
  await page.getByRole("option", { name: "Active" }).click();
  await expect(table(page).getByText("No client matches")).toBeVisible();
  await page.getByRole("button", { name: "Clear all" }).click();
  await expect(page).toHaveURL(/\/stores$/);
  await expect(search).toHaveValue("");
  await expect(table(page).locator("[data-row-id]").nth(1)).toBeVisible();
});

test("an empty list points to the one New client button", async ({ page }) => {
  await signInAs(page, ADMIN);
  await page.route("**/api/v1/clients?*", (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await open(page, "/stores");
  await expect(table(page).getByText("No clients yet")).toBeVisible();
  await expect(page.getByRole("button", { name: "New client" })).toHaveCount(1);
});

test("a command the server refuses says why, and the drawer shows what is true", async ({
  page,
}) => {
  await signInAs(page, ADMIN);
  await openClient(page);
  await expect(mainButton(page)).toHaveText("Resume");
  // Someone else resumes it first.
  expect((await call(page, `/api/v1/clients/${client.id}/resume`, {})).status).toBe(200);
  await mainButton(page).click();
  await expect(page.getByText("This client is now active, so this can't be done")).toBeVisible();
  await expect(mainButton(page)).toHaveText("Edit");
});

test("an edit is compared with the client as it was when the form opened", async ({ page }) => {
  await signInAs(page, ADMIN);
  await openClient(page);
  await mainButton(page).click();
  const form = page.getByRole("dialog", { name: "Edit client" });
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue(NAME);
  // While it is open, someone else renames the client and a read brings the new name.
  const rename = (name: string) =>
    page.evaluate(
      async ([id, n]) => {
        const res = await fetch(`/api/v1/clients/${id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: n }),
        });
        return res.status;
      },
      [client.id, name] as const,
    );
  expect(await rename("Renamed Elsewhere")).toBe(200);
  const read = page.waitForResponse((r) => r.url().endsWith(`/clients/${client.id}`) && r.ok());
  await page.evaluate(() => {
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
  });
  await read;
  await expect(page.locator("[data-slot=detail-drawer]")).toContainText("Renamed Elsewhere");
  await form.getByLabel("Company").fill("Harbor Inc");
  const sent = page.waitForRequest((r) => r.method() === "PATCH");
  await form.getByRole("button", { name: "Save client" }).click();
  // Only the person's own change: the old name must not undo the other one.
  expect(Object.keys((await sent).postDataJSON() as object)).toEqual(["returnAddress"]);
  await expect(form).toHaveCount(0);
  await expect(drawerOf(page, "Renamed Elsewhere")).toBeVisible();
  expect(await rename(NAME)).toBe(200);
});

test("after a save with no answer, putting the old value back still sends it", async ({ page }) => {
  await signInAs(page, ADMIN);
  await openClient(page);
  await mainButton(page).click();
  const form = page.getByRole("dialog", { name: "Edit client" });
  const name = form.getByLabel("Name", { exact: true });
  const url = `**/api/v1/clients/${client.id}`;
  const bodies: unknown[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  // The server saves the change; its answer never reaches the browser.
  await page.route(url, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    bodies.push(route.request().postDataJSON());
    if (bodies.length > 1) return route.continue();
    await held;
    await route.fetch();
    await route.abort("connectionreset");
  });
  await name.fill("Saved Unseen");
  await form.getByRole("button", { name: "Save client" }).click();
  // While it runs the fields take nothing.
  await expect(form.locator("[inert]")).toHaveCount(1);
  release();
  await expect(form.getByRole("alert")).toBeVisible();
  await expect(form.locator("[inert]")).toHaveCount(0);
  // The drawer behind shows what the server holds, and nothing was sent again by itself.
  await expect(page.locator("[data-slot=detail-drawer]")).toContainText("Saved Unseen");
  expect(bodies).toEqual([{ name: "Saved Unseen" }]);

  await name.fill(NAME);
  await form.getByRole("button", { name: "Save client" }).click();
  await expect(form).toHaveCount(0);
  expect(bodies).toEqual([{ name: "Saved Unseen" }, { name: NAME }]);
  await expect(drawerOf(page)).toBeVisible();
});

test("a new client's slow answer does not follow the person to another page", async ({ page }) => {
  await signInAs(page, ADMIN);
  await page.getByRole("link", { name: "Store management" }).click();
  await expect(page).toHaveURL(/\/stores$/);
  for (const [answer, says] of [
    ["created", "Client created"],
    ["refused", "This code is already used"],
  ] as const) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/v1/clients", async (route) => {
      await held;
      await route.continue();
    });
    await page.getByRole("button", { name: "New client" }).click();
    const form = page.getByRole("dialog", { name: "New client" });
    await form.getByLabel("Name").fill("Slow Answer Co");
    await form.getByLabel("Code").fill("SLOW");
    const sent = page.waitForRequest((r) => r.method() === "POST");
    await form.getByRole("button", { name: "Create client" }).click();
    await sent;
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
    release();
    await expect(page.getByText(says), answer).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe("/");
    await page.unroute("**/api/v1/clients");
    await page.goForward();
    await expect(page.getByRole("heading", { name: "Store management" })).toBeVisible();
  }
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 390]) {
    test(`no serious axe issue: list, drawer, menu, dialog and form, ${theme} at ${width} px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
      await signInAs(page, ADMIN);
      await open(page, "/stores?q=harbor");
      await expect(row(page)).toBeVisible();
      expect(await seriousAxe(page)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      const underName = row(page).locator("td").first().getByText(CODE, { exact: true });
      const inColumn = row(page).locator("td").nth(1).getByText(CODE, { exact: true });
      // On a phone the code is under the name and not repeated in its column.
      await expect(width === 390 ? underName : inColumn).toBeInViewport();
      await expect(width === 390 ? inColumn : underName).toBeHidden();

      await row(page).click();
      await expect(drawerOf(page).getByText(STREET)).toBeVisible();
      // The name shows once in the drawer.
      await expect(drawerOf(page).getByText(NAME, { exact: true })).toHaveCount(1);
      expect(await seriousAxe(page)).toEqual([]);
      await menu(page, "Archive");
      await expect(page.getByRole("alertdialog")).toBeVisible();
      expect(await seriousAxe(page)).toEqual([]);
      await page.getByRole("button", { name: "Cancel" }).click();

      await mainButton(page).click();
      const form = page.getByRole("dialog", { name: "Edit client" });
      await form.getByLabel("Name", { exact: true }).fill("");
      await form.getByRole("button", { name: "Save client" }).click();
      await expect(form.getByLabel("Name", { exact: true })).toBeFocused();
      expect(await seriousAxe(page)).toEqual([]);
      // The buttons stay in view however long the form is.
      await expect(form.getByRole("button", { name: "Save client" })).toBeInViewport();
    });
  }
}

test("every step left its audit row, with no name, address or phone (AC-18)", async ({ page }) => {
  await signInAs(page, ADMIN);
  const res = await call(page, `/api/v1/audit?limit=100&from=${encodeURIComponent(startedAt)}`);
  expect(res.status).toBe(200);
  const rows = (
    res.body.items as { action: string; clientId: string | null; details: object }[]
  ).filter((r) => r.clientId === client.id);
  const moves = rows.filter((r) => r.action === "client.status_changed").map((r) => r.details);
  expect(moves.reverse()).toEqual([
    { from: "onboarding", to: "active" },
    { from: "active", to: "paused" },
    { from: "paused", to: "active" },
    { from: "active", to: "archived" },
    { from: "archived", to: "paused" },
    { from: "paused", to: "active" },
  ]);
  const edits = rows.filter((r) => r.action === "client.updated").map((r) => r.details);
  expect(edits.filter((d) => "shippingOnly" in d)).toEqual([{ shippingOnly: true }]);
  expect(edits.length).toBeGreaterThanOrEqual(2);
  const raw = JSON.stringify(rows);
  for (const value of [FIRST_NAME, CODE, CONTACT, STREET, PHONE, "Austin", VIEWER]) {
    expect(raw, value).not.toContain(value);
  }
});
