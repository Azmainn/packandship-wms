import { readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { Client } from "pg";
import { seriousAxe } from "./axe";
import { acceptInvite, account, reconnectRefused, signInAs } from "./session";
import { readState } from "./stack";
import { ADMIN, OPERATOR } from "./users";

// Spec 0016 AC-22: the admin enters a complete order for client A and sees it under Ready to
// ship; one for B is checked for stock and waits for it, and one with gaps is saved after a warning, both
// under All orders with their reasons. The operator reads them, finance reads them masked, A's
// client admin sees only A's orders and enters one. Then a save under trouble (AC-19, AC-20). It makes its own two
// clients through the API and leaves the seeded ones alone. Made up people only.
test.describe.configure({ mode: "serial" });

const A = { id: "", code: "MAPLE", name: "Maple Orders" };
const B = { id: "", code: "BIRCH", name: "Birch Orders" };
const TEE = { code: "MAP-TEE", name: "Maple tee" };
const MUG = { code: "MAP-MUG", name: "Maple mug" };
const LAMP = { code: "BIR-LAMP", name: "Birch lamp" };
const CLIENT_ADMIN_A = "maple.admin@example.com";
const FINANCE = "maple.finance@example.com";
const PASSWORD = "maple orders long passphrase 8";
/** No other test uses these words, so the API's log can be searched for them. */
const JANE = {
  Name: "Jane Quillfeather",
  "Address line 1": "1 Zebulon Street",
  City: "Austin",
  ZIP: "78701",
};
const PRIVATE = /quillfeather|zebulon/i;

const ORDERS = "**/api/v1/orders";
interface OrderJson {
  firstLine: { title: string };
  shipTo: { name: string };
  placedAt: string;
}
/** The cells of a row that say something of the order: not the one with the checkbox. */
const CELL = "td:not(:has([role=checkbox]))";
const table = (page: Page) => page.getByRole("table", { name: "Orders" });
const rows = (page: Page) => table(page).locator("[data-row-id]");
/** On All orders a warehouse role also sees the orders of other specs' clients. */
const ourRows = (page: Page) => rows(page).filter({ hasText: new RegExp(`${A.name}|${B.name}`) });
const form = (page: Page) => page.getByRole("dialog", { name: "New order" });
/** What the form says about an order that can't ship yet. */
const warningOf = (page: Page) => form(page).locator("[data-slot=order-warning]");
const switcher = (page: Page) => page.locator("[data-slot=sidebar] [data-slot=client-switcher]");
async function pickClient(page: Page, name: string) {
  await switcher(page).click();
  await page.getByRole("menuitem", { name }).click();
  await expect(switcher(page)).toContainText(name);
}
/** Runs one statement on the run's own database, for what no screen can do. */
async function sql(text: string, params: string[] = []) {
  const { baseUrl, dbName } = readState();
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  const db = new Client({ connectionString: url.toString() });
  await db.connect();
  try {
    return (await db.query<Record<string, string>>(text, params)).rows;
  } finally {
    await db.end();
  }
}
const createButton = (page: Page) => form(page).getByRole("button", { name: "Create order" });
/** "View" has opened the order itself, over All orders (spec 0018). Closes it again. */
async function drawerOf(page: Page, number: RegExp | string) {
  await expect(page).toHaveURL(/\/orders\?tab=all&order=[0-9a-f-]{36}$/);
  const drawer = page.locator("[data-slot=detail-drawer]");
  await expect(drawer.getByRole("heading", { level: 2 })).toHaveText(number);
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(page).toHaveURL(/\/orders\?tab=all$/);
}
/** The toast that names an order, as text. */
const toastOf = (page: Page, text: RegExp | string) =>
  page.locator("[data-sonner-toast]").filter({ hasText: text });

/** Texts that stick out of their own cell, and so into the next one. */
const overflowing = (page: Page) =>
  table(page).evaluate((el) =>
    [...el.querySelectorAll("tbody td")].flatMap((cell) => {
      if (cell.clientWidth === 0) return []; // a column left out at this width
      const edge =
        cell.getBoundingClientRect().right - parseFloat(getComputedStyle(cell).paddingRight);
      return [...cell.querySelectorAll("*")]
        .filter((part) => part.getBoundingClientRect().right > edge + 1)
        .map((part) => part.textContent);
    }),
  );

async function openOrders(page: Page, email: string) {
  await signInAs(page, email);
  await page.goto("/orders");
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
  await expect(table(page)).not.toHaveAttribute("aria-busy", "true");
}

/** A JSON call from the page's own session, as the browser's code would make it. */
async function call(page: Page, method: string, path: string, body?: object) {
  const res = await page.evaluate(
    async ([m, p, b]) => {
      const r = await fetch(p, {
        method: m,
        headers: { "content-type": "application/json" },
        body: b,
      });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    },
    [method, path, body ? JSON.stringify(body) : null] as const,
  );
  expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
  return res.body;
}

/** Ends the session of this browser, as 12 hours or a sign out in another tab would. */
const endSession = (page: Page) => page.context().clearCookies();
/** What signing in again in a new tab does for this one. */
const signInAgain = (page: Page) => page.context().addCookies(account(ADMIN).cookies);
/** The person comes back to this tab. */
const comeBack = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));

async function chooseClient(page: Page, name: string) {
  await form(page).getByRole("combobox", { name: "Client" }).click();
  await page.getByRole("combobox", { name: "Search clients" }).fill(name);
  await page.getByRole("option", { name }).click();
}
async function addProduct(page: Page, search: string, name: string) {
  await form(page).getByRole("button", { name: "Add product" }).click();
  await page.getByRole("combobox", { name: "Search products" }).fill(search);
  await page.getByRole("option", { name }).click();
  await expect(form(page).getByLabel(`Quantity of ${name}`)).toHaveValue("1");
}
/** Adds a line for something the catalog does not hold. */
async function describeProduct(page: Page, text: string) {
  await form(page).getByRole("button", { name: "Add product" }).click();
  await page.getByRole("combobox", { name: "Search products" }).fill(text);
  await page.getByRole("option", { name: `Use “${text}” as a description` }).click();
  await expect(form(page).getByLabel(`Quantity of ${text}`)).toHaveValue("1");
}
async function fillAddress(page: Page) {
  for (const [label, text] of Object.entries(JANE)) {
    await form(page).getByLabel(label, { exact: true }).fill(text);
  }
  await form(page).getByRole("combobox", { name: "State" }).click();
  await page.getByRole("combobox", { name: "Search states" }).fill("tex");
  await page.getByRole("option", { name: "Texas (TX)" }).click();
  // Focus comes back a moment later, and would take a key meant for the next field.
  await expect(form(page).getByRole("combobox", { name: "State" })).toBeFocused();
}
/** The open form with a complete order for client A, not sent yet. */
async function completeForm(page: Page) {
  await page.getByRole("button", { name: "New order" }).click();
  await chooseClient(page, A.name);
  await addProduct(page, TEE.code, TEE.name);
  await fillAddress(page);
}

