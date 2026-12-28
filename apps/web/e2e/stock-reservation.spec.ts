import { expect, type Page, test } from "@playwright/test";
import { seriousAxe } from "./axe";
import { acceptInvite, signInAs } from "./session";
import { ADMIN } from "./users";

// Spec 0021 AC-27: stock is set aside for orders, and every number about it on screen. It makes
// its own two clients through the API and leaves the seeded ones alone. Made up people only.
test.describe.configure({ mode: "serial" });

const HAZEL = { id: "", code: "HAZEL", name: "Hazel Orders" };
const ROWAN = { id: "", code: "ROWAN", name: "Rowan Orders" };
const TEE = { id: "", code: "HAZ-TEE", name: "Hazel tee" };
const MUG = { id: "", code: "HAZ-MUG", name: "Hazel mug" };
const LAMP = { id: "", code: "ROW-LAMP", name: "Rowan lamp" };
const SUPERVISOR = "hazel.supervisor@example.com";
const CLIENT_ADMIN = "hazel.admin@example.com";
const PASSWORD = "hazel orders long passphrase 6";
/** The worker answers in a few seconds; a busy machine takes longer. */
const ANSWER = { timeout: 30_000 };

const row = (page: Page, id: string) => page.locator(`[data-row-id="${id}"]`);
const orderRow = (page: Page, number: string) =>
  page.getByRole("table", { name: "Orders" }).locator("[data-row-id]").filter({ hasText: number });
const drawer = (page: Page) => page.locator("[data-slot=detail-drawer]");
const items = (page: Page) => drawer(page).getByRole("region", { name: "Items" });
const toastOf = (page: Page, text: RegExp | string) =>
  page.locator("[data-sonner-toast]").filter({ hasText: text });
/** Every read of one order says "pending" until the returned function is called. */
async function holdAnswer(page: Page) {
  let waits = true;
  await page.route(/\/api\/v1\/orders\/[0-9a-f-]{36}$/, async (route) => {
    const response = await route.fetch();
    const json = (await response.json()) as object;
    const pending = { status: "NEW", blockers: ["stock_pending"], stockState: "pending" };
    await route.fulfill({ response, json: waits ? { ...json, ...pending } : json });
  });
  return () => {
    waits = false;
  };
}
/** One number of the stock drawer. */
const number = (page: Page, label: string) =>
  drawer(page)
    .locator("dl > div")
    .filter({ has: page.getByText(label, { exact: true }) })
    .locator("dd");

/** The numbers of the orders, as the toasts gave them. */
const orders = { first: "", second: "" };

/** A JSON call from the page's own session, as the browser's code would make it. */
async function call(page: Page, method: string, path: string, body?: object) {
  const res = await page.evaluate(
    async ([m, p, b]) => {
      const r = await fetch(p, {
        method: m,
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: b,
      });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    },
    [method, path, body ? JSON.stringify(body) : null] as const,
  );
  expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
  return res.body;
}
async function go(page: Page, path: string) {
  await page.goto(path);
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
}

/** Enters an order of the client for some of the tee, and gives its number from the toast. */
async function enterOrder(page: Page, quantity: string) {
  await page.getByRole("button", { name: "New order" }).click();
  const form = page.getByRole("dialog", { name: "New order" });
  await form.getByRole("combobox", { name: "Client" }).click();
  await page.getByRole("combobox", { name: "Search clients" }).fill(HAZEL.name);
  await page.getByRole("option", { name: HAZEL.name }).click();
  await form.getByRole("button", { name: "Add product" }).click();
  await page.getByRole("combobox", { name: "Search products" }).fill(TEE.code);
  await page.getByRole("option", { name: TEE.name }).click();
  await form.getByLabel(`Quantity of ${TEE.name}`).fill(quantity);
  for (const [label, text] of [
    ["Name", "Pat Example"],
    ["Address line 1", "5 Sample Street"],
    ["City", "Austin"],
    ["ZIP", "78701"],
  ] as const) {
    await form.getByLabel(label, { exact: true }).fill(text);
  }
  await form.getByRole("combobox", { name: "State" }).click();
  await page.getByRole("combobox", { name: "Search states" }).fill("tex");
  await page.getByRole("option", { name: "Texas (TX)" }).click();
  await form.getByRole("button", { name: "Create order" }).click();
  const toast = toastOf(page, /saved\. Checking stock\./);
  await expect(toast).toBeVisible();
  return /PS-\d{6}/.exec((await toast.textContent()) ?? "")![0];
}

