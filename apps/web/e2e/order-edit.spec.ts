import { readFileSync } from "node:fs";
import { expect, type Page, type Route, test } from "@playwright/test";
import { Client } from "pg";
import { seriousAxe } from "./axe";
import { acceptInvite, signInAs } from "./session";
import { readState } from "./stack";
import { ADMIN, OPERATOR } from "./users";

// Spec 0028 AC-9: the address and the items of an order that is complete are changed in its
// drawer. It makes its own two clients through the API and leaves the seeded ones alone. Made up
// people and shops only.
test.describe.configure({ mode: "serial" });

const product = (code: string, name: string) => ({ id: "", code, name });
/** Active and shipping only, and active with stock control. */
const A = {
  id: "",
  code: "LARCH",
  name: "Larch Orders",
  tee: product("LAR-TEE", "Larch tee"),
  mug: product("LAR-MUG", "Larch mug"),
};
const B = {
  id: "",
  code: "HEMLOCK",
  name: "Hemlock Orders",
  tee: product("HEM-TEE", "Hemlock tee"),
  mug: product("HEM-MUG", "Hemlock mug"),
};
const CLIENT_ADMIN = "larch.admin@example.com";
const CLIENT_VIEWER = "larch.viewer@example.com";
const PASSWORD = "larch orders long passphrase 7";
/** No other test uses these words, so the API's log can be searched for them. */
const ODA = {
  name: "Oda Quillfeather",
  address1: "3 Thistlemere Road",
  city: "Portland",
  region: "OR",
  postalCode: "97201",
};
const PRIVATE = /quillfeather|thistlemere/i;
/** The worker answers in a few seconds; a busy machine takes longer. */
const ANSWER = { timeout: 30_000 };

const drawer = (page: Page) => page.locator("[data-slot=detail-drawer]");
const section = (page: Page, name: string) => drawer(page).getByRole("region", { name });
const button = (page: Page, name: string) =>
  drawer(page).getByRole("button", { name, exact: true });
const addressForm = (page: Page) => drawer(page).getByRole("form", { name: "Ship to address" });
const itemsForm = (page: Page) => drawer(page).getByRole("form", { name: "Items" });
const quantity = (page: Page, { name }: { name: string }) =>
  itemsForm(page).getByLabel(`Quantity of ${name}`);
const history = (page: Page) => section(page, "History").getByRole("listitem");
const toastOf = (page: Page, text: RegExp | string) =>
  page.locator("[data-sonner-toast]").filter({ hasText: text });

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
async function sql<T extends Record<string, unknown>>(text: string, params: unknown[]) {
  const { baseUrl, dbName } = readState();
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  const db = new Client({ connectionString: url.toString() });
  await db.connect();
  try {
    return (await db.query<T>(text, params)).rows;
  } finally {
    await db.end();
  }
}
async function openOrder(page: Page, email: string, { id }: { id: string }) {
  await signInAs(page, email);
  await page.goto(`/orders?tab=all&order=${id}`);
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
  await expect(history(page).first()).toBeVisible();
}
/** A complete order for two of the client's tee, already open. */
async function newOrder(page: Page, client = A) {
  await signInAs(page, ADMIN);
  if (page.url() === "about:blank") await page.goto("/orders");
  const made = await call(page, "POST", "/api/v1/orders", {
    clientId: client.id,
    shipTo: ODA,
    lines: [{ skuId: client.tee.id, quantity: 2 }],
  });
  const order = made.order as { id: string; number: string };
  await openOrder(page, ADMIN, order);
  return order;
}
/** Picks a product in the open items form. */
async function addProduct(page: Page, { code, name }: { code: string; name: string }) {
  await itemsForm(page).getByRole("button", { name: "Add product" }).click();
  await page.getByRole("combobox", { name: "Search products" }).fill(code);
  await page.getByRole("option", { name }).click();
}

/** Answers each `PUT` with the next of `steps`, and keeps what was sent. */
async function answers(page: Page, ...steps: ((route: Route) => Promise<void>)[]) {
  const seen: { key: string | undefined; body: unknown }[] = [];
  await page.route("**/api/v1/orders/*/**", async (route) => {
    const request = route.request();
    if (request.method() !== "PUT") return route.fallback();
    seen.push({ key: request.headers()["idempotency-key"], body: request.postDataJSON() });
    const step = steps.shift();
    return step ? step(route) : route.continue();
  });
  return seen;
}
/** Saved on the server, and the answer lost on its way. */
const lost = async (route: Route) => {
  await route.fetch();
  await route.abort("connectionreset");
};