test("setup: two clients with products, and their people", async ({ page, browser }) => {
  await signInAs(page, ADMIN);
  for (const [client, products, shippingOnly] of [
    [A, [TEE, MUG], true],
    [B, [LAMP], false],
  ] as const) {
    const { code, name } = client;
    client.id = String((await call(page, "POST", "/api/v1/clients", { code, name })).id);
    await call(page, "POST", `/api/v1/clients/${client.id}/activate`);
    // Before its first order: the switch is refused while one is open (spec 0015 AC-3).
    if (shippingOnly) await call(page, "PATCH", `/api/v1/clients/${client.id}`, { shippingOnly });
    for (const product of products) {
      await call(page, "POST", "/api/v1/skus", {
        clientId: client.id,
        sku: product.code,
        name: product.name,
        weightOz: 10,
      });
    }
  }
  const invited = { name: "Maple Person" };
  await call(page, "POST", "/api/v1/invites", {
    ...invited,
    email: CLIENT_ADMIN_A,
    role: "client_admin",
    clientIds: [A.id],
  });
  await call(page, "POST", "/api/v1/invites", { ...invited, email: FINANCE, role: "finance" });
  for (const email of [CLIENT_ADMIN_A, FINANCE]) {
    const context = await browser.newContext();
    await acceptInvite(await context.newPage(), email, PASSWORD, { needsTwoFactor: true });
    await context.close();
  }
});

