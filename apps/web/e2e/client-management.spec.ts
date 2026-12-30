import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { seriousAxe } from "./axe";
import { acceptInvite, reconnectRefused, signInAs } from "./session";
import { readState } from "./stack";
import { ADMIN } from "./users";

// Spec 0015 AC-17, first half: the admin edits a client, activates, pauses, resumes,
// archives and restores it, while that client's own user sees the notice, loses the client
// and gets it back. Second half: that client's stores. Made up client, shops and user only.
test.describe.configure({ mode: "serial" });

const FIRST_NAME = "Harbor Goods";
const NAME = "Harbor Goods Co";
const CODE = "HARBOR";
const VIEWER = "harbor.viewer@example.com";
const PASSWORD = "harbor viewer long passphrase 4";
const CONTACT = "Harbor Returns Desk";
const STREET = "12 Pier Road";
const PHONE = "512-555-0142";
const client = { id: "" };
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
/** An open order, over the API: one made here with keys of its own could not be read there. */
async function addOrder(page: Page) {
  const status = await page.evaluate(async (clientId) => {
    const res = await fetch("/api/v1/orders", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
      body: JSON.stringify({
        clientId,
        shipTo: {},
        lines: [{ description: "Tee", quantity: 1 }],
        allowIncomplete: true,
      }),
    });
    return res.status;
  }, client.id);
  expect(status).toBe(201);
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
  // Invited counts at once, before the person accepts (owner, 26 Dec 2026).
  await page.reload();
  await expect(setup).toContainText("1 invited");
  await expect(setup.getByRole("link", { name: "Invite user" })).toHaveCount(0);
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
    previousReturnAddress: null,
  });
  await expect(page.getByText("Client saved")).toBeVisible();
  await expect(form).toHaveCount(0);
  const saved = drawerOf(page);
  await expect(saved.getByText("Austin, TX 78701")).toBeVisible();
  const setup = saved.getByRole("region", { name: "Setup" });
  await expect(setup).not.toContainText("Not added");
  // The setup list shows the address; the drawer does not show it again below.
  await expect(setup.getByText("Austin, TX 78701")).toBeVisible();
  await expect(saved.getByText("Return address", { exact: true })).toHaveCount(1);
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
  // The admin manages clients, so Overview has no notice for them; they see the system.
  await open(page, "/");
  await expect(notice(page)).toHaveCount(0);
  await expect(page.getByTestId("health")).toContainText("database: up");

  const own = await (await browser.newContext()).newPage();
  await signInAs(own, VIEWER);
  await expect(notice(own)).toHaveText(
    `${NAME} is paused. Orders keep arriving, but nothing ships until the warehouse team resumes the account.`,
  );
  // How the system is doing is for those who read the audit log (owner, 26 Dec 2026).
  await expect(own.getByTestId("health")).toHaveCount(0);
  expect(await seriousAxe(own)).toEqual([]);
  await row(own).click();
  const drawer = drawerOf(own);
  await expect(drawer.getByText("Paused")).toBeVisible();
  await expect(drawer.getByText("Stock control")).toBeVisible();
  await expect(drawer.getByText(STREET)).toBeVisible();
  // The manual store never syncs, so it says nothing about it.
  await expect(drawer.getByText("Last sync")).toHaveCount(0);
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
  await signInAs(page, ADMIN);
  await openClient(page);
  await addOrder(page);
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
  expect(await rename("Changed Elsewhere")).toBe(200);
  const read = page.waitForResponse((r) => r.url().endsWith(`/clients/${client.id}`) && r.ok());
  await page.evaluate(() => {
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
  });
  await read;
  await expect(page.locator("[data-slot=detail-drawer]")).toContainText("Changed Elsewhere");
  await form.getByLabel("Company").fill("Harbor Inc");
  const sent = page.waitForRequest((r) => r.method() === "PATCH");
  await form.getByRole("button", { name: "Save client" }).click();
  // Only the person's own change: the old name must not undo the other one.
  expect(Object.keys((await sent).postDataJSON() as object)).toEqual([
    "returnAddress",
    "previousReturnAddress",
  ]);
  await expect(form).toHaveCount(0);
  await expect(drawerOf(page, "Changed Elsewhere")).toBeVisible();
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