/** Opens the product's drawer and fills in a correction, up to its line and any warning. */
async function startCorrection(page: Page, reason: string, quantity: string) {
  await go(page, `/inventory/stock?q=${TEE.code}&sku=${TEE.id}`);
  await drawer(page).getByRole("button", { name: "Correct stock" }).click();
  const form = page.getByRole("dialog", { name: "Correct stock" });
  await form.getByRole("combobox", { name: "Reason" }).click();
  await page.getByRole("option", { name: reason, exact: true }).click();
  await form.getByLabel("Quantity").fill(quantity);
  return form;
}
async function saveCorrection(page: Page) {
  await page
    .getByRole("dialog", { name: "Correct stock" })
    .getByRole("button", { name: "Review" })
    .click();
  await page
    .getByRole("alertdialog", { name: "Save this correction?" })
    .getByRole("button", { name: "Save correction" })
    .click();
  await expect(page.getByText("Stock corrected", { exact: true })).toBeVisible();
}
/** The order under All orders, read again until it says `text`: nothing on screen started it. */
async function untilOrderSays(page: Page, order: string, text: string) {
  await expect(async () => {
    await page.goto("/orders?tab=all");
    await expect(orderRow(page, order)).toContainText(text, { timeout: 1_000 });
  }).toPass(ANSWER);
}
const openOrder = async (page: Page, order: string) => {
  await orderRow(page, order).getByRole("link").click();
  await expect(drawer(page).getByRole("heading", { level: 2 })).toHaveText(order);
};

test("setup: a client with stock control and two products, another client, and people", async ({
  page,
  browser,
}) => {
  await signInAs(page, ADMIN);
  for (const [client, products] of [
    [HAZEL, [TEE, MUG]],
    [ROWAN, [LAMP]],
  ] as const) {
    const { code, name } = client;
    client.id = String((await call(page, "POST", "/api/v1/clients", { code, name })).id);
    await call(page, "POST", `/api/v1/clients/${client.id}/activate`);
    for (const product of products) {
      const sku = { clientId: client.id, sku: product.code, name: product.name, weightOz: 10 };
      product.id = String((await call(page, "POST", "/api/v1/skus", sku)).id);
    }
  }
  await call(page, "POST", "/api/v1/stock/opening", {
    clientId: ROWAN.id,
    lines: [{ skuId: LAMP.id, quantity: 777 }],
  });
  const { warehouses } = await call(page, "GET", "/api/v1/invites/options");
  for (const [email, role, scope] of [
    [SUPERVISOR, "supervisor", { warehouseIds: [(warehouses as { id: string }[])[0]!.id] }],
    [CLIENT_ADMIN, "client_admin", { clientIds: [HAZEL.id] }],
  ] as const) {
    await call(page, "POST", "/api/v1/invites", { name: "Hazel Person", email, role, ...scope });
    const context = await browser.newContext();
    const needsTwoFactor = role === "client_admin";
    await acceptInvite(await context.newPage(), email, PASSWORD, { needsTwoFactor });
    await context.close();
  }
});

test("an order gets its stock: Checking stock, Ready to ship, Reserved, and 5, 3 and 2", async ({
  page,
}) => {
  await signInAs(page, SUPERVISOR);
  await go(page, `/inventory/stock/opening?q=${TEE.code}`);
  await page.getByRole("combobox", { name: "Client" }).click();
  await page.getByRole("combobox", { name: "Search clients" }).fill(HAZEL.name);
  await page.getByRole("option", { name: HAZEL.name }).click();
  await row(page, TEE.id).getByRole("textbox").fill("5");
  await page.getByRole("button", { name: "Review and save" }).click();
  await page
    .getByRole("alertdialog", { name: "Save opening stock?" })
    .getByRole("button", { name: "Save opening stock" })
    .click();
  await expect(page.getByText("Opening stock saved", { exact: true })).toBeVisible();

  await go(page, "/orders");
  orders.first = await enterOrder(page, "3");
  // The same toast then says how it went, and the list shows the order without a reload.
  await expect(toastOf(page, orders.first)).toHaveText(
    `Order ${orders.first} is ready to ship.View`,
    ANSWER,
  );
  await expect(toastOf(page, orders.first)).toHaveCount(1);
  await expect(page).toHaveURL(/\/orders$/);
  await expect(orderRow(page, orders.first)).toBeVisible();
  await openOrder(page, orders.first);
  await expect(items(page).getByText("Reserved", { exact: true })).toBeVisible();
  expect(await seriousAxe(page)).toEqual([]);

  await go(page, `/inventory/stock?q=HAZ-`);
  await expect(row(page, TEE.id).locator("td:nth-last-child(-n+3)")).toHaveText(["5", "3", "2"]);
  await expect(row(page, MUG.id).locator("td:nth-last-child(-n+3)")).toHaveText([
    "Not counted",
    "0",
    "0",
  ]);
  expect(await seriousAxe(page)).toEqual([]);
  await row(page, TEE.id).click();
  await expect(number(page, "On hand")).toHaveText("5");
  await expect(number(page, "Reserved")).toHaveText("3");
  await expect(number(page, "Available")).toHaveText("2Available is what a new order can take.");
  await expect(drawer(page).getByText("Held back")).toHaveCount(0);
  expect(await seriousAxe(page)).toEqual([]);
});

