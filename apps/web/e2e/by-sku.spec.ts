import { expect, type Page, test } from "@playwright/test";
import { Client } from "pg";
import { seriousAxe } from "./axe";
import { acceptInvite, signInAs } from "./session";
import { readState } from "./stack";
import { ADMIN } from "./users";

// Spec 0027: the By SKU view of Ready to ship. It makes its own two clients through the API and
// leaves the seeded ones alone, so it always looks at one of the two. Made up people only.
test.describe.configure({ mode: "serial" });

const A = { id: "", code: "SKUFIR", name: "Fir By Sku" };
const B = { id: "", code: "SKUELM", name: "Elm By Sku" };
const VIEWER = "bysku.viewer@example.com";
const PASSWORD = "fir by sku long passphrase 5";
/** The two clients have a product with the same code. */
const TEE = { id: "", code: "BYS-TEE", name: "Fir tee" };
const MUG = { id: "", code: "BYS-MUG", name: "Fir mug" };
const ELM = { id: "", code: "BYS-TEE", name: "Elm tee" };
const SHIP_TO = {
  name: "Orla Quimby",
  address1: "12 Example Way",
  city: "Tucson",
  region: "AZ",
  postalCode: "85701",
};
/** Client A's orders: the tee alone (one of them old), the mug alone, and both. */
const made = { old: "", tee: "", many: "", mug: "", mixed: "", held: "" };

async function sql(text: string, params: unknown[]) {
  const { baseUrl, dbName } = readState();
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  const db = new Client({ connectionString: url.toString() });
  await db.connect();
  try {
    await db.query(text, params);
  } finally {
    await db.end();
  }
}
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
const order = async (page: Page, clientId: string, lines: readonly [string, number][]) => {
  const body = {
    clientId,
    shipTo: SHIP_TO,
    lines: lines.map(([skuId, quantity]) => ({ skuId, quantity })),
  };
  const answer = await call(page, "POST", "/api/v1/orders", body);
  return (answer.order as { id: string }).id;
};
/** Back to Ready to ship, at the version the order has now. */
const release = async (page: Page, id: string) => {
  const { items } = await call(page, "GET", "/api/v1/orders?tab=hold&limit=100");
  const held = (items as { id: string; orderVersion: number }[]).find((o) => o.id === id);
  const body = { expectedVersion: held!.orderVersion };
  await call(page, "POST", `/api/v1/orders/${id}/release`, body);
};

const cards = (page: Page) => page.getByRole("list", { name: "Products" }).getByRole("listitem");
const card = (page: Page, name: string) => cards(page).filter({ hasText: name });
const region = (page: Page) => page.getByRole("region", { name: "Orders by product" });
const choice = (page: Page, name: string) => page.getByRole("radio", { name, exact: true });
const searchField = (page: Page) => page.getByRole("searchbox", { name: "Search", exact: true });
const more = (page: Page) => page.getByRole("button", { name: /^More filters/ });
const moreFilters = (page: Page) => page.getByRole("dialog", { name: "More filters" });
const query = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams);
/** The list shows exactly these orders, in this order. */
const lists = (page: Page, ...ids: string[]) =>
  expect
    .poll(() =>
      page.locator("[data-row-id]").evaluateAll((all) => all.map((row) => row.dataset.rowId)),
    )
    .toEqual(ids);

/** Opens a page as this person, the sidebar on `client` or on all of them. */
async function open(page: Page, email: string, path: string, client: typeof A | null = A) {
  await signInAs(page, email);
  await page
    .context()
    .addCookies([{ name: "pns_client", value: client?.id ?? "", url: new URL(page.url()).origin }]);
  await page.goto(path);
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
}