test("before the first order the list says so, and an empty form names what is missing", async ({
  page,
}) => {
  await openOrders(page, ADMIN);
  await expect(page.getByRole("link", { name: "Ready to ship" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(table(page).getByText("No orders are ready to ship")).toBeVisible();
  let posts = 0;
  page.on("request", (r) => void (r.method() === "POST" && posts++));
  await page.getByRole("button", { name: "New order" }).click();
  const dialog = form(page);
  await expect(dialog.getByRole("button", { name: "Add product" })).toBeDisabled();
  await expect(dialog.getByText("Choose a client first.")).toBeVisible();
  await createButton(page).click();
  for (const text of [
    "Choose a client.",
    "Name or company is missing",
    "Street address is missing",
    "City is missing",
    "State is missing",
    "ZIP code is missing",
  ]) {
    await expect(dialog.getByText(text, { exact: true })).toBeVisible();
  }
  await expect(dialog.getByRole("combobox", { name: "Client" })).toBeFocused();
  // A company is a name too, and a fixed field loses its error.
  await dialog.getByLabel("Company").fill("Quillfeather Works");
  await expect(dialog.getByText("Name or company is missing")).toHaveCount(0);
  expect(posts).toBe(0);
});

test("the admin enters a complete order for A and sees it under Ready to ship", async ({
  page,
}) => {
  await openOrders(page, ADMIN);
  await page.getByRole("button", { name: "New order" }).click();
  const dialog = form(page);
  await chooseClient(page, A.name);
  await addProduct(page, "maple t", TEE.name);

  // The client is fixed while a product of its catalog is on the order.
  await expect(dialog.getByRole("combobox", { name: "Client" })).toBeDisabled();
  await expect(dialog.getByText(/remove its products from this order first/)).toBeVisible();
  await dialog.getByRole("button", { name: `Remove ${TEE.name}` }).click();
  await expect(dialog.getByRole("button", { name: "Add product" })).toBeFocused();
  await expect(dialog.getByRole("combobox", { name: "Client" })).toBeEnabled();
  await addProduct(page, TEE.code, TEE.name);

  // A product on the order is not offered again, and another client's never is.
  await dialog.getByRole("button", { name: "Add product" }).click();
  await expect(page.getByRole("option")).toHaveText([new RegExp(MUG.name)]);
  await page.getByRole("option", { name: MUG.name }).click();

  await dialog.getByLabel(`Quantity of ${TEE.name}`).fill("0");
  await fillAddress(page);
  await createButton(page).click();
  await expect(dialog.getByText("Enter a whole number from 1 to 100,000.")).toBeVisible();
  await expect(dialog.getByLabel(`Quantity of ${TEE.name}`)).toBeFocused();
  await dialog.getByLabel(`Quantity of ${TEE.name}`).fill("2");
  const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/orders"));
  await createButton(page).click();
  const request = await sent;
  expect(request.headers()["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
  expect(Object.keys(request.postDataJSON() as object).sort()).toEqual([
    "allowIncomplete",
    "clientId",
    "lines",
    "shipTo",
  ]);

  await expect(toastOf(page, /^Order PS-\d{6} is ready to ship\.View$/)).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/orders$/);
  const row = rows(page).first();
  await expect(rows(page)).toHaveCount(1);
  await expect(row.locator(CELL)).toHaveText([
    /^PS-\d{6}now · 3 units$/,
    /^Maple tee × 2\+1 more1 lb 14 oz$/,
    /^Jane QuillfeatherAustin, TX$/,
    /^Maple OrdersManual and CSV$/,
  ]);
  await expect(table(page).getByRole("columnheader")).toHaveText([
    "", // The checkbox: an admin may hold orders in bulk (spec 0023 AC-10).
    "Order",
    "Item",
    "Ship to",
    "Store",
  ]);
  // The order's cell is the one link, to its drawer (spec 0018).
  await expect(row.getByRole("link")).toHaveText(/^PS-\d{6}/);
});

test("an order for B is checked for stock: the toast says so, then why it waits", async ({
  page,
}) => {
  await openOrders(page, ADMIN);
  await page.getByRole("button", { name: "New order" }).click();
  await chooseClient(page, B.name);
  await addProduct(page, LAMP.code, LAMP.name);
  await fillAddress(page);
  await createButton(page).click();
  const toast = toastOf(page, /^Order PS-\d{6} /);
  await expect(toast).toHaveText(/ saved\. Checking stock\.View$/);
  await expect(rows(page)).toHaveCount(1);
  // The worker answers a moment later (spec 0021): B has none on the shelf. The same toast says
  // so, and the list reads again by itself.
  await expect(toast).toHaveText(/ saved\. It waits in Awaiting stock: Not enough stock\.View$/, {
    timeout: 30_000,
  });
  await expect(toast).toHaveCount(1);
  await page.getByRole("link", { name: "All orders" }).click();
  await expect(rows(page).first()).toContainText("Not enough stock");
});

test("an order with gaps is saved after a warning, and waits under All orders", async ({
  page,
}) => {
  await openOrders(page, ADMIN);
  const bodies: Record<string, unknown>[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST") bodies.push(r.postDataJSON() as Record<string, unknown>);
  });
  await page.getByRole("button", { name: "New order" }).click();
  const dialog = form(page);
  await chooseClient(page, B.name);
  await describeProduct(page, "Hand painted sign");
  // A described line belongs to no catalog, so the client can still change.
  await chooseClient(page, A.name);
  await expect(dialog.getByText("Not in catalog", { exact: true })).toBeVisible();
  await fillAddress(page);
  await dialog.getByLabel("ZIP").fill("");
  const anyway = dialog.getByRole("button", { name: "Save anyway" });
  await expect(anyway).toHaveCount(0);

  // A rule no order may break: shown at its field, and nothing to save.
  await dialog.getByLabel("Quantity of Hand painted sign").fill("0");
  await createButton(page).click();
  await expect(dialog.getByText("Enter a whole number from 1 to 100,000.")).toBeVisible();
  await expect(anyway).toHaveCount(0);

  await dialog.getByLabel("Quantity of Hand painted sign").fill("2");
  await createButton(page).click();
  const warning = warningOf(page);
  await expect(warning).toContainText(
    "This order can't ship yet: Address incomplete, Product not matched",
  );
  await expect(warning).toContainText("You can complete it later from the order.");
  // An order can be cancelled now, so the warning says no more that it can't (spec 0023 AC-12).
  await expect(warning).not.toContainText("cancelled");
  await expect(dialog.getByText("ZIP code is missing")).toBeVisible();
  await expect(dialog.getByText(/Can't ship until it is matched/)).toBeVisible();
  // The line comes before the address, so it takes focus, with its message in view.
  await expect(dialog.getByLabel("Quantity of Hand painted sign")).toBeFocused();
  await expect(dialog.getByText(/Can't ship until it is matched/)).toBeInViewport({ ratio: 1 });
  // Read out as it appears, and not again for every thing that is typed.
  await expect(dialog.getByRole("alert")).toHaveCount(1);
  // It follows what is typed: one gap closed is one reason less.
  await dialog.getByLabel("ZIP").fill("78701");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(warning).toContainText("This order can't ship yet: Product not matched");
  await dialog.getByLabel("ZIP").fill("");
  expect(bodies).toHaveLength(0);

  await anyway.click();
  const toast = toastOf(page, /saved as incomplete/);
  await expect(toast).toHaveText(
    /^Order PS-\d{6} saved as incomplete\. It waits in New: Address incomplete, Product not matched\.View$/,
  );
  await expect(dialog).toHaveCount(0);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({
    allowIncomplete: true,
    lines: [{ description: "Hand painted sign", quantity: 2 }],
  });
  // The page does not change by itself; the toast leads there.
  await expect(page).toHaveURL(/\/orders$/);
  await expect(rows(page)).toHaveCount(1);
  const saved = /PS-\d{6}/.exec((await toast.textContent()) ?? "")![0];
  await toast.getByRole("button", { name: "View" }).click();
  await drawerOf(page, saved);
  await expect(page.getByRole("link", { name: "All orders" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(table(page).getByRole("columnheader")).toHaveText([
    "", // The checkbox: an admin may hold orders in bulk (spec 0023 AC-10).
    "Order",
    "Status",
    "Item",
    "Ship to",
    "Store",
  ]);
  await expect(ourRows(page)).toHaveCount(3);
  await expect(rows(page).nth(0).locator(CELL)).toHaveText([
    /^PS-\d{6}.* · 2 units$/,
    /^NewAddress incomplete \+1$/,
    /^Hand painted sign × 2Not in catalog$/,
    /^Jane QuillfeatherAustin, TX$/,
    /^Maple OrdersManual and CSV$/,
  ]);
  await expect(
    rows(page)
      .nth(0)
      .getByTitle(/^Address incomplete, Product not matched$/),
  ).toBeVisible();
  await expect(rows(page).nth(1).locator(CELL).nth(1)).toHaveText("Awaiting stockNot enough stock");
  await expect(rows(page).nth(2).locator(CELL).nth(1)).toHaveText("Ready to ship");
});

test("Save anyway goes away once the order can ship, and a new gap warns again", async ({
  page,
}) => {
  await openOrders(page, ADMIN);
  await completeForm(page);
  const dialog = form(page);
  const anyway = dialog.getByRole("button", { name: "Save anyway" });
  await dialog.getByLabel("City").fill("");
  await createButton(page).click();
  await expect(anyway).toBeVisible();
  await dialog.getByLabel("City").fill("Austin");
  await expect(anyway).toHaveCount(0);
  await dialog.getByLabel("City").fill("");
  await expect(anyway).toHaveCount(0);
  await createButton(page).click();
  await expect(anyway).toBeVisible();
  // Without a client's product or a line it can't be saved at all, so there is no such offer.
  await dialog.getByRole("button", { name: `Remove ${TEE.name}` }).click();
  await expect(anyway).toHaveCount(0);
});

test("a product already on the order says so, and is not described beside itself", async ({
  page,
}) => {
  await openOrders(page, ADMIN);
  await page.getByRole("button", { name: "New order" }).click();
  await chooseClient(page, A.name);
  await addProduct(page, TEE.code, TEE.name);
  await form(page).getByRole("button", { name: "Add product" }).click();
  const search = page.getByRole("combobox", { name: "Search products" });
  await search.fill(TEE.code.toLowerCase());
  await expect(page.getByText("Already on this order.")).toBeVisible();
  await expect(page.getByRole("option")).toHaveCount(0);
  await search.press("Enter");
  await expect(search).toBeVisible();

  // Nor after a search that failed: the catalog may well hold it.
  await page.route("**/api/v1/skus?*", (route) =>
    route.fulfill({ status: 500, json: { code: "INTERNAL_ERROR", message: "No search today." } }),
  );
  await search.fill("maple something");
  await expect(page.getByText("No search today.")).toBeVisible();
  await expect(page.getByRole("option")).toHaveCount(0);
});

test("two lines described the same are told apart", async ({ page }) => {
  await openOrders(page, ADMIN);
  await page.getByRole("button", { name: "New order" }).click();
  await chooseClient(page, A.name);
  await describeProduct(page, "Sample");
  await form(page).getByRole("button", { name: "Add product" }).click();
  await page.getByRole("combobox", { name: "Search products" }).fill("Sample");
  await page.getByRole("option", { name: /as a description/ }).click();
  await form(page).getByRole("button", { name: "Remove Sample, line 2" }).click();
  await expect(form(page).getByLabel("Quantity of Sample", { exact: true })).toBeVisible();
});

test("an order with no address and no product is kept, and says so", async ({ page }) => {
  await openOrders(page, ADMIN);
  await page.getByRole("button", { name: "New order" }).click();
  await chooseClient(page, A.name);
  await describeProduct(page, "Something blue");
  await createButton(page).click();
  await form(page).getByRole("button", { name: "Save anyway" }).click();
  await expect(toastOf(page, /saved as incomplete/)).toBeVisible();
  await page.getByRole("link", { name: "All orders" }).click();
  await expect(rows(page).first().locator(CELL).nth(3)).toHaveText("No address");
});

test("the sidebar's client narrows the list, and a new order starts on it", async ({ page }) => {
  await openOrders(page, ADMIN);
  await page.locator("[data-slot=sidebar] [data-slot=client-switcher]").click();
  await page.getByRole("menuitem", { name: B.name }).click();
  await expect(table(page).getByText("No orders are ready to ship")).toBeVisible();
  await page.getByRole("button", { name: "New order" }).click();
  await expect(form(page).getByRole("combobox", { name: "Client" })).toContainText(B.name);
  await page.keyboard.press("Escape");
  // The empty list leads to where B's order waits, still narrowed to B.
  await table(page).getByRole("link", { name: "Open All orders" }).click();
  await expect(page).toHaveURL(/\/orders\?tab=all$/);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("Not enough stock");
});

test("the operator sees the order and no New order; finance sees a masked name", async ({
  page,
  browser,
}) => {
  await openOrders(page, OPERATOR);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("Jane Quillfeather");
  await expect(page.getByText("Shown in part")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New order" })).toHaveCount(0);
  await page.goto("/orders?tab=all");
  await expect(ourRows(page)).toHaveCount(4);
  await expect(page.getByRole("button", { name: "New order" })).toHaveCount(0);
  const context = await browser.newContext();
  const finance = await context.newPage();
  await openOrders(finance, FINANCE);
  await expect(rows(finance).first()).toContainText("J. Q***");
  await finance.getByRole("link", { name: "All orders" }).click();
  await expect(ourRows(finance)).toHaveCount(4);
  await expect(ourRows(finance).filter({ hasText: "J. Q***" })).toHaveCount(3);
  // Said where there is an address to show in part, on the list and in the drawer.
  await expect(ourRows(finance).filter({ hasText: "Shown in part" })).toHaveCount(3);
  await ourRows(finance).filter({ hasText: "J. Q***" }).first().getByRole("link").first().click();
  await expect(finance.getByRole("dialog").getByText("Shown in part")).toBeVisible();
  await finance.keyboard.press("Escape");
  await expect(finance.getByText("Quillfeather")).toHaveCount(0);
  await expect(finance.getByRole("button", { name: "New order" })).toHaveCount(0);
  await context.close();
});

test("A's client admin sees A's orders only, and enters one", async ({ page }) => {
  await openOrders(page, CLIENT_ADMIN_A);
  await expect(rows(page)).toHaveCount(1);
  // One client, so its name is not said again on every row.
  await expect(rows(page).first().locator(CELL).last()).toHaveText("Manual and CSV");
  await page.getByRole("button", { name: "New order" }).click();
  await expect(form(page).getByRole("combobox", { name: "Client" })).toHaveCount(0);
  await expect(form(page).getByText(A.name, { exact: true })).toBeVisible();
  await addProduct(page, MUG.code, MUG.name);
  await fillAddress(page);
  await createButton(page).click();
  await expect(toastOf(page, /is ready to ship\.View$/)).toBeVisible();
  await expect(rows(page)).toHaveCount(2);
  // Oldest first (spec 0020), so the new one is at the end.
  await expect(rows(page).last()).toContainText(MUG.name);
  // All orders is A's only too: B's waiting one is not there.
  await page.getByRole("link", { name: "All orders" }).click();
  await expect(rows(page)).toHaveCount(4);
  await expect(table(page).getByText("Not enough stock")).toHaveCount(0);
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 390]) {
    test(`list and form, ${theme} at ${width} px: no serious axe issue`, async ({
      page,
    }, testInfo) => {
      const dir = process.env.E2E_SCREENSHOT_DIR ?? testInfo.outputPath();
      const save = (name: string) =>
        page.screenshot({
          path: `${dir}/orders-${name}-${width}-${theme}.png`,
          animations: "disabled",
        });
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
      await openOrders(page, ADMIN);
      await expect(rows(page)).toHaveCount(2);
      expect(await seriousAxe(page)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      await save("list");
      // On a phone the photo and the store are left out, so the rest is there without a scroll.
      const scroller = table(page).locator("..");
      expect(await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const store = table(page).getByRole("columnheader", { name: "Store" });
      const photo = rows(page).first().locator("[data-slot=product-photo]");
      for (const part of [store, photo]) await expect(part).toBeVisible({ visible: width > 390 });
      for (const text of [JANE.Name, MUG.name]) {
        const whole = rows(page).last().getByText(text, { exact: true });
        expect(await whole.evaluate((el) => el.scrollWidth <= el.clientWidth), text).toBe(true);
      }
      // On a phone the second part of a cell sits under the first, else beside it.
      const cell = rows(page).first().locator(CELL).first();
      const number = (await cell.getByText(/^PS-/).boundingBox())!;
      const units = (await cell.getByText(/unit/).boundingBox())!;
      if (width === 390) expect(units.y).toBeGreaterThanOrEqual(number.y + number.height - 1);
      else expect(units.x).toBeGreaterThan(number.x + number.width);

      await completeForm(page);
      await form(page).getByLabel(`Quantity of ${TEE.name}`).scrollIntoViewIfNeeded();
      await save("form");
      await form(page).getByLabel("ZIP").fill("7870");
      await createButton(page).click();
      await expect(form(page).getByLabel("ZIP")).toBeFocused();
      // Its message too is really on screen, not behind the buttons.
      const message = (await form(page)
        .getByText("Enter a 5 digit ZIP, or ZIP+4", { exact: true })
        .boundingBox())!;
      const buttons = (await createButton(page).boundingBox())!;
      expect(message.y + message.height).toBeLessThan(buttons.y);
      expect(await seriousAxe(page)).toEqual([]);
      await expect(createButton(page)).toBeInViewport();
      await save("form-error");
      await form(page).getByRole("button", { name: "Add product" }).click();
      await expect(page.getByRole("option", { name: MUG.name })).toBeVisible();
      expect(await seriousAxe(page)).toEqual([]);
      await save("picker");
    });
  }
}

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 390]) {
    test(`waiting orders, ${theme} at ${width} px: no serious axe issue`, async ({
      page,
    }, testInfo) => {
      const dir = process.env.E2E_SCREENSHOT_DIR ?? testInfo.outputPath();
      const save = async (name: string) => {
        expect(await seriousAxe(page), name).toEqual([]);
        await page.screenshot({
          path: `${dir}/orders2-${name}-${width}-${theme}.png`,
          animations: "disabled",
        });
      };
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
      await openOrders(page, ADMIN);
      await page.getByRole("link", { name: "All orders" }).click();
      await expect(rows(page)).not.toHaveCount(0);
      const scroller = table(page).locator("..");
      expect(await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await overflowing(page)).toEqual([]);
      // On a phone the address and the store make room for the status and its reason.
      for (const name of ["Ship to", "Store"]) {
        await expect(table(page).getByRole("columnheader", { name })).toBeVisible({
          visible: width > 390,
        });
      }
      await expect(table(page).getByText("Address incomplete +1").first()).toBeInViewport();
      await save("all");

      await page.getByRole("button", { name: "New order" }).click();
      await chooseClient(page, A.name);
      await form(page).getByRole("button", { name: "Add product" }).click();
      await page.getByRole("combobox", { name: "Search products" }).fill("maple tote");
      await expect(page.getByRole("option", { name: /as a description/ })).toBeVisible();
      await save("picker");
      await page.getByRole("option", { name: /as a description/ }).click();
      await addProduct(page, TEE.code, TEE.name);
      await fillAddress(page);
      await form(page).getByLabel("ZIP").fill("");
      await createButton(page).click();
      const buttons = ["Create order", "Save anyway", "Cancel"].map((name) =>
        form(page).getByRole("button", { name }),
      );
      for (const button of buttons) await expect(button).toBeInViewport({ ratio: 1 });
      // The line comes first; the address says its own further down.
      await expect(form(page).getByLabel("Quantity of maple tote")).toBeFocused();
      await save("warning");
      await form(page).getByText("ZIP code is missing").scrollIntoViewIfNeeded();
      await save("warning-address");
      await form(page).getByRole("button", { name: "Save anyway" }).click();
      const toast = toastOf(page, /saved as incomplete/);
      await expect(toast).toHaveCSS("opacity", "1"); // faded in
      await save("toast");

      await page.route("**/api/v1/orders?*", (route) =>
        route.fulfill({ json: { items: [], nextCursor: null } }),
      );
      await page.goto("/orders");
      await expect(table(page).getByText("No orders are ready to ship")).toBeVisible();
      await save("ready-empty");
      await page.goto("/orders?tab=all");
      await expect(table(page).getByText("No orders yet")).toBeVisible();
      await save("all-empty");
    });
  }
}

test("the list of states scrolls with the mouse wheel", async ({ page }) => {
  await openOrders(page, ADMIN);
  await page.getByRole("button", { name: "New order" }).click();
  await form(page).getByRole("combobox", { name: "State" }).click();
  await expect(page.getByRole("option")).toHaveCount(62);
  await page.getByRole("option", { name: "Alaska (AK)" }).hover();
  await page.mouse.wheel(0, 400);
  await expect(page.getByRole("option", { name: "Alaska (AK)" })).not.toBeInViewport();
});

test("Enter right after typing never picks a product of the search before", async ({ page }) => {
  await openOrders(page, ADMIN);
  await page.getByRole("button", { name: "New order" }).click();
  await chooseClient(page, A.name);
  await form(page).getByRole("button", { name: "Add product" }).click();
  await expect(page.getByRole("option")).toHaveCount(2);
  const search = page.getByRole("combobox", { name: "Search products" });
  await search.pressSequentially(TEE.code, { delay: 0 });
  await search.press("Enter");
  // The product first, and last the typed text itself.
  await expect(page.getByRole("option")).toHaveText([new RegExp(TEE.name), /as a description/]);
  await expect(form(page).getByRole("list", { name: "Products on this order" })).toHaveCount(0);
  await search.press("Enter");
  await expect(form(page).getByLabel(`Quantity of ${TEE.name}`)).toBeVisible();
});

test("on a phone long names take a second line, and the row still fits", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const long = "Long sleeve organic cotton tee ".repeat(5);
  await page.route("**/api/v1/orders?*", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { items: OrderJson[] };
    for (const item of body.items) {
      item.firstLine.title = long;
      item.shipTo.name = long;
      item.placedAt = "2026-01-01T00:00:00.000Z";
    }
    await route.fulfill({ response: res, json: body });
  });
  await openOrders(page, ADMIN);
  for (const tab of ["Ready to ship", "All orders"]) {
    await page.getByRole("link", { name: tab }).click();
    await expect(rows(page).first()).toContainText("days");
    const scroller = table(page).locator("..");
    expect(await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth), tab).toBe(true);
    expect(await overflowing(page), tab).toEqual([]);
  }
  await page.unrouteAll({ behavior: "ignoreErrors" }); // a read may still be on its way
});

test("the client picked in another tab counts here once the person comes back", async ({
  page,
}) => {
  await openOrders(page, ADMIN);
  await expect(rows(page)).not.toHaveCount(0);
  const other = await page.context().newPage();
  await other.goto("/orders");
  await expect(other.locator("[data-shell-ready]")).toHaveCount(1);
  await other.locator("[data-slot=sidebar] [data-slot=client-switcher]").click();
  await other.getByRole("menuitem", { name: B.name }).click();
  await expect(table(other).getByText("No orders are ready to ship")).toBeVisible();
  await comeBack(page);
  await expect(page.locator("[data-slot=sidebar] [data-slot=client-switcher]")).toContainText(
    B.name,
  );
  await expect(table(page).getByText("No orders are ready to ship")).toBeVisible();
});

test("the client's name on the form is always the one the order is for", async ({ page }) => {
  await openOrders(page, ADMIN);
  // The list of clients asked for when the form opens comes late, and holds B alone.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/v1/me/context", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { clients: { name: string }[] };
    await held;
    await route.fulfill({
      response: res,
      json: { ...body, clients: body.clients.filter((c) => c.name === B.name) },
    });
  });
  await page.getByRole("button", { name: "New order" }).click();
  await chooseClient(page, A.name);
  await addProduct(page, TEE.code, TEE.name);
  const answered = page.waitForResponse("**/api/v1/me/context");
  release();
  await answered;
  const client = form(page).getByRole("combobox", { name: "Client" });
  // The product is A's, so the form must not say B.
  await expect(client).toHaveText("Choose a client");
  await expect(form(page).getByText(B.name, { exact: true })).toHaveCount(0);
  await form(page)
    .getByRole("button", { name: `Remove ${TEE.name}` })
    .click();
  await expect(client).toHaveCount(0);
  await expect(form(page).getByText(B.name, { exact: true })).toBeVisible();
  await addProduct(page, LAMP.code, LAMP.name);
});

test("adding a product on an ended session keeps the form and what was typed", async ({ page }) => {
  await openOrders(page, ADMIN);
  await page.locator("[data-slot=sidebar] [data-slot=client-switcher]").click();
  await page.getByRole("menuitem", { name: A.name }).click();
  await page.getByRole("button", { name: "New order" }).click();
  await fillAddress(page);
  // Signing out in another tab ends the session and forgets the pick, so the list behind the
  // form asks again when the person comes back.
  await endSession(page);
  await comeBack(page);
  await form(page).getByRole("button", { name: "Add product" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Sign in again in a new tab" }),
  ).toBeVisible();
  await page.waitForTimeout(1_000);
  await expect(page).toHaveURL(/\/orders$/);
  await expect(form(page).getByLabel("City")).toHaveValue("Austin");
  await signInAgain(page);
  await page.getByRole("combobox", { name: "Search products" }).fill(TEE.code);
  await page.getByRole("option", { name: TEE.name }).click();
  await createButton(page).click();
  await expect(toastOf(page, /is ready to ship\.View$/)).toBeVisible();
});

test("a list refused behind the form is read again when the form closes", async ({ page }) => {
  await openOrders(page, ADMIN);
  const refusedBehindForm = async () => {
    await page.locator("[data-slot=sidebar] [data-slot=client-switcher]").click();
    await page.getByRole("menuitem", { name: A.name }).click();
    await page.getByRole("button", { name: "New order" }).click();
    await endSession(page);
    const refused = page.waitForResponse(
      (r) => r.request().method() === "GET" && r.url().includes("/api/v1/orders?"),
    );
    await comeBack(page);
    expect((await refused).status()).toBe(401);
  };
  await refusedBehindForm();
  await signInAgain(page);
  await page.keyboard.press("Escape");
  await expect(form(page)).toHaveCount(0);
  await expect(page.getByText("could not be refreshed")).toHaveCount(0);
  await expect(rows(page).first()).toBeVisible();
  // Still signed out: nothing is left to lose, so the page goes to sign in.
  await refusedBehindForm();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/sign-in$/);
});

test("closing an unclear order on an ended session leaves the warning on screen", async ({
  page,
}) => {
  await openOrders(page, ADMIN);
  await page.route(ORDERS, (route) =>
    route.fulfill({ status: 500, json: { code: "INTERNAL_ERROR", message: "Broken for a test." } }),
  );
  await completeForm(page);
  await endSession(page);
  const refused = page.waitForResponse(
    (r) => r.request().method() === "GET" && r.url().includes("/api/v1/orders?"),
  );
  await createButton(page).click();
  expect((await refused).status()).toBe(401);
  await expect(form(page).getByRole("button", { name: "Check again" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(form(page)).toHaveCount(0);
  await page.waitForTimeout(1_000);
  await expect(page).toHaveURL(/\/orders$/);
  await expect(toastOf(page, "entering it again can make a duplicate")).toBeVisible();
  await expect(page.getByText("could not be refreshed")).toBeVisible();
});

test("a reconnect on an ended session keeps the open form and what was typed", async ({ page }) => {
  await openOrders(page, ADMIN);
  await completeForm(page);
  await endSession(page);
  await reconnectRefused(page, ["/api/v1/me/context", "/api/v1/orders"]);
  // Give a wrong redirect the time to happen, then look.
  await page.waitForTimeout(1_000);
  await expect(page).toHaveURL(/\/orders$/);
  await expect(form(page).getByLabel("City")).toHaveValue("Austin");
  await signInAgain(page);
  await createButton(page).click();
  await expect(toastOf(page, /is ready to ship\.View$/)).toBeVisible();
});

test("a reconnect keeps an unclear order too, and Check again finds it", async ({ page }) => {
  await openOrders(page, ADMIN);
  const before = await rows(page).count();
  let lose = true;
  await page.route(ORDERS, async (route) => {
    if (route.request().method() !== "POST" || !lose) return route.fallback();
    lose = false;
    await route.fetch(); // saved on the server
    await route.abort("connectionreset");
  });
  await completeForm(page);
  await createButton(page).click();
  const again = form(page).getByRole("button", { name: "Check again" });
  await expect(again).toBeVisible();
  await endSession(page);
  await reconnectRefused(page, ["/api/v1/me/context", "/api/v1/orders"]);
  await page.waitForTimeout(1_000);
  await expect(page).toHaveURL(/\/orders$/);
  await expect(form(page).getByRole("alert")).toContainText("The order may not be saved.");
  await signInAgain(page);
  await again.click();
  await expect(toastOf(page, /^This order was already saved as PS-\d{6}\.View$/)).toBeVisible();
  await expect(rows(page)).toHaveCount(before + 1);
});

test("with no form open, a reconnect on an ended session goes to sign in", async ({ page }) => {
  await openOrders(page, ADMIN);
  await endSession(page);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
  });
  await expect(page).toHaveURL(/\/sign-in$/);
});

test("with no form open, an ended session still goes to sign in", async ({ page }) => {
  await openOrders(page, ADMIN);
  await page.locator("[data-slot=sidebar] [data-slot=client-switcher]").click();
  await endSession(page);
  await page.getByRole("menuitem", { name: B.name }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
});

test.describe("a save under trouble (AC-19, AC-20)", () => {
  interface Seen {
    key: string | undefined;
    body: unknown;
  }
  /** Answers each `POST` with the next of `steps`, and keeps what was sent. */
  async function answers(page: Page, ...steps: ((route: Route) => Promise<void>)[]) {
    const seen: Seen[] = [];
    await page.route(ORDERS, async (route) => {
      const request = route.request();
      if (request.method() !== "POST") return route.fallback();
      seen.push({ key: request.headers()["idempotency-key"], body: request.postDataJSON() });
      const step = steps.shift();
      return step ? step(route) : route.continue();
    });
    return seen;
  }
  const refuse =
    (status: number, code: string, details?: object) =>
    (route: Route): Promise<void> =>
      route.fulfill({ status, json: { code, message: "Refused for a test.", details } });

  test("while it runs, nothing can be typed, closed or sent twice", async ({ page }) => {
    await openOrders(page, ADMIN);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const seen = await answers(page, async (route) => {
      await held;
      await refuse(422, "VALIDATION_FAILED", { issues: [{ path: "lines.0.quantity" }] })(route);
    });
    await completeForm(page);
    await createButton(page).click();
    await expect(form(page).getByRole("button", { name: "Cancel" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await form(page)
      .getByLabel("City")
      .evaluate((el) => (el as HTMLElement).focus());
    await page.keyboard.type(" typed too late");
    await expect(createButton(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(form(page).getByLabel("City")).toHaveValue("Austin");
    release();
    // The refusal shows under the field it names, which takes focus; what was typed is kept.
    await expect(form(page).getByText("Enter a whole number from 1 to 100,000.")).toBeVisible();
    await expect(form(page).getByLabel(`Quantity of ${TEE.name}`)).toBeFocused();
    await expect(form(page).getByLabel("City")).toHaveValue("Austin");
    expect(seen).toHaveLength(1);
  });

  test("a lost answer leaves only Check again: same key, same body, one order", async ({
    page,
  }) => {
    await openOrders(page, ADMIN);
    const before = await rows(page).count();
    const seen = await answers(page, async (route) => {
      await route.fetch(); // saved on the server
      await route.abort("connectionreset");
    });
    await completeForm(page);
    await createButton(page).click();
    const again = form(page).getByRole("button", { name: "Check again" });
    await expect(form(page).getByRole("alert")).toContainText("The order may not be saved.");
    await expect(again).toBeFocused();
    await expect(createButton(page)).toHaveCount(0);
    await expect(form(page).getByRole("button", { name: "Cancel" })).toHaveCount(0);
    await form(page)
      .getByLabel("City")
      .evaluate((el) => (el as HTMLElement).focus());
    await expect(again).toBeFocused();
    expect(seen).toHaveLength(1); // nothing is sent again by itself

    // Signed out since, for real: the save and every read answer 401. That says nothing about
    // the first try, so the form stays as it is, also when the person comes back to the tab.
    await endSession(page);
    const listRead = page.waitForResponse(
      (r) => r.request().method() === "GET" && r.url().includes("/api/v1/orders?"),
    );
    await again.click();
    expect((await listRead).status()).toBe(401);
    await comeBack(page);
    await expect(form(page).getByRole("alert")).toContainText("sign in again in a new tab");
    await expect(form(page).getByRole("alert")).toContainText("The order may not be saved.");
    await expect(form(page).getByLabel("City")).toHaveValue("Austin");
    // Give a wrong redirect the time to happen, then look.
    await page.waitForTimeout(1_000);
    await expect(page).toHaveURL(/\/orders$/);
    await expect(again).toBeVisible();
    await signInAgain(page);
    await again.click();
    await expect(toastOf(page, /^This order was already saved as PS-\d{6}\.View$/)).toBeVisible();
    await expect(form(page)).toHaveCount(0);
    expect(seen).toHaveLength(3);
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
    await expect(rows(page)).toHaveCount(before + 1);

    // The next opening is another order, with a key of its own.
    await completeForm(page);
    await createButton(page).click();
    await expect(toastOf(page, /is ready to ship\.View$/)).toBeVisible();
    expect(seen[3]!.key).not.toBe(seen[0]!.key);
  });

  test("an unclear Save anyway is asked again as it was, flag and all", async ({ page }) => {
    await openOrders(page, ADMIN);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const seen = await answers(
      page,
      async (route) => {
        await route.fetch(); // saved on the server
        await route.abort("connectionreset");
      },
      async (route) => {
        await held;
        await route.continue();
      },
    );
    await completeForm(page);
    await form(page).getByLabel("City").fill("");
    await createButton(page).click();
    await form(page).getByRole("button", { name: "Save anyway" }).click();
    const again = form(page).getByRole("button", { name: "Check again" });
    await expect(again).toBeFocused();
    const onlyAsks = async () => {
      await expect(again).toBeVisible();
      await expect(warningOf(page)).toHaveCount(0);
      await expect(form(page).locator("[data-slot=dialog-footer] button")).toHaveText([
        /Check again/,
      ]);
    };
    await onlyAsks();
    await expect(form(page).getByRole("alert")).toContainText("The order may not be saved.");
    // The same while it asks: nothing of the first try comes back.
    await again.click();
    await expect.poll(() => seen.length).toBe(2);
    await onlyAsks();
    release();
    await expect(toastOf(page, /^This order was already saved as PS-\d{6}\.View$/)).toBeVisible();
    expect(seen).toHaveLength(2);
    expect(seen[0]!.body).toMatchObject({ allowIncomplete: true });
    expect(seen[1]).toEqual(seen[0]);
  });

  test("an unclear save that was not done: Check again makes the order", async ({ page }) => {
    await openOrders(page, ADMIN);
    const seen = await answers(page, refuse(502, "HTTP_502"));
    await completeForm(page);
    await createButton(page).click();
    await form(page).getByRole("button", { name: "Check again" }).click();
    await expect(toastOf(page, /is ready to ship\.View$/)).toBeVisible();
    expect(seen).toHaveLength(2);
  });

  test("closing an unclear form says once more that the order may not be saved", async ({
    page,
  }) => {
    await openOrders(page, ADMIN);
    await answers(page, refuse(500, "INTERNAL_ERROR"));
    await completeForm(page);
    await createButton(page).click();
    await expect(form(page).getByRole("button", { name: "Check again" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(form(page)).toHaveCount(0);
    await expect(
      toastOf(
        page,
        "The order may not be saved. It may also already exist, so entering it again can make a duplicate.",
      ),
    ).toBeVisible();
    // A new form is empty and can be used at once.
    await page.getByRole("button", { name: "New order" }).click();
    await expect(form(page).getByLabel("City")).toHaveValue("");
    await expect(createButton(page)).toBeEnabled();
  });

  test("refusals land at the client, at a product and on the form", async ({ page }) => {
    await openOrders(page, ADMIN);
    const seen = await answers(
      page,
      refuse(409, "CLIENT_ARCHIVED"),
      refuse(422, "ORDER_INCOMPLETE", { addressProblems: [], unmatchedLines: [0] }),
      refuse(403, "FORBIDDEN"),
    );
    await completeForm(page);
    await createButton(page).click();
    const client = form(page).getByRole("combobox", { name: "Client" });
    await expect(client).toHaveAccessibleDescription(/Refused for a test\./);
    await createButton(page).click();
    await expect(form(page).getByText(/This product is no longer active/)).toBeVisible();
    // What only the server knew leads to the same warning; Create order sends no more.
    await createButton(page).click();
    await expect(form(page).getByRole("alert")).toContainText(
      "This order can't ship yet: Product not matched",
    );
    expect(seen).toHaveLength(2);
    await form(page).getByRole("button", { name: "Save anyway" }).click();
    await expect(form(page).getByText("Refused for a test.", { exact: true })).toBeVisible();
    expect(seen[2]!.body).toMatchObject({ allowIncomplete: true });
    // A plain no keeps the key: it was never used.
    expect(new Set(seen.map((s) => s.key)).size).toBe(1);
  });

  test("a refusal after the person left the page is a toast, and the page stays", async ({
    page,
  }) => {
    await signInAs(page, ADMIN);
    await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
    await page.getByRole("link", { name: "Orders", exact: true }).click();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const seen = await answers(page, async (route) => {
      await held;
      await refuse(409, "CLIENT_ARCHIVED")(route);
    });
    await completeForm(page);
    await createButton(page).click();
    await expect.poll(() => seen.length).toBe(1);
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
    release();
    await expect(toastOf(page, "Order not saved. Refused for a test.")).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/");
  });
});

test("View goes to the saved order, also when the sidebar is on another client", async ({
  page,
}) => {
  await openOrders(page, ADMIN);
  await pickClient(page, B.name);
  await expect(table(page).getByText(`No orders are ready to ship for ${B.name}`)).toBeVisible();
  // A Ready order of A is not on this list either, so its toast leads there too.
  await completeForm(page);
  await createButton(page).click();
  const ready = toastOf(page, /is ready to ship\./);
  const number = /PS-\d{6}/.exec((await ready.textContent()) ?? "")![0];
  await expect(switcher(page)).toContainText(B.name); // nothing changes by itself
  await ready.getByRole("button", { name: "View" }).click();
  await drawerOf(page, number);
  await expect(switcher(page)).toContainText(A.name);
  await expect(rows(page).first()).toContainText(number);
  // On its own client a Ready order is on the list too, but not on top: it has View as well.
  await completeForm(page);
  await createButton(page).click();
  await expect(toastOf(page, /is ready to ship\.View$/)).toHaveCount(1);
});

test("View goes by the sidebar as it is when pressed, not as it was at the save", async ({
  page,
}) => {
  await openOrders(page, ADMIN);
  const saveFor = async (picked: string) => {
    await pickClient(page, picked);
    await completeForm(page);
    await form(page).getByLabel("City").fill("");
    await createButton(page).click();
    await form(page).getByRole("button", { name: "Save anyway" }).click();
    return toastOf(page, /saved as incomplete/)
      .last()
      .getByRole("button", { name: "View" });
  };
  // Every client chosen in the meantime: the list holds the order, so nothing is switched.
  let view = await saveFor(B.name);
  await pickClient(page, "All clients");
  await view.click();
  await drawerOf(page, /^PS-/);
  await expect(switcher(page)).toContainText("All clients");
  // Another client chosen in the meantime: it is.
  view = await saveFor(A.name);
  await pickClient(page, B.name);
  await view.click();
  await drawerOf(page, /^PS-/);
  await expect(switcher(page)).toContainText(A.name);
  await expect(rows(page).first()).toContainText("Address incomplete");
});

test("an old answer that is asked again offers no description until the new one is there", async ({
  page,
}) => {
  await openOrders(page, ADMIN);
  await page.getByRole("button", { name: "New order" }).click();
  await chooseClient(page, A.name);
  const search = page.getByRole("combobox", { name: "Search products" });
  const describe = page.getByRole("option", { name: /as a description/ });
  await form(page).getByRole("button", { name: "Add product" }).click();
  await search.fill("maple crate");
  await expect(describe).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(search).toHaveCount(0);

  // The product is added in the meantime, and the answer that holds it is slow.
  const made = { clientId: A.id, sku: "MAP-CRATE", name: "Maple crate" };
  await call(page, "POST", "/api/v1/skus", made);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let asked = 0;
  await page.route(/\/api\/v1\/skus\?.*q=maple/, async (route) => {
    asked++;
    await held;
    await route.continue();
  });
  await form(page).getByRole("button", { name: "Add product" }).click();
  await search.fill("maple crate");
  await expect.poll(() => asked).toBe(1);
  await expect(page.getByText("Searching…")).toBeVisible();
  await expect(describe).toHaveCount(0);
  await search.press("Enter");
  release();
  await expect(page.getByRole("option", { name: made.name }).first()).toContainText(made.sku);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("a product taken off is asked for again: it may be active by now", async ({ page }) => {
  await openOrders(page, ADMIN);
  let posts = 0;
  await page.route(ORDERS, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    if (++posts > 1) return route.continue();
    await route.fulfill({
      status: 422,
      json: {
        code: "ORDER_INCOMPLETE",
        message: "Refused for a test.",
        details: { addressProblems: [], unmatchedLines: [0] },
      },
    });
  });
  await completeForm(page);
  await createButton(page).click();
  await expect(form(page).getByLabel(`Quantity of ${TEE.name}`)).toBeFocused();
  await expect(form(page).getByText(/no longer active/)).toBeInViewport({ ratio: 1 });
  await form(page)
    .getByRole("button", { name: `Remove ${TEE.name}` })
    .click();
  await addProduct(page, TEE.code, TEE.name);
  await createButton(page).click();
  await expect(toastOf(page, /is ready to ship\.View$/)).toBeVisible();
  expect(posts).toBe(2);
});

test("a cancelled order gives no reason to wait, and its quantity follows its name", async ({
  page,
}) => {
  const sign = "title = 'Hand painted sign'";
  const [line] = await sql(`select order_id as id from order_lines where ${sign} limit 1`);
  const cell = page.locator(`[data-row-id="${line!.id}"]`).locator(CELL);
  await openOrders(page, ADMIN);
  await page.getByRole("link", { name: "All orders" }).click();
  await expect(cell.nth(1)).toHaveText("NewAddress incomplete +1");
  await sql("update orders set status = 'CANCELLED' where id = $1", [line!.id!]);
  // Long enough to wrap on a phone however wide the other columns leave this one.
  await sql(
    `update order_lines set title = 'Hand painted sign for the garden gate' where order_id = $1 and ${sign}`,
    [line!.id!],
  );
  await page.reload();
  await expect(cell.nth(1)).toHaveText("Cancelled");

  // On a phone the name wraps, and the quantity stands after its last word.
  await page.setViewportSize({ width: 390, height: 844 });
  const places = await cell.nth(2).evaluate((el) => {
    const name = [...el.querySelector("[title]")!.getClientRects()];
    const quantity = [...el.querySelectorAll("span")]
      .find((s) => s.textContent === "× 2")!
      .getBoundingClientRect();
    return { lines: name.length, last: name.at(-1)!, quantity };
  });
  expect(places.lines).toBeGreaterThan(1);
  const { last, quantity } = places;
  const after = quantity.top > last.top + 2 || quantity.left >= last.right;
  expect(after && quantity.top >= last.top - 2, JSON.stringify(places)).toBe(true);
});

test("an address that can't be read shows on its own row, and the list still loads", async ({
  page,
}, testInfo) => {
  const dir = process.env.E2E_SCREENSHOT_DIR ?? testInfo.outputPath();
  const [order] = await sql(
    `select o.id, o.ship_to_city_enc as city from orders o join clients c on c.id = o.client_id
      where c.code = $1 and o.status = 'READY_TO_SHIP' order by o.placed_at desc limit 1`,
    [A.code],
  );
  const { id, city } = order as { id: string; city: string };
  await sql("update orders set ship_to_city_enc = left(ship_to_city_enc, -8) where id = $1", [id]);
  try {
    await openOrders(page, ADMIN);
    const row = page.locator(`[data-row-id="${id}"]`);
    for (const theme of ["light", "dark"]) {
      await page.evaluate((t) => window.localStorage.setItem("theme", t), theme);
      for (const width of [1280, 390]) {
        // Tall enough for the newest order, which is the last one on Ready to ship.
        await page.setViewportSize({ width, height: 1600 });
        for (const [tab, url] of [
          ["ready", "/orders"],
          ["all", "/orders?tab=all"],
        ] as const) {
          await page.goto(url);
          const said = row.getByText("Address can't be read").filter({ visible: true });
          await expect(said).toHaveCount(1);
          await expect(said).toBeInViewport({ ratio: 1 });
          await expect(rows(page).filter({ hasText: "Austin, TX" })).not.toHaveCount(0);
          expect(await overflowing(page), `${tab} ${width}`).toEqual([]);
          expect(await seriousAxe(page)).toEqual([]);
          await page.screenshot({
            path: `${dir}/orders2-unreadable-${tab}-${width}-${theme}.png`,
            animations: "disabled",
          });
        }
      }
    }
  } finally {
    await sql("update orders set ship_to_city_enc = $2 where id = $1", [id, city]);
  }
});

test("the API's log holds no detail of a customer (AC-12)", () => {
  const log = readFileSync(readState().apiLog, "utf8");
  expect(log).toContain("order.created");
  expect(log).not.toMatch(PRIVATE);
  expect(log).toContain("order.address_unreadable");
});