test("setup: two clients with two products each, and two people of the first", async ({
  page,
  browser,
}) => {
  await signInAs(page, ADMIN);
  for (const client of [A, B]) {
    const { code, name } = client;
    client.id = String((await call(page, "POST", "/api/v1/clients", { code, name })).id);
    await call(page, "POST", `/api/v1/clients/${client.id}/activate`);
    if (client === A) {
      await call(page, "PATCH", `/api/v1/clients/${client.id}`, { shippingOnly: true });
    }
    for (const p of [client.tee, client.mug]) {
      const sku = { clientId: client.id, sku: p.code, name: p.name, weightOz: 5 };
      p.id = String((await call(page, "POST", "/api/v1/skus", sku)).id);
    }
  }
  await call(page, "POST", "/api/v1/stock/opening", {
    clientId: B.id,
    lines: [{ skuId: B.tee.id, quantity: 3 }],
  });
  for (const [email, role] of [
    [CLIENT_ADMIN, "client_admin"],
    [CLIENT_VIEWER, "client_viewer"],
  ] as const) {
    const invite = { name: "Larch Person", email, role, clientIds: [A.id] };
    await call(page, "POST", "/api/v1/invites", invite);
    const context = await browser.newContext();
    const needsTwoFactor = role === "client_admin";
    await acceptInvite(await context.newPage(), email, PASSWORD, { needsTwoFactor });
    await context.close();
  }
});

test("AC-9: the address of a Ready order is changed, and the history names it", async ({
  page,
}) => {
  const order = await newOrder(page);
  await expect(drawer(page)).toContainText("Ready to ship");
  const seen = await answers(page);
  await button(page, "Edit address").click();
  await expect(addressForm(page).getByLabel("Address line 1")).toHaveValue(ODA.address1);
  // One form at a time.
  await expect(button(page, "Edit items")).toHaveCount(0);
  await addressForm(page).getByLabel("City").fill("Salem");
  await addressForm(page).getByLabel("ZIP").fill("97301");
  await button(page, "Save address").click();
  await expect(
    toastOf(page, `Address saved. Order ${order.number} is ready to ship.`),
  ).toBeVisible();
  await expect(section(page, "Ship to")).toContainText("Salem, OR 97301");
  await expect(history(page).filter({ hasText: "Address changed." })).toHaveCount(1);
  expect(seen).toHaveLength(1);
});

test("AC-9: a quantity, a product more and one less, and the client reads that items changed", async ({
  page,
}) => {
  const order = await newOrder(page);
  const seen = await answers(page);
  await button(page, "Edit items").click();
  await expect(quantity(page, A.tee)).toBeFocused();
  // No stock is kept for this client, so nothing is said about it.
  await expect(itemsForm(page)).not.toContainText("Stock is checked again");
  await quantity(page, A.tee).fill("0");
  await button(page, "Save items").click();
  await expect(itemsForm(page)).toContainText("Enter a whole number from 1 to 100,000.");
  await expect(quantity(page, A.tee)).toBeFocused();
  expect(seen).toHaveLength(0);

  await quantity(page, A.tee).fill("5");
  await addProduct(page, A.mug);
  await quantity(page, A.mug).fill("4");
  await button(page, "Save items").click();
  await expect(toastOf(page, `Items saved. Order ${order.number} is ready to ship.`)).toBeVisible();
  await expect(itemsForm(page)).toHaveCount(0);
  await expect(section(page, "Items")).toContainText(`${A.tee.name}${A.tee.code}× 5`);
  await expect(section(page, "Items")).toContainText(`${A.mug.name}${A.mug.code}× 4`);

  // The first line goes: the drawer and the row of the list show the one that is left.
  await button(page, "Edit items").click();
  await button(page, `Remove ${A.tee.name}`).click();
  await button(page, "Save items").click();
  await expect(section(page, "Items")).not.toContainText(A.tee.code);
  await expect(section(page, "Items")).toContainText(A.mug.code);
  await expect(page.locator(`[data-row-id="${order.id}"]`)).toContainText(A.mug.name);
  await expect(history(page).filter({ hasText: "Items changed." })).toHaveCount(2);
  const lines = await sql<{ line_no: number; removed: boolean }>(
    "select line_no, removed_at is not null as removed from order_lines where order_id = $1 order by 1",
    [order.id],
  );
  expect(lines).toEqual([
    { line_no: 1, removed: true },
    { line_no: 2, removed: false },
  ]);

  // The last one can't go.
  await button(page, "Edit items").click();
  await button(page, `Remove ${A.mug.name}`).click();
  await button(page, "Save items").click();
  await expect(itemsForm(page)).toContainText("Add 1 to 500 products.");
  await button(page, "Cancel").click();
  await expect(section(page, "Items")).toContainText(A.mug.code);

  await openOrder(page, CLIENT_ADMIN, order);
  await expect(history(page).filter({ hasText: "Items changed." })).toHaveCount(2);
  await expect(button(page, "Edit items")).toBeVisible();
  await expect(button(page, "Edit address")).toBeVisible();
});

test("AC-6, AC-9: with stock control the form says so, and the order waits for what is short", async ({
  page,
}) => {
  await newOrder(page, B);
  await expect(section(page, "Items")).toContainText("Reserved", ANSWER);
  await page.reload();
  await expect(drawer(page)).toContainText("Ready to ship");
  await button(page, "Edit items").click();
  await expect(itemsForm(page)).toContainText(
    "Stock is checked again after you save. The order can't ship until it has its stock.",
  );
  await quantity(page, B.tee).fill("7");
  await button(page, "Save items").click();
  await expect(toastOf(page, /^Items saved\. Order PS-\d{6} is being checked/)).toBeVisible();
  await expect(drawer(page)).toContainText("Can't ship yet: Not enough stock", ANSWER);
  await expect(section(page, "Items")).toContainText("Needs 7, 3 available");
});