test("setup: two clients, their orders, and a client user", async ({ page, browser }) => {
  await signInAs(page, ADMIN);
  for (const client of [A, B]) {
    const { code, name } = client;
    client.id = String((await call(page, "POST", "/api/v1/clients", { code, name })).id);
    await call(page, "POST", `/api/v1/clients/${client.id}/activate`);
    await call(page, "PATCH", `/api/v1/clients/${client.id}`, { shippingOnly: true });
  }
  for (const [product, client] of [
    [TEE, A],
    [MUG, A],
    [ELM, B],
  ] as const) {
    const sku = { clientId: client.id, sku: product.code, name: product.name, weightOz: 5 };
    product.id = String((await call(page, "POST", "/api/v1/skus", sku)).id);
  }
  made.old = await order(page, A.id, [[TEE.id, 1]]);
  await sql("update orders set placed_at = now() - interval '200 days' where id = $1", [made.old]);
  made.tee = await order(page, A.id, [[TEE.id, 1]]);
  made.many = await order(page, A.id, [[TEE.id, 4]]);
  made.mug = await order(page, A.id, [[MUG.id, 2]]);
  made.mixed = await order(page, A.id, [
    [TEE.id, 1],
    [MUG.id, 1],
  ]);
  made.held = await order(page, A.id, [[TEE.id, 1]]);
  await call(page, "POST", `/api/v1/orders/${made.held}/hold`, {
    reason: "address_problem",
    note: "Made up words",
  });
  await order(page, B.id, [[ELM.id, 1]]);

  await call(page, "POST", "/api/v1/invites", {
    name: "Orla Viewer",
    email: VIEWER,
    role: "client_viewer",
    clientIds: [A.id],
  });
  const context = await browser.newContext();
  await acceptInvite(await context.newPage(), VIEWER, PASSWORD);
  await context.close();
});

test("AC-6, AC-7: the switch shows a card per product, in the URL and after a reload", async ({
  page,
}) => {
  await open(page, ADMIN, "/orders");
  await lists(page, made.old, made.tee, made.many, made.mug, made.mixed);
  await expect(choice(page, "List")).toBeChecked();
  await expect(searchField(page)).toBeVisible();
  await choice(page, "By SKU").click();
  await expect(cards(page)).toHaveCount(2);
  expect(query(page)).toEqual({ view: "by_sku" });
  await page.reload();
  await expect(choice(page, "By SKU")).toBeChecked();

  // Most orders first; the held order and the one with both products are in no card.
  await expect(cards(page).nth(0)).toContainText(TEE.name);
  for (const text of [TEE.code, "3 orders", "6 units", "1 unit: 2", "2 or more: 1"]) {
    await expect(card(page, TEE.name)).toContainText(text);
  }
  for (const text of ["1 order", "2 units", "1 unit: 0", "2 or more: 1"]) {
    await expect(card(page, MUG.name)).toContainText(text);
  }
  await expect(card(page, TEE.name).locator("[data-slot=product-photo]")).toBeVisible();
  // One client is picked, so no card says whose it is.
  await expect(region(page)).not.toContainText(A.name);
  await expect(region(page)).toContainText("1 order with several products is in the list");
  // Nothing to select and nothing to start.
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(region(page).getByRole("button")).toHaveCount(0);
  // The Store and the time stay; the words and the rest are hidden.
  await expect(page.getByRole("combobox", { name: "Store" })).toBeVisible();
  await expect(searchField(page)).toHaveCount(0);
  await expect(more(page)).toHaveCount(0);

  // Another tab has no such view, and Ready to ship starts on its list again.
  const tabs = page.getByRole("navigation", { name: "Order lists" });
  await tabs.getByRole("link", { name: "On hold" }).click();
  await lists(page, made.held);
  await expect(choice(page, "By SKU")).toHaveCount(0);
  await page.goto("/orders?tab=hold&view=by_sku");
  await lists(page, made.held);
});

test("AC-8, AC-4: a card opens exactly its orders, under the same filters", async ({ page }) => {
  await open(page, ADMIN, "/orders?view=by_sku");
  await card(page, TEE.name).getByRole("link").click();
  await lists(page, made.old, made.tee, made.many);
  expect(query(page)).toEqual({ sku: TEE.id, only: "1" });
  await expect(choice(page, "List")).toBeChecked();
  // The filter shows as set, and says that it is this product alone.
  await expect(more(page)).toHaveAccessibleName(/1 active$/);
  await more(page).click();
  await expect(moreFilters(page).getByRole("combobox", { name: "Product" })).toHaveText(
    `${TEE.code} · ${TEE.name}`,
  );
  await expect(moreFilters(page)).toContainText("Only this product");
  await page.reload();
  await lists(page, made.old, made.tee, made.many);
  // Clearing the product clears `only` with it.
  await more(page).click();
  await moreFilters(page).getByRole("button", { name: "Show all products" }).click();
  await lists(page, made.old, made.tee, made.many, made.mug, made.mixed);
  expect(query(page)).toEqual({});

  // The time and the store narrow the cards, and travel to the list.
  await page.keyboard.press("Escape");
  await choice(page, "By SKU").click();
  await page.getByRole("radio", { name: "Today" }).click();
  await expect(card(page, TEE.name)).toContainText("2 orders");
  await page.getByRole("combobox", { name: "Store" }).click();
  await page.getByRole("option", { name: "Manual and CSV" }).click();
  await expect.poll(() => Object.keys(query(page))).toEqual(["view", "store", "range"]);
  await card(page, TEE.name).getByRole("link").click();
  await lists(page, made.tee, made.many);
  expect(Object.keys(query(page))).toEqual(["store", "range", "sku", "only"]);
  // Back leads to the cards, and Clear all stays on them.
  await page.goBack();
  await expect(card(page, TEE.name)).toContainText("2 orders");
  await page.getByRole("button", { name: "Clear all" }).click();
  await expect(card(page, TEE.name)).toContainText("3 orders");
  expect(query(page)).toEqual({ view: "by_sku" });
  // The line below leads to the whole list.
  await page.getByRole("link", { name: "1 order with several products is in the list" }).click();
  await lists(page, made.old, made.tee, made.many, made.mug, made.mixed);
  expect(query(page)).toEqual({});
});