/** Holds the answers to `method` calls on `url`, with the server's work already done. */
async function hold(page: Page, url: string, method: string, lose = false) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let reached = () => {};
  const arrived = new Promise<void>((resolve) => (reached = resolve));
  await page.route(url, async (route) => {
    if (route.request().method() !== method) return route.fallback();
    const res = await route.fetch();
    reached();
    await held;
    if (lose) await route.abort("connectionreset");
    else await route.fulfill({ response: res });
  });
  return { release: () => release(), arrived };
}
const oneClient = () => `**/api/v1/clients/${client.id}`;
const editForm = (page: Page) => page.getByRole("dialog", { name: "Edit client" });

test("an address someone else changed is shown, and replaced only on purpose", async ({ page }) => {
  await signInAs(page, ADMIN);
  await openClient(page);
  await mainButton(page).click();
  const form = editForm(page);
  await form.getByLabel("Address line 1").fill("99 Mine Street");
  // Meanwhile another admin saves another street.
  const status = await page.evaluate(async (id) => {
    const now = (await (await fetch(`/api/v1/clients/${id}`)).json()) as {
      returnAddress: Record<string, string>;
    };
    const res = await fetch(`/api/v1/clients/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        returnAddress: { ...now.returnAddress, address1: "7 Their Street" },
        previousReturnAddress: now.returnAddress,
      }),
    });
    return res.status;
  }, client.id);
  expect(status).toBe(200);

  await form.getByRole("button", { name: "Save client" }).click();
  const note = form.getByRole("alert");
  await expect(note).toBeFocused();
  await expect(note).toContainText("Nothing was saved.");
  await expect(note).toContainText("7 Their Street");
  await expect(form.getByLabel("Address line 1")).toHaveValue("99 Mine Street");
  expect(await seriousAxe(page)).toEqual([]);
  const stored = async () =>
    ((await call(page, `/api/v1/clients/${client.id}`)).body.returnAddress as { address1: string })
      .address1;
  expect(await stored()).toBe("7 Their Street");

  // Having seen it, the person may still save their own.
  await form.getByLabel("Address line 1").fill(STREET);
  await form.getByRole("button", { name: "Save client" }).click();
  await expect(form).toHaveCount(0);
  expect(await stored()).toBe(STREET);
});

test("a form opened again still knows of a save with no answer, until the client is read", async ({
  page,
}) => {
  await signInAs(page, ADMIN);
  await openClient(page);
  await mainButton(page).click();
  const form = editForm(page);
  // The save lands and its answer is lost; from then on the client cannot be read.
  let down = true;
  const bodies: unknown[] = [];
  await page.route(oneClient(), async (route) => {
    if (route.request().method() === "GET")
      return down ? route.abort("connectionreset") : route.fallback();
    bodies.push(route.request().postDataJSON());
    const res = await route.fetch();
    if (bodies.length === 1) await route.abort("connectionreset");
    else await route.fulfill({ response: res });
  });
  await form.getByLabel("Name", { exact: true }).fill("Lost Goods");
  await form.getByRole("button", { name: "Save client" }).click();
  await expect(form.getByRole("alert")).toContainText("The client may not be saved.");
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toHaveCount(0);

  // The drawer still has the old name, so the form opens with it: saving must send it.
  await mainButton(page).click();
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue(NAME);
  await form.getByRole("button", { name: "Save client" }).click();
  await expect(form).toHaveCount(0);
  expect(bodies).toEqual([{ name: "Lost Goods" }, { name: NAME }]);

  // Read again: nothing is unclear any more, so an untouched form sends nothing.
  down = false;
  await openClient(page);
  await mainButton(page).click();
  await form.getByRole("button", { name: "Save client" }).click();
  await expect(form).toHaveCount(0);
  expect(bodies).toHaveLength(2);
});

test("a read that left before a save does not bring the old name back", async ({ page }) => {
  await signInAs(page, ADMIN);
  await openClient(page);
  await expect(drawerOf(page)).toBeVisible();
  const read = await hold(page, oneClient(), "GET");
  await page.evaluate(() => {
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
  });
  await read.arrived;
  await mainButton(page).click();
  const form = editForm(page);
  await form.getByLabel("Name", { exact: true }).fill("Harbor Newer");
  await form.getByRole("button", { name: "Save client" }).click();
  await expect(page.getByText("Client saved")).toBeVisible();
  read.release();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 300))));
  await expect(drawerOf(page, "Harbor Newer")).toBeVisible();
  await page.unroute(oneClient());
  await drawerOf(page, "Harbor Newer").getByRole("button", { name: "Edit" }).click();
  await form.getByLabel("Name", { exact: true }).fill(NAME);
  await form.getByRole("button", { name: "Save client" }).click();
  await expect(drawerOf(page)).toBeVisible();
});

test("an answer that comes after the drawer is gone is told in a toast", async ({ page }) => {
  await signInAs(page, ADMIN);
  await open(page, "/stores?q=harbor");
  // An edit refused, and one with no clear answer.
  for (const [lose, says] of [
    [false, "Client not saved. This client is archived"],
    [true, "The client may not be saved."],
  ] as const) {
    await row(page).click();
    await mainButton(page).click();
    await editForm(page).getByLabel("Name", { exact: true }).fill("Never Seen");
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(oneClient(), async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      await held;
      if (lose) return route.abort("connectionreset");
      await route.fulfill({
        status: 409,
        json: { code: "CLIENT_ARCHIVED", message: "This client is archived" },
      });
    });
    const sent = page.waitForRequest((q) => q.method() === "PATCH");
    await editForm(page).getByRole("button", { name: "Save client" }).click();
    await sent;
    await page.goBack();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    release();
    await expect(page.getByText(says)).toBeVisible();
    await page.unroute(oneClient());
  }
  // A pause refused: here for an open order, so nothing changes.
  await row(page).click();
  await menu(page, "Pause");
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(`${oneClient()}/pause`, async (route) => {
    await held;
    await route.fulfill({ status: 403, json: { code: "FORBIDDEN", message: "Not allowed" } });
  });
  const sent = page.waitForRequest(`${oneClient()}/pause`);
  await page.getByRole("button", { name: "Pause client" }).click();
  await sent;
  await page.goBack();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  release();
  await expect(page.getByText("Client not saved. Not allowed")).toBeVisible();
});

test("a pause whose answer was lost is not called a failure on the second press", async ({
  page,
}) => {
  await signInAs(page, ADMIN);
  await openClient(page);
  await menu(page, "Pause");
  let tries = 0;
  await page.route(`${oneClient()}/pause`, async (route) => {
    tries++;
    const res = await route.fetch(); // paused on the server
    if (tries === 1) await route.abort("connectionreset");
    else await route.fulfill({ response: res });
  });
  const ask = page.getByRole("alertdialog");
  await ask.getByRole("button", { name: "Pause client" }).click();
  await expect(ask.getByRole("alert")).toContainText("The client may not be saved.");
  await ask.getByRole("button", { name: "Pause client" }).click();
  await expect(page.getByText("Client paused")).toBeVisible();
  await expect(ask).toHaveCount(0);
  await expect(mainButton(page)).toHaveText("Resume");
  await mainButton(page).click();
  await expect(page.getByText("Client resumed")).toBeVisible();
});

test("a new client with no clear answer shows in the list, and its code is not called another's", async ({
  page,
}) => {
  await signInAs(page, ADMIN);
  await open(page, "/stores");
  let tries = 0;
  await page.route("**/api/v1/clients", async (route) => {
    const res = await route.fetch(); // created on the server
    if (++tries === 1) await route.abort("connectionreset");
    else await route.fulfill({ response: res });
  });
  await page.getByRole("button", { name: "New client" }).click();
  const form = page.getByRole("dialog", { name: "New client" });
  await form.getByLabel("Name").fill("Lost Answer Co");
  await form.getByLabel("Code").fill("LOSTAN");
  await form.getByRole("button", { name: "Create client" }).click();
  await expect(form.getByRole("alert")).toContainText("The client may not be saved.");
  await expect(page.locator("[data-row-id]", { hasText: "Lost Answer Co" })).toHaveCount(1);
  await form.getByRole("button", { name: "Create client" }).click();
  await expect(form.getByText(/maybe by the client you just tried to create/)).toBeVisible();
});

for (const [width, code] of [
  [1280, "CLEARW"],
  [390, "CLEARP"],
] as const) {
  test(`the "Client created" toast covers no action of the drawer at ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await signInAs(page, ADMIN);
    await open(page, "/stores");
    await page.getByRole("button", { name: "New client" }).click();
    const form = page.getByRole("dialog", { name: "New client" });
    const name = `Clear View ${width}`;
    await form.getByLabel("Name").fill(name);
    await form.getByLabel("Code").fill(code);
    await form.getByRole("button", { name: "Create client" }).click();

    const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Client created" });
    await expect(toast).toHaveCSS("opacity", "1"); // faded in
    const drawer = drawerOf(page, name);
    const invite = drawer.getByRole("link", { name: "Invite user" });
    // Seen as well as clickable: clicks pass through a toast over a drawer, so its place is measured.
    await expect(toast).toBeInViewport({ ratio: 1 });
    const box = (await toast.boundingBox())!;
    for (const part of [drawer.locator("footer"), drawer.locator("header"), invite]) {
      const { y, height } = (await part.boundingBox())!;
      expect(y + height <= box.y || y >= box.y + box.height).toBe(true);
    }
    expect(await seriousAxe(page)).toEqual([]);

    await invite.click({ timeout: 1_500 });
    await expect(page).toHaveURL(/\/users\/invites\?clientId=/);
  });
}

test.describe("the stores of a client", () => {
  const SHOP = "made-up-harbor.myshopify.com";
  const store = { id: "", name: "Harbor shop" };
  const stores = (page: Page) =>
    drawerOf(page).getByRole("list", { name: "Stores" }).getByRole("listitem");
  const line = (page: Page, name = store.name) =>
    stores(page).filter({ has: page.getByText(name, { exact: true }) });
  const actions = (page: Page, name = store.name) =>
    drawerOf(page).getByRole("button", {
      name: `Actions for ${name}${name === store.name ? `, ${SHOP}` : ""}`,
      exact: true,
    });
  const addButton = (page: Page) => drawerOf(page).getByRole("button", { name: "Add store" });
  const addForm = (page: Page) => page.getByRole("dialog", { name: "Add store" });
  const renameForm = (page: Page) => page.getByRole("dialog", { name: "Rename store" });
  const storeUrl = (rest = "") => `${oneClient()}/stores${rest}`;
  async function pick(page: Page, item: string, name = store.name) {
    await actions(page, name).click();
    await page.getByRole("menuitem", { name: item }).click();
  }
  async function items(page: Page, name = store.name) {
    await actions(page, name).click();
    const all = await page.getByRole("menuitem").allTextContents();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menuitem")).toHaveCount(0);
    return all;
  }
  /** No screen connects a store yet (feature 23), so the test does it in the database. */
  async function setStore(status: "active" | "disconnected", synced = false) {
    const db = new Client({ connectionString: databaseUrl() });
    await db.connect();
    try {
      await db.query(
        `update stores set status = $2, last_synced_at = case when $3 then timestamptz '2026-12-20T10:00:00Z' end
          where id = $1`,
        [store.id, status, synced],
      );
    } finally {
      await db.end();
    }
  }

  test("the admin adds a store, which is not connected yet", async ({ page }) => {
    await signInAs(page, ADMIN);
    await openClient(page);
    // The manual store can be renamed, and nothing else.
    expect(await items(page, "Manual and CSV")).toEqual(["Rename"]);
    await addButton(page).click();
    const form = addForm(page);
    await expect(form).toHaveAccessibleDescription(
      "You can connect it later. No orders come in until then.",
    );
    await expect(form.getByText("Shopify", { exact: true })).toBeVisible();
    let posts = 0;
    page.on("request", (r) => void (r.method() === "POST" && posts++));
    // An empty form names what is missing, and sends nothing.
    await form.getByRole("button", { name: "Add store" }).click();
    await expect(form.getByLabel("Name")).toBeFocused();
    await expect(form.getByLabel("Name")).toHaveAccessibleDescription("Enter a name.");
    await form.getByLabel("Name").fill(store.name);
    await form.getByLabel("Shop domain").fill("harbor.example");
    await form.getByRole("button", { name: "Add store" }).click();
    await expect(form.getByLabel("Shop domain")).toBeFocused();
    await expect(form.getByLabel("Shop domain")).toHaveAccessibleDescription(
      "yourshop.myshopify.com Enter the shop's address, ending in .myshopify.com.",
    );
    expect(posts).toBe(0);

    await form.getByLabel("Shop domain").fill(`https://${SHOP.toUpperCase()}/admin`);
    const answer = page.waitForResponse((r) => r.request().method() === "POST");
    await form.getByRole("button", { name: "Add store" }).click();
    const sent = await answer;
    expect(sent.request().postDataJSON()).toEqual({
      channel: "shopify",
      name: store.name,
      shopDomain: SHOP,
    });
    const saved = (await sent.json()) as { stores: { id: string }[] };
    store.id = saved.stores[1]!.id;
    await expect(page.getByText("Store added", { exact: true })).toBeVisible();
    await expect(form).toHaveCount(0);
    await expect(addButton(page)).toBeFocused();
    await expect(line(page)).toContainText(SHOP);
    await expect(line(page)).toContainText("Last sync: Never");
    await expect(line(page).locator("[data-slot=status-pill]")).toHaveText("Not connected");
    await expect(line(page).locator("[data-slot=status-pill]")).toHaveAttribute(
      "data-tone",
      "grey",
    );
    expect(await items(page)).toEqual(["Rename", "Archive"]);
  });

  test("a shop that is taken is said at its field, and what was typed stays", async ({ page }) => {
    await signInAs(page, ADMIN);
    const other = await call(page, "/api/v1/clients", { name: "Quay Goods", code: "QUAY" });
    const taken = await call(page, `/api/v1/clients/${String(other.body.id)}/stores`, {
      channel: "shopify",
      name: "Quay shop",
      shopDomain: "made-up-quay.myshopify.com",
    });
    expect(taken.status).toBe(201);
    await openClient(page);
    await addButton(page).click();
    const form = addForm(page);
    await form.getByLabel("Name").fill("Again");
    for (const [domain, says] of [
      [SHOP, "This shop is already on this client. Restore it from the list if it is archived."],
      ["made-up-quay.myshopify.com", "This shop is already linked to another client."],
    ] as const) {
      await form.getByLabel("Shop domain").fill(domain);
      await form.getByRole("button", { name: "Add store" }).click();
      await expect(form.getByText(says)).toBeVisible();
      await expect(form.getByLabel("Shop domain")).toBeFocused();
      await expect(form.getByLabel("Name")).toHaveValue("Again");
    }
    await form.getByRole("button", { name: "Cancel" }).click();
    await expect(form).toHaveCount(0);
    await expect(stores(page)).toHaveCount(2);
  });

  test("rename: the store and the manual store", async ({ page }) => {
    await signInAs(page, ADMIN);
    await openClient(page);
    await pick(page, "Rename");
    const form = renameForm(page);
    await expect(form.getByLabel("Name")).toHaveValue(store.name);
    await form.getByLabel("Name").fill(" ");
    await form.getByRole("button", { name: "Save store" }).click();
    await expect(form.getByLabel("Name")).toHaveAccessibleDescription("Enter a name.");
    store.name = "Harbor online";
    await form.getByLabel("Name").fill(store.name);
    await form.getByRole("button", { name: "Save store" }).click();
    await expect(page.getByText("Store saved", { exact: true })).toBeVisible();
    await expect(line(page)).toContainText(SHOP);
    await expect(actions(page)).toBeFocused();

    await pick(page, "Rename", "Manual and CSV");
    await form.getByLabel("Name").fill("By hand");
    await form.getByRole("button", { name: "Save store" }).click();
    // Its channel shows once its name no longer says it.
    await expect(line(page, "By hand")).toContainText("Manual and CSV");
    await pick(page, "Rename", "By hand");
    await form.getByLabel("Name").fill("Manual and CSV");
    await form.getByRole("button", { name: "Save store" }).click();
    await expect(line(page, "Manual and CSV")).toHaveCount(1);
  });

  test("a pause says what it stops; a resume acts at once", async ({ page }) => {
    await setStore("active", true);
    await signInAs(page, ADMIN);
    await openClient(page);
    expect(await items(page)).toEqual(["Rename", "Pause", "Archive"]);
    await pick(page, "Pause");
    const ask = page.getByRole("alertdialog", { name: `Pause ${store.name}?` });
    await expect(ask).toContainText(
      "Stops new orders from this store. Orders already here carry on, and orders placed meanwhile are fetched when you resume it.",
    );
    await ask.getByRole("button", { name: "Cancel" }).click();
    await expect(actions(page)).toBeFocused();
    await pick(page, "Pause");
    await ask.getByRole("button", { name: "Pause store" }).click();
    await expect(page.getByText("Store paused", { exact: true })).toBeVisible();
    await expect(line(page).locator("[data-slot=status-pill]")).toHaveText("Paused");
    // One store's pause is not the client's.
    await expect(mainButton(page)).toHaveText("Edit");
    expect(await items(page)).toEqual(["Rename", "Resume", "Archive"]);
    await pick(page, "Resume");
    await expect(page.getByText("Store resumed", { exact: true })).toBeVisible();
    await expect(line(page).locator("[data-slot=status-pill]")).toHaveText("Active");
  });

  test("an archive is refused with the count, then done; a restore must be connected again", async ({
    page,
  }) => {
    await signInAs(page, ADMIN);
    await openClient(page);
    await pick(page, "Archive");
    const ask = page.getByRole("alertdialog", { name: `Archive ${store.name}?` });
    await expect(ask).toContainText(
      "You can restore it later, and then it must be connected again.",
    );
    const archive = storeUrl(`/${store.id}/archive`);
    const refusal = "This store has 2 open orders. Finish or cancel every open order first.";
    await page.route(archive, (route) =>
      route.fulfill({
        status: 409,
        json: { code: "STORE_HAS_OPEN_ORDERS", message: refusal, details: { count: 2 } },
      }),
    );
    await ask.getByRole("button", { name: "Archive store" }).click();
    await expect(ask.getByRole("alert")).toHaveText(refusal);
    await page.unroute(archive);

    // The next one is saved and its answer lost: the second press finds it done.
    let tries = 0;
    await page.route(archive, async (route) => {
      const res = await route.fetch();
      if (++tries === 1) await route.abort("connectionreset");
      else await route.fulfill({ response: res });
    });
    await ask.getByRole("button", { name: "Archive store" }).click();
    await expect(ask.getByRole("alert")).toContainText("The store may not be archived.");
    await ask.getByRole("button", { name: "Archive store" }).click();
    await expect(page.getByText("Store archived", { exact: true })).toBeVisible();
    await expect(ask).toHaveCount(0);
    await expect(line(page).locator("[data-slot=status-pill]")).toHaveText("Archived");
    expect(await items(page)).toEqual(["Restore"]);
    await pick(page, "Restore");
    await expect(page.getByText("Store restored. It is not connected.")).toBeVisible();
    // It has synced before, so now it has lost its connection.
    await expect(line(page).locator("[data-slot=status-pill]")).toHaveText("Disconnected");
    await expect(line(page).locator("[data-slot=status-pill]")).toHaveAttribute("data-tone", "red");
    await expect(line(page)).toContainText("Last sync: Dec 20, 2026");
    await setStore("disconnected");
  });

  test("the client's own user sees the stores and no control", async ({ page }) => {
    await signInAs(page, VIEWER);
    await open(page, "/");
    await row(page).click();
    await expect(line(page)).toContainText(SHOP);
    await expect(line(page).locator("[data-slot=status-pill]")).toHaveText("Not connected");
    await expect(drawerOf(page).getByRole("button")).toHaveText(["Close"]);
  });

  test("an archived client's stores take nothing", async ({ page }) => {
    await signInAs(page, ADMIN);
    await page.route(oneClient(), async (route) => {
      const res = await route.fetch();
      await route.fulfill({
        response: res,
        json: { ...((await res.json()) as object), status: "archived" },
      });
    });
    await openClient(page);
    await expect(mainButton(page)).toHaveText("Restore");
    await expect(stores(page)).toHaveCount(2);
    await expect(addButton(page)).toHaveCount(0);
    await expect(drawerOf(page).getByRole("button", { name: /^Actions for/ })).toHaveCount(0);
  });

  test("a lost answer keeps the form; a second try that finds the store there has added it", async ({
    page,
  }) => {
    await signInAs(page, ADMIN);
    await openClient(page);
    await addButton(page).click();
    const form = addForm(page);
    await form.getByLabel("Name").fill("Lost shop");
    await form.getByLabel("Shop domain").fill("made-up-lost.myshopify.com");
    let tries = 0;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(storeUrl(), async (route) => {
      const res = await route.fetch(); // added on the server
      if (++tries === 1) {
        await held;
        await route.abort("connectionreset");
      } else await route.fulfill({ response: res });
    });
    await form.getByRole("button", { name: "Add store" }).click();
    // While it runs the fields take nothing and nothing closes the form.
    await expect(form.locator("[inert]")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(form).toBeVisible();
    release();
    await expect(form.getByRole("alert")).toContainText("The store may not be saved.");
    await expect(form.getByLabel("Name")).toHaveValue("Lost shop");
    await page.waitForTimeout(500);
    expect(tries).toBe(1); // nothing by itself
    // The drawer behind has read again, and shows it.
    await expect(page.locator("[data-slot=detail-drawer]")).toContainText("Lost shop");
    // Under another name it is not the store asked for, so the refusal stands.
    await form.getByLabel("Name").fill("Another name");
    await form.getByRole("button", { name: "Add store" }).click();
    await expect(form.getByText(/^This shop is already on this client\./)).toBeVisible();
    await form.getByLabel("Name").fill("Lost shop");
    await form.getByRole("button", { name: "Add store" }).click();
    await expect(page.getByText("Store added", { exact: true })).toBeVisible();
    await expect(form).toHaveCount(0);
    await expect(line(page, "Lost shop")).toHaveCount(1);
    expect(tries).toBe(3);
  });

  test("a shop that was there before an unclear try was not added by it", async ({ page }) => {
    await signInAs(page, ADMIN);
    await openClient(page);
    await addButton(page).click();
    const form = addForm(page);
    await form.getByLabel("Name").fill(store.name);
    await form.getByLabel("Shop domain").fill(SHOP);
    await page.route(storeUrl(), (route) => route.abort("connectionreset"));
    await form.getByRole("button", { name: "Add store" }).click();
    await expect(form.getByRole("alert")).toContainText("The store may not be saved.");
    await page.unroute(storeUrl());
    await form.getByRole("button", { name: "Add store" }).click();
    await expect(form.getByText(/^This shop is already on this client\./)).toBeVisible();
    await expect(page.getByText("Store added", { exact: true })).toHaveCount(0);
  });

  test("an archived store is listed last", async ({ page }) => {
    await signInAs(page, ADMIN);
    await openClient(page);
    const names = [/^Manual and CSV/, new RegExp(`^${store.name}`), /^Lost shop/];
    await expect(stores(page)).toHaveText(names);
    await pick(page, "Archive");
    await page.getByRole("button", { name: "Archive store" }).click();
    await expect(stores(page)).toHaveText([names[0]!, names[2]!, names[1]!]);
    await pick(page, "Restore");
    await expect(stores(page)).toHaveText(names);
  });

  test("an ended session after an unclear add makes no claim about it", async ({ page }) => {
    await signInAs(page, ADMIN);
    await openClient(page);
    await addButton(page).click();
    const form = addForm(page);
    await form.getByLabel("Name").fill("Never sent");
    await form.getByLabel("Shop domain").fill("made-up-never.myshopify.com");
    await page.route(storeUrl(), (route) => route.abort("connectionreset"));
    await form.getByRole("button", { name: "Add store" }).click();
    await expect(form.getByRole("alert")).toContainText("The store may not be saved.");
    await page.unroute(storeUrl());
    await page.context().clearCookies();
    await form.getByRole("button", { name: "Add store" }).click();
    await expect(form.getByRole("alert")).toHaveText(
      "Your session has ended. Sign in again in a new tab, then come back here and check what was saved before you send this again.",
    );
    await expect(form.getByLabel("Name")).toHaveValue("Never sent");
  });

  test("an answer that comes after Back is told in a toast", async ({ page }) => {
    await signInAs(page, ADMIN);
    await open(page, "/stores?q=harbor");
    await row(page).click();
    await pick(page, "Rename");
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(storeUrl(`/${store.id}`), async (route) => {
      await held;
      await route.fulfill({
        status: 409,
        json: { code: "STORE_ARCHIVED", message: "This store is archived" },
      });
    });
    await renameForm(page).getByLabel("Name").fill("Never Seen");
    const sent = page.waitForRequest((r) => r.method() === "PATCH");
    await renameForm(page).getByRole("button", { name: "Save store" }).click();
    await sent;
    await page.goBack();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    release();
    await expect(page.getByText("Store not saved. This store is archived")).toBeVisible();
    // Opened again, the drawer is there and the form is not.
    await row(page).click();
    await expect(line(page)).toBeVisible();
    await expect(renameForm(page)).toHaveCount(0);
  });

  test("a read that finds the client gone keeps the form and what was typed", async ({ page }) => {
    await signInAs(page, ADMIN);
    await openClient(page);
    await addButton(page).click();
    await addForm(page).getByLabel("Name").fill("Typed with care");
    await page.route(oneClient(), (route) =>
      route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Client not found" } }),
    );
    const read = page.waitForResponse(oneClient());
    await page.evaluate(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    await read;
    await expect(page.locator("[data-slot=detail-drawer]")).toContainText("Not available");
    await expect(addForm(page).getByLabel("Name")).toHaveValue("Typed with care");
  });

  for (const theme of ["light", "dark"] as const) {
    for (const width of [1280, 390]) {
      test(`no serious axe issue in the stores, forms and question, ${theme} at ${width} px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
        await signInAs(page, ADMIN);
        await openClient(page);
        const fits = async () => {
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(width);
          expect(await seriousAxe(page)).toEqual([]);
        };
        await line(page).scrollIntoViewIfNeeded();
        // The shop's domain is not cut, and the status and the menu are whole on the screen.
        const cut = (el: HTMLElement) => el.scrollWidth > el.clientWidth;
        expect(await line(page).getByText(SHOP).evaluate(cut)).toBe(false);
        const box = (await actions(page).boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        await fits();
        await actions(page).click();
        await expect(page.getByRole("menuitem")).toHaveCount(2);
        await fits();
        await page.getByRole("menuitem", { name: "Archive" }).click();
        await expect(page.getByRole("alertdialog")).toBeVisible();
        await fits();
        await page.getByRole("button", { name: "Cancel" }).click();
        await addButton(page).click();
        await addForm(page).getByRole("button", { name: "Add store" }).click();
        await expect(addForm(page).getByLabel("Name")).toBeFocused();
        await fits();
      });
    }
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
      // On a phone the code is under the name, and Code and Warehouse are left out.
      await expect(width === 390 ? underName : inColumn).toBeInViewport();
      await expect(width === 390 ? inColumn : underName).toBeHidden();
      await expect(table(page).getByRole("columnheader")).toHaveText(
        width === 390 ? ["Name", "Status"] : ["Name", "Code", "Warehouse", "Status"],
      );
      // So the status is whole on the screen, with no scrolling.
      const pill = (await row(page).locator("[data-slot=status-pill]").boundingBox())!;
      expect(pill.x + pill.width).toBeLessThanOrEqual(width);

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
    { from: "active", to: "paused" },
    { from: "paused", to: "active" },
  ]);
  const edits = rows.filter((r) => r.action === "client.updated").map((r) => r.details);
  expect(edits.filter((d) => "shippingOnly" in d)).toEqual([{ shippingOnly: true }]);
  expect(edits.length).toBeGreaterThanOrEqual(2);
  // The stores leave their own rows, by id and channel only.
  const own = (action: string) => rows.filter((r) => r.action === action).map((r) => r.details);
  expect(own("store.created")).toEqual([{ channel: "shopify" }, { channel: "shopify" }]);
  expect(own("store.updated")).toEqual([{}, {}, {}]);
  expect(own("store.status_changed").reverse()).toEqual([
    { from: "active", to: "paused" },
    { from: "paused", to: "active" },
    { from: "active", to: "archived" },
    { from: "archived", to: "disconnected" },
    { from: "disconnected", to: "archived" },
    { from: "archived", to: "disconnected" },
  ]);
  const raw = JSON.stringify(rows);
  for (const value of [FIRST_NAME, CODE, CONTACT, STREET, PHONE, "Austin", VIEWER, "myshopify"]) {
    expect(raw, value).not.toContain(value);
  }
});

for (const what of ["New client", "Edit client", "Add store"]) {
  test(`a reconnect on an ended session keeps the ${what} form and what was typed`, async ({
    page,
  }) => {
    await signInAs(page, ADMIN);
    await open(page, "/stores");
    const reads = ["/api/v1/me/context", "/api/v1/clients"];
    if (what === "New client") {
      await page.getByRole("button", { name: what }).click();
    } else {
      // Any client that can be edited: this file's own is archived or restored by now.
      const first = page.locator("[data-row-id]").first();
      reads.push(`/api/v1/clients/${await first.getAttribute("data-row-id")}`);
      await first.click();
      if (what === "Add store") {
        await page.getByRole("button", { name: what }).click();
      } else {
        await page.getByRole("button", { name: "More actions" }).click();
        await page.getByRole("menuitem", { name: "Edit" }).click();
      }
    }
    const typed = page.getByRole("dialog", { name: what }).getByLabel("Name", { exact: true });
    await typed.fill("Typed with care");
    await page.context().clearCookies();
    await reconnectRefused(page, reads);
    // Give a wrong redirect the time to happen, then look.
    await page.waitForTimeout(1_000);
    await expect(page).toHaveURL(/\/stores/);
    await expect(typed).toHaveValue("Typed with care");
    // Nothing is left to lose once it is closed.
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/sign-in$/);
  });
}