test("a second order is short: the drawer names the product, and stock that arrives fills it", async ({
  page,
}) => {
  await signInAs(page, SUPERVISOR);
  await go(page, "/orders?tab=all");
  const release = await holdAnswer(page);
  orders.second = await enterOrder(page, "3");
  // "View" opens it while it still waits: the drawer shows the answer by itself.
  await toastOf(page, orders.second).getByRole("button", { name: "View" }).click();
  await expect(drawer(page).getByRole("heading", { level: 2 })).toHaveText(orders.second);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  release();
  await expect(drawer(page)).toContainText("Can't ship yet: Not enough stock", ANSWER);
  await expect(items(page).getByText("Needs 3, 2 available", { exact: true })).toBeVisible();
  await expect(items(page).getByText("Reserved", { exact: true })).toHaveCount(0);
  expect(await seriousAxe(page)).toEqual([]);
  // The toast that "View" closed does not come back with the answer.
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(orderRow(page, orders.second)).toContainText("Awaiting stock");

  const form = await startCorrection(page, "Stock received", "1");
  await expect(form.getByRole("status")).toHaveText("On hand goes from 5 to 6");
  await saveCorrection(page);
  await untilOrderSays(page, orders.second, "Ready to ship");
});

test("a removal below what is reserved warns, and the newest order waits again", async ({
  page,
}) => {
  await signInAs(page, SUPERVISOR);
  const form = await startCorrection(page, "Damaged", "4");
  await expect(form.getByRole("status")).toHaveText(
    "On hand goes from 6 to 26 are reserved for orders. The newest of those orders will go back to Awaiting stock.",
  );
  expect(await seriousAxe(page)).toEqual([]);
  // One that takes nothing back says nothing of it.
  await form.getByLabel("Quantity").fill("");
  await expect(form.getByText(/reserved for orders/)).toHaveCount(0);
  await form.getByLabel("Quantity").fill("4");
  await saveCorrection(page);
  await untilOrderSays(page, orders.second, "Awaiting stock");
  // Two are left, so the older order's three no longer fit either, and nothing stays set aside.
  await untilOrderSays(page, orders.first, "Awaiting stock");
});

test("the drawer alone finds the answer of an order that was saved elsewhere, with no toast", async ({
  page,
}) => {
  await signInAs(page, SUPERVISOR);
  await go(page, "/orders?tab=all");
  // The answer is held back here, so the drawer surely opens before it.
  const release = await holdAnswer(page);
  await openOrder(page, orders.second);
  await expect(drawer(page)).toContainText("Can't ship yet: Waiting for stock check");
  release();
  await expect(drawer(page)).toContainText("Can't ship yet: Not enough stock");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
});

test("the client admin sees the client's numbers and nobody else's", async ({ page }) => {
  await signInAs(page, CLIENT_ADMIN);
  await go(page, "/inventory/stock");
  const stock = page.getByRole("table", { name: "Stock" });
  await expect(stock.locator("[data-row-id]")).toHaveCount(2);
  await expect(row(page, TEE.id).locator("td:nth-last-child(-n+3)")).toHaveText(["2", "0", "2"]);
  await expect(page.getByText(LAMP.name)).toHaveCount(0);
  await expect(page.getByText("777")).toHaveCount(0);
  const status = await page.evaluate(
    async (id) => (await fetch(`/api/v1/stock/${id}`)).status,
    LAMP.id,
  );
  expect(status).toBe(404);
  await go(page, "/orders?tab=all");
  await openOrder(page, orders.second);
  await expect(items(page)).toContainText("Needs 3, 2 available");
  expect(await seriousAxe(page)).toEqual([]);
});

for (const theme of ["light", "dark"] as const) {
  test(`on a phone the numbers sit under the name, ${theme}: no serious axe issue`, async ({
    page,
  }, testInfo) => {
    const dir = process.env.E2E_SCREENSHOT_DIR ?? testInfo.outputPath();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
    await signInAs(page, SUPERVISOR);
    await go(page, "/inventory/stock?q=HAZ-");
    await expect(row(page, TEE.id)).toContainText("2 on hand · 2 available");
    const shot = async (name: string) => {
      expect(await seriousAxe(page), name).toEqual([]);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(wide, name).toBeLessThanOrEqual(390);
      const path = `${dir}/reservation-${name}-390-${theme}.png`;
      await page.screenshot({ path, animations: "disabled" });
    };
    await shot("stock");
    await row(page, TEE.id).click();
    await expect(number(page, "On hand")).toHaveText("2");
    await shot("stock-drawer");
    await go(page, "/orders?tab=all");
    await openOrder(page, orders.second);
    await expect(items(page)).toContainText("Needs 3, 2 available");
    await shot("order-drawer");
  });
}