test("AC-9: a lost answer leaves only Check again, with the same key and body", async ({
  page,
}) => {
  await newOrder(page);
  const seen = await answers(page, lost);
  await button(page, "Edit items").click();
  await quantity(page, A.tee).fill("6");
  await button(page, "Save items").click();
  const again = button(page, "Check again");
  await expect(itemsForm(page).getByRole("alert")).toContainText("The items may not be saved.");
  await expect(again).toBeFocused();
  await expect(button(page, "Cancel")).toHaveCount(0);
  await expect(button(page, "Save items")).toHaveCount(0);
  // Nothing is sent by itself.
  await page.waitForTimeout(1_000);
  expect(seen).toHaveLength(1);
  await again.click();
  await expect(toastOf(page, /^Items saved\./)).toBeVisible();
  expect(seen).toHaveLength(2);
  expect(seen[1]).toEqual(seen[0]);
  await expect(section(page, "Items")).toContainText("× 6");
  await expect(history(page).filter({ hasText: "Items changed." })).toHaveCount(1);
});

test("AC-5, AC-9: someone else's change of the items is shown, not undone", async ({ page }) => {
  const { id } = await newOrder(page);
  await button(page, "Edit items").click();
  await quantity(page, A.tee).fill("3");
  const order = await call(page, "GET", `/api/v1/orders/${id}`);
  await call(page, "PUT", `/api/v1/orders/${id}/lines`, {
    expectedVersion: order.orderVersion,
    lines: [
      { id: (order.lines as { id: string }[])[0]!.id, quantity: 9 },
      { skuId: A.mug.id, quantity: 1 },
    ],
  });
  await button(page, "Save items").click();
  await expect(itemsForm(page).getByRole("alert")).toHaveText(
    "Someone else changed these items meanwhile. This is what the order has now. Make your change again.",
  );
  await expect(quantity(page, A.tee)).toHaveValue("9");
  await expect(quantity(page, A.mug)).toHaveValue("1");
  await quantity(page, A.tee).fill("3");
  await button(page, "Save items").click();
  await expect(toastOf(page, /^Items saved\./)).toBeVisible();
  await expect(section(page, "Items")).toContainText(`${A.mug.code}× 1`);
});

test("AC-9: a store order says where its items change, and its address is changed here", async ({
  page,
}) => {
  const { id } = await newOrder(page);
  const client = await call(page, "POST", `/api/v1/clients/${A.id}/stores`, {
    channel: "shopify",
    name: "Larch shop",
    shopDomain: "made-up-larch.myshopify.com",
  });
  const store = (client.stores as { id: string; shopDomain: string | null }[]).find(
    (s) => s.shopDomain,
  )!;
  // As the sync would have made it; no shop is ever reached.
  await sql("update orders set store_id = $1, source = 'shopify' where id = $2", [store.id, id]);
  await openOrder(page, ADMIN, { id });
  await expect(section(page, "Items")).toContainText("Change items in the store");
  await expect(button(page, "Edit items")).toHaveCount(0);
  await button(page, "Edit address").click();
  await addressForm(page).getByLabel("City").fill("Salem");
  await button(page, "Save address").click();
  await expect(toastOf(page, /^Address saved\./)).toBeVisible();
  await expect(section(page, "Ship to")).toContainText("Salem");
});

test("AC-10: an operator and a client's viewer see neither button", async ({ page }) => {
  const order = await newOrder(page);
  for (const email of [OPERATOR, CLIENT_VIEWER]) {
    await openOrder(page, email, order);
    await expect(section(page, "Items")).toContainText(A.tee.code);
    for (const name of ["Edit address", "Edit items"]) {
      await expect(button(page, name)).toHaveCount(0);
    }
  }
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 390]) {
    test(`AC-9: the items form, ${theme} at ${width} px: no serious axe issue`, async ({
      page,
    }, testInfo) => {
      const dir = process.env.E2E_SCREENSHOT_DIR ?? testInfo.outputPath();
      const check = async (name: string) => {
        expect(await seriousAxe(page), name).toEqual([]);
        expect(await drawer(page).evaluate((el) => el.scrollWidth <= el.clientWidth), name).toBe(
          true,
        );
        await page.screenshot({
          path: `${dir}/edit-${name}-${width}-${theme}.png`,
          animations: "disabled",
        });
      };
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
      await newOrder(page, B);
      await check("openers");
      await button(page, "Edit items").click();
      await quantity(page, B.tee).fill("");
      await addProduct(page, B.mug);
      await button(page, "Save items").click();
      await expect(itemsForm(page)).toContainText("Enter a whole number from 1 to 100,000.");
      await check("items");
    });
  }
}

test("AC-5: the API's log holds no detail of a customer", () => {
  expect(readFileSync(readState().apiLog, "utf8")).not.toMatch(PRIVATE);
});