test("spec 0020 AC-19: a view saved from a card's list brings back only this product", async ({
  page,
}) => {
  // This file's own person: a view of the admin would show up in the other spec files.
  await open(page, VIEWER, "/orders?view=by_sku", null);
  await card(page, TEE.name).getByRole("link").click();
  await lists(page, made.old, made.tee, made.many);
  const views = page.getByRole("button", { name: /^Views/ });
  await views.click();
  await page.getByRole("button", { name: "Save current view" }).click();
  const form = page.getByRole("dialog", { name: "Save current view" });
  await form.getByLabel("Name").fill("Tees alone");
  await form.getByRole("button", { name: "Save view" }).click();
  await expect(views).toHaveText("Views, Tees alone");

  // Every order with the product, also the one with the mug beside it, is another list.
  await page.goto(`/orders?sku=${TEE.id}`);
  await lists(page, made.old, made.tee, made.many, made.mixed);
  await expect(views).toHaveText("Views");
  await views.click();
  await page.getByRole("button", { name: "Tees alone", exact: true }).click();
  await lists(page, made.old, made.tee, made.many);
  expect(query(page)).toEqual({ sku: TEE.id, only: "1" });
  await expect(views).toHaveText("Views, Tees alone");
  await page.reload();
  await expect(views).toHaveText("Views, Tees alone");
  await more(page).click();
  await expect(moreFilters(page)).toContainText("Only this product");
});

test("AC-8: words typed on the list never narrow a card's orders", async ({ page }) => {
  await open(page, ADMIN, "/orders");
  // Rows are read by the browser only, so the field works by now: before that it drops the words.
  await lists(page, made.old, made.tee, made.many, made.mug, made.mixed);
  await searchField(page).fill("nobody");
  await expect(page.locator("[data-slot=data-table]")).toContainText("No orders found");
  await choice(page, "By SKU").click();
  await expect(card(page, TEE.name)).toContainText("3 orders");
  // A hidden search is nothing to clear here.
  await expect(page.getByRole("button", { name: "Clear all" })).toHaveCount(0);
  await card(page, TEE.name).getByRole("link").click();
  await lists(page, made.old, made.tee, made.many);
  await expect(searchField(page)).toHaveValue("");
});

test("AC-7, AC-8, AC-10: with all clients a card says whose it is, and keeps the pick", async ({
  page,
}) => {
  await open(page, ADMIN, "/orders?view=by_sku", null);
  const fir = card(page, TEE.name);
  await expect(fir).toContainText(A.name);
  await expect(fir).toContainText("3 orders");
  await expect(card(page, ELM.name)).toContainText(B.name);
  await expect(card(page, ELM.name)).toContainText("1 order");
  await fir.getByRole("link").click();
  await lists(page, made.old, made.tee, made.many);
  await expect(page.locator("[data-slot=sidebar] [data-slot=client-switcher]")).toContainText(
    "All clients",
  );
});

test("AC-10: a client user sees their own client only, without its name", async ({ page }) => {
  await open(page, VIEWER, "/orders?view=by_sku", null);
  await expect(cards(page)).toHaveCount(2);
  await expect(card(page, TEE.name)).toContainText("3 orders");
  await expect(region(page)).not.toContainText(A.name);
  await expect(page.getByText(ELM.name)).toHaveCount(0);
});

test("AC-9: nothing to show, more to show, and a read that fails", async ({ page }) => {
  // A hold empties client B's Ready to ship.
  await open(page, ADMIN, "/orders?view=by_sku", B);
  await expect(cards(page)).toHaveCount(1);
  const [id] = await page.evaluate(async () => {
    const r = await fetch("/api/v1/orders?tab=ready&limit=100");
    const { items } = (await r.json()) as { items: { id: string; client: { code: string } }[] };
    return items.filter((o) => o.client.code === "SKUELM").map((o) => o.id);
  });
  const hold = { reason: "address_problem", note: "Made up words" };
  await call(page, "POST", `/api/v1/orders/${id}/hold`, hold);
  await page.reload();
  await expect(region(page)).toContainText("No single product orders are ready to ship");
  await release(page, id!);

  // The real answer, said to be cut off: the button asks for all that one answer can hold.
  const asked: (string | null)[] = [];
  await page.route("**/api/v1/orders/by-sku*", async (route) => {
    const limit = new URL(route.request().url()).searchParams.get("limit");
    asked.push(limit);
    const response = await route.fetch();
    const answer = (await response.json()) as { groups: unknown[]; truncated: boolean };
    await route.fulfill({
      response,
      json: limit ? answer : { ...answer, groups: answer.groups.slice(0, 1), truncated: true },
    });
  });
  await open(page, ADMIN, "/orders?view=by_sku");
  await expect(cards(page)).toHaveCount(1);
  await region(page).getByRole("button", { name: "Show more" }).click();
  await expect(cards(page)).toHaveCount(2);
  await expect(region(page).getByRole("button", { name: "Show more" })).toHaveCount(0);
  await expect(region(page)).toBeFocused();
  expect(asked).toEqual([null, "500"]);
  await page.unroute("**/api/v1/orders/by-sku*");

  await page.route("**/api/v1/orders/by-sku*", (route) =>
    route.fulfill({ status: 422, json: { code: "VALIDATION_FAILED", message: "Made up" } }),
  );
  await page.reload();
  const alert = page.locator("[data-slot=error-state]");
  await expect(alert).toBeVisible();
  await page.unroute("**/api/v1/orders/by-sku*");
  await alert.getByRole("button", { name: "Retry" }).click();
  await expect(cards(page)).toHaveCount(2);
});

test("AC-9: the cards are read again with the lists", async ({ page }) => {
  await open(page, ADMIN, `/orders?view=by_sku&order=${made.mug}`);
  // By their place in the page: behind the open drawer no card has a role.
  const behind = page.locator("ul[aria-label=Products] > li");
  await expect(behind).toHaveText([new RegExp(TEE.name), new RegExp(MUG.name)]);
  // The drawer over the cards holds the mug's only order, and its card goes.
  await page.getByRole("dialog").getByRole("button", { name: "Hold", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /^Hold order/ });
  await dialog.getByRole("combobox", { name: "Reason" }).click();
  await page.getByRole("option", { name: "Address problem" }).click();
  await dialog.locator("button[type=submit]").click();
  await expect(dialog).toHaveCount(0);
  await expect(behind).toHaveText([new RegExp(TEE.name)]);
  await release(page, made.mug);
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 768, 390]) {
    test(`AC-10: ${theme} at ${width} px: no serious axe issue, nothing cut off`, async ({
      page,
    }, testInfo) => {
      const dir = process.env.E2E_SCREENSHOT_DIR ?? testInfo.outputPath();
      const check = async (name: string) => {
        expect(await seriousAxe(page), name).toEqual([]);
        const fits = () => document.documentElement.scrollWidth <= window.innerWidth;
        expect(await page.evaluate(fits), name).toBe(true);
        await page.screenshot({
          path: `${dir}/by-sku-${name}-${width}-${theme}.png`,
          animations: "disabled",
        });
      };
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
      await open(page, ADMIN, "/orders?view=by_sku", null);
      await expect(card(page, TEE.name)).toBeVisible();
      if (width === 390) {
        for (const name of ["List", "By SKU"]) {
          expect((await choice(page, name).boundingBox())!.height).toBeGreaterThanOrEqual(44);
        }
      }
      await check("cards");
      await card(page, TEE.name).getByRole("link").click();
      await lists(page, made.old, made.tee, made.many);
      await more(page).click();
      await expect(moreFilters(page)).toContainText("Only this product");
      await check("only");
    });
  }
}
